// Exports extracted samples into the HYDAC Fluid Care upload template.
//
// The template (templates/hydac-template.xlsx, sheet "AllTest") is column-
// oriented: column D holds a field key per row, and each sample's values go in
// its own column starting at E. Row positions differ between template versions,
// so we map by the column-D key, never by hardcoded row numbers.
//
// Source values are LOAMS particle counts per 1 ml; HYDAC wants per 100 ml → ×100.
// Differential bins (4-6µm…) are derived from the cumulative counts by
// subtracting the next channel. ISO 4406 codes come from the report's isoCode.
//
// TWO portal constraints handled here:
//   1. The template ships with ~2,244 FORMULA cells spanning sample columns
//      E→AK (far more than any real sample count). Left in place, every empty
//      sample column still "exists" (its formulas resolve to "") and the portal
//      treats it as a phantom blank sample → upload rejected. So after filling
//      the real columns we DELETE every unused sample column outright and cap
//      the sheet range at the last real column.
//   2. The portal accepts at most 15 samples per upload, so we split into as
//      many files as needed (≤15 each).

import { nextSeq } from './api.js';

const TEMPLATE_URL = 'templates/hydac-template.xlsx';
const FIRST_VALUE_COL = 4;        // 0-based column index of "E" (sample 1)
const MAX_SAMPLES_PER_FILE = 15;  // HYDAC portal limit per upload

const pad2 = n => String(n).padStart(2, '0');

function colLetter(idx) {
  let s = '', n = idx + 1;
  while (n) { n--; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); }
  return s;
}

// Excel serial date (days since 1899-12-30).
const excelSerial = d => Math.floor((d.getTime() - Date.UTC(1899, 11, 30)) / 86400000);

// Best-effort sample date; falls back to today if LOAMS' date string won't parse.
function sampleDate(s) {
  if (s.sampledDate) { const d = new Date(s.sampledDate); if (!isNaN(d)) return d; }
  return new Date();
}

// Build the { fieldKey: value } map for one sample.
function fieldsFor(sample, meta) {
  const x = v => (v == null ? null : Math.round(v * 100)); // /1ml → /100ml
  const c4 = x(sample.particles4um), c6 = x(sample.particles6um), c14 = x(sample.particles14um),
        c21 = x(sample.particles21um), c38 = x(sample.particles38um), c70 = x(sample.particles70um);
  const diff = (a, b) => (a == null || b == null ? null : a - b);
  const iso = (sample.isoCode || '').split('/').map(t => parseInt(t.trim(), 10));

  const f = {
    // cumulative >Xµm (direct, ×100)
    particle_count_sae_cumulative_room_4: c4,
    particle_count_sae_cumulative_room_6: c6,
    particle_count_sae_cumulative_room_14: c14,
    particle_count_sae_cumulative_room_21: c21,
    particle_count_sae_cumulative_room_38: c38,
    particle_count_sae_cumulative_room_70: c70,
    // differential bins (adjacent subtraction)
    particle_count_sae_room_4: diff(c4, c6),
    particle_count_sae_room_6: diff(c6, c14),
    particle_count_sae_room_14: diff(c14, c21),
    particle_count_sae_room_21: diff(c21, c38),
    particle_count_sae_room_38: diff(c38, c70),
    particle_count_sae_room_70: c70,
    // water + metadata
    water_content: sample.waterKFppm,
    sample_no: meta.sampleNo,
    date: meta.dateSerial,
    asset_reference: sample.unitId || sample.componentDescription || null,
    analysis_package: meta.pkg,
    reason_analysis: 'Routine',
  };
  if (iso.length === 3 && iso.every(n => !isNaN(n))) {
    f.particle_count_sae_iso_room_4 = iso[0];
    f.particle_count_sae_iso_room_6 = iso[1];
    f.particle_count_sae_iso_room_14 = iso[2];
  }
  // Bottle number intentionally left blank — the HYDAC portal doesn't use it.
  return f;
}

