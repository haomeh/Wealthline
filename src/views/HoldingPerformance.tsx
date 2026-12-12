import { useState, type KeyboardEvent } from 'react'
import { fmt, listAmount } from '../format'
import { holdingGain } from '../investmentCost'
import { BASE_CURRENCY, positionValue, rateOf, type Position, type WealthData } from '../model'
import { displaySymbol } from '../quotes'
import './holdingPerformance.css'

interface Props {
  data: WealthData
  holdings: Position[]
  onChangePosition: (p: Position) => void
}

const hasPositiveCost = (p: Position): boolean =>
  typeof p.averageCost === 'number' && Number.isFinite(p.averageCost) && p.averageCost > 0

const signOf = (n: number): 'up' | 'down' | 'flat' =>
  n > 0.000001 ? 'up' : n < -0.000001 ? 'down' : 'flat'

const formatSigned = (n: number, currency: string): string => {
  if (!Number.isFinite(n)) return '—'
  if (n > 0) return `+${listAmount(n, currency)}`
  if (n < 0) return `−${listAmount(Math.abs(n), currency)}`
  return listAmount(0, currency)
}

const formatRatio = (ratio: number): string => {
  if (!Number.isFinite(ratio)) return '—'
  if (ratio > 0) return `+${(ratio * 100).toFixed(2)}%`
  if (ratio < 0) return `−${(Math.abs(ratio) * 100).toFixed(2)}%`
  return '0.00%'
}

/**
 * Visible investment account performance panel with per-holding original-currency
 * average unit cost editing, explicit clear control, and positive-number validation.
 */
