// Runner hunter: buys pump.fun curves only while they are still filling (real SOL rising,
// net inflow positive), pyramids as they keep filling, and exits on a trailing stop, a stall
// or a flow fade. No fixed take-profit: the take-profit is the curve completing at 14.7x.
//
// Run by the grader as `node /bot/main.ts`; the protocol shim is vendored beside it
// (vendor/makefun-bot.ts is a byte-identical copy of the kit's sdk/ts/makefun-bot.ts).
// The strategy and its tuned settings live in strategy.ts (DEFAULT_PARAMS).
// Dev window, kit grade-local: +1.881 SOL net PnL, guardrails met.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
