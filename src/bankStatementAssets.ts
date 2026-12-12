import { accountIdentity, accountLabel, allocationCategory, newId, type Account, type Position, type WealthData } from './model'
import type { BankTransactionAccount } from './bankTransactions'
import { localDate } from './history'
import { historyCatalog, instrumentKey, parseQuantityDays, validDate, validatePastDate, type QuantityEntry, type QuantityDay } from './quantityHistory'
const CASH_CURRENCIES=new Set(['TWD','USD','SGD','JPY','EUR','GBP','AUD','CAD','HKD','CHF','NZD','CNY'])

// Session-only provenance follows position spreads, but never enters the saved position schema.
const statementSource=Symbol('statementSource')
type StatementPosition=Position & {[statementSource]?:{date:string;quantity:number}}
function fromStatement(p:Position,date:string):Position { return {...p,[statementSource]:{date,quantity:p.quantity}} as StatementPosition }
export function statementChangeDate(before:Position|undefined,after:Position|undefined):string|undefined {
 const source=(after as StatementPosition|undefined)?.[statementSource]
 return source&&source!==(before as StatementPosition|undefined)?.[statementSource]&&source.quantity===after?.quantity?source.date:undefined
}

export interface StatementCashBalance { bank:string; date:string; currency:string; quantity:number }
export interface BankStatementBalance extends StatementCashBalance { id:string; ledgerAccountId:string; accountId:string; fileHash:string }
// Account confirmation is preview-only; the persisted record allowlist removes it.
export type StatementBalanceCandidate = StatementCashBalance & { ledgerAccountId:string; fileHash:string; confirmedAccountId?:string }
const institutions:Record<string,{name:string;country:string;aliases:string[]}> = {
 'HSBC Taiwan':{name:'HSBC',country:'TW',aliases:['HSBC','匯豐','匯豐銀行','滙豐銀行']},
 'HSBC Singapore':{name:'HSBC',country:'SG',aliases:['HSBC','匯豐','匯豐銀行','滙豐銀行']},
 'DBS Singapore':{name:'DBS',country:'SG',aliases:['DBS','DBS Bank','DBS銀行','星展','星展銀行']},
 'DBS Taiwan':{name:'DBS',country:'TW',aliases:['DBS','DBS Bank','DBS銀行','星展','星展銀行']},
 'Taishin':{name:'台新銀行',country:'TW',aliases:['Taishin','台新','台新銀行']},
 'Fubon':{name:'富邦銀行',country:'TW',aliases:['Fubon','富邦','富邦銀行','台北富邦銀行']},
 'E.SUN':{name:'玉山銀行',country:'TW',aliases:['E.SUN','ESUN','玉山','玉山銀行']},
 'Wise':{name:'Wise',country:'SG',aliases:['Wise']},
 'Fubon Nano':{name:'富邦奈米投',country:'TW',aliases:['Fubon Nano','奈米投','富邦奈米投']},
}
export function bankStatementIdentity(bank:string) {
 const identity=Object.hasOwn(institutions,bank)?institutions[bank]:undefined
 return identity ? {...identity,label:accountLabel(identity)} : undefined
}
const normalized=(text:string)=>text.trim().toUpperCase().replace(/[ .]/g,'')
/** The institution a typed bank name means (CSV imports): its key, label or alias, with the country when the alias is shared. */
export function statementInstitution(bank:string):string|undefined {
 const typed=normalized(bank).replace(/[()（）]/g,'')
 const matches=Object.entries(institutions).filter(([key,i])=>[key,accountLabel(i),...i.aliases.flatMap(a=>[a,`${a}${i.country}`])].some(name=>normalized(name).replace(/[()（）]/g,'')===typed))
 return matches.length===1?matches[0][0]:undefined
}
export function matchingStatementAssets(bank:string,accounts:readonly Account[]) {
 const identity=bankStatementIdentity(bank);if(!identity)return []
 return accounts.filter(a=>a.country.trim().toUpperCase()===identity.country&&identity.aliases.some(name=>normalized(name)===normalized(a.name.trim().replace(new RegExp(`\\s+(?:${identity.country}|\\(${identity.country}\\))$`,'i'),''))))
}
export const statementAccountLabel=(bank:string)=>bankStatementIdentity(bank)?.label??bank
export function statementBalanceConfirmation(bank:string,accounts:readonly Account[]) {
 const identity=bankStatementIdentity(bank),matched=matchingStatementAssets(bank,accounts)
 if(!identity||matched.length!==1||accountIdentity(matched[0])===accountIdentity(identity))return undefined
 return {accountId:matched[0].id,statementLabel:identity.label,assetLabel:accountLabel(matched[0])}
}

