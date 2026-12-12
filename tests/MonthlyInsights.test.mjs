import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server
let dom
let root
let createRoot
let MonthlyInsights
let cashflowSummary

const originalFetch = globalThis.fetch

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/cashflow' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']) {
    globalThis[key] = dom.window[key]
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({
    configFile: false,
    envDir: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  ;({ MonthlyInsights } = await server.ssrLoadModule('/src/views/MonthlyInsights.tsx'))
  ;({ cashflowSummary } = await server.ssrLoadModule('/src/cashflow.ts'))
})

beforeEach(() => {
  globalThis.fetch = async () => {
    throw new Error('MonthlyInsights must not call fetch')
  }
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (root) await act(() => root.unmount())
  root = null
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const expense = (id, date, amount, category, extra = {}) => ({
  id,
  date,
  description: `Card ${id}`,
  currency: 'TWD',
  amount,
  card: 'TestCard',
  category,
  ...extra,
})

const bank = (id, date, amount, classification, extra = {}) => ({
  id,
  accountId: 'hsbc',
  date,
  description: `Bank ${id}`,
  currency: 'TWD',
  direction: classification.kind === 'income' ? 'credit' : 'debit',
  amount,
  classification,
  ...extra,
})

function buildSummary(month, input) {
  return cashflowSummary(input, month, 1)[0]
}

async function renderInsights(props) {
  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(MonthlyInsights, props)))
}

const panel = () => document.querySelector('.monthly-insights-panel')
const metricCard = (metric) => panel()?.querySelector(`[data-monthly-insights-metric="${metric}"]`)
const categoryRow = (category) => panel()?.querySelector(`[data-monthly-insights-category="${category}"]`)
const allCategoryRows = () => [...(panel()?.querySelectorAll('[data-monthly-insights-category]') ?? [])]

test('compares income and net spending, orders biggest category changes, flags conspicuous increases, and drills down', async () => {
  const prev = buildSummary('2026-04', {
    bankTransactions: [
      bank('inc-apr', '2026-04-05', 80000, { kind: 'income', category: '薪資' }),
    ],
    expenses: [
      expense('e1', '2026-04-08', 2000, '餐飲'),
      expense('e2', '2026-04-10', 5000, '購物'),
      expense('e3', '2026-04-12', 10000, '交通'),
      expense('e4', '2026-04-14', 1000, '數位服務'),
    ],
  })

  const curr = buildSummary('2026-05', {
    bankTransactions: [
      bank('inc-may', '2026-05-05', 88000, { kind: 'income', category: '薪資' }),
    ],
    expenses: [
      // 餐飲: 2000 -> 6000 (+4000, +200% -> conspicuous)
      expense('c1', '2026-05-08', 6000, '餐飲'),
      // 購物: 5000 -> 1500 (-3500 decrease)
      expense('c2', '2026-05-10', 1500, '購物'),
      // 旅遊住宿: 0 -> 2500 (+2500 from zero -> conspicuous)
      expense('c3', '2026-05-11', 2500, '旅遊住宿'),
      // 交通: 10000 -> 11200 (+1200, +12% -> NOT conspicuous because < 25%)
      expense('c4', '2026-05-12', 11200, '交通'),
      // 數位服務: 1000 -> 1500 (+500, +50% -> NOT conspicuous because < 1000)
      expense('c5', '2026-05-14', 1500, '數位服務'),
    ],
  })

  const clicked = []
  await renderInsights({
    current: curr,
    previous: prev,
    month: '2026-05',
    today: '2026-06-02',
    onCategory: (category) => clicked.push(category),
  })

  assert.ok(panel(), 'MonthlyInsights panel renders')
  assert.match(panel().textContent, /月度收支洞察/)

  // Income: 88,000 vs 80,000 (+8,000, +10.0%)
  const incomeText = metricCard('income').textContent
  assert.match(incomeText, /88,000/)
  assert.match(incomeText, /\+8,000/)
  assert.match(incomeText, /\+10\.0%/)
  assert.match(incomeText, /上月 80,000/)

  // Net spending: 22,700 vs 18,000 (+4,700, +26.1%)
  const spendingText = metricCard('consumption').textContent
  assert.match(spendingText, /22,700/)
  assert.match(spendingText, /\+4,700/)
  assert.match(spendingText, /\+26\.1%/)

  // Ordered by absolute change: 餐飲 (4000), 購物 (3500), 旅遊住宿 (2500), 交通 (1200), 數位服務 (500)
  const order = allCategoryRows().map((el) => el.getAttribute('data-monthly-insights-category'))
  assert.deepEqual(order, ['餐飲', '購物', '旅遊住宿', '交通', '數位服務'])

  // Conspicuous flags: 餐飲 and 旅遊住宿 only
  assert.equal(categoryRow('餐飲').getAttribute('data-conspicuous'), 'true')
  assert.equal(categoryRow('旅遊住宿').getAttribute('data-conspicuous'), 'true')
  assert.equal(categoryRow('購物').getAttribute('data-conspicuous'), null)
  assert.equal(categoryRow('交通').getAttribute('data-conspicuous'), null)
  assert.equal(categoryRow('數位服務').getAttribute('data-conspicuous'), null)
  assert.match(panel().textContent, /2 項類別顯著增加/)
  assert.match(panel().textContent, /顯著增加規則/)

  // Clickable drilldown
  await act(async () => {
    categoryRow('餐飲').click()
    categoryRow('旅遊住宿').click()
  })
  assert.deepEqual(clicked, ['餐飲', '旅遊住宿'])

  // Completed month (2026-05 when today is 2026-06-02) has no partial-month caveat
  assert.doesNotMatch(panel().textContent, /尚在進行中/)
})

test('preserves refunds as negative net spending and avoids misleading percentages', async () => {
  const prev = buildSummary('2026-04', {
    expenses: [
      expense('p1', '2026-04-05', -600, '購物'),
      expense('p2', '2026-04-10', 3000, '餐飲'),
    ],
  })
  const curr = buildSummary('2026-05', {
    expenses: [
      // 購物: -600 -> 1500 (+2,100 jump from net refund -> conspicuous, no % division by negative)
      expense('c1', '2026-05-05', 1500, '購物'),
      // 餐飲: 3000 -> -2000 (refund > spending -> net refund -2,000)
      expense('c2', '2026-05-06', 1000, '餐飲'),
      expense('c3', '2026-05-07', -3000, '餐飲'),
    ],
  })

  await renderInsights({
    current: curr,
    previous: prev,
    month: '2026-05',
    today: '2026-06-01',
    onCategory() {},
  })

  const spendingText = metricCard('consumption').textContent
  // Current net spending: 1500 + (-2000) = -500
  assert.match(spendingText, /-500/)
  assert.match(spendingText, /淨退款/)

  const diningRow = categoryRow('餐飲')
  assert.match(diningRow.textContent, /-2,000/)
  assert.match(diningRow.textContent, /-5,000/)
  assert.equal(diningRow.getAttribute('data-conspicuous'), null)

  const shoppingRow = categoryRow('購物')
  assert.equal(shoppingRow.getAttribute('data-conspicuous'), 'true')
  assert.match(shoppingRow.textContent, /\+2,100/)
  assert.doesNotMatch(shoppingRow.textContent, /%/)

  assert.match(panel().textContent, /淨退款/)
})

test('distinguishes missing preceding month from recorded zero spending', async () => {
  const curr = buildSummary('2026-05', {
    bankTransactions: [
      bank('inc', '2026-05-05', 50000, { kind: 'income', category: '薪資' }),
    ],
    expenses: [
      expense('c1', '2026-05-10', 2400, '餐飲'),
    ],
  })

  // Case 1: missing previous month (undefined)
  await renderInsights({
    current: curr,
    previous: undefined,
    month: '2026-05',
    today: '2026-06-01',
    onCategory() {},
  })

  assert.match(metricCard('income').textContent, /無紀錄，無法比較/)
  assert.match(metricCard('consumption').textContent, /無紀錄，無法比較/)
  assert.equal(categoryRow('餐飲').getAttribute('data-conspicuous'), null)
  assert.match(panel().textContent, /不代表上月為零/)

  // Case 2: recorded previous month with genuine 0 net spending (e.g., spending cancelled by refund)
  await act(() => root.unmount())
  const prevZero = buildSummary('2026-04', {
    bankTransactions: [
      bank('inc-apr', '2026-04-05', 50000, { kind: 'income', category: '薪資' }),
    ],
    expenses: [
      expense('p1', '2026-04-10', 1000, '餐飲'),
      expense('p2', '2026-04-12', -1000, '餐飲'),
    ],
  })

  await renderInsights({
    current: curr,
    previous: prevZero,
    month: '2026-05',
    today: '2026-06-01',
    onCategory() {},
  })

  assert.match(metricCard('income').textContent, /與上月持平/)
  assert.match(metricCard('consumption').textContent, /較上月 \+2,400/)
  assert.match(metricCard('consumption').textContent, /上月 0/)
  assert.equal(categoryRow('餐飲').getAttribute('data-conspicuous'), 'true')
})

test('shows pending bank records and partial current month caveats', async () => {
  const prev = buildSummary('2026-04', {
    bankTransactions: [
      bank('p1', '2026-04-05', 40000, { kind: 'income', category: '薪資' }),
    ],
    expenses: [
      expense('e1', '2026-04-08', 1500, '餐飲'),
    ],
  })
  const curr = buildSummary('2026-05', {
    bankTransactions: [
      bank('c1', '2026-05-05', 40000, { kind: 'income', category: '薪資' }),
      bank('pend-1', '2026-05-10', 1200, { kind: 'pending' }),
      bank('pend-2', '2026-05-11', 800, { kind: 'pending' }),
    ],
    expenses: [
      expense('e2', '2026-05-08', 2000, '餐飲'),
    ],
  })

  await renderInsights({
    current: curr,
    previous: prev,
    month: '2026-05',
    today: '2026-05-12',
    onCategory() {},
  })

  const text = panel().textContent
  assert.match(text, /本月尚在進行中（截至 2026-05-12）/)
  assert.match(text, /本月有 2 筆待分類銀行明細/)
})

test('a prior refund alone cannot trigger a large spending increase', async () => {
  const previous = buildSummary('2025-12', { expenses: [expense('refund', '2025-12-15', -1800, '餐飲')] })
  const current = buildSummary('2026-01', { expenses: [expense('meal', '2026-01-02', 200, '餐飲')] })
  await renderInsights({ current, previous, month: '2026-01', today: '2026-02-10', onCategory() {} })
  assert.ok(categoryRow('餐飲'))
  assert.equal(categoryRow('餐飲').hasAttribute('data-conspicuous'), false)
})
