import { useMemo } from 'react'
import type { CashflowCurrencySummary } from '../cashflow'
import { fmt } from '../format'
import { totalPoints } from '../history'
import type { WealthData } from '../model'
import type { HistoricalPoint } from '../quantityHistory'
import './AnnualReview.css'

export interface AnnualReviewProps {
  group: CashflowCurrencySummary
  year: number
  today: string
  data: WealthData
  onMonth: (month: string) => void
}

const signTone = (value: number) => (value > 0 ? 'up' : value < 0 ? 'down' : 'flat')
const signedAmount = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${fmt(Math.abs(value), 0)}`
const monthLabel = (month: string) => `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5, 7))} 月`

function reliableDec31Point(points: HistoricalPoint[], year: number, today: string): HistoricalPoint | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return null
  const date = `${year}-12-31`
  if (date > today) return null
  const point = points.find((p) => p.date === date)
  if (!point || point.periodDerived || point.manual || point.filled?.length) return null
  if (point.liabilityAssumed || point.liabilityEstimated) return null
  if (point.total === null || !Number.isFinite(point.total)) return null
  if (point.liabilityTotal == null || !Number.isFinite(point.liabilityTotal)) return null
  if (point.netWorth == null || !Number.isFinite(point.netWorth)) return null
  if (point.accounts.some((a) => a.value === null || !Number.isFinite(a.value))) return null
  if (Math.abs(point.accounts.reduce((sum, a) => sum + (a.value ?? 0), 0) - point.total) >= 0.01) return null
  if (point.valuation?.entries.some((e) => e.quantity === null || e.price === null || e.rate === null)) return null
  return point
}

/** Compact annual cashflow and exact year-end net worth review (observed records only, no fetching). */
export function AnnualReview({ group, year, today, data, onMonth }: AnnualReviewProps) {
  const yearPrefix = `${year}-`
  const observedMonths = useMemo(
    () =>
      group.months.filter(
        (m) =>
          m.month.startsWith(yearPrefix) &&
          (m.income !== null || m.consumption !== null || m.difference !== null || m.coverage.recordCount > 0),
      ),
    [group.months, yearPrefix],
  )

  const recordCount = observedMonths.reduce((sum, m) => sum + m.coverage.recordCount, 0)
  const observedIncome = observedMonths.reduce((sum, m) => sum + (m.income ?? 0), 0)
  const observedSpending = observedMonths.reduce((sum, m) => sum + (m.consumption ?? 0), 0)
  const observedDifference = observedIncome - observedSpending

  const highestSurplus = useMemo(() => {
    const candidates = observedMonths.filter((m) => m.difference !== null && m.difference > 0)
    candidates.sort((a, b) => b.difference! - a.difference! || a.month.localeCompare(b.month))
    return candidates[0] ?? null
  }, [observedMonths])

  const highestSpending = useMemo(() => {
    const candidates = observedMonths.filter((m) => m.consumption !== null && m.consumption > 0)
    candidates.sort((a, b) => b.consumption! - a.consumption! || a.month.localeCompare(b.month))
    return candidates[0] ?? null
  }, [observedMonths])

  const points = useMemo(() => {
    // A live valuation on Dec 31 is not a closed year-end balance.
    if (today <= `${year}-12-31`) return []
    const snapshots = data.history?.snapshots
    if (!snapshots?.some(s => s.date === `${year}-12-31`) ||
        !snapshots.some(s => s.date === `${year - 1}-12-31`)) return []
    return totalPoints(data, `${today}T12:00:00`)
  }, [data, today, year])
  const prevDec31 = reliableDec31Point(points, year - 1, today)
  const currDec31 = reliableDec31Point(points, year, today)
  const netWorthDelta = prevDec31 && currDec31 ? currDec31.netWorth! - prevDec31.netWorth! : null
  const futureYearEnd = `${year}-12-31` >= today

  return (
    <section className="panel annual-review" aria-label="年度財務回顧">
      <div className="annual-review-head">
        <div className="annual-review-title-group">
          <h3>{year} 年度財務回顧</h3>
          <span className="annual-review-coverage">
            已記錄 {observedMonths.length} / 12 個月 · {recordCount} 筆明細（TWD）
          </span>
        </div>
        {observedMonths.length > 0 && (
          <div className="annual-review-totals" aria-label="已記錄年度收支合計">
            <span>
              已記錄收入 <strong>{fmt(observedIncome, 0)}</strong>
            </span>
            <span>
              已記錄支出 <strong>{fmt(observedSpending, 0)}</strong>
            </span>
            <span>
              已記錄差額 <strong data-sign={signTone(observedDifference)}>{signedAmount(observedDifference)}</strong>
            </span>
          </div>
        )}
      </div>

      <div className="annual-review-grid">
        {highestSurplus ? (
          <button
            type="button"
            className="annual-review-card annual-review-drilldown"
            aria-label="最高結餘月份"
            onClick={() => onMonth(highestSurplus.month)}
          >
            <span className="annual-review-label">最高結餘月份</span>
            <strong className="annual-review-value" data-sign="up">
              {signedAmount(highestSurplus.difference!)}
            </strong>
            <span className="annual-review-sub">{monthLabel(highestSurplus.month)} · 點擊查看明細</span>
          </button>
        ) : (
          <div className="annual-review-card is-empty" aria-label="最高結餘月份">
            <span className="annual-review-label">最高結餘月份</span>
            <strong className="annual-review-value">無</strong>
            <span className="annual-review-sub">
              {observedMonths.length === 0 ? '尚無收支紀錄' : '已記錄月份皆無正結餘'}
            </span>
          </div>
        )}

        {highestSpending ? (
          <button
            type="button"
            className="annual-review-card annual-review-drilldown"
            aria-label="最高支出月份"
            onClick={() => onMonth(highestSpending.month)}
          >
            <span className="annual-review-label">最高支出月份</span>
            <strong className="annual-review-value">{fmt(highestSpending.consumption!, 0)}</strong>
            <span className="annual-review-sub">{monthLabel(highestSpending.month)} · 點擊查看明細</span>
          </button>
        ) : (
          <div className="annual-review-card is-empty" aria-label="最高支出月份">
            <span className="annual-review-label">最高支出月份</span>
            <strong className="annual-review-value">無</strong>
            <span className="annual-review-sub">
              {observedMonths.length === 0 ? '尚無收支紀錄' : '已記錄月份無消費支出'}
            </span>
          </div>
        )}

        <div
          className={`annual-review-card annual-review-networth${netWorthDelta === null ? ' is-empty' : ''}`}
          aria-label="年度淨資產變動"
        >
          <span className="annual-review-label">年度淨資產變動</span>
          <strong
            className="annual-review-value"
            data-sign={netWorthDelta !== null ? signTone(netWorthDelta) : undefined}
          >
            {netWorthDelta !== null ? signedAmount(netWorthDelta) : '無法取得'}
          </strong>
          <span className="annual-review-sub">
            {netWorthDelta !== null
              ? `${year - 1}-12-31 至 ${year}-12-31 淨資產差額（含儲蓄投入，非報酬率）`
              : futureYearEnd
                ? `年度尚未結束，無法取得 ${year}-12-31 淨資產快照`
                : `需有 ${year - 1}-12-31 與 ${year}-12-31 兩筆完整且含實際負債之年底快照`}
          </span>
        </div>
      </div>

      <p className="annual-review-note">
        僅統計已匯入紀錄之月份，不代表全年完整收支或投資報酬。
      </p>
    </section>
  )
}
