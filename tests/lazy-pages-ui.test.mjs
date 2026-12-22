import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'
import { act, createElement } from 'react'
import { statementKeyStore } from './helpers/statement-key-store.mjs'
import { createFakeDrive } from './helpers/fake-drive.mjs'

// Drive split data (version 15) in the app: a page that needs part files waits for them, and
// a backup holds every record.

let server, dom, root, App, model, auth, store, local, createRoot
const originalFetch = globalThis.fetch
const token = { value: 'test-token', expiresAt: Date.now() + 3600_000 }
const profile = { sub: 'account-a', email: 'a@example.com', name: 'Alice' }
let downloads = []
before(async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://wealthline.test/app' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'Event', 'MouseEvent', 'PopStateEvent', 'localStorage', 'sessionStorage']) globalThis[key] = dom.window[key]
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  window.scrollTo = () => {}
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  App = (await server.ssrLoadModule('/src/App.tsx')).default
  model = await server.ssrLoadModule('/src/model.ts')
  auth = await server.ssrLoadModule('/src/google/auth.ts')
  store = await server.ssrLoadModule('/src/google/driveStore.ts')
  local = await server.ssrLoadModule('/src/localStore.ts')
})
beforeEach(() => {
  globalThis.confirm = () => true
  globalThis.indexedDB = statementKeyStore()
  downloads = []
  URL.createObjectURL = (blob) => { downloads.push(blob); return 'blob:test' }
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () { downloads.at(-1).name = this.download }
})
afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
  globalThis.fetch = originalFetch
  localStorage.clear()
  sessionStorage.clear()
  delete globalThis.indexedDB
  delete globalThis.confirm
  window.history.replaceState(null, '', '/app')
})
after(async () => { await server.close(); dom.window.close() })

const render = async () => {
  root = createRoot(document.getElementById('root'))
  await act(async () => { root.render(createElement(App)) })
}
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent === text || b.getAttribute('aria-label') === text)
const click = async (element) => { assert.ok(element); await act(async () => element.click()) }
// The page buttons open the shared import entry; each kind's own import screen stays at its URL.
const openKindImport = async (path) => { await act(async () => { window.history.pushState(null, '', path); window.dispatchEvent(new PopStateEvent('popstate')) }); await settle() }
const main = () => document.querySelector('main').textContent

const snapshot = (date, total = 100) => ({ date, at: `${date}T04:00:00.000Z`, total, accounts: [], categories: {} })
const fixture = () => ({
  ...model.emptyData(),
  version: 13,
  updatedAt: new Date().toISOString(),
  fxRates: { USD: 32 },
  fxUpdatedAt: new Date().toISOString(),
  accounts: [{ id: 'bank', name: 'Bank A', category: '現金與外幣活存', country: 'TW', positions: [{ id: 'p1', type: 'cash', symbol: '', currency: 'TWD', quantity: 100, price: 1 }] }],
  expenses: [{ id: 'e1', date: '2026-01-05', description: 'Coffee shop', amount: 10, currency: 'TWD', card: 'Card' }],
  bankTransactionAccounts: [{ id: 'acct', label: 'Main ledger', bank: 'Bank' }],
  bankTransactions: [{ id: 't1', accountId: 'acct', date: '2026-07-01', description: 'Salary transfer', currency: 'TWD', direction: 'credit', amount: 5 }],
  bankCategoryRules: [],
  history: { changes: [], liabilityChanges: [], snapshots: [snapshot('2025-03-10'), snapshot('2025-03-20'), snapshot('2025-06-01')] },
})

// Puts `data` on a fake Drive split into parts, and lets the app sign in to it. Reads of the
// part files of a group wait while that group is held.
async function splitDrive(data = fixture()) {
  const drive = createFakeDrive()
  drive.seed(data)
  globalThis.fetch = drive.fetch
  const opened = await store.loadDrive(token, model.parseWealthData)
  await store.saveDrive(token, opened.data, opened.state)
  const gates = new Map()
  const reads = []
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('userinfo')) return Response.json(profile)
    const id = String(url).match(/\/drive\/v2\/files\/([^/?]+)\?alt=media/)?.[1]
    const name = id && drive.files.get(id)?.appProperties.part
    if (name) {
      reads.push(name)
      await gates.get(name.split('-')[0])?.promise
    }
    return drive.fetch(url, init)
  }
  auth.storeSession({ token, profile })
  return {
    drive,
    reads,
    hold(group) { let release; gates.set(group, { promise: new Promise((r) => { release = r }), release }) },
    async release(group) { gates.get(group).release(); gates.delete(group); await settle() },
  }
}
const open = async (path) => {
  window.history.replaceState(null, '', path)
  await render()
  await settle()
}

test('the expense page waits for the transaction parts before it shows', async () => {
  const drive = await splitDrive()
  drive.hold('ledger')
  await open('/expenses')
  assert.match(main(), /正在載入消費明細與銀行流水/)
  assert.doesNotMatch(main(), /Coffee shop/)
  assert.equal(button('匯入信用卡帳單'), undefined, 'the page itself is not shown yet')
  await drive.release('ledger')
  assert.doesNotMatch(main(), /正在載入/)
  await click(button('清單'))
  assert.match(main(), /Coffee shop/)
})

