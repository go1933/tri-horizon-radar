// Tri-horizon token radar: one sealed snapshot in, one ranked board out.
//
// The question this radar answers differently: not "what is the token odds?" but "odds at which
// age horizon, and do the horizons agree?" Every ranked row carries three figures side by side.
// Each is an age-conditioned prevalence, stated plainly: among dated peers at least that old
// (12 months, 24 months, any age), the modeled share that carries a token today, given today's
// record (log TVL, 7-day growth, log age, chain count). That is not a forecast of a launch inside
// the next 12 or 24 months, and the features are today's, so for tokened peers they partly
// reflect life after launch. Each horizon is fitted separately, validated held-out, and the three
// are reconciled monotone per row, which makes the 24-month headline the middle of the three fits.
// Implied value is stated per horizon; the headline rank uses the 24-month figure.
//
//   launch value   = exp(a + b * ln TVL)        Huber fit on the 128 tokened peers with a market cap
//   odds(H)        = ridge logistic(features)    fitted on dated peers aged at least H; features add
//                    smoothed category and chain token-share encodings (leave-one-out, so a peer
//                    never encodes its own label) to size, growth and age
//   implied(H)     = launch value x odds(H)      headline H = 24 months
//   farm(ticket)   = 6% pool, pro-rata share     tickets $1k / $5k / $25k in one table
//
// No protocol name is ever special-cased: the same functions score every row. Everything is
// deterministic: fixed iteration counts, slug tie-breaks, and one seeded PRNG (mulberry32, seed
// 20261211) whose draw order is stated where it is used.

import { createHash } from 'node:crypto';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'tri-horizon-2';

/** Categories set aside, not ranked: bridges and wrappers whose token decision belongs to another
 * asset or chain, receipt-token staking products whose tradable claim already exists, chains,
 * indexes, and exchanges. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Stablecoin Wrapper', 'Anchor BTC', 'Decentralized BTC', 'Restaked BTC',
  'Liquid Staking', 'Liquid Restaking', 'Staking Pool', 'Restaking',
  'Chain', 'Indexes', 'CEX',
]);

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether the board may rank a protocol: pre-token, own token decision, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !EXCLUDED_CATEGORIES.has(p.category ?? '') && !VERSIONED.test(p.name);
}

const DAY_MS = 86_400_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Whole days from listed_at to as_of; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** mulberry32: the one PRNG, seeded once per build; draw order is stated at each use. */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- size curve

interface CurvePeer { slug: string; tvl: number; mcap: number; listedAt: string | null }

/** Tokened peers with a positive market cap: the size curve's training set. */
function curvePeers(snapshot: Snapshot): CurvePeer[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({ slug: p.slug, tvl: p.tvl_usd, mcap: p.mcap_usd!, listedAt: p.listed_at }))
    .sort((a, b) => (a.slug < b.slug ? -1 : 1));
}

/** Weighted least squares for ln(mcap) = a + b ln(tvl); weights from the Huber step. */
function wls(peers: CurvePeer[], weights: number[]): { a: number; b: number } {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  peers.forEach((p, i) => {
    const w = weights[i]!, x = Math.log(p.tvl), y = Math.log(p.mcap);
    sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
  });
  const den = sw * sxx - sx * sx;
  const b = den === 0 ? 0 : (sw * sxy - sx * sy) / den;
  return { a: (sy - b * sx) / sw, b };
}

/** Huber IRLS (k = 1.345 on the MAD scale), 25 fixed iterations: robust to the mega-cap outliers. */
function fitCurve(peers: CurvePeer[]): { a: number; b: number } {
  let fit = wls(peers, peers.map(() => 1));
  for (let iter = 0; iter < 25; iter++) {
    const resid = peers.map((p) => Math.log(p.mcap) - (fit.a + fit.b * Math.log(p.tvl)));
    const sorted = [...resid].sort((x, y) => x - y);
    const med = sorted[Math.floor(sorted.length / 2)]!;
    const mad = [...resid].map((r) => Math.abs(r - med)).sort((x, y) => x - y)[Math.floor(resid.length / 2)]!;
    const scale = Math.max(1.4826 * mad, 1e-6);
    const weights = resid.map((r) => {
      const u = Math.abs(r - med) / (1.345 * scale);
      return u <= 1 ? 1 : 1 / u;
    });
    fit = wls(peers, weights);
  }
  return fit;
}

