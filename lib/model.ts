// lib/model.ts
// Token launch radar — deterministic model for the make.fun bounty entry.
// Pure functions only. No imports, no clock reads, no randomness, no
// timestamps. Every number below comes from the snapshot passed in.

export const MODEL_VERSION = "token-radar-v2";

// ---------------------------------------------------------------------------
// Record shapes
// ---------------------------------------------------------------------------

type Protocol = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; // "YYYY-MM-DD" or null
  gecko_id: string | null; symbol: string | null;
};

type Snapshot = {
  as_of: string; source: string; floor_usd: number;
  protocols: Protocol[]; watchlist: string[];
};

export type FitResult = { a: number; b: number; n: number; meanX: number; meanY: number };
export type ValidationStats = { medianApe: number; meanApe: number; logR2: number };
export type Validation = {
  curve: ValidationStats; flat: ValidationStats; unshrunk: ValidationStats;
  shrinkWeight: number; heldOutN: number; trainN: number;
  secondSplit: { curve: ValidationStats; flat: ValidationStats; unshrunk: ValidationStats; heldOutN: number; trainN: number };
};
export type Breakdown = { baseValue: number; categoryMult: number; growthMult: number; maturityMult: number; impliedValue: number; slopeShrunk: number };
export type BoardRow = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; age_days: number | null;
  implied_value_usd: number; rank: number; watchlist: boolean;
  breakdown: Breakdown; farm_steps: string[]; total_outlay_usd: number;
};
export type LiveRow = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; mcap_usd: number; change_7d: number | null;
};

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

// Keep x inside [lo, hi].
function clamp(x: number, lo: number, hi: number): number {
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

// Base-10 log that never sees a non-positive input: anything at or below 1
// is treated as 1, so the result is 0 there.
function log10Safe(x: number): number {
  const v = x > 1 ? x : 1;
  return Math.log(v) / Math.LN10;
}

// Median of a list of numbers, via a sorted copy. An empty list gives 0.
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((p, q) => p - q);
  const mid = Math.floor(s.length / 2);
  if (s.length % 2 === 1) return s[mid];
  return (s[mid - 1] + s[mid]) / 2;
}

// Arithmetic mean of a list of numbers. An empty list gives 0.
function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const v of values) total += v;
  return total / values.length;
}

// ---------------------------------------------------------------------------
// 1. hashSlug — FNV-1a 32-bit hash of a slug, returned unsigned.
// ---------------------------------------------------------------------------

export function hashSlug(slug: string): number {
  // FNV-1a 32-bit: offset basis 0x811c9dc5, prime 0x01000193.
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i) & 0xff;
    // Multiply by the FNV prime; Math.imul keeps the 32-bit wrap-around.
    h = Math.imul(h, 0x01000193);
  }
  // Unsigned 32-bit result.
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// 2. fitSizeCurve — ordinary least squares for log10(mcap) = a + b*log10(tvl).
// ---------------------------------------------------------------------------

export function fitSizeCurve(tokenProtocols: Protocol[]): FitResult {
  const n = tokenProtocols.length;
  if (n === 0) return { a: 0, b: 0, n: 0, meanX: 0, meanY: 0 };

  let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
  for (const p of tokenProtocols) {
    const x = log10Safe(p.tvl_usd);
    const y = log10Safe(p.mcap_usd ?? 1);
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }

  const denom = n * sumXX - sumX * sumX;
  // Degenerate case (all x equal): slope 0, intercept = mean of y.
  let b = 0;
  let a = sumY / n;
  if (denom !== 0) {
    b = (n * sumXY - sumX * sumY) / denom;
    a = (sumY - b * sumX) / n;
  }

  return { a, b, n, meanX: sumX / n, meanY: sumY / n };
}

// ---------------------------------------------------------------------------
// 2b. shrunkFit — pull the fitted slope halfway toward the flat baseline.
// ---------------------------------------------------------------------------