test('the history page waits for the earlier years before it shows', async () => {
  const drive = await splitDrive()
  drive.hold('history')
  await open('/history')
  assert.match(main(), /正在載入往年歷史/)
  assert.equal(document.querySelector('[data-history-entry]'), null)
  await drive.release('history')
  assert.doesNotMatch(main(), /正在載入/)
  assert.ok(document.querySelector('[data-history-entry]'))
})

test('an account detail page waits for the earlier years before it shows', async () => {
  const drive = await splitDrive()
  drive.hold('history')
  await open('/accounts/bank')
  assert.match(main(), /正在載入往年歷史/)
  assert.doesNotMatch(main(), /Bank A/)
  await drive.release('history')
  assert.match(main(), /Bank A/)
})

test('bank records show before earlier years are loaded, and import waits for balance history', async () => {
  const drive = await splitDrive()
  drive.hold('history')
  await open('/bank-transactions')
  await click(button('清單'))
  assert.doesNotMatch(main(), /正在載入往年歷史/)
  assert.match(main(), /Salary transfer/)
  assert.ok(!drive.reads.some(name=>name.startsWith('history-')))
  await openKindImport('/bank-transactions/import')
  assert.match(main(), /正在載入往年歷史/)
  assert.equal(document.querySelector('.bank-import form'), null)
  await drive.release('history')
  assert.doesNotMatch(main(), /正在載入/)
  assert.ok(document.querySelector('.bank-import form'))
  await click(button('取消匯入'))
  assert.match(main(), /Salary transfer/)
})

test('cashflow loads summary-backed ledger details and month navigation reaches the paginated bank list without loading history', async () => {
  const data = fixture()
  data.bankTransactions = Array.from({ length: 120 }, (_, i) => ({ ...data.bankTransactions[0], id: `monthly-${i}`, description: `Salary transfer ${i}`, classification: { kind: 'income', category: '薪資' } }))
  const drive = await splitDrive(data)
  drive.hold('ledger')
  drive.hold('history')
  await open('/cashflow')
  assert.ok(drive.reads.some(name => name.startsWith('ledger-')), 'Cashflow needs real ledger rows even when monthly summaries exist')
  assert.ok(!drive.reads.some(name => name.startsWith('history-')))
  assert.match(main(), /正在載入明細/)
  assert.doesNotMatch(main(), /Salary transfer 0/)
  const site = await server.ssrLoadModule('/src/site.ts')
  await act(() => site.navigate('/app'))
  await settle()
  assert.match(document.querySelector('[aria-label="收支資料狀態"]').textContent, /明細尚未載入.*核對狀態待確認/)
  assert.doesNotMatch(document.querySelector('[aria-label="收支資料狀態"]').textContent, /已人工核對|儲蓄率\s*\d+%/)
  await act(() => site.navigate('/cashflow'))
  await settle()
  await drive.release('ledger')
  const month = n => [...document.querySelectorAll('.cashflow-bar')].find(b => b.querySelector('.cashflow-bar-label').textContent === `${n} 月`)
  await click(month(1))
  assert.match(main(), /Coffee shop/)
  assert.doesNotMatch(main(), /Salary transfer 0/)
  await click(month(7))
  assert.equal(document.querySelectorAll('.cashflow-bar').length, 12)
  assert.equal(document.querySelectorAll('.bank-record').length, 100)
  assert.match(document.querySelector('[data-filtered-total]').textContent, /收入 600.00/)
  await click(document.querySelector('[aria-label="明細分頁"] button:last-child'))
  assert.equal(document.querySelectorAll('.bank-record').length, 20)
  await click(button('前往銀行流水頁編輯 →'))
  assert.equal(window.location.pathname, '/bank-transactions')
  await click(button('清單'))
  assert.equal(document.querySelectorAll('.bank-record').length, 100)
  await click(button('銀行流水下一頁'))
  assert.equal(document.querySelectorAll('.bank-record').length, 20)
  const filter = document.querySelector('[aria-label="流水月份篩選"]')
  await act(() => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(filter, '2026-07')
    filter.dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.equal(document.querySelectorAll('.bank-record').length, 100)
  assert.match(document.querySelector('[aria-label="銀行流水分頁"]').textContent, /第 1／2 頁/)
  assert.ok(!drive.reads.some(name => name.startsWith('history-')))
  await openKindImport('/bank-transactions/import')
  assert.match(main(), /正在載入往年歷史/)
  assert.equal(document.querySelector('.bank-import form'), null)
  await drive.release('history')
  assert.ok(document.querySelector('.bank-import form'))
  await click(button('取消匯入'))
  assert.equal(document.querySelectorAll('.bank-record').length, 100)
})

test('the overview shows the archived years from the summary without reading them', async () => {
  const drive = await splitDrive()
  await open('/app')
  assert.deepEqual(drive.reads, [])
  const dates = [...document.querySelectorAll('.timeline-controls select option')].map((o) => o.value)
  assert.ok(dates.includes('2025-03-20') && dates.includes('2025-06-01'), dates.join())
  assert.ok(!dates.includes('2025-03-10'), 'one point per month')
})

test('nested cashflow selects summary-only months and all periods without loading detail parts', async () => {
  const drive = await splitDrive()
  await open('/app')
  await click(document.querySelector('.cashflow-period-trigger'))
  const currentYear=()=>Number(document.querySelector('.cashflow-picker-year strong').textContent.replace(' 年',''))
  while(currentYear()!==2026) await click(button(currentYear()>2026?'前一年':'後一年'))
  const january=document.querySelector('.cashflow-month-grid button[aria-label="1 月，有紀錄"]')
  assert.ok(january)
  await click(january)
  assert.equal(document.querySelector('[data-cashflow-metric="consumption"]').textContent,'10')
  assert.equal(document.querySelector('[data-cashflow-metric="difference"]').textContent,'-10')
  await click(button('全部期間'))
  assert.equal(document.querySelector('[data-cashflow-metric="consumption"]').textContent,'10')
  assert.match(document.querySelector('.cashflow-currency-heading').textContent,/2 筆紀錄/)
  assert.deepEqual(drive.reads,[])
})

test('the account menu downloads a full backup with every part, which local mode accepts', async () => {
  const drive = await splitDrive()
  await open('/app')
  assert.deepEqual(drive.reads, [])
  await click(button('下載完整備份'))
  await settle()
  assert.equal(downloads.length, 1)
  const text = await downloads[0].text()
  const { data: restored } = await local.readDataFile(new File([text], downloads[0].name))
  assert.deepEqual(restored.expenses.map((e) => e.id), ['e1'])
  assert.deepEqual(restored.bankTransactions.map((t) => t.id), ['t1'])
  // Opening may also have recorded today's snapshot.
  assert.deepEqual(restored.history.snapshots.map((s) => s.date).filter((d) => d < '2026').sort(), ['2025-03-10', '2025-03-20', '2025-06-01'])
})

test('failed full backup explains missing Drive part inside data management and downloads nothing', async () => {
  await splitDrive()
  await open('/app')
  const workingFetch = globalThis.fetch
  globalThis.fetch = (url, init) => String(url).includes('alt=media')
    ? Promise.reject(new Error('part unavailable')) : workingFetch(url, init)
  await click(document.querySelector('summary[aria-label="帳號選單"]'))
  await click(button('資料與隱私'))
  const dialog = document.querySelector('dialog[aria-labelledby="data-privacy-title"]')
  await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === '下載完整備份'))
  await settle()
  assert.ok(dialog.open)
  assert.match(dialog.querySelector('[role="alert"]')?.textContent ?? '', /沒有下載備份：part unavailable/)
  assert.equal(downloads.length, 0)
})

