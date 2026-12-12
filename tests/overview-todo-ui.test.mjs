import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, Overview, model, cashflow

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'KeyboardEvent']) globalThis[key] = dom.window[key]
  window.scrollTo = () => {}
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ Overview } = await server.ssrLoadModule('/src/views/Overview.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
  cashflow = await server.ssrLoadModule('/src/cashflow.ts')
})

beforeEach(() => {
  globalThis.fetch = async () => new Response(JSON.stringify({ currency: 'TWD', asTraded: true, points: [{ date: '2026-01-24', close: 32 }] }))
})

afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const flush = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 2)))
}

const renderOverview = async (props) => {
  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(Overview, {
    onGoRates() {},
    onNewAccount() {},
    onImport() {},
    onOpenAccount() {},
    ...props,
  })))
  await flush()
}

const todoSection = () => document.querySelector('[aria-label="財務待辦"]')
const click = async (node) => { assert.ok(node); await act(() => node.click()); await flush() }
const button = (text) => [...todoSection().querySelectorAll('button')].find((b) => b.textContent.includes(text))

const baseData = () => ({
  ...model.emptyData(),
  accounts: [{ id: 'a1', name: 'Main', category: '銀行', currency: 'TWD', balance: 1000, positions: [] }],
})

test('shows separate bank and card unclassified counts, hides zero items, and navigates to each list', async () => {
  let bankClicks = 0
  let cardClicks = 0
  const both = {
    ...baseData(),
    bankTransactions: [
      { id: 'b1', accountId: 'acct', date: '2026-01-10', description: 'Transfer', currency: 'TWD', direction: 'debit', amount: 100, classification: { kind: 'pending' } },
      { id: 'b2', accountId: 'acct', date: '2026-01-11', description: 'Salary', currency: 'TWD', direction: 'credit', amount: 500, classification: { kind: 'income', category: '薪資' } },
    ],
    expenses: [
      { id: 'c1', date: '2026-01-12', description: 'Unknown 1', card: 'Card', currency: 'TWD', amount: 200 },
      { id: 'c2', date: '2026-01-13', description: 'Unknown 2', card: 'Card', currency: 'TWD', amount: 300 },
    ],
  }
  await renderOverview({
    data: both,
    cashflowReadiness: 'ready',
    onGoBankTransactions: () => { bankClicks++ },
    onGoExpenses: () => { cardClicks++ },
  })
  const panel = todoSection()
  assert.match(panel.textContent, /待處理\s*3\s*筆/)
  assert.match(panel.textContent, /銀行流水未分類\s*1\s*筆/)
  assert.match(panel.textContent, /信用卡消費未分類\s*2\s*筆/)
  const cashflowEl = document.querySelector('.cashflow-summary')
  assert.ok(cashflowEl)
  assert.ok(cashflowEl.compareDocumentPosition(panel) & 4, 'todo panel should appear after cashflow summary')
  const bankBtn = button('前往銀行流水')
  const cardBtn = button('前往信用卡消費')
  assert.equal(bankBtn.tagName, 'BUTTON')
  assert.equal(bankBtn.getAttribute('type'), 'button')
  assert.ok(bankBtn.classList.contains('todo-row'))
  assert.match(bankBtn.textContent, /銀行流水未分類/)
  assert.ok(bankBtn.querySelector('.todo-count-badge'))
  assert.equal(cardBtn.tagName, 'BUTTON')
  assert.equal(cardBtn.getAttribute('type'), 'button')
  assert.ok(cardBtn.classList.contains('todo-row'))
  assert.match(cardBtn.textContent, /信用卡消費未分類/)
  assert.ok(cardBtn.querySelector('.todo-count-badge'))
  await click(bankBtn)
  await click(cardBtn)
  assert.equal(bankClicks, 1)
  assert.equal(cardClicks, 1)

  await act(() => root.unmount())
  root = null

  // Hide zero bank item when only card is unclassified
  await renderOverview({
    data: { ...both, bankTransactions: [both.bankTransactions[1]] },
    cashflowReadiness: 'ready',
    onGoBankTransactions: () => { bankClicks++ },
    onGoExpenses: () => { cardClicks++ },
  })
  assert.doesNotMatch(todoSection().textContent, /銀行流水未分類/)
  assert.match(todoSection().textContent, /信用卡消費未分類\s*2\s*筆/)
  assert.equal(button('前往銀行流水'), undefined)
})

test('shows empty state only when ready and all counts are zero', async () => {
  await renderOverview({
    data: baseData(),
    cashflowReadiness: 'ready',
  })
  const text = todoSection().textContent
  assert.match(text, /已全數分類/)
  assert.match(text, /目前沒有待辦項目/)
  assert.doesNotMatch(text, /銀行流水未分類|信用卡消費未分類/)
})

test('never claims complete when ledger data is loading, errored, or partially missing', async () => {
  await renderOverview({
    data: baseData(),
    cashflowReadiness: 'loading',
  })
  assert.match(todoSection().textContent, /載入中/)
  assert.match(todoSection().textContent, /明細載入中，未分類筆數待確認/)
  assert.doesNotMatch(todoSection().textContent, /目前沒有待辦項目/)

  await act(() => root.unmount())
  root = null

  await renderOverview({
    data: baseData(),
    cashflowReadiness: 'error',
  })
  assert.match(todoSection().textContent, /載入失敗/)
  assert.match(todoSection().textContent, /明細載入失敗，無法確認未分類筆數/)
  assert.doesNotMatch(todoSection().textContent, /目前沒有待辦項目/)

  await act(() => root.unmount())
  root = null

  const months = cashflow.cashflowMonths({
    bankTransactions: [{ id: 'b1', accountId: 'acct', date: '2026-01-10', description: 'Pending', currency: 'TWD', direction: 'debit', amount: 100, classification: { kind: 'pending' } }],
  })
  await renderOverview({
    data: baseData(),
    cashflowMonths: months,
    cashflowReadiness: 'not-loaded',
    onGoBankTransactions() {},
  })
  const partialText = todoSection().textContent
  assert.match(partialText, /待確認/)
  assert.match(partialText, /銀行流水未分類\s*1\s*筆/)
  assert.match(partialText, /明細尚未載入，未分類筆數待確認/)
  assert.doesNotMatch(partialText, /目前沒有待辦項目/)
})
