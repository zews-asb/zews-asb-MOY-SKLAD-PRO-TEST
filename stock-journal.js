import { placeLabel } from './stock-explorer.js'
import { stockDate, signedRubles, inventoryLabel, stockQuantity, localDay, decimal, moneyScale } from './stock-format.js'
import { documentNames, editorScreen, failureMessages, writeoffCauses } from './stock-operations.js'
import { conditions } from './stock-custody.js'

export const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const documentLabels={...documentNames,reverse:'Отмена'}
const statusNames={posted:'Проведён',cancelled:'Отменён',pending:'Ожидает синхронизации',conflict:'Требуется проверка',draft:'Черновик',synced:'Синхронизирован'}
const glyph={receipt:'↓',consume:'↑',transfer:'↔',issue:'⇢',return:'↩',give:'⇥',sale:'₽',writeoff:'−',loan_writeoff:'−',reverse:'↶'}
const opts=(entries,chosen)=>entries.map(([value,name])=>'<option value="'+escape(value)+'"'+(value===chosen?' selected':'')+'>'+escape(name)+'</option>').join('')
const searchText=(d,ctx)=>[d.number,d.note,JSON.stringify(d.receipt_details||{}),JSON.stringify(d.expense_details||{}),
  d.loan_purpose,ctx.employees.get(d.employee_id),ctx.objects.get(d.work_object_id),
  ...(d.items||[]).map(id=>ctx.items.get(id)?.name),...(d.warehouses||[]).map(id=>ctx.warehouses.get(id)),
  ...(d.positions||[]).flatMap(row=>[row.inventory_no,row.serial_no]),
  ...(d.instances||[]).flatMap(id=>[ctx.instances.get(id)?.inventory_no,ctx.instances.get(id)?.serial_no])].join(' ').toLocaleLowerCase('ru')

function positionsMatch(doc,q) {
  if(!q.item&&!q.instance&&!q.warehouse&&!q.place) return true
  const lines=doc.positions||doc.lines?.map(line=>({...line,sites:line.legs}))
  if(!lines) return !q.place&&(!q.warehouse||doc.warehouses?.includes(q.warehouse))&&
    (!q.item||doc.items?.includes(q.item))&&(!q.instance||doc.instances?.includes(q.instance))
  return lines.some(line=>(!q.item||line.item_id===q.item)&&(!q.instance||line.instance_id===q.instance)&&
    ((!q.warehouse&&!q.place)||line.sites?.some(site=>site.warehouse_id&&(!q.warehouse||site.warehouse_id===q.warehouse)&&
      (!q.place||(site.place_id||'none')===q.place))))
}
function matches(d,q,ctx) {
  const local=!['posted','cancelled'].includes(d.status)
  return (!q.kind||d.kind===q.kind)&&(!q.status||(q.status==='unposted'?local&&d.status!=='draft':d.status===q.status))&&
    (!q.sync||(q.sync==='synced'?!local:d.status===q.sync))&&(!q.number||d.number===q.number)&&
    (!q.from||d.document_date>=q.from)&&(!q.to||d.document_date<=q.to)&&positionsMatch(d,q)&&
    (!q.employee||d.employee_id===q.employee)&&(!q.object||d.work_object_id===q.object)&&
    (!q.query||searchText(d,ctx).includes(q.query.trim().toLocaleLowerCase('ru')))
}

function localQuantity(value,unit) {
  try {return stockQuantity(value,unit)} catch {return String(value??'')}
}

