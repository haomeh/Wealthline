import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { createServer } from 'vite'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDrive } from './helpers/fake-drive.mjs'
import { statementKeyStore } from './helpers/statement-key-store.mjs'
import { summary, positionPage, cashPage } from './fixtures/securities-layouts.mjs'

let server, dom, root, createRoot, Entry, Batch, Sidebar, CashflowTabs, TabBar, cacheDir, App, auth, model
const originalFetch = globalThis.fetch
before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'PopStateEvent', 'localStorage', 'sessionStorage']) globalThis[key] = dom.window[key]
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0)
  window.scrollTo = () => {}
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  ;({ createRoot } = await import('react-dom/client'))
  cacheDir = await mkdtemp(join(tmpdir(), 'wealthline-import-loop-'))
  server = await createServer({ cacheDir, configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, plugins: [{
    name: 'unknown-statement-reader', enforce: 'pre',
    load(id) { if (id.endsWith('/statementKind.ts')) return 'export const warmStatementReader = () => {}; export const detectStatementKind = async () => globalThis.__importLoopDetection ?? ({kind:"unknown",reason:"無法辨識"})' },
  }] })
  ;({ StatementImportEntry: Entry } = await server.ssrLoadModule('/src/views/StatementImportEntry.tsx'))
  ;({ StatementImportBatch: Batch } = await server.ssrLoadModule('/src/views/StatementImportBatch.tsx'))
  ;({ Sidebar, CashflowTabs, TabBar } = await server.ssrLoadModule('/src/views/AppFrame.tsx'))
  App = (await server.ssrLoadModule('/src/App.tsx')).default
  auth = await server.ssrLoadModule('/src/google/auth.ts')
  model = await server.ssrLoadModule('/src/model.ts')
})
afterEach(async () => {
  if (root) await act(() => root.unmount()); root = null
  globalThis.fetch = originalFetch
  delete globalThis.indexedDB
  delete globalThis.__importLoopDetection
  localStorage.clear(); sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})
