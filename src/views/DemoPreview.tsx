import { classifyBankTransaction } from '../bankTransactions'
import { colorize, type ColoredSlice } from '../chartColors'
import { expenseCategory } from '../expenses'
import { fmt } from '../format'
import { totalPoints } from '../history'
import { balanceSheet } from '../liabilities'
import {
  accountBaseValue,
  accountLabel,
  allocationCategory,
  breakdown,
  CATEGORIES,
  COMMON_CURRENCIES,
  type WealthData,
} from '../model'
import type { HistoricalPoint } from '../quantityHistory'
import { useCalendarNow } from '../useCalendarNow'
import './demoPolish.css'
import { Donut } from './Donut'
import { Logo } from './Site'

interface Props {
  data: WealthData
  onExit: () => void
}

const CHART_W = 640
const CHART_H = 220
const CHART_PAD = { top: 14, right: 18, bottom: 28, left: 60 }
const compactNum = new Intl.NumberFormat('zh-TW', { notation: 'compact', maximumFractionDigits: 1 })

function formatShortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-')
  return `${y}/${Number(m)}/${Number(d)}`
}

function buildLinePath(coords: Array<{ x: number; y: number } | null>): string {
  let d = ''
  for (const pt of coords) {
    if (!pt) continue
    d += `${d ? ' L' : 'M'}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
  }
  return d
}

function DemoTrendChart({ points }: { points: HistoricalPoint[] }) {
  const innerW = CHART_W - CHART_PAD.left - CHART_PAD.right
  const innerH = CHART_H - CHART_PAD.top - CHART_PAD.bottom
  const totals = points.map((p) => p.total).filter((v): v is number => v !== null && Number.isFinite(v))
  const nets = points.map((p) => p.netWorth).filter((v): v is number => v !== null && Number.isFinite(v))
  const allValues = [...totals, ...nets]

  if (points.length === 0 || allValues.length === 0) {
    return <p className="muted small">目前沒有足夠的走勢資料可供顯示。</p>
  }

  let lo = Math.min(...allValues)
  let hi = Math.max(...allValues)
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.05 || 1
    lo -= pad
    hi += pad
  } else {
    const span = hi - lo
    lo -= span * 0.08
    hi += span * 0.08
  }

  const ticks = [0, 0.33, 0.67, 1].map((t) => lo + (hi - lo) * t)
  const xAt = (i: number) =>
    CHART_PAD.left + (points.length <= 1 ? innerW / 2 : (i / (points.length - 1)) * innerW)
  const yAt = (v: number) => CHART_PAD.top + innerH - ((v - lo) / (hi - lo)) * innerH

  const totalCoords = points.map((p, i) => (p.total === null ? null : { x: xAt(i), y: yAt(p.total) }))
  const netCoords = points.map((p, i) => (p.netWorth == null ? null : { x: xAt(i), y: yAt(p.netWorth) }))
  const totalLine = buildLinePath(totalCoords)
  const netLine = buildLinePath(netCoords)

  const validTotalCoords = totalCoords.filter((c): c is { x: number; y: number } => c !== null)
  const totalArea =
    validTotalCoords.length > 1
      ? `${totalLine} L${validTotalCoords[validTotalCoords.length - 1].x.toFixed(1)} ${(CHART_PAD.top + innerH).toFixed(1)} L${validTotalCoords[0].x.toFixed(1)} ${(CHART_PAD.top + innerH).toFixed(1)} Z`
      : ''

  const first = points[0]
  const last = points[points.length - 1]
  const summary = `資產走勢圖：共 ${points.length} 筆紀錄，期間 ${formatShortDate(first.date)} 至 ${formatShortDate(last.date)}，總資產由 ${first.total !== null ? `NT$ ${fmt(first.total, 0)}` : '—'} 變動至 ${last.total !== null ? `NT$ ${fmt(last.total, 0)}` : '—'}，淨資產由 ${first.netWorth != null ? `NT$ ${fmt(first.netWorth, 0)}` : '—'} 變動至 ${last.netWorth != null ? `NT$ ${fmt(last.netWorth, 0)}` : '—'}。`

  return (
    <div className="demo-trend">
      <ul className="demo-trend-legend" aria-label="走勢圖圖例">
        <li>
          <i style={{ background: 'var(--s1)' }} aria-hidden="true" />
          <span>總資產</span>
        </li>
        <li>
          <i style={{ background: 'var(--s2)' }} aria-hidden="true" />
          <span>淨資產</span>
        </li>
      </ul>
      <div className="demo-trend-svg-wrap">
        <svg className="demo-trend-svg" viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={summary}>
          <title>{summary}</title>
          {ticks.map((t, idx) => (
            <g key={idx}>
              <line className="grid" x1={CHART_PAD.left} x2={CHART_W - CHART_PAD.right} y1={yAt(t)} y2={yAt(t)} />
              <text className="axis" x={CHART_PAD.left - 8} y={yAt(t)} dy="0.32em" textAnchor="end">
                {compactNum.format(t)}
              </text>
            </g>
          ))}
          {points.map((p, i) => (
            <text
              key={p.date}
              className="axis"
              x={xAt(i)}
              y={CHART_H - 8}
              textAnchor={points.length === 1 ? 'middle' : i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
            >
              {formatShortDate(p.date)}
            </text>
          ))}
          {totalArea && <path className="area" d={totalArea} />}
          {totalLine && <path className="line" d={totalLine} stroke="var(--s1)" />}
          {netLine && <path className="line" d={netLine} stroke="var(--s2)" />}
          {totalCoords.map(
            (c, i) => c && <circle key={`t-${points[i].date}`} className="dot" cx={c.x} cy={c.y} r={4} stroke="var(--s1)" />,
          )}
          {netCoords.map(
            (c, i) => c && <circle key={`n-${points[i].date}`} className="dot" cx={c.x} cy={c.y} r={4} stroke="var(--s2)" />,
          )}
        </svg>
      </div>
      <table className="demo-trend-table" aria-label="資產走勢數值明細">
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">總資產</th>
            <th scope="col">淨資產</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <td>{formatShortDate(p.date)}</td>
              <td>{p.total !== null ? `NT$ ${fmt(p.total, 0)}` : '—'}</td>
              <td>{p.netWorth != null ? `NT$ ${fmt(p.netWorth, 0)}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AllocationLegend({ slices }: { slices: ColoredSlice[] }) {
  return (
    <ul className="share-legend demo-alloc-legend">
      {slices.map((s) => (
        <li key={s.label}>
          <i style={{ background: s.color }} aria-hidden="true" />
          <span>{s.label}</span>
          <span className="muted">{(s.share * 100).toFixed(1)}%</span>
          <span>NT$ {fmt(s.value, 0)}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Signed-out, read-only preview of synthetic demo data.
 * Renders outside live app routes and exposes no write, import, or network actions.
 */
export function DemoPreview({ data, onExit }: Props) {
  const calendarNow = useCalendarNow()
  const now = data.updatedAt ?? calendarNow
  const sheet = balanceSheet(data, now)
  const trendPoints = totalPoints(data, now)
  const categorySlices = colorize(breakdown(data, allocationCategory).slices, CATEGORIES)
  const currencySlices = colorize(breakdown(data, (_, p) => p.currency).slices, COMMON_CURRENCIES)
  const bankPending = (data.bankTransactions ?? []).filter(
    (t) => classifyBankTransaction(t, data.bankCategoryRules ?? []).kind === 'pending',
  ).length
  const cardUnclassified = (data.expenses ?? []).filter(
    (row) => expenseCategory(row, data.expenseCategoryRules ?? []) === '未分類',
  ).length

  return (
    <div className="landing demo-preview">
      <header className="landing-top">
        <div className="brand">
          <Logo size={32} />
          <span className="wordmark">Wealthline 唯讀示範</span>
        </div>
        <button type="button" className="ghost" onClick={onExit}>
          離開示範
        </button>
      </header>

      <main className="demo-stack">
        <div className="notice info row" role="status" aria-label="唯讀示範模式">
          <span>唯讀示範模式（合成範例資料）：不會讀取或寫入你的真實資料，也不會儲存或連線外部服務。</span>
        </div>

        <section className="panel demo-panel" aria-label="示範資產總覽">
          <div className="panel-head">
            <h3>資產總覽</h3>
            <span className="muted small">幣別：TWD（合成範例）</span>
          </div>
          <div className="demo-kpis">
            <div className="panel deep demo-kpi">
              <span className="small">淨資產</span>
              <strong>{sheet.net !== null ? `NT$ ${fmt(sheet.net, 0)}` : '—'}</strong>
            </div>
            <div className="panel demo-kpi">
              <span className="muted small">總資產</span>
              <strong>{sheet.assets !== null ? `NT$ ${fmt(sheet.assets, 0)}` : '—'}</strong>
            </div>
            <div className="panel demo-kpi">
              <span className="muted small">總負債</span>
              <strong>{sheet.liabilities !== null ? `NT$ ${fmt(sheet.liabilities, 0)}` : '—'}</strong>
            </div>
          </div>
        </section>

        <div className="demo-charts-grid">
          <section className="panel demo-panel" aria-label="示範資產走勢">
            <div className="panel-head">
              <h3>資產走勢</h3>
              <span className="muted small">{trendPoints.length} 個時間點</span>
            </div>
            <DemoTrendChart points={trendPoints} />
          </section>

          <section className="panel demo-panel" aria-label="示範資產配置">
            <div className="panel-head">
              <h3>資產配置</h3>
              <span className="muted small">依類別與幣別</span>
            </div>
            {categorySlices.length > 0 ? (
              <div className="demo-alloc-block">
                <div className="demo-alloc-row">
                  <Donut slices={categorySlices} label="示範資產類別配置圖" />
                  <AllocationLegend slices={categorySlices} />
                </div>
                {currencySlices.length > 0 && (
                  <div className="demo-alloc-sub">
                    <span className="tile-label">幣別曝險</span>
                    <div
                      className="tile-bar"
                      role="img"
                      aria-label={`幣別曝險：${currencySlices.map((s) => `${s.label} ${(s.share * 100).toFixed(1)}%`).join('，')}`}
                    >
                      {currencySlices.map((s) => (
                        <span key={s.label} style={{ flex: s.share, background: s.color }} />
                      ))}
                    </div>
                    <AllocationLegend slices={currencySlices} />
                  </div>
                )}
              </div>
            ) : (
              <p className="muted small">目前沒有可顯示的資產配置資料。</p>
            )}
          </section>
        </div>

        <div className="demo-bottom-grid">
          <section className="panel demo-panel" aria-label="示範帳戶">
            <div className="panel-head">
              <h3>帳戶明細</h3>
              <span className="muted small">{data.accounts.length} 個帳戶</span>
            </div>
            <ul className="demo-account-list">
              {data.accounts.map((account) => (
                <li key={account.id} className="demo-account-row">
                  <div className="demo-account-meta">
                    <strong>{accountLabel(account)}</strong>
                    <div className="muted small">
                      {account.category} · {account.positions.length} 筆部位
                    </div>
                  </div>
                  <span className="demo-account-val">NT$ {fmt(accountBaseValue(data, account), 0)}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel demo-panel" aria-label="財務待辦">
            <div className="panel-head">
              <h3>財務待辦</h3>
              <span className="muted small">僅供預覽</span>
            </div>
            <div className="stack">
              <div className="row">
                <span>
                  銀行流水未分類 <strong>{bankPending}</strong> 筆
                </span>
              </div>
              <div className="row">
                <span>
                  信用卡消費未分類 <strong>{cardUnclassified}</strong> 筆
                </span>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  )
}
