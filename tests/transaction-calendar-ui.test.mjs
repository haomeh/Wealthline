import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, BankTransactions, Expenses, model

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'localStorage',
  ]) {
    globalThis[key] = dom.window[key]
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
  window.scrollTo = () => {}
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({
    cacheDir: 'node_modules/.vite-tx-cal-ui',
    configFile: false,
    envDir: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  ;({ BankTransactions } = await server.ssrLoadModule('/src/views/BankTransactions.tsx'))
  ;({ Expenses } = await server.ssrLoadModule('/src/views/Expenses.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
})

afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
  localStorage.clear()
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const flush = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 2)))
}

const clickButton = async (matcher) => {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    typeof matcher === 'string' ? b.textContent?.trim() === matcher : matcher.test(b.textContent ?? ''),
  )
  assert.ok(btn, `Expected button matching ${matcher}`)
  await act(() => btn.click())
  await flush()
}

const clickAria = async (label) => {
  const el = document.querySelector(`[aria-label="${label}"]`)
  assert.ok(el, `Expected element with aria-label="${label}"`)
  await act(() => el.click())
  await flush()
}

const setControlValue = async (ariaLabel, value) => {
  const el = document.querySelector(`[aria-label="${ariaLabel}"]`)
  assert.ok(el, `Expected control with aria-label="${ariaLabel}"`)
  const proto = el.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype
  await act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
  await flush()
}

test('BankTransactions defaults to calendar at latest month, collapses secondary tools, and supports drill-down, cross-year nav, multi-currency, and pending counts', async () => {
  const data = {
    ...model.emptyData(),
    version: 13,
    bankTransactionAccounts: [{ id: 'acc-1', label: '台新活存', bank: '台新銀行' }],
    bankTransactions: [
      { id: 'b1', accountId: 'acc-1', date: '2026-01-10', description: '薪資入帳', currency: 'TWD', direction: 'credit', amount: 50000, classification: { kind: 'income', category: '薪資' } },
      { id: 'b2', accountId: 'acc-1', date: '2026-01-10', description: '未知扣款', currency: 'TWD', direction: 'debit', amount: 1200 },
      { id: 'b3', accountId: 'acc-1', date: '2026-01-15', description: 'USD Deposit', currency: 'USD', direction: 'credit', amount: 100.5, classification: { kind: 'income', category: '利息' } },
      { id: 'b4', accountId: 'acc-1', date: '2025-12-20', description: '年底支出', currency: 'TWD', direction: 'debit', amount: 3000, classification: { kind: 'expense', category: '購物' } },
    ],
  }

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(BankTransactions, { data, onChange: () => {}, busy: false })))
  await flush()

  // Default is calendar view at latest transaction month 2026-01, with import reachable and secondary tools collapsed
  assert.ok(document.querySelector('.tx-cal'))
  assert.equal(document.querySelector('.bank-records'), null)
  assert.ok([...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === '匯入銀行帳單'))
  const disclosure = document.querySelector('.bank-settings .tx-cal-disclosure')
  assert.ok(disclosure)
  assert.equal(disclosure.open, false)
  assert.ok(document.querySelector('[aria-label="流水幣別篩選"]'))

  // TWD and USD totals are kept separate
  const totalsText = document.querySelector('.tx-cal-totals').textContent
  assert.match(totalsText, /TWD\+50,000/)
  assert.match(totalsText, /TWD−1,200/)
  assert.match(totalsText, /TWD\+48,800/)
  assert.match(totalsText, /USD\+100\.50/)
  assert.match(document.querySelector('.tx-cal-legend').textContent, /待分類 1 筆/)
  assert.match(document.querySelector('.tx-cal-legend').textContent, /共 3 筆/)

  // Drill into day 10 details
  await clickAria('2026 年 1 月 10 日，2 筆，待分類 1 筆')
  const detail = document.querySelector('.tx-cal-detail')
  assert.ok(detail)
  assert.match(detail.textContent, /2026 \/ 1 \/ 10 · 2 筆/)
  assert.match(detail.textContent, /薪資入帳/)
  assert.match(detail.textContent, /未知扣款/)
  assert.match(detail.textContent, /待分類/)

  // Close day details
  await clickButton('收合 ×')
  assert.equal(document.querySelector('.tx-cal-detail'), null)

  // Cross-year navigation: 2026-01 -> 上一期 -> 2025-12
  await clickAria('上一期')
  assert.match(document.querySelector('.tx-cal-crumb').textContent, /2025 年.*12 月/)
  assert.match(document.querySelector('.tx-cal-totals').textContent, /TWD−3,000/)

  // Drill up to 2025 months -> years
  await clickButton('2025 年')
  assert.equal(document.querySelectorAll('.tx-cal-cell').length, 12)
  await clickButton('歷年')
  const yearsText = document.querySelector('.tx-cal-grid.years').textContent
  assert.match(yearsText, /2026 年/)
  assert.match(yearsText, /2025 年/)

  // Filter by currency USD while in calendar mode
  await setControlValue('流水幣別篩選', 'USD')
  assert.match(document.querySelector('.tx-cal-legend').textContent, /共 1 筆/)
  assert.equal(document.querySelector('.tx-cal-totals').textContent.includes('TWD'), false)
})

