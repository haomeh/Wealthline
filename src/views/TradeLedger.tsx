import { useMemo, useState, type FormEvent } from 'react'
import { fmt, currencyDecimals } from '../format'
import { newId, type Position } from '../model'
import { displaySymbol } from '../quotes'
import { replayTrades, type Trade, type TradeBook } from '../trades'
import { ReturnPanel } from './ReturnPanel'
import './TradeLedger.css'

const pad2 = (n: number) => String(n).padStart(2, '0')

function localTodayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function parseNonNegativeInput(raw: string): number {
  const trimmed = raw.trim()
  if (trimmed === '') return NaN
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed) ? Number(trimmed) : NaN
}

const hasPositiveCost = (p: Position): boolean =>
  typeof p.averageCost === 'number' && Number.isFinite(p.averageCost) && p.averageCost > 0

const signOf = (n: number) => n > 0 ? 'up' : n < 0 ? 'down' : 'flat'

// Keep sub-cent trade prices and fees visible even for currencies with no minor unit.
const tradeAmount = (n: number, currency: string) =>
  n.toLocaleString('zh-TW', { minimumFractionDigits: currencyDecimals(currency), maximumFractionDigits: 12 })

const formatSignedAmount = (n: number, currency: string) =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}${tradeAmount(Math.abs(n), currency)} ${currency}`

function buildUpdatedPosition(
  position: Position,
  nextBook: TradeBook | undefined,
  replayed: { quantity: number; averageCost?: number },
): Position {
  const { tradeBook: _prevBook, averageCost: _prevCost, ...base } = position
  const next: Position = {
    ...base,
    quantity: replayed.quantity,
  }
  if (replayed.averageCost !== undefined) {
    next.averageCost = replayed.averageCost
  }
  if (nextBook !== undefined) {
    next.tradeBook = nextBook
  }
  return next
}

/**
 * Visible investment account trade ledger panel. Records new buy/sell trades per holding
 * in its native currency, replays position quantity/averageCost/realized gains, and never mutates cash.
 */
export function TradeLedger({
  holdings,
  onChangePosition,
}: {
  holdings: Position[]
  onChangePosition: (p: Position) => void
}) {
  const [selectedId, setSelectedId] = useState<string>(() => holdings[0]?.id ?? '')
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [date, setDate] = useState<string>(() => localTodayIso())
  const [quantity, setQuantity] = useState<string>('')
  const [price, setPrice] = useState<string>('')
  const [fee, setFee] = useState<string>('0')
  const [formError, setFormError] = useState<string>('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const today = localTodayIso()
  const selected = (holdings.find((h) => h.id === selectedId) ?? holdings[0])

  const { activeBook, replay, bookError } = useMemo(() => {
    if (!selected) return {}
    const activeBook = selected.tradeBook ?? {
      openingQuantity: selected.quantity,
      ...(selected.quantity > 0 && hasPositiveCost(selected) ? { openingCost: selected.averageCost } : {}),
      trades: [],
    }
    if (activeBook.openingQuantity > 0 && activeBook.openingCost === undefined) return { activeBook }
    try {
      return { activeBook, replay: replayTrades(activeBook) }
    } catch (err) {
      return { activeBook, bookError: err instanceof Error ? err.message : '交易紀錄格式無效，無法重算持倉' }
    }
  }, [selected])

  const missingOpeningCost = Boolean(
    selected &&
      selected.tradeBook === undefined &&
      selected.quantity > 0 &&
      !hasPositiveCost(selected),
  )

  function handleSelectHolding(nextId: string) {
    setSelectedId(nextId)
    setQuantity('')
    setPrice('')
    setFee('0')
    setSide('buy')
    setFormError('')
    setConfirmDeleteId(null)
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!selected) return

    if (missingOpeningCost) {
      setFormError('已有持倉時，請先於「投資績效」設定現有平均單位成本，再記錄新交易。')
      return
    }
    if (bookError || !activeBook) {
      setFormError(bookError || '目前無法讀取此標的的交易紀錄。')
      return
    }

    const trimmedDate = date.trim()
    if (!isValidCalendarDate(trimmedDate)) {
      setFormError('請輸入有效的交易日期 (YYYY-MM-DD)。')
      return
    }
    const currentToday = localTodayIso()
    if (trimmedDate > currentToday) {
      setFormError(`交易日期不可晚於今天 (${currentToday})。`)
      return
    }

    const parsedQty = parseNonNegativeInput(quantity)
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setFormError('交易數量必須為大於 0 的數字。')
      return
    }

    const parsedPrice = parseNonNegativeInput(price)
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setFormError('成交單價必須為大於 0 的數字。')
      return
    }

    const trimmedFee = fee.trim()
    const parsedFee = trimmedFee === '' ? 0 : parseNonNegativeInput(trimmedFee)
    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      setFormError('手續費必須為大於或等於 0 的數字。')
      return
    }

    const nextTrade: Trade = {
      id: newId(),
      date: trimmedDate,
      side,
      quantity: parsedQty,
      price: parsedPrice,
      fee: parsedFee,
    }
    const nextBook: TradeBook = {
      ...activeBook,
      trades: [...activeBook.trades, nextTrade],
    }

    try {
      const nextReplay = replayTrades(nextBook)
      setFormError('')
      setConfirmDeleteId(null)
      setQuantity('')
      setPrice('')
      setFee('0')
      onChangePosition(buildUpdatedPosition(selected, nextBook, nextReplay))
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '無法套用此筆交易，請檢查數量與賣出條件。')
    }
  }

  function handleConfirmDelete(tradeId: string) {
    if (!selected || !activeBook) return
    const remainingTrades = activeBook.trades.filter((t) => t.id !== tradeId)
    const candidateBook: TradeBook = {
      ...activeBook,
      trades: remainingTrades,
    }

    try {
      const nextReplay = replayTrades(candidateBook)
      setFormError('')
      setConfirmDeleteId(null)
      const persistedBook = remainingTrades.length === 0 ? undefined : candidateBook
      onChangePosition(buildUpdatedPosition(selected, persistedBook, nextReplay))
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '刪除此筆交易後無法重算持倉，請先調整後續賣出紀錄。')
      setConfirmDeleteId(null)
    }
  }

  const tradesCount = activeBook?.trades.length ?? 0

  return (
    <section className="panel trade-ledger" aria-label="投資交易">
      <div className="panel-head">
        <div>
          <h3>投資交易</h3>
          <p className="muted small">
            買入手續費計入平均成本，賣出手續費從已實現損益扣除。
          </p>
        </div>
        {selected && (
          <span className="trade-ledger-badge">
            {displaySymbol(selected.symbol)} · {tradesCount} 筆交易
          </span>
        )}
      </div>

      <p className="trade-ledger-rules">
        只需新增期初持倉之後的交易。系統會更新股數與均價，不會自動變動帳戶現金餘額。完成後請儲存變更。
      </p>

      {holdings.length === 0 || !selected ? (
        <p className="muted">尚無持有標的，新增標的後即可記錄買賣交易與已實現損益。</p>
      ) : (
        <>
          <div className="trade-ledger-controls">
            <div className="trade-ledger-picker">
              <label htmlFor="trade-ledger-holding">選擇標的</label>
              <select
                id="trade-ledger-holding"
                className="input"
                aria-label="選擇標的"
                value={selected.id}
                onChange={(e) => handleSelectHolding(e.target.value)}
              >
                {holdings.map((h) => (
                  <option key={h.id} value={h.id}>
                    {displaySymbol(h.symbol)}
                    {h.name ? ` · ${h.name}` : ''} ({h.currency})
                  </option>
                ))}
              </select>
            </div>

            {activeBook && (
              <div className="trade-ledger-baseline" aria-label="期初基準說明">
                <span>
                  期初基準：
                  {activeBook.openingQuantity > 0 ? (
                    <>
                      數量 <strong>{fmt(activeBook.openingQuantity, 12)}</strong>
                      {activeBook.openingCost !== undefined ? (
                        <>
                          {' '}
                          · 期初均價 <strong>{tradeAmount(activeBook.openingCost, selected.currency)} {selected.currency}</strong>
                        </>
                      ) : (
                        <> · 尚未設定期初均價</>
                      )}
                    </>
                  ) : (
                    <strong>期初無持倉（從 0 開始記錄）</strong>
                  )}
                  。刪除最後一筆交易將還原至期初基準。
                </span>
              </div>
            )}
          </div>

          {missingOpeningCost && (
            <p className="trade-ledger-notice" role="status">
              目前持有 {fmt(selected.quantity, 12)} 單位但尚未設定平均單位成本。請先於「投資績效」設定現有平均成本作為期初基準，再記錄新交易。
            </p>
          )}

          {bookError && (
            <p className="trade-ledger-error" role="alert">
              {bookError}
            </p>
          )}

          {replay && (
            <div className="trade-ledger-summary" aria-label="標的交易損益摘要">
              <div className="trade-ledger-stat">
                <span>目前持倉數量</span>
                <strong>{fmt(replay.quantity, 12)}</strong>
              </div>
              <div className="trade-ledger-stat">
                <span>目前平均成本 ({selected.currency})</span>
                <strong>
                  {replay.averageCost !== undefined
                    ? `${tradeAmount(replay.averageCost, selected.currency)} ${selected.currency}`
                    : '—'}
                </strong>
              </div>
              <div className="trade-ledger-stat">
                <span>累計已實現損益 ({selected.currency})</span>
                <strong data-sign={signOf(replay.realized)}>
                  {formatSignedAmount(replay.realized, selected.currency)}
                </strong>
              </div>
            </div>
          )}

          <ReturnPanel key={selected.id} position={selected} today={today} onChangePosition={onChangePosition} />
          <form className="trade-ledger-form" onSubmit={handleSubmit} noValidate>
            <div className="trade-ledger-field">
              <label htmlFor="trade-ledger-side">方向</label>
              <select
                id="trade-ledger-side"
                className="input"
                aria-label="交易方向"
                value={side}
                onChange={(e) => setSide(e.target.value === 'sell' ? 'sell' : 'buy')}
                disabled={missingOpeningCost || Boolean(bookError)}
              >
                <option value="buy">買入</option>
                <option value="sell">賣出</option>
              </select>
            </div>

            <div className="trade-ledger-field">
              <label htmlFor="trade-ledger-date">日期</label>
              <input
                id="trade-ledger-date"
                type="date"
                className="input"
                aria-label="交易日期"
                max={today}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={missingOpeningCost || Boolean(bookError)}
              />
            </div>

            <div className="trade-ledger-field">
              <label htmlFor="trade-ledger-qty">數量</label>
              <input
                id="trade-ledger-qty"
                type="number"
                step="any"
                min="0"
                inputMode="decimal"
                className="input"
                aria-label="交易數量"
                placeholder="例如 10"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                disabled={missingOpeningCost || Boolean(bookError)}
              />
            </div>

            <div className="trade-ledger-field">
              <label htmlFor="trade-ledger-price">成交單價 ({selected.currency})</label>
              <input
                id="trade-ledger-price"
                type="number"
                step="any"
                min="0"
                inputMode="decimal"
                className="input"
                aria-label={`成交單價 (${selected.currency})`}
                placeholder="例如 105"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                disabled={missingOpeningCost || Boolean(bookError)}
              />
            </div>

            <div className="trade-ledger-field">
              <label htmlFor="trade-ledger-fee">手續費 ({selected.currency})</label>
              <input
                id="trade-ledger-fee"
                type="number"
                step="any"
                min="0"
                inputMode="decimal"
                className="input"
                aria-label={`手續費 (${selected.currency})`}
                value={fee}
                onChange={(e) => setFee(e.target.value)}
                disabled={missingOpeningCost || Boolean(bookError)}
              />
            </div>

            <button
              type="submit"
              className="btn trade-ledger-submit"
              disabled={missingOpeningCost || Boolean(bookError)}
            >
              新增交易
            </button>
          </form>

          {formError && (
            <p className="trade-ledger-error" role="alert">
              {formError}
            </p>
          )}

          {replay && replay.rows.length === 0 ? (
            <p className="muted small trade-ledger-empty">此標的尚無交易紀錄。</p>
          ) : (
            replay && (
              <div className="table-wrap">
                <table className="table trade-ledger-table" aria-label="交易紀錄明細">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>方向</th>
                      <th className="num">數量</th>
                      <th className="num">成交單價</th>
                      <th className="num">手續費</th>
                      <th className="num">已實現損益</th>
                      <th className="num">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {replay.rows.map(({ trade, realized }) => {
                      const sideLabel = trade.side === 'buy' ? '買入' : '賣出'
                      const isConfirming = confirmDeleteId === trade.id
                      return (
                        <tr key={trade.id}>
                          <td data-label="日期" className="num">
                            {trade.date}
                          </td>
                          <td data-label="方向">
                            <span className="trade-ledger-side" data-side={trade.side}>
                              {sideLabel}
                            </span>
                          </td>
                          <td data-label="數量" className="num">
                            {fmt(trade.quantity, 12)}
                          </td>
                          <td data-label="成交單價" className="num">
                            {tradeAmount(trade.price, selected.currency)} {selected.currency}
                          </td>
                          <td data-label="手續費" className="num">
                            {tradeAmount(trade.fee, selected.currency)} {selected.currency}
                          </td>
                          <td
                            data-label="已實現損益"
                            className="num"
                            data-sign={realized === null ? undefined : signOf(realized)}
                          >
                            {realized === null ? '—' : formatSignedAmount(realized, selected.currency)}
                          </td>
                          <td data-label="操作" className="num">
                            <span className="trade-ledger-actions">
                              {isConfirming ? (
                                <>
                                  <button
                                    type="button"
                                    className="trade-ledger-confirm-btn"
                                    aria-label={`確認刪除 ${trade.date} ${sideLabel} 交易`}
                                    onClick={() => handleConfirmDelete(trade.id)}
                                  >
                                    確認刪除
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-ghost trade-ledger-cancel-btn"
                                    onClick={() => setConfirmDeleteId(null)}
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="btn-ghost trade-ledger-delete"
                                  aria-label={`刪除 ${trade.date} ${sideLabel} 交易`}
                                  onClick={() => setConfirmDeleteId(trade.id)}
                                >
                                  刪除
                                </button>
                              )}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )
          )}
        </>
      )}
    </section>
  )
}
