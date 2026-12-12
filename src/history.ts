import { parseBankStatementBalances, statementChangeDate } from './bankStatementAssets'
// History kept inside the data file: every edit to a balance or holding, and one
// value snapshot per day, so the user can see how their assets change over time.

import { dataVersion } from './dataVersion'
import { validateBankLedger } from './bankTransactions'
import { expandPeriodDays, parseHoldingPeriods, type HoldingPeriod } from './holdingPeriods'
import { entryValue, instrumentKey, isUnrecordedPartialDay, parseQuantityDays, quantityPoint, validDate, type Filled, type QuantityDay, type HistoricalPoint } from './quantityHistory'
import { balanceSheet, parseLiability, type Liability } from './liabilities'
import { accountBaseValue, allocationCategory, baseValue, type Account, type Position, type WealthData } from './model'
import { captureValuation, parseValuation, type ValuationEvidence } from './valuationEvidence'

export interface PositionState {
  quantity: number
  price: number
}

// One balance or holding as it was before and after a save.
export interface Change {
  statementDate?: string // closing date when this balance was explicitly applied from a statement
  at: string
  accountId: string
  account: string // the account's name at the time
  type: 'cash' | 'holding'
  symbol: string // ticker, or the currency code for a balance
  currency: string
  before: PositionState | null // null when it was added
  after: PositionState | null // null when it was removed
}

// Base-currency values on one day; a later save that day replaces it.
export interface Snapshot {
  date: string // local YYYY-MM-DD
  at: string
  total: number
  accounts: { id: string; name: string; value: number }[]
  categories: Record<string, number>
  valuation?: ValuationEvidence
  liabilityEstimated?: boolean
  liabilityTotal?: number | null // absent: not recorded by older clients; null: cannot convert
  netWorth?: number | null
}

export interface LiabilityChange {
  at: string
  liabilityId: string
  before: Liability | null
  after: Liability | null
}

export function diffLiabilities(prev: WealthData | null, next: WealthData, at: string): LiabilityChange[] {
  const before = new Map((prev?.liabilities ?? []).map((d) => [d.id, d]))
  const after = new Map((next.liabilities ?? []).map((d) => [d.id, d]))
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const b = before.get(id) ?? null, a = after.get(id) ?? null
    return JSON.stringify(b && parseLiability(b)) === JSON.stringify(a && parseLiability(a)) ? [] : [{ at, liabilityId: id, before: b, after: a }]
  })
}

export const pendingLiabilityChanges = (saved: WealthData | null, data: WealthData) => diffLiabilities(saved, data, new Date().toISOString())
export function revertLiabilityChange(saved: WealthData | null, data: WealthData, id: string): WealthData {
  const original = saved?.liabilities?.find((d) => d.id === id)
  const others = (data.liabilities ?? []).filter((d) => d.id !== id)
  return { ...data, liabilities: original ? [...others, original] : others }
}

export interface History {
  changes: Change[]
  quantityDays?: QuantityDay[]
  holdingPeriods?: HoldingPeriod[]
  valuedQuantityDays?: QuantityDay[] // query-only; never persisted
  liabilityChanges?: LiabilityChange[]
  snapshots: Snapshot[]
}

export const emptyHistory = (): History => ({ changes: [], snapshots: [] })

