import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, TradeLedger

const TRADES_CONTRACT_FALLBACK = `
export function parseTradeBook(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid tradeBook')
  const openingQuantity = Number(raw.openingQuantity)
  if (!Number.isFinite(openingQuantity) || openingQuantity < 0) throw new Error('Invalid openingQuantity')
  const openingCost = raw.openingCost === undefined ? undefined : Number(raw.openingCost)
  if (openingQuantity > 0 && (!Number.isFinite(openingCost) || openingCost <= 0)) {
    throw new Error('openingCost required for positive openingQuantity')
  }
  const trades = Array.isArray(raw.trades) ? raw.trades.map((t) => ({
    id: String(t.id),
    date: String(t.date),
    side: t.side === 'sell' ? 'sell' : 'buy',
    quantity: Number(t.quantity),
    price: Number(t.price),
    fee: Number(t.fee ?? 0),
  })) : []
  return { openingQuantity, ...(openingCost !== undefined ? { openingCost } : {}), trades }
}

export function replayTrades(book) {
  let quantity = book.openingQuantity
  let averageCost = quantity > 0 ? book.openingCost : undefined
  let realized = 0
  const sorted = [...book.trades].sort((a, b) => a.date.localeCompare(b.date))
  const rows = []
  for (const trade of sorted) {
    if (trade.side === 'buy') {
      const prevCost = quantity > 0 && averageCost !== undefined ? quantity * averageCost : 0
      const addCost = trade.quantity * trade.price + trade.fee
      quantity += trade.quantity
      averageCost = quantity > 0 ? (prevCost + addCost) / quantity : undefined
      rows.push({ trade, realized: null })
    } else {
      if (trade.quantity > quantity + 1e-9) {
        throw new Error('賣出數量不可大於目前持有數量')
      }
      const unitCost = averageCost ?? 0
      const rowRealized = (trade.price - unitCost) * trade.quantity - trade.fee
      realized += rowRealized
      quantity -= trade.quantity
      if (quantity <= 1e-9) {
        quantity = 0
        averageCost = undefined
      }
      rows.push({ trade, realized: rowRealized })
    }
  }
  return { quantity, ...(averageCost !== undefined ? { averageCost } : {}), realized, rows }
}
`

const tradesFallbackPlugin = () => {
  const tradesPath = path.resolve(process.cwd(), 'src/trades.ts')
  const virtualId = '\0virtual:trades-contract'
  return {
    name: 'trades-contract-fallback',
    resolveId(source) {
      if ((source === '../trades' || source === '/src/trades.ts') && !fs.existsSync(tradesPath)) {
        return virtualId
      }
      return null
    },
    load(id) {
      if (id === virtualId) return TRADES_CONTRACT_FALLBACK
      return null
    },
  }
}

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
    'FocusEvent',
  ]) {
    globalThis[key] = dom.window[key]
  }
  window.scrollTo = () => {}
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({
    configFile: false,
    envDir: false,
    plugins: [tradesFallbackPlugin()],
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  ;({ TradeLedger } = await server.ssrLoadModule('/src/views/TradeLedger.tsx'))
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

const renderLedger = async (holdings, onChangePosition = () => {}) => {
  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(createElement(TradeLedger, { holdings, onChangePosition })),
  )
  await flush()
}

const panel = () => document.querySelector('section.trade-ledger[aria-label="投資交易"]')

const setInputValue = async (input, value) => {
  const proto =
    input instanceof dom.window.HTMLSelectElement
      ? dom.window.HTMLSelectElement.prototype
      : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  await act(() => {
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
}

const submitForm = async () => {
  const form = panel().querySelector('form.trade-ledger-form')
  await act(() => {
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
  })
  await flush()
}

const localDateOffset = (days) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

test('empty holdings shows guidance without trade form', async () => {
  await renderLedger([])
  const el = panel()
  assert.ok(el)
  assert.match(el.textContent, /尚無持有標的/)
  assert.equal(el.querySelector('form.trade-ledger-form'), null)
})

test('requires existing averageCost before recording trades on positive holding', async () => {
  const holdings = [
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'VT', name: 'Total World', quantity: 10, price: 115 },
  ]
  let changed = 0
  await renderLedger(holdings, () => {
    changed++
  })

  const el = panel()
  assert.match(el.textContent, /尚未設定平均單位成本/)
  assert.match(el.textContent, /不會自動變動帳戶現金餘額/)
  const submitBtn = el.querySelector('button[type="submit"]')
  assert.equal(submitBtn.disabled, true)
  assert.equal(changed, 0)
})

test('holding picker switches symbols and shows native currency and default zero fee', async () => {
  const holdings = [
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'VT', quantity: 10, price: 115, averageCost: 100 },
    { id: 'h2', type: 'holding', currency: 'TWD', symbol: '0050.TW', quantity: 1000, price: 180, averageCost: 150 },
  ]
  await renderLedger(holdings)

  const el = panel()
  const picker = el.querySelector('select[aria-label="選擇標的"]')
  assert.ok(picker)
  assert.equal(el.querySelector('input[aria-label="手續費 (USD)"]').value, '0')
  assert.match(el.textContent, /期初基準：數量 10/)
  assert.match(el.textContent, /100\.00 USD/)

  await setInputValue(picker, 'h2')
  assert.ok(el.querySelector('input[aria-label="手續費 (TWD)"]'))
  assert.match(el.textContent, /期初基準：數量 1,000/)
  assert.match(el.textContent, /150 TWD/)
})

test('rejects future trade dates without calling onChangePosition', async () => {
  const holdings = [
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'VT', quantity: 10, price: 115, averageCost: 100 },
  ]
  let calls = 0
  await renderLedger(holdings, () => {
    calls++
  })

  const el = panel()
  await setInputValue(el.querySelector('input[aria-label="交易日期"]'), localDateOffset(2))
  await setInputValue(el.querySelector('input[aria-label="交易數量"]'), '5')
  await setInputValue(el.querySelector('input[aria-label="成交單價 (USD)"]'), '110')
  await submitForm()

  assert.equal(calls, 0)
  const err = el.querySelector('[role="alert"]')
  assert.ok(err)
  assert.match(err.textContent, /不可晚於今天/)
})

