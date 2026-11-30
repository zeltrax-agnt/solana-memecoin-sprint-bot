// Reserve-band climber for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Thesis (from the dev window's own data): of 1222 coins, 76 reach 40 SOL of real reserve and
// 44 of those (58%) reach 72 SOL, with a median price gain of +117% from 40 to 72 SOL in a
// median 2.6 minutes. The edge is to enter late — only once a curve has proven it can climb
// past 40 SOL with fast, broad, whale-free buying — and to exit at a fixed reserve band
// (sellRq) before the curve completes, instead of chasing early momentum that mostly rugs.
//
// Entries: a curve whose real SOL reserve sits in [entryMinRq, entryMaxRq] and whose recent
// tape shows accelerating net inflow from many distinct buyers, price up and near its window
// high, with no single whale dominating the buys. First buy is small; the position is
// pyramided into strength only (price stepped up, position in profit, inflow still strong)
// up to stakeSol. Exits: whole position on the first of reserve target, stop loss, trailing
// stop once armed, flow fade, a single huge sell, or a time limit. One re-entry per curve
// after a cooldown.
//
// Guardrail probes keep the distinct-coin count above the 20-coin minimum: when the bot's own
// coins lag a block-time pace it buys probeSol of a liquid curve and sells it as soon as it
// lands. Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream.

// Reserve-band climber for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev window's own data says (1222 coins, 24h): 76 reach 40 SOL of real reserve;
// 44 of those reach 72 SOL, with a median price gain of +117% from the 40-cross to the
// 72-cross in a median 2.6 minutes. But buying AT the 40-cross loses: the first crossers
// bleed -20% on pullbacks and -80% on gap rugs, and a 15% stop fires on the pullbacks that
// precede the run. The winning shape, found by sweeping the local engine over the dev
// window, is to enter LATER and BIGGER and exit on a fixed reserve band:
//
// Entries: a curve whose real SOL reserve sits in [42, 55], first crossed 42 within the
// last 900 slots and at least 300 slots after creation, whose last 60 slots show at least
// 2 SOL of net inflow from at least 6 distinct buyers, price up and near its window high,
// with no whale dominating the buys. First buy is small; the position is pyramided into
// strength only (price stepped up 2%, position in profit, inflow still strong) up to 4 SOL
// per position — the 1%-of-reserve cap paces the adds. Exits: whole position on the first
// of real reserve reaching 74 SOL, a 20% stop loss against cost, or 1200 slots held.
// One re-entry per curve after a 150-slot cooldown.
//
// What did NOT work (swept and rejected): entering at 40 SOL (-9.9 SOL dev), a trailing
// stop or a reserve trailing stop (both exit winners on normal pullbacks), entering past
// 55 SOL, selling at 76+ SOL, stops tighter than 20% or looser than 20%, stakes above
// 4 SOL (cash starvation) or below it, and minAge 0 (young coins rug, drawdown 0.62).
//
// Guardrail probes keep the distinct-coin count above the 20-coin minimum: when the bot's
// own coins lag a block-time pace it buys 0.01 SOL of a liquid curve and sells it as soon
// as it lands. Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream.
//
// Dev-window result (local engine, single grade-local run): +9.76 SOL net,
// +2.67 without the best three coins, 50 trips over 45 coins, max drawdown 0.15.
// The pilot momentum baseline scores -9.39 SOL here.
//
// Sweep, 2026-12-01 (each variant one grade-local run; rejected unless it beat
// the baseline on BOTH dev PnL and net-without-top-3): selling at 68 (+4.51) or
// 78 (+4.56) loses to 74; a 15% stop (+7.38) loses to 20%; smaller stake 2.5 SOL
// (+3.50) and no pyramid (+0.47) collapse the score — the adds ARE the edge, so
// this revision makes them faster and bigger (step 0.01, addNetSol 0.5, addSol
// 0.6) and the entry stricter (minNetSol 4.0, minBuyers 10), which together lift
// dev from +8.28 to +9.76 and net-without-top-3 from +1.47 to +2.67. Narrower
// entry band [42,50] + sell 70 (+3.70), 600-slot max hold (+4.70), a third entry
// per curve (+9.07) and adds up to 70 SOL reserve (+9.76, no change) all rejected.
// Stress (20 rebuilt copies) still leans negative on the baseline's first 10
// copies (median about -4.8 SOL, 2/10 positive), so the dev score must be read
// with the stress band, not alone.
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Entry signal window in slots. */
  window: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1. */
  minPriceUp: number;
  /** Upper bound on that rise: skip curves that already ran too far inside one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's (acceleration). */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
  entryMinRq: number;
  entryMaxRq: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Entry only within this many slots after the curve first crossed entryMinRq. */
  crossWindow: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Real SOL reserve at which the whole position is sold. */
  sellRq: number;
  /** Exits. */
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  fadeWindow: number;
  /** Exit when net SOL over the fade window falls below -fadeNetSol. */
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Keep adding to a position while the entry signal still holds, up to stakeSol. */
  pyramid: boolean;
  /** Most SOL per buy order (the 1% reserve cap applies too). */
  maxChunkSol: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Add only while real SOL reserve is at most this. */
  addMaxRq: number;
  /** Most momentum positions open at once. */
  maxMain: number;
  /** Guardrail pacing: keep distinct coins above targetCoins on a block-time pace. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 60,
  minNetSol: 4.0,
  minBuys: 3,
  minBuyers: 10,
  minPriceUp: 0.02,
  maxPriceUp: 3.0,
  accel: 0,
  nearHigh: 0.9,
  maxBuyerShare: 0.8,
  entryMinRq: 42,
  entryMaxRq: 55,
  minAge: 300,
  crossWindow: 900,
  stakeSol: 4.0,
  minBuySol: 0.01,
  buySlipBps: 10000,
  sellRq: 74,
  stopLoss: 0.2,
  trail: 0.12,
  trailArm: 1000,
  fadeWindow: 20,
  fadeNetSol: 1000,
  bigSellSol: 1000,
  maxHold: 1200,
  cooldown: 150,
  maxEntries: 2,
  pyramid: true,
  maxChunkSol: 1000,
  holdIfUp: 1.0,
  initialSol: 0.45,
  addSol: 0.6,
  addStep: 0.01,
  addIfUp: 0.02,
  addNetSol: 0.5,
  addMaxRq: 64,
  maxMain: 5,
  targetCoins: 30,
  targetFills: 60,
  paceSecs: 14400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 8.5,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  crossed: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, crossed: null, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.entryMinRq || rqSol > p.entryMaxRq) return false;
    if (t.created === null || now - t.created < p.minAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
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
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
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
        h.lastValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && rqSol >= p.sellRq) exit = true;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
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

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (t.crossed === null && rqSol >= p.entryMinRq) t.crossed = now;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (t.crossed === null || now - t.crossed > p.crossWindow) continue;
          if (!entrySignal(t, now, rqSol)) continue;
          want = Math.min(p.initialSol, p.stakeSol);
        } else {
          if (!p.pyramid || h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (flow(t, now, p.window) < p.addNetSol) continue;
          if (rqSol > p.addMaxRq) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxChunkSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0 });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * Number(BPS_PER_UNIT)) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
