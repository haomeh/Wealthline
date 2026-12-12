import { useMemo, useRef, useState, type ReactNode } from 'react'
import { listAmount } from '../format'
import './TransactionCalendar.css'

export type CalendarMode = 'bank' | 'card'

export interface CalendarEntry {
  id: string
  date: string
  description: string
  subtitle?: string
  currency: string
  inflow: number
  outflow: number
  countsInTotals?: boolean
  pending: boolean
  categoryLabel?: string
  isTransfer?: boolean
}

export interface CalendarPartialScope {
  from: string
  unloadedMonths: readonly string[]
  hasUnknownSummary?: boolean
  status?: string
  onLoadMonth?: (month: string) => void
  onLoadAll?: () => void
}

interface CurrencyStats {
  currency: string
  plus: number
  minus: number
  net: number
}

interface PeriodStats {
  count: number
  pending: number
  currencies: CurrencyStats[]
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

const pad2 = (n: number) => String(n).padStart(2, '0')
const ymKey = (y: number, m: number) => `${y}-${pad2(m)}`
const ymdKey = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`

function summarize(rows: readonly CalendarEntry[], mode: CalendarMode): PeriodStats {
  let pending = 0
  const map = new Map<string, { plus: number; minus: number }>()
  for (const r of rows) {
    if (r.pending) pending++
    if (r.countsInTotals === false) continue
    const cur = map.get(r.currency) ?? { plus: 0, minus: 0 }
    cur.plus += r.inflow
    cur.minus += r.outflow
    map.set(r.currency, cur)
  }
  const currencies = [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, v]) => ({
      currency,
      plus: v.plus,
      minus: v.minus,
      net: mode === 'bank' ? v.plus - v.minus : v.minus - v.plus,
    }))
  return { count: rows.length, pending, currencies }
}

function formatSigned(n: number, currency: string, showPlus: boolean): string {
  if (n === 0) return listAmount(0, currency)
  const prefix = n > 0 ? (showPlus ? '+' : '') : '−'
  return `${prefix}${listAmount(Math.abs(n), currency)}`
}

function initialPeriod(entries: readonly CalendarEntry[], focusedMonth?: string, today?: { year: number; month: number }) {
  if (focusedMonth && /^\d{4}-\d{2}$/.test(focusedMonth)) {
    return { year: Number(focusedMonth.slice(0, 4)), month: Number(focusedMonth.slice(5, 7)) }
  }
  if (entries.length > 0) {
    let maxDate = entries[0].date
    for (const e of entries) {
      if (e.date > maxDate) maxDate = e.date
    }
    if (/^\d{4}-\d{2}/.test(maxDate)) {
      return { year: Number(maxDate.slice(0, 4)), month: Number(maxDate.slice(5, 7)) }
    }
  }
  const now = new Date()
  return { year: today?.year ?? now.getFullYear(), month: today?.month ?? now.getMonth() + 1 }
}

export function TransactionCalendar({
  mode,
  entries,
  partialScope,
  focusedMonth,
  onLeaveFocusedMonth,
  today: todayOverride,
  renderRowActions,
}: {
  mode: CalendarMode
  entries: readonly CalendarEntry[]
  partialScope?: CalendarPartialScope
  focusedMonth?: string
  onLeaveFocusedMonth?: () => void
  today?: string
  renderRowActions?: (entry: CalendarEntry) => ReactNode
}) {
  const [defaultToday] = useState(() => {
    const d = new Date()
    const year = d.getFullYear()
    const month = d.getMonth() + 1
    const day = d.getDate()
    return { str: ymdKey(year, month, day), year, month, day }
  })
  const nowParts = useMemo(() => {
    if (todayOverride && /^\d{4}-\d{2}-\d{2}$/.test(todayOverride)) {
      return {
        str: todayOverride,
        year: Number(todayOverride.slice(0, 4)),
        month: Number(todayOverride.slice(5, 7)),
        day: Number(todayOverride.slice(8, 10)),
      }
    }
    return defaultToday
  }, [todayOverride, defaultToday])

  const [period, setPeriod] = useState(() => initialPeriod(entries, focusedMonth, nowParts))
  const [day, setDay] = useState(0)
  const [prevFocusedMonth, setPrevFocusedMonth] = useState(focusedMonth)
  if (focusedMonth !== prevFocusedMonth) {
    setPrevFocusedMonth(focusedMonth)
    if (focusedMonth && /^\d{4}-\d{2}$/.test(focusedMonth)) {
      setPeriod({ year: Number(focusedMonth.slice(0, 4)), month: Number(focusedMonth.slice(5, 7)) })
      setDay(0)
    }
  }
  const { year, month } = period
  const detailRef = useRef<HTMLElement>(null)

  const labels = mode === 'bank' ? (['入帳', '出帳', '淨流入'] as const) : (['退款', '消費', '淨消費'] as const)

  const loadedMonths = useMemo(() => {
    const set = new Set<string>()
    for (const e of entries) set.add(e.date.slice(0, 7))
    return set
  }, [entries])

  const unloadedSet = useMemo(() => new Set(partialScope?.unloadedMonths ?? []), [partialScope?.unloadedMonths])

  const isMonthUnloaded = (ym: string) => {
    if (!partialScope) return false
    if (unloadedSet.has(ym)) return true
    return !!partialScope.hasUnknownSummary && ym < partialScope.from && !loadedMonths.has(ym)
  }

  const isYearPartial = (y: number) => {
    if (!partialScope) return false
    const yPrefix = `${y}-`
    if (partialScope.unloadedMonths.some((m) => m.startsWith(yPrefix))) return true
    return `${y}-01` < partialScope.from
  }

  const yearsList = useMemo(() => {
    const set = new Set<number>()
    for (const e of entries) {
      const y = Number(e.date.slice(0, 4))
      if (Number.isFinite(y) && y > 0) set.add(y)
    }
    for (const m of partialScope?.unloadedMonths ?? []) {
      const y = Number(m.slice(0, 4))
      if (Number.isFinite(y) && y > 0) set.add(y)
    }
    if (set.size === 0) set.add(nowParts.year)
    const minY = Math.min(...set)
    const maxY = Math.max(...set)
    if (maxY - minY <= 15) {
      const list: number[] = []
      for (let y = maxY; y >= minY; y--) list.push(y)
      return list
    }
    return [...set].sort((a, b) => b - a)
  }, [entries, partialScope?.unloadedMonths, nowParts.year])

  const periodRows = useMemo(() => {
    const yStr = year ? String(year) : ''
    const ymStr = year && month ? ymKey(year, month) : ''
    return entries.filter((e) => {
      if (ymStr) return e.date.startsWith(ymStr)
      if (yStr) return e.date.startsWith(`${yStr}-`)
      return true
    })
  }, [entries, year, month])

  const periodStats = useMemo(() => summarize(periodRows, mode), [periodRows, mode])

  const openPeriod = (y: number, m: number, d = 0) => {
    if (focusedMonth && focusedMonth !== ymKey(y, m)) onLeaveFocusedMonth?.()
    setPeriod({ year: y, month: m })
    setDay(d)
  }

  const shift = (delta: number) => {
    if (!year) return
    if (!month) {
      openPeriod(year + delta, 0)
      return
    }
    const t = new Date(year, month - 1 + delta, 1)
    openPeriod(t.getFullYear(), t.getMonth() + 1)
  }

  const currentYm = year && month ? ymKey(year, month) : ''
  const scopePartial = !!partialScope && (
    !year ||
    (!month && isYearPartial(year)) ||
    (!!month && isMonthUnloaded(currentYm))
  )


  const renderTotalsCard = (kind: 'plus' | 'minus' | 'net', title: string) => {
    const isNet = kind === 'net'
    return (
      <div className={`tx-cal-total-card${isNet ? ' net' : ''}`}>
        <small>{title}</small>
        <div className="tx-cal-total-values">
          {periodStats.currencies.length === 0 ? (
            <b>{scopePartial && periodRows.length === 0 ? '未載入' : '0'}</b>
          ) : (
            periodStats.currencies.map((c) => {
              const value = kind === 'plus' ? c.plus : kind === 'minus' ? -c.minus : c.net
              const text =
                kind === 'plus'
                  ? c.plus > 0
                    ? formatSigned(c.plus, c.currency, true)
                    : listAmount(0, c.currency)
                  : kind === 'minus'
                    ? c.minus > 0
                      ? formatSigned(-c.minus, c.currency, false)
                      : listAmount(0, c.currency)
                    : formatSigned(c.net, c.currency, mode === 'bank')
              const cls = isNet ? '' : kind === 'plus' ? (c.plus > 0 ? 'tx-cal-plus' : '') : c.minus > 0 ? 'tx-cal-minus' : ''
              return (
                <div key={c.currency} className="tx-cal-total-line">
                  <span className="tx-cal-ccy">{c.currency}</span>
                  <b className={cls} data-value={value}>
                    {text}
                  </b>
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  const renderCellAmounts = (stats: PeriodStats, partialYearFlag: boolean, unloaded: boolean, future: boolean) => {
    if (unloaded) return <span className="tx-cal-missing">未載入</span>
    if (future && stats.count === 0) return null
    if (stats.count === 0) return <small>無紀錄</small>
    const cellMulti = stats.currencies.length > 1
    return (
      <>
        <div className="tx-cal-cell-amounts">
          {stats.currencies.map((c) => (
            <div key={c.currency}>
              {c.plus > 0 && (
                <strong className="tx-cal-plus">
                  {cellMulti && <span className="tx-cal-cell-ccy">{c.currency}</span>}
                  {formatSigned(c.plus, c.currency, true)}
                </strong>
              )}
              {c.minus > 0 && (
                <strong className="tx-cal-minus">
                  {cellMulti && <span className="tx-cal-cell-ccy">{c.currency}</span>}
                  {formatSigned(-c.minus, c.currency, false)}
                </strong>
              )}
            </div>
          ))}
        </div>
        <small>
          {stats.count} 筆{partialYearFlag ? ' · 部分' : ''}
        </small>
      </>
    )
  }

  const dayRows = useMemo(() => {
    if (!year || !month || !day) return []
    const target = ymdKey(year, month, day)
    return periodRows.filter((e) => e.date === target)
  }, [periodRows, year, month, day])

  const firstWeekday = year && month ? new Date(year, month - 1, 1).getDay() : 0
  const daysInMonth = year && month ? new Date(year, month, 0).getDate() : 0
  const activeMonthUnloaded = !!(year && month && isMonthUnloaded(currentYm))

  return (
    <div className="tx-cal" aria-label={mode === 'bank' ? '銀行流水日曆' : '信用卡消費日曆'}>
      <div className="tx-cal-bar">
        <div className="tx-cal-crumb" aria-label="日曆階層導覽">
          <button type="button" onClick={() => openPeriod(0, 0)}>
            歷年
          </button>
          {year > 0 && (
            <>
              <span aria-hidden="true">›</span>
              <button type="button" onClick={() => openPeriod(year, 0)}>
                {year} 年
              </button>
            </>
          )}
          {year > 0 && month > 0 && (
            <>
              <span aria-hidden="true">›</span>
              <button type="button" onClick={() => openPeriod(year, month)}>
                {month} 月
              </button>
            </>
          )}
        </div>
        <div className="tx-cal-nav">
          <button type="button" className="tx-cal-jump" onClick={() => openPeriod(nowParts.year, nowParts.month)}>
            回到本月 ↘
          </button>
          <div className="tx-cal-arrows">
            <button
              type="button"
              aria-label="上一期"
              disabled={!year || year <= 1900}
              onClick={() => shift(-1)}
            >
              ‹
            </button>
            <button
              type="button"
              aria-label="下一期"
              disabled={!year || year >= 2100}
              onClick={() => shift(1)}
            >
              ›
            </button>
          </div>
        </div>
      </div>

      {!activeMonthUnloaded && (
        <>
          <div className="tx-cal-totals">
            {renderTotalsCard('plus', labels[0])}
            {renderTotalsCard('minus', labels[1])}
            {renderTotalsCard('net', labels[2])}
          </div>

          <div className="tx-cal-legend">
            <span className="tx-cal-plus">＋{labels[0]}</span>
            <span className="tx-cal-minus">− {labels[1]}</span>
            <span>
              <i className="tx-cal-legend-dot" aria-hidden="true" />
              待分類 {periodStats.pending} 筆
            </span>
            <b className="tx-cal-legend-count">
              共 {periodStats.count} 筆{scopePartial ? ' · 部分未載入' : ''}
            </b>
          </div>
        </>
      )}

      {activeMonthUnloaded && (
        <div className="tx-cal-detail" role="status">
          {partialScope?.status && partialScope.status !== 'loading' ? (
            <div className="tx-cal-detail-head">
              <span>{partialScope.status}</span>
              <button
                type="button"
                className="tx-cal-detail-close"
                onClick={() => partialScope.onLoadMonth?.(currentYm)}
              >
                重試載入
              </button>
            </div>
          ) : (
            <div className="tx-cal-detail-head">
              <span aria-busy={partialScope?.status === 'loading'}>
                {partialScope?.status === 'loading'
                  ? `正在載入 ${year} 年 ${month} 月的流水…`
                  : `${year} 年 ${month} 月尚未載入。`}
              </span>
              {partialScope?.status !== 'loading' && (
                <button
                  type="button"
                  className="tx-cal-detail-close"
                  onClick={() => partialScope?.onLoadMonth?.(currentYm)}
                >
                  載入此月
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!activeMonthUnloaded && (
      <div className={`tx-cal-grid${month ? ' days' : !year ? ' years' : ''}`}>
        {month > 0 && (
          <>
            {WEEKDAYS.map((w) => (
              <div key={w} className="tx-cal-weekday" aria-hidden="true">
                {w}
              </div>
            ))}
            {Array.from({ length: firstWeekday }, (_, i) => (
              <div key={`pad-${i}`} aria-hidden="true" />
            ))}
          </>
        )}

        {!year &&
          yearsList.map((y) => {
            const rows = periodRows.filter((e) => e.date.startsWith(`${y}-`))
            const stats = summarize(rows, mode)
            const partial = isYearPartial(y)
            const unloaded = rows.length === 0 && partial && (partialScope?.unloadedMonths.some((m) => m.startsWith(`${y}-`)) || !!partialScope?.hasUnknownSummary)
            return (
              <button
                key={y}
                type="button"
                className={`tx-cal-cell${unloaded ? ' unloaded' : !rows.length ? ' empty' : ''}`}
                aria-label={`${y} 年，${unloaded ? '未載入' : `${rows.length} 筆，待分類 ${stats.pending} 筆`}`}
                onClick={() => openPeriod(y, 0)}
              >
                <div className="tx-cal-cell-line">
                  <b>{y} 年</b>
                  {stats.pending > 0 && <span className="tx-cal-flag">待 {stats.pending}</span>}
                </div>
                {renderCellAmounts(stats, partial && rows.length > 0, unloaded, false)}
              </button>
            )
          })}

        {year > 0 &&
          !month &&
          Array.from({ length: 12 }, (_, idx) => {
            const m = idx + 1
            const ym = ymKey(year, m)
            const rows = periodRows.filter((e) => e.date.startsWith(ym))
            const stats = summarize(rows, mode)
            const unloaded = rows.length === 0 && isMonthUnloaded(ym)
            return (
              <button
                key={ym}
                type="button"
                className={`tx-cal-cell${unloaded ? ' unloaded' : !rows.length ? ' empty' : ''}`}
                aria-label={`${year} 年 ${m} 月，${unloaded ? '未載入' : `${rows.length} 筆，待分類 ${stats.pending} 筆`}`}
                onClick={() => {
                  if (unloaded) partialScope?.onLoadMonth?.(ym)
                  openPeriod(year, m)
                }}
              >
                <div className="tx-cal-cell-line">
                  <b>{m} 月</b>
                  {stats.pending > 0 && <span className="tx-cal-flag">待 {stats.pending}</span>}
                </div>
                {renderCellAmounts(stats, false, unloaded, false)}
              </button>
            )
          })}

        {year > 0 &&
          month > 0 &&
          Array.from({ length: daysInMonth }, (_, idx) => {
            const d = idx + 1
            const ymd = ymdKey(year, month, d)
            const rows = periodRows.filter((e) => e.date === ymd)
            const stats = summarize(rows, mode)
            const future = ymd > nowParts.str && rows.length === 0
            const selected = day === d
            return (
              <button
                key={ymd}
                type="button"
                disabled={future}
                aria-pressed={selected}
                className={`tx-cal-cell${!rows.length ? ' empty' : ''}${selected ? ' selected' : ''}`}
                aria-label={`${year} 年 ${month} 月 ${d} 日，${future ? '未到' : `${rows.length} 筆，待分類 ${stats.pending} 筆`}`}
                onClick={() => {
                  const nextDay = day === d ? 0 : d
                  setDay(nextDay)
                  if (nextDay) {
                    const scroll = () => detailRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll)
                    else scroll()
                  }
                }}
              >
                <div className="tx-cal-cell-line">
                  <b>{d}</b>
                  {stats.pending > 0 && <span className="tx-cal-flag">待 {stats.pending}</span>}
                </div>
                {renderCellAmounts(stats, false, false, future)}
              </button>
            )
          })}
      </div>
      )}

      {year > 0 && month > 0 && day > 0 && (
        <section ref={detailRef} className="tx-cal-detail" aria-live="polite" aria-label={`${year} / ${month} / ${day} 明細`}>
          <div className="tx-cal-detail-head">
            <h4>
              {year} / {month} / {day} · {dayRows.length} 筆
            </h4>
            <button type="button" className="tx-cal-detail-close" onClick={() => setDay(0)}>
              收合 ×
            </button>
          </div>
          {dayRows.length === 0 ? (
            <p className="muted small">這一天沒有符合條件的紀錄。</p>
          ) : (
            dayRows.map((entry) => {
              const isPlus = entry.inflow > 0 && !entry.isTransfer
              const isMinus = entry.outflow > 0 && !entry.isTransfer
              const rawAmount = entry.inflow > 0 ? entry.inflow : -entry.outflow
              const signText =
                entry.inflow > 0
                  ? `+${listAmount(entry.inflow, entry.currency)}`
                  : entry.outflow > 0
                    ? `−${listAmount(entry.outflow, entry.currency)}`
                    : listAmount(0, entry.currency)
              const meta = [entry.subtitle, !entry.pending && entry.categoryLabel].filter(Boolean).join(' · ')
              return (
                <div key={entry.id} className="tx-cal-row">
                  <div className="tx-cal-row-main">
                    <div className="tx-cal-row-title">
                      <span>{entry.description}</span>
                      {entry.pending && <em className="tx-cal-flag">待分類</em>}
                    </div>
                    {meta && <span className="tx-cal-row-sub">{meta}</span>}
                  </div>
                  <div className="tx-cal-row-right">
                    <b
                      className={`tx-cal-row-amt${isPlus ? ' tx-cal-plus' : isMinus ? ' tx-cal-minus' : ''}`}
                      data-amount={rawAmount}
                    >
                      <small>{entry.currency}</small>
                      {signText}
                    </b>
                    {renderRowActions && <div className="tx-cal-row-actions">{renderRowActions(entry)}</div>}
                  </div>
                </div>
              )
            })
          )}
        </section>
      )}
    </div>
  )
}