test('a part file Drive no longer lists: the user may open the rest, which says what is missing, or stop', async () => {
  const drive = await splitDrive()
  drive.drive.parts().find((f) => f.appProperties.part === 'ledger-2026-Q1').trashed = true
  const asked = []
  globalThis.confirm = (text) => { asked.push(text); return false }
  await open('/app')
  assert.match(asked[0], /找不到分檔 wealthline-ledger-2026-Q1\.json.*要先開啟其他資料嗎/s)
  assert.equal(document.querySelector('.banner.warn'), null, 'declined: nothing is opened')
  assert.ok(document.querySelector('button.google.returning'), 'back to the resume button')

  if (root) await act(() => root.unmount())
  globalThis.confirm = (text) => { asked.push(text); return true }
  await open('/expenses')
  assert.match(document.querySelector('.banner.warn')?.textContent ?? '', /wealthline-ledger-2026-Q1\.json.*垃圾桶還原/)
  assert.doesNotMatch(main(), /Coffee shop/)
  // A backup says it leaves the missing records out before downloading.
  await click(button('下載完整備份'))
  await settle()
  assert.match(asked.at(-1), /備份不會包含這些分檔中的紀錄/)
  assert.equal(downloads.length, 1)
})

test('the Drive main file itself is refused as a backup', async () => {
  const drive = await splitDrive()
  const text = drive.drive.dataFile().text
  await assert.rejects(local.readDataFile(new File([text], 'we-wealth-data.json')), /主檔.*下載完整備份/)
})

