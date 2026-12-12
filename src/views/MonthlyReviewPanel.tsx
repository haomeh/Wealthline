import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cashflowEntries, type CashflowSource } from '../cashflowEntries'
import { useTwdCashflow } from '../cashflowPeriod'
import type { LedgerReadiness } from '../cashflowQuery'
import { fmt } from '../format'
import { totalPoints } from '../history'
import type { HistoricalPoint } from '../quantityHistory'
import type { WealthData } from '../model'
import { parseMonthlyReviews, type MonthlyReview } from '../monthlyReview'
import { monthlyReviewState, reviewFingerprint, reviewSourceKey, reviewSources, type MonthlyReviewState } from '../monthlyReviewState'
import './monthlyPolish.css'

const COMPACT_QUERY = '(max-width: 560px)'
const signTone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat'
const useCompactSummary = () => {
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(COMPACT_QUERY).matches)
  useEffect(() => {
    const media = window.matchMedia?.(COMPACT_QUERY)
    if (!media) return
    const sync = () => setCompact(media.matches)
    sync()
    media.addEventListener?.('change', sync)
    return () => media.removeEventListener?.('change', sync)
  }, [])
  return compact
}

const monthEndDate = (month: string) => {
  const year = Number(month.slice(0, 4))
  const mon = Number(month.slice(5, 7))
  return `${month}-${String(new Date(year, mon, 0).getDate()).padStart(2, '0')}`
}
const signedAmount = (value: number) => `${value >= 0 ? '+' : '−'}${fmt(Math.abs(value), 0)}`
const reliableMonthEndPoint = (points: HistoricalPoint[], month: string, today: string) => {
  const end = monthEndDate(month)
  if (month > today.slice(0, 7) || (month === today.slice(0, 7) && today < end)) return null
  const point = points.find((p) => p.date === end)
  if (!point || point.periodDerived || point.filled?.length || point.liabilityAssumed || point.liabilityEstimated) return null
  if (point.total === null || point.netWorth == null || !Number.isFinite(point.netWorth)) return null
  return point
}

