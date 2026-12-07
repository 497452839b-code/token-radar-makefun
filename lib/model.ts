// lib/model.ts
// Token launch radar — pure, deterministic model for make.fun bounty entry.
// No imports. No Date.now / Math.random / timestamps. All math in plain JS.

export const MODEL_VERSION = "token-radar-v1";

// ---------------------------------------------------------------------------
// Types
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

export type FitResult = { a: number; b: number; n: number };
export type ValidationStats = { medianApe: number; meanApe: number; logR2: number };
export type Validation = { curve: ValidationStats; flat: ValidationStats; heldOutN: number; trainN: number };
export type Breakdown = { baseValue: number; categoryMult: number; growthMult: number; maturityMult: number; impliedValue: number };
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
// Small math helpers
// ---------------------------------------------------------------------------

// Clamp x to [lo, hi].
function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : (x > hi ? hi : x);
}

// Safe base-10 log that never takes log of <= 0 (treat as log10(1) = 0 floor at 1).
function log10Safe(x: number): number {
  const v = x > 1 ? x : 1;
  return Math.log(v) / Math.LN10;
}

// Median of a numeric array (sorted copy). Empty -> 0.
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((p, q) => p - q);
  const mid = Math.floor(s.length / 2);
  if (s.length % 2 === 1) return s[mid];
  return (s[mid - 1] + s[mid]) / 2;
}

// Mean of a numeric array. Empty -> 0.
function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

// ---------------------------------------------------------------------------
// 1. hashSlug — FNV-1a 32-bit, returned unsigned.
// ---------------------------------------------------------------------------

export function hashSlug(slug: string): number {
  // FNV-1a 32-bit parameters.
  let hash = 0x811c9dc5; // offset basis
  for (let i = 0; i < slug.length; i++) {
    hash ^= slug.charCodeAt(i) & 0xff;
    // hash *= 16777619 (FNV prime), with 32-bit overflow via Math.imul.
    hash = Math.imul(hash, 0x01000193);
  }
  // Convert to unsigned 32-bit.
  return hash >>> 0;
}

// ---------------------------------------------------------------------------
// 2. fitSizeCurve — OLS of log10(mcap) = a + b*log10(tvl).
// ---------------------------------------------------------------------------

export function fitSizeCurve(tokenProtocols: Protocol[]): FitResult {
  const n = tokenProtocols.length;
  if (n === 0) return { a: 0, b: 0, n: 0 };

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
  // If denominator is 0 (degenerate x), slope 0 and intercept = mean of y.
  let b = 0;
  let a = sumY / n;
  if (denom !== 0) {
    b = (n * sumXY - sumX * sumY) / denom;
    a = (sumY - b * sumX) / n;
  }

  return { a, b, n };
}

// ---------------------------------------------------------------------------
// 3. categoryOffsets — per-category shrunk residual multipliers.
// ---------------------------------------------------------------------------

export function categoryOffsets(tokenProtocols: Protocol[], fit: FitResult): Map<string, number> {
  // Group residuals (in log10 space) by category key.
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
    if (n < 5) continue; // too few to trust
    const m = mean(resids);
    // Shrink the mean toward 0 by n/(n+8).
    const shrunk = m * (n / (n + 8));
    const mult = clamp(Math.pow(10, shrunk), 0.25, 4);
    out.set(key, mult);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. ageDays — whole days from listed_at to as_of (UTC).
// ---------------------------------------------------------------------------

export function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  // Parse "YYYY-MM-DD" as UTC midnight.
  const listed = Date.parse(listedAt + "T00:00:00Z");
  const now = Date.parse(asOf.length === 10 ? asOf + "T00:00:00Z" : asOf);
  if (Number.isNaN(listed) || Number.isNaN(now)) return null;
  return Math.floor((now - listed) / 86400000);
}

// ---------------------------------------------------------------------------
// 5. growthMultiplier
// ---------------------------------------------------------------------------

export function growthMultiplier(change7d: number | null): number {
  const c = clamp(change7d ?? 0, -60, 120);
  return 1 + (c / 100) * 0.5;
}

// ---------------------------------------------------------------------------
// 6. maturityMultiplier
// ---------------------------------------------------------------------------

export function maturityMultiplier(age: number | null): number {
  const a = age === null ? 365 : age;
  return 0.6 + (Math.min(a, 1095) / 1095) * 0.4;
}

// ---------------------------------------------------------------------------
// 7. impliedValue
// ---------------------------------------------------------------------------

export function impliedValue(p: Protocol, fit: FitResult, offsets: Map<string, number>, asOf: string): Breakdown {
  const baseValue = Math.pow(10, fit.a + fit.b * log10Safe(p.tvl_usd));
  const categoryMult = offsets.get(p.category ?? "__none__") ?? 1;
  const growthMult = growthMultiplier(p.change_7d);
  const maturityMult = maturityMultiplier(ageDays(p.listed_at, asOf));
  const raw = baseValue * categoryMult * growthMult * maturityMult;
  const value = Math.max(1, Math.round(raw));
  return { baseValue, categoryMult, growthMult, maturityMult, impliedValue: value };
}

// ---------------------------------------------------------------------------
// 8. validateHeldOut — deterministic 80/20 split by hashSlug % 5.
// ---------------------------------------------------------------------------