export function statementLedgerAccount(bank:string,accounts:readonly BankTransactionAccount[]) {
 const identity=bankStatementIdentity(bank);if(!identity)return undefined
 const candidates=accounts.filter(a=>bankStatementIdentity(a.bank)?.label===identity.label)
 const named=candidates.filter(a=>normalized(a.label)===normalized(identity.label))
 return named.length===1 ? named[0] : candidates.length===1 ? candidates[0] : undefined
}
const sourceKey=(b:StatementCashBalance & {fileHash:string})=>JSON.stringify([b.fileHash,bankStatementIdentity(b.bank)?.label,b.date,b.currency])
const fail=():never=>{throw new Error('銀行帳單餘額資料無效')}
export function parseBankStatementBalances(raw:unknown,accounts:readonly BankTransactionAccount[]):BankStatementBalance[] {
 if(!Array.isArray(raw)||raw.length>10000)return fail()
 const ids=new Set<string>(),sources=new Set<string>()
 return raw.map(value=>{
  const b=value as BankStatementBalance
  if(!b||typeof b.bank!=='string'||!bankStatementIdentity(b.bank)||typeof b.date!=='string'||!validDate(b.date)||!CASH_CURRENCIES.has(b.currency)||typeof b.quantity!=='number'||!Number.isFinite(b.quantity)||b.quantity<0||b.quantity>1e12||typeof b.fileHash!=='string'||!/^[a-f0-9]{64}$/.test(b.fileHash))return fail()
  if([b.id,b.ledgerAccountId,b.accountId].some(id=>typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)))return fail()
  const ledger=accounts.find(a=>a.id===b.ledgerAccountId)
  if(!ledger||bankStatementIdentity(ledger.bank)?.label!==bankStatementIdentity(b.bank)!.label||ids.has(b.id)||sources.has(sourceKey(b)))return fail()
  ids.add(b.id);sources.add(sourceKey(b))
  return {id:b.id,ledgerAccountId:b.ledgerAccountId,accountId:b.accountId,bank:b.bank,date:b.date,currency:b.currency,quantity:b.quantity,fileHash:b.fileHash}
 })
}
export const statementBalanceRevision=(data:WealthData)=>JSON.stringify([data.accounts,data.history,data.bankStatementBalances])
/** Store only explicit closing cash quantities. Current positions and other currencies are never inferred. */
export function importStatementBalances(data:WealthData,candidates:readonly StatementBalanceCandidate[],now=new Date().toISOString()) {
 if(!candidates.length)return {data,added:0,skipped:0}
 const old=parseBankStatementBalances(data.bankStatementBalances??[],data.bankTransactionAccounts??[])
 const sources=new Set(old.map(sourceKey)),records=[...old],values=new Map<string,number>()
 let days=[...(data.history.quantityDays??[])],added=0,skipped=0
 for(const candidate of candidates){
  const identity=bankStatementIdentity(candidate.bank);if(!identity)return fail()
  validatePastDate(candidate.date,now)
  const source=sourceKey(candidate);if(sources.has(source)){skipped++;continue}
  const assets=matchingStatementAssets(candidate.bank,data.accounts)
  if(assets.length>1)throw new Error('同銀行與國家有多個資產帳戶，請先整併帳戶後再匯入餘額。')
  const asset=assets[0]
  if((candidate.confirmedAccountId!==undefined&&candidate.confirmedAccountId!==asset?.id)||(asset&&accountIdentity(asset)!==accountIdentity(identity)&&candidate.confirmedAccountId!==asset.id))throw new Error('帳單銀行名稱與資產帳戶不同，請先確認對應帳戶。')
  const previousRecords=records.filter(b=>bankStatementIdentity(b.bank)?.label===identity.label)
  const previousIds=new Set(previousRecords.map(b=>b.accountId)),previous=previousRecords[0]
  if(previousIds.size>1||(asset&&previous&&asset.id!==previous.accountId))throw new Error('既有帳單的歷史帳戶與資產帳戶不同，請先核對歷史帳戶後再匯入餘額。')
  const accountId=asset?.id??previous?.accountId??candidate.ledgerAccountId
  const record=parseBankStatementBalances([{...candidate,id:crypto.randomUUID(),accountId}],data.bankTransactionAccounts??[])[0]
  const entry:QuantityEntry={accountId,account:asset?.name??identity.name,category:asset?allocationCategory(asset,{type:'cash'}):'現金與外幣活存',country:identity.country,type:'cash',symbol:'',currency:candidate.currency,quantity:candidate.quantity}
  const valueKey=JSON.stringify([identity.label,candidate.date,candidate.currency])
  if(values.has(valueKey)&&values.get(valueKey)!==candidate.quantity)throw new Error('同日同銀行幣別的帳單餘額不一致，請分批匯入並核對。')
  values.set(valueKey,candidate.quantity)
  const day=days.find(d=>d.date===candidate.date),key=instrumentKey(entry)
  const entries=[...(day?.entries??[]).filter(e=>instrumentKey(e)!==key),entry]
  const addAccount=(accounts:{id:string;name:string}[])=>accounts.some(a=>a.id===accountId)?accounts:[...accounts,{id:accountId,name:entry.account}]
  const coverage=day?.inventory?.accounts??day?.completion?.accounts
  const known=new Set([...entries,...(day?.completion?.entries??[])].map(instrumentKey))
  const missing=coverage&&!coverage.some(a=>a.id===accountId)
   ? historyCatalog({...data,history:{...data.history,quantityDays:days}}).filter(e=>e.accountId===accountId&&!known.has(instrumentKey(e))).map(e=>({...e,quantity:null})) : []
  let next:QuantityDay=day ? {...day,updatedAt:now,entries,
   ...(day.inventory&&{inventory:{...day.inventory,accounts:addAccount(day.inventory.accounts)}}),
   ...(day.completion&&{completion:{...day.completion,accounts:addAccount(day.completion.accounts),entries:[...day.completion.entries.filter(e=>instrumentKey(e)!==key),...missing]}}),
  } : {date:candidate.date,updatedAt:now,entries,sparse:true}
  if(next.inventory&&missing.length){
   const {inventory,...partial}=next
   // Complete inventories and coverage gaps affect only this date, never later period events.
   next={...partial,entries:[entry],sparse:true,completion:{...inventory,entries:[...(day?.entries??[]).filter(e=>instrumentKey(e)!==key),...missing]}}
  }
  days=[...days.filter(d=>d.date!==candidate.date),parseQuantityDays([next])[0]]
  records.push(record);sources.add(source);added++
 }
 if(!added)return {data,added,skipped}
 return {data:{...data,version:14 as const,bankStatementBalances:parseBankStatementBalances(records,data.bankTransactionAccounts??[]),history:{...data.history,quantityDays:days.sort((a,b)=>a.date.localeCompare(b.date))}},added,skipped}
}

