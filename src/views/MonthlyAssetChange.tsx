import { fmt } from '../format'
import { localDate, type Snapshot } from '../history'
import type { WealthData } from '../model'
import type { HistoricalPoint } from '../quantityHistory'
import { attributeAssetChange, type AssetAttribution } from '../assetChangeAttribution'
import type { ColoredSlice } from '../chartColors'

export interface MonthlyAssetChangeProps {
  data: WealthData
  today: Snapshot
  allocation: ColoredSlice[]
  totalAssets: number
}

const FACTORS = [
  { key: 'fx', label: '匯率影響', color: 'var(--s1)' },
  { key: 'price', label: '價格影響', color: 'var(--s2)' },
  { key: 'quantity', label: '餘額／持倉調整', color: 'var(--s3)' },
] as const

const signed = (n: number) => `${n >= 0 ? '+' : '−'}${fmt(Math.abs(n), 0)}`
const signedPct = (n: number) => `${n >= 0 ? '+' : '−'}${(Math.abs(n) * 100).toFixed(1)}%`
const formatDate = (date: string) => date.replaceAll('-', '/')

function previousMonthEndDate(at: string): string {
  const calendar = new Date(at)
  calendar.setDate(0)
  return localDate(calendar.toISOString())
}

// A baseline that leaves out an account holding value today would turn that
// account's entire balance into a fake month-to-date gain.
function covers(point: HistoricalPoint, today: Snapshot): boolean {
  return (
    point.total !== null &&
    today.accounts.every((a) => {
      if (!a.value) return true
      const known = point.accounts.some((x) => x.id === a.id && x.value !== null)
      return known && !point.filled?.some((f) => f.id === a.id && f.from === null)
    })
  )
}

function topSlices(slices: ColoredSlice[]) {
  const shown = slices.filter((s) => s.share > 0)
  const named = shown.length <= 4 ? shown.length : 3
  const rest = shown.slice(named).reduce((n, x) => n + x.share, 0)
  return { head: shown.slice(0, named), rest }
}

