// Runner hunter for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev data shows (24h of Nov 2-3, 1222 universe coins):
// - Most coins pop in their first ~10 slots, then decay to ~1.0x and die. Buying the pop and
//   flipping it fast loses to the 1.25%-per-side curve fees: the house sniper pilot ends -0.49 SOL.
// - 27 of 35 "completions" happen in the SAME slot as creation (the curve is filled instantly):
//   untradeable, gone before any bot can buy.
// - The real edge is the 7-8 organic runners per day: coins whose real SOL keeps growing slot
//   after slot (rq 7-25 SOL by age 10, still rising) until the curve fills at 85 SOL real,
//   i.e. a 14.7x price multiple from creation. Buying one at ~2x and riding it to completion
//   pays ~+0.5 SOL on a 0.1 SOL stake; the other ~300 coins that reach rq 7 early mostly die.
// - So: enter only while a coin is still filling (real SOL rising, net inflow positive, several
//   distinct buyers), pyramid as it keeps filling, and exit on a trailing stop / stall / flow
//   fade. No fixed take-profit: the take-profit is the completion itself. One entry per coin,
//   never re-enter a coin that was exited (its run is over).
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream. Two graded executions therefore produce
// byte-identical action logs.
//
// Measured on the kit's dev window with the kit's own grader (grade-local, process driver):
// net PnL +1.881 SOL over 258 coins / 258 round trips, win rate 12.4%, max drawdown 0.156,
// guardrails met; +0.958 SOL at 2x fees. Honest caveat: the top 3 coins made 65% of the
// gains, and 6h slices of the dev window score -0.04 / -0.43 / -0.64 / +2.99 SOL — the bot
// wins windows where it catches a runner and gives a little back where it does not.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry age window (slots since CreateEvent). */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Price multiple vs creation price at entry. */
  minMult: number;
  maxMult: number;
  /** Real SOL must have grown this much over growWindow slots. */
  growWindow: number;
  growMult: number;
  /** Net SOL inflow over flowWindow slots at entry. */
  flowWindow: number;
  minFlowSol: number;
  /** Distinct buyers over flowWindow slots at entry. */
  minBuyers: number;
  /** SOL per position: first buy, each add, most in total. */
  initialSol: number;
  addSol: number;
  maxStakeSol: number;
  /** Add only while price is this far above the last buy's decision price. */
  addStep: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits. */
  stopLoss: number;
  trail: number;
  /** Trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit when no trade has hit the coin for this many slots. */
  stallSlots: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeSol. */
  fadeWindow: number;
  fadeSol: number;
  /** Exit when real SOL falls this far below its peak since entry (0 = off). */
  rqTrail: number;
  /** The real-SOL trailing stop arms once real SOL reached entry rq * (1 + rqTrailArm). */
  rqTrailArm: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Most runner positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 5,
  maxAge: 400,
  minRqSol: 3,
  maxRqSol: 60,
  minMult: 1.3,
  maxMult: 3,
  growWindow: 10,
  growMult: 1,
  flowWindow: 25,
  minFlowSol: 1,
  minBuyers: 8,
  initialSol: 0.05,
  addSol: 0.05,
  maxStakeSol: 1.2,
  addStep: 0.05,
  minBuySol: 0.01,
  buySlipBps: 500,
  stopLoss: 0.15,
  trail: 0.6,
  trailArm: 0.1,
  stallSlots: 75,
  fadeWindow: 25,
  fadeSol: 20,
  rqTrail: 0.5,
  rqTrailArm: 2,
  maxHold: 500,
  maxMain: 5,
  maxExposureSol: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface RqSample {
  slot: number;
  rq: number;
}

interface FlowTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Tape {
  created: number | null;
  createPrice: number;
  rq: RqSample[];
  flow: FlowTrade[];
  lastTradeSlot: number;
  entered: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  /** Real SOL at entry and its peak since entry. */
  entryRq: number;
  peakRq: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const keep = Math.max(p.growWindow, p.flowWindow, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, createPrice: 0, rq: [], flow: [], lastTradeSlot: -1e12, entered: false };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots, and distinct buyers. */
  const flowStats = (t: Tape, now: number, w: number): { net: number; buyers: number } => {
    let net = 0;
    const buyers = new Set<string>();
    for (let i = t.flow.length - 1; i >= 0; i--) {
      const tr = t.flow[i]!;
      if (tr.slot <= now - w) break;
      if (tr.buy) {
        net += tr.sol;
        buyers.add(tr.user);
      } else {
        net -= tr.sol;
      }
    }
    return { net, buyers: buyers.size };
  };

  /** Real SOL `w` slots ago (earliest sample at or after now - w, else the oldest kept). */
  const rqAgo = (t: Tape, now: number, w: number): number => {
    const from = now - w;
    let best = -1;
    for (const s of t.rq) {
      if (s.slot <= from) best = s.rq;
      else break;
    }
    if (best < 0) return t.rq.length > 0 ? t.rq[0]!.rq : 0;
    return best;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.flow.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          t.rq.push({ slot: e.slot, rq: Number(e.real_quote_reserves) / LAMPORTS });
          t.lastTradeSlot = e.slot;
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.flow.length && t.flow[cut]!.slot <= now - keep) cut++;
        if (cut > 0) {
          t.flow.splice(0, cut);
          t.rq.splice(0, Math.min(cut, t.rq.length));
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        if (rqSol > h.peakRq) h.peakRq = rqSol;
        h.lastValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && p.rqTrail > 0 && h.peakRq >= h.entryRq * (1 + p.rqTrailArm) && rqSol < h.peakRq * (1 - p.rqTrail)) exit = true;
        if (!exit && now - t.lastTradeSlot > p.stallSlots) exit = true;
        if (!exit && flowStats(t, now, p.fadeWindow).net < -p.fadeSol) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and adds, only on coins that traded this batch.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.created === null || t.createPrice <= 0) continue;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const mult = price / t.createPrice;
        const age = now - t.created;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entered) continue;
          if (age < p.minAge || age > p.maxAge) continue;
          if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;
          if (mult < p.minMult || mult > p.maxMult) continue;
          if (rqSol < rqAgo(t, now, p.growWindow) * p.growMult) continue;
          const flow = flowStats(t, now, p.flowWindow);
          if (flow.net < p.minFlowSol || flow.buyers < p.minBuyers) continue;
          want = Math.min(p.initialSol, p.maxStakeSol);
        } else {
          // Pyramid while the curve keeps filling: price stepped up from the last buy and
          // real SOL still growing.
          if (h.exiting || !h.filled || h.invested >= p.maxStakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (rqSol < rqAgo(t, now, p.growWindow) * p.growMult) continue;
          want = Math.min(p.addSol, p.maxStakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0, entryRq: rqSol, peakRq: rqSol });
          t.entered = true;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }
      return orders;
    },
  };
}
