import type { CashflowCategoryTotal, CashflowCurrencySummary, IncomeCategory } from '../cashflow'
import { cashflowColor } from '../cashflowColor'
import type { LedgerReadiness } from '../cashflowQuery'
import { fmt } from '../format'
import './investmentIncome.css'

export interface InvestmentIncomeProps {
  label: string
  group?: CashflowCurrencySummary
  rawGroups: readonly CashflowCurrencySummary[]
  readiness: LedgerReadiness
  ledgerError?: string
  fxLoading: boolean
  fxError?: string
  stale?: boolean
  onRetryFx?: () => void
  onRetryLedger?: () => void
  onSelectCategory: (token: 'dividends' | 'interest') => void
  onSelectIncome?: () => void
}

type PassiveCategory = Extract<IncomeCategory, '股利' | '利息'>

const CATEGORIES: readonly { category: PassiveCategory; token: 'dividends' | 'interest' }[] = [
  { category: '股利', token: 'dividends' },
  { category: '利息', token: 'interest' },
]

const normalizeZero = (n: number) => (Math.abs(n) < 1e-9 ? 0 : n)
const formatAmount = (n: number, digits = 0) => {
  const clean = normalizeZero(n)
  return clean < 0 ? `-${fmt(Math.abs(clean), digits)}` : fmt(clean, digits)
}

function findCategory(group: CashflowCurrencySummary, category: PassiveCategory): CashflowCategoryTotal<IncomeCategory> | undefined {
  return group.incomeCategories.find((c) => c.category === category)
}

function rawPassiveSummary(rawGroups: readonly CashflowCurrencySummary[]): string[] {
  const lines: string[] = []
  for (const g of rawGroups) {
    const parts = CATEGORIES.flatMap(({ category }) => {
      const cat = findCategory(g, category)
      return cat && cat.count > 0 ? [`${category} ${formatAmount(cat.net)}（${cat.count} 筆）`] : []
    })
    if (parts.length > 0) lines.push(`${g.currency} ${parts.join(' · ')}`)
  }
  return lines
}

export function InvestmentIncome({
  label,
  group,
  rawGroups,
  readiness,
  ledgerError,
  fxLoading,
  fxError,
  stale = false,
  onRetryFx,
  onRetryLedger,
  onSelectCategory,
  onSelectIncome,
}: InvestmentIncomeProps) {
  const titleHead = (right?: React.ReactNode) => (
    <div className="investment-income-head">
      <div className="investment-income-title-group">
        <h3>股利與利息</h3>
        <span className="investment-income-period">{label}{group ? ' · TWD' : ''}</span>
      </div>
      {right}
    </div>
  )

  if (!group) {
    if (readiness === 'error') {
      return (
        <section className="panel investment-income-panel" aria-label="股利與利息">
          {titleHead(<span className="investment-income-total-empty">無法確認</span>)}
          <div className="investment-income-status is-error" role="alert">
            <span>明細載入失敗，無法確認股利與利息{ledgerError ? `：${ledgerError}` : ''}。</span>
            {onRetryLedger && <button type="button" onClick={onRetryLedger}>重試明細</button>}
          </div>
        </section>
      )
    }

    if (fxError) {
      const rawLines = rawPassiveSummary(rawGroups)
      return (
        <section className="panel investment-income-panel" aria-label="股利與利息">
          {titleHead(<span className="investment-income-total-empty">未換算 TWD</span>)}
          <div className="investment-income-status is-error" role="alert">
            <span>無法完成 TWD 換算：{fxError}。未顯示 TWD 股利與利息合計。</span>
            {onRetryFx && <button type="button" onClick={onRetryFx}>重試匯率</button>}
          </div>
          {rawLines.length > 0 && (
            <p className="investment-income-raw">已觀測原幣：{rawLines.join('；')}</p>
          )}
        </section>
      )
    }

    if (readiness !== 'ready' || fxLoading) {
      return (
        <section className="panel investment-income-panel" aria-label="股利與利息" aria-busy="true">
          {titleHead(<span className="investment-income-total-empty">確認中…</span>)}
          <div className="investment-income-status" role="status">
            <span>{fxLoading ? '正在換算股利與利息匯率…' : '明細載入中，暫無法確認股利與利息。'}</span>
          </div>
        </section>
      )
    }

    return (
      <section className="panel investment-income-panel" aria-label="股利與利息">
        {titleHead(<span className="investment-income-total-empty">無紀錄</span>)}
        <div className="investment-income-status">
          <span>{label}無收支紀錄，不代表股利與利息為零。</span>
        </div>
      </section>
    )
  }

  const items = CATEGORIES.map(({ category, token }) => {
    const cat = findCategory(group, category)
    return {
      category,
      token,
      count: cat?.count ?? 0,
      net: normalizeZero(cat?.net ?? 0),
    }
  })
  const totalCount = items.reduce((sum, item) => sum + item.count, 0)
  const totalNet = normalizeZero(items.reduce((sum, item) => sum + item.net, 0))

  return (
    <section className="panel investment-income-panel" aria-label="股利與利息" aria-busy={stale} data-stale={stale || undefined}>
      {titleHead(
        <div className="investment-income-total-group">
          {totalCount > 0 ? (
            <>
              <strong
                className="investment-income-total"
                data-investment-income-total
                data-sign={totalNet < 0 ? 'down' : totalNet > 0 ? 'up' : 'flat'}
              >
                {formatAmount(totalNet, 0)}
              </strong>
              <span className="investment-income-count">
                {totalCount} 筆{totalNet <= 0 ? '（含沖回淨額）' : ''}
              </span>
            </>
          ) : (
            <span className="investment-income-total-empty" data-investment-income-empty>無紀錄</span>
          )}
        </div>
      )}

      <div className="investment-income-grid">
        {items.map((item) => {
          const color = cashflowColor(item.category, true)
          if (item.count === 0) {
            return (
              <div
                key={item.category}
                className="investment-income-item is-empty"
                data-investment-income-category={item.category}
              >
                <span className="investment-income-item-label">
                  <i className="investment-income-dot" aria-hidden style={{ background: color }} />
                  <span className="investment-income-name">{item.category}</span>
                </span>
                <span className="investment-income-item-value">
                  <span className="investment-income-item-meta">無紀錄</span>
                </span>
              </div>
            )
          }

          return (
            <button
              key={item.category}
              type="button"
              className="investment-income-item"
              data-investment-income-category={item.category}
              disabled={stale}
              onClick={() => onSelectCategory(item.token)}
            >
              <span className="investment-income-item-label">
                <i className="investment-income-dot" aria-hidden style={{ background: color }} />
                <span className="investment-income-name">{item.category}</span>
                <span className="investment-income-item-meta">{item.count} 筆</span>
              </span>
              <span className="investment-income-item-value">
                <span
                  className="investment-income-item-amount"
                  data-sign={item.net < 0 ? 'down' : item.net > 0 ? 'up' : 'flat'}
                >
                  {formatAmount(item.net, 0)}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="investment-income-foot">
        <span>
          {totalCount === 0
            ? `僅統計已分類銀行流水，不推算未分類或投資回收款${group.pending.count > 0 ? `（尚有 ${group.pending.count} 筆未分類）` : ''}。`
            : `僅統計已分類銀行流水；沖回會自淨額扣除${readiness !== 'ready' ? '（明細載入中）' : ''}。`}
        </span>
        {onSelectIncome && totalCount > 0 && (
          <button type="button" className="link" disabled={stale} onClick={onSelectIncome}>
            查看全部收入明細 →
          </button>
        )}
      </div>
    </section>
  )
}
