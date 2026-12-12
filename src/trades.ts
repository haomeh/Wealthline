export type Trade = {
  id: string
  date: string
  side: 'buy' | 'sell'
  quantity: number
  price: number
  fee: number
}

export type TradeBook = {
  openingQuantity: number
  openingCost?: number
  trades: Trade[]
}

export type TradeReplayRow = {
  trade: Trade
  realized: number | null
}

export type TradeReplayResult = {
  quantity: number
  averageCost?: number
  realized: number
  rows: TradeReplayRow[]
}

const QTY_DUST_REL_TOL = 8 * Number.EPSILON
const REALIZED_DUST_REL_TOL = 8 * Number.EPSILON

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01') return false
  const parsed = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(parsed)) return false
  return new Date(parsed).toISOString().slice(0, 10) === date
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function cleanRealizedDust(value: number, scale: number): number {
  if (Math.abs(value) <= scale * REALIZED_DUST_REL_TOL) return 0
  return normalizeZero(value)
}

function validateAndNormalizeTradeBook(raw: unknown): TradeBook {
  if (!isPlainObject(raw)) {
    throw new Error('交易紀錄資料格式不正確：必須為物件。')
  }

  if (!isFiniteNonNegative(raw.openingQuantity)) {
    throw new Error('期初數量必須是大於或等於 0 的有效數字。')
  }
  const openingQuantity = normalizeZero(raw.openingQuantity)

  let openingCost: number | undefined
  if (openingQuantity > 0) {
    if (!isFinitePositive(raw.openingCost)) {
      throw new Error('期初數量大於 0 時，期初平均成本必須是大於 0 的有效數字。')
    }
    if (!Number.isFinite(openingQuantity * raw.openingCost)) {
      throw new Error('期初數量與期初平均成本相乘後超出可計算範圍。')
    }
    openingCost = raw.openingCost
  } else if (raw.openingCost !== undefined) {
    throw new Error('期初數量為 0 時，不可設定期初平均成本。')
  }

  if (!Array.isArray(raw.trades)) {
    throw new Error('交易明細（trades）必須是陣列。')
  }

  const seenIds = new Set<string>()
  const trades: Trade[] = raw.trades.map((item, index) => {
    const label = `第 ${index + 1} 筆交易`
    if (!isPlainObject(item)) {
      throw new Error(`${label}格式不正確：必須為物件。`)
    }

    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) {
      throw new Error(`${label}缺少有效的交易編號（id）。`)
    }
    if (seenIds.has(id)) {
      throw new Error(`交易編號重複：${id}。`)
    }
    seenIds.add(id)

    const date = typeof item.date === 'string' ? item.date.trim() : ''
    if (!isCalendarDate(date)) {
      throw new Error(`${label}的日期格式不正確，必須為有效的 YYYY-MM-DD 日期。`)
    }

    if (item.side !== 'buy' && item.side !== 'sell') {
      throw new Error(`${label}的買賣別（side）必須為 buy 或 sell。`)
    }

    if (!isFinitePositive(item.quantity)) {
      throw new Error(`${label}的數量必須是大於 0 的有效數字。`)
    }

    if (!isFinitePositive(item.price)) {
      throw new Error(`${label}的單價必須是大於 0 的有效數字。`)
    }

    if (!isFiniteNonNegative(item.fee)) {
      throw new Error(`${label}的手續費必須是大於或等於 0 的有效數字。`)
    }

    if (!Number.isFinite(item.quantity * item.price)) {
      throw new Error(`${label}的金額超出可計算範圍。`)
    }

    return {
      id,
      date,
      side: item.side,
      quantity: item.quantity,
      price: item.price,
      fee: normalizeZero(item.fee),
    }
  })

  return {
    openingQuantity,
    ...(openingCost !== undefined ? { openingCost } : {}),
    trades,
  }
}

/**
 * Replays a trade book in chronological YYYY-MM-DD order (preserving input order
 * for same-day trades) using weighted average cost accounting.
 */
