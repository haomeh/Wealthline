import assert from 'node:assert/strict'
import { before, beforeEach, after, afterEach, test } from 'node:test'
import { createServer } from 'vite'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'

let server, dom, root, createRoot, Cashflow, InvestmentIncome
const originalFetch = globalThis.fetch

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/cashflow' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']) {
    globalThis[key] = dom.window[key]
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ Cashflow } = await server.ssrLoadModule('/src/views/Cashflow.tsx'))
  ;({ InvestmentIncome } = await server.ssrLoadModule('/src/views/InvestmentIncome.tsx'))
})

beforeEach(async () => {
  window.history.replaceState({}, '', '/cashflow')
  const { clearHistoryCache } = await server.ssrLoadModule('/src/priceHistory.ts')
  clearHistoryCache()
  globalThis.fetch = async (url) => {
    const symbol = new URL(url, 'https://test').searchParams.get('symbol')
    if (symbol === 'TWD=X' || symbol?.includes('USD')) {
      return new Response(JSON.stringify({
        symbol,
        currency: 'TWD',
        asTraded: true,
        points: [
          { date: '2026-04-30', close: 30 },
          { date: '2026-05-19', close: 32 },
          { date: '2026-05-31', close: 32 },
        ],
      }))
    }
    return new Response(JSON.stringify({ symbol, currency: 'TWD', asTraded: true, points: [{ date: '2026-05-20', close: 1 }] }))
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

const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const bank = (id, date, amount, classification, extra = {}) => ({
  id,
  accountId: 'hsbc',
  date,
  description: `Row ${id}`,
  currency: 'TWD',
  direction: 'credit',
  amount,
  classification,
  ...extra,
})

const baseData = (overrides = {}) => ({
  expenses: [],
  expenseCategoryRules: [],
  bankCategoryRules: [],
  bankTransactionAccounts: [{ id: 'hsbc', label: 'HSBC', bank: 'HSBC' }],
  bankTransactions: [],
  ...overrides,
})

async function renderCashflow(props = {}) {
  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(
      createElement(Cashflow, {
        data: baseData(),
        onGoExpenses() {},
        onGoBankTransactions() {},
        onImport() {},
        ...props,
      }),
    ),
  )
  await wait(200)
}

const panel = () => document.querySelector('.investment-income-panel')
const categoryNode = (name) => panel()?.querySelector(`[data-investment-income-category="${name}"]`)

test('totals sum classified dividends and interest with FX/date semantics and ignore non-investment or uninferred rows', async () => {
  const realNow = Date.now
  Date.now = () => new Date('2026-05-20T00:00:00Z').getTime()
  try {
    const data = baseData({
      bankTransactions: [
        bank('div-twd', '2026-05-10', 1200, { kind: 'income', category: '股利' }),
        bank('int-usd', '2026-05-15', 10, { kind: 'income', category: '利息' }, { currency: 'USD' }), // 10 * 32 = 320
        bank('div-apr', '2026-04-20', 50, { kind: 'income', category: '股利' }, { currency: 'USD' }), // 50 * 30 = 1500
        bank('salary', '2026-05-05', 50000, { kind: 'income', category: '薪資' }),
        bank('recovery', '2026-05-11', 8000, { kind: 'income', category: '投資回收款' }),
        bank('pending-div', '2026-05-12', 999, { kind: 'pending' }, { description: '疑似配息未分類' }),
        bank('excluded-int', '2026-05-13', 777, { kind: 'excluded', reason: '自有帳戶轉帳' }),
      ],
    })
    await renderCashflow({ data })

    assert.ok(panel(), 'InvestmentIncome panel is visible')
    assert.equal(panel().querySelector('[data-investment-income-total]').textContent, '1,520')
    assert.match(categoryNode('股利').textContent, /1 筆.*1,200/)
    assert.match(categoryNode('利息').textContent, /1 筆.*320/)

    // Switch to year view: April (50 * 30 = 1500) + May (1200 + 320) = 3,020
    window.history.replaceState({}, '', '/cashflow?range=year&year=2026')
    await act(() => window.dispatchEvent(new window.PopStateEvent('popstate')))
    await wait(200)
    assert.equal(panel().querySelector('[data-investment-income-total]').textContent, '3,020')
    assert.match(categoryNode('股利').textContent, /2 筆.*2,700/)
  } finally {
    Date.now = realNow
  }
})

test('respects bankCategoryRules for dividends and interest while leaving unmatched pending out', async () => {
  const realNow = Date.now
  Date.now = () => new Date('2026-05-20T00:00:00Z').getTime()
  try {
    const data = baseData({
      bankCategoryRules: [
        { keyword: '現金股利', target: { kind: 'income', category: '股利' } },
        { keyword: '存款息', target: { kind: 'income', category: '利息' } },
      ],
      bankTransactions: [
        bank('b1', '2026-05-02', 600, undefined, { description: '台積電現金股利' }),
        bank('b2', '2026-05-03', 45, undefined, { description: '活期存款息' }),
        bank('b3', '2026-05-04', 300, undefined, { description: '其他入帳' }),
      ],
    })
    await renderCashflow({ data })

    assert.equal(panel().querySelector('[data-investment-income-total]').textContent, '645')
    assert.match(categoryNode('股利').textContent, /1 筆.*600/)
    assert.match(categoryNode('利息').textContent, /1 筆.*45/)
  } finally {
    Date.now = realNow
  }
})

test('respects reversals: net zero and negative net remain observed rather than missing', async () => {
  const realNow = Date.now
  Date.now = () => new Date('2026-05-20T00:00:00Z').getTime()
  try {
    const data = baseData({
      bankTransactions: [
        bank('d1', '2026-05-02', 1000, { kind: 'income', category: '股利' }),
        bank('d2', '2026-05-03', 1000, { kind: 'income', category: '股利' }, { direction: 'debit' }),
        bank('i1', '2026-05-04', 200, { kind: 'income', category: '利息' }),
        bank('i2', '2026-05-05', 500, { kind: 'income', category: '利息' }, { direction: 'debit' }),
      ],
    })
    await renderCashflow({ data })

    assert.equal(panel().querySelector('[data-investment-income-total]').textContent, '-300')
    assert.match(panel().textContent, /4 筆（含沖回淨額）/)
    assert.match(categoryNode('股利').textContent, /2 筆.*0/)
    assert.match(categoryNode('利息').textContent, /2 筆.*-300/)
    assert.equal(categoryNode('股利').tagName, 'BUTTON')
    assert.equal(categoryNode('利息').tagName, 'BUTTON')
  } finally {
    Date.now = realNow
  }
})

test('distinguishes missing observations, partial categories, FX errors, and ledger errors', async () => {
  const realNow = Date.now
  Date.now = () => new Date('2026-05-20T00:00:00Z').getTime()
  try {
    // 1. Only salary, no dividends or interest -> 無紀錄 (not 0)
    await renderCashflow({
      data: baseData({
        bankTransactions: [bank('s1', '2026-05-01', 40000, { kind: 'income', category: '薪資' })],
      }),
    })
    assert.ok(panel().querySelector('[data-investment-income-empty]'))
    assert.match(panel().textContent, /無紀錄/)
    assert.match(panel().textContent, /僅統計已分類銀行流水，不推算未分類或投資回收款/)
    assert.equal(categoryNode('股利').tagName, 'DIV')
    assert.equal(categoryNode('利息').tagName, 'DIV')
    await act(() => root.unmount())

    // 2. Only 股利 present, 利息 missing
    await renderCashflow({
      data: baseData({
        bankTransactions: [bank('d1', '2026-05-01', 800, { kind: 'income', category: '股利' })],
      }),
    })
    assert.equal(panel().querySelector('[data-investment-income-total]').textContent, '800')
    assert.equal(categoryNode('股利').tagName, 'BUTTON')
    assert.equal(categoryNode('利息').tagName, 'DIV')
    assert.match(categoryNode('利息').textContent, /無紀錄/)
    await act(() => root.unmount())

    // 3. FX error: shows error and observed raw currency without inventing TWD total
    globalThis.fetch = async () => new Response('{}', { status: 502 })
    const { clearHistoryCache } = await server.ssrLoadModule('/src/priceHistory.ts')
    clearHistoryCache()
    await renderCashflow({
      data: baseData({
        bankTransactions: [bank('u1', '2026-05-01', 25, { kind: 'income', category: '股利' }, { currency: 'USD' })],
      }),
    })
    assert.match(panel().textContent, /無法完成 TWD 換算/)
    assert.match(panel().textContent, /USD 股利 25（1 筆）/)
    assert.ok([...panel().querySelectorAll('button')].find((b) => b.textContent === '重試匯率'))
    await act(() => root.unmount())

    // 4. Ledger error
    let retried = 0
    root = createRoot(document.getElementById('root'))
    await act(() =>
      root.render(
        createElement(InvestmentIncome, {
          label: '2026 年 5 月',
          rawGroups: [],
          readiness: 'error',
          ledgerError: '讀取失敗',
          fxLoading: false,
          onRetryLedger: () => retried++,
          onSelectCategory() {},
        }),
      ),
    )
    assert.match(panel().textContent, /明細載入失敗，無法確認股利與利息：讀取失敗/)
    const retryBtn = [...panel().querySelectorAll('button')].find((b) => b.textContent === '重試明細')
    assert.ok(retryBtn)
    await act(() => retryBtn.click())
    assert.equal(retried, 1)
  } finally {
    Date.now = realNow
  }
})

test('clicking dividend or interest navigates to filtered source records and clears card-only filter', async () => {
  const realNow = Date.now
  Date.now = () => new Date('2026-05-20T00:00:00Z').getTime()
  try {
    window.history.replaceState({}, '', '/cashflow?source=card')
    const data = baseData({
      bankTransactions: [
        bank('d1', '2026-05-10', 1200, { kind: 'income', category: '股利' }, { description: '台積電股利' }),
        bank('i1', '2026-05-12', 35, { kind: 'income', category: '利息' }, { description: '銀行利息' }),
        bank('s1', '2026-05-15', 50000, { kind: 'income', category: '薪資' }, { description: '五月薪資' }),
      ],
    })
    await renderCashflow({ data })

    await act(() => categoryNode('股利').click())
    await wait(30)
    assert.match(window.location.search, /metric=income/)
    assert.match(window.location.search, /category=dividends/)
    assert.doesNotMatch(window.location.search, /source=card/)
    const recordsText = document.querySelector('.cashflow-records-tile').textContent
    assert.match(recordsText, /台積電股利/)
    assert.doesNotMatch(recordsText, /銀行利息/)
    assert.doesNotMatch(recordsText, /五月薪資/)

    await act(() => categoryNode('利息').click())
    await wait(30)
    assert.match(window.location.search, /metric=income/)
    assert.match(window.location.search, /category=interest/)
    const nextRecordsText = document.querySelector('.cashflow-records-tile').textContent
    assert.match(nextRecordsText, /銀行利息/)
    assert.doesNotMatch(nextRecordsText, /台積電股利/)
  } finally {
    Date.now = realNow
  }
})
