import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, AccountDetail, model

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent']) {
    globalThis[key] = dom.window[key]
  }
  window.scrollTo = () => {}
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ AccountDetail } = await server.ssrLoadModule('/src/views/AccountDetail.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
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

const makeInvestmentData = (positions) => {
  const d = model.emptyData()
  d.fxRates = { USD: 32 }
  d.accounts = [
    {
      id: 'inv-1',
      name: '美股券商',
      kind: 'investment',
      country: 'US',
      category: '海外股票 (美股)',
      positions,
    },
  ]
  return d
}

const renderAccountDetail = async (account, data, onChange = () => {}) => {
  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(
      createElement(AccountDetail, {
        data,
        account,
        onChange,
        onEdit: () => {},
        onBack: () => {},
        onRefreshPrices: async () => {},
        priceError: '',
      }),
    ),
  )
  await flush()
}

const perfPanel = () => document.querySelector('section.holding-perf[aria-label="投資績效"]')

const setInputValue = async (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  await act(() => {
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

test('investment account shows visible performance panel with original-currency gain and TWD summary', async () => {
  const data = makeInvestmentData([
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'VT', name: 'Vanguard Total World', quantity: 10, price: 115, averageCost: 100 },
    { id: 'h2', type: 'holding', currency: 'TWD', symbol: '0050.TW', quantity: 1000, price: 180 },
  ])
  await renderAccountDetail(data.accounts[0], data)

  const panel = perfPanel()
  assert.ok(panel, 'performance panel should be visible for investment account')
  assert.match(panel.textContent, /手動調整數量後需更新平均成本/)
  assert.match(panel.textContent, /1 \/ 2 檔已設定成本/)
  assert.match(panel.textContent, /僅計入 1 \/ 2 檔/)
  assert.match(panel.textContent, /按目前匯率折算/)
  assert.match(panel.textContent, /NT\$ 32,000/)
  assert.match(panel.textContent, /NT\$ 36,800/)
  assert.match(panel.textContent, /NT\$ \+4,800/)
  assert.match(panel.textContent, /\+15\.00%/)
  assert.match(panel.textContent, /\+150\.00 USD/)
  assert.match(panel.textContent, /尚未設定成本/)

  const vtInput = panel.querySelector('input[aria-label="VT 平均單位成本 (USD)"]')
  assert.ok(vtInput)
  assert.equal(vtInput.value, '100')
  assert.ok(panel.querySelector('button[aria-label="清除 VT 平均成本"]'))
  assert.equal(panel.querySelector('button[aria-label="清除 0050 平均成本"]'), null)
})

test('bank account without holdings does not render performance panel, empty investment account shows empty guidance', async () => {
  const bankData = model.emptyData()
  bankData.accounts = [
    { id: 'b1', name: '活存', kind: 'bank', country: 'TW', category: '現金與外幣活存', positions: [{ id: 'c1', type: 'cash', currency: 'TWD', symbol: '', quantity: 5000, price: 1 }] },
  ]
  await renderAccountDetail(bankData.accounts[0], bankData)
  assert.equal(perfPanel(), null)

  await act(() => root.unmount())
  root = null

  const emptyInv = makeInvestmentData([])
  await renderAccountDetail(emptyInv.accounts[0], emptyInv)
  const panel = perfPanel()
  assert.ok(panel)
  assert.match(panel.textContent, /尚無持有標的/)
})

test('valid positive cost edit commits through onChange and explicit clear removes averageCost', async () => {
  let latestAccount = null
  const data = makeInvestmentData([
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 5, price: 220 },
  ])
  const handleChange = async (next) => {
    latestAccount = next
    data.accounts = [next]
    await act(() =>
      root.render(
        createElement(AccountDetail, {
          data,
          account: next,
          onChange: handleChange,
          onEdit: () => {},
          onBack: () => {},
          onRefreshPrices: async () => {},
          priceError: '',
        }),
      ),
    )
  }

  await renderAccountDetail(data.accounts[0], data, handleChange)
  const input = perfPanel().querySelector('input[aria-label="AAPL 平均單位成本 (USD)"]')
  await setInputValue(input, '180.5')
  await act(() => {
    input.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
  })
  await flush()

  assert.ok(latestAccount)
  assert.equal(latestAccount.positions[0].averageCost, 180.5)
  assert.match(perfPanel().textContent, /\+197\.50 USD/)
  assert.match(perfPanel().textContent, /\+21\.88%/)

  const clearBtn = perfPanel().querySelector('button[aria-label="清除 AAPL 平均成本"]')
  assert.ok(clearBtn)
  await act(() => clearBtn.click())
  await flush()

  assert.equal(latestAccount.positions[0].averageCost, undefined)
  assert.equal('averageCost' in latestAccount.positions[0], false)
  assert.equal(perfPanel().querySelector('button[aria-label="清除 AAPL 平均成本"]'), null)
  assert.match(perfPanel().textContent, /尚未設定成本/)
})

test('validation rejects zero, negative, non-numeric, and blanking existing cost without clear button', async () => {
  let changes = 0
  const data = makeInvestmentData([
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'NVDA', quantity: 4, price: 130, averageCost: 110 },
  ])
  await renderAccountDetail(data.accounts[0], data, () => { changes++ })

  const input = perfPanel().querySelector('input[aria-label="NVDA 平均單位成本 (USD)"]')

  for (const bad of ['0', '-25', 'abc', '12,34', '0xff']) {
    await setInputValue(input, bad)
    await act(() => {
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()
    assert.equal(changes, 0, `should not commit invalid value "${bad}"`)
    assert.equal(input.getAttribute('aria-invalid'), 'true')
    assert.match(perfPanel().querySelector('[role="alert"]').textContent, /大於 0/)
  }

  // Blanking an existing cost without using the explicit clear button is rejected.
  await setInputValue(input, '')
  await act(() => {
    input.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
  })
  await flush()
  assert.equal(changes, 0)
  assert.match(perfPanel().querySelector('[role="alert"]').textContent, /清除/)

  // Escape restores original value and clears the error.
  await act(() => {
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await flush()
  assert.equal(perfPanel().querySelector('[role="alert"]'), null)
  assert.equal(input.value, '110')
})

test('missing quote never becomes zero market value and focusing a precise cost does not change it', async () => {
  const data = makeInvestmentData([
    { id: 'h1', type: 'holding', currency: 'USD', symbol: 'VT', quantity: 10, price: 0, averageCost: 10.12345678 },
  ])
  let edits = 0
  await renderAccountDetail(data.accounts[0], data, () => edits++)
  const input = perfPanel().querySelector('input')
  assert.equal(input.value, '10.12345678')
  await act(() => input.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })))
  assert.equal(edits, 0)
  assert.match(perfPanel().textContent, /尚無報價/)
  assert.doesNotMatch(perfPanel().textContent, /0\.00 USD|-100%/)
})

test('shows missing FX note when a holding with cost lacks an exchange rate', async () => {
  const data = makeInvestmentData([
    { id: 'h1', type: 'holding', currency: 'SGD', symbol: 'D05.SI', quantity: 10, price: 40, averageCost: 35 },
  ])
  await renderAccountDetail(data.accounts[0], data)
  assert.match(perfPanel().textContent, /尚未設定匯率/)
})