test('BankTransactions calendar distinguishes unloaded months vs empty months', async () => {
  const loadedMonthsCalls = []
  const data = {
    ...model.emptyData(),
    version: 13,
    bankTransactionAccounts: [{ id: 'acc-1', label: '主帳戶', bank: '玉山銀行' }],
    bankTransactions: [
      { id: 'b1', accountId: 'acc-1', date: '2026-05-02', description: '五月入帳', currency: 'TWD', direction: 'credit', amount: 8000, classification: { kind: 'income', category: '薪資' } },
    ],
  }
  const ledger = {
    next: 'ledger-2026-Q1',
    from: '2026-04',
    earlier: { rows: 2, pending: 1 },
    months: ['2026-02'],
    onLoadEarlier: () => {},
    onLoadAll: () => {},
    onLoadMonth: (m) => loadedMonthsCalls.push(m),
  }

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(BankTransactions, { data, onChange: () => {}, busy: false, ledger })))
  await flush()

  await clickButton('2026 年')

  // 2026-02 is unloaded; 2026-01 is genuinely empty
  const febCell = document.querySelector('[aria-label^="2026 年 2 月"]')
  const janCell = document.querySelector('[aria-label^="2026 年 1 月"]')
  assert.match(febCell.textContent, /未載入/)
  assert.match(janCell.textContent, /無紀錄/)

  // Years view marks 2026 as partial
  await clickButton('歷年')
  assert.match(document.querySelector('[aria-label^="2026 年"]').textContent, /部分/)
  assert.match(document.querySelector('.tx-cal-legend').textContent, /部分未載入/)

  // Clicking unloaded month triggers onLoadMonth and suppresses empty day grid, zero counts and totals
  await act(() => document.querySelector('[aria-label^="2026 年"]').click())
  await flush()
  await act(() => document.querySelector('[aria-label^="2026 年 2 月"]').click())
  await flush()
  assert.deepEqual(loadedMonthsCalls, ['2026-02'])
  assert.equal(document.querySelector('.tx-cal-grid'), null)
  assert.equal(document.querySelector('.tx-cal-totals'), null)
  assert.equal(document.querySelector('.tx-cal-legend'), null)
  assert.match(document.querySelector('.tx-cal-detail').textContent, /2026 年 2 月尚未載入/)
})

