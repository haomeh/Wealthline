import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, ReturnPanel

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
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
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  ;({ ReturnPanel } = await server.ssrLoadModule('/src/views/ReturnPanel.tsx'))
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

const renderPanel = async (position, today = '2026-12-12', onChangePosition = () => {}) => {
  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(createElement(ReturnPanel, { position, today, onChangePosition })),
  )
  await flush()
}

const panel = () => document.querySelector('section.return-panel')

const setInputValue = async (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  await act(() => {
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
}

const click = async (el) => {
  await act(() => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await flush()
}

const submitForm = async (form) => {
  await act(() => {
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
  })
  await flush()
}

const basePosition = (overrides = {}) => ({
  id: 'pos-vt',
  type: 'holding',
  currency: 'USD',
  symbol: 'VT',
  name: 'Vanguard Total World',
  quantity: 10,
  price: 120,
  returnInputs: {
    opening: { date: '2025-12-12', price: 100 },
    dividends: [{ id: 'div-1', date: '2026-06-15', amount: 25, price: 110 }],
  },
  ...overrides,
})

test('renders compact per-symbol metrics, Traditional Chinese explanation, and collapsed accessible editor', async () => {
  await renderPanel(basePosition(), '2026-12-12')
  const el = panel()
  assert.ok(el)
  assert.match(el.textContent, /VT/)
  assert.match(el.textContent, /USD/)
  assert.match(el.textContent, /起算 2025-12-12/)
  assert.match(el.textContent, /總損益為原幣金額/)
  assert.match(el.textContent, /TWR.*累計報酬/)
  assert.match(el.textContent, /XIRR.*年化報酬/)
  assert.match(el.textContent, /期末以目前市價估值/)
  assert.match(el.textContent, /\+225\.00 USD/)

  const toggle = el.querySelector('button.return-panel-toggle')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  const controlsId = toggle.getAttribute('aria-controls')
  assert.ok(controlsId)
  assert.equal(document.getElementById(controlsId), null)

  await click(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const editor = document.getElementById(controlsId)
  assert.ok(editor)
  assert.equal(editor.getAttribute('role'), 'region')
  assert.match(el.textContent, /僅供報酬分析，不影響帳戶餘額或銀行現金流，避免重複計算/)
})

test('saves and clears opening date/price while preserving existing dividends and position fields', async () => {
  let latest = basePosition({ returnInputs: { dividends: [{ id: 'div-1', date: '2026-06-15', amount: 25 }] } })
  const onChange = (next) => {
    latest = next
  }
  await renderPanel(latest, '2026-12-12', onChange)
  await click(panel().querySelector('button.return-panel-toggle'))

  const openingForm = panel().querySelector('form.return-panel-opening-form')
  const [dateInput, priceInput] = openingForm.querySelectorAll('input')
  await setInputValue(dateInput, '2026-01-05')
  await setInputValue(priceInput, '105.5')
  await submitForm(openingForm)

  assert.deepEqual(latest.returnInputs.opening, { date: '2026-01-05', price: 105.5 })
  assert.equal(latest.returnInputs.dividends.length, 1)
  assert.equal(latest.returnInputs.dividends[0].id, 'div-1')
  assert.equal(latest.symbol, 'VT')

  await act(() => {
    root.render(createElement(ReturnPanel, { position: latest, today: '2026-12-12', onChangePosition: onChange }))
  })
  await flush()

  const clearBtn = panel().querySelector('button.return-panel-clear')
  assert.equal(clearBtn.disabled, false)
  await click(clearBtn)

  assert.equal(latest.returnInputs.opening, undefined)
  assert.equal(latest.returnInputs.dividends.length, 1)
})

test('rejects future dates, invalid calendar dates, and non-positive values without losing draft input', async () => {
  let calls = 0
  await renderPanel(basePosition(), '2026-12-12', () => {
    calls++
  })
  await click(panel().querySelector('button.return-panel-toggle'))

  const openingForm = panel().querySelector('form.return-panel-opening-form')
  const [openDate, openPrice] = openingForm.querySelectorAll('input')
  await setInputValue(openDate, '2026-12-13')
  await setInputValue(openPrice, '100')
  await submitForm(openingForm)

  assert.equal(calls, 0)
  assert.equal(openDate.value, '2026-12-13')
  assert.equal(openDate.getAttribute('aria-invalid'), 'true')
  assert.match(panel().textContent, /期初日期不可晚於今天/)

  await setInputValue(openDate, '2026-02-30')
  await submitForm(openingForm)
  assert.equal(calls, 0)
  assert.match(panel().textContent, /請輸入有效的期初日期/)

  const divForm = panel().querySelector('form.return-panel-dividend-form')
  const [divDate, divAmount, divPrice] = divForm.querySelectorAll('input')
  await setInputValue(divDate, '2026-12-20')
  await setInputValue(divAmount, '50')
  await submitForm(divForm)

  assert.equal(calls, 0)
  assert.equal(divDate.value, '2026-12-20')
  assert.match(panel().textContent, /股息日期不可晚於今天/)

  await setInputValue(divDate, '2026-12-01')
  await setInputValue(divAmount, '50')
  await setInputValue(divPrice, '0')
  await submitForm(divForm)

  assert.equal(calls, 0)
  assert.equal(divAmount.value, '50')
  assert.equal(divPrice.value, '0')
  assert.match(panel().textContent, /股息再投資價格必須為大於 0 的數字/)
})

test('adds and removes dated net cash dividends while preserving opening', async () => {
  let latest = basePosition({
    returnInputs: {
      opening: { date: '2026-01-02', price: 100 },
      dividends: [],
    },
  })
  const onChange = (next) => {
    latest = next
  }
  await renderPanel(latest, '2026-12-12', onChange)
  await click(panel().querySelector('button.return-panel-toggle'))

  const divForm = panel().querySelector('form.return-panel-dividend-form')
  const [divDate, divAmount, divPrice] = divForm.querySelectorAll('input')
  await setInputValue(divDate, '2026-03-20')
  await setInputValue(divAmount, '30')
  await setInputValue(divPrice, '')
  await submitForm(divForm)

  assert.deepEqual(latest.returnInputs.opening, { date: '2026-01-02', price: 100 })
  assert.equal(latest.returnInputs.dividends.length, 1)
  assert.equal(latest.returnInputs.dividends[0].date, '2026-03-20')
  assert.equal(latest.returnInputs.dividends[0].amount, 30)
  assert.equal('price' in latest.returnInputs.dividends[0], false)

  await act(() => {
    root.render(createElement(ReturnPanel, { position: latest, today: '2026-12-12', onChangePosition: onChange }))
  })
  await flush()

  const deleteBtn = panel().querySelector('button.return-panel-delete')
  assert.ok(deleteBtn)
  await click(deleteBtn)

  assert.deepEqual(latest.returnInputs.opening, { date: '2026-01-02', price: 100 })
  assert.equal(latest.returnInputs.dividends.length, 0)
})

test('preserves malformed returnInputs and blocks mutations on parse error', async () => {
  let calls = 0
  const broken = basePosition({ returnInputs: 'corrupted-data' })
  await renderPanel(broken, '2026-12-12', () => {
    calls++
  })

  const el = panel()
  assert.match(el.querySelector('[role="alert"]').textContent, /績效資料格式錯誤|Invalid returnInputs|報酬設定格式無效/)
  await click(el.querySelector('button.return-panel-toggle'))

  const openingForm = el.querySelector('form.return-panel-opening-form')
  const [openDate, openPrice] = openingForm.querySelectorAll('input')
  await setInputValue(openDate, '2026-01-05')
  await setInputValue(openPrice, '100')
  await submitForm(openingForm)

  assert.equal(calls, 0)
  assert.match(el.textContent, /避免覆蓋現有設定/)
})
