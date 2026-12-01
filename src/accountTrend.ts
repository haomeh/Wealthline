import { localDate, type Change, type Snapshot } from './history'
import { accountBaseValue, type Account, type WealthData } from './model'

// An account's value over the saved daily snapshots, and how it moved over the last days.

export interface AccountPoint {
  date: string
  value: number
}

// The account's value on each snapshot day that recorded it, then today's live value.
export function accountSeries(data: WealthData, account: Account, now: string): AccountPoint[] {
  const today = localDate(now)
  const past = data.history.snapshots
    .filter((s) => s.date < today)
    .flatMap((s) => valueIn(s, account.id) === undefined ? [] : [{ date: s.date, value: valueIn(s, account.id)! }])
  return [...past, { date: today, value: accountBaseValue(data, account) }]
}

// The change against the last snapshot at least `days` before today, as a ratio; null when
// no snapshot is that old or its value was zero.
export function accountChange(data: WealthData, account: Account, now: string, days = 30): number | null {
  const then = new Date(now)
  then.setDate(then.getDate() - days)
  const cutoff = localDate(then.toISOString())
  let before: number | undefined
  for (const s of data.history.snapshots) {
    if (s.date > cutoff) break
    before = valueIn(s, account.id) ?? before
  }
  if (!before || before <= 0) return null
  const current = accountBaseValue(data, account)
  return Number.isFinite(current) ? (current - before) / before : null
}

const valueIn = (s: Snapshot, id: string) => s.accounts.find((a) => a.id === id)?.value

const hasNumericChange = (c: Change) =>
  !c.before || !c.after || c.before.quantity !== c.after.quantity || c.before.price !== c.after.price

/** Latest local YYYY-MM-DD this account had an actual balance/holding numeric change (or added position). */
export function accountLastUpdated(data: WealthData, account: Account): string | null {
  let latest = ''
  const pick = (d?: string) => {
    if (d && d > latest) latest = d
  }
  for (const c of data.history.changes) {
    if (c.accountId === account.id && c.at && hasNumericChange(c)) pick(localDate(c.at))
  }
  if (!latest) {
    for (const p of account.positions) {
      if (p.addedAt) pick(localDate(p.addedAt))
    }
  }
  return latest || null
}

/** Whole calendar days between `date` (YYYY-MM-DD) and `now` (ISO timestamp). */
export function daysSince(date: string, now: string): number {
  const today = localDate(now)
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000)
}