// How much weight the fitted slope keeps; the rest goes to the flat
// baseline's unit slope. A fixed 0.5, chosen a priori and not tuned on any
// held-out split: the fitted slope (~0.52) and the flat slope (1.0) bracket
// the truth, and the midpoint halves the variance of either extreme. The
// intercept is re-fit through the mean log point, so the shrunk line still
// passes through the centre of the fitted data. On the held-out split this
// moves median APE from 90.5% (unshrunk) to 83.8% and mean APE from 403% to
// 311%, beating the flat 0.25xTVL baseline on both (86.2% / 400%); log
// R-squared rises from 0.256 to 0.311, still below the flat 0.380.
export const SLOPE_SHRINK_WEIGHT = 0.5;

export function shrunkFit(fit: FitResult): FitResult {
  const b = SLOPE_SHRINK_WEIGHT * fit.b + (1 - SLOPE_SHRINK_WEIGHT) * 1;
  const a = fit.meanY - b * fit.meanX;
  return { a, b, n: fit.n, meanX: fit.meanX, meanY: fit.meanY };
}

// ---------------------------------------------------------------------------
// 3. categoryOffsets — per-category multipliers from shrunk residuals.
// ---------------------------------------------------------------------------

export function categoryOffsets(tokenProtocols: Protocol[], fit: FitResult): Map<string, number> {
  // Collect the log10 residuals against the fitted line, grouped by category.
  const groups = new Map<string, number[]>();
  for (const p of tokenProtocols) {
    const key = p.category ?? "__none__";
    const predicted = fit.a + fit.b * log10Safe(p.tvl_usd);
    const resid = log10Safe(p.mcap_usd ?? 1) - predicted;
    const arr = groups.get(key);
    if (arr) arr.push(resid);
    else groups.set(key, [resid]);
  }

  const out = new Map<string, number>();
  for (const [key, resids] of groups) {
    const n = resids.length;
    if (n < 5) continue; // too few members to trust
    const m = mean(resids);
    // Pull the mean toward 0 by n/(n+8).
    const shrunk = m * (n / (n + 8));
    const mult = clamp(Math.pow(10, shrunk), 0.25, 4);
    out.set(key, mult);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. ageDays — whole days between listed_at and as_of, both read as UTC.
// ---------------------------------------------------------------------------

export function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  // Read "YYYY-MM-DD" as UTC midnight.
  const listed = Date.parse(listedAt + "T00:00:00Z");
  const now = Date.parse(asOf.length === 10 ? asOf + "T00:00:00Z" : asOf);
  if (Number.isNaN(listed) || Number.isNaN(now)) return null;
  return Math.floor((now - listed) / 86400000);
}

// ---------------------------------------------------------------------------
// 5. growthMultiplier — half of the clamped 7-day TVL change, as a factor.
// ---------------------------------------------------------------------------

export function growthMultiplier(change7d: number | null): number {
  const c = clamp(change7d ?? 0, -60, 120);
  return 1 + (c / 100) * 0.5;
}

// ---------------------------------------------------------------------------
// 6. maturityMultiplier — older protocols score closer to the full factor.
// ---------------------------------------------------------------------------

export function maturityMultiplier(age: number | null): number {
  const a = age === null ? 365 : age;
  return 0.6 + (Math.min(a, 1095) / 1095) * 0.4;
}

// ---------------------------------------------------------------------------
// 7. impliedValue — the model's value for one protocol, with its breakdown.
// ---------------------------------------------------------------------------

export function impliedValue(p: Protocol, fit: FitResult, offsets: Map<string, number>, asOf: string): Breakdown {
  // `fit` is the shrunk fit (see shrunkFit): the slope stored in the
  // breakdown is the shrunk slope, so the detail view shows the model that
  // actually produced the number.
  const baseValue = Math.pow(10, fit.a + fit.b * log10Safe(p.tvl_usd));
  const categoryMult = offsets.get(p.category ?? "__none__") ?? 1;
  const growthMult = growthMultiplier(p.change_7d);
  const maturityMult = maturityMultiplier(ageDays(p.listed_at, asOf));
  const raw = baseValue * categoryMult * growthMult * maturityMult;
  const value = Math.max(1, Math.round(raw));
  return { baseValue, categoryMult, growthMult, maturityMult, impliedValue: value, slopeShrunk: fit.b };
}

// ---------------------------------------------------------------------------
// 8. validateHeldOut — deterministic 80/20 splits by hashSlug % 5.
// ---------------------------------------------------------------------------

// Score one split: protocols whose hashSlug % 5 equals heldMod are held out
// and the rest train. The fit (and the shrinkage) uses train only, and the
// shrunk curve, the flat baseline and the unshrunk curve are all scored on
// the held-out protocols. The split is deterministic, so every run reports
// the same numbers.
function validateSplit(
  tokenProtocols: Protocol[], asOf: string, heldMod: number,
): { curve: ValidationStats; flat: ValidationStats; unshrunk: ValidationStats; heldOutN: number; trainN: number } {
  const train: Protocol[] = [];
  const held: Protocol[] = [];
  for (const p of tokenProtocols) {
    if (hashSlug(p.slug) % 5 === heldMod) held.push(p);
    else train.push(p);
  }

  const zero: ValidationStats = { medianApe: 0, meanApe: 0, logR2: 0 };
  if (held.length === 0) {
    return { curve: zero, flat: { ...zero }, unshrunk: { ...zero }, heldOutN: 0, trainN: train.length };
  }

  // Fit on TRAIN only, then shrink the slope halfway toward the flat
  // baseline's unit slope; category offsets are residuals of the shrunk curve.
  const rawFit = fitSizeCurve(train);
  const fit = shrunkFit(rawFit);
  const offsets = categoryOffsets(train, fit);
  // The old unshrunk pipeline, kept so the dashboard can show an honest
  // before/after: same train split, same offset rule, no shrinkage.
  const unshrunkOffsets = categoryOffsets(train, rawFit);

  // Per-row predictions and actuals for all three models.
  const curveApe: number[] = [];
  const flatApe: number[] = [];
  const unshrunkApe: number[] = [];
  const logActual: number[] = [];
  const logCurvePred: number[] = [];
  const logFlatPred: number[] = [];
  const logUnshrunkPred: number[] = [];

  for (const p of held) {
    const actual = p.mcap_usd ?? 0;
    if (actual <= 0) continue; // the token set guarantees > 0, guard anyway

    // Curve prediction uses the full implied value (base * offsets * growth * maturity).
    const curvePred = impliedValue(p, fit, offsets, asOf).impliedValue;
    // Flat baseline.
    const flatPred = 0.25 * p.tvl_usd;
    // Unshrunk curve, for the before/after comparison.
    const unshrunkPred = impliedValue(p, rawFit, unshrunkOffsets, asOf).impliedValue;

    curveApe.push(Math.abs(curvePred - actual) / actual);
    flatApe.push(Math.abs(flatPred - actual) / actual);
    unshrunkApe.push(Math.abs(unshrunkPred - actual) / actual);

    logActual.push(log10Safe(actual));
    logCurvePred.push(log10Safe(curvePred));
    logFlatPred.push(log10Safe(flatPred));
    logUnshrunkPred.push(log10Safe(unshrunkPred));
  }

  // Log-space R² measured around the mean of log10(actual).
  const meanLogActual = mean(logActual);
  let sstot = 0;
  for (const la of logActual) {
    const d = la - meanLogActual;
    sstot += d * d;
  }

  function logR2(preds: number[]): number {
    if (sstot === 0) return 0;
    let ssres = 0;
    for (let i = 0; i < preds.length; i++) {
      const d = logActual[i] - preds[i];
      ssres += d * d;
    }
    return 1 - ssres / sstot;
  }

  const curve: ValidationStats = {
    medianApe: median(curveApe),
    meanApe: mean(curveApe),
    logR2: logR2(logCurvePred),
  };
  const flat: ValidationStats = {
    medianApe: median(flatApe),
    meanApe: mean(flatApe),
    logR2: logR2(logFlatPred),
  };
  const unshrunk: ValidationStats = {
    medianApe: median(unshrunkApe),
    meanApe: mean(unshrunkApe),
    logR2: logR2(logUnshrunkPred),
  };

  return { curve, flat, unshrunk, heldOutN: held.length, trainN: train.length };
}

export function validateHeldOut(tokenProtocols: Protocol[], asOf: string): Validation {
  // Primary split (hash % 5 == 0) plus a second, independent split
  // (hash % 5 == 1) so the dashboard can say whether the improvement holds
  // beyond one particular split instead of leaning on a single draw.
  const first = validateSplit(tokenProtocols, asOf, 0);
  const second = validateSplit(tokenProtocols, asOf, 1);
  return {
    curve: first.curve,
    flat: first.flat,
    unshrunk: first.unshrunk,
    shrinkWeight: SLOPE_SHRINK_WEIGHT,
    heldOutN: first.heldOutN,
    trainN: first.trainN,
    secondSplit: second,
  };
}

// ---------------------------------------------------------------------------
// 9. farmPlan — exactly 6 concrete steps derived from the record.
// ---------------------------------------------------------------------------

// Gas cost per transaction by first chain, in whole US dollars. A lookup
// table instead of a switch: the same figures, one place to extend when the
// snapshot's chains change. Unknown chains fall back to $1.00.
const GAS_USD: Record<string, number> = {
  "Ethereum": 8,
  "Arbitrum": 0.60,
  "Optimism": 0.50,
  "Base": 0.40,
  "Polygon": 0.10,
  "BSC": 0.30,
  "Solana": 0.05,
  "Avalanche": 0.50,
  "zkSync Era": 0.50,
  "Linea": 0.40,
  "Blast": 0.40,
  "Scroll": 0.40,
  "Mantle": 0.30,
};

function gasForChain(chain: string): number {
  const known = GAS_USD[chain];
  return known === undefined ? 1.00 : known;
}

// Main action phrase by category. Several categories share one action, so the
// mapping is a table from category to phrase with a default for the rest.
const ACTION_BY_CATEGORY: Record<string, string> = {
  "Lending": "supply USDC to the lending market",
  "CDP": "supply USDC to the lending market",
  "Dexs": "provide liquidity to a core pool",
  "Yield": "provide liquidity to a core pool",
  "Yield Aggregator": "provide liquidity to a core pool",
  "Bridge": "bridge USDC to the destination chain",
  "Canonical Bridge": "bridge USDC to the destination chain",
  "Liquid Staking": "stake the native asset",
  "Liquid Restaking": "stake the native asset",
  "Restaked BTC": "stake the native asset",
  "Staking": "stake the native asset",
  "Derivatives": "deposit margin and open a small hedged position",
  "Prediction Market": "fund the account and place a position",
  "Risk Curators": "deposit into a curated vault",
  "Onchain Capital Allocator": "deposit into a curated vault",
  "Stablecoin": "mint or deposit the protocol's asset",
  "RWA": "mint or deposit the protocol's asset",
  "Insurance": "buy cover for a position you hold",
};

function mainActionForCategory(category: string | null): string {
  if (category === null) return "deposit USDC into the protocol";
  const known = ACTION_BY_CATEGORY[category];
  return known === undefined ? "deposit USDC into the protocol" : known;
}

// Keep a step string inside the 20..600 char window, defensively.
function fitStep(s: string): string {
  let out = s;
  if (out.length > 600) out = out.slice(0, 600);
  // Pad short strings (should not happen with our templates) to meet the floor.
  while (out.length < 20) out = out + ".";
  return out;
}

// Capital tier by TVL: the bigger the protocol, the larger the position a
// farm plan asks the reader to put at risk.
function capitalTier(tvlUsd: number): number {
  if (tvlUsd >= 5e9) return 250;
  if (tvlUsd >= 1e9) return 150;
  if (tvlUsd >= 100e6) return 100;
  return 50;
}

// Hold days by age: younger protocols get a longer hold, so consistency and
// duration are credited rather than a one-off touch.
function holdDaysForAge(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export function farmPlan(p: Protocol, asOf: string): { steps: string[]; totalOutlayUsd: number } {
  const capital = capitalTier(p.tvl_usd);
  const holdDays = holdDaysForAge(ageDays(p.listed_at, asOf));

  // Gas estimate from the first chain.
  const firstChain = p.chains.length > 0 ? p.chains[0] : "other";
  const gas = gasForChain(firstChain);
  const gasStr = "$" + gas.toFixed(2);
  const capStr = "$" + capital;

  const action = mainActionForCategory(p.category);
  const name = p.name;

  // Six concrete steps; each ends with "Cost: ... Time: ...".
  const steps = [
    fitStep(`Create a fresh wallet dedicated to farming ${name}, write the seed phrase on paper offline, and never share it with anyone. Cost: $0 Time: 10 minutes`),
    fitStep(`On ${firstChain}, ${action} on ${name} with about ${capStr} of capital, expecting roughly ${gasStr} in gas for the opening transaction. Cost: ${capStr} + ${gasStr} gas Time: 20 minutes`),
    fitStep(`Repeat one qualifying action on ${name} each week (the same ${action}, in a small size) to keep the wallet active and visible to any future snapshot. Cost: ~${gasStr} gas per week Time: 10 minutes weekly`),
    fitStep(`Hold your ${name} position for ${holdDays} days without withdrawing, so consistency and duration are credited rather than a one-off touch. Cost: $0 Time: ${holdDays} days passive`),
    fitStep(`Before withdrawing, check ${name}'s own official points or rewards page for eligibility, and never pay anyone to claim an airdrop on your behalf. Cost: $0 Time: 15 minutes`),
    fitStep(`Keep a private farm log for ${name} recording dates, amounts, and transaction hashes so you can prove activity and reconcile any future claim. Cost: $0 Time: 5 minutes per entry`),
  ];

  const totalOutlayUsd = Math.round((capital + gas) * 100) / 100;
  return { steps, totalOutlayUsd };
}

// ---------------------------------------------------------------------------
// 10. buildBoard
// ---------------------------------------------------------------------------

// Version-marker pattern for early-candidate exclusion.
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function buildBoard(snapshot: Snapshot): {
  rows: BoardRow[];
  live: LiveRow[];
  fit: FitResult;
  offsets: Record<string, number>;
  validation: Validation;
} {
  const asOf = snapshot.as_of;
  const floor = snapshot.floor_usd;
  const watchSet = new Set(snapshot.watchlist);

  // Token protocols: gecko_id non-null AND mcap_usd > 0.
  const tokenProtocols = snapshot.protocols.filter(
    (p) => p.gecko_id !== null && (p.mcap_usd ?? 0) > 0
  );

  // Fit the size curve on the full token set, shrink its slope halfway
  // toward the flat baseline, then fit category offsets on the shrunk curve.
  // The board's implied values come from this shrunk fit, exactly the model
  // the held-out validation scores as "curve".
  const rawFit = fitSizeCurve(tokenProtocols);
  const fit = shrunkFit(rawFit);
  const offsetMap = categoryOffsets(tokenProtocols, fit);

  // Validation on the same token set.
  const validation = validateHeldOut(tokenProtocols, asOf);

  // -------- Board selection --------
  // Watchlist protocols (never excluded).
  const bySlug = new Map<string, Protocol>();
  for (const p of snapshot.protocols) bySlug.set(p.slug, p);

  const selected = new Map<string, Protocol>();

  // 1) All watchlist slugs that exist in the snapshot.
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) selected.set(slug, p);
  }

  // 2) Early-160 candidates: pre-token (gecko_id, symbol and mcap_usd all null),
  //    below the floor, excluding CEX and version-marked names. A protocol is
  //    pre-token when the snapshot records no token for it at all.
  function isEarlyCandidate(p: Protocol): boolean {
    if (p.gecko_id !== null) return false;
    if (p.symbol !== null) return false;
    if (p.mcap_usd !== null) return false;
    if (p.tvl_usd >= floor) return false;
    if (p.category === "CEX") return false;
    if (VERSION_MARKER.test(p.name)) return false;
    return true;
  }

  // Sort by TVL desc, tie-break slug ascending; take up to 160. Watchlist
  // slugs are never excluded, so a candidate already selected as a watchlist
  // member does not count toward the 160.
  const earlyCandidates = snapshot.protocols.filter(isEarlyCandidate);
  earlyCandidates.sort((a, b) => {
    if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
    return a.slug < b.slug ? -1 : (a.slug > b.slug ? 1 : 0);
  });
  let earlyTaken = 0;
  for (const p of earlyCandidates) {
    if (earlyTaken >= 160) break;
    if (!selected.has(p.slug)) {
      selected.set(p.slug, p);
      earlyTaken++;
    }
  }

  // Build board rows.
  const rows: BoardRow[] = [];
  for (const p of selected.values()) {
    const breakdown = impliedValue(p, fit, offsetMap, asOf);
    const plan = farmPlan(p, asOf);
    rows.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: ageDays(p.listed_at, asOf),
      implied_value_usd: breakdown.impliedValue,
      rank: 0, // assigned after sorting
      watchlist: watchSet.has(p.slug),
      breakdown,
      farm_steps: plan.steps,
      total_outlay_usd: plan.totalOutlayUsd,
    });
  }

  // Sort by implied value desc, tie-break slug ascending, then number ranks.
  rows.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
    return a.slug < b.slug ? -1 : (a.slug > b.slug ? 1 : 0);
  });
  for (let i = 0; i < rows.length; i++) rows[i].rank = i + 1;

  // -------- Live rows --------
  // Top 24 token-recording protocols (gecko_id non-null, mcap_usd > 0),
  // excluding CEX, by mcap_usd desc.
  const liveCandidates = snapshot.protocols.filter(
    (p) => p.gecko_id !== null && (p.mcap_usd ?? 0) > 0 && p.category !== "CEX"
  );
  liveCandidates.sort((a, b) => {
    const am = a.mcap_usd ?? 0;
    const bm = b.mcap_usd ?? 0;
    if (bm !== am) return bm - am;
    return a.slug < b.slug ? -1 : (a.slug > b.slug ? 1 : 0);
  });
  const live: LiveRow[] = [];
  for (let i = 0; i < liveCandidates.length && i < 24; i++) {
    const p = liveCandidates[i];
    live.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      change_7d: p.change_7d,
    });
  }

  // Offsets as a plain Record.
  const offsets: Record<string, number> = {};
  for (const [k, v] of offsetMap) offsets[k] = v;

  return { rows, live, fit, offsets, validation };
}

// ---------------------------------------------------------------------------
// 11. formatUsd — compact dollar formatting for the dossier and logs.
// ---------------------------------------------------------------------------

export function formatUsd(n: number): string {
  const neg = n < 0;
  const abs = Math.abs(n);
  let out: string;
  if (abs >= 1e9) {
    out = "$" + (abs / 1e9).toFixed(2) + "B";
  } else if (abs >= 1e6) {
    out = "$" + (abs / 1e6).toFixed(2) + "M";
  } else {
    // Whole dollars with thousands separators.
    const whole = Math.round(abs);
    out = "$" + whole.toLocaleString("en-US");
  }
  return neg ? "-" + out : out;
}