after(async () => { await server?.close(); dom?.window.close(); if (cacheDir) await rm(cacheDir, { recursive: true, force: true }) })
const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text)
async function render(Component, props) {
  root ??= createRoot(document.getElementById('root'))
  await act(() => root.render(createElement(Component, props)))
}
const file = (name, text, type) => ({ name, type, size: text.length, arrayBuffer: async () => new TextEncoder().encode(text).buffer })
async function detect(files) {
  const input = document.querySelector('[aria-label="帳單 PDF"]')
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
  await act(async () => document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  for (let i = 0; i < 100 && !document.querySelector('.statement-entry-report'); i++) await act(() => new Promise(resolve => setTimeout(resolve, 5)))
  assert.ok(document.querySelector('.statement-entry-report'))
}

test('an unknown PDF can be deliberately sent to the securities importer', async () => {
  let plan
  await render(Entry, { passwords: [], busy: false, onCancel() {}, onContinue(value) { plan = value } })
  const pdf = file('unknown.pdf', '%PDF-1.7\nunknown statement', 'application/pdf')
  await detect([pdf])
  const select = document.querySelector('select')
  assert.ok([...select.options].some(option => option.value === 'securities' && option.textContent === '以證券對帳單匯入'))
  await act(() => { select.value = 'securities'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(() => button('繼續匯入 · 證券 1 份').click())
  assert.deepEqual(plan.securities, [pdf])
  assert.deepEqual(plan.card, [])
  assert.deepEqual(plan.bank, [])
})

test('a position CSV offers a direct accounts import action only when provided', async () => {
  let navigated = 0
  const props = { passwords: [], busy: false, onCancel() {}, onContinue() { assert.fail('position CSV must not start a statement batch') }, onGoAccountsImport() { navigated++ } }
  await render(Entry, props)
  await detect([file('positions.csv', 'type,account,kind,currency,quantity\nposition,A,bank,TWD,1', 'text/csv')])
  assert.ok(button('前往帳戶匯入'))
  await render(Entry, { ...props, busy: true })
  await act(() => button('前往帳戶匯入').click())
  assert.equal(navigated, 0)
  await render(Entry, props)
  await act(() => button('前往帳戶匯入').click())
  assert.equal(navigated, 1)
  await render(Entry, { ...props, onGoAccountsImport: undefined })
  assert.equal(button('前往帳戶匯入'), undefined)
})

const batch = results => ({ card: [{}], bank: [{}], securities: [{}], notes: [], results })
test('a completed batch routes by successful imports and exposes saving and applicable classification', async () => {
  const actions = []
  const props = { plan: batch({ card: 'cancelled', bank: 'cancelled', securities: 'done' }), importedKinds: ['securities'], card: null, bank: null, securities: null, dirty: true, busy: false, pendingCard: 2, pendingBank: 3,
    onClose: destination => actions.push(destination), onRequestSave: () => actions.push('save'), onClassify: kind => actions.push(kind) }
  await render(Batch, props)
  assert.ok(button('查看帳戶'))
  assert.equal(button('分類信用卡消費（2 筆）'), undefined)
  assert.equal(button('分類銀行流水（3 筆）'), undefined)
  await act(() => button('查看帳戶').click())
  await act(() => button('檢查並儲存').click())
  assert.deepEqual(actions, ['accounts', 'save'])
  await render(Batch, { ...props, importedKinds: ['securities', 'card', 'bank'] })
  await act(() => button('返回收支總覽').click())
  await act(() => button('分類信用卡消費（2 筆）').click())
  await act(() => button('分類銀行流水（3 筆）').click())
  assert.deepEqual(actions, ['accounts', 'save', 'cashflow', 'card', 'bank'])
  await render(Batch, { ...props, busy: true })
  await act(() => button('檢查並儲存').click())
  assert.equal(actions.length, 5)
  await render(Batch, { ...props, dirty: false, importedKinds: [], pendingCard: 0, pendingBank: 0 })
  assert.equal(button('檢查並儲存'), undefined)
  assert.ok(button('返回收支總覽'))
})

test('unfinished batches do not expose completion actions', async () => {
  await render(Batch, { plan: batch({ securities: 'done' }), importedKinds: ['securities'], dirty: true, onClose() {}, onRequestSave() {}, card: 'card preview', bank: 'bank preview', securities: null })
  assert.equal(button('檢查並儲存'), undefined)
  assert.equal(button('查看帳戶'), undefined)
  assert.match(document.body.textContent, /card preview/)
})

for (const name of ['Sidebar', 'CashflowTabs']) test(`${name} keeps card and bank unclassified badges separate`, async () => {
  const tabs = []
  const props = { tab: 'cashflow', importEntry: false, importingStatements: false, unclassified: 3, unclassifiedCard: 2, onTab: tab => tabs.push(tab), onImportEntry() {}, dirty: false, busy: false, refreshing: false, saving: false, syncError: false, local: true, savedAt: '', user: null, onRequestSave() {}, onDataPrivacy() {}, dataMenu: null, menuFoot: null }
  await render(name === 'Sidebar' ? Sidebar : CashflowTabs, props)
  const card = document.querySelector('[title="2 筆信用卡消費未分類"]')
  const bank = document.querySelector('[title="3 筆銀行流水未分類"]')
  assert.equal(card?.textContent, '2')
  assert.equal(bank?.textContent, '3')
  assert.match(card.closest('button').getAttribute('aria-label'), /2 筆信用卡消費未分類/)
  await act(() => card.closest('button').click())
  assert.deepEqual(tabs, ['expenses'])
  await render(name === 'Sidebar' ? Sidebar : CashflowTabs, { ...props, unclassifiedCard: 0 })
  assert.equal(document.querySelector('[title="0 筆信用卡消費未分類"]'), null)
  assert.equal(document.querySelector('[title="3 筆銀行流水未分類"]').textContent, '3')
  await render(name === 'Sidebar' ? Sidebar : CashflowTabs, { ...props, unclassifiedCard: null })
  const pending = document.querySelector('[title="信用卡消費未分類筆數待載入"]')
  assert.equal(pending?.textContent, '…')
  assert.match(pending.closest('button').getAttribute('aria-label'), /信用卡消費未分類筆數待載入/)
})

test('CashflowTabs and TabBar keep exact four-digit unclassified counts visible and accessible', async () => {
  await render(CashflowTabs, { tab: 'expenses', importEntry: false, importingStatements: false, unclassified: 1234, unclassifiedCard: 696, onTab() {}, onImportEntry() {} })
  assert.equal(document.querySelector('[title="696 筆信用卡消費未分類"]')?.textContent, '696')
  assert.equal(document.querySelector('[title="1234 筆銀行流水未分類"]')?.textContent, '1234')
  assert.equal(document.querySelectorAll('.cashflow-tabs .tab-label').length, 4)

  await render(TabBar, { tab: 'expenses', unclassified: 1234, onTab() {} })
  const badge = document.querySelector('.tab-bar .nav-badge')
  const cashflowBtn = badge?.closest('button')
  assert.equal(badge?.textContent, '1234')
  assert.equal(badge?.getAttribute('title'), '1234 筆銀行流水未分類')
  assert.ok(cashflowBtn?.classList.contains('active'))
  assert.equal(cashflowBtn?.getAttribute('aria-label'), '收支，1234 筆銀行流水未分類')
  assert.ok(cashflowBtn?.querySelector('.tab-icon-wrap .nav-badge'))
  assert.equal(cashflowBtn?.querySelector('.tab-label')?.textContent, '收支')
})

async function settle(predicate) {
  for (let i = 0; i < 150 && !predicate(); i++) await act(() => new Promise(resolve => setTimeout(resolve, 5)))
  assert.ok(predicate(), 'app reached expected state')
}
async function openApp(data = model.emptyData(), { path = '/cashflow/import', split = false } = {}) {
  const drive = createFakeDrive()
  drive.seed({ ...data, updatedAt: new Date().toISOString(), fxUpdatedAt: new Date().toISOString() })
  const profile = { sub: 'import-loop-user', email: 'import-loop@example.test', name: 'Import test' }
  globalThis.indexedDB = statementKeyStore()
  globalThis.fetch = (url, init) => String(url).includes('userinfo') ? Promise.resolve(Response.json(profile)) : drive.fetch(url, init)
  const token = { value: 'test-token', expiresAt: Date.now() + 3600000 }
  if (split) {
    const store = await server.ssrLoadModule('/src/google/driveStore.ts')
    const opened = await store.loadDrive(token, model.parseWealthData)
    await store.saveDrive(token, opened.data, opened.state)
  }
  auth.storeSession({ token, profile })
  window.history.replaceState(null, '', path)
  await render(App, {})
  await settle(() => !!document.querySelector(path === '/cashflow/import' ? '.statement-entry form' : '.sidebar'))
  return drive
}
async function uploadStatements(files) {
  const input = document.querySelector('[aria-label="帳單 PDF"]')
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
  await act(async () => document.querySelector('.statement-entry form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}

test('App takes a position CSV from statement detection to the accounts CSV importer', async () => {
  await openApp()
  await uploadStatements([file('positions.csv', 'type,account,kind,currency,quantity\nposition,A,bank,TWD,1', 'text/csv')])
  await settle(() => !!button('前往帳戶匯入'))
  await act(() => button('前往帳戶匯入').click())
  await settle(() => window.location.pathname === '/accounts/import' && !!document.querySelector('[aria-label="帳戶 CSV"]'))
  assert.equal(document.querySelector('.statement-entry'), null)
})

test('App imports card CSV, updates separate badges, saves from completion, and opens classification', async () => {
  await openApp({ ...model.emptyData(), expenses: [
    { id: 'manual', date: '2026-09-01', description: 'unknown manual merchant', amount: 1, currency: 'TWD', card: 'Test', category: '餐飲' },
    { id: 'rule', date: '2026-09-02', description: 'Special shop', amount: 2, currency: 'TWD', card: 'Test' },
  ], expenseCategoryRules: [{ keyword: 'Special shop', category: '購物' }], bankTransactionAccounts: [{ id: 'bank', label: 'Bank', bank: 'Bank' }], bankTransactions: [
    { id: 'bank-row', accountId: 'bank', date: '2026-09-03', description: 'ZZZ transfer', currency: 'TWD', direction: 'debit', amount: 3 },
  ] })
  await uploadStatements([file('card.csv', 'type,date,description,amount,currency,card\ncard,2026-09-04,ZZZ merchant,4,TWD,Test', 'text/csv')])
  await settle(() => !!button('確認匯入 1 筆'))
  await act(() => button('確認匯入 1 筆').click())
  await settle(() => !!document.querySelector('.statement-batch-head [aria-label="匯入結果"]'))
  assert.equal(document.querySelectorAll('[title="1 筆信用卡消費未分類"]').length, 2)
  assert.ok(document.querySelector('[title="1 筆銀行流水未分類"]'))
  assert.ok(button('分類信用卡消費（1 筆）'))
  assert.equal(button('分類銀行流水（1 筆）'), undefined, 'unrelated pending bank rows do not produce a batch CTA')
  const save = [...document.querySelectorAll('.statement-batch-head button')].find(b => b.textContent === '檢查並儲存')
  assert.ok(save)
  await act(() => save.click())
  await settle(() => !document.querySelector('.statement-batch-head button.primary'))
  assert.equal(window.location.pathname, '/cashflow/import')
  await act(() => button('分類信用卡消費（1 筆）').click())
  await settle(() => window.location.pathname === '/expenses' && !document.querySelector('.statement-batch'))
  await act(() => button('清單').click())
  assert.match(document.querySelector('main').textContent, /ZZZ merchant/)
})

test('App returns a cancelled card batch to cashflow without classification actions', async () => {
  await openApp()
  await uploadStatements([file('card.csv', 'type,date,description,amount,currency,card\ncard,2026-09-04,ZZZ merchant,4,TWD,Test', 'text/csv')])
  await settle(() => !!button('確認匯入 1 筆'))
  await act(() => button('取消匯入').click())
  await settle(() => !!button('返回收支總覽'))
  assert.equal(button('分類信用卡消費（1 筆）'), undefined)
  await act(() => button('返回收支總覽').click())
  await settle(() => window.location.pathname === '/cashflow' && !document.querySelector('.statement-batch'))
})

test('App opens accounts when securities imported and the card tab was cancelled', async () => {
  const { parseSecuritiesStatement } = await server.ssrLoadModule('/src/securitiesStatements.ts')
  const result = parseSecuritiesStatement([summary('75.00'), positionPage('60.00'), cashPage()])
  globalThis.__importLoopDetection = { kind: 'securities', prepared: { kind: 'securities', result } }
  await openApp({ ...model.emptyData(), fxRates: { USD: 32, SGD: 24 } })
  await uploadStatements([
    file('card.csv', 'type,date,description,amount,currency,card\ncard,2026-09-04,ZZZ merchant,4,TWD,Test', 'text/csv'),
    file('securities.pdf', '%PDF-1.7\nsynthetic securities', 'application/pdf'),
  ])
  await settle(() => !!button('確認匯入 1 筆'))
  await act(() => document.querySelector('#batch-panel-card button').click())
  await settle(() => !!button('確認匯入'))
  await act(() => button('確認匯入').click())
  await settle(() => !!button('查看帳戶'))
  assert.equal(button('分類信用卡消費（1 筆）'), undefined)
  await act(() => button('查看帳戶').click())
  await settle(() => window.location.pathname === '/accounts' && !document.querySelector('.statement-batch'))
  assert.match(document.querySelector('main').textContent, /moomoo/)
})

test('App treats a securities no-content close as no import', async () => {
  globalThis.__importLoopDetection = { kind: 'securities', prepared: { kind: 'securities', result: {
    broker: '台新證券', account: '台新證券 (3265)', statementDate: '2024-03-12', status: 'recognized', positions: [], cash: [], inTransit: [], trades: [], cashflows: [], warnings: [],
  } } }
  await openApp()
  await uploadStatements([file('empty-securities.pdf', '%PDF-1.7\nsynthetic trade-only statement', 'application/pdf')])
  await settle(() => !!button('關閉這個分頁'))
  await act(() => button('關閉這個分頁').click())
  await settle(() => !!button('返回收支總覽'))
  assert.equal(button('查看帳戶'), undefined)
  assert.equal(document.querySelector('.statement-batch-head button.primary'), null)
})

test('App shows an unknown card count while Drive ledger parts are missing, then resolves the exact count', async () => {
  await openApp({ ...model.emptyData(), expenses: [
    { id: 'old', date: '2025-01-01', description: 'ZZZ old merchant', amount: 1, currency: 'TWD', card: 'Test' },
    { id: 'recent', date: '2026-09-01', description: 'ZZZ recent merchant', amount: 2, currency: 'TWD', card: 'Test' },
    { id: 'manual', date: '2026-09-02', description: 'ZZZ classified merchant', amount: 3, currency: 'TWD', card: 'Test', category: '餐飲' },
  ] }, { path: '/accounts', split: true })
  const pending = document.querySelector('.sidebar [title="信用卡消費未分類筆數待載入"]')
  assert.equal(pending?.textContent, '…')
  assert.match(pending.closest('button').getAttribute('aria-label'), /信用卡消費未分類筆數待載入/)
  await act(() => pending.closest('button').click())
  await settle(() => !!document.querySelector('.sidebar [title="2 筆信用卡消費未分類"]'))
  assert.equal(window.location.pathname, '/expenses')
  assert.equal(document.querySelector('[title="信用卡消費未分類筆數待載入"]'), null)
  assert.equal(document.querySelectorAll('[title="2 筆信用卡消費未分類"]').length, 2)
})

test('CashflowTabs preserves statement import draft on active tab retap while leaving import entry and resetting query', async () => {
  await openApp(model.emptyData(), { path: '/cashflow/import' })
  const cfTab = label => [...document.querySelectorAll('.cashflow-tabs button')].find(b => b.querySelector('.tab-label')?.textContent === label)

  await act(() => cfTab('總覽').click())
  await settle(() => window.location.pathname === '/cashflow' && !document.querySelector('.statement-entry'))

  window.history.replaceState(null, '', '/cashflow?range=year&year=2025')
  await act(() => window.dispatchEvent(new window.PopStateEvent('popstate')))
  await settle(() => window.location.search === '?range=year&year=2025')
  await act(() => cfTab('總覽').click())
  await settle(() => window.location.pathname === '/cashflow' && !window.location.search.includes('range=year'))

  window.history.replaceState(null, '', '/expenses/import')
  await act(() => window.dispatchEvent(new window.PopStateEvent('popstate')))
  await settle(() => window.location.pathname === '/expenses/import')
  await act(() => cfTab('信用卡').click())
  assert.equal(window.location.pathname, '/expenses/import')
})
