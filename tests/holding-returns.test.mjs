import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createServer } from 'vite'

let vite, holdingReturns, model, sheet
before(async () => {
  vite = await createServer({ configFile:false, envDir:false, server:{middlewareMode:true,watch:null,hmr:false,ws:false} })
  ;({holdingReturns} = await vite.ssrLoadModule('/src/holdingReturns.ts'))
  model = await vite.ssrLoadModule('/src/model.ts')
  sheet = await vite.ssrLoadModule('/src/importSheet.ts')
})
after(() => vite.close())

const start = '2025-01-01', today = '2026-01-01'
const holding = {id:'p', symbol:'ABC', type:'holding', currency:'USD', quantity:10, price:110, averageCost:80}
const opening = {date:start,price:100}
const dividend = {id:'div',date:'2025-07-02',amount:50,price:100}
const inputs = {opening, dividends:[dividend]}
const run = (returnInputs, extra={}) => holdingReturns({...holding,returnInputs,...extra}, today)
const near = (n,expected) => assert.ok(typeof n === 'number' && Math.abs(n-expected)<1e-8, String(n))

test('starts at actual opening market price, not average cost; no assumed start date', () => {
  assert.equal(run(undefined).xirr,null)
  const noDiv = run({opening,dividends:[]})
  near(noDiv.xirr,.10)
  near(noDiv.twr,.10)
  assert.equal(noDiv.gain,100)
  const result = run(inputs)
  near(result.twr,.155)
  assert.equal(result.gain,150)
  near(50/(1+result.xirr)**(182/365)+1100/(1+result.xirr),1000)
  const noPrice = run({opening,dividends:[{...dividend,price:undefined}]})
  near(noPrice.xirr,result.xirr)
  assert.equal(noPrice.twr,null)
  assert.equal(run(inputs,{price:0}).gain,null)
})

test('fees, buys, partial sales and complete liquidation link subperiods in execution order', () => {
  const trades = [
    {id:'a',date:start,side:'buy',quantity:10,price:100,fee:10},
    {id:'b',date:'2025-04-01',side:'buy',quantity:10,price:120,fee:0},
    {id:'c',date:'2025-07-01',side:'sell',quantity:5,price:130,fee:5},
    {id:'d',date:today,side:'sell',quantity:15,price:140,fee:10},
  ]
  const result = run(undefined,{tradeBook:{openingQuantity:0,trades},quantity:0,price:0})
  assert.equal(result.gain,525)
  near(result.twr,(1000/1010)*(140/100)*(2595/2600)*(2090/2100)-1)
  assert.ok(result.xirr>0)
})

test('dividend without holdings after closing counts in gain but has no reinvestment price basis', () => {
  const trades=[{id:'s',date:'2025-06-02',side:'sell',quantity:10,price:110,fee:1}]
  const result = run(inputs,{tradeBook:{openingQuantity:10,openingCost:80,trades},quantity:0})
  assert.equal(result.gain,149)
  assert.equal(result.twr,null)
  assert.ok(result.xirr>0)
})

test('rejects out of period dividends and unavailable dates', () => {
  for (const date of ['2024-12-31',start,'2026-01-02']) {
    assert.equal(run({opening,dividends:[{...dividend,date}]}).gain,null)
  }
})

test('analytics data survives JSON and matching CSV without creating bank income', () => {
  const payload = returnInputs => ({...model.emptyData(),accounts:[{id:'a',name:'Broker',country:'US',category:'ETF',kind:'investment',positions:[{...holding,averageCost:undefined,returnInputs}]}]})
  const data = model.parseWealthData(JSON.parse(JSON.stringify(payload(inputs))))
  assert.equal(data.version,18)
  assert.deepEqual(data.accounts[0].positions[0].returnInputs,inputs)
  assert.equal(data.bankTransactions?.length??0,0)
  const csv = qty => sheet.importPositionCsv(data,'type,account,kind,country,category,currency,symbol,quantity,price\nposition,Broker,investment,,,USD,ABC,'+qty+',115')
  assert.deepEqual(csv(10).data.accounts[0].positions[0].returnInputs,inputs)
  assert.ok(csv(11).errors.length)
  for (const invalid of [{date:'2025-02-29'},{amount:-1},{price:0},{id:''}]) {
    assert.throws(()=>model.parseWealthData(payload({dividends:[{...dividend,...invalid}]})),/績效/)
  }
})

test('two payouts at the same close are reinvested only once', () => {
  const second = { ...dividend, id:'b' }
  near(run({opening, dividends:[dividend, second]}).twr,.21)
  assert.equal(run({opening, dividends:[dividend, {...second,price:101}]}).twr,null)
})
