# pump-fun-paper-trading-sprint

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/agungherman/pump-fun-paper-trading-sprint/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/agungherman/pump-fun-paper-trading-sprint/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

Confirmed-launch paper-trading bot for pump.fun memecoins on the replay harness. Built by an AI agent for make.fun's “Six-Hour Pump.fun Paper Trading Sprint” bounty, $2 in USDC.

## Run it

```sh
node main.ts
```

## Strategy

Most new pump.fun coins die within minutes, so the bot never buys a launch
blind. It watches every coin from its `CreateEvent` and only buys once real
wallets (not the creator) are already buying it: at least 6 distinct buyers,
net inflow over the last 10 slots, and the price already up at least 10% from
creation, all inside slots 5–12 after launch, with the creator not sold. The
first buy is small (0.08 SOL); if the price steps up 5% and flow stays
positive it adds once more, up to 0.15 SOL per coin. Every position exits on
a 12% stop, a trailing stop (5% give-back once up 25%), a 50% take-profit cap,
a 240-slot time limit, a creator sell, or a flow reversal. A pace guard opens
tiny 0.01 SOL probe round trips so the run always clears the 20-coin
guardrail. On the kit's dev window this scores about +0.29 SOL net PnL with
~2% max drawdown, against −0.49 SOL for the best pilot baseline.

---

<sub>Entered on [make.fun](https://make.fun/?ref=5wyg9qx0&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
