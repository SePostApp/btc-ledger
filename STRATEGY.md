# Strategy

The bot trades ETH, SOL and RAY against BTC on 15-minute candles. It starts with 1 BTC of
paper money and answers one decision per candle line: hold, or buy/sell a percent of total
holdings. It is a selective momentum trend-follower built around one observation: on
15-minute candles the 0.3% fee and the whipsaw are what kill bots, so it trades rarely and
only on a confirmed trend.

## Entry

After a 12-close warmup per asset, it buys 30% of total holdings when the asset's 24-step
(6-hour) log-momentum — log(close) minus log(close 24 steps ago) — is above +1.5%. A 1.5%
move over 6 hours is a real trend, not noise: the practice window's 15-minute volatility is
only 0.3–0.5% per candle. It buys only when it holds none of the asset, has no order still
waiting to fill, is not inside a re-entry cooldown, and is not in a panic pause. It never
buys more than the BTC balance can fund: it tracks its own ledger (balance, positions,
pending orders) in exact integers and reserves the spends of the buys still waiting to fill.

## Exit

A position is sold in full (100%) when any of these fires:

- the 24-step log-momentum falls below −0.5% (the trend has turned);
- the close falls more than 3 ATRs below the position's peak close, where ATR is the mean
  log(high/low) of the last 14 candles (a trailing stop that gives a real trend room to
  breathe but cuts a sharp reversal);
- the drawdown guard panics (below).

After an exit the asset may not be re-entered for 4 steps, or 8 steps after a trailing-stop
exit, so a single noisy candle cannot flip it straight back in.

## Drawdown guard

Once per step the bot estimates its own equity (BTC balance plus positions at their latest
closes) and remembers the peak. If equity falls 3% below the peak it exits every position
and pauses all new entries for 24 steps (6 hours); the peak then re-arms at the new level,
so a further 3% fall can panic again. The guard is what keeps the score's drawdown term
shallow when the market turns against open positions.

## What it does not do

- No per-candle flipping: the kit's momentum baseline answers every candle and makes 440
  trades on the practice window, losing a fifth of its BTC to fees and whipsaw.
- No EMA crossovers as exits: tested on the practice window, EMA flips exit and re-enter
  far too often at this timescale (65 trades, score 0.93 for an early-entry variant).
- No leverage, no shorting, no martingale, no averaging down: at most one 30% position per
  asset, at most 90% invested. The 30% size is deliberate: three assets can each be held at
  once without ever overdrawing the BTC balance, and a single bad entry costs at most a
  third of holdings before the exit rules cut it.
- No randomness, no clock, no network, no environment: the same candles always give the
  same decisions, so the two graded runs agree. All money math is exact BigInt; floats are
  used only for the indicators, where a 1e-15 rounding can never flip a 1.5% threshold.

## Backtest (practice window, 2026-12-01–04, 288 steps, own replica of the house engine)

- Practice window: score 1.0313 (final 1.0491 BTC, worst drawdown 1.70%, 9 trades).
- Mirrored (falling) window: score 0.9617 (final 0.9809 BTC, drawdown 1.96%, 20 trades).
- Shuffled-returns window: score 1.0052 (final 1.0186 BTC, drawdown 1.32%, 33 trades).
- For comparison on the practice window: the momentum baseline scores 0.6209 (440 trades)
  and a never-sell buy-and-hold scores 1.0551 — but buy-and-hold falls to 0.8198 on the
  mirrored window, while this bot keeps 0.9617. The bot gives up a little upside in a
  straight rally to survive a falling market.
