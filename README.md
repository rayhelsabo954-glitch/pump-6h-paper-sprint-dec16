# Pump.fun 6H Paper Sprint Bot (Dec 16)

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/rayhelsabo954-glitch/pump-6h-paper-sprint-dec16/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/rayhelsabo954-glitch/pump-6h-paper-sprint-dec16/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL, 10 SOL paper capital). Paper money
only; no real funds are traded.

Strategy, in short: trade rarely and small. Main entries are only very fresh
launches with modest creator buys and almost no other buyers yet; winners are
pyramided into as their curves deepen, losers are cut quickly, and a trailing
stop protects runners. Late in the window, tiny buy-then-sell probes on deep,
mature curves top up the 20-coin round-trip guardrail. Equity guards stop new
entries after a drawdown and halve stake after a good run. The full rationale,
including dev-window findings, is in the header comment of `main.ts`.

## Run it

```sh
node main.ts   # speaks agent-fun/replay/v2 on stdin/stdout
```

Node 22.18+ (TypeScript runs as-is), no dependencies, no network, no clock or
randomness: two executions produce byte-identical action logs.

## Layout

- `main.ts` — the whole strategy.
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
