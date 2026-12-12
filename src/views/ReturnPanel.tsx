import { useId, useMemo, useState, type FormEvent } from 'react'
import { currencyDecimals } from '../format'
import { holdingReturns, parseReturnInputs, type HoldingReturns, type ReturnInputs } from '../holdingReturns'
import { newId, type Position } from '../model'
import { displaySymbol } from '../quotes'
import './ReturnPanel.css'


function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function parsePositiveInput(raw: string): number {
  const trimmed = raw.trim()
  if (trimmed === '') return NaN
  const value = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed) ? Number(trimmed) : NaN
  return Number.isFinite(value) && value > 0 ? value : NaN
}

const formatAmount = (n: number, currency: string) =>
  n.toLocaleString('zh-TW', { minimumFractionDigits: currencyDecimals(currency), maximumFractionDigits: 12 })

function formatSignedAmount(n: number | null, currency: string): string {
  if (n === null || !Number.isFinite(n)) return '—'
  if (n > 0) return `+${formatAmount(n, currency)} ${currency}`
  if (n < 0) return `−${formatAmount(Math.abs(n), currency)} ${currency}`
  return `${formatAmount(0, currency)} ${currency}`
}

function formatSignedPercent(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—'
  if (n > 0) return `+${(n * 100).toFixed(2)}%`
  if (n < 0) return `−${(Math.abs(n) * 100).toFixed(2)}%`
  return '0.00%'
}

const signOf = (n: number | null): 'up' | 'down' | 'flat' => {
  if (n === null || !Number.isFinite(n)) return 'flat'
  return n > 1e-9 ? 'up' : n < -1e-9 ? 'down' : 'flat'
}

function buildUpdatedPosition(position: Position, nextInputs: ReturnInputs): Position {
  const { returnInputs: _prev, ...base } = position
  const hasOpening = nextInputs.opening !== undefined
  const hasDividends = nextInputs.dividends.length > 0
  if (!hasOpening && !hasDividends) {
    return base
  }
  const normalized: ReturnInputs = {
    ...(hasOpening ? { opening: nextInputs.opening } : {}),
    dividends: nextInputs.dividends,
  }
  return {
    ...base,
    returnInputs: normalized,
  }
}

/**
 * Compact per-symbol performance metrics panel (gain, cumulative TWR, annualized XIRR)
 * with an accessible expandable editor for opening date/price and dated net cash dividends.
 */