/** Median multiplicative miss of a predictor over peers: median(max(pred/actual, actual/pred)). */
function medianMiss(peers: CurvePeer[], predict: (p: CurvePeer) => number): number {
  const misses = peers.map((p) => {
    const pred = predict(p);
    return Math.max(pred / p.mcap, p.mcap / pred);
  }).sort((x, y) => x - y);
  return misses[Math.floor(misses.length / 2)]!;
}

// ---------------------------------------------------------------- token odds

type Horizon = '12mo' | '24mo' | 'ever';
const HORIZON_DAYS: Record<Horizon, number> = { '12mo': 365, '24mo': 730, ever: 0 };

interface OddsPeer { slug: string; p: SnapshotProtocol; y: number }

/** Dated peers old enough to have lived the horizon; label = carries a token today. */
function oddsPeers(snapshot: Snapshot, horizon: Horizon): OddsPeer[] {
  const minAge = HORIZON_DAYS[horizon];
  return snapshot.protocols
    .filter((p) => {
      const age = ageDays(snapshot.as_of, p.listed_at);
      return age !== null && age >= minAge;
    })
    .map((p) => ({ slug: p.slug, p, y: isPreToken(p) ? 0 : 1 }))
    .sort((a, b) => (a.slug < b.slug ? -1 : 1));
}

type Encoder = (p: SnapshotProtocol) => number;

/**
 * Smoothed target encoding: the token share of a group (category, or the average over a
 * protocol's chains), shrunk toward the peer base rate with m = 20 pseudo-peers. Built from
 * training peers only; when the scored protocol is itself a training peer its own label is
 * subtracted (leave-one-out), so no row ever encodes its own outcome.
 */
function makeEncoder(train: OddsPeer[], keysOf: (p: SnapshotProtocol) => string[]): Encoder {
  const m = 20;
  const totalY = train.reduce((sum, r) => sum + r.y, 0);
  const agg = new Map<string, { n: number; s: number }>();
  const own = new Map<string, number>();
  for (const r of train) {
    own.set(r.slug, r.y);
    for (const k of keysOf(r.p)) {
      const a = agg.get(k) ?? { n: 0, s: 0 };
      a.n++; a.s += r.y; agg.set(k, a);
    }
  }
  return (p) => {
    const yOwn = own.get(p.slug);
    const base = yOwn === undefined
      ? totalY / train.length
      : (totalY - yOwn) / Math.max(train.length - 1, 1);
    const keys = keysOf(p);
    if (keys.length === 0) return base;
    let sum = 0;
    for (const k of keys) {
      const a = agg.get(k);
      if (!a) { sum += base; continue; }
      const n = yOwn === undefined ? a.n : a.n - 1;
      const s = yOwn === undefined ? a.s : a.s - yOwn;
      sum += (s + m * base) / (n + m);
    }
    return sum / keys.length;
  };
}

interface Encoders { cat: Encoder; chain: Encoder }

function makeEncoders(train: OddsPeer[]): Encoders {
  return {
    cat: makeEncoder(train, (p) => [p.category ?? 'none']),
    chain: makeEncoder(train, (p) => (p.chains.length ? p.chains : ['none'])),
  };
}

/**
 * Features: intercept, log size and its square, clamped 7-day growth and its missing flag,
 * log age, capped chain count and multi-chain flag, category and chain token-share encodings,
 * size-by-category interaction, capped age in years and the over-two-years flag.
 */
