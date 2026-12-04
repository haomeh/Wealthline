import type { HoldingPeriod } from '../holdingPeriods'
import type { QuantityDay } from '../quantityHistory'
import { ActionIcon } from './ActionIcon'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function monthCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number)
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const cells: (string | null)[] = Array.from({ length: firstDow }, () => null)
  for (let day = 1; day <= totalDays; day++) {
    cells.push(`${month}-${String(day).padStart(2, '0')}`)
  }
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

const monthTitle = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`

interface Props {
  month: string
  selectedDate: string
  today: string
  days: QuantityDay[]
  periods: HoldingPeriod[]
  recordedMonths: string[]
  onMonthChange: (month: string) => void
  onSelectDate: (date: string) => void
}

export function QuantityCalendar({
  month,
  selectedDate,
  today,
  days,
  periods,
  recordedMonths,
  onMonthChange,
  onSelectDate,
}: Props) {
  const dayMap = new Map(days.map((d) => [d.date, d]))
  const cells = monthCells(month)
  const hasPeriod = (date: string) => periods.some((p) => p.start <= date && (!p.end || date < p.end))
  const isPeriodEdge = (date: string) => periods.some((p) => p.start === date || p.end === date)

  return (
    <div className="quantity-calendar" aria-label="歷史持倉日曆">
      <div className="qcal-head">
        <div className="qcal-nav">
          <button
            type="button"
            className="qcal-arrow"
            aria-label="上個月"
            onClick={() => onMonthChange(shiftMonth(month, -1))}
          >
            <ActionIcon name="previous" />
          </button>
          <strong className="qcal-title">{monthTitle(month)}</strong>
          <button
            type="button"
            className="qcal-arrow"
            aria-label="下個月"
            onClick={() => onMonthChange(shiftMonth(month, 1))}
          >
            <ActionIcon name="next" />
          </button>
        </div>
        {recordedMonths.length > 0 && (
          <label className="qcal-jump">
            <span className="record-sr-only">跳轉有紀錄月份</span>
            <select
              aria-label="跳轉有紀錄月份"
              value={recordedMonths.includes(month) ? month : ''}
              onChange={(e) => {
                if (e.target.value) onMonthChange(e.target.value)
              }}
            >
              {!recordedMonths.includes(month) && <option value="">{monthTitle(month)}</option>}
              {recordedMonths.map((m) => (
                <option key={m} value={m}>
                  {monthTitle(m)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="qcal-grid" role="grid" aria-label={monthTitle(month)}>
        {WEEKDAYS.map((w) => (
          <span key={w} className="qcal-weekday" aria-hidden="true">
            {w}
          </span>
        ))}
        {cells.map((date, idx) => {
          if (!date) return <span key={`empty-${idx}`} className="qcal-cell empty" aria-hidden="true" />
          const rec = dayMap.get(date)
          const covered = hasPeriod(date)
          const edge = isPeriodEdge(date)
          const selected = date === selectedDate
          const isToday = date === today
          const kind = rec?.inventory ? 'inventory' : rec?.completion ? 'completion' : rec ? 'single' : null
          const labelParts = [
            date,
            rec?.inventory ? '完整回補' : rec?.completion ? '當日補齊' : rec ? '單日補登' : '',
            covered ? '持有期間內' : '',
            isToday ? '今天' : '',
          ].filter(Boolean)
          return (
            <button
              key={date}
              type="button"
              data-qcal-date={date}
              aria-label={labelParts.join(' · ')}
              aria-pressed={selected}
              className={[
                'qcal-cell',
                kind ? `has-${kind}` : '',
                covered ? 'in-period' : '',
                edge ? 'period-edge' : '',
                selected ? 'selected' : '',
                isToday ? 'today' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => onSelectDate(date)}
            >
              <span className="qcal-num">{Number(date.slice(8, 10))}</span>
              <span className="qcal-marks" aria-hidden="true">
                {kind && <i className={`qcal-dot ${kind}`} />}
                {covered && <i className="qcal-dot period" />}
              </span>
            </button>
          )
        })}
      </div>

      <div className="qcal-legend muted small" aria-hidden="true">
        <span><i className="qcal-dot inventory" />完整回補</span>
        <span><i className="qcal-dot completion" />當日補齊</span>
        <span><i className="qcal-dot single" />單日補登</span>
        <span><i className="qcal-dot period" />持有期間</span>
      </div>
    </div>
  )
}
