import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, MonthlyReviewPanel, model, entries, reviewState

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/cashflow' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'KeyboardEvent']) globalThis[key] = dom.window[key]
  window.scrollTo = () => {}
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ MonthlyReviewPanel } = await server.ssrLoadModule('/src/views/MonthlyReviewPanel.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
  entries = await server.ssrLoadModule('/src/cashflowEntries.ts')
  reviewState = await server.ssrLoadModule('/src/monthlyReviewState.ts')
})

beforeEach(() => {
  globalThis.fetch = async () => new Response(JSON.stringify({ currency: 'TWD', asTraded: true, points: [] }))
})

afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
  delete window.matchMedia
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const flush = async () => {
  for (let i = 0; i < 6; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 2)))
}

const renderPanel = async (props) => {
  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(MonthlyReviewPanel, {
    today: '2026-03-10',
    readiness: 'ready',
    onUnclassified() {},
    ...props,
  })))
  await flush()
}

const section = (label) => document.querySelector(`[aria-label="${label}"]`)

const reviewedData = async (base, month = '2026-02') => {
  const list = entries.cashflowEntries({ expenses: base.expenses, bankTransactions: base.bankTransactions }).filter((e) => e.date.startsWith(month + '-'))
  const sources = [...new Map(list.map((e) => [JSON.stringify(e.source), e.source])).values()]
  const review = { month, expectedSources: sources, confirmations: [] }
  for (const source of sources) {
    review.confirmations.push({
      source,
      decision: 'reviewed',
      fingerprint: await reviewState.reviewFingerprint(entries.cashflowEntries({ expenses: base.expenses, bankTransactions: base.bankTransactions }), review, source),
      confirmedAt: '2026-03-01T00:00:00Z',
    })
  }
  return { ...base, monthlyReviews: [review] }
}

const sampleBase = () => ({
  ...model.emptyData(),
  bankTransactionAccounts: [{ id: 'acct', label: 'Main', bank: 'Bank' }],
  bankTransactions: [
    { id: 'b-jan', accountId: 'acct', date: '2026-01-10', description: 'Salary', currency: 'TWD', direction: 'credit', amount: 8000, classification: { kind: 'income', category: '薪資' } },
    { id: 'b-feb', accountId: 'acct', date: '2026-02-10', description: 'Salary', currency: 'TWD', direction: 'credit', amount: 10000, classification: { kind: 'income', category: '薪資' } },
  ],
  expenses: [
    { id: 'c-jan', date: '2026-01-15', description: 'Food', card: 'Card', currency: 'TWD', amount: 3000, category: '餐飲' },
    { id: 'c-feb', date: '2026-02-15', description: 'Food', card: 'Card', currency: 'TWD', amount: 2500, category: '餐飲' },
  ],
})

test('shows reviewed monthly income, spending, balance, savings rate, previous month comparison, and exact month-end net assets', async () => {
  const base = await reviewedData(sampleBase(), '2026-02')
  base.history.snapshots = [
    { date: '2026-01-31', at: '2026-01-31T23:00:00Z', total: 500000, netWorth: 500000, liabilityTotal: 0, accounts: [{ id: 'a1', name: 'Main', value: 500000 }], categories: { 銀行: 500000 } },
    { date: '2026-02-28', at: '2026-02-28T23:00:00Z', total: 525000, netWorth: 525000, liabilityTotal: 0, accounts: [{ id: 'a1', name: 'Main', value: 525000 }], categories: { 銀行: 525000 } },
  ]
  await renderPanel({ data: base, month: '2026-02', today: '2026-03-10' })
  assert.match(section('本月收入').textContent, /10,000.*較上月 \+2,000/)
  assert.match(section('本月支出').textContent, /2,500.*較上月 −500/)
  assert.match(section('本月收支差額').textContent, /\+7,500.*較上月 \+2,500/)
  assert.match(section('本月儲蓄率').textContent, /75%/)
  assert.match(section('本月儲蓄率').textContent, /已結束且已核對月份 · 收支差額 ÷ 收入/)
  assert.match(section('月底淨資產').textContent, /525,000.*較上月底 \+25,000/)
  assert.equal(section('月底淨資產').classList.contains('deep'), true)
  assert.equal(section('本月收支差額').querySelector('strong').getAttribute('data-sign'), 'up')
  assert.equal(section('本月支出').querySelector('small').getAttribute('data-sign'), 'down')
  assert.equal(section('月底淨資產').querySelector('small').getAttribute('data-sign'), 'up')
  assert.ok(section('每月財務摘要').querySelector('.monthly-summary-tiles'))
})

test('shortens eligible savings explanation on mobile while preserving eligibility and formula, and marks negative balance', async () => {
  window.matchMedia = (query) => ({
    matches: query === '(max-width: 560px)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })
  const base = sampleBase()
  base.expenses.push({ id: 'c-feb-extra', date: '2026-02-20', description: 'Rent', card: 'Card', currency: 'TWD', amount: 12000, category: '居住' })
  const reviewed = await reviewedData(base, '2026-02')
  await renderPanel({ data: reviewed, month: '2026-02', today: '2026-03-10' })
  assert.match(section('本月儲蓄率').textContent, /-45%.*已結束並核對 · 差額 ÷ 收入/)
  assert.equal(section('本月收支差額').querySelector('strong').getAttribute('data-sign'), 'down')
  assert.equal(section('本月支出').querySelector('small').getAttribute('data-sign'), 'up')
})

test('month-end totals with assumed or estimated debt are not verified net assets', async () => {
  for (const debt of [{}, { liabilityTotal: 100, liabilityEstimated: true }]) {
    const base = sampleBase()
    base.history.snapshots = [{ date: '2026-02-28', at: '2026-02-28T12:00:00Z', total: 510000, accounts: [], categories: {}, ...debt }]
    await renderPanel({ data: base, month: '2026-02', today: '2026-03-10' })
    assert.match(section('月底淨資產').textContent, /無法取得/)
  }
})

test('rejects unreviewed savings rate and non-matching or missing month-end net assets', async () => {
  const base = sampleBase()
  // Only mid-month snapshot in Feb and missing Jan month-end
  base.history.snapshots = [
    { date: '2026-02-15', at: '2026-02-15T12:00:00Z', total: 510000, netWorth: 510000, liabilityTotal: 0, accounts: [{ id: 'a1', name: 'Main', value: 510000 }], categories: { 銀行: 510000 } },
  ]
  await renderPanel({ data: base, month: '2026-02', today: '2026-03-10' })
  assert.match(section('本月儲蓄率').textContent, /無法計算.*尚未完成每月核對/)
  assert.match(section('月底淨資產').textContent, /無法取得.*缺乏月底淨資產紀錄/)
})

test('marks cashflow summary unavailable when ledger readiness is not ready', async () => {
  await renderPanel({ data: sampleBase(), month: '2026-02', today: '2026-03-10', readiness: 'loading' })
  assert.match(section('本月收入').textContent, /無法取得.*明細尚未載入/)
  assert.match(section('本月支出').textContent, /無法取得/)
  assert.match(section('本月收支差額').textContent, /無法取得/)
  assert.match(section('本月儲蓄率').textContent, /無法計算.*明細載入後才能確認儲蓄率/)
})
