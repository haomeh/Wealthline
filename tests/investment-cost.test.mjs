import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, model, investmentCost

before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  model = await server.ssrLoadModule('/src/model.ts')
  investmentCost = await server.ssrLoadModule('/src/investmentCost.ts')
})

after(() => server.close())

function basePayload(positions) {
  return {
    ...model.emptyData(),
    accounts: [
      {
        id: 'acc-1',
        name: 'Broker',
        kind: 'investment',
        country: 'US',
        category: '海外股票 (美股)',
        positions,
      },
    ],
  }
}

test('parseWealthData preserves valid averageCost on holding and legacy holdings without it', () => {
  const parsed = model.parseWealthData(
    basePayload([
      { id: 'p-with-cost', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 200, averageCost: 150.25 },
      { id: 'p-legacy', type: 'holding', currency: 'USD', symbol: 'MSFT', quantity: 5, price: 400 },
    ]),
  )
  const [withCost, legacy] = parsed.accounts[0].positions
  assert.equal(withCost.averageCost, 150.25)
  assert.equal(legacy.averageCost, undefined)
  assert.equal('averageCost' in legacy, false)
})

test('parseWealthData omits averageCost on cash positions', () => {
  const parsed = model.parseWealthData(
    basePayload([
      { id: 'p-cash', type: 'cash', currency: 'USD', symbol: '', quantity: 500, price: 1, averageCost: 1 },
    ]),
  )
  const [cash] = parsed.accounts[0].positions
  assert.equal(cash.averageCost, undefined)
  assert.equal('averageCost' in cash, false)
})

test('parseWealthData rejects invalid explicit averageCost on holding positions', () => {
  for (const invalid of [0, -10, NaN, Infinity, -Infinity, null, '150', true, {}]) {
    const payload = basePayload([
      { id: 'p-bad', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 200, averageCost: invalid },
    ])
    assert.throws(() => model.parseWealthData(payload), /平均成本/)
  }
})

test('holdingGain computes cost, gain, and ratio for valid holdings', () => {
  const gainPos = { id: 'p1', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 125, averageCost: 100 }
  assert.deepEqual(investmentCost.holdingGain(gainPos), { cost: 1000, gain: 250, ratio: 0.25 })

  const lossPos = { id: 'p2', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 80, averageCost: 100 }
  assert.deepEqual(investmentCost.holdingGain(lossPos), { cost: 1000, gain: -200, ratio: -0.2 })
})

test('holdingGain returns null for cash, missing cost, nonpositive quantity/price, or overflow', () => {
  const cases = [
    { id: 'c1', type: 'cash', currency: 'TWD', symbol: '', quantity: 1000, price: 1, averageCost: 1 },
    { id: 'h-legacy', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 125 },
    { id: 'h-zero-cost', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 125, averageCost: 0 },
    { id: 'h-neg-cost', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 125, averageCost: -5 },
    { id: 'h-nan-cost', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 125, averageCost: NaN },
    { id: 'h-zero-qty', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 0, price: 125, averageCost: 100 },
    { id: 'h-neg-qty', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: -1, price: 125, averageCost: 100 },
    { id: 'h-nan-qty', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: NaN, price: 125, averageCost: 100 },
    { id: 'h-zero-price', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: 0, averageCost: 100 },
    { id: 'h-neg-price', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: -1, averageCost: 100 },
    { id: 'h-inf-price', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 10, price: Infinity, averageCost: 100 },
    { id: 'h-overflow-cost', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 1e308, price: 10, averageCost: 10 },
    { id: 'h-overflow-value', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 1e308, price: 10, averageCost: 1 },
    { id: 'h-overflow-ratio', type: 'holding', currency: 'USD', symbol: 'AAPL', quantity: 1, price: 1e308, averageCost: 1e-10 },
  ]
  for (const pos of cases) {
    assert.equal(investmentCost.holdingGain(pos), null, `expected null for ${pos.id}`)
  }
})

const buy = { id: 'buy', side: 'buy', date: '2026-01-02', quantity: 10, price: 119, fee: 10 }
const traded = {
  id: 'asset', type: 'holding', symbol: 'VT', currency: 'USD', quantity: 20, price: 130, averageCost: 110,
  tradeBook: { openingQuantity: 10, openingCost: 100, trades: [buy] },
}

test('trade book survives save, split main, JSON and undo using version 18', async () => {
  const { recordSave, pendingChanges, revertChange } = await server.ssrLoadModule('/src/history.ts')
  const { splitData } = await server.ssrLoadModule('/src/dataParts.ts')
  const { supportedSplitVersion } = await server.ssrLoadModule('/src/dataVersion.ts')
  const { tradeBook, ...before } = traded
  const saved = basePayload([{ ...before, quantity: 10, averageCost: 100 }])
  const next = basePayload([traded])
  const changes = pendingChanges(saved, next)
  assert.deepEqual(revertChange(saved, next, changes[0]).accounts, saved.accounts)
  const written = recordSave(saved, next)
  assert.equal(written.version, 18)
  const { main } = splitData(written, 'synthetic', written.updatedAt)
  assert.equal(main.version, 18)
  assert.ok(supportedSplitVersion(main.version))
  const restored = model.parseWealthData(JSON.parse(JSON.stringify(main)))
  assert.deepEqual(restored.accounts[0].positions[0].tradeBook, tradeBook)
  assert.equal(model.parseWealthData(saved).version, 18)
  assert.throws(() => model.parseWealthData(basePayload([{ ...traded, quantity: 1 }])), /交易不符/)
  assert.throws(() => model.parseWealthData(basePayload([{ ...traded, averageCost: 100 }])), /交易不符/)
  assert.throws(() => model.parseWealthData(basePayload([{ ...traded, type: 'cash' }])), /交易標的/)
})

test('replacement imports cannot silently erase trades, including closed positions', async () => {
  const { importPositionCsv, importSheet } = await server.ssrLoadModule('/src/importSheet.ts')
  const data = basePayload([traded])
  const csv = row => 'type,account,kind,country,category,currency,symbol,quantity,price\nposition,Broker,investment,,,' + row
  const same = importPositionCsv(data, csv('USD,VT,20,135'))
  assert.deepEqual(same.errors, [])
  assert.deepEqual(same.data.accounts[0].positions[0].tradeBook, traded.tradeBook)
  for (const row of ['USD,VT,19,135','EUR,VT,20,135','USD,OTHER,1,50']) {
    const result = importPositionCsv(data, csv(row))
    assert.equal(result.data, data)
    assert.match(result.errors[0].message, /交易/)
  }
  assert.equal(importSheet(data, 'Broker\t美股\tVT\tUSD\t20\t130').data, data)
  const closed = { ...traded, quantity: 0, averageCost: undefined, tradeBook: { ...traded.tradeBook, trades: [buy, { ...buy, id: 'sale', side: 'sell', quantity: 20 }] } }
  const imported = importPositionCsv(basePayload([closed]), csv('USD,OTHER,1,50'))
  assert.deepEqual(imported.errors, [])
  assert.deepEqual(imported.data.accounts[0].positions[1].tradeBook, closed.tradeBook)
})
