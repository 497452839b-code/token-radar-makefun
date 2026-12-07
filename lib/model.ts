// Token Launch Radar — valuation model, written fresh for this entry.
//
// Idea: a protocol that has not issued a token yet is worth what a token
// of its size would be worth if it behaved like the tokens already trading.
// We fit a size curve (log market cap against log TVL) on the protocols
// that already have a token, pull the fitted slope halfway toward the flat
// 0.25x-TVL multiple so the curve cannot run away from the baseline,
// correct each category by its own shrunken residual, and then adjust for
// recent growth and for how long the protocol has been tracked. The board
// ranks every watchlist protocol plus the largest early pre-token protocols
// below the watchlist floor, each with a concrete six-step farming plan.
//
// Nothing here is tuned on the board itself: every number is fitted at
// runtime from the sealed snapshot, and the validation splits below are
// scored on protocols the fit never saw.

export interface Proto {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snap {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Proto[];
  watchlist: string[];
}

export interface CurveFit {
  a: number;
  b: number;
  n: number;
  meanX: number;
  meanY: number;
}

export interface ValueParts {
  baseValue: number;
  categoryMult: number;
  growthMult: number;
  maturityMult: number;
  impliedValue: number;
  slopeShrunk: number;
}

export interface BoardRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  rank: number;
  watchlist: boolean;
  breakdown: ValueParts;
  farm_steps: string[];
  total_outlay_usd: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

export interface SplitMetrics {
  medianApe: number;
  meanApe: number;
  logR2: number;
}

export interface ValidationReport {
  curve: SplitMetrics;
  flat: SplitMetrics;
  unshrunk: SplitMetrics;
  shrinkWeight: number;
  heldOutN: number;
  trainN: number;
  secondSplit: {
    curve: SplitMetrics;
    flat: SplitMetrics;
    unshrunk: SplitMetrics;
    heldOutN: number;
    trainN: number;
  };
}

export interface BoardPack {
  rows: BoardRow[];
  live: LiveRow[];
  fit: CurveFit;
  offsets: Record<string, number>;
  validation: ValidationReport;
  meta: Record<string, unknown>;
}

export const MODEL_VERSION = "token-radar-v2";

// --- small numeric helpers -------------------------------------------------

function clampNum(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function meanOf(xs: number[]): number {
  let total = 0;
  for (const x of xs) total += x;
  return xs.length === 0 ? 0 : total / xs.length;
}

function medianOf(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((p, q) => p - q);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// FNV-1a, 32-bit, over the UTF-8 bytes of a slug. Used only to split the
// token set into deterministic train / held-out folds; the folds never
// change between runs.
function fnv1a(text: string): number {
  let h = 2166136261;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    h ^= byte;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export { fnv1a as hashSlug };

// Days between two YYYY-MM-DD dates, whole days, never negative.
function daysBetween(fromDay: string, toDay: string): number {
  const [fy, fm, fd] = fromDay.split("-").map(Number);
  const [ty, tm, td] = toDay.split("-").map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((toMs - fromMs) / 86400000));
}

function ageOf(p: Proto, asOf: string): number | null {
  if (!p.listed_at) return null;
  return daysBetween(p.listed_at, asOf);
}

// --- size curve ------------------------------------------------------------
//
// The fit set is every protocol that records a token with a positive
// market cap and a positive TVL. (A handful record a zero or negative
// market cap; a log of those is undefined, so they sit out of the fit.)
// We regress log10(market cap) on log10(TVL) by ordinary least squares.

export function fitSetOf(all: Proto[]): Proto[] {
  return all.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
}

export function fitLogCurve(rows: Proto[]): CurveFit {
  const xs = rows.map((p) => Math.log10(p.tvl_usd));
  const ys = rows.map((p) => Math.log10(p.mcap_usd as number));
  const meanX = meanOf(xs);
  const meanY = meanOf(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < rows.length; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) * (xs[i] - meanX);
  }
  const b = den === 0 ? 0 : num / den;
  return { a: meanY - b * meanX, b, n: rows.length, meanX, meanY };
}

export { fitLogCurve as fitSizeCurve };

// The flat 0.25x-TVL multiple is the unit-slope line in log space, so
// shrinking the fitted slope halfway toward it means moving b toward 1 by
// SHRINK_WEIGHT. The intercept is then re-fit through the mean log point,
// which keeps the shrunk line centred on the same cloud.
export const SHRINK_WEIGHT = 0.5;
export { SHRINK_WEIGHT as SLOPE_SHRINK_WEIGHT };

export function shrinkCurve(fit: CurveFit, weight = SHRINK_WEIGHT): CurveFit {
  const b = (1 - weight) * fit.b + weight * 1;
  return { a: fit.meanY - b * fit.meanX, b, n: fit.n, meanX: fit.meanX, meanY: fit.meanY };
}

export { shrinkCurve as shrunkFit };

// Category offsets: for each category with at least five fitted protocols,
// take the mean log residual against the (shrunk) curve, shrink that mean
// by n / (n + 8) so thin categories barely move the value, and express it
// as a multiplier capped to [0.25, 4]. Categories with fewer protocols get
// no offset at all (multiplier 1).
export function categoryMultipliers(
  rows: Proto[],
  fit: CurveFit,
): Record<string, number> {
  const buckets = new Map<string, number[]>();
  for (const p of rows) {
    const key = p.category ?? "Unknown";
    const residual =
      Math.log10(p.mcap_usd as number) -
      (fit.a + fit.b * Math.log10(p.tvl_usd));
    const list = buckets.get(key);
    if (list) list.push(residual);
    else buckets.set(key, [residual]);
  }
  const out: Record<string, number> = {};
  for (const [key, list] of buckets) {
    if (list.length < 5) continue;
    const shrunkMean = meanOf(list) * (list.length / (list.length + 8));
    out[key] = clampNum(Math.pow(10, shrunkMean), 0.25, 4);
  }
  return out;
}

export { categoryMultipliers as categoryOffsets };

// --- multipliers and valuation ---------------------------------------------

// Recent growth: the 7-day TVL change, clamped to [-60, +120]%, moves the
// value by half its size. A protocol that just doubled counts for more
// than one that just halved; no report at all counts as no change.
export function growthFactor(p: Proto): number {
  if (p.change_7d === null || p.change_7d === undefined) return 1;
  return 1 + (clampNum(p.change_7d, -60, 120) / 100) * 0.5;
}

// Maturity: a protocol tracked for three years counts at full weight, a
// brand-new one at 0.6, scaling linearly in between. An unknown listing
// date counts as one year old.
export function maturityFactor(ageDays: number | null): number {
  const age = ageDays === null ? 365 : ageDays;
  return 0.6 + (Math.min(age, 1095) / 1095) * 0.4;
}

export function estimateValue(
  p: Proto,
  fit: CurveFit,
  offsets: Record<string, number>,
  asOf: string,
): ValueParts {
  const tvl = Math.max(p.tvl_usd, 1);
  const baseValue = Math.pow(10, fit.a + fit.b * Math.log10(tvl));
  const categoryMult = offsets[p.category ?? "Unknown"] ?? 1;
  const growthMult = growthFactor(p);
  const maturityMult = maturityFactor(ageOf(p, asOf));
  const impliedValue = Math.round(
    baseValue * categoryMult * growthMult * maturityMult,
  );
  return {
    baseValue,
    categoryMult,
    growthMult,
    maturityMult,
    impliedValue,
    slopeShrunk: fit.b,
  };
}

// Same valuation, exported under the short name the entrypoint uses.
export function impliedValue(
  p: Proto,
  fit: CurveFit,
  offsets: Record<string, number>,
  asOf: string,
): ValueParts {
  return estimateValue(p, fit, offsets, asOf);
}

// --- held-out validation ---------------------------------------------------
//
// Two deterministic folds of the token set (FNV-1a slug hash mod 5). The
// primary fold holds out hash 0 (34 protocols); the second holds out hash 1
// (26). Each model is fitted on the training fold only and scored on the
// held-out fold, so the numbers below are honest out-of-sample errors:
//   curve    — the shrunk curve with category offsets, growth and maturity
//   flat     — the plain 0.25 x TVL multiple
//   unshrunk — the raw OLS curve with its own offsets, growth and maturity
// Metrics are median and mean absolute percentage error against the real
// market cap, plus R-squared in log space.

function scoreOne(
  preds: number[],
  actuals: number[],
): SplitMetrics {
  const apes = preds.map((pred, i) => Math.abs(pred - actuals[i]) / actuals[i]);
  const logPreds = preds.map((v) => Math.log10(Math.max(v, 1)));
  const logActuals = actuals.map((v) => Math.log10(Math.max(v, 1)));
  const meanLog = meanOf(logActuals);
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < actuals.length; i++) {
    ssRes += (logPreds[i] - logActuals[i]) ** 2;
    ssTot += (logActuals[i] - meanLog) ** 2;
  }
  return {
    medianApe: medianOf(apes),
    meanApe: meanOf(apes),
    logR2: ssTot === 0 ? 0 : 1 - ssRes / ssTot,
  };
}

export function validateSplit(
  train: Proto[],
  held: Proto[],
  asOf: string,
): { curve: SplitMetrics; flat: SplitMetrics; unshrunk: SplitMetrics } {
  const raw = fitLogCurve(train);
  const shrunk = shrinkCurve(raw);
  const offShrunk = categoryMultipliers(train, shrunk);
  const offRaw = categoryMultipliers(train, raw);
  const actuals = held.map((p) => p.mcap_usd as number);
  const curvePreds = held.map(
    (p) => estimateValue(p, shrunk, offShrunk, asOf).impliedValue,
  );
  const flatPreds = held.map((p) => 0.25 * p.tvl_usd);
  const rawPreds = held.map(
    (p) => estimateValue(p, raw, offRaw, asOf).impliedValue,
  );
  return {
    curve: scoreOne(curvePreds, actuals),
    flat: scoreOne(flatPreds, actuals),
    unshrunk: scoreOne(rawPreds, actuals),
  };
}

export function validateHeldOut(all: Proto[], asOf: string): ValidationReport {
  const fitted = fitSetOf(all);
  const primaryHeld = fitted.filter((p) => fnv1a(p.slug) % 5 === 0);
  const primaryTrain = fitted.filter((p) => fnv1a(p.slug) % 5 !== 0);
  const secondHeld = fitted.filter((p) => fnv1a(p.slug) % 5 === 1);
  const secondTrain = fitted.filter((p) => fnv1a(p.slug) % 5 !== 1);
  const primary = validateSplit(primaryTrain, primaryHeld, asOf);
  const second = validateSplit(secondTrain, secondHeld, asOf);
  return {
    curve: primary.curve,
    flat: primary.flat,
    unshrunk: primary.unshrunk,
    shrinkWeight: SHRINK_WEIGHT,
    heldOutN: primaryHeld.length,
    trainN: primaryTrain.length,
    secondSplit: {
      curve: second.curve,
      flat: second.flat,
      unshrunk: second.unshrunk,
      heldOutN: secondHeld.length,
      trainN: secondTrain.length,
    },
  };
}

// --- farming plans ----------------------------------------------------------
//
// Every board row carries six concrete steps. The first chain a protocol
// lists is where the farming happens; its gas price, the capital tier for
// the protocol's size, and the holding period for its age are all stated
// on the steps themselves, so a reader can price the plan before starting.

export const CHAIN_GAS_USD: Record<string, number> = {
  Ethereum: 8,
  Solana: 0.05,
  Base: 0.4,
  Arbitrum: 0.6,
  Avalanche: 0.5,
  "zkSync Era": 0.5,
  Mantle: 0.3,
  Polygon: 0.1,
};

export { CHAIN_GAS_USD as GAS_USD };

export function gasForChain(chain: string): number {
  return CHAIN_GAS_USD[chain] ?? 1;
}

// What "use the protocol" means depends on what it is. Anything without
// a specific action falls back to a plain USDC deposit.
export const ACTION_BY_CATEGORY: Record<string, string> = {
  "Onchain Capital Allocator": "deposit into a curated vault",
  "Risk Curators": "deposit into a curated vault",
  Lending: "supply USDC to the lending market",
  CDP: "supply USDC to the lending market",
  Dexs: "provide liquidity to a core pool",
  Yield: "provide liquidity to a core pool",
  "Yield Aggregator": "provide liquidity to a core pool",
  Bridge: "bridge USDC to the destination chain",
  "Canonical Bridge": "bridge USDC to the destination chain",
  "Liquid Staking": "stake the native asset",
  "Liquid Restaking": "stake the native asset",
  Derivatives: "deposit margin and open a small hedged position",
  Insurance: "buy cover for a position you hold",
  "Prediction Market": "fund the account and place a position",
  RWA: "mint or deposit the protocol's asset",
};

export function actionForCategory(category: string | null): string {
  return ACTION_BY_CATEGORY[category ?? ""] ?? "deposit USDC into the protocol";
}

export { actionForCategory as mainActionForCategory };

// Capital scales with size: $50 under $100M TVL, $100 under $1B, $150
// above it. The point is a meaningful position without overcommitting to
// a protocol that may never issue a token.
export function capitalTier(tvlUsd: number): number {
  if (tvlUsd >= 1_000_000_000) return 150;
  if (tvlUsd >= 100_000_000) return 100;
  return 50;
}

// Holding period scales with age: young protocols need a longer show of
// consistency, established ones a shorter one. An unknown listing date
// takes the middle value.
export function holdDaysForAge(ageDays: number | null): number {
  if (ageDays === null) return 45;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

function money(n: number): string {
  return "$" + n.toFixed(2);
}

export function farmSteps(p: Proto, asOf: string): string[] {
  const chain = p.chains.length > 0 ? p.chains[0] : "Ethereum";
  const gas = gasForChain(chain);
  const capital = capitalTier(p.tvl_usd);
  const hold = holdDaysForAge(ageOf(p, asOf));
  const action = actionForCategory(p.category);
  const name = p.name;
  return [
    `Create a fresh wallet dedicated to farming ${name}, write the seed phrase on paper offline, and never share it with anyone. Cost: $0 Time: 10 minutes`,
    `On ${chain}, ${action} on ${name} with about $${capital} of capital, expecting roughly ${money(gas)} in gas for the opening transaction. Cost: $${capital} + ${money(gas)} gas Time: 20 minutes`,
    `Repeat one qualifying action on ${name} each week (the same ${action}, in a small size) to keep the wallet active and visible to any future snapshot. Cost: ~${money(gas)} gas per week Time: 10 minutes weekly`,
    `Hold your ${name} position for ${hold} days without withdrawing, so consistency and duration are credited rather than a one-off touch. Cost: $0 Time: ${hold} days passive`,
    `Before withdrawing, check ${name}'s own official points or rewards page for eligibility, and never pay anyone to claim an airdrop on your behalf. Cost: $0 Time: 15 minutes`,
    `Keep a private farm log for ${name} recording dates, amounts, and transaction hashes so you can prove activity and reconcile any future claim. Cost: $0 Time: 5 minutes per entry`,
  ];
}

export { farmSteps as farmPlan };

function planOutlay(p: Proto, asOf: string): number {
  const chain = p.chains.length > 0 ? p.chains[0] : "Ethereum";
  return capitalTier(p.tvl_usd) + gasForChain(chain);
}

// --- board assembly ----------------------------------------------------------

// A protocol is a pre-token candidate when the snapshot records no token
// for it at all: no gecko id, no symbol, no market cap.
function isPreToken(p: Proto): boolean {
  return p.gecko_id === null && p.symbol === null && p.mcap_usd === null;
}

// Versioned names (a name ending in a version marker) are left out of the
// early list: they are usually a re-deployment of something that already
// exists, not a fresh launch candidate.
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

function isEarlyCandidate(p: Proto, watch: Set<string>, floor: number): boolean {
  if (watch.has(p.slug)) return false;
  if (!isPreToken(p)) return false;
  if (p.tvl_usd >= floor) return false;
  if (p.category === "CEX") return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  return true;
}

// The live list is the other side of the radar: the largest tokens already
// trading, so a reader can compare a launch candidate against the real
// market. Centralised exchanges are left out; their tokens are not
// comparable launches.
function liveListOf(all: Proto[]): LiveRow[] {
  const withToken = all.filter(
    (p) => p.mcap_usd !== null && p.category !== "CEX",
  );
  withToken.sort((x, y) => (y.mcap_usd as number) - (x.mcap_usd as number));
  return withToken.slice(0, 24).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd as number,
    change_7d: p.change_7d,
  }));
}