export function MonthlyAssetChange({ data, today, allocation, totalAssets }: MonthlyAssetChangeProps) {
  const prevMonthEnd = previousMonthEndDate(today.at)
  const prevLabel = formatDate(prevMonthEnd)
  const todayLabel = formatDate(today.date)

  const candidates = data.history.snapshots.filter(
    (p) =>
      p.date === prevMonthEnd &&
      localDate(p.at) === prevMonthEnd &&
      Number.isFinite(Date.parse(p.at)) &&
      Date.parse(p.at) <= Date.parse(today.at),
  )
  const candidate: HistoricalPoint | undefined = [...candidates].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  const attribution = candidate ? attributeAssetChange(candidate, today) : undefined
  const aggregateComplete =
    !!candidate &&
    candidate.total !== null &&
    Number.isFinite(candidate.total) &&
    candidate.accounts.every((a) => a.value !== null && Number.isFinite(a.value)) &&
    Math.abs(candidate.accounts.reduce((sum, a) => sum + (a.value ?? 0), 0) - candidate.total) < 0.01

  const previous =
    candidate &&
    !candidate.manual &&
    !candidate.periodDerived &&
    !candidate.filled?.length &&
    aggregateComplete &&
    (attribution?.status === 'complete' || covers(candidate, today))
      ? candidate
      : undefined

  const missingFx = !!today.valuation?.entries.some((e) => e.rate === null)

  if (!previous) {
    const reason =
      candidates.length === 0
        ? `缺少 ${prevLabel}（上月底）完整快照，尚無法計算本月變動。`
        : `${prevLabel}（上月底）紀錄不完整或為補登／推算值，尚無法作為本月比較基準。`
    const { head, rest } = topSlices(allocation)
    const hasAllocation = totalAssets > 0 && head.length > 0

    return (
      <div className="mtd-panel mtd-panel--no-baseline" aria-label="本月資產變動">
        <div className="mtd-head">
          <div className="mtd-title-group">
            <span className="mtd-eyebrow">本月資產變動</span>
            <span className="mtd-dates muted small">{prevLabel} → {todayLabel}</span>
          </div>
          <span className="mtd-badge mtd-badge--muted">無月底基準</span>
        </div>
        <div className="mtd-delta-row">
          <strong className="mtd-delta mtd-delta--unavailable">尚無法比較</strong>
        </div>
        <p className="mtd-note muted small" role="status">
          {reason}
          {missingFx && ' 部分資產缺少匯率，目前總額僅含可換算部分。'}
        </p>
        <div className="mtd-allocation" aria-label="目前資產配置">
          <div className="mtd-allocation-head">
            <span className="mtd-sub-label">目前資產配置</span>
            <span className="muted small">{head.length + (rest > 0 ? 1 : 0)} 類</span>
          </div>
          {hasAllocation ? (
            <>
              <div
                className="tile-bar mtd-alloc-bar"
                role="img"
                aria-label={allocation.filter((s) => s.share > 0).map((s) => `${s.label} ${(s.share * 100).toFixed(1)}%`).join('，')}
              >
                {head.map((s) => (
                  <span key={s.label} style={{ flex: s.share, background: s.color }} />
                ))}
                {rest > 0 && <span style={{ flex: rest, background: 'var(--other)' }} />}
              </div>
              <ul className="mtd-alloc-legend">
                {head.map((s) => (
                  <li key={s.label}>
                    <i style={{ background: s.color }} aria-hidden="true" />
                    <span className="mtd-alloc-name">{s.label}</span>
                    <span className="mtd-alloc-pct num-serif">{(s.share * 100).toFixed(1)}%</span>
                  </li>
                ))}
                {rest > 0 && (
                  <li>
                    <i style={{ background: 'var(--other)' }} aria-hidden="true" />
                    <span className="mtd-alloc-name muted">其他</span>
                    <span className="mtd-alloc-pct num-serif muted">{(rest * 100).toFixed(1)}%</span>
                  </li>
                )}
              </ul>
            </>
          ) : (
            <p className="muted small mtd-empty-alloc">尚未建立可換算的資產配置。</p>
          )}
        </div>
      </div>
    )
  }

  const result: AssetAttribution = attribution ?? {
    status: 'unknown',
    delta: previous.total === null ? null : today.total - previous.total,
    effects: { fx: null, price: null, quantity: null },
    residual: null,
    unknownCount: 0,
    rows: [],
  }
  const diff = result.delta
  const pct = diff !== null && previous.total !== null && previous.total > 0 ? diff / previous.total : null
  const deltaTone = diff === null ? 'unavailable' : diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat'

  const factorItems: { key: string; label: string; value: number | null; color: string }[] = FACTORS.map((f) => ({
    key: f.key,
    label: f.label,
    value: result.effects[f.key],
    color: f.color,
  }))
  const showResidual =
    result.status !== 'complete' &&
    result.residual !== null &&
    (result.residual !== 0 || result.status === 'unknown')
  if (showResidual) {
    factorItems.push({
      key: 'residual',
      label: '未解釋差額',
      value: result.residual,
      color: 'var(--other)',
    })
  }

  const barItems = factorItems.filter(
    (item): item is typeof item & { value: number } =>
      item.value !== null && Number.isFinite(item.value) && item.value !== 0,
  )
  const barSum = barItems.reduce((sum, item) => sum + Math.abs(item.value), 0)

  const badgeText =
    result.status === 'complete' ? '完整拆解' : result.status === 'partial' ? '部分拆解' : '未拆解明細'
  const badgeTone =
    result.status === 'complete' ? 'good' : result.status === 'partial' ? 'warn' : 'muted'

  const statusNote =
    result.status === 'partial'
      ? `部分可拆解（尚有 ${result.unknownCount} 筆資料不足；未解釋差額為 0 亦不代表完整拆解）。`
      : result.status === 'unknown'
        ? `${prevLabel} 快照缺少相符估值依據，僅顯示總額變動，尚無法拆解各因素影響。`
        : barItems.length === 0
          ? '本月至今已知估值因素的淨影響皆為 0。'
          : ''

  return (
    <div className="mtd-panel" aria-label="本月資產變動">
      <div className="mtd-head">
        <div className="mtd-title-group">
          <span className="mtd-eyebrow">本月資產變動</span>
          <span className="mtd-dates muted small">{prevLabel} → {todayLabel}</span>
        </div>
        <span className={`mtd-badge mtd-badge--${badgeTone}`}>{badgeText}</span>
      </div>

      <div className="mtd-delta-row">
        <strong className={`mtd-delta num-serif mtd-delta--${deltaTone}`}>
          {diff === null ? '尚無法比較' : <><small>NT$ </small>{signed(diff)}</>}
        </strong>
        {pct !== null && (
          <span className={`mtd-pct num-serif mtd-pct--${deltaTone}`}>
            {signedPct(pct)}
          </span>
        )}
      </div>

      {barItems.length > 0 && barSum > 0 && (
        <div
          className="tile-bar mtd-bar"
          role="img"
          aria-label={barItems.map((item) => `${item.label} NT$ ${signed(item.value)}`).join('，')}
        >
          {barItems.map((item) => (
            <span
              key={item.key}
              style={{ flex: Math.abs(item.value) / barSum, background: item.color }}
              title={`${item.label}：NT$ ${signed(item.value)}`}
            />
          ))}
        </div>
      )}

      <ul className="mtd-factors" aria-label="本月變動拆解">
        {factorItems.map((item) => {
          const val = item.value
          const tone = val === null ? 'muted' : val > 0 ? 'up' : val < 0 ? 'down' : 'flat'
          return (
            <li key={item.key} className="mtd-factor-row">
              <span className="mtd-factor-label">
                <i style={{ background: item.color }} aria-hidden="true" />
                <span>{item.label}</span>
              </span>
              <span className={`mtd-factor-value num-serif mtd-factor-value--${tone}`}>
                {val === null ? '尚無法拆解' : `NT$ ${signed(val)}`}
              </span>
            </li>
          )
        })}
      </ul>

      {(statusNote || missingFx) && (
        <p
          className="mtd-note muted small"
          role={result.status !== 'complete' || missingFx ? 'status' : undefined}
        >
          {statusNote}
          {missingFx && `${statusNote ? ' ' : ''}部分資產缺少匯率，僅含可換算部分。`}
        </p>
      )}
    </div>
  )
}
