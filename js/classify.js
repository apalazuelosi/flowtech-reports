// Independent classification of a sample's ISO cleanliness and water content
// against a company profile's limits. Each returns one of: 'critical',
// 'warning', 'normal'. The two are deliberately separate so the report can show
// a distinct stop-sign for each.

export const LEVELS = {
  error:    { key: 'error',    label: 'DATO ERRONEO', color: '#991b1b' },
  critical: { key: 'critical', label: 'CRITICO',      color: 'var(--orange)' },
  warning:  { key: 'warning',  label: 'PRECAUCION',   color: 'var(--warn)'   },
  normal:   { key: 'normal',   label: 'ACEPTABLE',    color: 'var(--green)'  },
};

// Parse a "18/16/13" ISO 4406 code → { p4, p6, p14 } of integers, or null.
// Tolerates a lab flag/marker on the code (e.g. "21/17/11 *" — LOAMS stamps an
// asterisk when it flags a result): we parse the leading integer of each part.
// Without this, a flagged code fails to parse and classifyISO silently returns
// 'normal' — a false green on a result the lab itself flagged.
export function parseISO(code) {
  if (!code) return null;
  const parts = code.toString().trim().split('/');
  if (parts.length !== 3) return null;
  const nums = parts.map(s => parseInt(String(s).trim(), 10));
  if (nums.some(Number.isNaN)) return null;
  return { p4: nums[0], p6: nums[1], p14: nums[2] };
}

// Cumulative particle counts must not increase with particle size
// (>4 ≥ >6 ≥ >14 ≥ >21 ≥ >38 ≥ >70). If a coarser channel reports MORE
// particles than a finer one, the data is physically impossible → erroneous
// (same spirit as a non-monotonic ISO code). Only compares channels present.
export function particleCountsInverted(sample) {
  const seq = [
    sample.particles4um, sample.particles6um, sample.particles14um,
    sample.particles21um, sample.particles38um, sample.particles70um,
  ].filter(v => v != null);
  for (let i = 1; i < seq.length; i++) if (seq[i] > seq[i - 1]) return true;
  return false;
}

// ISO status for a whole sample: physically-impossible particle counts are
// flagged DATO ERRONEO; otherwise the ISO code is classified against the profile.
export function classifySampleISO(sample, profile) {
  if (particleCountsInverted(sample)) return 'error';
  return classifyISO(sample.isoCode, profile);
}

// ISO 4406:1999 upper bounds (particles per mL) by range code. A count n gets
// the smallest code whose upper bound ≥ n ("more than lower, up to and including
// upper"). Used to derive the cleanliness code when the analyst edits the counts.
const ISO4406_UPPER = [
  [0.01, 0], [0.02, 1], [0.04, 2], [0.08, 3], [0.16, 4], [0.32, 5], [0.64, 6],
  [1.3, 7], [2.5, 8], [5, 9], [10, 10], [20, 11], [40, 12], [80, 13], [160, 14],
  [320, 15], [640, 16], [1300, 17], [2500, 18], [5000, 19], [10000, 20],
  [20000, 21], [40000, 22], [80000, 23], [160000, 24], [320000, 25],
  [640000, 26], [1300000, 27], [2500000, 28],
];

export function isoDigit(n) {
  if (n == null || Number.isNaN(n)) return null;
  if (n <= 0) return 0;
  for (const [ub, code] of ISO4406_UPPER) if (n <= ub) return code;
  let ub = 2500000, code = 28;          // above the table: keep doubling
  while (n > ub) { ub *= 2; code++; }
  return code;
}

// Build an ISO 4406 code "p4/p6/p14" from the >4/>6/>14 µm counts (per mL), or
// null if any of the three is missing.
export function isoCodeFromCounts(p4, p6, p14) {
  const a = isoDigit(p4), b = isoDigit(p6), c = isoDigit(p14);
  return (a == null || b == null || c == null) ? null : `${a}/${b}/${c}`;
}

// Worst-component classification: a measured ISO is CRITICAL if any component
// meets/exceeds the profile's critical code, WARNING if any meets/exceeds the
// warn code, else NORMAL.
// A profile's ISO limit is a single anchor code A (for the 4µm / first number);
// the 6µm and 14µm limits are A-1 and A-2. This keeps the first number dominant
// so a borderline 6µm/14µm doesn't push the whole sample up a category.
// Accepts a number (new anchor form) or a legacy {p4,p6,p14} object (uses p4).
export function isoLimits(threshold) {
  const a = typeof threshold === 'number' ? threshold : threshold.p4;
  return { p4: a, p6: a - 1, p14: a - 2 };
}

export function classifyISO(isoCode, profile) {
  const iso = parseISO(isoCode);
  if (!iso) return 'normal';
  // Cumulative counts must decrease with size: >4µm ≥ >6µm ≥ >14µm. A larger
  // code on a finer channel is physically impossible → flag as erroneous.
  if (iso.p4 < iso.p6 || iso.p6 < iso.p14) return 'error';
  const warn = isoLimits(profile.iso.warn);
  const crit = isoLimits(profile.iso.crit);
  if (iso.p4 >= crit.p4 || iso.p6 >= crit.p6 || iso.p14 >= crit.p14) return 'critical';
  if (iso.p4 >= warn.p4 || iso.p6 >= warn.p6 || iso.p14 >= warn.p14) return 'warning';
  return 'normal';
}

export function classifyWater(ppm, profile) {
  if (ppm == null) return 'normal';
  const { warn, crit } = profile.water;
  if (ppm >= crit) return 'critical';
  if (ppm >= warn) return 'warning';
  return 'normal';
}

// The overall sample status is the worse of the two (used for history badges,
// sorting, etc.). Order: critical > warning > normal.
const RANK = { error: 3, critical: 2, warning: 1, normal: 0 };
export function overallStatus(isoLevel, waterLevel) {
  return RANK[isoLevel] >= RANK[waterLevel] ? isoLevel : waterLevel;
}

export function fmtISO(code) {
  return `${code.p4}/${code.p6}/${code.p14}`;
}