function features(p: SnapshotProtocol, asOf: string, enc: Encoders): number[] {
  const age = ageDays(asOf, p.listed_at) ?? 365;
  const lt = Math.log(Math.max(p.tvl_usd, 1) / 1e8);
  const cat = enc.cat(p);
  return [
    1,
    lt,
    lt * lt * 0.1,
    clamp(p.change_7d ?? 0, -60, 120) / 60,
    p.change_7d === null ? 1 : 0,
    Math.log(1 + age / 365),
    Math.min(p.chains.length, 8),
    p.chains.length > 1 ? 1 : 0,
    (cat - 0.5) * 2,
    (enc.chain(p) - 0.5) * 2,
    lt * (cat - 0.5),
    Math.min(age / 365, 4),
    age > 730 ? 1 : 0,
  ];
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

/** Ridge logistic regression by Newton steps (L2 lambda = 1, intercept unpenalized), 50 fixed steps. */
function fitLogistic(peers: { x: number[]; y: number }[]): number[] {
  const d = peers[0]!.x.length;
  const beta = new Array(d).fill(0);
  for (let iter = 0; iter < 50; iter++) {
    const grad = new Array(d).fill(0);
    const hess: number[][] = Array.from({ length: d }, () => new Array(d).fill(0));
    for (const p of peers) {
      const mu = sigmoid(p.x.reduce((s, v, i) => s + v * beta[i]!, 0));
      const w = Math.max(mu * (1 - mu), 1e-9);
      for (let i = 0; i < d; i++) {
        grad[i] += p.x[i]! * (p.y - mu);
        for (let j = 0; j < d; j++) hess[i]![j]! += w * p.x[i]! * p.x[j]!;
      }
    }
    for (let i = 1; i < d; i++) { grad[i] -= beta[i]!; hess[i]![i]! += 1; }
    // Solve hess * step = grad by Gaussian elimination.
    const a = hess.map((row, i) => [...row, grad[i]!]);
    for (let col = 0; col < d; col++) {
      let piv = col;
      for (let r = col + 1; r < d; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[piv]![col]!)) piv = r;
      [a[col], a[piv]] = [a[piv]!, a[col]!];
      const div = a[col]![col]! || 1e-12;
      for (let r = 0; r < d; r++) {
        if (r === col) continue;
        const f = a[r]![col]! / div;
        for (let c = col; c <= d; c++) a[r]![c]! -= f * a[col]![c]!;
      }
    }
    let moved = 0;
    for (let i = 0; i < d; i++) {
      const step = a[i]![d]! / (a[i]![i]! || 1e-12);
      beta[i]! += step;
      moved = Math.max(moved, Math.abs(step));
    }
    if (moved < 1e-10) break;
  }
  return beta;
}

const predictOdds = (beta: number[], x: number[]): number =>
  sigmoid(x.reduce((s, v, i) => s + v * beta[i]!, 0));

/** AUC by the rank statistic, ties at half credit. */
function auc(peers: OddsPeer[], score: (p: OddsPeer) => number): number {
  const pos = peers.filter((p) => p.y === 1), neg = peers.filter((p) => p.y === 0);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const a of pos) for (const b of neg) {
    const d = score(a) - score(b);
    wins += d > 0 ? 1 : d === 0 ? 0.5 : 0;
  }
  return wins / (pos.length * neg.length);
}

/** Deterministic 5-fold split by slug hash: held-out Brier, AUC and per-peer predictions. */
function oddsValidation(peers: OddsPeer[], asOf: string): { brier: number; auc: number; baseRate: number; mu: Map<string, number> } {
  const foldOf = (slug: string): number => {
    let h = 0;
    for (const ch of slug) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
    return h % 5;
  };
  const scored: { p: OddsPeer; mu: number }[] = [];
  for (let f = 0; f < 5; f++) {
    const train = peers.filter((p) => foldOf(p.slug) !== f);
    const test = peers.filter((p) => foldOf(p.slug) === f);
    if (train.length === 0 || test.length === 0) continue;
    const enc = makeEncoders(train);
    const beta = fitLogistic(train.map((r) => ({ x: features(r.p, asOf, enc), y: r.y })));
    for (const p of test) scored.push({ p, mu: predictOdds(beta, features(p.p, asOf, enc)) });
  }
  const brier = scored.reduce((s, r) => s + (r.mu - r.p.y) ** 2, 0) / scored.length;
  const muOf = new Map(scored.map((r) => [r.p.slug, r.mu]));
  return {
    brier: round4(brier),
    auc: round4(auc(peers, (p) => muOf.get(p.slug) ?? 0.5)),
    baseRate: round4(peers.reduce((s, p) => s + p.y, 0) / peers.length),
    mu: muOf,
  };
}

// ---------------------------------------------------------------- farm

export interface FarmQuote { net_usd: number; net_per_hour: number; verdict: 'FARM' | 'THIN' | 'SKIP' }

/**
 * Farm economics at one ticket, assumptions stated: airdrop pool 6% of the 24-month implied value;
 * your share is pro-rata against farming capital assumed at 25% of TVL, capped at 0.1% of the pool;
 * cash costs are $42 gas (14 transactions at $3) plus T-bill carry 4.5%/yr over 12 weeks. Time is
 * counted once: net per hour divides by 3 hours of work, and FARM clears $20/hour on that basis,
 * THIN is net-positive below it, SKIP loses money.
 */
