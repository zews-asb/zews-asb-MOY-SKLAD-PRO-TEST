export const quantityScale=1_000_000n
export const moneyScale=1_000_000_000_000n
export const normalizeDecimal=value=>String(value??'').trim().replace(',','.')
export function localDay() {
  const now=new Date()
  return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10)
}
export function decimal(value,scale) {
  const match=/^(\d+)(?:\.(\d+))?$/.exec(normalizeDecimal(value))
  const digits=String(scale).length-1
  if (!match || (match[2]?.length||0)>digits) throw Error('Проверьте точность числа.')
  return BigInt(match[1])*scale+BigInt((match[2]||'').padEnd(digits,'0')||'0')
}
export function displayDecimal(value,scale,grouped=true) {
  const sign=value<0n?'−':''
  const amount=value<0n?-value:value
  const rest=String(amount%scale).padStart(String(scale).length-1,'0').replace(/0+$/,'')
  const whole=String(amount/scale)
  return sign+(grouped?whole.replace(/\B(?=(\d{3})+(?!\d))/g,' '):whole)+(rest?','+rest:'')
}
export function stockRows(snapshot,item,warehouse,place) {
  const matches=(id,w,p)=>w && (!item||id===item) && (!warehouse||w===warehouse) &&
    (place===undefined||p===place)
  const rows=(snapshot.confirmed?.balances||[]).filter(row=>matches(row.item_id,row.warehouse_id,row.place_id))
  const tentative=[...snapshot.tentative.balances].flatMap(([key,quantity])=>{
    const [item_id,instance_id,warehouse_id,place_id]=JSON.parse(key)
    return quantity>0n&&matches(item_id,warehouse_id,place_id)?[{item_id,instance_id,warehouse_id,place_id,quantity}]:[]
  })
  return {rows,tentative}
}
export function summary(rows) {
  return rows.reduce((total,row)=>({
    quantity:total.quantity+decimal(row.quantity,quantityScale),
    value:total.value+decimal(row.known_value,moneyScale),
    incomplete:total.incomplete||decimal(row.unknown_quantity,moneyScale)>0n,
    hasKnown:total.hasKnown||decimal(row.quantity,quantityScale)*(moneyScale/quantityScale)>decimal(row.unknown_quantity,moneyScale)
  }),{quantity:0n,value:0n,incomplete:false,hasKnown:false})
}

export function stockDate(value) {
  if(!value) return ''
  const date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if(date) return [date[3],date[2],date[1]].join('.')
  const parsed=new Date(value)
  return Number.isNaN(parsed.valueOf())?'':parsed.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'})
}

export function rubles(value) {
  const cent=moneyScale/100n
  const negative=value<0n
  const cents=((negative?-value:value)+cent/2n)/cent
  const digits=String(cents/100n).replace(/\B(?=(\d{3})+(?!\d))/g,' ')
  return (negative&&cents?'−':'')+digits+','+String(cents%100n).padStart(2,'0')+' ₽'
}

export function stockQuantity(value,unit='') {
  const text=String(value)
  const amount=typeof value==='bigint'?value:text.startsWith('-')?-decimal(text.slice(1),quantityScale):decimal(text,quantityScale)
  return displayDecimal(amount,quantityScale)+(unit?' '+unit:'')
}

export function signedRubles(value) {
  if(value==null||value==='') return 'Не указана'
  const text=String(value)
  return rubles(text.startsWith('-')?-decimal(text.slice(1),moneyScale):decimal(text,moneyScale))
}

export function inventoryLabel(value) {
  return !value||/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)?
    'Назначается при синхронизации':value
}

export function normalizeSearch(value) {
  return String(value??'').toLowerCase().replace(/ё/g,'е')
    .replace(/(\d)\s*[xх×*]\s*(?=\d)/g,'$1×')
    .replace(/(\d)[.,](?=\d)/g,'$1,').trim().replace(/\s+/g,' ')
}

export function searchTerms(value) {
  const normalized=normalizeSearch(value)
  return normalized?normalized.split(' '):[]
}

export function matchesTerms(terms,values) {
  if(!terms.length) return true
  const fields=values.map(normalizeSearch)
  return terms.every(term=>fields.some(field=>field.includes(term)))
}
