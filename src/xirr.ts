const MS_PER_DAY = 86_400_000
const DAYS_PER_YEAR = 365
interface NormalizedFlow {
  t: number
  amount: number
}

type UniquenessRegion = 'all' | 'nonnegative'

function parseStrictDateMs(date: string): number | null {
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date < '0001-01-01'
  ) {
    return null
  }
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(ms)) return null
  if (new Date(ms).toISOString().slice(0, 10) !== date) return null
  return ms
}

/**
 * Proves root uniqueness conservatively:
 * 1. Single sign change in chronological net flows -> unique root on r in (-1, +inf).
 * 2. All prefix sums before the final flow share one strict sign, the final flow has the
 *    opposite strict sign, and the total sum is 0 or shares the final flow's sign ->
 *    unique root on r in [0, +inf) (Norstrøm's theorem).
 */
function proveUniquenessRegion(
  flows: readonly NormalizedFlow[],
): UniquenessRegion | null {
  let signChanges = 0
  let prevSign = Math.sign(flows[0].amount)
  for (let i = 1; i < flows.length; i++) {
    const sign = Math.sign(flows[i].amount)
    if (sign !== prevSign) {
      signChanges++
      prevSign = sign
    }
  }
  if (signChanges === 1) return 'all'

  let prefixSum = 0
  let prefixSign = 0
  for (let i = 0; i < flows.length - 1; i++) {
    prefixSum += flows[i].amount
    const s = Math.sign(prefixSum)
    if (s === 0) return null
    if (prefixSign === 0) prefixSign = s
    else if (s !== prefixSign) return null
  }

  const finalAmount = flows[flows.length - 1].amount
  const finalSign = Math.sign(finalAmount)
  if (finalSign === 0 || finalSign === prefixSign) return null

  const totalSum = prefixSum + finalAmount
  if (totalSum === 0 || Math.sign(totalSum) === finalSign) {
    return 'nonnegative'
  }
  return null
}

// Solve for x = log(1 + rate). Shift negative rates to the last date so
// every exponential stays bounded. Bisection only needs the sign of NPV.
function solve(flows: NormalizedFlow[], region: UniquenessRegion): number | null {
  const last = flows[flows.length - 1].t
  function npv(x: number) {
    const origin = x < 0 ? last : 0
    let sum = 0
    for (const f of flows) sum += f.amount * Math.exp(-x * (f.t - origin))
    return sum
  }
  let lo = region === 'all' ? -37 : 0
  let hi = 700
  const left = Math.sign(npv(lo))
  if (npv(0) === 0) return 0
  if (!left || left === Math.sign(npv(hi))) return null
  for (let step = 0; step < 80; step++) {
    const mid = (lo + hi) / 2
    const value = npv(mid)
    if (value === 0 || mid === lo || mid === hi) {
      const rate = Math.expm1(mid)
      return rate > -1 && Number.isFinite(rate * 100) ? rate : null
    }
    if (Math.sign(value) === left) lo = mid
    else hi = mid
  }
  return null
}

/**
 * Computes the annualized Extended Internal Rate of Return (XIRR) for irregular cash flows
 * using strict YYYY-MM-DD dates and an ACT/365 day-count convention.
 * Returns null when inputs are invalid, uniqueness cannot be proven, or no rate converges.
 */
export function xirr(
  flows: readonly { date: string; amount: number }[],
): number | null {
  if (!Array.isArray(flows) || flows.length < 2) return null

  const byTimestamp = new Map<number, number>()
  for (let i = 0; i < flows.length; i++) {
    const flow = flows[i]
    if (
      !flow ||
      typeof flow.amount !== 'number' ||
      !Number.isFinite(flow.amount)
    ) {
      return null
    }
    const ms = parseStrictDateMs(flow.date)
    if (ms === null) return null
    if (flow.amount !== 0) {
      byTimestamp.set(ms, (byTimestamp.get(ms) ?? 0) + flow.amount)
    }
  }

  const sorted = [...byTimestamp.entries()]
    .filter(([, amount]) => amount !== 0)
    .sort((a, b) => a[0] - b[0])

  if (sorted.length < 2) return null

  const origin = sorted[0][0]
  let scale = 0
  for (const [, amount] of sorted) scale = Math.max(scale, Math.abs(amount))
  if (!Number.isFinite(scale) || scale === 0) return null
  const normalized = sorted.map(([ms, amount]) => ({
    t: (ms - origin) / (MS_PER_DAY * DAYS_PER_YEAR),
    amount: amount / scale,
  }))
  const region = proveUniquenessRegion(normalized)
  return region ? solve(normalized, region) : null
}
