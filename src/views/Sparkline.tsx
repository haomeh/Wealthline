import { useState, type PointerEvent } from 'react'
import { fmt } from '../format'

export interface SparklinePoint {
  date: string
  value: number
}

// A compact area line of values over time; when dated points are given, hovering or tapping
// inspects each point's value and its change from the previous point.
export function Sparkline({ values, points, currency = 'NT$', label }: { values?: number[]; points?: SparklinePoint[]; currency?: string; label: string }) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const series: SparklinePoint[] = points ?? (values ?? []).map((value) => ({ date: '', value }))
  if (series.length < 2) return null

  const nums = series.map((p) => p.value)
  const min = Math.min(...nums)
  const max = Math.max(...nums)
  const span = max - min || 1
  const coords = series.map((p, i) => ({
    x: (i / (series.length - 1)) * 1000,
    y: 220 - ((p.value - min) / span) * 200,
  }))
  const line = `M${coords.map((c) => `${c.x} ${c.y}`).join(' L')}`
  const interactive = series.some((p) => !!p.date)
  const active = interactive && hoverIndex !== null && hoverIndex < series.length ? hoverIndex : null

  const pickIndex = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const ratio = box.width > 0 ? Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) : 0
    return Math.round(ratio * (series.length - 1))
  }

  const current = active !== null ? series[active] : null
  const prev = active !== null && active > 0 ? series[active - 1] : null
  const diff = current && prev ? current.value - prev.value : null
  const pct = diff !== null && prev && prev.value !== 0 ? (diff / Math.abs(prev.value)) * 100 : null

  return (
    <div
      className={`sparkline-wrap${interactive ? ' interactive' : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setHoverIndex(null)
      }}
    >
      <div className="sparkline-stage">
        <svg
          className="sparkline"
          viewBox="0 0 1000 240"
          preserveAspectRatio="none"
          role="img"
          aria-label={label}
          onPointerDown={interactive ? (e) => setHoverIndex(pickIndex(e)) : undefined}
          onPointerMove={interactive ? (e) => setHoverIndex(pickIndex(e)) : undefined}
          onPointerLeave={interactive ? (e) => {
            if (e.pointerType !== 'touch') setHoverIndex(null)
          } : undefined}
        >
          <path d={`${line} L1000 240 L0 240 Z`} className="sparkline-area" />
          <path d={line} className="sparkline-line" vectorEffect="non-scaling-stroke" />
          {active !== null && (
            <line className="sparkline-crosshair" x1={coords[active].x} x2={coords[active].x} y1={10} y2={230} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {active !== null && (
          <span
            className="sparkline-dot"
            aria-hidden="true"
            style={{ left: `${(coords[active].x / 1000) * 100}%`, top: `${(coords[active].y / 240) * 100}%` }}
          />
        )}
      </div>
      {interactive && (
        <div className="sparkline-readout" aria-live="polite">
          {current ? (
            <>
              <strong>{current.date.replaceAll('-', '/')}</strong>
              <span className="num-serif">{currency} {fmt(current.value, 0)}</span>
              {diff === null ? (
                <span className="muted">首筆紀錄</span>
              ) : (
                <span className={diff > 0.5 ? 'change up' : diff < -0.5 ? 'change down' : 'muted'}>
                  較前筆 {diff > 0 ? '+' : diff < 0 ? '−' : ''}{currency} {fmt(Math.abs(diff), 0)}
                  {pct !== null ? ` (${diff >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)` : ''}
                </span>
              )}
            </>
          ) : (
            <span className="muted">點選或滑動曲線查看各日變化</span>
          )}
        </div>
      )}
    </div>
  )
}