export function farmQuote(tvl: number, implied24: number, ticket: number, dropShare = 0.06): FarmQuote {
  const pool = dropShare * implied24;
  const share = Math.min(0.001, ticket / (0.25 * tvl + ticket));
  const gross = pool * share;
  const costs = 42 + 0.045 * ticket * (12 / 52);
  const net = gross - costs;
  const perHour = net / 3;
  return {
    net_usd: round2(net),
    net_per_hour: round2(perHour),
    verdict: perHour >= 20 ? 'FARM' : net > 0 ? 'THIN' : 'SKIP',
  };
}

const TICKETS = [1000, 5000, 25000] as const;

/** Six farm steps from the protocol's own record; each 20..600 characters with cost and time. */
function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const c = (p.category ?? '').toLowerCase();
  const action = c.includes('lend') || c.includes('cdp')
    ? `Supply USDC to ${p.name} on ${chain} and keep the position open`
    : c.includes('dex') || c.includes('yield') || c.includes('farm')
      ? `Provide liquidity to ${p.name}'s main pool on ${chain} and keep the position open`
      : c.includes('stak') || c.includes('restak')
        ? `Stake through ${p.name} on ${chain} and keep the receipt token`
        : c.includes('curator') || c.includes('allocator')
          ? `Deposit into a ${p.name} vault on ${chain} and keep the shares`
          : c.includes('rwa')
            ? `Mint ${p.name}'s yield asset on ${chain} and hold it`
            : `Deposit USDC into ${p.name} on ${chain} and keep the position open`;
  const hold = 84; // 12 weeks for every row: the horizon the farm math prices
  const steps = [
    `Use a fresh wallet holding only farm funds; keep its seed phrase offline. Cost: under $3 of gas. Time: 5 minutes.`,
    `${action}. Size it from the ticket table ($1k / $5k / $25k): the verdict already nets gas, carry and time. Cost: the ticket plus about $4 of gas. Time: 15 minutes.`,
    `Make one qualifying action each week (deposit, borrow, swap or vote) so activity spans snapshots. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold at least 12 weeks (84 days): the farm math prices carry and the drop window on that horizon. Cost: capital stays in the position. Time: 84 days.`,
    `Claim only from links ${p.name} itself publishes; never pay to claim an airdrop. Cost: no fee to check. Time: 10 minutes.`,
    `Log wallet, dates, tickets and transactions so the position can be repeated or unwound. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------- board

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  launch_value_usd: number;
  odds_12mo: number;
  odds_24mo: number;
  odds_ever: number;
  implied_value_usd: number;
  implied_p25_usd: number;
  implied_p75_usd: number;
  rank_p5: number;
  rank_p95: number;
  farm: Record<string, FarmQuote>;
  farm_steps: string[];
}

export interface Evidence {
  curve: { a: number; b: number; peers: number; loo_miss: number; walk_forward_miss: number; flat_miss: number };
  odds: Record<Horizon, { peers: number; base_rate: number; brier: number; auc: number }>;
  calibration_24mo: { bin: string; predicted: number; observed: number; n: number }[];
  placebo_auc_24mo: number;
  accounting: { total: number; board: number; pre_token_excluded: number; live_non_cex: number; cex: number };
  board_checksum: string;
  farm_now_5k: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_24mo: number;
  evidence: Evidence;
  rows: BoardRow[];
}

interface Scored {
  p: SnapshotProtocol;
  age: number | null;
  launch: number;
  odds: Record<Horizon, number>;
  implied24: number;
}

/** Score one protocol under one curve and three odds fits; horizons reconciled monotone. */
function score(p: SnapshotProtocol, asOf: string, curve: { a: number; b: number }, betas: Record<Horizon, number[]>, encs: Record<Horizon, Encoders>): Scored {
  const launch = Math.exp(curve.a + curve.b * Math.log(Math.max(p.tvl_usd, 1)));
  const raw = {
    '12mo': predictOdds(betas['12mo'], features(p, asOf, encs['12mo'])),
    '24mo': predictOdds(betas['24mo'], features(p, asOf, encs['24mo'])),
    ever: predictOdds(betas.ever, features(p, asOf, encs.ever)),
  };
  const sorted = [raw['12mo'], raw['24mo'], raw.ever].sort((m, n) => m - n);
  const odds = { '12mo': sorted[0]!, '24mo': sorted[1]!, ever: sorted[2]! };
  return { p, age: ageDays(asOf, p.listed_at), launch, odds, implied24: launch * odds['24mo'] };
}

/** Everything the dashboard renders, from the snapshot. Deterministic end to end. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; ledger: string } {
  const watchlist = new Set(snapshot.watchlist);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) if (isRankable(p)) chosen.set(p.slug, p);
  const boardProtocols = [...chosen.values()];

  const peers = curvePeers(snapshot);
  const curve = fitCurve(peers);
  const horizons: Horizon[] = ['12mo', '24mo', 'ever'];
  const oddsSets = Object.fromEntries(horizons.map((h) => [h, oddsPeers(snapshot, h)])) as Record<Horizon, OddsPeer[]>;
  const encs = Object.fromEntries(horizons.map((h) => [h, makeEncoders(oddsSets[h])])) as Record<Horizon, Encoders>;
  const betas = Object.fromEntries(horizons.map((h) => [
    h, fitLogistic(oddsSets[h].map((r) => ({ x: features(r.p, snapshot.as_of, encs[h]), y: r.y }))),
  ])) as Record<Horizon, number[]>;

  const scored = boardProtocols.map((p) => score(p, snapshot.as_of, curve, betas, encs));
  scored.sort((a, b) => b.implied24 - a.implied24 || (a.p.slug < b.p.slug ? -1 : 1));

  // Bootstrap: 200 resamples. Draw order per rep: curve peers (128 draws), then odds peers for
  // 12mo, 24mo, ever in that order. Rank and implied intervals come from the refits.
  const rand = mulberry32(20261211);
  const bootImplied = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  const bootRank = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  const resample = <T,>(arr: T[]): T[] => arr.map(() => arr[Math.floor(rand() * arr.length)]!);
  for (let rep = 0; rep < 200; rep++) {
    const c = fitCurve(resample(peers));
    const b = Object.fromEntries(horizons.map((h) => [
      h, fitLogistic(resample(oddsSets[h]).map((r) => ({ x: features(r.p, snapshot.as_of, encs[h]), y: r.y }))),
    ])) as Record<Horizon, number[]>;
    const again = boardProtocols.map((p) => score(p, snapshot.as_of, c, b, encs));
    again.sort((x, y) => y.implied24 - x.implied24 || (x.p.slug < y.p.slug ? -1 : 1));
    again.forEach((s, i) => {
      bootImplied.get(s.p.slug)!.push(s.implied24);
      bootRank.get(s.p.slug)!.push(i + 1);
    });
  }
  const pct = (values: number[], q: number): number => {
    const s = [...values].sort((x, y) => x - y);
    return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
  };

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.age,
    watchlist: watchlist.has(s.p.slug),
    launch_value_usd: Math.round(s.launch),
    odds_12mo: round4(s.odds['12mo']),
    odds_24mo: round4(s.odds['24mo']),
    odds_ever: round4(s.odds.ever),
    implied_value_usd: Math.max(1, Math.round(s.implied24)),
    implied_p25_usd: Math.max(1, Math.round(pct(bootImplied.get(s.p.slug)!, 0.25))),
    implied_p75_usd: Math.max(1, Math.round(pct(bootImplied.get(s.p.slug)!, 0.75))),
    rank_p5: pct(bootRank.get(s.p.slug)!, 0.05),
    rank_p95: pct(bootRank.get(s.p.slug)!, 0.95),
    farm: Object.fromEntries(TICKETS.map((t) => [`ticket_${t}`, farmQuote(s.p.tvl_usd, s.implied24, t)])),
    farm_steps: farmSteps(s.p, s.age),
  }));

  // Accounting: every protocol exactly one status, priority board -> CEX -> live -> excluded.
  const onBoard = new Map(board.map((r) => [r.slug, r]));
  const statusOf = (p: SnapshotProtocol): string =>
    onBoard.has(p.slug) ? 'board'
      : p.category === 'CEX' ? 'CEX'
        : !isPreToken(p) ? 'live-non-CEX'
          : 'pre-token-excluded';
  const accounting = { total: snapshot.protocols.length, board: 0, pre_token_excluded: 0, live_non_cex: 0, cex: 0 };
  for (const p of snapshot.protocols) {
    const st = statusOf(p);
    if (st === 'board') accounting.board++;
    else if (st === 'CEX') accounting.cex++;
    else if (st === 'live-non-CEX') accounting.live_non_cex++;
    else accounting.pre_token_excluded++;
  }
  const csvCell = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const ledgerRows = snapshot.protocols.map((p) => ({ p, st: statusOf(p), rank: onBoard.get(p.slug)?.rank ?? null }));
  ledgerRows.sort((a, b) =>
    a.st === 'board' && b.st === 'board' ? a.rank! - b.rank!
      : a.st === 'board' ? -1
        : b.st === 'board' ? 1
          : a.p.slug < b.p.slug ? -1 : 1);
  const ledger = [
    'slug,name,status,rank,category,chains,tvl_usd,mcap_usd',
    ...ledgerRows.map(({ p, st, rank }) => [
      p.slug, p.name, st, rank === null ? '' : String(rank), p.category ?? '',
      p.chains.join(';'), String(p.tvl_usd), p.mcap_usd === null ? '' : String(p.mcap_usd),
    ].map(csvCell).join(',')),
  ].join('\n') + '\n';

  // Validation evidence, all held-out.
  const looMiss = medianMiss(peers, (peer) => {
    const rest = peers.filter((q) => q.slug !== peer.slug);
    const c = fitCurve(rest);
    return Math.exp(c.a + c.b * Math.log(peer.tvl));
  });
  const dated = peers.filter((p) => p.listedAt !== null).sort((a, b) => (a.listedAt! < b.listedAt! ? -1 : 1));
  const splitAt = dated[Math.floor(dated.length * 0.7)]!.listedAt!;
  const wfTrain = dated.filter((p) => p.listedAt! < splitAt);
  const wfTest = dated.filter((p) => p.listedAt! >= splitAt);
  const wfCurve = fitCurve(wfTrain);
  const wfMiss = medianMiss(wfTest, (p) => Math.exp(wfCurve.a + wfCurve.b * Math.log(p.tvl)));
  const flatMultiple = (() => {
    const ratios = peers.map((p) => p.mcap / p.tvl).sort((x, y) => x - y);
    return ratios[Math.floor(ratios.length / 2)]!;
  })();
  const flatMiss = medianMiss(peers, (p) => p.tvl * flatMultiple);

  const oddsEvidence = Object.fromEntries(horizons.map((h) => {
    const v = oddsValidation(oddsSets[h], snapshot.as_of);
    return [h, { peers: oddsSets[h].length, base_rate: v.baseRate, brier: v.brier, auc: v.auc }];
  })) as Evidence['odds'];

  // Calibration from held-out predictions only: each peer's mu comes from the fold that excluded it.
  const heldOutMu = oddsValidation(oddsSets['24mo'], snapshot.as_of).mu;
  const calibPeers = oddsSets['24mo'].map((p) => ({ p, mu: heldOutMu.get(p.slug) ?? 0.5 }));
  const calibration = [0, 0.2, 0.4, 0.6, 0.8].map((lo) => {
    const inBin = calibPeers.filter((r) => r.mu >= lo && r.mu < lo + 0.2);
    return {
      bin: `${Math.round(lo * 100)}-${Math.round((lo + 0.2) * 100)}%`,
      predicted: inBin.length ? round4(inBin.reduce((s, r) => s + r.mu, 0) / inBin.length) : 0,
      observed: inBin.length ? round4(inBin.reduce((s, r) => s + r.p.y, 0) / inBin.length) : 0,
      n: inBin.length,
    };
  });

  // Placebo: same features, labels shuffled by the seeded PRNG (draw order: one Fisher-Yates pass).
  const placeboRand = mulberry32(777);
  const shuffled = oddsSets['24mo'].map((p) => ({ ...p }));
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(placeboRand() * (i + 1));
    [shuffled[i]!.y, shuffled[j]!.y] = [shuffled[j]!.y, shuffled[i]!.y];
  }
  const placeboAuc = oddsValidation(shuffled, snapshot.as_of).auc;

  const evidence: Evidence = {
    curve: {
      a: round4(curve.a), b: round4(curve.b), peers: peers.length,
      loo_miss: round2(looMiss), walk_forward_miss: round2(wfMiss), flat_miss: round2(flatMiss),
    },
    odds: oddsEvidence,
    calibration_24mo: calibration,
    placebo_auc_24mo: placeboAuc,
    accounting,
    board_checksum: createHash('sha256').update(JSON.stringify(board)).digest('hex').slice(0, 8),
    farm_now_5k: board.filter((r) => r.farm.ticket_5000!.verdict === 'FARM').length,
  };

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist && r.tvl_usd < snapshot.floor_usd).length,
    live_size: accounting.live_non_cex,
    total_implied_24mo: board.reduce((s, r) => s + r.implied_value_usd, 0),
    evidence,
    rows: board,
  };
  return { board, radar, ledger };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new Error('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new Error('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new Error('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new Error('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new Error('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new Error(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share the same implied value: a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (!(r.odds_12mo <= r.odds_24mo && r.odds_24mo <= r.odds_ever)) return `${r.slug} odds are not monotone across horizons`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