function localDocument(op) {
  const cmd=op.editCommand||op.command
  return {id:cmd.objectId,local:op.id,kind:cmd.kind,status:op.status,reverses:cmd.reverses,number:op.receipt?.number,
    document_date:cmd.date,note:cmd.note,receipt_details:cmd.receiptDetails,expense_details:cmd.expenseDetails,
    employee_id:cmd.employeeId,work_object_id:cmd.workObjectId,reason:op.receipt?.reason,
    line_count:cmd.lines?.length||0,
    positions:cmd.lines?.map(line=>({item_id:line.itemId,instance_id:line.instanceId,
      inventory_no:line.instance?.inventoryNo,serial_no:line.instance?.serialNo,
      sites:[[line.from,true],[line.to,false]].filter(([loc])=>loc).map(([loc,out])=>({
        warehouse_id:loc.warehouseId,place_id:loc.placeId,out}))}))||[],
    items:cmd.lines?.map(line=>line.itemId)||[],instances:cmd.lines?.map(line=>line.instanceId)||[],
    warehouses:cmd.lines?.flatMap(line=>[line.from?.warehouseId,line.to?.warehouseId])||[]}
}

function initialFromDocument(doc,correct) {
  const receive=['receipt','return'].includes(doc.kind)
  const sourceLeg=line=>line.legs.find(leg=>leg.warehouse_id&&(receive?!leg.quantity_delta.startsWith('-'):leg.quantity_delta.startsWith('-')))
  const targetLeg=line=>line.legs.find(leg=>leg.warehouse_id&&!leg.quantity_delta.startsWith('-'))
  const coords=leg=>leg?{warehouseId:leg.warehouse_id,placeId:leg.place_id}:null
  const origin=doc.lines.map(sourceLeg).find(Boolean)
  const dest=doc.lines.map(targetLeg).find(Boolean)
  return {objectId:crypto.randomUUID(),kind:doc.kind,date:correct?doc.document_date:localDay(),note:doc.note,employeeId:doc.employee_id||'',
    workObjectId:doc.work_object_id||'',receiptDetails:doc.receipt_details||{},expenseDetails:doc.expense_details||{},
    dueOn:correct?doc.due_on||'':'',loanPurpose:doc.loan_purpose||'',
    warehouseId:origin?.warehouse_id||'',placeId:origin?.place_id||'',destinationWarehouse:dest?.warehouse_id||'',
    destinationPlace:dest?.place_id||'', importedSource:coords(origin),importedTarget:coords(dest),
    ...(correct?{replaces:doc.id,correctionReverseId:crypto.randomUUID(),reversalDate:localDay()}:{}),
    lines:doc.lines.map(line=>{
      const to=targetLeg(line)
      const importedDestination=doc.kind==='transfer'?(to?.place_id||'none'):undefined
      const a=line.instance
      return {id:crypto.randomUUID(),itemId:line.item_id,quantity:line.quantity,unitCost:line.purchase_unit_cost||'',
        originalSource:coords(sourceLeg(line)),
        ...(doc.kind==='transfer'?{destinationPlace:importedDestination,importedDestination,originalTarget:coords(to)}:{}),
        ...(['return','loan_writeoff'].includes(doc.kind)?{loanId:line.loan_id}:{}),
        ...(line.instance_id?{instanceId:doc.kind==='receipt'&&!correct?crypto.randomUUID():line.instance_id,
          ...(doc.kind==='receipt'&&a?{instance:{inventoryNo:correct?a.inventory_no:'',serialNo:correct?a.serial_no:'',
            condition:a.condition,warrantyUntil:a.warranty_until,note:a.note}}:{}),
          ...(line.condition_after?{condition:line.condition_after,conditionNote:line.condition_note}:{} )}:{} )}
    })}
}

