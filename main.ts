// BTC Ledger bot: selective momentum trend-following on ETH, SOL and RAY quoted in BTC.
//
// One decision per candle line, for that line's asset. It buys 30% of total holdings when the
// asset's 24-step (6-hour) log-momentum clears +1.5% — a real trend, not a wiggle — and it sells
// everything when that momentum turns to -0.5% or the close falls 3 ATRs below the position's
// peak. A drawdown guard watches the bot's own equity estimate: a 3% fall from its peak exits
// every position and pauses new entries for 24 steps. Few trades, no churn: the 0.3% fee and
// whipsaw are what kill trend bots on 15-minute candles (the kit's per-candle momentum baseline
// makes 440 trades and loses a fifth of its BTC on the practice window).
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way, nothing else:
//   - In: one closed 15-minute candle per line, quoted in BTC, keys in this order and no spaces:
//       {"asset":"ETH","t":<close, ms since the epoch>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit; volume is always "0".
//     Each 15-minute step sends one line per asset in the order ETH, SOL, RAY.
//   - Out: exactly one decision per input line, for that line's asset, written before the next line:
//       {"action":"hold"}  |  {"action":"buy","pct":N}  |  {"action":"sell","pct":N}   (N 20 to 100)
//     Any other answer counts as a hold. No hello comes first and nothing comes after the last line.
//
// What it keeps of the rules, only as far as its decisions need:
//   - An order decided on an asset's line fills at the open of that asset's next candle, the next step's
//     (t + 15 minutes). So when the asset's next line closes at exactly t + 15 minutes the order filled: a
//     buy leaves it holding, a sell of 100% leaves it holding none. When the next line is later (the asset
//     had no candle at the next step) the order was rejected (no_candle) and nothing changed. An order on
//     the last step never fills, and nothing more is read then.
//   - It tracks its own ledger in exact integers (BigInt), the way the replay does: the BTC balance, each
//     position's quantity, and every pending order's spend. A buy is only sent when its spend fits the
//     balance less the spends of the buys still waiting to fill, so it is never rejected for
//     insufficient_btc; its equity estimate (balance plus positions at their latest closes) drives both
//     the position sizing and the drawdown guard.
//   - Prices are compared as integers (BigInt) wherever money is at stake; floats are used only for the
//     indicators (log-momentum, ATR, peak), where a 1e-15 rounding can never flip a 1.5% threshold.
//   - Deterministic: no randomness, no clock, no network, no environment. The same candles always give
//     the same decisions, so its two graded runs agree.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts` with this directory mounted
// at /bot. One file, no import, erasable TypeScript (node 22 runs it as it is). Lines are split on "\n"
// alone, never on a lone "\r"; every line read is answered, an empty one or one it cannot read with a hold.

const STEP_MS = 15 * 60_000;
const PBTC = 1000000000000n; // pBTC per BTC, and 10^-12 units per whole unit of an asset
const FEE_NUM = 9970n; // a fill keeps 99.7% after the 0.3% fee
const FEE_DEN = 10000n;
const BUY_PCT = 30; // percent of total holdings per entry
const MOM_N = 24; // momentum window, in 15-minute steps (6 hours)
const MOM_ENTRY = 0.015; // log-momentum over MOM_N steps that opens a position
const MOM_EXIT = -0.005; // log-momentum over MOM_N steps that closes one
const TRAIL_ATR = 3.0; // trailing stop, in ATRs below the position's peak close
const ATR_N = 14; // ATR window, in steps
const WARMUP = 12; // closes an asset needs before it may trade
const COOLDOWN = 4; // steps to wait before re-entering an asset after an exit
const STOP_COOLDOWN = 8; // steps to wait after a trailing-stop exit
const GUARD_NUM = 97n; // drawdown guard: equity under 97% of its peak triggers a panic exit
const GUARD_DEN = 100n;
const GUARD_COOL = 24; // steps with no new entries after a panic exit
const HOLD = { action: 'hold' } as const;

/** One asset's view: indicator history, whether it holds some, and its re-entry cooldown. */
interface AssetView {
  closes: number[]; // log closes, most recent last (capped)
  trs: number[]; // log(high / low) per candle, most recent last (capped)
  held: boolean;
  peak: number; // highest log close since the position opened
  coolUntil: number; // step index before which it may not re-enter
}

/** An order decided on a line and still waiting to fill: its side, its line's t, and its spend (buy) or quantity (sell). */
interface Pending {
  side: 'buy' | 'sell';
  t: number;
  amount: bigint;
}