export function localDate(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Positions are matched by what they are (a currency balance or a ticker), not by id,
// so re-importing a spreadsheet does not read as removing and re-adding everything.
export const keyOf = (p: Position) => `${p.type}:${p.type === 'cash' ? p.currency : p.symbol.toUpperCase()}`
// The same key for a change log entry, whose symbol is the currency for a balance.
export const changeKey = (c: { type: string; symbol: string }) => `${c.type}:${c.symbol.toUpperCase()}`

function states(a: Account | undefined): Map<string, { p: Position; s: PositionState }> {
  const m = new Map<string, { p: Position; s: PositionState }>()
  for (const p of a?.positions ?? []) {
    const k = keyOf(p)
    const prev = m.get(k)
    m.set(k, { p, s: { quantity: (prev?.s.quantity ?? 0) + p.quantity, price: p.price } })
  }
  return m
}

// What the user changed between two saved versions. Prices that moved with the market
// are not edits (the daily snapshot captures them); a price typed by hand is.
export function diffPositions(prev: WealthData, next: WealthData, at: string): Change[] {
  const changes: Change[] = []
  const ids = new Set([...prev.accounts.map((a) => a.id), ...next.accounts.map((a) => a.id)])
  for (const id of ids) {
    const pa = prev.accounts.find((a) => a.id === id)
    const na = next.accounts.find((a) => a.id === id)
    const before = states(pa)
    const after = states(na)
    for (const k of new Set([...before.keys(), ...after.keys()])) {
      const b = before.get(k)
      const n = after.get(k)
      const p = (n ?? b)!.p
      const edited =
        !b || !n || b.s.quantity !== n.s.quantity || (p.type === 'holding' && n.p.priceManual && b.s.price !== n.s.price)
      if (!edited) continue
      const statementDate=p.type==='cash'&&n&&n.s.quantity===n.p.quantity?statementChangeDate(b?.p,n.p):undefined
      changes.push({
        ...(statementDate && {statementDate}),
        at,
        accountId: id,
        account: (na ?? pa)!.name,
        type: p.type,
        symbol: p.type === 'cash' ? p.currency : p.symbol,
        currency: p.currency,
        before: b?.s ?? null,
        after: n?.s ?? null,
      })
    }
  }
  return changes
}

export function snapshotOf(data: WealthData, at: string): Snapshot {
  const categories: Record<string, number> = {}
  for (const a of data.accounts) {
    for (const p of a.positions) {
      const v = baseValue(data, p)
      if (Number.isFinite(v)) {
        const category = allocationCategory(a, p)
        categories[category] = (categories[category] ?? 0) + v
      }
    }
  }
  const accounts = data.accounts.map((a) => ({ id: a.id, name: a.name, value: accountBaseValue(data, a) }))
  const totals = balanceSheet(data, at)
  return {
    date: localDate(at), at, total: accounts.reduce((s, a) => s + a.value, 0), accounts, categories, valuation: captureValuation(data, at),
    ...(data.liabilities !== undefined && { liabilityTotal: totals.liabilities, netWorth: totals.net, ...(data.liabilities?.some(d => d.schedule) && { liabilityEstimated: true }) }),
  }
}

// When each balance or holding first appeared: new ones get this save's time; ones saved
// earlier get the time the change log last recorded them being added, if it did.
function stampAdded(saved: WealthData | null, next: WealthData, changes: Change[], at: string): WealthData['accounts'] {
  return next.accounts.map((a) => {
    if (a.positions.every((p) => p.addedAt)) return a
    const before = new Set(saved?.accounts.find((x) => x.id === a.id)?.positions.map(keyOf) ?? [])
    const positions = a.positions.map((p) => {
      if (p.addedAt) return p
      const key = keyOf(p)
      if (!before.has(key)) return { ...p, addedAt: at }
      const added = changes
        .filter((c) => c.accountId === a.id && !c.before && c.after && changeKey(c) === key)
        .reduce<string | undefined>((latest, c) => (!latest || c.at > latest ? c.at : latest), undefined)
      return added ? { ...p, addedAt: added } : p
    })
    return { ...a, positions }
  })
}

function upsert(snapshots: Snapshot[], s: Snapshot): Snapshot[] {
  return [...snapshots.filter((x) => x.date !== s.date), s].sort((x, y) => x.date.localeCompare(y.date))
}

// Accounts that a day's records leave unknown are filled with earlier values, so that a record
// naming only some accounts (a bank statement balance, one single-day entry) or a missing quote
// does not blank the whole day. What the day records always counts as it is:
// - an account with no known entry ('no-record', or 'no-quote' when its quantities are known but
//   not priced) takes the original snapshot of that day, else its latest earlier value, else 0
//   (a known quantity without a quote and without an earlier value keeps the day unknown);
// - an account with some known entries ('partial') keeps them, and each other entry takes its
//   own latest earlier value, else 0 for an unknown quantity (an unpriced one keeps the day unknown);
// - on a day that names only some accounts, accounts of the previous point that the day does not
//   name at all (an account deleted since, for example) keep that value too.
// `filled` lists these accounts with where their value came from, for the views; nothing is saved.
function fillUnknownAccounts(points: HistoricalPoint[], days: Map<string, QuantityDay>, data: WealthData): HistoricalPoint[] {
  const snapshots = new Map(data.history.snapshots.map(s => [s.date, s]))
  const lastAccount = new Map<string, { value: number; date: string }>()
  const lastAccountCategories = new Map<string, { date: string; total: number; categories: [string, number][] }>()
  const lastEntry = new Map<string, { value: number; date: string }>()
  const categoryOf = new Map(data.accounts.map(a => [a.id, a.category]))
  const mixedAccounts = new Set(
    data.accounts
      .filter(a => new Set(a.positions.map(p => allocationCategory(a, p))).size > 1)
      .map(a => a.id),
  )
  const sameTotal = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b))
  const addSplit = (map: Map<string, number>, cat: string, v: number) => map.set(cat, (map.get(cat) ?? 0) + v)
  let previous: HistoricalPoint | undefined
  return points.map(point => {
    const day = days.get(point.date), original = snapshots.get(point.date)
    const sparse = !!day && !day.inventory && !day.completion && !!day.sparse
    const missing = sparse ? previous?.accounts.filter(a => a.value && !point.accounts.some(x => x.id === a.id)) ?? [] : []
    const dayAccountCategories = new Map<string, [string, number][]>()
    let result = point
    if (day && (point.total === null || missing.length)) {
      const accounts = [...point.accounts]
      const add = (a: { id: string; name: string }) => { if (!accounts.some(x => x.id === a.id)) accounts.push({ id: a.id, name: a.name, value: null }) }
      if (!day.inventory) for (const a of original?.accounts ?? []) add(a)
      for (const a of missing) add(a)
      const filled: Filled[] = []
      const categories: Record<string, number> = Object.create(null)
      const addCategory = (category: string, value: number) => { categories[category] = (categories[category] ?? 0) + value }
      const known = accounts.map(a => {
        const entries = day.entries.filter(e => e.accountId === a.id)
        if (a.value !== null) {
          const split = new Map<string, number>()
          let sum = 0
          for (const e of entries) {
            const v = entryValue(e) ?? 0
            addCategory(e.category, v)
            addSplit(split, e.category, v)
            sum += v
          }
          if (entries.length && sameTotal(sum, a.value)) dayAccountCategories.set(a.id, [...split.entries()])
          return a
        }
        const valued = entries.filter(e => entryValue(e) !== null)
        if (!valued.length) {
          // A quantity known but not priced (or not convertible across a split) is not "no record".
          const unpriced = entries.some(e => e.quantity !== null || e.error)
          const same = original?.accounts.find(x => x.id === a.id), prior = lastAccount.get(a.id)
          const value = same ? same.value : prior ? prior.value : unpriced ? NaN : 0
          const from = same ? point.date : prior?.date ?? null
          // Per-entry share of the carried value, for the views: each entry's own value on that
          // date when the day recorded all of them, else the whole value for a single entry.
          const own = entries.map(e => ({ key: instrumentKey(e), last: lastEntry.get(instrumentKey(e)) }))
          const parts = from === null || !Number.isFinite(value) ? []
            : own.length && own.every(o => o.last?.date === from) ? own.map(o => ({ key: o.key, value: o.last!.value, date: from }))
            : own.length === 1 ? [{ key: own[0].key, value, date: from }] : []
          filled.push({ id: a.id, from, reason: unpriced ? 'no-quote' : 'no-record', ...(parts.length && { parts }) })
          if (entries.length > 0) {
            const entryCats = new Set(entries.map(e => e.category))
            if (parts.length === entries.length && sameTotal(parts.reduce((s, p) => s + p.value, 0), value)) {
              const split = new Map<string, number>()
              entries.forEach((e, i) => {
                addCategory(e.category, parts[i].value)
                addSplit(split, e.category, parts[i].value)
              })
              dayAccountCategories.set(a.id, [...split.entries()])
            } else if (entryCats.size === 1) {
              addCategory(entries[0].category, value)
              if (Number.isFinite(value)) dayAccountCategories.set(a.id, [[entries[0].category, value]])
            } else {
              addCategory('未分類', value)
            }
          } else {
            const priorCats = lastAccountCategories.get(a.id)
            if (priorCats && from === priorCats.date && sameTotal(priorCats.total, value)) {
              for (const [cat, v] of priorCats.categories) addCategory(cat, v)
              dayAccountCategories.set(a.id, priorCats.categories)
            } else if (mixedAccounts.has(a.id) || (priorCats && priorCats.categories.length > 1)) {
              addCategory('未分類', value)
            } else {
              const singleCat = categoryOf.get(a.id) ?? '未分類'
              addCategory(singleCat, value)
              if (Number.isFinite(value)) dayAccountCategories.set(a.id, [[singleCat, value]])
            }
          }
          return { ...a, value }
        }
        let value = 0, from: string | null = null
        const parts: { key: string; value: number; date: string }[] = []
        const split = new Map<string, number>()
        for (const e of entries) {
          const v = entryValue(e)
          if (v !== null) { value += v; addCategory(e.category, v); addSplit(split, e.category, v); continue }
          const prior = lastEntry.get(instrumentKey(e))
          const carried = prior ? prior.value : e.quantity === null && !e.error ? 0 : NaN
          if (prior && (!from || prior.date > from)) from = prior.date
          if (carried) parts.push({ key: instrumentKey(e), value: carried, date: prior!.date })
          value += carried
          addCategory(e.category, carried)
          if (Number.isFinite(carried)) addSplit(split, e.category, carried)
        }
        if (Number.isFinite(value)) dayAccountCategories.set(a.id, [...split.entries()])
        filled.push({ id: a.id, from, reason: 'partial', ...(parts.length && { parts }) })
        return { ...a, value }
      })
      const total = known.reduce((sum, a) => sum + (a.value ?? 0), 0)
      if (filled.length && Number.isFinite(total)) result = { ...point, total, accounts: known, categories, filled, netWorth: point.liabilityTotal === null ? null : total - (point.liabilityTotal ?? 0) }
    } else if (day) {
      for (const a of result.accounts) {
        if (a.value === null) continue
        const entries = day.entries.filter(e => e.accountId === a.id)
        if (!entries.length) continue
        const split = new Map<string, number>()
        let sum = 0
        for (const e of entries) {
          const v = entryValue(e)
          if (v === null) { sum = NaN; break }
          addSplit(split, e.category, v)
          sum += v
        }
        if (sameTotal(sum, a.value)) dayAccountCategories.set(a.id, [...split.entries()])
      }
    }
    // Carried values are not new evidence; same-day snapshots and partly known accounts are.
    const carried = new Set(result.filled?.filter(f => f.reason !== 'partial' && f.from !== result.date).map(f => f.id))
    for (const a of result.accounts) if (a.value !== null && !carried.has(a.id)) {
      lastAccount.set(a.id, { value: a.value, date: result.date })
      const cats = dayAccountCategories.get(a.id)
      if (cats) lastAccountCategories.set(a.id, { date: result.date, total: a.value, categories: cats })
    }
    for (const e of day?.entries ?? []) {
      const v = entryValue(e)
      if (v !== null) lastEntry.set(instrumentKey(e), { value: v, date: result.date })
      if (!mixedAccounts.has(e.accountId)) categoryOf.set(e.accountId, categoryOf.get(e.accountId) ?? e.category)
    }
    previous = result
    return result
  })
}

