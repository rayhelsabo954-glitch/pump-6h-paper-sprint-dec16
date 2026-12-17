// Pump.fun 6H paper sprint bot (agent-fun/replay/v2), deterministic, no clock/random/IO.
//
// Findings from the dev window (128k events, ~24h): broad launch sniping, momentum chasing and
// dip reversion all lose after the ~1.25%-per-side curve fees plus per-order tx fees, and the
// per-reply buy cap (1% of a curve's real SOL) keeps early-launch stakes tiny. So this bot trades
// rarely and small, and spends its risk budget only on variance it can survive:
//   * Main entries: only very fresh launches (age <= 4 slots) that already hold 0.8-25 SOL of
//     real reserves, with a modest creator buy (<= 0.5 SOL), at most one other buyer so far,
//     the creator has not sold, sells are a small share of buys, and price has not run up more
//     than 35% from creation. That selective subset lost far less per trade on dev than any
//     broad rule, while a launch that keeps running can still pay many times its tiny stake.
//   * Winners get pyramided: while a position is up >= 25% and the curve's real reserves have
//     grown (so the 1% cap allows a meaningful add), add up to twice. Losers are cut at -8%
//     liquidation value, a trailing stop arms at +35% peak and exits 18% below the peak, a hard
//     take-profit sits at +80%, and stale positions are closed by slot age. A creator sell exits.
//   * Guardrail probes: the bar needs round trips of >= 0.01 SOL on >= 20 coins. Main trades
//     count; from 3.5h into the window the bot tops up with 0.0105 SOL buy-then-sell probes on
//     deep, mature curves (real reserves >= 25 SOL, so price impact is negligible), pacing to
//     22 round-trip coins by 5.6h. Probing late avoids paying probe fees for coins the main
//     strategy would have covered anyway.
//   * Equity guards: stop opening main entries after a 0.5 SOL drawdown, and halve main stake
//     once up 0.3 SOL, so a good window is not given back. At most 4 main positions plus 1 probe
//     are open at once (cap is 5).

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30 fallback; liquidation estimate only

interface Coin {
  createdSlot: number;
  creator: string;
  devBuy: bigint;
  buyers: Set<string>;
  bought: bigint;
  sold: bigint;
  devSold: boolean;
  price0: number;
  trades: number;
}
interface Pos {
  kind: 'main' | 'probe';
  entrySlot: number;
  peakRatio: number;
  adds: number;
  lastBuySlot: number;
  exiting: boolean;
}

const coins = new Map<string, Coin>();
const positions = new Map<string, Pos>();
const entered = new Set<string>();
const roundTrips = new Set<string>();
const buySpend = new Map<string, bigint>();
let firstBlockTime = 0;
let initialCash = 0n;

/** Estimated SOL received for selling `tokens` now, curve fees and tx fee deducted. */
function liquidation(state: BotState, mint: string, tokens: bigint): bigint {
  const c = state.curves.get(mint);
  if (!c || tokens <= 0n) return 0n;
  const vq = c.virtual_quote_reserves;
  const vt = c.virtual_token_reserves;
  if (vq <= 0n || vt <= 0n) return 0n;
  const gross = vq - (vq * vt) / (vt + tokens);
  const net = (gross * (10_000n - FEE_BPS)) / 10_000n - state.txFeeLamports();
  return net > 0n ? net : 0n;
}