const views = new Map<string, AssetView>();
const pending = new Map<string, Pending>();
const qty = new Map<string, bigint>();
const latest = new Map<string, bigint>();
let balance: bigint = PBTC;
let peakE: bigint = PBTC;
let firstT: number | null = null;
let lastStep = -1;
let panicUntil = -1;

/** Total holdings as the bot estimates them: BTC balance plus every position at its latest close, no fee. */
function equityEst(): bigint {
  let e = balance;
  for (const [a, q] of qty) {
    if (q > 0n) {
      const c = latest.get(a);
      if (c !== undefined) e += (q * c) / PBTC;
    }
  }
  return e;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line (the replay never sends
 * one), an empty line is a line, and a last line with no newline is yielded too. Each is answered before the next is
 * read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/**
 * The decision for one candle line. A line it cannot read (never sent by the replay: not JSON, a price that is not
 * a U64 decimal of at most 20 digits) is answered hold, so it stays in lockstep whatever comes.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, high, low, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof high !== 'string' ||
    typeof low !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(low) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open as string);
  const h = BigInt(high as string);
  const l = BigInt(low as string);
  const k = BigInt(close as string);
  if (firstT === null) firstT = tt;
  const step = Math.floor((tt - firstT) / STEP_MS);
  let v = views.get(a);
  if (v === undefined) views.set(a, (v = { closes: [], trs: [], held: false, peak: 0, coolUntil: -1 }));
  latest.set(a, k);

  // The order decided on this asset's previous line filled at this candle's open only when this is the very next
  // step; a later line means the order was rejected (no_candle) and nothing changed.
  const pend = pending.get(a);
  if (pend !== undefined) {
    if (tt === pend.t + STEP_MS) {
      if (pend.side === 'buy') {
        const q = (((pend.amount * FEE_NUM) / FEE_DEN) * PBTC) / o;
        if (q > 0n) {
          balance -= pend.amount;
          qty.set(a, (qty.get(a) ?? 0n) + q);
          v.held = true;
          v.peak = Math.log(Number(k));
        }
      } else {
        const gross = (pend.amount * o) / PBTC;
        balance += (gross * FEE_NUM) / FEE_DEN;
        qty.set(a, (qty.get(a) ?? 0n) - pend.amount);
        v.held = false;
      }
    }
    pending.delete(a);
  }

  // Once per step, on its first line: update the equity peak, and panic when equity has fallen 3% below it.
  // The peak re-arms at the new level, so a further 3% fall can panic again. The comparison is exact
  // integer math (e * 100 < peak * 97) rather than a float 0.97, so the trigger can never wobble.
  if (step !== lastStep) {
    lastStep = step;
    const e = equityEst();
    if (e > peakE) {
      peakE = e;
    } else if (e * GUARD_DEN < peakE * GUARD_NUM) {
      panicUntil = step + GUARD_COOL;
      peakE = e;
    }
  }

  // Indicators, all in logs: 24-step momentum, 14-step ATR from the candles' own ranges.
  const lc = Math.log(Number(k));
  v.closes.push(lc);
  v.trs.push(h > l ? Math.log(Number(h) / Number(l)) : 0);
  if (v.closes.length > 96) {
    v.closes = v.closes.slice(-96);
    v.trs = v.trs.slice(-96);
  }
  if (v.held && lc > v.peak) v.peak = lc;
  const n = v.closes.length;
  if (n < WARMUP) return HOLD;
  const atrN = Math.min(ATR_N, v.trs.length);
  let atr = 0;
  for (let i = v.trs.length - atrN; i < v.trs.length; i++) atr += v.trs[i];
  atr /= atrN;
  const mom = n > MOM_N ? v.closes[n - 1] - v.closes[n - 1 - MOM_N] : 0;
  const panic = step < panicUntil;

  // Exits: a momentum reversal, a trailing stop off the position's peak, or a panic exit.
  if (v.held) {
    const trailHit = lc < v.peak - TRAIL_ATR * Math.max(atr, 1e-9);
    if (panic || mom < MOM_EXIT || trailHit) {
      pending.set(a, { side: 'sell', t: tt, amount: qty.get(a) ?? 0n });
      v.coolUntil = step + (trailHit ? STOP_COOLDOWN : COOLDOWN);
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Entries: only a strong 24-step momentum, only when free to trade, only what the balance can fund.
  if (panic || step < v.coolUntil || pending.has(a)) return HOLD;
  if (mom > MOM_ENTRY) {
    const spend = (equityEst() * BigInt(BUY_PCT)) / 100n;
    let reserved = 0n;
    for (const p of pending.values()) if (p.side === 'buy') reserved += p.amount;
    if (spend > balance - reserved) return HOLD;
    pending.set(a, { side: 'buy', t: tt, amount: spend });
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
