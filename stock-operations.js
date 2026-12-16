import { decimal, displayDecimal, normalizeDecimal, moneyScale, quantityScale } from './stock-format.js'

export const expenseKinds={consume:'Использование материалов',give:'Безвозвратная передача',sale:'Продажа',writeoff:'Списание'}
export const documentNames={receipt:'Приход',transfer:'Перемещение',issue:'Выдача',return:'Возврат',loan_writeoff:'Списание на руках',...expenseKinds}
export const writeoffCauses={breakage:'Поломка',wear:'Износ',loss:'Утрата'}
export const editorScreen=kind=>kind==='loan_writeoff'?'return':['receipt','transfer','issue','return'].includes(kind)?kind:'expense'
export const moving=screen=>['expense','transfer','issue'].includes(screen)
export const editing=screen=>['receipt','expense','transfer','issue','return'].includes(screen)
export const normalizeQuantity=normalizeDecimal
export const coordinates=(warehouseId,placeId)=>({warehouseId,placeId:placeId||null})
export const samePlace=(a,b)=>a?.warehouseId===b?.warehouseId&&(a?.placeId||null)===(b?.placeId||null)
const positionKey=(item,instance,location)=>JSON.stringify([item,instance||null,location.warehouseId,location.placeId||null,null])
export function outgoingStock(snapshot,filter={}) {
  return [...snapshot.tentative.balances].flatMap(([key,quantity])=>{
    const [itemId,instanceId,warehouseId,placeId,loanId]=JSON.parse(key)
    return quantity>0n&&!loanId&&warehouseId&&
      (!filter.warehouseId||filter.warehouseId===warehouseId)&&
      (filter.placeId===undefined||filter.placeId===placeId)?
      [{itemId,instanceId,quantity,from:coordinates(warehouseId,placeId)}]:[]
  })
}
// Group warehouse stock by catalogue item and physical destination, even for
// individually tracked assets. Employee loans and zero quantities are excluded.
export function stockLocations(snapshot) {
  const items=new Map()
  for(const entry of outgoingStock(snapshot)) {
    if(!items.has(entry.itemId)) items.set(entry.itemId,new Map())
    const locations=items.get(entry.itemId)
    const key=JSON.stringify([entry.from.warehouseId,entry.from.placeId])
    const row=locations.get(key)
    if(row) row.quantity+=entry.quantity
    else locations.set(key,{from:entry.from,quantity:entry.quantity})
  }
  return new Map([...items].map(([id,locations])=>[id,[...locations.values()]]))
}

export function lineRemainder(snapshot,origin,lines) {
  const available=new Map()
  return lines.map(line=>{
    const key=positionKey(line.itemId,line.instanceId,line.from||origin)
    const before=available.get(key)??snapshot.tentative.balances.get(key)??0n
    let delivered
    try { delivered=decimal(normalizeQuantity(line.quantity),quantityScale) } catch { delivered=0n }
    const after=before-delivered
    available.set(key,after)
    return {before,after}
  })
}
export function supplyDependencies(snapshot,lines,origin) {
  const incoming=line=>lines.some(current=>current.itemId===line.itemId &&
    (current.instanceId||null)===(line.instanceId||null) && samePlace(current.from||origin,line.to))
  return snapshot.operations.filter(op=>op.status==='pending' && op.command.lines?.some(incoming)).map(op=>op.id)
}
export const failureMessages={
  owner_card_protected:'Карточка владельца защищена от архивирования, удаления и смены признака.',
  object_has_active_loans:'Сначала верните всё имущество по объекту.',
  insufficient_stock:'Доступный остаток изменился. Проверьте склад, место и введённое количество.',
  duplicate_document_instance:'Один экземпляр можно добавить в документ только один раз.',
  duplicate_identifier:'Идентификатор или инвентарный номер уже используется.',
  invalid_stock_data:'Проверьте реквизиты и позиции документа.',
  invalid_quantity:'Проверьте количество.',
  dependency:'Сначала исправьте связанную операцию.',
  instance_unavailable:'Этот экземпляр больше недоступен. Выберите другой экземпляр.',
  same_location:'Укажите место, отличное от исходного.',
  object_unavailable:'Выбранный объект недоступен.',
  warehouse_unavailable:'Склад закрыт или недоступен.',
  place_unavailable:'Место хранения закрыто, перемещено или недоступно.',
  item_unavailable:'Карточка имущества недоступна.',
  dependency_conflict:'Связанная операция отклонена. Сначала проверьте её в очереди.',
  invalid_quantity_precision:'Проверьте количество и допустимую точность.',
  reversal_unavailable:'Документ уже отменён или его нельзя отменить.',
  reversal_has_following_movements:'После документа были операции с этими остатками. Отмена могла бы изменить количество или стоимость.',
  instance_state_changed:'Состояние экземпляра изменилось после документа.',
  replacement_unavailable:'Исходный документ недоступен для исправления.',
  loan_unavailable:'Эта выдача недоступна или принадлежит другому сотруднику.',
  employee_unavailable:'Сотрудник недоступен для этой операции.',
  object_has_history:'Удаление запрещено: объект связан с проведёнными документами.',
  employee_has_active_loans:'Архивирование недоступно, пока у сотрудника есть имущество.',
  employee_has_history:'Удаление запрещено: есть имущество на руках или история операций.',
  instance_condition_required:'Укажите состояние экземпляра.',
  invalid_loan_details:'Проверьте срок и назначение выдачи.',
  revision_conflict:'Сотрудник изменён в другой операции. Откройте актуальную запись.',
  invalid_expense_details:'Проверьте сведения о расходе.'
}