// Assign each sample a HYDAC sample number once, then remember it on the sample
// so a later re-export reuses it — HYDAC treats a repeated number as an override,
// which is what you want for corrections. A brand-new sample gets a fresh number
// from the atomic Supabase per-day counter (guaranteed unique). If the counter is
// unreachable, fall back to an export-time timestamp (still unique).
async function assignSampleNumbers(samples) {
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s._hydacSampleNo) continue;
    const dt = sampleDate(s);
    const ymd = String(dt.getFullYear()).slice(2) + pad2(dt.getMonth() + 1) + pad2(dt.getDate());
    let seqNum = null;
    try { seqNum = await nextSeq('sample_' + ymd); } catch { /* counter optional */ }
    s._hydacSampleNo = seqNum != null
      ? `${ymd}-${seqNum}`
      : `${ymd}-${Date.now().toString().slice(-7)}${i}`;
  }
}

// Fill one template workbook with a chunk of (already-numbered) samples and
// strip all unused sample columns. Returns the XLSX workbook.
function buildChunkWorkbook(buf, chunk) {
  const wb = XLSX.read(buf, { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];

  const range = XLSX.utils.decode_range(ws['!ref']);
  const origEndCol = range.e.c;

  // Map every field key (column D) → row number.
  const keyRow = {};
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cell = ws['D' + (r + 1)];
    if (cell && typeof cell.v === 'string') keyRow[cell.v] = r + 1;
  }

  for (let i = 0; i < chunk.length; i++) {
    const s = chunk[i];
    const meta = { sampleNo: s._hydacSampleNo, dateSerial: excelSerial(sampleDate(s)), pkg: 'Basic' };
    const fields = fieldsFor(s, meta);
    const col = colLetter(FIRST_VALUE_COL + i);

    for (const [key, val] of Object.entries(fields)) {
      const row = keyRow[key];
      if (row == null || val == null || val === '') continue;
      const addr = col + row;
      if (key === 'date') ws[addr] = { t: 'n', v: val, z: 'mm/dd/yyyy' };
      else if (typeof val === 'number') ws[addr] = { t: 'n', v: val };
      else ws[addr] = { t: 's', v: String(val) };
    }
  }

  // Scrub the sample-column area (E onward; columns A–D keep their labels/keys):
  //  • unused columns → delete every cell (so the portal sees no phantom samples);
  //  • filled columns → delete any leftover template FORMULA cell (SAE class, NAS,
  //    etc. that we don't populate — FULL-package only). The result is pure literal
  //    values with no formulas for the portal's parser to choke on. HYDAC computes
  //    the "calculated" fields server-side, so dropping the formulas is safe.
  const lastFilledCol = FIRST_VALUE_COL + chunk.length - 1;
  for (let c = FIRST_VALUE_COL; c <= origEndCol; c++) {
    const unused = c > lastFilledCol;
    const L = colLetter(c);
    for (let r = range.s.r; r <= range.e.r; r++) {
      const addr = L + (r + 1);
      const cell = ws[addr];
      if (!cell) continue;
      if (unused || cell.f) delete ws[addr];
    }
  }

  // Cap the declared range at the last real column so readers don't scan the
  // (now empty) columns we just cleared.
  range.e.c = Math.max(lastFilledCol, 3); // keep at least through column D
  ws['!ref'] = XLSX.utils.encode_range(range);

  return wb;
}

// state = { samples, profile, ... }. Downloads one filled .xlsx per ≤15 samples.
export async function exportHydac(state) {
  if (typeof XLSX === 'undefined') throw new Error('La librería de Excel no se cargó. Recarga la página.');
  const samples = state.samples || [];
  if (!samples.length) throw new Error('No hay muestras para exportar.');

  const buf = await (await fetch(TEMPLATE_URL)).arrayBuffer();
  await assignSampleNumbers(samples);

  const chunks = [];
  for (let i = 0; i < samples.length; i += MAX_SAMPLES_PER_FILE) {
    chunks.push(samples.slice(i, i + MAX_SAMPLES_PER_FILE));
  }

  const today = new Date().toISOString().slice(0, 10);
  for (let ci = 0; ci < chunks.length; ci++) {
    const wb = buildChunkWorkbook(buf, chunks[ci]);
    const name = chunks.length > 1
      ? `hydac_${today}_parte${ci + 1}de${chunks.length}.xlsx`
      : `hydac_${today}.xlsx`;
    XLSX.writeFile(wb, name);
    // Give the browser a beat between downloads so it doesn't throttle/block the batch.
    if (ci < chunks.length - 1) await new Promise(r => setTimeout(r, 400));
  }
}

export const _internal = { buildChunkWorkbook, assignSampleNumbers, fieldsFor, MAX_SAMPLES_PER_FILE };