test('records buy and sell trades, replays averageCost and realized gains, and deletes last trade restoring opening', async () => {
  let current = {
    id: 'h1',
    type: 'holding',
    currency: 'USD',
    symbol: 'VT',
    quantity: 10,
    price: 120,
    averageCost: 100,
  }
  const updates = []
  const onChange = (next) => {
    current = next
    updates.push(next)
  }

  await renderLedger([current], onChange)
  const el = panel()

  // 1. Buy 10 @ 120, fee 0 -> qty 20, avgCost 110
  await setInputValue(el.querySelector('input[aria-label="交易日期"]'), localDateOffset(0))
  await setInputValue(el.querySelector('input[aria-label="交易數量"]'), '10')
  await setInputValue(el.querySelector('input[aria-label="成交單價 (USD)"]'), '120')
  await submitForm()

  assert.equal(updates.length, 1)
  assert.equal(current.quantity, 20)
  assert.equal(current.averageCost, 110)
  assert.equal(current.tradeBook.openingQuantity, 10)
  assert.equal(current.tradeBook.openingCost, 100)
  assert.equal(current.tradeBook.trades.length, 1)

  // Re-render with updated position
  await act(() => root.render(createElement(TradeLedger, { holdings: [current], onChangePosition: onChange })))
  await flush()

  // 2. Sell 5 @ 130, fee 5 -> realized = (130 - 110) * 5 - 5 = 95, qty = 15
  await setInputValue(el.querySelector('select[aria-label="交易方向"]'), 'sell')
  await setInputValue(el.querySelector('input[aria-label="交易數量"]'), '5')
  await setInputValue(el.querySelector('input[aria-label="成交單價 (USD)"]'), '130')
  await setInputValue(el.querySelector('input[aria-label="手續費 (USD)"]'), '5')
  await submitForm()

  assert.equal(updates.length, 2)
  assert.equal(current.quantity, 15)
  assert.equal(current.tradeBook.trades.length, 2)

  await act(() => root.render(createElement(TradeLedger, { holdings: [current], onChangePosition: onChange })))
  await flush()
  assert.match(el.textContent, /\+95\.00 USD/)

  // 3. Delete sell trade with confirmation -> back to 1 trade, qty 20, realized 0
  const sellDeleteBtn = el.querySelectorAll('button.trade-ledger-delete')[1]
  await act(() => sellDeleteBtn.click())
  const confirmSellBtn = el.querySelector('button.trade-ledger-confirm-btn')
  assert.ok(confirmSellBtn)
  await act(() => confirmSellBtn.click())

  assert.equal(updates.length, 3)
  assert.equal(current.quantity, 20)
  assert.equal(current.averageCost, 110)
  assert.equal(current.tradeBook.trades.length, 1)

  await act(() => root.render(createElement(TradeLedger, { holdings: [current], onChangePosition: onChange })))
  await flush()

  // 4. Delete last trade with confirmation -> restores opening (10, 100) and removes tradeBook
  const lastDeleteBtn = el.querySelector('button.trade-ledger-delete')
  await act(() => lastDeleteBtn.click())
  await act(() => el.querySelector('button.trade-ledger-confirm-btn').click())

  assert.equal(updates.length, 4)
  assert.equal(current.quantity, 10)
  assert.equal(current.averageCost, 100)
  assert.equal('tradeBook' in current, false)
})