// Shared history source: original snapshots plus current today, with explicit
// quantity days taking precedence. Accounts a day leaves unknown are filled (fillUnknownAccounts).
export function totalPoints(data: WealthData, now: string): HistoricalPoint[] {
  const today = snapshotOf(data, now)
  const byDate = new Map<string, HistoricalPoint>(data.history.snapshots.map(s => [s.date, s]))
  byDate.set(today.date, today)
  const days = new Map<string, QuantityDay>()
  for (const day of data.history.valuedQuantityDays ?? expandPeriodDays(data,now)) {
    const original = data.history.snapshots.find(s => s.date === day.date)
    if (day.periodDerived && original || isUnrecordedPartialDay(day)) continue
    // Today's manual asset quantities must still use today's live debt estimate.
    // Past days retain the recorded debt (including unknown), never backfill it.
    const basis = day.date === today.date ? { ...(original ?? today), liabilityTotal: today.liabilityTotal, netWorth: today.netWorth, liabilityEstimated: today.liabilityEstimated } : original
    byDate.set(day.date, quantityPoint(day, basis))
    days.set(day.date, day)
  }
  const sorted = [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date))
  return fillUnknownAccounts(sorted, days, data).map(point => {
    const liabilityTotal = point.liabilityTotal === undefined ? 0 : point.liabilityTotal
    return { ...point, liabilityAssumed: point.liabilityAssumed ?? point.liabilityTotal === undefined, liabilityTotal, netWorth: point.netWorth === null || point.total === null || liabilityTotal === null ? null : point.total - liabilityTotal }
  })
}