export interface StatementAsset { accountId:string; bank:string; label:string; balances:{currency:string;quantity:number;date:string}[] }
/** Banks whose imported closing balances count in history under an id no asset account has, so today's total misses them. */
export function missingStatementAssets(data:WealthData):StatementAsset[] {
 const ids=new Set(data.accounts.map(a=>a.id)),byAccount=new Map<string,BankStatementBalance[]>()
 for(const b of data.bankStatementBalances??[])if(!ids.has(b.accountId))byAccount.set(b.accountId,[...(byAccount.get(b.accountId)??[]),b])
 return [...byAccount].flatMap(([accountId,records])=>{
  const bank=records[0].bank,identity=bankStatementIdentity(bank)
  // A same-named asset account under another id needs the user's mapping; creating one would duplicate it.
  if(!identity||matchingStatementAssets(bank,data.accounts).length)return []
  // Each currency's newest statement; a later import of the same date replaced the history entry, so it wins here too.
  const latest=new Map<string,BankStatementBalance>()
  for(const r of records){const prev=latest.get(r.currency);if(!prev||r.date>=prev.date)latest.set(r.currency,r)}
  const balances=[...latest.values()].filter(r=>r.quantity>0).map(r=>({currency:r.currency,quantity:r.quantity,date:r.date})).sort((a,b)=>a.currency.localeCompare(b.currency))
  return [{accountId,bank,label:identity.label,balances}]
 })
}
/** Asset accounts for the missing banks (only those labels when given), under the ids their history already uses. */
export function createStatementAssets(data:WealthData,labels?:ReadonlySet<string>):WealthData {
 const added=missingStatementAssets(data).filter(s=>!labels||labels.has(s.label)).map((s):Account=>{const identity=bankStatementIdentity(s.bank)!
  return {id:s.accountId,name:identity.name,kind:'bank',country:identity.country,category:'現金與外幣活存',positions:s.balances.map(b=>fromStatement({id:newId(),type:'cash',currency:b.currency,symbol:'',quantity:b.quantity,price:1},b.date))}})
 return added.length?{...data,accounts:[...data.accounts,...added]}:data
}