export function mountJournal(host,{stock,cloud,owner,snapshot,sources,fixed={},onEdit,onClose,onConflict,initialDoc,preview=false}) {
  const ctx={items:sources.items,warehouses:new Map(sources.warehouses.map(w=>[w.id,w.name])),
    employees:new Map((snapshot.confirmed?.employees||[]).map(e=>[e.id,e.name])),
    objects:new Map((snapshot.confirmed?.objects||[]).map(e=>[e.id,e.name])),
    instances:new Map((snapshot.confirmed?.instances||[]).map(e=>[e.id,e]))}
  const filterKey=!preview&&!Object.keys(fixed).length?'sklad-journal-filters:'+owner:null
  const defaults={order:'date_desc',...fixed}
  const q={...defaults}
  if(filterKey) try {Object.assign(q,JSON.parse(localStorage.getItem(filterKey))||{})} catch {}
  const saveFilters=()=>{if(filterKey) try {localStorage.setItem(filterKey,JSON.stringify(q))} catch {}}
  let abbreviated=preview
  let entries=[],marker=null,version=0,detailId=null,loading=false,limited=false
  const fields=(key,label,type='text')=>'<label>'+label+'<input name="'+key+'" type="'+type+'" value="'+escape(q[key])+'"></label>'
  function select(key,label,values) {
    return '<label>'+label+'<select name="'+key+'" aria-label="'+label+'">'+
      opts([['','Все'],...values],q[key])+'</select></label>'
  }
  host.classList.add('stock-desk')
  host.innerHTML='<form class="stock-form" data-journal-filters'+(abbreviated?' hidden':'')+'><h2>Поиск и фильтры</h2>'+fields('query','Поиск','search')+
    '<label>Порядок<select name="order" aria-label="Порядок">'+opts([
      ['number_desc','Новые номера'],['number_asc','Старые номера'],['date_desc','Новые даты'],['date_asc','Старые даты']],q.order)+'</select></label>'+
    '<details'+(fixed.status||q.place||q.item||q.kind||q.sync||q.employee||q.object||q.warehouse||q.from||q.to||q.number?' open':'')+'><summary>Дополнительные фильтры</summary>'+
    fields('from','Дата с','date')+fields('to','Дата по','date')+fields('number','Номер')+
    select('kind','Тип операции',Object.entries(documentLabels))+select('status','Статус документа',[['posted','Проведён'],['cancelled','Отменён'],['draft','Черновик'],['unposted','Не проведён']])+
    select('sync','Синхронизация',[['synced','Синхронизирован'],['pending','Ожидает синхронизации'],['conflict','Требуется проверка'],['draft','Черновик']])+
    select('warehouse','Склад',[...ctx.warehouses])+select('place','Место хранения',[])+(!fixed.item?select('item','Имущество',[]):'')+
    select('object','Объект',[...ctx.objects])+select('employee','Сотрудник',[...ctx.employees])+
    (fixed.item&&!fixed.instance?select('instance','Экземпляр',[...ctx.instances.values()].filter(i=>i.item_id===fixed.item).map(i=>[i.id,inventoryLabel(i.inventory_no)])):'')+
    '</details><button class="primary" type="submit">Применить фильтры</button><button type="button" data-journal-reset>Сбросить фильтры</button></form><div data-journal-results></div><div data-journal-detail hidden></div>'
  const form=host.querySelector('form'), result=host.querySelector('[data-journal-results]'), detail=host.querySelector('[data-journal-detail]')
  const extraFilters=form.querySelector('details')
  const itemFilter=form.elements.namedItem('item')
  function loadItemOptions() {
    if(!itemFilter||!extraFilters.open||itemFilter.dataset.loaded) return
    const items=[...ctx.items.values()].filter(item=>item.kind==='item').map(item=>[item.id,item.name])
    itemFilter.innerHTML=opts([['','Все'],...items],q.item)
    itemFilter.dataset.loaded='true'
  }
  function updatePlaces() {
    const warehouse=form.elements.warehouse.value
    form.elements.place.innerHTML=opts([['','Все'],['none','Не размещено'],...[...sources.places.values()]
      .filter(row=>!warehouse||row.warehouseId===warehouse).map(row=>[row.id,placeLabel(sources.places,row.id)])],q.place)
  }
  form.elements.warehouse.onchange=updatePlaces
  updatePlaces()
  extraFilters.ontoggle=loadItemOptions
  loadItemOptions()
  function legPlace(leg,doc) {
    if(leg.loan_id) return ctx.employees.get(doc.employee_id)||'У сотрудника'
    return (ctx.warehouses.get(leg.warehouse_id)||'Склад')+
      ' / '+placeLabel(sources.places,leg.place_id)
  }
  function legCost(leg) {
    const positive=value=>String(value||'0').replace(/^-/,'')
    const unknown=decimal(positive(leg.unknown_delta),moneyScale)
    const amount=decimal(positive(leg.quantity_delta),moneyScale)
    return signedRubles(unknown>0n&&unknown===amount?null:leg.value_delta)+(unknown>0n?' · оценка неполная':'')
  }
  function timeline(doc) {
    if(!fixed.instance) return ''
    return (doc.instance_events||[]).map(event=>(event.legs||[]).map(leg=>
      '<p class="place-meta">'+(leg.quantity_delta.startsWith('-')?'Откуда: ':'Куда: ')+escape(legPlace(leg,doc))+'</p>').join('')+
      (event.condition_after?'<p>'+escape(conditions[event.condition_before]||'—')+' → '+escape(conditions[event.condition_after])+
        (event.condition_note?' · '+escape(event.condition_note):'')+'</p>':'')).join('')
  }
  function draw() {
    const locals=snapshot.operations.filter(op=>op.command.type==='document'&&['draft','pending','conflict'].includes(op.status))
      .map(localDocument).reverse().filter(row=>matches(row,q,ctx))
    const remote=entries.filter(row=>!locals.some(local=>local.id===row.id))
    const groups=[...locals,...remote]
    const legacy=q.status==='conflict'&&onConflict?(sources.legacy||[]).filter(op=>op.status==='conflict'):[]
    const legacyRows=legacy.map(op=>{
      const area=op.type.startsWith('catalog.')?'catalog':op.type.startsWith('place.')?'places':'warehouses'
      return '<article class="place-details"><b>'+escape(op.payload?.name||op.label||'Конфликт синхронизации')+'</b>'+
        '<button data-conflict-area="'+area+'" data-conflict-id="'+escape(op.id)+'">Открыть очередь</button></article>'
    }).join('')
    result.innerHTML=(limited?'<p role="status">Доступна только сохранённая часть истории.</p>':'')+
      legacyRows+
      listRows(abbreviated?groups.slice(0,5):groups)+
      (loading?'<p role="status">Загрузка…</p>':!groups.length&&!legacy.length?'<p>Документы не найдены.</p>':'')+
      (abbreviated?'<button type="button" data-journal-full>Полная история</button>':
        marker?'<button type="button" class="primary" data-journal-next>Ещё документы</button>':'')
  }
  function listRows(rows) {
    const drafts=rows.filter(row=>row.status==='draft')
    const visible=rows.filter(row=>row.status!=='draft')
    const article=row=>{
      const from=new Set(),to=new Set()
      for(const line of row.positions||[]) for(const site of line.sites||[]) {
        (site.out?from:to).add(legPlace(site,row))
      }
      const directions=[...from].join(', ')+((from.size&&to.size)?' → ':'')+[...to].join(', ')
      const items=(row.items||[]).slice(0,3).map(id=>ctx.items.get(id)?.name).filter(Boolean)
      const location=ctx.employees.get(row.employee_id),object=ctx.objects.get(row.work_object_id)
      const link=row.local?'data-journal-local="'+escape(row.local)+'"':'data-journal-document="'+escape(row.id)+'"'
      const value=row.known_value==null?'':row.incomplete&&!row.has_known?'Не указана':signedRubles(row.known_value)
      return '<article class="place-details journal-row"><button class="explorer-card" '+link+'>'+
        '<b><span aria-hidden="true">'+(glyph[row.kind]||'◇')+'</span> '+escape(documentLabels[row.kind]||row.kind)+
        (row.number?' № '+escape(row.number):'')+'</b>'+
        '<span>'+escape(stockDate(row.document_date))+' · '+escape(statusNames[row.status])+
        (row.local?'':' · Синхронизирован')+'</span>'+
        (row.line_count!==undefined?'<span>Позиций: '+row.line_count+(items.length?' · '+escape(items.join(', ')):'')+'</span>':'')+
        (directions?'<span>'+escape(directions)+'</span>':'')+
        (location||object?'<span>'+escape([location,object].filter(Boolean).join(' · '))+'</span>':'')+
        (value?'<span>Стоимость: '+escape(value)+(row.incomplete?' · оценка неполная':'')+'</span>':'')+
        (row.reason?'<span>'+escape(failureMessages[row.reason]||'Требуется проверка')+'</span>':'')+'</button>'+
        timeline(row)+(row.replaces?'<p class="place-meta">Исправленный документ</p>':'')+'</article>'
    }
    const byDate=new Map()
    for(const row of visible) {
      if(!byDate.has(row.document_date)) byDate.set(row.document_date,[])
      byDate.get(row.document_date).push(row)
    }
    return (drafts.length?'<h3>Черновики</h3>'+drafts.map(article).join(''):'')+
      [...byDate].map(([date,docs])=>'<h3 class="journal-date">'+escape(stockDate(date)||'Дата не указана')+'</h3>'+
        docs.map(article).join('')).join('')
  }
  let controller
  async function load(append=false) {
    controller?.abort()
    controller=new AbortController()
    const request=controller
    const turn=++version
    if(!append){entries=[];marker=null}
    loading=true;draw()
    const criteria={...q}
    for(const key of ['warehouse','place','item','instance','employee','object']) if(!criteria[key]) delete criteria[key]
    try {
      if(!navigator.onLine || ['pending','conflict','draft','unposted'].includes(q.status)||q.sync&&q.sync!=='synced') {
        if(!navigator.onLine) throw Error()
      } else {
        const response=await cloud.readJournal(criteria,marker,abbreviated?5:30,request.signal)
        if(turn!==version||!host.isConnected||owner!==cloud.session()?.id) return
        const seen=new Set(entries.map(row=>row.id))
        entries.push(...response.rows.filter(row=>!seen.has(row.id)))
        marker=response.next
        void stock.journal(owner,response.rows).catch(()=>{})
        limited=false
      }
    } catch {
      if(request.signal.aborted) return
      limited=true;marker=null
      const cached=await stock.journal(owner).catch(()=>[])
      if(turn!==version||!host.isConnected||owner!==cloud.session()?.id) return
      entries=cached.map(row=>row.summary||row.detail).filter(row=>row&&matches(row,criteria,ctx)).sort((a,b)=>{
        const date=criteria.order.startsWith('date')?a.document_date.localeCompare(b.document_date):0
        const delta=BigInt(a.number||0)-BigInt(b.number||0)
        return (criteria.order.endsWith('asc')?1:-1)*(date||(delta>0n?1:delta<0n?-1:0))
      })
    } finally { if(turn===version&&host.isConnected){loading=false;draw()} }
  }
  async function show(id) {
    detailId=id
    detail.hidden=false;form.hidden=true;result.hidden=true
    detail.innerHTML='<p role="status">Загрузка документа…</p>'
    let doc
    try {
      if(navigator.onLine) doc=await cloud.readDocument(id)
      if(doc) await stock.journal(owner,[doc])
    } catch { /* The same owner's cached document remains available. */ }
    if(!doc) doc=(await stock.journal(owner).catch(()=>[])).find(row=>row.id===id)?.detail
    if(!host.isConnected||detailId!==id||owner!==cloud.session()?.id) return
    const back='<button class="place-back" data-journal-back>‹ К журналу</button>'
    if(!doc) {detail.innerHTML=back+'<p>Документ ещё не сохранён на устройстве.</p>';return}
    const references=[['Исходный документ',doc.reverses||doc.replaces],['Отменяющий документ',doc.reversal],['Исправленный документ',doc.correction]]
    detail.innerHTML=back+'<h2>'+escape(documentLabels[doc.kind])+' № '+escape(doc.number)+'</h2><p>'+
      escape(stockDate(doc.document_date))+' · '+escape(statusNames[doc.status])+' · Синхронизирован</p>'+
      (doc.employee_id?'<p>Сотрудник: '+escape(ctx.employees.get(doc.employee_id)||'')+'</p>':'')+
      (doc.work_object_id?'<p>Объект: '+escape(ctx.objects.get(doc.work_object_id)||'')+'</p>':'')+
      (doc.due_on?'<p>Срок возврата: '+escape(stockDate(doc.due_on))+'</p>':'')+
      (doc.loan_purpose?'<p>Назначение: '+escape(doc.loan_purpose)+'</p>':'')+
      [doc.receipt_details,doc.expense_details].filter(Boolean).flatMap(meta=>Object.entries(meta))
        .filter(([,v])=>v).map(([k,v])=>'<p>'+escape(({supplier:'Поставщик',invoice:'Накладная',check:'Чек',purpose:'Назначение',recipient:'Получатель',cause:'Причина'})[k]||k)+': '+escape(k==='cause'?writeoffCauses[v]||v:v)+'</p>').join('')+
      (doc.note?'<p>'+escape(doc.note)+'</p>':'')+
      references.filter(([,id])=>id).map(([name,id])=>'<button data-journal-document="'+escape(id)+'">'+name+'</button>').join('')+
      doc.lines.map(line=>'<article class="place-details"><b>'+escape(line.itemName)+'</b><p>Количество: '+escape(stockQuantity(line.quantity,sources.items.get(line.item_id)?.details.unit))+'</p>'+
        (line.instance?'<p>Инвентарный № '+escape(inventoryLabel(line.instance.inventory_no))+'</p>':'')+
        (doc.kind==='receipt'?'<p>Цена за единицу: '+escape(signedRubles(line.purchase_unit_cost))+'</p>':'')+
        (line.condition_after?'<p>Состояние: '+escape(conditions[line.condition_before]||'—')+' → '+escape(conditions[line.condition_after])+
          (line.condition_note?' · '+escape(line.condition_note):'')+'</p>':'')+
        line.legs.map(leg=>'<p class="place-meta">'+(leg.quantity_delta.startsWith('-')?'Отправитель: ':'Получатель: ')+escape(legPlace(leg,doc))+' · '+escape(stockQuantity(leg.quantity_delta,sources.items.get(line.item_id)?.details.unit))+
          ' · Стоимость: '+escape(legCost(leg))+'</p>').join('')+'</article>').join('')+
      (doc.kind!=='reverse'?'<div class="stock-row-actions"><button data-document-action="copy">Копировать</button>'+
        (doc.status==='posted'?'<button data-document-action="reverse">Отменить документ</button>'+
          '<button data-document-action="correct">Исправить</button>':'')+'</div>':'')+
      '<p role="status" data-doc-action-status></p>'
    for(const button of detail.querySelectorAll('[data-document-action]')) button.onclick=async()=>{
      const action=button.dataset.documentAction
      const msg=detail.querySelector('[data-doc-action-status]')
      if(action==='reverse') {
        if(!window.confirm('Провести обратную операцию для этого документа?')) return
        button.disabled=true
        try {
          await stock.enqueue(owner,{type:'document',kind:'reverse',objectId:crypto.randomUUID(),date:localDay(),reverses:doc.id,lines:[]})
          msg.textContent='Отмена сохранена и ожидает подтверждения сервера.'
          cloud.syncStock()
          onClose?.()
        } catch(error) {msg.textContent=error.message;button.disabled=false}
        return
      }
      onEdit(editorScreen(doc.kind),initialFromDocument(doc,action==='correct'))
    }
  }
  form.onsubmit=event=>{
    event.preventDefault()
    Object.assign(q,Object.fromEntries(new FormData(form)),fixed.item?{item:fixed.item}:{},fixed.instance?{instance:fixed.instance}:{})
    saveFilters()
    void load()
  }
  host.onclick=async event=>{
    const button=event.target.closest('button')
    if(!button) return
    event.stopPropagation()
    if(button.hasAttribute('data-journal-reset')) {
      for(const key of Object.keys(q)) delete q[key]
      Object.assign(q,defaults)
      for(const field of form.querySelectorAll('input,select')) field.value=q[field.name]||''
      updatePlaces();saveFilters();return load()
    }
    if(button.dataset.journalLocal) {
      const op=snapshot.operations.find(row=>row.id===button.dataset.journalLocal)
      if(!op) return
      const doc=localDocument(op)
      detailId=op.id;detail.hidden=false;form.hidden=true;result.hidden=true
      detail.innerHTML='<button data-journal-back>‹ К журналу</button><h2>'+escape(documentLabels[doc.kind])+'</h2><p>'+
        escape(stockDate(doc.document_date))+' · '+escape(statusNames[doc.status])+'</p>'+
        (doc.note?'<p>'+escape(doc.note)+'</p>':'')+
        (doc.reverses?'<button data-journal-document=+escape(doc.reverses)+>Исходный документ</button>':'')+
        (doc.employee_id?'<p>Сотрудник: '+escape(ctx.employees.get(doc.employee_id)||'')+'</p>':'')+
        (doc.work_object_id?'<p>Объект: '+escape(ctx.objects.get(doc.work_object_id)||'')+'</p>':'')+
        ((op.editCommand||op.command).lines||[]).map((line,i)=>{
          const item=ctx.items.get(line.itemId),asset=ctx.instances.get(line.instanceId)
          return '<article class="place-details"><b>'+escape(item?.name||'Имущество')+'</b><p>'+
            escape(localQuantity(line.quantity,item?.details.unit))+'</p>'+
            (line.instanceId?'<p>Инвентарный № '+escape(inventoryLabel(line.instance?.inventoryNo||asset?.inventory_no))+'</p>':'')+
            (doc.kind==='receipt'?'<p>Цена за единицу: '+escape(line.unitCost==null||line.unitCost===''?'Не указана':
              /^\d+(?:[.,]\d{1,12})?$/.test(line.unitCost)?signedRubles(line.unitCost):line.unitCost)+'</p>':'')+
            doc.positions[i].sites.map(site=>'<p>'+escape(site.out?'Откуда: ':'Куда: ')+escape(legPlace(site,doc))+'</p>').join('')+
            '</article>'
        }).join('')+
        (['draft','conflict'].includes(op.status)?'<button data-journal-edit="'+escape(op.id)+'">Продолжить редактирование</button>':'')+
        (op.status==='draft'?'<button data-journal-delete="'+escape(op.id)+'">Удалить черновик</button>':'')
      return
    }
    if(button.dataset.conflictArea) return onConflict?.(button.dataset.conflictArea,
      (sources.legacy||[]).find(op=>op.id===button.dataset.conflictId))
    if(button.hasAttribute('data-journal-full')) {abbreviated=false;form.hidden=false;return load()}
    if(button.hasAttribute('data-journal-next')&&!loading) return load(true)
    if(button.dataset.journalDocument) return show(button.dataset.journalDocument)
    if(button.hasAttribute('data-journal-back')) {detailId=null;detail.hidden=true;form.hidden=abbreviated;result.hidden=false;return}
    const id=button.dataset.journalEdit||button.dataset.journalDelete
    if(!id) return
    const op=snapshot.operations.find(row=>row.id===id)
    if(button.dataset.journalEdit&&op) return onEdit(editorScreen(op.command.kind),null,op)
    if(button.dataset.journalDelete&&window.confirm('Удалить локальный черновик?')) {
      await stock.deleteDraft(owner,id)
      onClose?.()
    }
  }
  if(initialDoc) void show(initialDoc)
  void load()
  return ()=>{
    version++
    controller?.abort()
    entries=[]
    host.onclick=null
    form.onsubmit=null
    extraFilters.ontoggle=null
    host.replaceChildren()
  }
}