test('Expenses defaults to calendar, collapses secondary tools, and separates card purchase, refund, transfer, and pending', async () => {
  const data = {
    ...model.emptyData(),
    version: 13,
    expenses: [
      { id: 'e1', date: '2026-06-10', description: 'Starbucks', amount: 150, currency: 'TWD', card: '台新卡' },
      { id: 'e2', date: '2026-06-10', description: 'Unclassified Shop', amount: 500, currency: 'TWD', card: '台新卡' },
      { id: 'e3', date: '2026-06-12', description: 'Store Refund', amount: -200, currency: 'TWD', card: '台新卡', category: '購物' },
      { id: 'e4', date: '2026-06-12', description: '信用卡繳款', amount: -1000, currency: 'TWD', card: '台新卡', category: '帳戶移轉' },
    ],
  }

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(Expenses, { data, onChange: () => {}, busy: false })))
  await flush()

  // Default is calendar view, import reachable, secondary tools collapsed
  assert.ok(document.querySelector('.tx-cal'))
  assert.equal(document.querySelector('.expense-records'), null)
  assert.ok([...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === '匯入信用卡帳單'))
  assert.equal(document.querySelector('.expenses-page .tx-cal-disclosure').open, false)

  // Purchase = 650, Refund = 200, Net spending = 450 (transfer 1000 excluded from totals, included in 4 筆)
  const totalsText = document.querySelector('.tx-cal-totals').textContent
  assert.match(totalsText, /退款.*TWD\+200/)
  assert.match(totalsText, /消費.*TWD−650/)
  assert.match(totalsText, /淨消費.*TWD450/)
  assert.match(document.querySelector('.tx-cal-legend').textContent, /待分類 1 筆/)
  assert.match(document.querySelector('.tx-cal-legend').textContent, /共 4 筆/)

  // Search temporarily shows list, then clearing search restores calendar
  await setControlValue('搜尋信用卡消費', 'Starbucks')
  assert.ok(document.querySelector('.expense-records'))
  assert.equal(document.querySelector('.tx-cal'), null)
  await setControlValue('搜尋信用卡消費', '')
  assert.ok(document.querySelector('.tx-cal'))
  assert.equal(document.querySelector('.expense-records'), null)
})

test('explicit list/calendar preference persists per page independently and record deep links still open editor', async () => {
  const data = {
    ...model.emptyData(),
    version: 13,
    bankTransactionAccounts: [{ id: 'acc-1', label: '台新活存', bank: '台新銀行' }],
    bankTransactions: [
      { id: 'b1', accountId: 'acc-1', date: '2026-01-10', description: '薪資入帳', currency: 'TWD', direction: 'credit', amount: 50000, classification: { kind: 'income', category: '薪資' } },
    ],
    expenses: [
      { id: 'e1', date: '2026-06-10', description: 'Starbucks', amount: 150, currency: 'TWD', card: '台新卡' },
    ],
  }

  // Switch BankTransactions to explicit list, remount both pages: Bank remembers list, Expenses stays calendar
  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(BankTransactions, { data, onChange: () => {}, busy: false })))
  await flush()
  await clickButton('清單')
  assert.ok(document.querySelector('.bank-records'))
  await act(() => root.unmount())

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(BankTransactions, { data, onChange: () => {}, busy: false })))
  await flush()
  assert.ok(document.querySelector('.bank-records'))
  assert.equal(document.querySelector('.tx-cal'), null)
  await act(() => root.unmount())

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(Expenses, { data, onChange: () => {}, busy: false })))
  await flush()
  assert.ok(document.querySelector('.tx-cal'))
  assert.equal(document.querySelector('.expense-records'), null)
  await act(() => root.unmount())

  // Record deep link opens editor immediately
  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(BankTransactions, { data, onChange: () => {}, busy: false, recordId: 'b1' })))
  await flush()
  assert.ok(document.querySelector('[aria-label="流水摘要"]'))
  await act(() => root.unmount())

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(Expenses, { data, onChange: () => {}, busy: false, recordId: 'e1' })))
  await flush()
  assert.match(document.body.textContent, /編輯消費明細/)
  assert.ok([...document.querySelectorAll('input')].some((el) => el.value === 'Starbucks'))
})
