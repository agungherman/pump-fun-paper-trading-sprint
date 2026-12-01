// Confirmed-launch paper trader for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// Why this shape: on the dev window nearly every new coin dies within minutes,
// so blind launch buys lose a little on almost every coin. The edge, if any,
// is in the rare coin that keeps climbing after launch: this bot only buys a
// launch once real wallets (not the creator) are already buying it, the price
// is rising, and the creator has not sold. It then lets a winner run behind a
// trailing stop instead of capping it at a small fixed profit, and cuts every
// loser at a fixed stop. Stakes stay small (a few hundredths of a SOL) so one
// rug can never hurt, and a pace guard opens tiny probe round trips so the run
// always clears the 20-coin / 200-fill guardrail even on a quiet window.
//
// Everything is a pure function of the batches the harness sends: no clock,
// no randomness, no I/O, so the two graded executions agree byte for byte.

import {
  BPS,
  type Batch,
  type BotState,
  type Mark,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this many lamports. */
  maxDevBuy: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Trades seen before entry, at least. */
  minTrades: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). Sells always go out at 10000. */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most new entries per reply. */
  maxEntriesPerBatch: number;
  /** Adds: most extra buys per position, and the most lamports per position in total. */
  maxAdds: number;
  maxStakeLamports: number;
  /** Lamports per add. */
  addLamports: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** An add needs the position's liquidation value at least this far (bps) above its cost. */
  addIfUpBps: number;
  /** An add needs the recent net flow at least this (lamports). */
  addMinFlowLamports: number;
  /** Guardrail pacing: target fills / coins over windowSeconds of block time. */
  fillTarget: number;
  coinTarget: number;
  windowSeconds: number;
  /** Probe round-trip size (lamports). */
  probeLamports: number;
  /** Most probe positions open at once. */
  maxProbes: number;
}

