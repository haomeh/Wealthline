import type { CashflowCategoryTotal, CashflowCurrencySummary } from '../cashflow'
import { cashflowColor } from '../cashflowColor'
import type { ExpenseCategory } from '../expenses'
import { fmt } from '../format'
import './MonthlyInsights.css'

export interface MonthlyInsightsProps {
  current: CashflowCurrencySummary
  previous?: CashflowCurrencySummary
  month: string
  today: string
  onCategory: (category: ExpenseCategory) => void
}

/**
 * Conspicuous increase rule for spending categories:
 * Requires a recorded preceding month, a net spending increase of at least 1,000,
 * and either >= 25% growth over positive prior spending or a jump from zero / net refund
 * (previousNet <= 0) to at least 1,000.
 */
const CONSPICUOUS_INCREASE_MIN_DELTA = 1000
const CONSPICUOUS_INCREASE_MIN_RATIO = 0.25

const MAX_CATEGORY_ROWS = 5

const normalizeZero = (n: number) => (Math.abs(n) < 1e-9 ? 0 : n)

const formatAmount = (n: number) => {
  const clean = normalizeZero(n)
  return clean < 0 ? `-${fmt(Math.abs(clean), 0)}` : fmt(clean, 0)
}

const formatSignedDelta = (n: number) => {
  const clean = normalizeZero(n)
  if (clean === 0) return '0'
  return clean > 0 ? `+${fmt(clean, 0)}` : `-${fmt(Math.abs(clean), 0)}`
}

const formatPct = (ratio: number) => {
  const pct = ratio * 100
  const clean = Math.abs(pct) < 0.05 ? 0 : pct
  return `${clean > 0 ? '+' : ''}${clean.toFixed(1)}%`
}

function previousMonthOf(month: string): string | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null
  const year = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7))
  if (m === 1) return `${String(year - 1).padStart(4, '0')}-12`
  return `${String(year).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`
}

function formatMonthLabel(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month
  return `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5, 7))} 月`
}

function hasSummaryRecords(summary: CashflowCurrencySummary | undefined, targetMonth?: string): boolean {
  if (!summary) return false
  if (targetMonth) {
    const point = summary.months.find((m) => m.month === targetMonth)
    if (point) {
      return (
        point.income !== null ||
        point.consumption !== null ||
        point.coverage.recordCount > 0 ||
        point.pending.count > 0 ||
        point.excluded.count > 0
      )
    }
  }
  if (summary.coverage.recordCount > 0 || summary.coverage.recordedMonths > 0) return true
  return summary.months.some(
    (m) =>
      m.income !== null ||
      m.consumption !== null ||
      m.coverage.recordCount > 0 ||
      m.pending.count > 0 ||
      m.excluded.count > 0,
  )
}

function isConspicuousIncrease(currentNet: number, previousNet: number, hasPrevious: boolean): boolean {
  if (!hasPrevious) return false
  const delta = normalizeZero(currentNet - previousNet)
  if (delta < CONSPICUOUS_INCREASE_MIN_DELTA || normalizeZero(currentNet) <= 0) return false
  if (normalizeZero(previousNet) <= 0) return currentNet >= CONSPICUOUS_INCREASE_MIN_DELTA
  return delta / previousNet >= CONSPICUOUS_INCREASE_MIN_RATIO
}

interface CategoryComparison {
  category: ExpenseCategory
  currentNet: number
  previousNet: number
  currentCount: number
  previousCount: number
  delta: number | null
  pctRatio: number | null
  conspicuous: boolean
}

function buildCategoryRows(
  current: CashflowCurrencySummary,
  previous: CashflowCurrencySummary | undefined,
  hasPrevious: boolean,
): CategoryComparison[] {
  const currentMap = new Map<ExpenseCategory, CashflowCategoryTotal<ExpenseCategory>>()
  for (const item of current.consumptionCategories) currentMap.set(item.category, item)

  if (!hasPrevious || !previous) {
    return [...current.consumptionCategories]
      .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.category.localeCompare(b.category, 'zh-Hant'))
      .slice(0, MAX_CATEGORY_ROWS)
      .map((item) => ({
        category: item.category,
        currentNet: normalizeZero(item.net),
        previousNet: 0,
        currentCount: item.count,
        previousCount: 0,
        delta: null,
        pctRatio: null,
        conspicuous: false,
      }))
  }

  const previousMap = new Map<ExpenseCategory, CashflowCategoryTotal<ExpenseCategory>>()
  for (const item of previous.consumptionCategories) previousMap.set(item.category, item)

  const categories = new Set<ExpenseCategory>([...currentMap.keys(), ...previousMap.keys()])
  const rows: CategoryComparison[] = []

  for (const category of categories) {
    const curr = currentMap.get(category)
    const prev = previousMap.get(category)
    const currentNet = normalizeZero(curr?.net ?? 0)
    const previousNet = normalizeZero(prev?.net ?? 0)
    const delta = normalizeZero(currentNet - previousNet)
    const pctRatio = previousNet > 0 ? delta / previousNet : null
    rows.push({
      category,
      currentNet,
      previousNet,
      currentCount: curr?.count ?? 0,
      previousCount: prev?.count ?? 0,
      delta,
      pctRatio,
      conspicuous: isConspicuousIncrease(currentNet, previousNet, true),
    })
  }

  return rows
    .sort((a, b) => {
      const absDiff = Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0)
      if (absDiff !== 0) return absDiff
      const currDiff = Math.abs(b.currentNet) - Math.abs(a.currentNet)
      if (currDiff !== 0) return currDiff
      return a.category.localeCompare(b.category, 'zh-Hant')
    })
    .slice(0, MAX_CATEGORY_ROWS)
}

