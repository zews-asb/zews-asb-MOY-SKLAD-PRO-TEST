import { escape } from './stock-journal.js'
import { decimal, displayDecimal, moneyScale, quantityScale, rubles, stockDate, localDay, normalizeDecimal } from './stock-format.js'
import { loanRows } from './stock-custody.js'

const qty=value=>displayDecimal(decimal(value,quantityScale),quantityScale)
export function homeMarkup(snapshot,sources,pending,conflicts,attention) {
  const data=snapshot?.confirmed
  const active=sources.warehouses.filter(row=>!row.deleted&&!row.archived&&!row.createConflict)
  const confirmedWarehouses=(sources.confirmedWarehouses||[]).filter(row=>!row.deleted&&!row.archived)
  const actual=new Set(data?.balances?.map(row=>row.item_id)||[])
  const projected=new Set()
  for(const [key,value] of snapshot?.tentative.balances||[]) if(value>0n) projected.add(JSON.parse(key)[0])
  const loans=snapshot?loanRows(snapshot):[]
  const confirmedLoans=loans.filter(row=>row.confirmed>0n)
  const projectedLoans=loans.filter(row=>row.projected>0n)
  const overdue=confirmedLoans.filter(row=>row.document?.due_on&&row.document.due_on<localDay())
  const low=(data?.thresholds||[]).filter(row=>row.belowMinimum)
  const activeIds=new Set(confirmedWarehouses.map(row=>row.id))
  const unplaced=new Set((data?.balances||[]).filter(row=>activeIds.has(row.warehouse_id)&&!row.place_id).map(row=>row.item_id))
  const actualCount=data?.metrics?.actual??actual.size
  const projectedCount=actualCount+projected.size-actual.size
  const unplacedCount=data?.metrics?.unplaced??unplaced.size
  const value=data?.valuation?decimal(data.valuation.known_value,moneyScale):null
  const held=(data?.balances||[]).filter(row=>row.loan_id&&decimal(row.quantity,quantityScale)>0n)
  const heldValue=held.reduce((amount,row)=>amount+decimal(row.known_value,moneyScale),0n)
  const monetary=amount=>value==null?'—':rubles(amount)
  const metrics=[['Общая известная стоимость',monetary(value)],['На складах',monetary(value==null?null:value-heldValue)],
    ['На руках',monetary(heldValue)],['Активные склады',confirmedWarehouses.length],
    ['Карточки в собственности',data?actualCount:'—'],['Позиций на руках',data?confirmedLoans.length:'—']]
  const drafts=snapshot?.operations.filter(op=>op.command.type==='document'&&op.status==='draft').length||0
  return '<h1>Главная</h1><p class="place-meta"><time datetime="'+localDay()+'">'+stockDate(localDay())+'</time> · '+(navigator.onLine?'Подтверждённые показатели':'Без интернета · подтверждённые данные устройства')+'</p>'+
    '<div class="metrics stock-metrics">'+metrics.map(([label,value])=>'<div><label>'+label+'</label><strong>'+value+'</strong></div>').join('')+'</div>'+
    (data?.valuation?.unknown_items?'<p role="status">Оценка неполная. У части имущества стоимость неизвестна.</p>':'')+
    (pending?'<p>Ожидают синхронизации: '+pending+'</p>':'')+
    (active.length!==confirmedWarehouses.length||projectedCount!==actualCount||projectedLoans.length!==confirmedLoans.length?
      '<p class="place-meta">Предварительно: склады '+active.length+' · карточки '+projectedCount+' · позиции на руках '+projectedLoans.length+'</p>':'')+
    '<div class="stock-row-actions stock-home-actions">'+[['receipt','Приход'],['expense','Расход'],['transfer','Перемещение'],['issue','Выдача'],['return','Возврат']]
      .map(([id,label])=>'<button data-home-op="'+id+'">'+label+'</button>').join('')+'<button data-home-search>Найти имущество</button></div>'+
    '<h2>Требует внимания</h2><div class="stock-attention">'+[
      ['low','Требуется пополнение',low.length],['unplaced','Не размещено',unplacedCount],
      ['overdue','Просроченные возвраты',overdue.length],['conflicts','Конфликты синхронизации',conflicts],['drafts','Черновики',drafts]]
      .map(([key,label,count])=>'<button data-attention="'+key+'">'+label+' <b>'+count+'</b></button>').join('')+'</div>'+
    (attention==='low'?'<h2>Требуется пополнение</h2>'+
      (low.map(row=>'<article class="place-details"><button class="place-back" data-low-item="'+escape(row.item_id)+'">'+
        escape(sources.items.get(row.item_id)?.name||'Карточка имущества')+'</button><p>Остаток: '+qty(row.available)+
        ' · минимум: '+qty(row.minimum)+' · не хватает: '+
        displayDecimal(decimal(row.minimum,quantityScale)-decimal(row.available,quantityScale),quantityScale)+'</p></article>').join('')||
          '<p>По сохранённым данным пополнение не требуется.</p>'):'')
}

export function thresholdMarkup(snapshot,itemId) {
  const confirmed=(snapshot.confirmed?.thresholds||[]).find(row=>row.item_id===itemId)
  const pending=snapshot.operations.filter(op=>op.command.type==='threshold'&&op.command.itemId===itemId&&op.status==='pending').at(-1)
  const value=pending?(pending.command.deleted?'':pending.command.minimum):confirmed?.minimum
  return '<div class="stock-threshold"><label>Минимальный остаток<input data-threshold inputmode="decimal" value="'+
    escape(value==null||value===''?'':displayDecimal(decimal(value,quantityScale),quantityScale,false))+'" placeholder="Не установлен"></label>'+
    '<button data-save-threshold>Сохранить минимум</button>'+
    (value!=null&&value!==''?'<button data-delete-threshold>Снять минимум</button>':'')+
    (pending?'<p class="place-meta">Ожидает синхронизации</p>':'')+
    (confirmed?.belowMinimum?'<p>Требуется пополнение · не хватает '+displayDecimal(
      decimal(confirmed.minimum,quantityScale)-decimal(confirmed.available,quantityScale),quantityScale)+'</p>':'')+
    '<p role="alert" data-threshold-error></p></div>'
}

export async function saveThreshold(stock,owner,item,value,remove=false) {
  const s=await stock.snapshot(owner,{view:'refs'})
  const record=s.confirmed?.thresholds.find(row=>row.item_id===item.id)
  const prior=s.operations.filter(op=>op.command.type==='threshold'&&op.command.itemId===item.id&&op.status==='pending').at(-1)
  const minimum=normalizeDecimal(value)
  const baseVersion=prior?(prior.command.deleted?'0':String(BigInt(prior.command.baseVersion)+1n)):record?.revision||'0'
  if(remove&&(!record&&!prior||prior?.command.deleted)) return
  const amount=remove?0n:decimal(minimum,quantityScale)
  if(!remove&&item.details.accounting!=='consumable'&&amount%quantityScale) throw Error('Введите целый минимальный остаток.')
  return stock.enqueue(owner,{type:'threshold',objectId:prior?.command.objectId||record?.id||item.id,
    itemId:item.id,baseVersion,...(prior?{dependsOn:[prior.id]}:item.pendingId?{dependsOn:[item.pendingId]}:{}),
    ...(remove?{deleted:true}:{minimum})})
}