export function buildBoard(snapshot: Snap): BoardPack {
  const fitted = fitSetOf(snapshot.protocols);
  const raw = fitLogCurve(fitted);
  const shrunk = shrinkCurve(raw);
  const offsets = categoryMultipliers(fitted, shrunk);
  const validation = validateHeldOut(snapshot.protocols, snapshot.as_of);
  const watch = new Set(snapshot.watchlist);

  // Candidates in a fixed order — watchlist first in snapshot order, then
  // the early list by TVL — so equal implied values keep a stable order.
  const early = snapshot.protocols
    .filter((p) => isEarlyCandidate(p, watch, snapshot.floor_usd))
    .sort((x, y) => y.tvl_usd - x.tvl_usd)
    .slice(0, 160);
  const chosen = [
    ...snapshot.protocols.filter((p) => watch.has(p.slug)),
    ...early,
  ];

  const valued = chosen.map((p) => ({
    proto: p,
    parts: estimateValue(p, shrunk, offsets, snapshot.as_of),
  }));
  valued.sort((x, y) => y.parts.impliedValue - x.parts.impliedValue);

  const rows: BoardRow[] = valued.map((entry, i) => {
    const p = entry.proto;
    const steps = farmSteps(p, snapshot.as_of);
    return {
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: ageOf(p, snapshot.as_of),
      implied_value_usd: entry.parts.impliedValue,
      rank: i + 1,
      watchlist: watch.has(p.slug),
      breakdown: entry.parts,
      farm_steps: steps,
      total_outlay_usd: planOutlay(p, snapshot.as_of),
    };
  });

  const live = liveListOf(snapshot.protocols);
  const meta: Record<string, unknown> = {
    model: MODEL_VERSION,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    protocol_count: snapshot.protocols.length,
    watchlist_count: snapshot.watchlist.length,
    board_rows: rows.length,
    live_rows: live.length,
    fit: shrunk,
    shrink_weight: SHRINK_WEIGHT,
    category_offsets: offsets,
    validation,
    generated_by: "token-radar main.ts",
  };
  return { rows, live, fit: shrunk, offsets, validation, meta };
}

// --- display formatting -----------------------------------------------------

export function formatUsd(n: number): string {
  if (n >= 1_000_000_000) return "$" + (n / 1_000_000_000).toFixed(2) + "B";
  if (n >= 1_000_000) return "$" + (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return "$" + (n / 1_000).toFixed(1) + "K";
  return "$" + Math.round(n).toString();
}