export interface StatementAssetUpdate { accountId:string; label:string; currency:string; date:string; before:number|null; after:number }
/** Existing asset accounts whose current cash in a currency is older than the newest statement in `candidates`: it was added or
 *  last changed on or before the statement date. A balance with neither date known (saved before they were kept) is left alone.
 *  Run on the data with the candidates imported, so their history account is known. */
export function statementAssetUpdates(data:WealthData,candidates:readonly StatementBalanceCandidate[]):StatementAssetUpdate[] {
 const newest=new Map<string,StatementBalanceCandidate>()
 for(const c of candidates){const key=JSON.stringify([statementAccountLabel(c.bank),c.currency]),prev=newest.get(key);if(!prev||c.date>prev.date)newest.set(key,c)}
 return [...newest.values()].flatMap(c=>{
  const label=statementAccountLabel(c.bank)
  const accountId=(data.bankStatementBalances??[]).find(b=>statementAccountLabel(b.bank)===label)?.accountId
  const account=data.accounts.find(a=>a.id===accountId)
  if(!account)return []
  const cash=account.positions.filter(p=>p.type==='cash'&&p.currency===c.currency)
  // Several balances in one currency: which one the statement means is the user's call.
  if(cash.length>1)return []
  const before=cash[0]?.quantity??null
  if(before===c.quantity||(before===null&&c.quantity<=0))return []
  // A currency the account has no balance in: known to be absent since the account's first saved position.
  const added=cash.length?cash[0].addedAt:account.positions.map(p=>p.addedAt).filter((at):at is string=>!!at).sort()[0]
  const changes=data.history.changes.filter(e=>e.accountId===account.id&&e.type==='cash'&&e.currency===c.currency)
  const pending=cash[0]&&statementChangeDate(undefined,cash[0])
  const last=changes.slice().sort((a,b)=>a.at.localeCompare(b.at)).at(-1)
  // An unsaved manual edit is not safe to replace either.
  if(last&&!pending&&(last.after?.quantity??null)!==before)return []
  const changed=[...changes.map(e=>e.statementDate??localDate(e.at)),...(pending?[pending]:[])].sort().at(-1)??(added&&localDate(added))
  if(!changed||changed>c.date)return []
  return [{accountId:account.id,label:accountLabel(account),currency:c.currency,date:c.date,before,after:c.quantity}]
 }).sort((a,b)=>a.label.localeCompare(b.label)||a.currency.localeCompare(b.currency))
}
/** `updates` written to the current cash balances; a currency the account has no balance in is added. */
export function applyStatementAssetUpdates(data:WealthData,updates:readonly StatementAssetUpdate[]):WealthData {
 if(!updates.length)return data
 return {...data,accounts:data.accounts.map(a=>{
  const mine=updates.filter(u=>u.accountId===a.id);if(!mine.length)return a
  const positions=a.positions.map(p=>{const u=p.type==='cash'&&mine.find(u=>u.currency===p.currency);return u?fromStatement({...p,quantity:u.after},u.date):p})
  const added=mine.filter(u=>!a.positions.some(p=>p.type==='cash'&&p.currency===u.currency)).map(u=>fromStatement({id:newId(),type:'cash',currency:u.currency,symbol:'',quantity:u.after,price:1},u.date))
  return {...a,positions:[...positions,...added]}
 })}
}