// The edits a save would record, for review before saving.
export const pendingChanges = (saved: WealthData | null, data: WealthData): Change[] =>
  diffPositions(saved ?? { ...data, accounts: [] }, data, new Date().toISOString())

// Puts one balance or holding back the way it was at the last save.
// Returns null when the account itself was deleted (cancel the save to get it back).
export function revertChange(saved: WealthData | null, data: WealthData, c: Change): WealthData | null {
  const current = data.accounts.find((a) => a.id === c.accountId)
  if (!current) return null
  const key = `${c.type}:${c.type === 'cash' ? c.currency : c.symbol.toUpperCase()}`
  const original = (saved?.accounts.find((a) => a.id === c.accountId)?.positions ?? []).filter((p) => keyOf(p) === key)
  const i = current.positions.findIndex((p) => keyOf(p) === key)
  const others = current.positions.filter((p) => keyOf(p) !== key)
  // Keep the position where it was in the list.
  const at = i >= 0 ? i : others.length
  const positions = [...others.slice(0, at), ...original, ...others.slice(at)]
  return { ...data, accounts: data.accounts.map((a) => (a.id === current.id ? { ...a, positions } : a)) }
}

// Share of the earlier quantity that changed; Infinity for something added or removed.
export function changeRatio(c: Change): number {
  if (!c.before || !c.after) return Infinity
  if (c.before.quantity === 0) return c.after.quantity === 0 ? 0 : Infinity
  return Math.abs(c.after.quantity - c.before.quantity) / Math.abs(c.before.quantity)
}

