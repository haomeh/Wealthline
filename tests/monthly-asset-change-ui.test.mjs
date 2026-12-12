import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

let server, history, model, colorize, MonthlyAssetChange, Overview

before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;[history, model, { colorize }] = await Promise.all([
    server.ssrLoadModule('/src/history.ts'),
    server.ssrLoadModule('/src/model.ts'),
    server.ssrLoadModule('/src/chartColors.ts'),
  ])
  ;({ MonthlyAssetChange } = await server.ssrLoadModule('/src/views/MonthlyAssetChange.tsx'))
  ;({ Overview } = await server.ssrLoadModule('/src/views/Overview.tsx'))
})

after(() => server.close())

const at = '2026-10-18T12:00:00'

const currentData = () => ({
  ...model.emptyData(),
  fxRates: { USD: 31 },
  accounts: [
    {
      id: 'a',
      name: 'Broker',
      kind: 'investment',
      category: '股票',
      positions: [{ id: 'vt', type: 'holding', currency: 'USD', symbol: 'VT', quantity: 12, price: 90 }],
    },
  ],
})

const mtdFixture = (snapshotAt = '2026-09-30T23:30:00') => {
  const d = currentData()
  const base = currentData()
  base.fxRates.USD = 32
  base.accounts[0].positions[0].quantity = 10
  base.accounts[0].positions[0].price = 100
  d.history.snapshots = [history.snapshotOf(base, snapshotAt)]
  return d
}

const renderMtd = (d, now = at) => {
  const today = history.snapshotOf(d, now)
  const byCategory = model.breakdown(d, (a) => a.category)
  const allocation = colorize(byCategory.slices, model.CATEGORIES)
  return new JSDOM(
    renderToStaticMarkup(
      createElement(MonthlyAssetChange, {
        data: d,
        today,
        allocation,
        totalAssets: byCategory.total,
      }),
    ),
  )
}

test('month-to-date card shows exact previous month-end dates, delta, and factor breakdown without profit claims', () => {
  const dom = renderMtd(mtdFixture())
  const doc = dom.window.document
  const panel = doc.querySelector('.mtd-panel')
  assert.ok(panel)
  assert.match(panel.querySelector('.mtd-dates').textContent, /2026\/09\/30 → 2026\/10\/18/)
  assert.match(panel.querySelector('.mtd-badge').textContent, /完整拆解/)
  assert.match(panel.querySelector('.mtd-delta').textContent, /\+1,480/)
  assert.match(panel.querySelector('.mtd-pct').textContent, /\+4\.6%/)

  const factors = [...panel.querySelectorAll('.mtd-factor-row')].map((row) => ({
    label: row.querySelector('.mtd-factor-label').textContent.trim(),
    value: row.querySelector('.mtd-factor-value').textContent.trim(),
  }))
  assert.deepEqual(factors, [
    { label: '匯率影響', value: 'NT$ −1,000' },
    { label: '價格影響', value: 'NT$ −3,100' },
    { label: '餘額／持倉調整', value: 'NT$ +5,580' },
  ])
  assert.ok(panel.querySelector('.mtd-bar'))
  assert.doesNotMatch(panel.textContent, /獲利|報酬|損益/)
  dom.window.close()
})

test('non-month-end, manual, derived, and filled snapshots never substitute as month-end baseline', () => {
  for (const [date, patch] of [
    ['2026-09-29T23:30:00', {}],
    ['2026-10-01T08:00:00', {}],
    ['2026-09-30T23:30:00', { manual: true }],
    ['2026-09-30T23:30:00', { periodDerived: true }],
    ['2026-09-30T23:30:00', { filled: [{ id: 'a', from: '2026-09-20', reason: 'partial' }] }],
  ]) {
    const d = mtdFixture(date)
    Object.assign(d.history.snapshots[0], patch)
    const dom = renderMtd(d)
    const doc = dom.window.document
    assert.match(doc.querySelector('.mtd-delta').textContent, /尚無法比較/)
    assert.match(doc.querySelector('.mtd-badge').textContent, /無月底基準/)
    assert.equal(doc.querySelector('.mtd-factors'), null)
    assert.ok(doc.querySelector('.mtd-allocation'))
    assert.match(doc.querySelector('.mtd-allocation').textContent, /股票/)
    assert.match(doc.querySelector('.mtd-allocation').textContent, /100\.0%/)
    assert.doesNotMatch(doc.querySelector('.mtd-panel').textContent, /NT\$ \+0/)
    dom.window.close()
  }
})