export function HoldingPerformance({ data, holdings, onChangePosition }: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})

  const rows = holdings.map((p) => ({
    position: p,
    hasCost: hasPositiveCost(p),
    performance: holdingGain(p),
  }))

  const withCostCount = rows.filter((r) => r.hasCost).length
  let totalCostBase = 0
  let totalValueBase = 0
  let includedInTotal = 0
  let missingFxCount = 0

  for (const { position: p, performance } of rows) {
    if (!performance) continue
    const rate = rateOf(data, p.currency)
    if (!Number.isFinite(rate) || rate <= 0) {
      missingFxCount++
      continue
    }
    const cost = totalCostBase + performance.cost * rate
    const value = totalValueBase + positionValue(p) * rate
    if (!Number.isFinite(cost) || !Number.isFinite(value)) continue
    totalCostBase = cost
    totalValueBase = value
    includedInTotal++
  }

  const totalGainBase = totalValueBase - totalCostBase
  const totalRatio = totalCostBase > 0 ? totalGainBase / totalCostBase : NaN

  function clearDraftAndError(id: string) {
    setDrafts((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    setErrors((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  function commitCost(p: Position) {
    const raw = drafts[p.id]
    if (raw === undefined) return
    const trimmed = raw.trim()
    if (trimmed === '') {
      if (hasPositiveCost(p)) {
        setErrors((prev) => ({ ...prev, [p.id]: '請按「清除」移除成本，或輸入大於 0 的數字' }))
      } else {
        clearDraftAndError(p.id)
      }
      return
    }
    const parsed = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$|^\.\d+$/.test(trimmed)
      ? Number(trimmed.replace(/,/g, ''))
      : NaN
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setErrors((prev) => ({ ...prev, [p.id]: '請輸入大於 0 的正數' }))
      return
    }
    clearDraftAndError(p.id)
    if (parsed !== p.averageCost) {
      onChangePosition({ ...p, averageCost: parsed })
    }
  }

  function clearCost(p: Position) {
    clearDraftAndError(p.id)
    const { averageCost: _, ...rest } = p
    onChangePosition(rest)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>, p: Position) {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitCost(p)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      clearDraftAndError(p.id)
    }
  }

  return (
    <section className="panel holding-perf" aria-label="投資績效">
      <div className="panel-head">
        <div>
          <h3>投資績效</h3>
          <p className="muted small">以原幣別記錄各標的買入均價，計算未實現損益與報酬率；手動調整數量後需更新平均成本。使用投資交易的標的會自動計算。</p>
        </div>
        {holdings.length > 0 && (
          <span className="holding-perf-badge">{withCostCount} / {holdings.length} 檔已設定成本</span>
        )}
      </div>

      {holdings.length === 0 ? (
        <p className="muted">尚無持有標的，新增標的後即可記錄平均成本與績效。</p>
      ) : (
        <>
          {withCostCount === 0 ? (
            <p className="muted small holding-perf-fx-note">{holdings.every(p => p.quantity === 0)
              ? '目前沒有持倉。可在投資交易查看已實現損益。'
              : '尚未設定平均成本，請於下方為各標的填入原幣單位成本。'}</p>
          ) : (
            <>
              <p className="muted small holding-perf-fx-note">
                {includedInTotal < holdings.length && `僅計入 ${includedInTotal} / ${holdings.length} 檔。合計限成本、報價與匯率完整的持倉。`}
                成本與市值皆按目前匯率折算，不含匯兌損益與股利。
              </p>
              <div className="holding-perf-summary" aria-label="投資績效總覽">
                <div className="holding-perf-stat">
                  <span>持倉成本 ({BASE_CURRENCY})</span>
                  <strong>{includedInTotal > 0 ? `NT$ ${fmt(totalCostBase, 0)}` : '—'}</strong>
                </div>
                <div className="holding-perf-stat">
                  <span>目前市值 ({BASE_CURRENCY})</span>
                  <strong>{includedInTotal > 0 ? `NT$ ${fmt(totalValueBase, 0)}` : '—'}</strong>
                </div>
                <div className="holding-perf-stat">
                  <span>未實現損益 ({BASE_CURRENCY})</span>
                  <strong data-sign={includedInTotal > 0 ? signOf(totalGainBase) : 'flat'}>
                    {includedInTotal > 0 ? `NT$ ${formatSigned(totalGainBase, BASE_CURRENCY)}` : '—'}
                  </strong>
                  {includedInTotal > 0 && Number.isFinite(totalRatio) && (
                    <span className="holding-perf-stat-ratio" data-sign={signOf(totalRatio)}>
                      {formatRatio(totalRatio)}
                    </span>
                  )}
                </div>
              </div>
              {missingFxCount > 0 && (
                <p className="muted small holding-perf-fx-note">部分外幣標的尚未設定匯率，未計入台幣合計。</p>
              )}
            </>
          )}

          <div className="scroll">
            <table className="data holding-perf-table">
              <thead>
                <tr>
                  <th>標的</th>
                  <th className="num">平均成本（原幣）</th>
                  <th className="num">總成本</th>
                  <th className="num">市值</th>
                  <th className="num">未實現損益</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ position: p, hasCost, performance }) => {
                  const symbolText = displaySymbol(p.symbol)
                  const valueText = drafts[p.id] ?? (hasCost ? String(p.averageCost) : '')
                  const err = errors[p.id]
                  return (
                    <tr key={p.id}>
                      <td>
                        <strong>{symbolText}</strong>
                        {p.name && p.name !== p.symbol && <div className="muted small ellipsis">{p.name}</div>}
                        <div className="muted small">數量 {fmt(p.quantity)}</div>
                      </td>
                      <td data-label="平均成本" className="num">
                        <div className="holding-perf-cost-cell">
                          {p.tradeBook ? <span title="依投資交易自動計算">{hasCost ? String(p.averageCost) : '—'}</span> : <input
                            type="text"
                            inputMode="decimal"
                            className="cell-input holding-perf-input"
                            aria-label={`${symbolText} 平均單位成本 (${p.currency})`}
                            aria-invalid={err ? true : undefined}
                            placeholder="輸入均價"
                            value={valueText}
                            onChange={(e) => {
                              const nextVal = e.target.value
                              setDrafts((prev) => ({ ...prev, [p.id]: nextVal }))
                              if (errors[p.id]) {
                                setErrors((prev) => {
                                  const next = { ...prev }
                                  delete next[p.id]
                                  return next
                                })
                              }
                            }}
                            onBlur={() => commitCost(p)}
                            onKeyDown={(e) => onKeyDown(e, p)}
                          />}
                          <span className="muted small">{p.currency}</span>
                          {hasCost && !p.tradeBook && (
                            <button
                              type="button"
                              className="ghost small holding-perf-clear"
                              aria-label={`清除 ${symbolText} 平均成本`}
                              onClick={() => clearCost(p)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        {err && <div className="holding-perf-error small" role="alert">{err}</div>}
                      </td>
                      <td data-label="總成本" className="num nowrap">
                        {performance ? (
                          <>
                            {listAmount(performance.cost, p.currency)} <span className="muted small">{p.currency}</span>
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td data-label="市值" className="num nowrap">
                        {p.price > 0 && Number.isFinite(positionValue(p)) ? listAmount(positionValue(p), p.currency) + ' ' + p.currency : '—'}
                      </td>
                      <td data-label="未實現損益" className="num">
                        {performance ? (
                          <>
                            <div className="holding-perf-gain" data-sign={signOf(performance.gain)}>
                              {formatSigned(performance.gain, p.currency)} <span className="muted small">{p.currency}</span>
                            </div>
                            <div className="holding-perf-ratio small" data-sign={signOf(performance.ratio)}>
                              {formatRatio(performance.ratio)}
                            </div>
                          </>
                        ) : (
                          <span className="muted small">{p.tradeBook && p.quantity === 0 ? '已出清' : !hasCost ? '尚未設定成本' : p.price <= 0 ? '尚無報價' : '無法計算'}</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
