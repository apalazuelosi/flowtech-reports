# Claude guide — transcribing a lab PDF into the FT intake template

**Audience: me (Claude), in a future session.** When Alvaro hands me an oil/fluid
analysis PDF from a lab *other than* Bureau Veritas / LOAMS, my job is to transcribe
it into the standard FT template so he can upload it on the Flowtech Reports site
(**Importar Excel** button). The site parses it client-side (`js/importExcel.js`)
into the canonical sample object — report, CSV, and HYDAC export all follow.

The messy part (every lab lays out its PDF differently) is **mine** to handle. The
website only does dumb, deterministic parsing. So: read the PDF carefully, normalize
units, and emit a clean file with the exact headers below.

---

## Deliverable

Produce **one row per sample** as either:
- a **CSV** (easiest — I can write it as text), or
- a filled copy of `templates/ft-intake-template.xlsx`.

Use these exact column headers (order doesn't matter; the importer maps by header,
normalizing case/accents/punctuation, but matching exactly is safest):

```
No. Lab, Fecha de muestra, Fecha recibida, Fecha completada,
ID Unidad, Componente, Empresa, No. Referencia,
Fabricante fluido, Producto fluido, Grado ISO fluido,
Codigo ISO 4406, Agua KF (ppm),
Particulas >4 um (p/mL), Particulas >6 um (p/mL), Particulas >14 um (p/mL),
Particulas >21 um (p/mL), Particulas >38 um (p/mL), Particulas >70 um (p/mL),
Generado por, Estado ISO (opcional), Estado Agua (opcional)
```

**Minimum to generate a report:** at least one of `Codigo ISO 4406`, `Agua KF (ppm)`,
or the particle counts. Everything else is context — fill whatever the PDF provides,
leave the rest blank.

---

## Field meanings

| Column | Canonical field | Notes |
|---|---|---|
| No. Lab | labNo | lab's sample/report ID |
| Fecha de muestra | sampledDate | sample taken; any readable format (prefer `YYYY-MM-DD`) |
| Fecha recibida / completada | receivedDate / completedDate | optional |
| ID Unidad | unitId | equipment/asset tag |
| Componente | componentDescription | e.g. "Sistema Hidráulico", "Motor" |
| Empresa | worksite | customer/site. Usually leave blank — Alvaro sets it in the site's Empresa field |
| No. Referencia | referenceNo | PO / work order |
| Fabricante / Producto fluido | fluidManufacturer / fluidProduct | e.g. Mobil / DTE 25 |
| Grado ISO fluido | fluidGrade | **bare viscosity number only** — `46`, not "ISO 46" |
| Codigo ISO 4406 | isoCode | `XX/YY/ZZ` (e.g. `19/17/14`) |
| Agua KF (ppm) | waterKFppm | Karl Fischer water, in PPM |
| Particulas >N um (p/mL) | particles{N}um | **cumulative ≥N µm, per 1 mL** (see units below) |
| Generado por | evaluatedBy | usually leave blank — Alvaro sets it in the site |
| Estado ISO / Agua (opcional) | _isoLevel / _waterLevel | blank = auto-classify. Only fill to FORCE a status |

---

## UNITS — the part that corrupts exports if wrong

The template's particle counts are **CUMULATIVE ≥N µm, per 1 mL**. This matters
because the HYDAC export multiplies ×100 (→ per 100 mL) and derives the differential
bins by subtraction. Normalize the lab's numbers to this before entering them:

1. **Per 100 mL → per 1 mL:** divide by 100. (ISO 4406 reporting is often per 100 mL;
   LOAMS is per 1 mL. Check the PDF's stated units.)
2. **Differential / bin counts → cumulative:** some labs report *bins* (4–6, 6–14,
   14–21, 21–38, 38–70, >70). Convert to cumulative by summing every bin at or above
   the threshold:
   - `>4 = sum of all bins`
   - `>6 = >4 − (4–6 bin)`, and so on.
   - `>70` = the top bin as-is.
3. **Cumulative must be non-increasing with size:** `>4 ≥ >6 ≥ >14 ≥ >21 ≥ >38 ≥ >70`.
   If the PDF violates this, the reading is bad → set `Estado ISO` = `DATO ERRONEO`.
4. **Water:** PPM (≈ mg/kg). If the lab gives a percentage, `ppm = % × 10,000`
   (e.g. 0.012 % → 120 ppm).
5. **Only fill the channels the lab reports.** Leave a channel blank if absent — don't
   invent it. The 6 standard channels are 4, 6, 14, 21, 38, 70 µm.

### Deriving the ISO 4406 code (fallback only)

Prefer the ISO code the lab prints. If it's missing but per-mL counts for ≥4/≥6/≥14 µm
exist, derive `code4/code6/code14` from this ISO 4406:1999 table (**particles per 1 mL**):

| Code | Particles per mL (> … up to/incl.) | Code | Particles per mL |
|---|---|---|---|
| 24 | 80,000 – 160,000 | 14 | 80 – 160 |
| 23 | 40,000 – 80,000 | 13 | 40 – 80 |
| 22 | 20,000 – 40,000 | 12 | 20 – 40 |
| 21 | 10,000 – 20,000 | 11 | 10 – 20 |
| 20 | 5,000 – 10,000 | 10 | 5 – 10 |
| 19 | 2,500 – 5,000 | 9 | 2.5 – 5 |
| 18 | 1,300 – 2,500 | 8 | 1.3 – 2.5 |
| 17 | 640 – 1,300 | 7 | 0.64 – 1.3 |
| 16 | 320 – 640 | 6 | 0.32 – 0.64 |
| 15 | 160 – 320 | … | … |

Codes above 24 continue doubling (25 = 160k–320k, etc.). The three ISO numbers map to
the ≥4 µm, ≥6 µm, ≥14 µm channels respectively.

---

## Status overrides (`Estado ISO` / `Estado Agua`)

Leave **blank** by default — the site classifies each sample against the active
client's limits (and auto-flags impossible ISO codes as DATO ERRONEO on its own).

Fill a status only to **force** one. Accepted values (any case/accent):
`ACEPTABLE`, `PRECAUCION`, `CRITICO`, `DATO ERRONEO`.

Main use: a reading I can tell is unreliable (contaminated bottle, physically
impossible counts, lab noted a problem) → `DATO ERRONEO`. Don't second-guess the
client's limits by forcing PRECAUCION/CRITICO unless Alvaro asks.

---

## Workflow recap

1. Read the external lab PDF; find each sample's metadata, ISO code, water, particle counts.
2. Normalize units to **cumulative ≥N µm, per 1 mL**; water to ppm.
3. Sanity-check monotonicity; mark bad samples `DATO ERRONEO`.
4. Emit CSV (or filled .xlsx) with the exact headers above, one row per sample.
5. Hand it to Alvaro → he uploads via **Importar Excel**.

See also: `js/importExcel.js` (the parser), `js/hydac.js` (why units matter),
and the architecture memory `flowtech-reports-architecture`.
