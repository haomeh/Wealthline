import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let xirrMod

before(async () => {
  server = await createServer({
    configFile: false,
    envDir: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  })
  xirrMod = await server.ssrLoadModule('/src/xirr.ts')
})

after(() => server.close())

function npv(flows, rate) {
  const times = flows.map((f) => Date.parse(`${f.date}T00:00:00Z`))
  const minMs = Math.min(...times)
  return flows.reduce((sum, f, i) => {
    const t = (times[i] - minMs) / (86_400_000 * 365)
    return sum + f.amount * (1 + rate) ** -t
  }, 0)
}

function assertApprox(actual, expected, eps = 1e-8) {
  assert.equal(typeof actual, 'number')
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  )
}

test('exact 365-day return and leap-year ACT/365 return', () => {
  const r1 = xirrMod.xirr([
    { date: '2023-01-01', amount: -1000 },
    { date: '2024-01-01', amount: 1100 },
  ])
  assertApprox(r1, 0.1, 1e-10)

  const rLeap = xirrMod.xirr([
    { date: '2024-01-01', amount: -1000 },
    { date: '2025-01-01', amount: 1100 },
  ])
  assertApprox(rLeap, 1.1 ** (365 / 366) - 1, 1e-10)
})

test('zero return when inflows equal outflows', () => {
  const r = xirrMod.xirr([
    { date: '2024-01-01', amount: -500 },
    { date: '2024-06-01', amount: -500 },
    { date: '2025-01-01', amount: 1000 },
  ])
  assertApprox(r, 0, 1e-10)
})

test('Excel XIRR reference cash flows and order independence', () => {
  const flows = [
    { date: '2008-01-01', amount: -10000 },
    { date: '2008-03-01', amount: 2750 },
    { date: '2008-10-30', amount: 4250 },
    { date: '2009-02-15', amount: 3250 },
    { date: '2009-04-01', amount: 2750 },
  ]
  const r = xirrMod.xirr(flows)
  assertApprox(r, 0.3733625335, 1e-8)
  assert.ok(Math.abs(npv(flows, r)) < 1e-6)

  const shuffled = [flows[3], flows[0], flows[4], flows[1], flows[2]]
  const rShuffled = xirrMod.xirr(shuffled)
  assertApprox(rShuffled, r, 1e-12)
})

test('aggregates multiple flows on the same date and ignores zero flows', () => {
  const flows = [
    { date: '2023-01-01', amount: -600 },
    { date: '2023-01-01', amount: -400 },
    { date: '2023-06-01', amount: 0 },
    { date: '2024-01-01', amount: 1200 },
  ]
  const r = xirrMod.xirr(flows)
  assertApprox(r, 0.2, 1e-10)
  assert.ok(Math.abs(npv(flows, r)) < 1e-8)
})

test('handles negative returns, deep losses, and very high short-term returns under single sign change', () => {
  const rHalf = xirrMod.xirr([
    { date: '2023-01-01', amount: -1000 },
    { date: '2024-01-01', amount: 500 },
  ])
  assertApprox(rHalf, -0.5, 1e-10)

  const deepLoss = [
    { date: '2015-01-01', amount: -1000 },
    { date: '2025-01-01', amount: 0.01 },
  ]
  const rLoss = xirrMod.xirr(deepLoss)
  assert.ok(typeof rLoss === 'number' && Number.isFinite(rLoss) && rLoss > -1 && rLoss < -0.6)
  assert.ok(Math.abs(npv(deepLoss, rLoss)) < 1e-6)

  const shortHigh = [
    { date: '2024-01-01', amount: -1000 },
    { date: '2024-01-11', amount: 1200 },
  ]
  const rHigh = xirrMod.xirr(shortHigh)
  assertApprox(rHigh, 1.2 ** (365 / 10) - 1, 1e-4)
  assert.ok(Math.abs(npv(shortHigh, rHigh)) < 1e-6)
})

