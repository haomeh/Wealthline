import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'

let server, dom, root, createRoot, model, liabilities, history, quantityHistory, historyBaseline, securitiesStatements, Overview, DemoPreview

before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event', 'MouseEvent']) {
    globalThis[key] = dom.window[key]
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  window.scrollTo = () => {}
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({
    cacheDir: 'node_modules/.vite-allocation-category',
    configFile: false,
    envDir: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  model = await server.ssrLoadModule('/src/model.ts')
  liabilities = await server.ssrLoadModule('/src/liabilities.ts')
  history = await server.ssrLoadModule('/src/history.ts')
  quantityHistory = await server.ssrLoadModule('/src/quantityHistory.ts')
  historyBaseline = await server.ssrLoadModule('/src/historyBaseline.ts')
  securitiesStatements = await server.ssrLoadModule('/src/securitiesStatements.ts')
  ;({ Overview } = await server.ssrLoadModule('/src/views/Overview.tsx'))
  ;({ DemoPreview } = await server.ssrLoadModule('/src/views/DemoPreview.tsx'))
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

function mixedData() {
  const data = {
    ...model.emptyData(),
    version: 13,
    updatedAt: '2026-12-12T00:00:00.000Z',
    fxRates: { USD: 32 },
    history: {
      changes: [],
      liabilityChanges: [],
      snapshots: [{ date: '2026-11-30', at: '2026-11-30T00:00:00.000Z', total: 190000, accounts: [], categories: { '海外股票 (美股)': 90000 } }],
    },
    accounts: [
      {
        id: 'us-broker',
        name: '美股券商',
        kind: 'investment',
        country: 'US',
        category: '海外股票 (美股)',
        positions: [
          { id: 'usd-cash', type: 'cash', currency: 'USD', symbol: '', quantity: 1000, price: 1 },
          { id: 'nvda', type: 'holding', currency: 'USD', symbol: 'NVDA', quantity: 10, price: 200 },
        ],
      },
      {
        id: 'tw-bank',
        name: '台新活存',
        kind: 'bank',
        country: 'TW',
        category: '現金與外幣活存',
        positions: [
          { id: 'twd-cash', type: 'cash', currency: 'TWD', symbol: '', quantity: 100000, price: 1 },
        ],
      },
      {
        id: 'tw-custom-bank',
        name: '定存專戶',
        kind: 'bank',
        country: 'TW',
        category: '基金與退休金',
        positions: [
          { id: 'twd-custom', type: 'cash', currency: 'TWD', symbol: '', quantity: 4000, price: 1 },
        ],
      },
    ],
  }
  return data
}

test('allocationCategory counts investment cash as 現金與外幣活存 while keeping holdings, bank custom categories, currency/country, history, and total unchanged', () => {
  const data = mixedData()
  const snapshotBefore = JSON.stringify(data)

  const byCategory = model.breakdown(data, model.allocationCategory)
  const legacyCategory = model.breakdown(data, (a) => a.category)
  const byCurrency = model.breakdown(data, (_, p) => p.currency)
  const byCountry = model.breakdown(data, (a) => model.countryLabel(a.country))
  const sheet = liabilities.balanceSheet(data, data.updatedAt)

  assert.equal(byCategory.total, 200000)
  assert.equal(byCategory.total, legacyCategory.total)
  assert.equal(byCategory.total, sheet.assets)

  const sliceMap = new Map(byCategory.slices.map((s) => [s.label, s.value]))
  assert.equal(sliceMap.get('現金與外幣活存'), 132000)
  assert.equal(sliceMap.get('海外股票 (美股)'), 64000)
  assert.equal(sliceMap.get('基金與退休金'), 4000)

  const currencyMap = new Map(byCurrency.slices.map((s) => [s.label, s.value]))
  assert.equal(currencyMap.get('TWD'), 104000)
  assert.equal(currencyMap.get('USD'), 96000)

  const countryMap = new Map(byCountry.slices.map((s) => [s.label, s.value]))
  assert.equal(countryMap.get('台灣'), 104000)
  assert.equal(countryMap.get('美國'), 96000)

  // Stored data and historical snapshots remain untouched
  assert.equal(JSON.stringify(data), snapshotBefore)
})

test('snapshotOf, historyCatalog, and quantityBaselines align investment cash with 現金與外幣活存 while preserving stored snapshots and bank custom categories', () => {
  const data = mixedData()
  const snap = history.snapshotOf(data, '2026-12-12T00:00:00.000Z')
  assert.equal(snap.total, 200000)
  assert.equal(snap.categories['現金與外幣活存'], 132000)
  assert.equal(snap.categories['海外股票 (美股)'], 64000)
  assert.equal(snap.categories['基金與退休金'], 4000)
  // Stored historical snapshot is preserved unchanged
  assert.equal(data.history.snapshots[0].categories['海外股票 (美股)'], 90000)

  const catalog = quantityHistory.historyCatalog(data)
  const usdCash = catalog.find((e) => e.accountId === 'us-broker' && e.type === 'cash')
  const nvda = catalog.find((e) => e.accountId === 'us-broker' && e.type === 'holding')
  const customBank = catalog.find((e) => e.accountId === 'tw-custom-bank')
  assert.equal(usdCash?.category, '現金與外幣活存')
  assert.equal(nvda?.category, '海外股票 (美股)')
  assert.equal(customBank?.category, '基金與退休金')

  const baseline = historyBaseline.quantityBaselines(data, '2026-12-12T00:00:00.000Z')[0]
  assert.equal(baseline.entries.find((e) => e.accountId === 'us-broker' && e.type === 'cash')?.category, '現金與外幣活存')
  assert.equal(baseline.entries.find((e) => e.accountId === 'us-broker' && e.type === 'holding')?.category, '海外股票 (美股)')
  assert.equal(baseline.entries.find((e) => e.accountId === 'tw-custom-bank')?.category, '基金與退休金')

  const imported = securitiesStatements.importSecuritiesHistory(
    data,
    data.accounts[0],
    {
      broker: 'IBKR',
      statementDate: '2026-12-10',
      positions: [{ symbol: 'NVDA', name: 'NVIDIA', exchange: 'NASDAQ', currency: 'USD', quantity: 10, price: 200, value: 2000, page: 1 }],
      cash: [{ currency: 'USD', ending: 1000 }],
      inTransit: [],
      trades: [],
      cashFlows: [],
      warnings: [],
      partial: false,
    },
    '2026-12-12T00:00:00.000Z',
  )
  const day = imported.history.quantityDays.find((d) => d.date === '2026-12-10')
  const stmtCash = day.entries.find((e) => e.accountId === 'us-broker' && e.type === 'cash')
  const stmtHolding = day.entries.find((e) => e.accountId === 'us-broker' && e.type === 'holding')
  assert.equal(stmtCash?.category, '現金與外幣活存')
  assert.equal(stmtHolding?.category, '海外股票 (美股)')
  assert.equal(quantityHistory.instrumentKey(stmtCash), quantityHistory.instrumentKey(usdCash))
  assert.equal(quantityHistory.instrumentKey(stmtHolding), quantityHistory.instrumentKey(nvda))
})

test('totalPoints splits carried mixed account when reconciled, reuses split on sparse days, and labels 未分類 when unallocatable', () => {
  const data = mixedData()
  data.accounts = data.accounts.slice(0, 2) // us-broker (96k) + tw-bank (100k)
  data.history.snapshots = []
  data.history.quantityDays = [
    {
      date: '2026-12-08',
      updatedAt: '2026-12-08T10:00:00.000Z',
      inventory: { at: '2026-12-08T10:00:00.000Z', accounts: [{ id: 'us-broker', name: '美股券商' }, { id: 'tw-bank', name: '台新活存' }] },
      entries: [
        { accountId: 'us-broker', account: '美股券商', category: '現金與外幣活存', country: 'US', type: 'cash', symbol: '', currency: 'USD', quantity: 1000, fx: { source: 'Yahoo', symbol: 'TWD=X', date: '2026-12-08', value: 32 } },
        { accountId: 'us-broker', account: '美股券商', category: '海外股票 (美股)', country: 'US', type: 'holding', symbol: 'NVDA', currency: 'USD', quantity: 10, price: { source: 'Yahoo', symbol: 'NVDA', date: '2026-12-08', value: 200 }, fx: { source: 'Yahoo', symbol: 'TWD=X', date: '2026-12-08', value: 32 } },
        { accountId: 'tw-bank', account: '台新活存', category: '現金與外幣活存', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 100000 },
      ],
    },
    // Case 1: Full carried mixed account with unpriced entries whose prior parts reconcile to carried total
    {
      date: '2026-12-09',
      updatedAt: '2026-12-09T10:00:00.000Z',
      inventory: { at: '2026-12-09T10:00:00.000Z', accounts: [{ id: 'us-broker', name: '美股券商' }, { id: 'tw-bank', name: '台新活存' }] },
      entries: [
        { accountId: 'us-broker', account: '美股券商', category: '現金與外幣活存', country: 'US', type: 'cash', symbol: '', currency: 'USD', quantity: 1000 },
        { accountId: 'us-broker', account: '美股券商', category: '海外股票 (美股)', country: 'US', type: 'holding', symbol: 'NVDA', currency: 'USD', quantity: 10 },
        { accountId: 'tw-bank', account: '台新活存', category: '現金與外幣活存', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 100000 },
      ],
    },
    // Case 2: Sparse day with no entries for us-broker reuses prior reconciled category split
    {
      date: '2026-12-10',
      updatedAt: '2026-12-10T10:00:00.000Z',
      sparse: true,
      entries: [
        { accountId: 'tw-bank', account: '台新活存', category: '現金與外幣活存', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 100000 },
      ],
    },
  ]

  const pts = history.totalPoints(data, '2026-12-12T00:00:00.000Z')
  const d09 = pts.find((p) => p.date === '2026-12-09')
  assert.equal(d09.total, 196000)
  assert.equal(d09.categories['現金與外幣活存'], 132000)
  assert.equal(d09.categories['海外股票 (美股)'], 64000)

  const d10 = pts.find((p) => p.date === '2026-12-10')
  assert.equal(d10.total, 196000)
  assert.equal(d10.categories['現金與外幣活存'], 132000)
  assert.equal(d10.categories['海外股票 (美股)'], 64000)

  // Case 3: Mixed carry that cannot reconcile (same-day snapshot 98k != prior parts 96k) labels 未分類 instead of guessing
  const unalloc = structuredClone(data)
  unalloc.history.snapshots = [
    {
      date: '2026-12-09',
      at: '2026-12-09T12:00:00.000Z',
      total: 198000,
      accounts: [{ id: 'us-broker', name: '美股券商', value: 98000 }, { id: 'tw-bank', name: '台新活存', value: 100000 }],
      categories: { '海外股票 (美股)': 98000, '現金與外幣活存': 100000 },
    },
  ]
  const unallocPts = history.totalPoints(unalloc, '2026-12-12T00:00:00.000Z')
  const u09 = unallocPts.find((p) => p.date === '2026-12-09')
  assert.equal(u09.total, 198000)
  assert.equal(u09.accounts.find((a) => a.id === 'us-broker')?.value, 98000)
  assert.equal(u09.categories['未分類'], 98000)
  assert.equal(u09.categories['海外股票 (美股)'], undefined)

  // Case 4: Sparse day carrying a mixed account with no prior reconciled split avoids attributing all to stock
  const sparseNoPrior = structuredClone(data)
  sparseNoPrior.history.snapshots = [
    {
      date: '2026-12-08',
      at: '2026-12-08T12:00:00.000Z',
      total: 196000,
      accounts: [{ id: 'us-broker', name: '美股券商', value: 96000 }, { id: 'tw-bank', name: '台新活存', value: 100000 }],
      categories: { '海外股票 (美股)': 96000, '現金與外幣活存': 100000 },
    },
  ]
  sparseNoPrior.history.quantityDays = [
    {
      date: '2026-12-10',
      updatedAt: '2026-12-10T10:00:00.000Z',
      sparse: true,
      entries: [
        { accountId: 'tw-bank', account: '台新活存', category: '現金與外幣活存', country: 'TW', type: 'cash', symbol: '', currency: 'TWD', quantity: 100000 },
      ],
    },
  ]
  const sparsePts = history.totalPoints(sparseNoPrior, '2026-12-12T00:00:00.000Z')
  const s10 = sparsePts.find((p) => p.date === '2026-12-10')
  assert.equal(s10.total, 196000)
  assert.equal(s10.categories['未分類'], 96000)
  assert.equal(s10.categories['海外股票 (美股)'], undefined)
})

test('Overview and DemoPreview use allocationCategory for category breakdown with unchanged total', async () => {
  const data = mixedData()

  root = createRoot(document.getElementById('root'))
  await act(() =>
    root.render(
      createElement(Overview, {
        data,
        onOpen: () => {},
        onImport: () => {},
        onRefreshPrices: async () => {},
        onGoExpenses: () => {},
        onGoBankTransactions: () => {},
      }),
    ),
  )
  await flush()

  assert.match(document.body.textContent, /200,000/)
  assert.match(document.body.textContent, /現金與外幣活存.*66\.0%/)
  assert.match(document.body.textContent, /海外股票 \(美股\).*32\.0%/)

  await act(() => root.unmount())

  root = createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(DemoPreview, { data, onExit: () => {} })))
  await flush()

  assert.match(document.body.textContent, /200,000/)
  assert.match(document.body.textContent, /現金與外幣活存.*66\.0%/)
  assert.match(document.body.textContent, /海外股票 \(美股\).*32\.0%/)
})
