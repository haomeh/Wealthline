import type { Position } from './model'
import { replayTrades } from './trades'
import { xirr } from './xirr'

export interface ReturnInputs {
  opening?: { date: string; price: number }
  dividends: { id: string; date: string; amount: number; price?: number }[]
}

export interface HoldingReturns {
  start: string | null
  gain: number | null
  dividends: number
  xirr: number | null
  twr: number | null
  reason?: string
  xirrReason?: string
  twrReason?: string
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('績效資料格式錯誤')
  return value as Record<string, unknown>
}

function date(value: unknown): string {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error('績效日期無效')
  return value
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('股息與價格必須大於零')
  return value
}

export function parseReturnInputs(raw: unknown): ReturnInputs {
  const input = record(raw)
  const opening = input.opening === undefined ? undefined : record(input.opening)
  if (!Array.isArray(input.dividends)) throw new Error('股息紀錄格式錯誤')
  const ids = new Set<string>()
  let total = 0
  const dividends = input.dividends.map(item => {
    const row = record(item)
    if (typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id)) throw new Error('股息識別碼缺少或重複')
    ids.add(row.id)
    const amount = positive(row.amount)
    total += amount
    if (!Number.isFinite(total)) throw new Error('股息合計超出範圍')
    return { id: row.id, date: date(row.date), amount, ...(row.price !== undefined && {price: positive(row.price)}) }
  })
  return { ...(opening && { opening: { date: date(opening.date), price: positive(opening.price) } }), dividends }
}

// Each cash flow belongs to the investor, in the holding's native currency.
// Mark all existing units at the execution price immediately before a trade.
// Link the pre-flow price movement and the fee-adjusted post-flow return separately.
export function holdingReturns(p: Position, today: string): HoldingReturns {
  const { opening, dividends } = p.returnInputs ?? { dividends: [] }
  const result: HoldingReturns = {start: null, gain: null, dividends: dividends.reduce((n,d) => n + d.amount, 0), xirr: null, twr: null}
  const unavailable = (reason: string) => ({ ...result, reason })
  const trades = p.tradeBook ? replayTrades(p.tradeBook).rows.map(row => row.trade) : []
  let quantity = p.tradeBook?.openingQuantity ?? p.quantity
  if (p.type !== 'holding' || quantity < 0) return unavailable('僅支援非負持倉。')
  if (quantity > 0 && !opening) return unavailable('請補上期初日期與當日市價。')
  const start = quantity > 0 ? opening?.date : trades[0]?.date
  if (!start) return unavailable('尚無持倉或買入紀錄。')
  result.start = start
  if (start > today || trades.some(t => t.date > today) || dividends.some(d => d.date > today)) return unavailable('含未來日期，請檢查交易與股息。')
  if ((quantity > 0 && trades[0] && trades[0].date <= start) || dividends.some(d => d.date < start || (d.date === start && quantity > 0))) {
    return unavailable('期初日期須早於交易與股息，股息不可早於首次買入。')
  }
  if (p.quantity > 0 && !(p.price > 0 && Number.isFinite(p.price))) return unavailable('缺少目前市價。')

  let mark = quantity > 0 ? opening!.price : 0
  let factor = 1
  const flows = [{ date: start, amount: -quantity * mark }]
  // Stable sorting keeps same-day execution order; dividends are paid at close.
  const payouts = new Map<string, { date: string; amount: number; price?: number }>()
  for (const { date, amount, price } of dividends) {
    const prior = payouts.get(date)
    if (prior?.price && price && price !== prior.price) result.twrReason = '同日股息的收盤價不一致。'
    payouts.set(date, { date, price: price ?? prior?.price, amount: amount + (prior?.amount ?? 0) })
  }
  const events = [...trades, ...payouts.values()].sort((a,b) => a.date.localeCompare(b.date))
  for (const event of events) {
    if ('side' in event) {
      const { date, price, fee } = event
      if (quantity > 0) factor *= price / mark
      const gross = event.quantity * price
      if (event.side === 'buy') {
        quantity += event.quantity
        const value = quantity * price
        factor *= value / (value + fee)
        flows.push({ date, amount: -(gross + fee) })
      } else {
        factor *= 1 - fee / (quantity * price)
        if (factor <= 0) result.twrReason = '交易費用使持倉價值耗盡，無法連結報酬。'
        flows.push({ date, amount: gross - fee })
        const remaining = quantity - event.quantity
        quantity = remaining <= quantity * 8 * Number.EPSILON ? 0 : remaining
      }
      mark = price
    } else {
      flows.push({date: event.date, amount: event.amount})
      if (!quantity) result.twrReason = '股息入帳時無持倉，無法計算再投資報酬。'
      else if (!event.price) result.twrReason = '請補上股息入帳日的收盤價。'
      else {
        factor *= (event.price + event.amount / quantity) / mark
        mark = event.price
      }
    }
  }
  if (p.quantity > 0) {
    factor *= p.price / mark
    flows.push({date: today, amount: p.quantity * p.price})
  }
  const gain = flows.reduce((sum, flow) => sum + flow.amount, 0)
  if (!Number.isFinite(gain)) return unavailable('金額超出可計算範圍。')
  result.gain = gain
  result.xirr = xirr(flows)
  if (result.xirr === null) result.xirrReason = '需要跨日現金流與可確定的單一年化報酬率。'
  if (!result.twrReason && Number.isFinite(factor) && factor > 0) result.twr = factor - 1
  else result.twrReason ??= '報酬超出可計算範圍。'
  return result
}