function MetricCard({
  metric,
  label,
  currentValue,
  previousValue,
  hasCurrent,
  hasPrevious,
  prevLabel,
}: {
  metric: 'income' | 'consumption'
  label: string
  currentValue: number
  previousValue?: number
  hasCurrent: boolean
  hasPrevious: boolean
  prevLabel: string
}) {
  const cleanCurrent = normalizeZero(currentValue)
  const cleanPrevious = previousValue !== undefined ? normalizeZero(previousValue) : undefined
  const canCompare = hasCurrent && hasPrevious && cleanPrevious !== undefined
  const delta = canCompare ? normalizeZero(cleanCurrent - cleanPrevious) : null
  const pctRatio = canCompare && cleanPrevious > 0 && delta !== null ? delta / cleanPrevious : null

  const deltaTone =
    delta === null || delta === 0
      ? 'flat'
      : metric === 'income'
        ? delta > 0
          ? 'good'
          : 'critical'
        : delta > 0
          ? 'critical'
          : 'good'

  return (
    <div className="monthly-insights-card" data-monthly-insights-metric={metric}>
      <div className="monthly-insights-card-head">
        <span className="monthly-insights-card-label">{label}</span>
        {hasCurrent && cleanCurrent < 0 && (
          <span className="monthly-insights-tag is-refund">
            {metric === 'consumption' ? '淨退款' : '淨負額'}
          </span>
        )}
      </div>

      <div
        className="monthly-insights-card-value"
        data-sign={hasCurrent && cleanCurrent < 0 ? 'down' : undefined}
      >
        {hasCurrent ? formatAmount(cleanCurrent) : '無紀錄'}
      </div>

      <div className="monthly-insights-card-compare">
        {!hasCurrent ? (
          <span className="monthly-insights-muted">本月無紀錄，不代表為零</span>
        ) : delta === null || cleanPrevious === undefined ? (
          <span className="monthly-insights-muted">{prevLabel}無紀錄，無法比較</span>
        ) : (
          <>
            <span className="monthly-insights-delta" data-tone={deltaTone}>
              {delta === 0
                ? '與上月持平'
                : `較上月 ${formatSignedDelta(delta)}${pctRatio !== null ? ` (${formatPct(pctRatio)})` : ''}`}
            </span>
            <span className="monthly-insights-prev">
              上月 {formatAmount(cleanPrevious)}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

export function MonthlyInsights({ current, previous, month, today, onCategory }: MonthlyInsightsProps) {
  const prevMonth = previousMonthOf(month)
  const monthLabel = formatMonthLabel(month)
  const prevLabel = prevMonth ? formatMonthLabel(prevMonth) : '上月'

  const hasCurrent = hasSummaryRecords(current, month)
  const hasPrevious = hasSummaryRecords(previous, prevMonth ?? undefined)
  const isPartial = /^\d{4}-\d{2}$/.test(month) && today.slice(0, 7) === month

  const categoryRows = hasCurrent ? buildCategoryRows(current, previous, hasPrevious) : []
  const conspicuousCount = categoryRows.filter((row) => row.conspicuous).length

  const currentPending = current.pending.count
  const previousPending = hasPrevious && previous ? previous.pending.count : 0
  const hasRefunds =
    (hasCurrent && normalizeZero(current.consumption) < 0) ||
    (hasPrevious && previous !== undefined && normalizeZero(previous.consumption) < 0) ||
    categoryRows.some((row) => row.currentNet < 0 || row.previousNet < 0)

  const caveats: string[] = []
  if (!hasCurrent) {
    caveats.push(`${monthLabel}無收支紀錄，不代表收入與淨消費為零。`)
  }
  if (!hasPrevious) {
    caveats.push(`${prevLabel}無收支紀錄，不代表上月為零，故不計算增減比較。`)
  }
  if (isPartial) {
    caveats.push(`本月尚在進行中（截至 ${today}），與上月完整月份比較時請留意天數差異。`)
  }
  if (currentPending > 0 && previousPending > 0) {
    caveats.push(`本月有 ${currentPending} 筆、上月有 ${previousPending} 筆待分類銀行明細（暫計入「未分類」），分類完成後金額可能變動。`)
  } else if (currentPending > 0) {
    caveats.push(`本月有 ${currentPending} 筆待分類銀行明細（暫計入「未分類」），分類完成後金額可能變動。`)
  } else if (previousPending > 0) {
    caveats.push(`上月有 ${previousPending} 筆待分類銀行明細（暫計入「未分類」），分類完成後金額可能變動。`)
  }
  if (hasRefunds) {
    caveats.push('負值表示退款或沖回大於支出（淨退款），計算增減時已保留負值。')
  }

  return (
    <section className="panel monthly-insights-panel" aria-label="月度收支洞察">
      <div className="monthly-insights-head">
        <div className="monthly-insights-title-group">
          <h3>月度收支洞察</h3>
          <span className="monthly-insights-period">
            {monthLabel} · {current.currency}
            {hasPrevious ? ` · 對比 ${prevLabel}` : ''}
          </span>
        </div>
        {conspicuousCount > 0 && (
          <span className="monthly-insights-alert-pill" role="status">
            {conspicuousCount} 項類別顯著增加
          </span>
        )}
      </div>

      <div className="monthly-insights-summary">
        <MetricCard
          metric="income"
          label="收入"
          currentValue={current.income}
          previousValue={previous?.income}
          hasCurrent={hasCurrent}
          hasPrevious={hasPrevious}
          prevLabel={prevLabel}
        />
        <MetricCard
          metric="consumption"
          label="淨消費"
          currentValue={current.consumption}
          previousValue={previous?.consumption}
          hasCurrent={hasCurrent}
          hasPrevious={hasPrevious}
          prevLabel={prevLabel}
        />
      </div>

      <div className="monthly-insights-categories">
        <div className="monthly-insights-section-head">
          <h4>{hasPrevious ? '消費類別最大變動' : '本月主要消費類別'}</h4>
          {hasPrevious && (
            <span className="monthly-insights-rule">
              顯著增加規則：較上月增加至少 {fmt(CONSPICUOUS_INCREASE_MIN_DELTA, 0)} 且增幅達{' '}
              {Math.round(CONSPICUOUS_INCREASE_MIN_RATIO * 100)}% 以上（上月為 0 或淨退款時則為淨消費達{' '}
              {fmt(CONSPICUOUS_INCREASE_MIN_DELTA, 0)} 以上）
            </span>
          )}
        </div>

        {!hasCurrent ? (
          <p className="monthly-insights-empty">本月尚無消費分類紀錄。</p>
        ) : categoryRows.length === 0 ? (
          <p className="monthly-insights-empty">
            {hasPrevious ? '本月與上月皆無消費分類紀錄。' : '本月有收支紀錄，但無消費分類明細。'}
          </p>
        ) : (
          <ul className="monthly-insights-list">
            {categoryRows.map((row) => {
              const deltaTone =
                row.delta === null || row.delta === 0
                  ? 'flat'
                  : row.delta > 0
                    ? 'critical'
                    : 'good'

              return (
                <li key={row.category}>
                  <button
                    type="button"
                    className={`monthly-insights-row${row.conspicuous ? ' is-conspicuous' : ''}`}
                    data-monthly-insights-category={row.category}
                    data-conspicuous={row.conspicuous ? 'true' : undefined}
                    onClick={() => onCategory(row.category)}
                    aria-label={`${row.category}：本月 ${formatAmount(row.currentNet)}${
                      row.delta !== null ? `，較上月 ${formatSignedDelta(row.delta)}` : ''
                    }${row.conspicuous ? '，顯著增加' : ''}，點擊查看明細`}
                  >
                    <span className="monthly-insights-row-left">
                      <i
                        className="monthly-insights-dot"
                        aria-hidden="true"
                        style={{ background: cashflowColor(row.category, false) }}
                      />
                      <span className="monthly-insights-cat-name">{row.category}</span>
                      {row.conspicuous && (
                        <span className="monthly-insights-badge">顯著增加</span>
                      )}
                      {row.currentNet < 0 && (
                        <span className="monthly-insights-tag is-refund">淨退款</span>
                      )}
                    </span>

                    <span className="monthly-insights-row-right">
                      <span className="monthly-insights-amounts">
                        <span
                          className="monthly-insights-current-amt"
                          data-sign={row.currentNet < 0 ? 'down' : undefined}
                        >
                          {formatAmount(row.currentNet)}
                        </span>
                        <span className="monthly-insights-sub">
                          {hasPrevious ? (
                            <>
                              <span className="monthly-insights-delta" data-tone={deltaTone}>
                                {row.delta === 0
                                  ? '持平'
                                  : `${formatSignedDelta(row.delta ?? 0)}${
                                      row.pctRatio !== null ? ` (${formatPct(row.pctRatio)})` : ''
                                    }`}
                              </span>
                              <span> · 上月 {formatAmount(row.previousNet)}</span>
                            </>
                          ) : (
                            <span>{row.currentCount} 筆</span>
                          )}
                        </span>
                      </span>
                      <span className="monthly-insights-chevron" aria-hidden="true">›</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {caveats.length > 0 && (
        <ul className="monthly-insights-caveats" aria-label="資料說明">
          {caveats.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