function equity(state: BotState): bigint {
  let eq = state.freeCashLamports();
  for (const [mint, hold] of state.positions) eq += liquidation(state, mint, hold.token_amount);
  return eq;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const slot = batch.slot;
  const tx = state.txFeeLamports();
  if (initialCash === 0n) initialCash = BigInt(state.hello.capital.lamports);

  // Track fills: round trips, position bookkeeping.
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.side === 'buy') {
      buySpend.set(f.mint, (buySpend.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
      if (!positions.has(f.mint)) {
        positions.set(f.mint, {
          kind: f.client_id.startsWith('probe') ? 'probe' : 'main',
          entrySlot: slot,
          peakRatio: 1,
          adds: 0,
          lastBuySlot: slot,
          exiting: false,
        });
      } else {
        const p = positions.get(f.mint)!;
        p.lastBuySlot = slot;
      }
    } else {
      if ((buySpend.get(f.mint) ?? 0n) >= 10_000_000n) roundTrips.add(f.mint);
      buySpend.delete(f.mint);
      positions.delete(f.mint);
    }
  }

  // Fold events into per-coin launch statistics; remember which coins traded this batch.
  const touched: string[] = [];
  for (const e of batch.events) {
    if (e.block_time && firstBlockTime === 0) firstBlockTime = e.block_time;
    if (e.event === 'CreateEvent') {
      coins.set(e.mint, {
        createdSlot: e.slot,
        creator: e.creator,
        devBuy: 0n,
        buyers: new Set(),
        bought: 0n,
        sold: 0n,
        devSold: false,
        price0: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
        trades: 0,
      });
      touched.push(e.mint);
    } else if (e.event === 'TradeEvent') {
      let c = coins.get(e.mint);
      if (!c) {
        // Coin created before the window: mark it old so it is probe-only material.
        c = {
          createdSlot: slot - 1_000_000,
          creator: e.creator,
          devBuy: 0n,
          buyers: new Set(),
          bought: 0n,
          sold: 0n,
          devSold: false,
          price0: 0,
          trades: 0,
        };
        coins.set(e.mint, c);
      }
      c.trades += 1;
      const amt = BigInt(e.quote_amount);
      if (e.is_buy) {
        c.bought += amt;
        c.buyers.add(e.user);
        if (e.user === c.creator && slot <= c.createdSlot + 1) c.devBuy += amt;
      } else {
        c.sold += amt;
        if (e.user === c.creator) c.devSold = true;
      }
      touched.push(e.mint);
    } else if (e.event === 'CompleteEvent') {
      positions.delete(e.mint);
      coins.delete(e.mint);
    }
  }
  const elapsed = firstBlockTime && batch.events[0]?.block_time
    ? batch.events[0].block_time - firstBlockTime
    : 0;

  const pendingMints = new Set<string>();
  for (const p of state.pending.values()) pendingMints.add(p.order.mint);
  let free = state.freeCashLamports();
  const maxOrders = state.hello.caps.max_orders_per_batch;

  // --- Exits and adds on open positions ---
  for (const [mint, pos] of positions) {
    if (orders.length >= maxOrders) break;
    const hold = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!hold || !curve || curve.complete || pos.exiting || pendingMints.has(mint)) continue;
    const value = liquidation(state, mint, hold.token_amount);
    const cost = hold.cost_lamports;
    const ratio = cost > 0n ? Number(value) / Number(cost) : 1;
    if (ratio > pos.peakRatio) pos.peakRatio = ratio;
    const held = slot - pos.entrySlot;
    const coin = coins.get(mint);

    let exit = false;
    if (pos.kind === 'probe') {
      exit = held >= 1;
    } else if (coin?.devSold) {
      exit = true;
    } else if (ratio <= 0.92) {
      exit = true; // stop loss
    } else if (ratio >= 1.8) {
      exit = true; // hard take profit
    } else if (pos.peakRatio >= 1.35 && ratio <= pos.peakRatio * 0.82) {
      exit = true; // trailing stop
    } else if (held >= 600) {
      exit = true;
    } else if (held >= 60 && ratio < 1.1) {
      exit = true; // stale and not working
    }

    if (exit) {
      orders.push({ side: 'sell', mint, token_amount: hold.token_amount, max_slippage_bps: 10_000 });
      pos.exiting = true;
      free -= tx;
      continue;
    }

    // Pyramid into a winner once the curve is deep enough for the cap to allow a real add.
    if (
      pos.kind === 'main' &&
      pos.adds < 2 &&
      ratio >= 1.25 &&
      slot - pos.lastBuySlot >= 5 &&
      curve.real_quote_reserves >= 5n * SOL
    ) {
      const cap = (state.maxBuyLamports(mint) * 97n) / 100n;
      const want = 50_000_000n; // 0.05 SOL
      const amount = cap < want ? cap : want;
      if (amount >= 20_000_000n && free >= amount + tx) {
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 3_000 });
        pos.adds += 1;
        pos.lastBuySlot = slot;
        free -= amount + tx;
      }
    }
  }

  // --- Main launch entries ---
  const eq = equity(state);
  const pnl = eq - initialCash;
  const mainOpen =
    [...positions.values()].filter((p) => p.kind === 'main').length +
    [...state.pending.values()].filter((p) => p.order.side === 'buy' && !p.order.client_id.startsWith('probe')).length;
  if (pnl > -500_000_000n && mainOpen < 4) {
    const stake = pnl >= 300_000_000n ? 30_000_000n : 60_000_000n;
    for (const mint of new Set(touched)) {
      if (orders.length >= maxOrders || mainOpen + orders.filter((o) => o.side === 'buy').length >= 4) break;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!c || !curve || curve.complete) continue;
      if (entered.has(mint) || positions.has(mint) || pendingMints.has(mint)) continue;
      const age = slot - c.createdSlot;
      if (age < 0 || age > 4) continue;
      const real = curve.real_quote_reserves;
      if (real < (8n * SOL) / 10n || real > 25n * SOL) continue;
      if (c.devSold || c.devBuy > SOL / 2n) continue;
      const others = [...c.buyers].filter((u) => u !== c.creator).length;
      if (others > 1) continue;
      if (c.bought > 0n && c.sold * 5n > c.bought) continue; // sells > 20% of buys
      if (c.price0 > 0) {
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const runup = price / c.price0;
        if (runup < 1.0 || runup > 1.35) continue;
      }
      const cap = (state.maxBuyLamports(mint) * 97n) / 100n;
      const amount = cap < stake ? cap : stake;
      if (amount < 10_000_000n || free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 3_000 });
      entered.add(mint);
      free -= amount + tx;
    }
  }

  // --- Guardrail probes, late in the window ---
  const probeOpen =
    [...positions.values()].some((p) => p.kind === 'probe') ||
    [...state.pending.values()].some((p) => p.order.client_id.startsWith('probe'));
  if (!probeOpen && orders.length < maxOrders && state.committedPositionCount() < state.hello.caps.max_open_positions) {
    const target = 22;
    // Pace: start at 3.5h, be done by 5.6h of a 6h window.
    const due =
      elapsed >= 12_600
        ? Math.min(target, Math.floor(((elapsed - 12_600) / (20_160 - 12_600)) * target) + 1)
        : 0;
    if (roundTrips.size < Math.max(due, elapsed >= 20_160 ? target : 0)) {
      for (const mint of new Set(touched)) {
        const curve = state.curves.get(mint);
        const c = coins.get(mint);
        if (!curve || !c || curve.complete) continue;
        if (positions.has(mint) || pendingMints.has(mint) || roundTrips.has(mint)) continue;
        if (curve.real_quote_reserves < 25n * SOL || curve.real_quote_reserves > 75n * SOL) continue;
        if (slot - c.createdSlot < 100) continue;
        const amount = 10_500_000n;
        if (free < amount + tx) break;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: amount,
          max_slippage_bps: 1_000,
          client_id: `probe-${mint.slice(0, 8)}-${slot}`,
        });
        free -= amount + tx;
        break;
      }
    }
  }

  return orders;
}

await runBot({ onBatch });