test('accepts multi-sign-change flows proven unique on r >= 0 via prefix sums', () => {
  const dcaWithDividend = [
    { date: '2022-01-01', amount: -1000 },
    { date: '2022-07-01', amount: 100 },
    { date: '2023-01-01', amount: -500 },
    { date: '2024-01-01', amount: 1600 },
  ]
  const r = xirrMod.xirr(dcaWithDividend)
  assert.ok(typeof r === 'number' && r > 0)
  assert.ok(Math.abs(npv(dcaWithDividend, r)) < 1e-8)

  const flipped = dcaWithDividend.map((f) => ({ date: f.date, amount: -f.amount }))
  assertApprox(xirrMod.xirr(flipped), r, 1e-12)

  const exactZero = [
    { date: '2022-01-01', amount: -100 },
    { date: '2022-07-01', amount: 20 },
    { date: '2023-01-01', amount: -50 },
    { date: '2024-01-01', amount: 130 },
  ]
  assertApprox(xirrMod.xirr(exactZero), 0, 1e-12)
})

test('rejects multiple-solution and unproven multi-sign-change flows with null', () => {
  // Classic multiple-IRR example: -100, +230, -132 one year apart has roots r = 10% and r = 20%.
  assert.equal(
    xirrMod.xirr([
      { date: '2021-01-01', amount: -100 },
      { date: '2022-01-01', amount: 230 },
      { date: '2023-01-01', amount: -132 },
    ]),
    null,
  )

  // Prefix sums change sign (-100, +130) even though total sum is positive.
  assert.equal(
    xirrMod.xirr([
      { date: '2021-01-01', amount: -100 },
      { date: '2022-01-01', amount: 230 },
      { date: '2023-01-01', amount: -100 },
    ]),
    null,
  )

  // Prefix sums all negative (-100, -80, -130) and final positive (+100),
  // but total sum (-30) puts root in r < 0 where Norstrom's theorem does not prove uniqueness.
  assert.equal(
    xirrMod.xirr([
      { date: '2022-01-01', amount: -100 },
      { date: '2022-07-01', amount: 20 },
      { date: '2023-01-01', amount: -50 },
      { date: '2024-01-01', amount: 100 },
    ]),
    null,
  )

  // Intermediate prefix sum hits zero (-100 + 100 = 0).
  assert.equal(
    xirrMod.xirr([
      { date: '2022-01-01', amount: -100 },
      { date: '2022-07-01', amount: 100 },
      { date: '2023-01-01', amount: -50 },
      { date: '2024-01-01', amount: 100 },
    ]),
    null,
  )
})

test('enforces strict YYYY-MM-DD dates and returns null for invalid or degenerate inputs', () => {
  assert.equal(xirrMod.xirr([]), null)
  assert.equal(xirrMod.xirr([{ date: '2024-01-01', amount: -100 }]), null)
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: -100 },
      { date: '2025-01-01', amount: -200 },
    ]),
    null,
  )
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: 100 },
      { date: '2025-01-01', amount: 200 },
    ]),
    null,
  )
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: -100 },
      { date: '2024-01-01', amount: 200 },
    ]),
    null,
  )
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: -100 },
      { date: '2024-01-01', amount: 100 },
      { date: '2025-01-01', amount: 50 },
    ]),
    null,
  )
  // Strict date rejections: non-leap Feb 29, Feb 30, ISO datetime, slash format, year 0000
  for (const badDate of [
    '2023-02-29',
    '2024-02-30',
    '2024-01-01T00:00:00Z',
    '2024/01/01',
    '0000-01-01',
    'not-a-date',
    '',
  ]) {
    assert.equal(
      xirrMod.xirr([
        { date: badDate, amount: -100 },
        { date: '2025-01-01', amount: 110 },
      ]),
      null,
      `expected null for date ${badDate}`,
    )
  }
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: Number.NaN },
      { date: '2025-01-01', amount: 110 },
    ]),
    null,
  )
  assert.equal(
    xirrMod.xirr([
      { date: '2024-01-01', amount: Number.NEGATIVE_INFINITY },
      { date: '2025-01-01', amount: 110 },
    ]),
    null,
  )
})