// Adds this save to the history: the edits since the last saved version, and today's snapshot.
// `saved` is the version currently in Drive (null before the first save).
export function recordSave(saved: WealthData | null, next: WealthData): WealthData {
  // Validate and allowlist the independent ledger again at the persistence boundary.
  // Do not introduce optional fields into legacy files or touch asset/history inputs.
  if (next.bankTransactionAccounts !== undefined || next.bankTransactions !== undefined || next.bankCategoryRules !== undefined) {
    const ledger = validateBankLedger(next.bankTransactionAccounts === undefined ? [] : next.bankTransactionAccounts, next.bankTransactions === undefined ? [] : next.bankTransactions, next.bankCategoryRules === undefined ? [] : next.bankCategoryRules)
    next = { ...next,
      ...(next.bankTransactionAccounts !== undefined && { bankTransactionAccounts: ledger.accounts }),
      ...(next.bankTransactions !== undefined && { bankTransactions: ledger.transactions }),
      ...(next.bankCategoryRules !== undefined && { bankCategoryRules: ledger.rules }),
    }
  }
  if(next.bankStatementBalances!==undefined)next={...next,bankStatementBalances:parseBankStatementBalances(next.bankStatementBalances,next.bankTransactionAccounts??[])}
  const at = next.updatedAt
  let snapshots = next.history.snapshots
  // Files saved before history existed: keep their last state as the starting point.
  if (saved && saved.accounts.length && snapshots.length === 0 && localDate(saved.updatedAt) !== localDate(at)) {
    const baseline = snapshotOf(saved, saved.updatedAt)
    // This retrospective aggregate is not evidence captured at the old save time.
    delete baseline.valuation
    snapshots = [baseline]
  }
  const changes = [...next.history.changes, ...diffPositions(saved ?? { ...next, accounts: [] }, next, at)]
  const stamped: WealthData = { ...next, version: dataVersion(next, { minimumVersion: 2 }), liabilities: next.liabilities ?? [], accounts: stampAdded(saved, next, changes, at) }
  return {
    ...stamped,
    history: {
      ...(next.history.holdingPeriods !== undefined && { holdingPeriods: next.history.holdingPeriods }),
      ...(next.history.quantityDays !== undefined && { quantityDays: next.history.quantityDays }),
      changes,
      liabilityChanges: [...(next.history.liabilityChanges ?? []), ...diffLiabilities(saved, next, at)],
      snapshots: next.accounts.length || next.liabilities?.length || snapshots.length || saved?.accounts.length || saved?.liabilities?.length
        // Today's entered quantities live in quantityDays and still win over this snapshot;
        // the snapshot keeps today's debt so later days can still show it.
        ? upsert(snapshots, snapshotOf(stamped, at)) : snapshots,
    },
  }
}

