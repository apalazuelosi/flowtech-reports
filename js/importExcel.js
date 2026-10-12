// Imports a standard FT intake spreadsheet (.xlsx / .csv) into the app's
// canonical sample objects — the same shape the LOAMS PDF extraction produces,
// so report/CSV/HYDAC all work unchanged. This is the universal intake path for
// labs other than Bureau Veritas / LOAMS: a human (or Claude) transcribes the
// external lab's PDF into the FT template, and this parses it deterministically.
//
// Parsing is fully client-side via SheetJS (already loaded) — no serverless call
// and no AI, so it can't time out on a corporate firewall.
//
// IMPORTANT (units): particle counts in the template are CUMULATIVE >Xµm, per
// 1 mL — identical to what the rest of the pipeline expects (HYDAC export then
// ×100 to per-100mL and derives the differential bins). Keep the template that way.

// Normalize a header cell → lowercase, accents stripped, only [a-z0-9] kept.
// e.g. "Partículas >4 µm (p/mL)" → "particulas4umpml".
const norm = h => String(h ?? '')
  .toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]/g, '');

// Canonical field ← accepted (already-normalized) header forms. Exact match only
// (never substring — ">4µm" must not match inside ">14µm"). Includes the Spanish
// template labels and the English snake_case names used by the CSV export, so a
// re-imported FT CSV round-trips.
const FIELD_ALIASES = {
  labNo:                ['nolab', 'labno', 'numerolab', 'laboratorio'],
  sampledDate:          ['fechademuestra', 'fechamuestra', 'sampleddate', 'sampledate', 'fechadetoma'],
  receivedDate:         ['fecharecibida', 'recibida', 'receiveddate'],
  completedDate:        ['fechacompletada', 'completada', 'completeddate'],
  unitId:               ['idunidad', 'unitid', 'unidad', 'equipo'],
  componentDescription: ['componente', 'component', 'componentdescription'],
  worksite:             ['empresa', 'worksite', 'cliente', 'sitio'],
  referenceNo:          ['noreferencia', 'referenceno', 'referencia', 'noref'],
  fluidManufacturer:    ['fabricantefluido', 'fabricante', 'fluidmanufacturer', 'marcafluido'],
  fluidProduct:         ['productofluido', 'producto', 'fluidproduct'],
  fluidGrade:           ['gradoisofluido', 'grado', 'fluidgrade', 'gradoiso'],
  isoCode:              ['codigoiso4406', 'codigoiso', 'isocode', 'codigolimpiezaiso', 'codigolimpieza'],
  waterKFppm:           ['aguakfppm', 'aguakf', 'waterkfppm', 'agua', 'waterppm', 'contenidodeagua', 'humedad'],
  particles4um:         ['particulas4umpml', 'particles4um', 'particulas4um'],
  particles6um:         ['particulas6umpml', 'particles6um', 'particulas6um'],
  particles14um:        ['particulas14umpml', 'particles14um', 'particulas14um'],
  particles21um:        ['particulas21umpml', 'particles21um', 'particulas21um'],
  particles38um:        ['particulas38umpml', 'particles38um', 'particulas38um'],
  particles70um:        ['particulas70umpml', 'particles70um', 'particulas70um'],
  evaluatedBy:          ['generadopor', 'generatedby', 'evaluatedby', 'analista', 'evaluadopor'],
  // Optional manual status overrides (map to _isoLevel / _waterLevel below).
  _isoLevel:            ['estadoisoopcional', 'estadoiso', 'isostatus'],
  _waterLevel:          ['estadoaguaopcional', 'estadoagua', 'waterstatus'],
};

// normalized header → canonical field
const HEADER_TO_FIELD = {};
for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
  for (const a of aliases) HEADER_TO_FIELD[a] = field;
}

const NUMERIC = new Set([
  'waterKFppm', 'particles4um', 'particles6um', 'particles14um',
  'particles21um', 'particles38um', 'particles70um',
]);

// Status label (any language/case) → internal level key.
const STATUS_TO_LEVEL = {
  datoerroneo: 'error', erroneo: 'error', error: 'error',
  critico: 'critical', critical: 'critical',
  precaucion: 'warning', warning: 'warning', caution: 'warning',
  aceptable: 'normal', normal: 'normal', ok: 'normal', bueno: 'normal',
};

function toNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function toStr(v) {
  const s = String(v ?? '').trim();
  return s === '—' ? '' : s;
}

// Find the header row (the first row within the first few that maps ≥3 known
// columns) and return { headerIdx, map: {colIndex → field} }.
function findHeader(rows) {
  const limit = Math.min(rows.length, 12);
  let best = null;
  for (let r = 0; r < limit; r++) {
    const map = {};
    let hits = 0;
    rows[r].forEach((cell, c) => {
      const field = HEADER_TO_FIELD[norm(cell)];
      if (field && !Object.values(map).includes(field)) { map[c] = field; hits++; }
    });
    if (hits > (best?.hits ?? 0)) best = { headerIdx: r, map, hits };
  }
  return best && best.hits >= 3 ? best : null;
}

// Pick the data sheet: skip an instructions/guide sheet if present.
function pickSheet(wb) {
  const skip = /^(instruc|instruct|guia|guide|lee?me|readme|notas?)/i;
  const data = wb.SheetNames.find(n => !skip.test(n.trim()));
  return data || wb.SheetNames[0];
}

function rowToSample(row, map) {
  const s = {};
  let hasData = false;
  for (const [col, field] of Object.entries(map)) {
    const raw = row[col];
    if (field === '_isoLevel' || field === '_waterLevel') {
      const lvl = STATUS_TO_LEVEL[norm(raw)];
      if (lvl) s[field] = lvl;
      continue;
    }
    if (NUMERIC.has(field)) {
      const n = toNum(raw);
      if (n != null) { s[field] = n; hasData = true; }
    } else {
      let v = toStr(raw);
      if (field === 'fluidGrade') v = v.replace(/iso\s*/i, '').trim(); // store bare grade
      if (v) { s[field] = v; hasData = true; }
    }
  }
  return hasData ? s : null;
}

// Parse a File → array of sample objects. Throws a user-facing message on failure.
export async function parseIntakeWorkbook(file) {
  if (typeof XLSX === 'undefined') throw new Error('La librería de Excel no se cargó. Recarga la página.');
  const buf = await file.arrayBuffer();
  // raw:true keeps cells as their literal values — crucial for CSV, where
  // SheetJS would otherwise guess date-like strings ("2026-10-10") into Excel
  // serial numbers and corrupt sampledDate. We do our own numeric coercion.
  const wb = XLSX.read(buf, { type: 'array', raw: true });
  if (!wb.SheetNames.length) throw new Error('El archivo no tiene hojas.');

  const ws = wb.Sheets[pickSheet(wb)];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '', raw: true });
  if (!rows.length) throw new Error('La hoja está vacía.');

  const found = findHeader(rows);
  if (!found) {
    throw new Error('No se reconocieron las columnas. Usa la plantilla FT (encabezados como "Codigo ISO 4406", "Agua KF (ppm)", "Particulas >4 um (p/mL)").');
  }

  const samples = [];
  for (let r = found.headerIdx + 1; r < rows.length; r++) {
    const s = rowToSample(rows[r], found.map);
    if (s) samples.push(s);
  }
  if (!samples.length) throw new Error('No se encontraron filas de datos debajo de los encabezados.');
  return samples;
}