export function quantityIssue(line, accounting) {
  const value=normalizeQuantity(line.quantity)
  if (!/^\d{1,14}(\.\d{1,6})?$/.test(value)) return 'Введите допустимое количество (до шести знаков после запятой).'
  const amount=decimal(value,quantityScale)
  if (amount<=0n) return 'Количество должно быть больше нуля.'
  if (line.instanceId && amount!==quantityScale) return 'Количество экземпляра должно быть равно одному.'
  if (accounting!=='consumable' && amount%quantityScale) return 'Введите целое количество.'
  return ''
}

export function instanceCounts(lines) {
  const counts=new Map()
  for (const {instanceId} of lines) if (instanceId) counts.set(instanceId,(counts.get(instanceId)||0)+1)
  return counts
}

export function addDocumentLine(lines,line,compatible) {
  if (line.instanceId && lines.some(previous=>previous.instanceId===line.instanceId)) return
  const previous=!line.instanceId && compatible && lines.find(candidate=>
    !candidate.instanceId && candidate.itemId===line.itemId && compatible(candidate) &&
    !quantityIssue(candidate,'consumable'))
  if(previous) {
    const total=decimal(normalizeQuantity(previous.quantity),quantityScale)+decimal(normalizeQuantity(line.quantity),quantityScale)
    previous.quantity=displayDecimal(total,quantityScale,false)
  } else if (lines.length<100) lines.push(line)
}

// Preview follows the confirmed source's unknown-first allocation and rounds at the ledger scale.
export function documentValue(lines,kind,confirmedRows,uncertainItems=new Set(),correction=false) {
  const sources=new Map()
  const key=(item,instance,warehouse,place,loan)=>JSON.stringify([item,instance||null,warehouse||null,place||null,loan||null])
  if(kind!=='receipt'&&!correction) for(const row of confirmedRows) {
    sources.set(key(row.item_id,row.instance_id,row.warehouse_id,row.place_id,row.loan_id),{
      quantity:decimal(row.quantity,quantityScale),value:decimal(row.known_value,moneyScale),
      unknown:decimal(row.unknown_quantity,moneyScale)})
  }
  let value=0n, incomplete=false, hasKnown=false
  for(const line of lines) {
    if(quantityIssue(line,'consumable')) {incomplete=true;continue}
    const quantity=decimal(line.quantity,quantityScale)
    if(kind==='receipt') {
      const price=normalizeDecimal(line.unitCost)
      if(!price||!/^\d{1,14}(\.\d{1,12})?$/.test(price)) {incomplete=true;continue}
      value+=(quantity*decimal(price,moneyScale)+quantityScale/2n)/quantityScale
      hasKnown=true
      continue
    }
    const source=sources.get(key(line.itemId,line.instanceId,line.from?.warehouseId,line.from?.placeId,line.loanId))
    if(!source||source.quantity<quantity||uncertainItems.has(line.itemId)) {incomplete=true;continue}
    const moved=quantity*(moneyScale/quantityScale)
    const unknown=moved<source.unknown?moved:source.unknown
    const known=moved-unknown
    const available=source.quantity*(moneyScale/quantityScale)-source.unknown
    const amount=known>0n?(source.value*known+available/2n)/available:0n
    source.quantity-=quantity
    source.value-=amount
    source.unknown-=unknown
    incomplete ||= unknown>0n
    hasKnown ||= known>0n
    value+=amount
    if(line.to) {
      const id=key(line.itemId,line.instanceId,line.to.warehouseId,line.to.placeId,null)
      const target=sources.get(id)||{quantity:0n,value:0n,unknown:0n}
      target.quantity+=quantity
      target.value+=amount
      target.unknown+=unknown
      sources.set(id,target)
    }
  }
  return {value,incomplete,hasKnown}
}