test('previous month-end handles year boundary and short-month boundary', () => {
  // 2026-01-15 compares against 2025-12-31
  const jan = mtdFixture('2025-12-31T23:00:00')
  const domJan = renderMtd(jan, '2026-01-15T10:00:00')
  assert.match(domJan.window.document.querySelector('.mtd-dates').textContent, /2025\/12\/31 → 2026\/01\/15/)
  assert.match(domJan.window.document.querySelector('.mtd-delta').textContent, /\+1,480/)
  domJan.window.close()

  // 2026-03-01 compares against 2026-02-28
  const mar = mtdFixture('2026-02-28T23:00:00')
  const domMar = renderMtd(mar, '2026-03-01T00:05:00')
  assert.match(domMar.window.document.querySelector('.mtd-dates').textContent, /2026\/02\/28 → 2026\/03\/01/)
  assert.match(domMar.window.document.querySelector('.mtd-delta').textContent, /\+1,480/)
  domMar.window.close()
})

test('partial evidence keeps unknown remainder and missing FX status without zero substitution', () => {
  const d = mtdFixture()
  d.accounts[0].positions.push({ id: 'cash', type: 'cash', currency: 'TWD', symbol: '', quantity: 100, price: 1 })
  const base = structuredClone(d)
  delete base.fxRates.USD
  d.history.snapshots = [history.snapshotOf(base, '2026-09-30T23:30:00')]
  delete d.fxRates.USD

  const dom = renderMtd(d)
  const doc = dom.window.document
  assert.match(doc.querySelector('.mtd-badge').textContent, /部分拆解/)
  assert.equal(doc.querySelector('.mtd-note').getAttribute('role'), 'status')
  assert.match(doc.querySelector('.mtd-note').textContent, /部分可拆解.*匯率/)
  dom.window.close()
})

test('legacy snapshot without valuation evidence shows observed delta and residual without inventing factors', () => {
  const d = mtdFixture()
  delete d.history.snapshots[0].valuation
  const dom = renderMtd(d)
  const doc = dom.window.document
  assert.match(doc.querySelector('.mtd-badge').textContent, /未拆解明細/)
  assert.match(doc.querySelector('.mtd-delta').textContent, /\+1,480/)
  const rows = [...doc.querySelectorAll('.mtd-factor-row')]
  assert.equal(rows.length, 4)
  assert.match(rows[0].textContent, /匯率影響.*尚無法拆解/)
  assert.match(rows[3].textContent, /未解釋差額.*NT\$ \+1,480/)
  dom.window.close()
})

test('Overview integrates hero with single total figure, MTD panel, chart controls, and daily card', () => {
  const d = mtdFixture()
  d.liabilities = [{ id: 'loan', name: 'Loan', kind: 'other', currency: 'TWD', balance: 1000 }]
  const noop = () => {}
  const dom = new JSDOM(
    renderToStaticMarkup(
      createElement(Overview, { data: d, onGoRates: noop, onNewAccount: noop, onImport: noop, onOpenAccount: noop }),
    ),
  )
  const doc = dom.window.document
  const timeline = doc.querySelector('.snapshot-timeline')
  assert.equal(timeline.querySelectorAll('.hero-figure').length, 1)
  assert.match(timeline.querySelector('.hero-figure').textContent, /33,480/)
  assert.ok(timeline.querySelector('.overview-hero-date'))
  assert.ok(timeline.querySelector('.mtd-panel'))
  assert.ok(timeline.querySelector('.trend-mode'))
  assert.ok(timeline.querySelector('.trend-range'))
  assert.ok(doc.querySelector('.daily-asset-change'))
  assert.ok(doc.querySelector('.timeline-browse'))
  dom.window.close()
})
