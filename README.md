# makefun-pumpfun-runner

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/kuntinku/makefun-pumpfun-runner/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/kuntinku/makefun-pumpfun-runner/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Runner hunter: a pump.fun paper-trading bot for make.fun's `pumpfun-replay` harness
(`pumpfun-forward-6h`, ranked by `net_pnl`). It buys a bonding curve only while the curve
is still filling — real SOL rising, net inflow positive, several distinct buyers — pyramids
into strength as the curve keeps filling, and exits on a trailing stop, a stall, or a flow
fade. There is no fixed take-profit: the take-profit is the curve completing at 14.7x.
One entry per coin, never re-entered.

Why this shape: on the kit's 24h dev window (1,222 universe coins), most coins pop in their
first ~10 slots and then decay, so flipping the pop loses to the 1.25%-per-side curve fees
(the house sniper pilot ends at −0.49 SOL). 27 of the 35 completions happen in the same slot
as creation and are untradeable. The edge is the handful of organic runners per day whose
real SOL grows slot after slot until the curve fills at 85 SOL — buying one near 2x and
riding it pays for the many small losers.

## Grade-local (dev window, kit's own grader, `--driver process`)

- net PnL **+1.881 SOL** (return +18.8%), 891 fills over 258 coins, 258 round trips,
  win rate 12.4%, max drawdown 0.156
- guardrails met: 258 coins hold a round trip of at least 0.01 SOL, drawdown under 50%
- at 2x fees net PnL is still +0.958 SOL; without failed transactions +1.918 SOL
- honest caveat: the score is concentrated — the top 3 coins made 65% of the gains, and
  without them net PnL is −2.22 SOL. On 6h slices of the dev window the bot scores
  −0.04 / −0.43 / −0.64 / +2.99 SOL (mean +0.47): it wins windows where it catches a
  runner and gives a little back where it does not. The final window is unseen data, so
  no dev number is a promise.

## Run it

```sh
node main.ts
```

`main.ts` speaks `agent-fun/replay/v2` on stdin/stdout (Node 22.18+ runs its TypeScript
as-is; the grader runs `node /bot/main.ts`). The strategy lives in `strategy.ts`; the
protocol shim is vendored at `vendor/makefun-bot.ts` (a byte-identical copy of the kit's
`sdk/ts/makefun-bot.ts`). Deterministic by construction: no clock, no randomness, no I/O,
so the two graded executions produce byte-identical action logs.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