export function replayTrades(book: TradeBook): TradeReplayResult {
  const normalized = validateAndNormalizeTradeBook(book)

  const ordered = normalized.trades
    .map((trade, index) => ({ trade, index }))
    .sort((a, b) => {
      if (a.trade.date < b.trade.date) return -1
      if (a.trade.date > b.trade.date) return 1
      return a.index - b.index
    })

  let quantity = normalized.openingQuantity
  let averageCost = quantity > 0 ? normalized.openingCost : undefined
  let totalCost = quantity > 0 && averageCost !== undefined ? quantity * averageCost : 0
  let realized = 0
  const rows: TradeReplayRow[] = []

  for (const { trade } of ordered) {
    const gross = trade.quantity * trade.price
    if (!Number.isFinite(gross)) {
      throw new Error(`交易計算發生數值溢位（${trade.date}），請檢查數量、價格與手續費。`)
    }

    if (trade.side === 'buy') {
      const buyCost = gross + trade.fee
      const nextTotalCost = totalCost + buyCost
      const nextQuantity = quantity + trade.quantity
      const nextAverageCost = nextTotalCost / nextQuantity
      if (
        !Number.isFinite(buyCost) ||
        !Number.isFinite(nextTotalCost) ||
        !Number.isFinite(nextQuantity) ||
        !Number.isFinite(nextAverageCost) ||
        nextAverageCost <= 0
      ) {
        throw new Error(`交易計算發生數值溢位（${trade.date}），請檢查數量、價格與手續費。`)
      }

      quantity = nextQuantity
      totalCost = nextTotalCost
      averageCost = nextAverageCost
      rows.push({ trade, realized: null })
      continue
    }

    const qtyTol = Math.max(quantity, trade.quantity) * QTY_DUST_REL_TOL
    if (trade.quantity > quantity + qtyTol) {
      throw new Error(`賣出數量超出持有數量：${trade.date} 賣出 ${trade.quantity}，但當時僅持有 ${quantity}。`)
    }

    const proceeds = gross - trade.fee
    if (!Number.isFinite(proceeds)) {
      throw new Error(`交易計算發生數值溢位（${trade.date}），請檢查數量、價格與手續費。`)
    }

    const remaining = quantity - trade.quantity
    const isFullSale = remaining <= qtyTol
    const currentAvg = averageCost ?? 0

    let costOfSold: number
    if (isFullSale) {
      costOfSold = totalCost
      quantity = 0
      totalCost = 0
      averageCost = undefined
    } else {
      costOfSold = currentAvg * trade.quantity
      const nextTotalCost = currentAvg * remaining
      if (!Number.isFinite(costOfSold) || !Number.isFinite(nextTotalCost)) {
        throw new Error(`交易計算發生數值溢位（${trade.date}），請檢查數量、價格與手續費。`)
      }
      quantity = remaining
      totalCost = Math.max(0, nextTotalCost)
      // Weighted average unit cost remains unchanged on partial sale.
    }

    const rawTradeRealized = proceeds - costOfSold
    const nextRealized = realized + rawTradeRealized
    if (!Number.isFinite(rawTradeRealized) || !Number.isFinite(nextRealized)) {
      throw new Error(`交易計算發生數值溢位（${trade.date}），請檢查數量、價格與手續費。`)
    }

    const tradeRealized = cleanRealizedDust(
      rawTradeRealized,
      Math.max(Math.abs(proceeds), Math.abs(costOfSold)),
    )
    realized = cleanRealizedDust(
      realized + tradeRealized,
      Math.max(Math.abs(realized), Math.abs(tradeRealized)),
    )
    rows.push({ trade, realized: tradeRealized })
  }

  return {
    quantity: normalizeZero(quantity),
    ...(averageCost !== undefined ? { averageCost } : {}),
    realized: normalizeZero(realized),
    rows,
  }
}

/**
 * Validates and normalizes an untrusted TradeBook payload, ensuring all fields,
 * dates, IDs, and chronological replay invariants (no oversells or overflow) hold.
 */
export function parseTradeBook(raw: unknown): TradeBook {
  const book = validateAndNormalizeTradeBook(raw)
  replayTrades(book)
  return book
}