export function ReturnPanel({
  position,
  today,
  onChangePosition,
}: {
  position: Position
  today: string
  onChangePosition: (p: Position) => void
}) {
  const baseId = useId()
  const editorId = `${baseId}-editor`
  const openingDateId = `${baseId}-opening-date`
  const openingPriceId = `${baseId}-opening-price`
  const divDateId = `${baseId}-div-date`
  const divAmountId = `${baseId}-div-amount`
  const divPriceId = `${baseId}-div-price`

  const rawInputs = position.returnInputs

  const { parsedInputs, parseError } = useMemo(() => {
    if (rawInputs === undefined) {
      return { parsedInputs: { dividends: [] } as ReturnInputs, parseError: '' }
    }
    try {
      return { parsedInputs: parseReturnInputs(rawInputs), parseError: '' }
    } catch (err) {
      return {
        parsedInputs: { dividends: [] } as ReturnInputs,
        parseError: err instanceof Error ? err.message : '報酬設定格式無效，已保留原始資料',
      }
    }
  }, [rawInputs])

  const { metrics, computeError } = useMemo(() => {
    const empty: HoldingReturns = { start: null, gain: null, dividends: 0, twr: null, xirr: null }
    if (parseError) return { metrics: empty, computeError: '' }
    try {
      return { metrics: holdingReturns(position, today), computeError: '' }
    } catch (err) {
      return { metrics: empty, computeError: err instanceof Error ? err.message : '無法計算報酬指標' }
    }
  }, [position, today, parseError])

  const openingDateSaved = parsedInputs.opening?.date ?? ''
  const openingPriceSaved = parsedInputs.opening ? String(parsedInputs.opening.price) : ''
  const openingKey = `${position.id}|${openingDateSaved}|${openingPriceSaved}`
  const divKey = `${position.id}|${today}`
  const defaultDivDate = isValidCalendarDate(today) ? today : ''

  const [expanded, setExpanded] = useState(false)
  const [openingDraftState, setOpeningDraftState] = useState<{
    key: string
    date: string
    price: string
    error: string
  } | null>(null)
  const [divDraftState, setDivDraftState] = useState<{
    key: string
    date: string
    amount: string
    price: string
    error: string
  } | null>(null)

  const openingDateDraft = openingDraftState?.key === openingKey ? openingDraftState.date : openingDateSaved
  const openingPriceDraft = openingDraftState?.key === openingKey ? openingDraftState.price : openingPriceSaved
  const openingError = openingDraftState?.key === openingKey ? openingDraftState.error : ''

  const divDateDraft = divDraftState?.key === divKey ? divDraftState.date : defaultDivDate
  const divAmountDraft = divDraftState?.key === divKey ? divDraftState.amount : ''
  const divPriceDraft = divDraftState?.key === divKey ? divDraftState.price : ''
  const divError = divDraftState?.key === divKey ? divDraftState.error : ''

  const updateOpeningDraft = (patch: Partial<{ date: string; price: string; error: string }>) => {
    setOpeningDraftState((prev) => ({
      key: openingKey,
      date: prev?.key === openingKey ? prev.date : openingDateSaved,
      price: prev?.key === openingKey ? prev.price : openingPriceSaved,
      error: prev?.key === openingKey ? prev.error : '',
      ...patch,
    }))
  }

  const updateDivDraft = (patch: Partial<{ date: string; amount: string; price: string; error: string }>) => {
    setDivDraftState((prev) => ({
      key: divKey,
      date: prev?.key === divKey ? prev.date : defaultDivDate,
      amount: prev?.key === divKey ? prev.amount : '',
      price: prev?.key === divKey ? prev.price : '',
      error: prev?.key === divKey ? prev.error : '',
      ...patch,
    }))
  }

  const symbolLabel = displaySymbol(position.symbol) || position.symbol || position.id
  const validToday = isValidCalendarDate(today)
  const sortedDividends = useMemo(
    () => [...parsedInputs.dividends].sort((a, b) => a.date.localeCompare(b.date)),
    [parsedInputs.dividends],
  )

  function validateNotFuture(date: string, label: string): string {
    if (!isValidCalendarDate(date)) {
      return `請輸入有效的${label}（YYYY-MM-DD）`
    }
    if (!validToday) {
      return `基準日期無效（${today}），無法驗證${label}`
    }
    if (date > today) {
      return `${label}不可晚於今天（${today}）`
    }
    return ''
  }

  function handleSaveOpening(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (parseError) {
      updateOpeningDraft({ error: '目前報酬設定格式無效，請先修正原始資料，避免覆蓋現有設定' })
      return
    }
    const dateErr = validateNotFuture(openingDateDraft.trim(), '期初日期')
    if (dateErr) {
      updateOpeningDraft({ error: dateErr })
      return
    }
    const parsedPrice = parsePositiveInput(openingPriceDraft)
    if (!Number.isFinite(parsedPrice)) {
      updateOpeningDraft({ error: '期初價格必須為大於 0 的數字' })
      return
    }

    setOpeningDraftState(null)
    const nextInputs: ReturnInputs = {
      opening: { date: openingDateDraft.trim(), price: parsedPrice },
      dividends: parsedInputs.dividends,
    }
    onChangePosition(buildUpdatedPosition(position, nextInputs))
  }

  function handleClearOpening() {
    if (parseError) {
      updateOpeningDraft({ error: '目前報酬設定格式無效，無法清除期初設定' })
      return
    }
    setOpeningDraftState(null)
    const nextInputs: ReturnInputs = {
      dividends: parsedInputs.dividends,
    }
    onChangePosition(buildUpdatedPosition(position, nextInputs))
  }

  function handleAddDividend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (parseError) {
      updateDivDraft({ error: '目前報酬設定格式無效，請先修正原始資料，避免覆蓋現有設定' })
      return
    }
    const trimmedDate = divDateDraft.trim()
    const dateErr = validateNotFuture(trimmedDate, '股息日期')
    if (dateErr) {
      updateDivDraft({ error: dateErr })
      return
    }
    const parsedAmount = parsePositiveInput(divAmountDraft)
    if (!Number.isFinite(parsedAmount)) {
      updateDivDraft({ error: '淨現金股息總額必須為大於 0 的數字' })
      return
    }
    const trimmedPrice = divPriceDraft.trim()
    let parsedPrice: number | undefined
    if (trimmedPrice !== '') {
      const candidate = parsePositiveInput(trimmedPrice)
      if (!Number.isFinite(candidate)) {
        updateDivDraft({ error: '股息再投資價格必須為大於 0 的數字，或留空' })
        return
      }
      parsedPrice = candidate
    }

    const nextDividend = {
      id: newId(),
      date: trimmedDate,
      amount: parsedAmount,
      ...(parsedPrice !== undefined ? { price: parsedPrice } : {}),
    }
    const nextInputs: ReturnInputs = {
      ...(parsedInputs.opening ? { opening: parsedInputs.opening } : {}),
      dividends: [...parsedInputs.dividends, nextDividend],
    }
    onChangePosition(buildUpdatedPosition(position, nextInputs))
    setDivDraftState({ key: divKey, date: trimmedDate, amount: '', price: '', error: '' })
  }

  function handleRemoveDividend(id: string) {
    if (parseError) {
      updateDivDraft({ error: '目前報酬設定格式無效，無法移除股息紀錄' })
      return
    }
    updateDivDraft({ error: '' })
    const nextInputs: ReturnInputs = {
      ...(parsedInputs.opening ? { opening: parsedInputs.opening } : {}),
      dividends: parsedInputs.dividends.filter((item) => item.id !== id),
    }
    onChangePosition(buildUpdatedPosition(position, nextInputs))
  }

  return (
    <section className="panel return-panel" aria-label={`${symbolLabel} 報酬分析`}>
      <div className="return-panel-head">
        <div className="return-panel-title-group">
          <div className="return-panel-title-row">
            <h3>{symbolLabel}</h3>
            {position.name && <span className="muted">{position.name}</span>}
            <span className="return-panel-badge">{position.currency}</span>
            {metrics.start && <span className="return-panel-badge">起算 {metrics.start}</span>}
          </div>
          <p className="return-panel-period">
            估值日 {today} · {position.price > 0 ? `市價 ${formatAmount(position.price, position.currency)} ${position.currency}` : '缺少市價'}
          </p>
        </div>

        <button
          type="button"
          className="return-panel-toggle"
          aria-expanded={expanded}
          aria-controls={editorId}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收合設定' : '設定期初與股息'}
        </button>
      </div>

      {(parseError || computeError) && (
        <p className="return-panel-error" role="alert">
          {parseError || computeError}
        </p>
      )}

      {!parseError && !computeError && metrics.reason && (
        <p className="return-panel-reason" role="status">
          {metrics.reason}
        </p>
      )}

      <div className="return-panel-metrics">
        <div className="return-panel-stat">
          <div className="return-panel-stat-label">
            <span>總損益</span>
            <span className="return-panel-stat-sub">原幣金額</span>
          </div>
          <strong data-sign={signOf(metrics.gain)}>
            {formatSignedAmount(metrics.gain, position.currency)}
          </strong>
          {metrics.dividends > 0 && <span className="return-panel-stat-hint">已登錄股息 {formatAmount(metrics.dividends, position.currency)} {position.currency}</span>}
        </div>

        <div className="return-panel-stat">
          <div className="return-panel-stat-label">
            <span>TWR</span>
            <span className="return-panel-stat-sub">累計報酬</span>
          </div>
          <strong data-sign={signOf(metrics.twr)}>
            {formatSignedPercent(metrics.twr)}
          </strong>
          {metrics.twrReason && <span className="return-panel-stat-hint">{metrics.twrReason}</span>}
        </div>

        <div className="return-panel-stat">
          <div className="return-panel-stat-label">
            <span>XIRR</span>
            <span className="return-panel-stat-sub">年化報酬</span>
          </div>
          <strong data-sign={signOf(metrics.xirr)}>
            {formatSignedPercent(metrics.xirr)}
          </strong>
          {metrics.xirrReason && <span className="return-panel-stat-hint">{metrics.xirrReason}</span>}
        </div>
      </div>

      <p className="return-panel-note">
        總損益為原幣金額，含登錄的淨股息，期末以目前市價估值。TWR 按成交價與股息入帳日收盤價估算再投資報酬。XIRR 按實際天數年化。
      </p>

      {expanded && (
        <div id={editorId} className="return-panel-editor" role="region" aria-label={`${symbolLabel} 期初與股息設定`}>
          <p className="muted small">套用後請儲存變更。設定績效後，請透過投資交易調整股數。</p>
          {(position.tradeBook?.openingQuantity ?? position.quantity) > 0 ? <div className="return-panel-section">
            <h4>期初日期與價格</h4>
            <p className="muted small">填寫第一筆交易和股息之前的日期與當日市價。</p>
            <form className="return-panel-form return-panel-opening-form" onSubmit={handleSaveOpening} noValidate>
              <div className="return-panel-field">
                <label htmlFor={openingDateId}>期初日期</label>
                <input
                  id={openingDateId}
                  type="date"
                  max={validToday ? today : undefined}
                  value={openingDateDraft}
                  aria-invalid={Boolean(openingError)}
                  onChange={(e) => {
                    updateOpeningDraft({ date: e.target.value, error: '' })
                  }}
                />
              </div>

              <div className="return-panel-field">
                <label htmlFor={openingPriceId}>期初價格（{position.currency}）</label>
                <input
                  id={openingPriceId}
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  placeholder="例如 100"
                  value={openingPriceDraft}
                  aria-invalid={Boolean(openingError)}
                  onChange={(e) => {
                    updateOpeningDraft({ price: e.target.value, error: '' })
                  }}
                />
              </div>

              <div className="return-panel-actions">
                <button type="submit" className="primary">套用期初</button>
                <button
                  type="button"
                  className="return-panel-clear"
                  onClick={handleClearOpening}
                  disabled={!parsedInputs.opening}
                >
                  清除期初
                </button>
              </div>
            </form>
            {openingError && (
              <p className="return-panel-error" role="alert">
                {openingError}
              </p>
            )}
          </div> : <p className="muted small">期初沒有持倉，從第一筆買入開始計算。</p>}

          <div className="return-panel-section">
            <h4>現金股息紀錄</h4>
            <p className="muted small">請填入此標的實收的股息總額。股息僅供報酬分析，不影響帳戶餘額或銀行現金流，避免重複計算。</p>
            <form className="return-panel-form return-panel-dividend-form" onSubmit={handleAddDividend} noValidate>
              <div className="return-panel-field">
                <label htmlFor={divDateId}>股息日期</label>
                <input
                  id={divDateId}
                  type="date"
                  max={validToday ? today : undefined}
                  value={divDateDraft}
                  aria-invalid={Boolean(divError)}
                  onChange={(e) => {
                    updateDivDraft({ date: e.target.value, error: '' })
                  }}
                />
              </div>

              <div className="return-panel-field">
                <label htmlFor={divAmountId}>淨現金股息（{position.currency}）</label>
                <input
                  id={divAmountId}
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  placeholder="例如 250"
                  value={divAmountDraft}
                  aria-invalid={Boolean(divError)}
                  onChange={(e) => {
                    updateDivDraft({ amount: e.target.value, error: '' })
                  }}
                />
              </div>

              <div className="return-panel-field">
                <label htmlFor={divPriceId}>再投資價格（選填，{position.currency}）</label>
                <input
                  id={divPriceId}
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  placeholder="選填"
                  value={divPriceDraft}
                  aria-invalid={Boolean(divError)}
                  onChange={(e) => {
                    updateDivDraft({ price: e.target.value, error: '' })
                  }}
                />
              </div>

              <div className="return-panel-actions">
                <button type="submit">新增股息</button>
              </div>
            </form>
            {divError && (
              <p className="return-panel-error" role="alert">
                {divError}
              </p>
            )}

            {sortedDividends.length > 0 ? (
              <div className="return-panel-dividends-wrap">
                <table className="return-panel-dividends-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th className="num">淨現金股息</th>
                      <th className="num">再投資價格</th>
                      <th className="num">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedDividends.map((d) => (
                      <tr key={d.id}>
                        <td data-label="日期">{d.date}</td>
                        <td className="num" data-label="淨現金股息">
                          {formatAmount(d.amount, position.currency)} {position.currency}
                        </td>
                        <td className="num" data-label="再投資價格">
                          {d.price !== undefined
                            ? `${formatAmount(d.price, position.currency)} ${position.currency}`
                            : '未填寫'}
                        </td>
                        <td className="num" data-label="操作">
                          <button
                            type="button"
                            className="return-panel-delete"
                            aria-label={`移除 ${d.date} 股息`}
                            onClick={() => handleRemoveDividend(d.id)}
                          >
                            移除
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="return-panel-empty">尚未新增現金股息紀錄。</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
