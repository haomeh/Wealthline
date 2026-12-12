import { positionValue, type Position } from './model'

/**
 * Computes total cost basis, unrealized gain/loss, and return ratio for a holding.
 * Returns null when the position is not a holding, lacks a valid positive
 * averageCost, has nonpositive or nonfinite quantity/price, or overflows.
 */
export function holdingGain(p: Position): { cost: number; gain: number; ratio: number } | null {
  if (
    p.type !== 'holding' ||
    typeof p.averageCost !== 'number' ||
    !Number.isFinite(p.averageCost) ||
    p.averageCost <= 0 ||
    typeof p.quantity !== 'number' ||
    !Number.isFinite(p.quantity) ||
    p.quantity <= 0 ||
    typeof p.price !== 'number' ||
    !Number.isFinite(p.price) ||
    p.price <= 0
  ) {
    return null
  }
  const cost = p.quantity * p.averageCost
  const value = positionValue(p)
  const gain = value - cost
  const ratio = cost > 0 ? gain / cost : NaN
  if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(value) || !Number.isFinite(gain) || !Number.isFinite(ratio)) {
    return null
  }
  return { cost, gain, ratio }
}
