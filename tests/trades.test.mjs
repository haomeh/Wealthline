import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, trades

before(async () => {
  server = await createServer({
    configFile: false,
    envDir: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  trades = await server.ssrLoadModule('/src/trades.ts')
})

after(() => server.close())

test('replayTrades handles empty trades from zero and positive opening holdings', () => {
  const emptyZero = trades.replayTrades({ openingQuantity: 0, trades: [] })
  assert.deepEqual(emptyZero, { quantity: 0, realized: 0, rows: [] })
  assert.equal('averageCost' in emptyZero, false)

  const emptyOpening = trades.replayTrades({ openingQuantity: 12, openingCost: 150.5, trades: [] })
  assert.deepEqual(emptyOpening, { quantity: 12, averageCost: 150.5, realized: 0, rows: [] })
})

test('replayTrades includes buy fees, deducts sell fees, keeps averageCost on partial sale, and clears basis on full sale', () => {
  const book = {
    openingQuantity: 0,
    trades: [
      { id: 't1', date: '2026-01-01', side: 'buy', quantity: 10, price: 100, fee: 10 },
      { id: 't2', date: '2026-01-02', side: 'buy', quantity: 10, price: 120, fee: 10 },
      { id: 't3', date: '2026-01-03', side: 'sell', quantity: 5, price: 150, fee: 5 },
      { id: 't4', date: '2026-01-04', side: 'sell', quantity: 15, price: 140, fee: 5 },
    ],
  }

  const res = trades.replayTrades(book)
  // Buy 1: cost = 1010, qty = 10, avg = 101
  // Buy 2: cost = 1010 + 1210 = 2220, qty = 20, avg = 111
  // Sell 1: proceeds = 750 - 5 = 745, costOfSold = 5 * 111 = 555, realized = 190, qty = 15, avg = 111
  // Sell 2: proceeds = 2100 - 5 = 2095, costOfSold = 15 * 111 = 1665, realized = 430, qty = 0, avg = undefined
  assert.equal(res.quantity, 0)
  assert.equal(res.averageCost, undefined)
  assert.equal('averageCost' in res, false)
  assert.equal(res.realized, 620)
  assert.deepEqual(
    res.rows.map((r) => ({ id: r.trade.id, realized: r.realized })),
    [
      { id: 't1', realized: null },
      { id: 't2', realized: null },
      { id: 't3', realized: 190 },
      { id: 't4', realized: 430 },
    ],
  )
})

test('replayTrades keeps weighted average unchanged on partial sale and resets basis after full sale + rebuy', () => {
  const partialRes = trades.replayTrades({
    openingQuantity: 10,
    openingCost: 100,
    trades: [
      { id: 's1', date: '2026-02-01', side: 'sell', quantity: 4, price: 125, fee: 2 },
    ],
  })
  assert.equal(partialRes.quantity, 6)
  assert.equal(partialRes.averageCost, 100)
  assert.equal(partialRes.realized, 4 * 125 - 2 - 4 * 100)

  const rebuyRes = trades.replayTrades({
    openingQuantity: 10,
    openingCost: 100,
    trades: [
      { id: 's1', date: '2026-02-01', side: 'sell', quantity: 10, price: 120, fee: 0 },
      { id: 'b1', date: '2026-02-02', side: 'buy', quantity: 5, price: 200, fee: 10 },
    ],
  })
  assert.equal(rebuyRes.quantity, 5)
  assert.equal(rebuyRes.averageCost, 202)
  assert.equal(rebuyRes.realized, 200)
})

test('replayTrades sorts chronologically by YYYY-MM-DD, preserves same-day order, and does not mutate input', () => {
  const originalTrades = [
    { id: 't-sell-same-day', date: '2026-03-02', side: 'sell', quantity: 5, price: 130, fee: 0 },
    { id: 't-buy-earlier', date: '2026-03-01', side: 'buy', quantity: 10, price: 100, fee: 0 },
    { id: 't-buy-same-day', date: '2026-03-02', side: 'buy', quantity: 5, price: 120, fee: 0 },
  ]
  const book = { openingQuantity: 0, trades: originalTrades }
  const snapshot = JSON.stringify(book)

  const res = trades.replayTrades(book)
  assert.equal(JSON.stringify(book), snapshot)
  assert.deepEqual(
    res.rows.map((r) => r.trade.id),
    ['t-buy-earlier', 't-sell-same-day', 't-buy-same-day'],
  )
  // 2026-03-01 buy 10 @ 100 -> qty 10, avg 100
  // 2026-03-02 sell 5 @ 130 -> realized 150, qty 5, avg 100
  // 2026-03-02 buy 5 @ 120 -> qty 10, totalCost 1100, avg 110
  assert.equal(res.quantity, 10)
  assert.equal(res.averageCost, 110)
  assert.equal(res.realized, 150)

  // Same-day order where sell precedes buy from 0 holding must throw oversell
  assert.throws(
    () =>
      trades.replayTrades({
        openingQuantity: 0,
        trades: [
          { id: 's1', date: '2026-03-01', side: 'sell', quantity: 5, price: 100, fee: 0 },
          { id: 'b1', date: '2026-03-01', side: 'buy', quantity: 5, price: 100, fee: 0 },
        ],
      }),
    /賣出數量超出持有數量/,
  )
})

test('replayTrades handles floating point dust without false oversell or leftover basis', () => {
  // 0.1 + 0.2 = 0.30000000000000004, selling 0.3 should clear basis cleanly
  const resAdd = trades.replayTrades({
    openingQuantity: 0,
    trades: [
      { id: 'b1', date: '2026-04-01', side: 'buy', quantity: 0.1, price: 100, fee: 0 },
      { id: 'b2', date: '2026-04-02', side: 'buy', quantity: 0.2, price: 100, fee: 0 },
      { id: 's1', date: '2026-04-03', side: 'sell', quantity: 0.3, price: 100, fee: 0 },
    ],
  })
  assert.equal(resAdd.quantity, 0)
  assert.equal(resAdd.averageCost, undefined)
  assert.equal(resAdd.realized, 0)

  // 0.7 - 0.4 = 0.29999999999999993, selling 0.3 should not false-oversell
  const resSub = trades.replayTrades({
    openingQuantity: 0.7,
    openingCost: 100,
    trades: [
      { id: 's1', date: '2026-04-01', side: 'sell', quantity: 0.4, price: 100, fee: 0 },
      { id: 's2', date: '2026-04-02', side: 'sell', quantity: 0.3, price: 100, fee: 0 },
    ],
  })
  assert.equal(resSub.quantity, 0)
  assert.equal(resSub.averageCost, undefined)
  assert.equal(resSub.realized, 0)

  // Tiny crypto quantities (satoshi scale) should not be wiped out as dust
  const resSatoshi = trades.replayTrades({
    openingQuantity: 0,
    trades: [
      { id: 'b1', date: '2026-04-01', side: 'buy', quantity: 1e-8, price: 100000, fee: 0 },
      { id: 's1', date: '2026-04-02', side: 'sell', quantity: 0.5e-8, price: 120000, fee: 0 },
    ],
  })
  assert.equal(resSatoshi.quantity, 0.5e-8)
  assert.equal(resSatoshi.averageCost, 100000)
  assert.ok(Math.abs(resSatoshi.realized - 0.0001) < 1e-12)
})

test('replayTrades allows sell where fee exceeds gross proceeds', () => {
  const res = trades.replayTrades({
    openingQuantity: 1,
    openingCost: 10,
    trades: [{ id: 's1', date: '2026-05-01', side: 'sell', quantity: 1, price: 5, fee: 15 }],
  })
  assert.equal(res.quantity, 0)
  assert.equal(res.averageCost, undefined)
  assert.equal(res.realized, -20)
})

test('parseTradeBook normalizes valid untrusted input and strips extra fields', () => {
  const parsed = trades.parseTradeBook({
    openingQuantity: -0,
    extraRoot: 'ignored',
    trades: [
      {
        id: '  t-1  ',
        date: ' 2026-06-01 ',
        side: 'buy',
        quantity: 2,
        price: 50,
        fee: -0,
        extraTrade: 123,
      },
    ],
  })

  assert.deepEqual(parsed, {
    openingQuantity: 0,
    trades: [
      {
        id: 't-1',
        date: '2026-06-01',
        side: 'buy',
        quantity: 2,
        price: 50,
        fee: 0,
      },
    ],
  })
  assert.equal('openingCost' in parsed, false)
  assert.equal(Object.is(parsed.openingQuantity, -0), false)
  assert.equal(Object.is(parsed.trades[0].fee, -0), false)
})

test('parseTradeBook and replayTrades reject invalid inputs with Traditional Chinese errors', () => {
  const validTrade = { id: 't1', date: '2026-01-01', side: 'buy', quantity: 1, price: 10, fee: 0 }

  for (const badRoot of [null, undefined, [], 'str', 42]) {
    assert.throws(() => trades.parseTradeBook(badRoot), /必須為物件/)
  }

  for (const badOpeningQty of [-1, NaN, Infinity, -Infinity, '0', null, undefined]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: badOpeningQty, trades: [] }),
      /期初數量/,
    )
  }

  for (const badOpeningCost of [undefined, 0, -10, NaN, Infinity, '100', null]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 5, openingCost: badOpeningCost, trades: [] }),
      /期初平均成本/,
    )
  }

  assert.throws(
    () => trades.parseTradeBook({ openingQuantity: 0, openingCost: 100, trades: [] }),
    /期初數量為 0 時，不可設定期初平均成本/,
  )

  assert.throws(
    () => trades.parseTradeBook({ openingQuantity: 1e308, openingCost: 10, trades: [] }),
    /超出可計算範圍/,
  )

  assert.throws(
    () => trades.parseTradeBook({ openingQuantity: 0, trades: 'not-array' }),
    /trades/,
  )

  assert.throws(
    () => trades.parseTradeBook({ openingQuantity: 0, trades: [null] }),
    /第 1 筆交易格式不正確/,
  )

  for (const badId of ['', '   ', 123, null, undefined]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, id: badId }] }),
      /交易編號/,
    )
  }

  assert.throws(
    () =>
      trades.parseTradeBook({
        openingQuantity: 0,
        trades: [validTrade, { ...validTrade, date: '2026-01-02' }],
      }),
    /交易編號重複/,
  )

  for (const badDate of ['2026-02-30', '2026-13-01', '0000-01-01', '2026/01/01', '2026-1-1', '', 20260101]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, date: badDate }] }),
      /日期格式不正確/,
    )
  }

  for (const badSide of ['BUY', 'hold', '', null, 1]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, side: badSide }] }),
      /買賣別/,
    )
  }

  for (const badQty of [0, -1, NaN, Infinity, '1', null]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, quantity: badQty }] }),
      /數量/,
    )
  }

  for (const badPrice of [0, -1, NaN, Infinity, '10', null]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, price: badPrice }] }),
      /單價/,
    )
  }

  for (const badFee of [-0.01, NaN, Infinity, '0', null, undefined]) {
    assert.throws(
      () => trades.parseTradeBook({ openingQuantity: 0, trades: [{ ...validTrade, fee: badFee }] }),
      /手續費/,
    )
  }

  // Oversell via parseTradeBook and replayTrades
  const oversellBook = {
    openingQuantity: 5,
    openingCost: 100,
    trades: [
      { id: 's1', date: '2026-01-01', side: 'sell', quantity: 6, price: 110, fee: 0 },
    ],
  }
  assert.throws(() => trades.parseTradeBook(oversellBook), /賣出數量超出持有數量/)
  assert.throws(() => trades.replayTrades(oversellBook), /賣出數量超出持有數量/)

  // Out-of-order date oversell
  assert.throws(
    () =>
      trades.parseTradeBook({
        openingQuantity: 0,
        trades: [
          { id: 'b1', date: '2026-01-10', side: 'buy', quantity: 10, price: 100, fee: 0 },
          { id: 's1', date: '2026-01-05', side: 'sell', quantity: 1, price: 100, fee: 0 },
        ],
      }),
    /賣出數量超出持有數量/,
  )

  // Arithmetic overflow during trade replay
  assert.throws(
    () =>
      trades.parseTradeBook({
        openingQuantity: 0,
        trades: [
          { id: 'b1', date: '2026-01-01', side: 'buy', quantity: 1e308, price: 10, fee: 0 },
        ],
      }),
    /超出可計算範圍/,
  )

  assert.throws(
    () =>
      trades.parseTradeBook({
        openingQuantity: 0,
        trades: [
          { id: 'b1', date: '2026-01-01', side: 'buy', quantity: 1e307, price: 10, fee: 0 },
          { id: 'b2', date: '2026-01-02', side: 'buy', quantity: 1e307, price: 10, fee: 0 },
        ],
      }),
    /數值溢位/,
  )
})

test('a later large flat trade preserves earlier realized gain and cannot erase a remaining unit', () => {
  const book = { openingQuantity: 1, openingCost: 1, trades: [
    { id: 'one', date: '2026-01-01', side: 'sell', quantity: 1, price: 2, fee: 0 },
    { id: 'two', date: '2026-01-02', side: 'buy', quantity: 1e12, price: 5, fee: 0 },
    { id: 'three', date: '2026-01-03', side: 'sell', quantity: 1e12 - 1, price: 5, fee: 0 },
  ] }
  const result = trades.replayTrades(book)
  assert.equal(result.quantity, 1)
  assert.equal(result.realized, 1)
  book.trades[2].quantity = 1e12 + 1
  assert.throws(() => trades.replayTrades(book), /超出持有數量/)
})