export function validateHeldOut(tokenProtocols: Protocol[], asOf: string): Validation {
  const train: Protocol[] = [];
  const held: Protocol[] = [];
  for (const p of tokenProtocols) {
    if (hashSlug(p.slug) % 5 === 0) held.push(p);
    else train.push(p);
  }

  const zero: ValidationStats = { medianApe: 0, meanApe: 0, logR2: 0 };
  if (held.length === 0) {
    return { curve: zero, flat: { ...zero }, heldOutN: 0, trainN: train.length };
  }

  // Fit curve and offsets on TRAIN only.
  const fit = fitSizeCurve(train);
  const offsets = categoryOffsets(train, fit);

  // Collect per-row predictions and actuals.
  const curveApe: number[] = [];
  const flatApe: number[] = [];
  const logActual: number[] = [];
  const logCurvePred: number[] = [];
  const logFlatPred: number[] = [];

  for (const p of held) {
    const actual = p.mcap_usd ?? 0;
    if (actual <= 0) continue; // token set guarantees > 0, but guard anyway

    // Curve prediction uses full implied value (base * offsets * growth * maturity).
    const curvePred = impliedValue(p, fit, offsets, asOf).impliedValue;
    // Flat baseline.
    const flatPred = 0.25 * p.tvl_usd;

    curveApe.push(Math.abs(curvePred - actual) / actual);
    flatApe.push(Math.abs(flatPred - actual) / actual);

    logActual.push(log10Safe(actual));
    logCurvePred.push(log10Safe(curvePred));
    logFlatPred.push(log10Safe(flatPred));
  }

  // Log-space R² around the mean of log10(actual).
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

  return { curve, flat, heldOutN: held.length, trainN: train.length };
}

// ---------------------------------------------------------------------------
// 9. farmPlan — exactly 6 concrete steps derived from the record.
// ---------------------------------------------------------------------------

// Gas cost per transaction by first chain.
function gasForChain(chain: string): number {
  switch (chain) {
    case "Ethereum": return 8;
    case "Arbitrum": return 0.60;
    case "Optimism": return 0.50;
    case "Base": return 0.40;
    case "Polygon": return 0.10;
    case "BSC": return 0.30;
    case "Solana": return 0.05;
    case "Avalanche": return 0.50;
    case "zkSync Era": return 0.50;
    case "Linea": return 0.40;
    case "Blast": return 0.40;
    case "Scroll": return 0.40;
    case "Mantle": return 0.30;
    default: return 1.00;
  }
}

// Main action phrase by category.
function mainActionForCategory(category: string | null): string {
  switch (category) {
    case "Lending":
    case "CDP":
      return "supply USDC to the lending market";
    case "Dexs":
    case "Yield":
    case "Yield Aggregator":
      return "provide liquidity to a core pool";
    case "Bridge":
    case "Canonical Bridge":
      return "bridge USDC to the destination chain";
    case "Liquid Staking":
    case "Liquid Restaking":
    case "Restaked BTC":
    case "Staking":
      return "stake the native asset";
    case "Derivatives":
      return "deposit margin and open a small hedged position";
    case "Prediction Market":
      return "fund the account and place a position";
    case "Risk Curators":
    case "Onchain Capital Allocator":
      return "deposit into a curated vault";
    case "Stablecoin":
    case "RWA":
      return "mint or deposit the protocol's asset";
    case "Insurance":
      return "buy cover for a position you hold";
    default:
      return "deposit USDC into the protocol";
  }
}

// Clamp a step string to the 20..600 char window defensively.
function fitStep(s: string): string {
  let out = s;
  if (out.length > 600) out = out.slice(0, 600);
  // Pad short strings (should not happen with our templates) to meet the floor.
  while (out.length < 20) out = out + ".";
  return out;
}

export function farmPlan(p: Protocol, asOf: string): { steps: string[]; totalOutlayUsd: number } {
  // Capital tier by TVL.
  let capital = 50;
  if (p.tvl_usd >= 5e9) capital = 250;
  else if (p.tvl_usd >= 1e9) capital = 150;
  else if (p.tvl_usd >= 100e6) capital = 100;

  // Hold days by age.
  const age = ageDays(p.listed_at, asOf);
  let holdDays = 45;
  if (age === null) holdDays = 45;
  else if (age < 180) holdDays = 60;
  else if (age < 365) holdDays = 45;
  else holdDays = 30;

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

// Version-marker regex for early-candidate exclusion.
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

  // Fit curve and offsets on the full token set.
  const fit = fitSizeCurve(tokenProtocols);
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
  //    below the floor, excluding CEX and version-marked names.
  //    Watchlist slugs are never excluded, so skip any candidate already selected
  //    as a watchlist member when counting toward the 160.
  const earlyCandidates = snapshot.protocols.filter((p) => {
    if (p.gecko_id !== null) return false;
    if (p.symbol !== null) return false;
    if (p.mcap_usd !== null) return false;
    if (p.tvl_usd >= floor) return false;
    if (p.category === "CEX") return false;
    if (VERSION_MARKER.test(p.name)) return false;
    return true;
  });

  // Sort by TVL desc, tie-break slug ascending; take up to 160.
  earlyCandidates.sort((a, b) => {
    if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
    return a.slug < b.slug ? -1 : (a.slug > b.slug ? 1 : 0);
  });
  let earlyTaken = 0;
  for (let i = 0; i < earlyCandidates.length && earlyTaken < 160; i++) {
    const p = earlyCandidates[i];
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

  // Sort by implied value desc, tie-break slug ascending.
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
// 11. formatUsd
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