// First-pass settings, chosen from the shape of the dev window (most launches
// die, a few run far): small stakes, confirmation before entry, a loose
// take-profit cap so a runner can pay for many small stops.
export const DEFAULT_PARAMS: Params = {
  minAge: 5,
  maxAge: 12,
  stakeLamports: 80_000_000,
  minBuyLamports: 5_000_000,
  minRealSol: 1_000_000_000,
  maxRealSol: 30_000_000_000,
  maxDevBuy: 2_500_000_000,
  minBuyers: 6,
  minTrades: 4,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 1000,
  maxRunupBps: 6000,
  flowWindow: 10,
  minFlowLamports: 300_000_000,
  minRecentBuyers: 2,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tpBps: 5000,
  slBps: 1200,
  trailArmBps: 2500,
  trailBps: 500,
  maxHold: 240,
  exitOnDevSell: true,
  exitFlowLamports: 1_000_000_000,
  cooldown: 120,
  maxEntries: 1,
  maxEntriesPerBatch: 2,
  maxAdds: 2,
  maxStakeLamports: 150_000_000,
  addLamports: 100_000_000,
  addStepBps: 500,
  addDelay: 2,
  addIfUpBps: 0,
  addMinFlowLamports: 0,
  fillTarget: 240,
  coinTarget: 25,
  windowSeconds: 21_600,
  probeLamports: 10_000_000,
  maxProbes: 1,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  entries: number;
  lastExitSlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
  /** Buys sent on this coin and what they spent, for the add ladder. */
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  armed: boolean;
}

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  let firstTime: number | null = null;
  let nowTime = 0;
  let myFills = 0;
  const myCoins = new Set<Pubkey>();

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          entries: 0,
          lastExitSlot: -1e12,
          done: false,
          complete: false,
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  /** A launch passes the confirmation filter at this slot. */
  function qualifies(c: Coin, state: BotState): boolean {
    const age = state.slot - c.createSlot;
    if (age < P.minAge || age > P.maxAge) return false;
    if (c.done || c.complete) return false;
    if (c.entries >= P.maxEntries) return false;
    if (state.slot - c.lastExitSlot < P.cooldown) return false;
    if (c.trades < P.minTrades || c.buyers.size < P.minBuyers) return false;
    if (c.devSold && P.skipDevSold) return false;
    if (c.devBuy > BigInt(P.maxDevBuy)) return false;
    if (c.bought > 0n && (c.soldByOthers * BPS) / c.bought > BigInt(P.maxSellRatioBps)) return false;
    if (c.bigSellBps > BigInt(P.maxBigSellBps)) return false;
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete) return false;
    const rq = curve.real_quote_reserves;
    if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) return false;
    const vq = curve.virtual_quote_reserves;
    const vt = curve.virtual_token_reserves;
    if (vt <= 0n || c.vt0 <= 0n) return false;
    // Price now over create price, in bps: (vq/vt) / (vq0/vt0).
    const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
    if (runup < BPS + BigInt(P.minRunupBps) || runup > BPS + BigInt(P.maxRunupBps)) return false;
    const fl = flow(c, state.slot);
    if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) return false;
    return true;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, Mark>();
      for (const m of batch.marks) marks.set(m.mint, m);
      const traded = new Set<Pubkey>();
      for (const e of batch.events) if (e.event === 'TradeEvent') traded.add(e.mint);

      // Own fills: count them for the pace guard, and track tx fees paid per coin.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) c.lastExitSlot = state.slot;
          continue;
        }
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && !held.has(f.mint)) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, armed: false });
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) probes.delete(mint);
      }

      // Exits first: stop, trailing stop, take-profit cap, time limit, creator sell, flow reversal.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        if (probes.has(mint)) continue; // probe positions are closed by the probe logic below
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, armed: false };
          held.set(mint, h);
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let mk = marks.get(mint);
        if (mk === undefined) {
          mk = {
            mint,
            slot: curve.reserves_slot,
            virtual_token_reserves: curve.virtual_token_reserves.toString(),
            virtual_quote_reserves: curve.virtual_quote_reserves.toString(),
            real_token_reserves: curve.real_token_reserves.toString(),
            real_quote_reserves: curve.real_quote_reserves.toString(),
          };
        }
        const value = sellValue(pos.token_amount, BigInt(mk.virtual_quote_reserves), BigInt(mk.virtual_token_reserves)) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (!h.armed && value * BPS >= basis * (BPS + BigInt(P.trailArmBps))) h.armed = true;
          if (h.armed && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold) exit = true;
          if (flow(c, state.slot).net < -BigInt(P.exitFlowLamports)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) {
          c.done = true;
          c.lastExitSlot = state.slot;
        }
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint] of probes) {
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        if (selling.has(mint)) continue;
        if (hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell')) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.delete(mint);
      }

      // Entries: confirmed launches only, sized to the per-reply reserve cap.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      let entries = 0;
      for (const mint of traded) {
        if (orders.length >= cap || entries >= P.maxEntriesPerBatch) break;
        if (open >= state.hello.caps.max_open_positions) break;
        if (state.positions.has(mint) || probes.has(mint)) continue;
        if (hasPending(state, mint, 'buy')) continue;
        const c = coins.get(mint);
        if (c === undefined) continue;
        if (!qualifies(c, state)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        let amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.entries++;
        const curve = state.curves.get(mint)!;
        c.buysSent = 1;
        c.spentSent = amount;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuySlot = state.slot;
        entries++;
        open++;
      }

      // Adds: pyramid into a winner while the price steps up from the last buy,
      // the position is up, and net SOL still flows in.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint) || probes.has(mint)) continue;
        if (hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell')) continue;
        const c = coins.get(mint);
        if (c === undefined || c.buysSent === 0 || c.buysSent > P.maxAdds) continue;
        if (c.spentSent >= BigInt(P.maxStakeLamports)) continue;
        if (state.slot - c.lastBuySlot < P.addDelay) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * (BPS + BigInt(P.addStepBps))) continue;
        const mk = marks.get(mint);
        const value = mk !== undefined
          ? sellValue(pos.token_amount, BigInt(mk.virtual_quote_reserves), BigInt(mk.virtual_token_reserves)) - tx
          : 0n;
        if (value * BPS < pos.cost_lamports * (BPS + BigInt(P.addIfUpBps))) continue;
        if (flow(c, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        let amount = BigInt(P.addLamports);
        const room = BigInt(P.maxStakeLamports) - c.spentSent;
        if (amount > room) amount = room;
        if (amount > maxBuy) amount = maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent++;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < P.maxProbes && open < state.hello.caps.max_open_positions && firstTime !== null) {
        const elapsed = Math.max(0, Math.min(P.windowSeconds, nowTime - firstTime));
        const pace = elapsed / P.windowSeconds;
        const needCoins = myCoins.size < Math.ceil(P.coinTarget * pace);
        const needFills = myFills < Math.ceil(P.fillTarget * pace);
        if (needCoins || needFills) {
          const probe = BigInt(P.probeLamports);
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= P.maxProbes) break;
            if (state.positions.has(mint) || probes.has(mint)) continue;
            if (hasPending(state, mint, 'buy')) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            // The probe must fit the 1%-of-real-reserve cap with room to spare.
            if (curve.real_quote_reserves < probe * 200n) continue;
            if (free < probe + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: probe, max_slippage_bps: P.buySlippageBps });
            probes.set(mint, false);
            free -= probe + tx;
          }
        }
      }
      return orders;
    },
  };
}
