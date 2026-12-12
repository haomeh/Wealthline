import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, AnnualReview, cashflow, model

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/cashflow' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']) {
    globalThis[key] = dom.window[key]
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ AnnualReview } = await server.ssrLoadModule('/src/views/AnnualReview.tsx'))
  cashflow = await server.ssrLoadModule('/src/cashflow.ts')
  model = await server.ssrLoadModule('/src/model.ts')
})

beforeEach(() => {
  globalThis.fetch = async () => {
    throw new Error('AnnualReview must not fetch')
  }
})

afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const renderReview = async (props) => {
  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(
      createElement(AnnualReview, {
        year: 2025,
        today: '2026-03-10',
        data: model.emptyData(),
        onMonth() {},
        ...props,
      }),
    ),
  )
}

const section = (label) => document.querySelector(`[aria-label="${label}"]`)

const reliableSnapshot = (date, total, liabilityTotal, accounts = [{ id: 'a1', name: 'Main', value: total }]) => ({
  date,
  at: `${date}T23:00:00Z`,
  total,
  liabilityTotal,
  netWorth: total - liabilityTotal,
  accounts,
  categories: { 銀行: total },
})

const sampleGroup = () => {
  const [group] = cashflow.cashflowSummary(
    {
      bankTransactions: [
        { id: 'b1', accountId: 'acct', date: '2025-02-10', description: 'Salary', currency: 'TWD', direction: 'credit', amount: 80000, classification: { kind: 'income', category: '薪資' } },
        { id: 'b2', accountId: 'acct', date: '2025-05-10', description: 'Bonus', currency: 'TWD', direction: 'credit', amount: 120000, classification: { kind: 'income', category: '薪資' } },
        { id: 'b3', accountId: 'acct', date: '2025-09-10', description: 'Salary', currency: 'TWD', direction: 'credit', amount: 60000, classification: { kind: 'income', category: '薪資' } },
      ],
      expenses: [
        { id: 'e1', date: '2025-02-15', description: 'Rent', card: 'Card', currency: 'TWD', amount: 25000, category: '居住' },
        { id: 'e2', date: '2025-05-15', description: 'Food', card: 'Card', currency: 'TWD', amount: 15000, category: '餐飲' },
        { id: 'e3', date: '2025-09-20', description: 'Travel', card: 'Card', currency: 'TWD', amount: 70000, category: '旅遊' },
      ],
    },
    '2025-12',
    12,
  )
  return group
}

test('shows observed month coverage, non-full-coverage disclaimer, and clickable highest surplus/spending drilldowns', async () => {
  const clicked = []
  await renderReview({
    group: sampleGroup(),
    year: 2025,
    today: '2026-03-10',
    onMonth: (month) => clicked.push(month),
  })

  const rootEl = section('年度財務回顧')
  assert.ok(rootEl)
  assert.match(rootEl.textContent, /2025 年度財務回顧/)
  assert.match(rootEl.textContent, /已記錄 3 \/ 12 個月 · 6 筆明細/)
  assert.match(rootEl.textContent, /僅統計已匯入紀錄之月份，不代表全年完整收支或投資報酬/)

  const surplusBtn = section('最高結餘月份')
  assert.equal(surplusBtn.tagName, 'BUTTON')
  assert.match(surplusBtn.textContent, /\+105,000/)
  assert.match(surplusBtn.textContent, /2025 年 5 月/)

  const spendingBtn = section('最高支出月份')
  assert.equal(spendingBtn.tagName, 'BUTTON')
  assert.match(spendingBtn.textContent, /70,000/)
  assert.match(spendingBtn.textContent, /2025 年 9 月/)

  await act(() => {
    surplusBtn.click()
    spendingBtn.click()
  })
  assert.deepEqual(clicked, ['2025-05', '2025-09'])
})

test('handles empty or non-positive surplus/spending without clickable drilldowns', async () => {
  const [group] = cashflow.cashflowSummary(
    {
      bankTransactions: [
        { id: 'b1', accountId: 'acct', date: '2025-04-01', description: 'Transfer', currency: 'TWD', direction: 'credit', amount: 5000, classification: { kind: 'excluded', reason: '自有帳戶轉帳' } },
      ],
      expenses: [],
    },
    '2025-12',
    12,
  )
  await renderReview({ group, year: 2025, today: '2026-03-10' })

  assert.equal(section('最高結餘月份').tagName, 'DIV')
  assert.match(section('最高結餘月份').textContent, /無/)
  assert.equal(section('最高支出月份').tagName, 'DIV')
  assert.match(section('最高支出月份').textContent, /無/)
})

test('computes annual net worth change only for reliable exact consecutive Dec 31 snapshots', async () => {
  const data = model.emptyData()
  data.history.snapshots = [
    reliableSnapshot('2024-12-31', 1000000, 200000),
    reliableSnapshot('2025-12-31', 1350000, 150000),
  ]

  await renderReview({ group: sampleGroup(), year: 2025, today: '2026-01-15', data })
  const netWorthCard = section('年度淨資產變動')
  assert.match(netWorthCard.textContent, /\+400,000/)
  assert.match(netWorthCard.textContent, /2024-12-31 至 2025-12-31 淨資產差額/)
  assert.equal(netWorthCard.querySelector('.annual-review-value').getAttribute('data-sign'), 'up')
})

