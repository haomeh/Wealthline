import { emptyData, type WealthData } from './model'

const monthShift = (ym: string, delta: number) => {
  const year = Number(ym.slice(0, 4))
  const month = Number(ym.slice(5, 7)) - 1 + delta
  const d = new Date(Date.UTC(year, month, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

const monthEnd = (ym: string) => {
  const year = Number(ym.slice(0, 4))
  const mon = Number(ym.slice(5, 7))
  return `${ym}-${String(new Date(year, mon, 0).getDate()).padStart(2, '0')}`
}

/**
 * Returns a self-contained synthetic WealthData fixture for read-only demo mode.
 * All prices, FX rates, and cashflow records are pre-populated so no network calls occur.
 */
export function createDemoData(now = new Date().toISOString()): WealthData {
  const currentYm = now.slice(0, 7)
  const prevYm = monthShift(currentYm, -1)
  const prev2Ym = monthShift(currentYm, -2)
  const prevEnd = monthEnd(prevYm)
  const prev2End = monthEnd(prev2Ym)

  return {
    ...emptyData(),
    updatedAt: now,
    fxRates: { USD: 32 },
    fxManual: ['USD'],
    fxUpdatedAt: now,
    accounts: [
      {
        id: 'demo-bank',
        name: '範例薪轉銀行',
        kind: 'bank',
        country: 'TW',
        category: '現金與外幣活存',
        positions: [
          { id: 'demo-p1', type: 'cash', currency: 'TWD', symbol: '', quantity: 420000, price: 1 },
        ],
      },
      {
        id: 'demo-broker',
        name: '範例台股證券',
        kind: 'investment',
        country: 'TW',
        category: '國內股票 (台股)',
        positions: [
          { id: 'demo-p2', type: 'cash', currency: 'TWD', symbol: '', quantity: 80000, price: 1 },
          { id: 'demo-p3', type: 'holding', currency: 'TWD', symbol: '0050.TW', name: '範例 ETF', quantity: 2000, price: 185, priceManual: true },
        ],
      },
      {
        id: 'demo-us',
        name: '範例海外券商',
        kind: 'investment',
        country: 'US',
        category: '海外股票 (美股)',
        positions: [
          { id: 'demo-p4', type: 'holding', currency: 'USD', symbol: 'VTI', name: '範例美股 ETF', quantity: 25, price: 280, priceManual: true },
        ],
      },
    ],
    liabilities: [
      { id: 'demo-loan', name: '範例信貸', kind: 'personal', currency: 'TWD', balance: 150000 },
    ],
    bankTransactionAccounts: [
      { id: 'demo-ledger', label: '範例活存帳戶', bank: '範例銀行' },
    ],
    bankTransactions: [
      { id: 'demo-b1', accountId: 'demo-ledger', date: `${prev2Ym}-10`, description: '範例薪資入帳', currency: 'TWD', direction: 'credit', amount: 72000, classification: { kind: 'income', category: '薪資' } },
      { id: 'demo-b2', accountId: 'demo-ledger', date: `${prevYm}-10`, description: '範例薪資入帳', currency: 'TWD', direction: 'credit', amount: 75000, classification: { kind: 'income', category: '薪資' } },
      { id: 'demo-b3', accountId: 'demo-ledger', date: `${prevYm}-18`, description: '範例房租轉帳', currency: 'TWD', direction: 'debit', amount: 22000, classification: { kind: 'expense', category: '生活繳費' } },
      { id: 'demo-b4', accountId: 'demo-ledger', date: `${currentYm}-05`, description: '範例待確認轉帳', currency: 'TWD', direction: 'debit', amount: 3500, classification: { kind: 'pending' } },
    ],
    expenses: [
      { id: 'demo-c1', date: `${prev2Ym}-14`, description: '範例超商消費', card: '範例信用卡', currency: 'TWD', amount: 1800, category: '餐飲' },
      { id: 'demo-c2', date: `${prevYm}-16`, description: '範例交通月票', card: '範例信用卡', currency: 'TWD', amount: 1200, category: '交通' },
      { id: 'demo-c3', date: `${currentYm}-03`, description: '範例待分類消費', card: '範例信用卡', currency: 'TWD', amount: 950 },
    ],
    history: {
      snapshots: [
        {
          date: prev2End,
          at: `${prev2End}T23:00:00Z`,
          total: 1030000,
          liabilityTotal: 165000,
          netWorth: 865000,
          accounts: [
            { id: 'demo-bank', name: '範例薪轉銀行', value: 390000 },
            { id: 'demo-broker', name: '範例台股證券', value: 420000 },
            { id: 'demo-us', name: '範例海外券商', value: 220000 },
          ],
          categories: { '現金與外幣活存': 390000, '國內股票 (台股)': 420000, '海外股票 (美股)': 220000 },
        },
        {
          date: prevEnd,
          at: `${prevEnd}T23:00:00Z`,
          total: 1065000,
          liabilityTotal: 158000,
          netWorth: 907000,
          accounts: [
            { id: 'demo-bank', name: '範例薪轉銀行', value: 405000 },
            { id: 'demo-broker', name: '範例台股證券', value: 436000 },
            { id: 'demo-us', name: '範例海外券商', value: 224000 },
          ],
          categories: { '現金與外幣活存': 405000, '國內股票 (台股)': 436000, '海外股票 (美股)': 224000 },
        },
      ],
      changes: [],
    },
  }
}
