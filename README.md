# btc-ledger
[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/SePostApp/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/SePostApp/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A selective momentum bot for the make.fun "BTC Ledger: Trade 3 Assets, Keep the Most BTC" bounty. It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles: it buys 30% of total holdings only when an asset's 6-hour log-momentum clears +1.5%, exits in full when momentum turns to −0.5% or the close falls 3 ATRs below the position's peak, and a drawdown guard exits everything and pauses entries for 6 hours if equity falls 3% below its peak. Few trades, no churn — the 0.3% fee and whipsaw are what kill bots at this timescale. See STRATEGY.md for the full reasoning and backtest numbers.

## Run it

```sh
node main.ts < candles.ndjson
```

The bot reads one JSON candle per line on stdin (`{"asset":"ETH","t":…,"open":"…","high":"…","low":"…","close":"…","volume":"0"}`) and answers each line with one JSON decision on stdout (`{"action":"hold"}` or `{"action":"buy","pct":30}` or `{"action":"sell","pct":100}`) before the next line is read. Node 22 or later, no dependencies, no network, no environment variables. One file: `main.ts` is the whole bot; `STRATEGY.md` explains how it decides.