test('rejects assumed debt, estimated debt, derived, manual, filled, missing, incomplete, and future Dec 31 snapshots', async () => {
  const cases = [
    {
      name: 'assumed debt (liabilityTotal omitted)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [
          { date: '2024-12-31', at: '2024-12-31T23:00:00Z', total: 1000000, accounts: [{ id: 'a1', name: 'Main', value: 1000000 }], categories: { 銀行: 1000000 } },
          reliableSnapshot('2025-12-31', 1200000, 0),
        ]
      },
    },
    {
      name: 'estimated debt (liabilityEstimated)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [
          reliableSnapshot('2024-12-31', 1000000, 100000),
          { ...reliableSnapshot('2025-12-31', 1200000, 90000), liabilityEstimated: true },
        ]
      },
    },
    {
      name: 'derived snapshot (periodDerived)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [reliableSnapshot('2024-12-31', 1000000, 100000)]
        d.history.quantityDays = [
          {
            date: '2025-12-31',
            updatedAt: '2026-01-01T00:00:00Z',
            periodDerived: true,
            entries: [{ accountId: 'a1', account: 'Main', category: '銀行', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 1200000, price: { source: 'Yahoo', symbol: 'TWD', date: '2025-12-31', value: 1 }, fx: { source: 'Yahoo', symbol: 'TWD=X', date: '2025-12-31', value: 1 } }],
          },
        ]
      },
    },
    {
      name: 'manual snapshot (quantityDays manual)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [
          reliableSnapshot('2024-12-31', 1000000, 100000),
          reliableSnapshot('2025-12-31', 1200000, 100000),
        ]
        d.history.quantityDays = [
          {
            date: '2025-12-31',
            updatedAt: '2026-01-01T00:00:00Z',
            entries: [{ accountId: 'a1', account: 'Main', category: '銀行', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 1200000, price: { source: 'Yahoo', symbol: 'TWD', date: '2025-12-31', value: 1 }, fx: { source: 'Yahoo', symbol: 'TWD=X', date: '2025-12-31', value: 1 } }],
          },
        ]
      },
    },
    {
      name: 'filled snapshot (account filled from earlier day)',
      today: '2026-01-15',
      setup: (d) => {
        d.accounts = [
          { id: 'a1', name: 'Main', kind: 'bank', country: 'TW', category: '現金與外幣活存', positions: [] },
          { id: 'a2', name: 'Other', kind: 'bank', country: 'TW', category: '現金與外幣活存', positions: [] },
        ]
        d.history.snapshots = [
          reliableSnapshot('2024-12-31', 1000000, 0, [{ id: 'a1', name: 'Main', value: 1000000 }]),
          reliableSnapshot('2025-12-30', 1200000, 0, [
            { id: 'a1', name: 'Main', value: 700000 },
            { id: 'a2', name: 'Other', value: 500000 },
          ]),
          reliableSnapshot('2025-12-31', 700000, 0, [{ id: 'a1', name: 'Main', value: 700000 }]),
        ]
        d.history.quantityDays = [
          {
            date: '2025-12-31',
            updatedAt: '2026-01-01T00:00:00Z',
            sparse: true,
            entries: [{ accountId: 'a1', account: 'Main', category: '現金與外幣活存', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 700000, price: { source: 'Yahoo', symbol: 'TWD', date: '2025-12-31', value: 1 }, fx: { source: 'Yahoo', symbol: 'TWD=X', date: '2025-12-31', value: 1 } }],
          },
        ]
      },
    },
    {
      name: 'missing Dec 31 (only Dec 30 exists)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [
          reliableSnapshot('2024-12-30', 1000000, 0),
          reliableSnapshot('2025-12-31', 1200000, 0),
        ]
      },
    },
    {
      name: 'incomplete valuation (missing FX rate)',
      today: '2026-01-15',
      setup: (d) => {
        d.history.snapshots = [
          reliableSnapshot('2024-12-31', 1000000, 0),
          {
            ...reliableSnapshot('2025-12-31', 1200000, 0),
            valuation: {
              version: 1,
              baseCurrency: 'TWD',
              at: '2025-12-31T23:00:00Z',
              entries: [{ accountId: 'a1', account: 'Main', type: 'cash', symbol: '', currency: 'USD', quantity: 1000, price: 1, rate: null }],
            },
          },
        ]
      },
    },
    {
      name: 'future Dec 31',
      today: '2025-12-30',
      setup: (d) => {
        d.history.snapshots = [
          reliableSnapshot('2024-12-31', 1000000, 0),
          reliableSnapshot('2025-12-31', 1200000, 0),
        ]
      },
    },
  ]

  for (const c of cases) {
    const data = model.emptyData()
    c.setup(data)
    await renderReview({ group: sampleGroup(), year: 2025, today: c.today, data })
    const card = section('年度淨資產變動')
    assert.match(card.textContent, /無法取得/, `expected 無法取得 for ${c.name}`)
    await act(() => root.unmount())
    root = null
  }
})

test('AnnualReview.css uses only scoped .annual-review selectors', () => {
  const css = readFileSync(new URL('../src/views/AnnualReview.css', import.meta.url), 'utf8')
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = [...stripped.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].map((m) => m[1].trim())
  assert.ok(selectors.length > 0)
  for (const group of selectors) {
    for (const sel of group.split(',')) {
      assert.match(sel.trim(), /^\S*\.annual-review/, `unscoped selector: ${sel.trim()}`)
    }
  }
})

test('the final day in progress cannot produce a closed annual net worth change', async () => {
  const data = model.emptyData()
  data.history.snapshots = [reliableSnapshot('2024-12-31', 50000, 0), reliableSnapshot('2025-12-31', 80000, 0)]
  await renderReview({ group: sampleGroup(), year: 2025, today: '2025-12-31', data })
  assert.match(section('年度淨資產變動').textContent, /年度尚未結束/)
})