// Harvey's case (2026-10-12): an unclassified income row in August, with a main file counted the old way.
test('the overview recounts an old summary and shows an unclassified August income without loading the parts', async () => {
  const data = fixture()
  data.bankTransactions = [{ id: 't8', accountId: 'acct', date: '2026-08-15', description: '跨行轉入', currency: 'TWD', direction: 'credit', amount: 3000 }]
  const drive = await splitDrive(data)
  const file = drive.drive.dataFile()
  const mainFile = JSON.parse(file.text)
  const old = Object.values(mainFile.summary.parts).flatMap((p) => p.cashflow ?? []).find((m) => m.month === '2026-08')
  Object.assign(old.totals, { income: 0, incomeCategories: [] })
  mainFile.summary.rules = 'counted-the-old-way'
  file.text = JSON.stringify(mainFile, null, 2)
  await open('/app')
  assert.match(document.querySelector('.cashflow-period-trigger').textContent, /2026 年 8 月/)
  assert.equal(document.querySelector('[data-cashflow-metric="income"]').textContent, '3,000')
  assert.match(document.querySelector('[data-cashflow-pending]').textContent, /1 筆銀行流水未分類/)
})

// The bank page reads the last three months first (driveStore.ts recentLedgerFrom); dates are
// relative to today, which the app reads from the clock.
const monthsAgo = (n, day = 15) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}` }
const partOf = (date) => `ledger-${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`
const bankRow = (id, date, accountId = 'acct') => ({ id, accountId, date, description: `Row ${id}`, currency: 'TWD', direction: 'debit', amount: 5 })
const quarterly = () => {
  const data = fixture()
  data.expenses = []
  data.bankTransactionAccounts = [{ id: 'acct', label: 'Main ledger', bank: 'Bank' }, { id: 'old', label: 'Old ledger', bank: 'Bank' }, { id: 'unused', label: 'Unused ledger', bank: 'Bank' }]
  data.bankTransactions = [bankRow('now', monthsAgo(0)), bankRow('recent', monthsAgo(1)), bankRow('half', monthsAgo(6)), bankRow('older', monthsAgo(15), 'old')]
  return data
}
const startsWith = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(text))
const ledgerReads = (drive) => [...new Set(drive.reads.filter((name) => name.startsWith('ledger-')))].sort()

// IntersectionObserver for the end of the bank list: `reachEnd` scrolls to it; with `endVisible`
// a new observer reports at once that the end is on screen (a short list), like a browser does.
const observers = new Set()
let endVisible = false
class FakeIntersectionObserver {
  constructor(callback) { this.callback = callback }
  observe(target) { this.target = target; observers.add(this); if (endVisible) setTimeout(() => observers.has(this) && this.callback([{ isIntersecting: true, target }]), 0) }
  unobserve() {}
  disconnect() { observers.delete(this) }
}
const reachEnd = () => act(async () => { for (const o of [...observers]) o.callback([{ isIntersecting: true, target: o.target }]) })
const withObserver = async (run) => {
  globalThis.IntersectionObserver = FakeIntersectionObserver
  endVisible = false
  observers.clear()
  try { await run() } finally { delete globalThis.IntersectionObserver; observers.clear() }
}
const partReads = (drive, name) => drive.reads.filter((n) => n === name).length

test('the bank page shows the last three months first and loads an earlier quarter when the list end is reached', () => withObserver(async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  await click(button('清單'))
  const recent = [partOf(monthsAgo(0)), partOf(monthsAgo(1))]
  assert.ok(ledgerReads(drive).every((name) => name >= partOf(monthsAgo(2))), ledgerReads(drive).join())
  assert.ok(recent.every((name) => ledgerReads(drive).includes(name)))
  assert.match(main(), /Row now/)
  assert.match(main(), /Row recent/)
  assert.doesNotMatch(main(), /Row half|Row older/)
  const notice = () => document.querySelector('.bank-scope')?.textContent ?? ''
  assert.match(notice(), /捲到底會載入更早的 2 筆/)
  assert.match(notice(), /只涵蓋已載入的月份/)
  assert.equal(startsWith('載入更早的流水'), undefined, 'no load button')
  assert.equal(button('全部載入'), undefined)
  // The sidebar badge counts the quarters not loaded from the summary.
  assert.equal(document.querySelector('.sidebar [title*="銀行流水未分類"]')?.textContent, '4')
  // Reaching the end twice before the load ends reads the next quarter once, and no further.
  const half = partOf(monthsAgo(6))
  for (let i = 0; !main().includes('Row half'); i++) {
    assert.ok(i < 5, 'the next quarter loads')
    await act(async () => { for (const o of [...observers]) { o.callback([{ isIntersecting: true, target: o.target }]); o.callback([{ isIntersecting: true, target: o.target }]) } })
    await settle()
  }
  assert.equal(partReads(drive, half), 1)
  assert.ok(!ledgerReads(drive).includes(partOf(monthsAgo(15))))
  assert.match(notice(), /捲到底會載入更早的 1 筆/)
}))

test('a filter that leaves the list end on screen keeps loading earlier quarters until it fills or none are left', () => withObserver(async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  await click(button('清單'))
  const filter = document.querySelector('[aria-label="流水帳戶篩選"]')
  await act(() => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(filter, 'old')
    filter.dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.match(main(), /沒有符合篩選的流水/)
  endVisible = true
  await reachEnd()
  await settle()
  assert.match(main(), /Row older/)
  assert.equal(document.querySelector('.bank-scope'), null, 'every quarter is loaded')
  assert.equal(document.querySelector('[data-load-earlier]'), null)
  assert.equal(partReads(drive, partOf(monthsAgo(15))), 1)
}))

test('choosing a month not loaded yet reads only that month\'s quarter', () => withObserver(async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  await click(button('清單'))
  const older = monthsAgo(15).slice(0, 7)
  const select = document.querySelector('[aria-label="流水月份篩選"]')
  assert.ok([...select.options].some((o) => o.value === older), 'the month list includes months not loaded')
  drive.hold('ledger')
  await act(() => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(select, older)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
  assert.match(main(), /正在載入 .* 月的流水/)
  assert.doesNotMatch(main(), /沒有符合篩選的流水/)
  await drive.release('ledger')
  assert.match(main(), /Row older/)
  assert.equal(document.querySelector('[data-load-earlier]'), null, 'a month filter does not load earlier quarters')
  assert.equal(partReads(drive, partOf(monthsAgo(15))), 1)
  assert.equal(partReads(drive, partOf(monthsAgo(6))), 0, 'quarters in between are not read')
}))

test('a failed load of an earlier quarter shows why and loads again only on 重試', () => withObserver(async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  await click(button('清單'))
  const half = partOf(monthsAgo(6))
  const working = globalThis.fetch
  let failing = true
  globalThis.fetch = (url, init) => {
    const id = String(url).match(/\/drive\/v2\/files\/([^/?]+)\?alt=media/)?.[1]
    return failing && id && drive.drive.files.get(id)?.appProperties.part === half ? Promise.reject(new Error('offline')) : working(url, init)
  }
  for (let i = 0; !document.querySelector('.bank-load-more[role="alert"]'); i++) {
    assert.ok(i < 5, 'the failure is shown')
    assert.ok(observers.size, 'the list end is observed')
    await reachEnd()
    await settle()
  }
  assert.match(document.querySelector('.bank-load-more[role="alert"]').textContent, /offline/)
  assert.equal(observers.size, 0, 'no automatic retry')
  const site = await server.ssrLoadModule('/src/site.ts')
  await act(() => site.navigate('/app'))
  await settle()
  assert.match(document.querySelector('[aria-label="收支資料狀態"]').textContent, /明細載入失敗.*核對狀態待確認/)
  assert.doesNotMatch(document.querySelector('[aria-label="收支資料狀態"]').textContent, /已人工核對|儲蓄率\s*\d+%/)
  await act(() => site.navigate('/bank-transactions'))
  await settle()
  failing = false
  await click(button('重試'))
  await settle()
  assert.match(main(), /Row half/)
  assert.equal(document.querySelector('.bank-load-more[role="alert"]'), null)
}))

test('importing a bank statement first loads every quarter, to find duplicates among all records', async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  drive.hold('ledger')
  drive.hold('history')
  await openKindImport('/bank-transactions/import')
  assert.match(main(), /正在載入全部銀行流水/)
  assert.equal(document.querySelector('.bank-import form'), null)
  await drive.release('history')
  assert.equal(document.querySelector('.bank-import form'), null, 'history alone is not enough')
  await drive.release('ledger')
  assert.ok(document.querySelector('.bank-import form'))
  assert.ok(ledgerReads(drive).includes(partOf(monthsAgo(15))))
  await click(button('取消匯入'))
  await click(button('清單'))
  assert.match(main(), /Row older/)
})

test('deleting an account loads every quarter first, and keeps an account an earlier record uses', async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions')
  assert.match(main(), /已載入的期間沒有流水/)
  drive.hold('ledger')
  await click(button('刪除帳戶 Old ledger'))
  assert.match(main(), /正在載入全部流水，確認沒有流水使用這個帳戶後就會刪除/)
  await drive.release('ledger')
  assert.match(main(), /帳戶仍被流水引用/)
  assert.ok(button('刪除帳戶 Old ledger'))
  assert.equal(button('刪除帳戶 Old ledger').disabled, true)
  await click(button('刪除帳戶 Unused ledger'))
  assert.equal(button('刪除帳戶 Unused ledger'), undefined)
  assert.match(document.querySelector('.save-bar')?.textContent ?? '', /未儲存/)
})


test('a focused old bank record loads the complete ledger before deciding it is missing, with no archived history read', async () => {
  const data = fixture()
  data.version = 16
  data.monthlyReviews = [{month:'2025-01',expectedSources:[{kind:'bank',accountId:'acct'}],confirmations:[]}]
  data.bankTransactions.push({...data.bankTransactions[0],id:'old-target',date:'2025-01-03',description:'Old focused record'})
  const drive = await splitDrive(data)
  drive.hold('ledger')
  await open('/bank-transactions?recordId=old-target&returnTo='+encodeURIComponent('/cashflow?month=2025-01'))
  assert.match(main(), /正在載入/)
  assert.doesNotMatch(main(), /找不到指定紀錄/)
  await drive.release('ledger')
  assert.ok(drive.reads.includes('ledger-2025-Q1'))
  assert.ok(document.querySelector('.bank-editor'))
  assert.equal(document.querySelector('[aria-label="流水摘要"]').value, 'Old focused record')
  assert.ok(button('返回收支明細'))
  assert.ok(!drive.reads.some(name=>name.startsWith('history-')))
})

// One import entry for card and bank statements: it detects each file's kind and needs no history.
test('the cashflow page opens the statement import entry, with no kind switch, and closing returns to 收支總覽', async () => {
  const drive = await splitDrive()
  await open('/cashflow')
  // Opening adds one history entry (Back returns to 收支總覽); closing replaces it.
  const entries = window.history.length
  await click(button('匯入帳單'))
  assert.equal(window.location.pathname, '/cashflow/import')
  assert.equal(window.history.length, entries + 1)
  assert.ok(document.querySelector('.statement-entry form'))
  assert.equal(document.querySelector('[aria-label="帳單類型"]'), null)
  assert.ok(!drive.reads.some((name) => name.startsWith('history-')), 'the entry needs no history')
  await click(button('取消匯入'))
  assert.equal(window.location.pathname, '/cashflow')
  assert.equal(window.history.length, entries + 1)
})

test('a bank import opened by its URL loads every quarter and the balance history by itself', async () => {
  const drive = await splitDrive(quarterly())
  await open('/bank-transactions/import')
  assert.ok(document.querySelector('.bank-import form'))
  assert.ok(ledgerReads(drive).includes(partOf(monthsAgo(15))))
  assert.ok(drive.reads.some((name) => name.startsWith('history-')))
  await click(button('取消匯入'))
  assert.equal(window.location.pathname, '/bank-transactions')
  await click(button('清單'))
  assert.match(main(), /Row older/)
})

test('the import buttons of the two pages open the same import entry, and cancelling returns to each page', async () => {
  await splitDrive()
  await open('/bank-transactions')
  await click(button('匯入銀行帳單'))
  assert.equal(window.location.pathname, '/cashflow/import')
  assert.ok(document.querySelector('.statement-entry form'))
  await click(button('取消匯入'))
  assert.equal(window.location.pathname, '/bank-transactions')
  await click([...document.querySelectorAll('.side-nav button')].find((b) => b.textContent.startsWith('信用卡消費')))
  await settle()
  await click(button('匯入信用卡帳單'))
  assert.equal(window.location.pathname, '/cashflow/import')
  await click(button('取消匯入'))
  assert.equal(window.location.pathname, '/expenses')
  await click(button('清單'))
  assert.match(main(), /Coffee shop/)
})

test('clicking the page already open, in the sidebar or the phone tabs, does not close its import', async () => {
  await splitDrive()
  await open('/expenses/import')
  assert.ok(document.querySelector('.statement-import form'))
  await click([...document.querySelectorAll('.side-nav button')].find((b) => b.textContent.startsWith('信用卡消費')))
  assert.equal(window.location.pathname, '/expenses/import')
  await click([...document.querySelectorAll('[aria-label="收支分頁"] button')].find((b) => b.textContent === '信用卡'))
  assert.equal(window.location.pathname, '/expenses/import')
  assert.ok(document.querySelector('.statement-import form'), 'a parsed preview would have been discarded')
  // Another page still leaves the import.
  await click([...document.querySelectorAll('.side-nav button')].find((b) => b.textContent.startsWith('收支總覽')))
  assert.equal(window.location.pathname, '/cashflow')
})

test('the sidebar and the phone tabs always offer the statement import entry, but do not close an import already open', async () => {
  await splitDrive()
  await open('/bank-transactions')
  const side = () => [...document.querySelectorAll('.side-nav button')].find((b) => b.textContent === '匯入帳單')
  const phone = () => [...document.querySelectorAll('[aria-label="收支分頁"] button')].find((b) => b.textContent === '匯入')
  await click(side())
  assert.equal(window.location.pathname, '/cashflow/import')
  assert.equal(side().getAttribute('aria-current'), 'page')
  assert.equal([...document.querySelectorAll('.side-nav button[aria-current="page"]')].length, 1)
  assert.equal(phone().getAttribute('aria-pressed'), 'true')
  await click(button('取消匯入'))
  await click([...document.querySelectorAll('.side-nav button')].find((b) => b.textContent.startsWith('信用卡消費')))
  await settle()
  await click(phone())
  assert.equal(window.location.pathname, '/cashflow/import')
  await click(button('取消匯入'))
  await click([...document.querySelectorAll('.side-nav button')].find((b) => b.textContent.startsWith('信用卡消費')))
  await settle()
  await openKindImport('/expenses/import')
  assert.ok(document.querySelector('.statement-import form'))
  assert.ok(side().disabled && phone().disabled)
  await click(button('取消匯入'))
})

for (const [tab, recordId, month, entry] of [['expenses','e1','2026-01','card:e1'],['bank-transactions','t1','2026-07','bank:t1']]) {
  test(`${tab} import can close, then focused source editing returns to the same cashflow filter`, async () => {
    await splitDrive()
    await open(`/${tab}/import`)
    await click(button('取消匯入'))
    const site = await server.ssrLoadModule('/src/site.ts')
    const back = `/cashflow?month=${month}&source=${tab === 'expenses' ? 'card' : 'bank'}`
    await act(() => site.navigate(back))
    await settle()
    await click(document.querySelector(`[data-entry="${entry}"] button`))
    assert.equal(new URLSearchParams(window.location.search).get('recordId'), recordId)
    const returnTo = new URLSearchParams(window.location.search).get('returnTo')
    assert.ok(button('返回收支明細'))
    const select = document.querySelector(tab === 'expenses' ? 'form select' : '[aria-label="流水分類"]')
    await act(() => { select.value = tab === 'expenses' ? '購物' : 'expense:購物'; select.dispatchEvent(new Event('change', {bubbles:true})) })
    await act(() => document.querySelector('form').dispatchEvent(new Event('submit', {bubbles:true,cancelable:true})))
    await click(button('返回收支明細'))
    await settle()
    assert.equal(window.location.pathname + window.location.search, returnTo)
    assert.ok(document.querySelector(`[data-entry="${entry}"]`))
    assert.match(document.querySelector(`[data-entry="${entry}"]`).closest('article').textContent, /購物/)
    assert.equal(document.activeElement.textContent, '收支明細')
    assert.match(document.querySelector('.save-bar').textContent, /未儲存/)
  })
}

test('direct bank import with held ledger and history cannot expose an upload form before both finish', async () => {
  const drive = await splitDrive(quarterly())
  drive.hold('ledger')
  drive.hold('history')
  await open('/bank-transactions/import')
  assert.equal(document.querySelector('.bank-import form'), null)
  await drive.release('ledger')
  assert.equal(document.querySelector('.bank-import form'), null)
  assert.match(main(), /正在載入往年歷史/)
  await drive.release('history')
  assert.ok(document.querySelector('.bank-import form'))
  assert.ok(ledgerReads(drive).includes(partOf(monthsAgo(15))))
})


// Synthetic network/storage test: real App, market parsing, capture, Drive split/parse,
// archive summary and Overview card. No live provider or real Drive account is used.
const attributionData = () => ({
  ...model.emptyData(), updatedAt: new Date().toISOString(), fxRates: { USD: 30 }, fxUpdatedAt: '2025-01-01T00:00:00.000Z',
  accounts: [{ id: 'broker', name: 'Synthetic broker', country: 'US', category: '股票', positions: [
    { id: 'vt', type: 'holding', symbol: 'VT', currency: 'USD', quantity: 10, price: 100 },
  ] }],
})
const marketDrive = async data => {
  const fake = await splitDrive(data)
  let rate = 32, unavailable = false, quoteUnavailable = false
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('userinfo')) return Response.json(profile)
    if (String(url).startsWith('/api/quote?') && quoteUnavailable) return new Response('', { status: 503 })
    if (String(url).startsWith('/api/quote?')) return Response.json({ symbol: 'VT', currency: 'USD', price: 100, name: 'Synthetic quote' })
    if (String(url).startsWith('https://open.er-api.com/') && unavailable) throw new Error('Synthetic rate transport failure')
    if (String(url).startsWith('https://open.er-api.com/')) return Response.json({ result: 'success', rates: { USD: 1 / rate } })
    return fake.drive.fetch(url, init)
  }
  return { ...fake, rate(next) { rate = next }, failRates(value) { unavailable = value }, failQuotes(value) { quoteUnavailable = value } }
}
const unmountApp = async () => { await act(() => root.unmount()); root = null }
const dailyFactor = name => [...document.querySelectorAll('.daily-asset-change .donut-segment')].find(n => n.dataset.cause === name)?.getAttribute('aria-label')

test('real App FX-only automatic capture survives Drive reload and archived-year summary into daily attribution', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-31T12:00:00') })
  const fake = await marketDrive(attributionData())
  await open('/app')
  const day1 = fake.drive.joined().history.snapshots.find(s => s.date === '2025-12-31')
  assert.ok(day1?.valuation, 'opening App must persist real captured evidence without an edit/save click')
  assert.equal(day1.total, 32000)
  assert.equal(day1.valuation.entries[0].quantity, 10)
  assert.equal(day1.valuation.entries[0].price, 100)
  assert.equal(day1.valuation.entries[0].rate, 32)
  assert.equal(day1.valuation.entries[0].rateUpdatedAt, day1.at)
  assert.equal(day1.valuation.entries[0].priceUpdatedAt, day1.at)
  assert.equal(fake.drive.joined().history.changes.length, 0)
  await unmountApp()
  t.mock.timers.setTime(new Date('2026-01-01T12:00:00').getTime())
  fake.rate(33)
  await open('/app')
  const day2 = fake.drive.joined().history.snapshots.find(s => s.date === '2026-01-01')
  assert.equal(day2.total, 33000)
  assert.equal(day2.valuation.entries[0].rate, 33)
  assert.equal(fake.drive.joined().history.changes.length, 0, 'market-only updates must not invent quantity edits')
  assert.match(dailyFactor('匯率影響'), /NT\$ \+1,000/)
  assert.equal(dailyFactor('價格影響'), undefined)
  assert.equal(dailyFactor('餘額／持倉調整'), undefined)
  assert.ok(fake.drive.part('history-2025'), 'year rollover stores yesterday in an archive part')
  assert.equal(fake.drive.main().history.snapshots.some(s => s.date === '2025-12-31'), false)
  assert.equal(fake.drive.main().summary.parts['history-2025'].points[0].valuation.entries[0].rate, 32)
  await unmountApp()
  await open('/app')
  assert.match(document.querySelector('.daily-change-delta').textContent, /\+1,000/)
  assert.match(dailyFactor('匯率影響'), /NT\$ \+1,000/)
  assert.equal(document.querySelector('.daily-change-totals'), null)
  assert.equal(dailyFactor('未解釋差額'), undefined)
})

test('explicit FX and quote refresh in an unchanged App spanning days captures only successful days once and survives reload', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-16T12:00:00') })
  const fake = await marketDrive(attributionData())
  await open('/rates')
  assert.equal(fake.drive.joined().history.snapshots.length, 1)
  t.mock.timers.setTime(new Date('2026-06-17T12:00:00').getTime())
  fake.rate(33)
  fake.failRates(true)
  await click(button('立即更新')); await settle()
  assert.equal(fake.drive.joined().history.snapshots.some(s => s.date === '2026-06-17'), false, 'a failed explicit refresh cannot capture cached rates as a new successful day')
  assert.match(main(), /無法連線到匯率來源/)
  fake.failRates(false)
  await click(button('立即更新')); await settle()
  const stored = fake.drive.joined()
  const today = stored.history.snapshots.find(s => s.date === '2026-06-17')
  assert.ok(today, 'manual rates refresh must capture a new day for an unchanged mounted App')
  assert.equal(today.valuation.entries[0].rate, 33)
  assert.equal(stored.history.changes.length, 0)
  fake.rate(34)
  await click(button('立即更新')); await settle()
  assert.equal(fake.drive.joined().history.snapshots.filter(s => s.date === '2026-06-17').length, 1)
  assert.equal(fake.drive.joined().history.snapshots.find(s => s.date === '2026-06-17').valuation.entries[0].rate, 33, 'existing daily capture policy keeps first captured day until an explicit save')
  await unmountApp()
  await open('/app')
  assert.match(document.querySelector('.daily-change-delta').textContent, /\+1,000/)
  assert.match(dailyFactor('匯率影響'), /NT\$ \+1,000/)
  assert.equal(document.querySelector('.save-bar'), null)
  t.mock.timers.setTime(new Date('2026-06-18T12:00:00').getTime())
  await openKindImport('/accounts/broker')
  fake.failQuotes(true)
  await click(button('更新報價')); await settle()
  assert.equal(fake.drive.joined().history.snapshots.some(s => s.date === '2026-06-18'), false, 'a partial/failed requested quote refresh cannot capture a successful day')
  assert.match(main(), /找不到 VT 的報價/)
  fake.failQuotes(false)
  await click(button('更新報價')); await settle()
  const quoted = fake.drive.joined().history.snapshots.find(s => s.date === '2026-06-18')
  assert.ok(quoted)
  assert.equal(quoted.valuation.entries[0].rate, 34)
  assert.equal(quoted.valuation.entries[0].priceUpdatedAt, quoted.at)
  assert.equal(fake.drive.joined().history.changes.length, 0)
  await unmountApp()
  await open('/app')
  assert.match(document.querySelector('.daily-change-delta').textContent, /\+1,000/)
  assert.match(dailyFactor('匯率影響'), /NT\$ \+1,000/)
  assert.equal(document.querySelector('.daily-change-note'), null)
})

test('automatic daily snapshot capture skips Saturday and Sunday and resumes on Monday', async t => {
  // 2026-07-10 is Friday, 07-11 is Saturday, 07-12 is Sunday, 07-13 is Monday.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-10T12:00:00') })
  const fake = await marketDrive(attributionData())
  await open('/app')
  assert.equal(fake.drive.joined().history.snapshots.some(s => s.date === '2026-07-10'), true)
  await unmountApp()

  for (const weekend of ['2026-07-11T12:00:00', '2026-07-12T12:00:00']) {
    t.mock.timers.setTime(new Date(weekend).getTime())
    await open('/app')
    assert.equal(fake.drive.joined().history.snapshots.some(s => s.date === weekend.slice(0, 10)), false, `${weekend} should not create an automatic snapshot`)
    await unmountApp()
  }

  t.mock.timers.setTime(new Date('2026-07-13T12:00:00').getTime())
  await open('/app')
  assert.equal(fake.drive.joined().history.snapshots.some(s => s.date === '2026-07-13'), true)
})