export interface MonthlyReviewPanelProps {
  data: WealthData; month: string; today: string; readiness: LedgerReadiness
  busy?: boolean; dirty?: boolean; sessionIdentity?: number
  captureReviewGuard?: () => () => boolean
  onChange?: (next: WealthData) => void
  onUnclassified: (source: 'bank' | 'card') => void
}
export function MonthlyReviewPanel(props: MonthlyReviewPanelProps) {
  const { data, month, today, readiness, busy, dirty, onChange, onUnclassified } = props
  const compact = useCompactSummary()
  const review = useMemo(() => data.monthlyReviews?.find(r => r.month === month) ?? { month, expectedSources: [], confirmations: [] }, [data, month])
  const entries = useMemo(() => readiness === 'ready' ? cashflowEntries({expenses:data.expenses, expenseRules:data.expenseCategoryRules, bankTransactions:data.bankTransactions, bankRules:data.bankCategoryRules}) : [], [data, readiness])
  const labels = useMemo(() => Object.fromEntries((data.bankTransactionAccounts ?? []).map(a => [a.id, a.label])), [data])
  const [result, setResult] = useState<{ review: MonthlyReview; data: WealthData; state: MonthlyReviewState } | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [card, setCard] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const latest = useRef(props)
  const generation = useRef(0)
  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => { const counter = generation; counter.current++; return () => { counter.current++ } }, [data, month, readiness, busy, props.sessionIdentity])
  useEffect(() => {
    if (readiness !== 'ready') return
    let active = true
    void monthlyReviewState(entries, review, today, labels).then(state => { if (active) setResult({ review, data, state }) }, e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [entries, review, today, labels, readiness, data])
  const state = result?.data === data && result.review === review && readiness === 'ready' ? result.state : null
  const disabled = readiness !== 'ready' || !!busy || pending || month > today.slice(0, 7) || !onChange
  const commit = (next: MonthlyReview) => {
    try {
      const monthlyReviews = parseMonthlyReviews([...(data.monthlyReviews ?? []).filter(r => r.month !== month), next].sort((a, b) => a.month.localeCompare(b.month)))
      onChange?.({ ...data, monthlyReviews })
    } catch { setError('核對資料超出限制：每月最多 200 個來源、備註最多 500 字。') }
  }
  const expected = new Set(review.expectedSources.map(reviewSourceKey))
  const sources = reviewSources(entries, review)
  const choices = new Map(sources.map(s => [reviewSourceKey(s), s]))
  for (const source of [...(data.bankTransactionAccounts ?? []).map(a => ({ kind: 'bank' as const, accountId: a.id })), ...(data.expenses ?? []).map(e => ({ kind: 'card' as const, card: e.card }))]) choices.set(reviewSourceKey(source), source)
  const toggle = (source: CashflowSource) => { if (disabled) return; const key = reviewSourceKey(source); commit({ ...review, expectedSources: expected.has(key) ? review.expectedSources.filter(s => reviewSourceKey(s) !== key) : [...review.expectedSources, source] }) }
  const label = (source: CashflowSource) => source.kind === 'card' ? source.card : labels[source.accountId] ?? `已移除帳戶 ${source.accountId}`
  const previousMonth = `${Number(month.slice(0, 4)) - (month.endsWith('-01') ? 1 : 0)}`.padStart(4, '0') + '-' + String(month.endsWith('-01') ? 12 : Number(month.slice(5)) - 1).padStart(2, '0')
  const previous = data.monthlyReviews?.find(r => r.month === previousMonth)
  const confirmSource = async (source: CashflowSource) => {
    if (disabled || !state || !expected.has(reviewSourceKey(source))) return
    const key = reviewSourceKey(source), row = state.sources.find(s => reviewSourceKey(s.source) === key)!
    const note = notes[key] ?? review.confirmations.find(c => reviewSourceKey(c.source) === key)?.exceptionNote ?? ''
    if (row.unclassifiedCount && !note.trim()) return
    const epoch = generation.current
    const identity = props, guard = props.captureReviewGuard?.() ?? (() => true)
    setPending(true); setError('')
    try {
      const fingerprint = await reviewFingerprint(entries, review, source)
      // Never certify a different month, restored revision, session, or save state.
      const current = latest.current
      if (current.data !== identity.data || current.month !== identity.month || current.sessionIdentity !== identity.sessionIdentity || current.readiness !== 'ready' || current.busy || !guard()) return
      if (generation.current !== epoch) return
      commit({ ...review, confirmations: [...review.confirmations.filter(c => reviewSourceKey(c.source) !== key), { source, decision: row.count ? 'reviewed' : 'no-activity', fingerprint, confirmedAt: new Date().toISOString(), ...(note.trim() && { exceptionNote: note.trim() }) }] })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setPending(false) }
  }
  const status = !state ? '正在檢查核對狀態…' : state.status === 'reviewed' ? state.currentMonth ? '截至目前已核對' : '已人工核對' : state.status === 'stale' ? '需重新核對' : state.status === 'in-progress' ? '核對中' : '未核對'
  const exceptions = state?.sources.filter(s => s.current).reduce((sum, s) => sum + s.unclassifiedCount, 0) ?? 0
  const currentMonth = today.slice(0, 7)
  const cashflowInput = useMemo(() => readiness === 'ready'
    ? { expenses: data.expenses, expenseRules: data.expenseCategoryRules, bankTransactions: data.bankTransactions, bankRules: data.bankCategoryRules }
    : {}, [data, readiness])
  const currentFlow = useTwdCashflow(cashflowInput, month, 1, today)
  const prevFlow = useTwdCashflow(cashflowInput, previousMonth, 1, today)
  const currentReady = readiness === 'ready' && !currentFlow.loading && !currentFlow.error
  const currentGroup = currentReady ? currentFlow.groups[0] : undefined
  const prevReady = readiness === 'ready' && !prevFlow.loading && !prevFlow.error && prevFlow.rawGroups.length > 0
  const prevGroup = prevReady ? prevFlow.groups[0] : undefined
  const flowUnavailable = readiness === 'error' ? '明細載入失敗，無法取得' : readiness !== 'ready' ? '明細尚未載入，無法取得' : currentFlow.loading ? '正在換算匯率…' : currentFlow.error ? '匯率換算失敗，無法取得' : '本月無紀錄，無法取得'
  const prevUnavailable = readiness !== 'ready' ? '上月明細待確認' : prevFlow.loading ? '上月匯率換算中…' : prevFlow.error ? '上月匯率失敗，無法比較' : '上月無紀錄，無法比較'
  const savingsReason = readiness !== 'ready'
    ? (readiness === 'error' ? '明細載入失敗，無法計算儲蓄率' : '明細載入後才能確認儲蓄率')
    : month > currentMonth ? '未來月份尚不能計算儲蓄率'
      : month === currentMonth ? '本月尚未結束，儲蓄率待月底核對'
        : !state ? '核對狀態確認後再顯示儲蓄率'
          : state.status !== 'reviewed' ? (state.status === 'stale' ? '資料已變動，請重新核對本月' : '尚未完成每月核對')
            : !currentReady ? '金額與匯率確認後再顯示儲蓄率'
              : !currentGroup || currentGroup.income <= 0 ? '本月收入須大於零才能計算儲蓄率' : null
  const points = useMemo(() => totalPoints(data, `${today}T12:00:00`), [data, today])
  const monthNetPoint = reliableMonthEndPoint(points, month, today)
  const prevNetPoint = reliableMonthEndPoint(points, previousMonth, today)
  const netWorthReason = month > currentMonth ? '未來月份無法取得' : month === currentMonth && today < monthEndDate(month) ? '本月尚未結束，尚無月底淨資產' : '缺乏月底淨資產紀錄，無法取得'
  const netWorthDelta = monthNetPoint && prevNetPoint ? monthNetPoint.netWorth! - prevNetPoint.netWorth! : null
  return <section className="panel monthly-review" aria-label="每月核對">
    <div className="panel-head"><h3>{month} 每月核對</h3><span role="status">{readiness === 'error' ? '明細載入失敗，無法核對' : readiness !== 'ready' ? '明細尚未載入，無法核對' : status}{exceptions > 0 ? ` · 保留 ${exceptions} 筆未分類` : ''}{dirty ? ' · 待儲存' : ''}{busy ? ' · 儲存中' : ''}</span></div>
    <p className="muted small">人工核對只代表你已檢查預期來源；依已匯入紀錄，不代表完整月份。{month > today.slice(0, 7) ? '未來月份不能確認。' : ''}</p>
    <section className="panel monthly-summary" aria-label="每月財務摘要">
      <div className="panel-head"><h4>{month} 每月財務摘要</h4><span className="muted small">與 {previousMonth} 比較 · TWD</span></div>
      <div className="tiles monthly-summary-tiles">
        <div className="panel deep tile-stat monthly-networth-tile" aria-label="月底淨資產">
          <span>月底淨資產</span>
          <strong>{monthNetPoint ? fmt(monthNetPoint.netWorth!, 0) : '無法取得'}</strong>
          <small className={netWorthDelta !== null ? 'monthly-delta monthly-delta-deep' : undefined} data-sign={netWorthDelta !== null ? signTone(netWorthDelta) : undefined}>{monthNetPoint ? (netWorthDelta !== null ? `較上月底 ${signedAmount(netWorthDelta)}` : '缺乏上月底淨資產紀錄，無法比較') : netWorthReason}</small>
        </div>
        <div className="panel tile-stat monthly-balance-tile" aria-label="本月收支差額">
          <span>收支差額</span>
          <strong data-sign={currentGroup ? signTone(currentGroup.difference) : undefined}>{currentGroup ? signedAmount(currentGroup.difference) : '無法取得'}</strong>
          <small className={currentGroup && prevGroup ? 'monthly-delta' : undefined} data-sign={currentGroup && prevGroup ? signTone(currentGroup.difference - prevGroup.difference) : undefined}>{currentGroup ? (prevGroup ? `較上月 ${signedAmount(currentGroup.difference - prevGroup.difference)}` : prevUnavailable) : flowUnavailable}</small>
        </div>
        <div className="panel tile-stat monthly-income-tile" aria-label="本月收入">
          <span>收入</span>
          <strong>{currentGroup ? fmt(currentGroup.income, 0) : '無法取得'}</strong>
          <small className={currentGroup && prevGroup ? 'monthly-delta' : undefined} data-sign={currentGroup && prevGroup ? signTone(currentGroup.income - prevGroup.income) : undefined}>{currentGroup ? (prevGroup ? `較上月 ${signedAmount(currentGroup.income - prevGroup.income)}` : prevUnavailable) : flowUnavailable}</small>
        </div>
        <div className="panel tile-stat monthly-spending-tile" aria-label="本月支出">
          <span>支出</span>
          <strong>{currentGroup ? fmt(currentGroup.consumption, 0) : '無法取得'}</strong>
          <small className={currentGroup && prevGroup ? 'monthly-delta' : undefined} data-sign={currentGroup && prevGroup ? signTone(currentGroup.consumption - prevGroup.consumption) : undefined}>{currentGroup ? (prevGroup ? `較上月 ${signedAmount(currentGroup.consumption - prevGroup.consumption)}` : prevUnavailable) : flowUnavailable}</small>
        </div>
        <div className="panel tile-stat monthly-savings-tile" aria-label="本月儲蓄率">
          <span>儲蓄率</span>
          <strong>{savingsReason ? '無法計算' : `${Math.round(currentGroup!.difference / currentGroup!.income * 100)}%`}</strong>
          <small>{savingsReason ?? (compact ? '已結束並核對 · 差額 ÷ 收入' : '已結束且已核對月份 · 收支差額 ÷ 收入')}</small>
        </div>
      </div>
    </section>
    {error && <p className="banner error" role="alert">{error}</p>}
    <fieldset disabled={disabled}><legend>預期來源（包含所有幣別）</legend>
      {[...choices.values()].map(source => <label className="review-source-choice" key={reviewSourceKey(source)}><input type="checkbox" checked={expected.has(reviewSourceKey(source))} onChange={() => toggle(source)} />{source.kind === 'card' ? '信用卡' : '銀行'} · {label(source)}</label>)}
      <form onSubmit={e => { e.preventDefault(); if (!disabled && card.trim() && !expected.has(reviewSourceKey({ kind: 'card', card }))) { commit({ ...review, expectedSources: [...review.expectedSources, { kind: 'card', card }] }); setCard('') } }}>
        <label>新增預期信用卡<input value={card} maxLength={100} onChange={e => setCard(e.target.value)} /></label><button disabled={!card.trim()}>加入來源</button>
      </form>
      <button disabled={!previous} onClick={() => previous && commit(review.confirmations.length ? { ...review, expectedSources: [...review.expectedSources, ...previous.expectedSources.filter(s => !expected.has(reviewSourceKey(s))).map(s => ({ ...s }))] } : { month, expectedSources: previous.expectedSources.map(s => ({ ...s })), confirmations: [] })}>複製上月預期來源</button>
    </fieldset>
    {sources.length === 0 && <p>尚未設定預期來源；無紀錄不代表已核對。</p>}
    {sources.map(source => {
      const key = reviewSourceKey(source), row = state?.sources.find(s => reviewSourceKey(s.source) === key)
      const prior = review.confirmations.find(c => reviewSourceKey(c.source) === key)
      const note = notes[key] ?? prior?.exceptionNote ?? ''
      const sourceLabel = `${source.kind === 'card' ? '信用卡' : '銀行'} · ${label(source)}`
      const noteDraft = notes[key] !== undefined && note.trim() !== (prior?.exceptionNote ?? '')
      const currencies = [...new Set(entries.filter(e => e.date.startsWith(month + '-') && reviewSourceKey(e.source) === key).map(e => e.currency))].sort()
      return <div className="review-source-row" key={key} data-review-source={key} role="group" aria-label={sourceLabel}>
        <strong>{source.kind === 'card' ? '信用卡' : '銀行'} · {label(source)}</strong>
        <span>{row?.count ?? '—'} 筆 · {currencies.join(' / ') || '無觀測幣別'} · 未分類 {row?.unclassifiedCount ?? '—'} 筆</span>
        {!expected.has(key) && <button disabled={disabled} onClick={() => toggle(source)}>加入預期來源</button>}
        {!!row?.unclassifiedCount && <><button onClick={() => onUnclassified(source.kind)}>查看{source.kind === 'card' ? '信用卡' : '銀行'}未分類</button><label>保留未分類原因（最多 500 字）<textarea aria-label={`${sourceLabel} 保留未分類原因`} maxLength={500} value={note} disabled={disabled} onChange={e => setNotes({ ...notes, [key]: e.target.value })} /></label></>}
        {noteDraft && <small role="status">備註草稿尚未套用；請重新確認此來源，再儲存。</small>}
        {prior && <small>{row?.current ? '確認有效' : '原確認待重新核對'} · {prior.confirmedAt}</small>}
        <button disabled={disabled || !row || !expected.has(key) || (source.kind === 'bank' && !Object.hasOwn(labels, source.accountId)) || (!!row.unclassifiedCount && !note.trim())} onClick={() => void confirmSource(source)}>{row?.count === 0 ? '確認本月無活動' : row?.unclassifiedCount ? '保留未分類並確認已核對' : '確認已核對'}</button>
      </div>
    })}
  </section>
}