// Read side of parseWealthData: an absent history is fine, a malformed one is not.
export function parseHistory(raw: unknown, fail: (why: string) => never): History {
  if (raw === undefined) return emptyHistory()
  const h = (typeof raw === 'object' && raw !== null ? raw : fail('history 不是物件')) as Record<string, unknown>
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const isStr = (v: unknown): v is string => typeof v === 'string'
  const state = (v: unknown, where: string): PositionState | null => {
    if (v === null) return null
    const s = v as Record<string, unknown>
    if (typeof v !== 'object' || !isNum(s.quantity) || !isNum(s.price)) fail(`${where}格式不正確`)
    return { quantity: s.quantity as number, price: s.price as number }
  }
  const changes = (Array.isArray(h.changes) ? h.changes : []).map((item: unknown, i): Change => {
    const where = `第 ${i + 1} 筆異動紀錄`
    const c = (typeof item === 'object' && item !== null ? item : fail(`${where}不是物件`)) as Record<string, unknown>
    if (!isStr(c.at) || !isStr(c.accountId) || !isStr(c.symbol)) fail(`${where}缺少欄位`)
    if(c.statementDate!==undefined&&(!isStr(c.statementDate)||!validDate(c.statementDate)||c.type!=='cash'||!c.after))fail(`${where}的帳單日期格式不正確`)
    return {
      ...(c.statementDate!==undefined && {statementDate:c.statementDate as string}),
      at: c.at as string,
      accountId: c.accountId as string,
      account: isStr(c.account) ? c.account : '',
      type: c.type === 'holding' ? 'holding' : 'cash',
      symbol: c.symbol as string,
      currency: isStr(c.currency) ? c.currency : '',
      before: state(c.before ?? null, `${where}的 before `),
      after: state(c.after ?? null, `${where}的 after `),
    }
  })
  if (h.liabilityChanges !== undefined && !Array.isArray(h.liabilityChanges)) fail('負債異動紀錄必須是陣列')
  const liabilityChanges = ((h.liabilityChanges ?? []) as unknown[]).map((item): LiabilityChange => {
    if (typeof item !== 'object' || item === null) return fail('負債異動紀錄不是物件')
    const c = item as Record<string, unknown>
    if (!isStr(c.at) || !isStr(c.liabilityId)) fail('負債異動紀錄缺少欄位')
    const read = (v: unknown) => {
      if (v === null) return null
      try { return parseLiability(v) } catch { return fail('負債異動紀錄格式不正確') }
    }
    const before = read(c.before), after = read(c.after)
    if ((!before && !after) || (before && before.id !== c.liabilityId) || (after && after.id !== c.liabilityId)) fail('負債異動紀錄識別碼不符')
    return { at: c.at as string, liabilityId: c.liabilityId as string, before, after }
  })
  const snapshots = (Array.isArray(h.snapshots) ? h.snapshots : []).map((item: unknown, i): Snapshot => {
    const where = `第 ${i + 1} 筆每日紀錄`
    const s = (typeof item === 'object' && item !== null ? item : fail(`${where}不是物件`)) as Record<string, unknown>
    if (!isStr(s.date) || !isNum(s.total) || !Array.isArray(s.accounts)) fail(`${where}缺少欄位`)
    const categories: Record<string, number> = {}
    if (typeof s.categories === 'object' && s.categories !== null) {
      for (const [k, v] of Object.entries(s.categories)) if (isNum(v)) categories[k] = v
    }
    if (s.liabilityEstimated !== undefined && typeof s.liabilityEstimated !== 'boolean') fail(`${where}的負債預估標記不正確`)
    for (const key of ['liabilityTotal', 'netWorth']) {
      if (s[key] !== undefined && s[key] !== null && !isNum(s[key])) fail(`${where}的負債／淨資產格式不正確`)
    }
    if (typeof s.liabilityTotal === 'number' && s.liabilityTotal < 0) fail(`${where}的負債不可為負值`)
    return {
      ...(s.valuation !== undefined && { valuation: parseValuation(s.valuation, fail) }),
      ...(s.liabilityEstimated !== undefined && { liabilityEstimated: s.liabilityEstimated as boolean }),
      ...(s.liabilityTotal !== undefined && { liabilityTotal: s.liabilityTotal as number | null }),
      ...(s.netWorth !== undefined && { netWorth: s.netWorth as number | null }),
      date: s.date as string,
      at: isStr(s.at) ? s.at : (s.date as string),
      total: s.total as number,
      accounts: (s.accounts as unknown[]).map((a) => {
        const r = a as Record<string, unknown>
        if (typeof a !== 'object' || a === null || !isStr(r.id) || !isNum(r.value)) fail(`${where}的帳戶格式不正確`)
        return { id: r.id as string, name: isStr(r.name) ? r.name : '', value: r.value as number }
      }),
      categories,
    }
  })
  if (snapshots.some(s => !validDate(s.date)) || new Set(snapshots.map(s => s.date)).size !== snapshots.length) fail('每日紀錄日期無效或重複')
  let quantityDays: QuantityDay[] | undefined
  try { if (h.quantityDays !== undefined) quantityDays = parseQuantityDays(h.quantityDays) } catch (e) { fail(e instanceof Error ? e.message : '歷史數量格式不正確') }
  let holdingPeriods: HoldingPeriod[] | undefined
  try { if (h.holdingPeriods !== undefined) holdingPeriods = parseHoldingPeriods(h.holdingPeriods) } catch (e) { fail(e instanceof Error ? e.message : '持有期間格式不正確') }
  return { changes, liabilityChanges, ...(holdingPeriods !== undefined && {holdingPeriods}), ...(quantityDays !== undefined && { quantityDays }), snapshots: snapshots.sort((x, y) => x.date.localeCompare(y.date)) }
}
