import { projecting } from './stock-replica.js'
import { conditions as states, employeeRecords, loanRemainders, loanRows } from './stock-custody.js'
import { ancestry } from './places.js'
import { coordinates, documentNames, editing, editorScreen, expenseKinds, failureMessages,
  addDocumentLine, documentValue, instanceCounts, quantityIssue, lineRemainder, moving, outgoingStock, samePlace, stockLocations, supplyDependencies, writeoffCauses } from './stock-operations.js'
import { accounting } from './catalog.js'
import { decimal, displayDecimal, moneyScale, quantityScale, stockRows, summary, stockDate, rubles, signedRubles, localDay, normalizeDecimal, stockQuantity, inventoryLabel, matchesTerms, searchTerms } from './stock-format.js'

const h=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const option=(id,label,picked)=>'<option value="'+h(id)+'"'+(id===picked?' selected':'')+'>'+h(label)+'</option>'
const input=(label,name,value,attrs='')=>'<label>'+label+'<input name="'+name+'" value="'+h(value)+'" '+attrs+'></label>'
const path=(places,id)=>id?ancestry(places,id).nodes.reverse().map(p=>p.name).join(' / ')||'Место хранения':'Не размещено'
const normalized=normalizeDecimal
const valuation=total=>total.incomplete&&!total.hasKnown?'Стоимость неизвестна · оценка неполная':
  'Известная стоимость: '+rubles(total.value)+(total.incomplete?' · оценка неполная':'')
const conditionOptions=value=>Object.entries(states).map(([id,label])=>option(id,label,value||'unchecked')).join('')

export function stockDistribution(snapshot,warehouses,places,itemId,unit='',limit=60) {
  const {rows,tentative}=stockRows(snapshot,itemId)
  const qty=amount=>h(stockQuantity(amount,unit))
  const people=employeeRecords(snapshot)
  const totals=summary(rows)
  const projected=tentative.reduce((qty,row)=>qty+row.quantity,0n)
  const held=loanRows(snapshot).filter(row=>row.item_id===itemId)
  const onHand=held.reduce((qty,row)=>qty+row.confirmed,0n)
  const projectedHand=held.reduce((qty,row)=>qty+row.projected,0n)
  const ownedValue=summary([...rows,...(snapshot.confirmed?.balances||[]).filter(row=>row.item_id===itemId&&row.loan_id)])
  const groups=new Map()
  for (const row of rows) {
    const key=JSON.stringify([row.warehouse_id,row.place_id])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(row)
  }
  const action=(operation,label,attrs='')=>'<button data-catalog-stock="'+operation+'" '+attrs+'>'+label+'</button>'
  const actions=(warehouse,place)=>['expense','transfer','issue'].map((op,i)=>action(op,['Расход','Переместить','Выдать'][i],
    'data-source="'+h(warehouse)+'" data-source-place="'+h(place)+'"')).join('')
  const loansByEmployee=new Map()
  const amountsByLoan=new Map((snapshot.confirmed?.balances||[]).filter(row=>row.loan_id).map(row=>[row.loan_id,row]))
  for(const loan of held) {
    if(!loansByEmployee.has(loan.employee_id)) loansByEmployee.set(loan.employee_id,[])
    loansByEmployee.get(loan.employee_id).push(loan)
  }
  const ready=Boolean(snapshot.confirmed)
  return '<div class="stock-distribution"><h3>Остатки</h3>'+
    (ready?'<p>На складах: '+qty(totals.quantity)+' · На руках: '+qty(onHand)+' · Всего у владельца: '+qty(totals.quantity+onHand)+
      '</p><p>'+valuation(ownedValue)+'</p>':'<p>Подтверждённые остатки ещё не загружены.</p>')+
    (projected!==totals.quantity||projectedHand!==onHand?'<p>Предварительно на складах: '+qty(projected)+' · На руках: '+qty(projectedHand)+'</p>':'')+
    '<div class="stock-row-actions">'+action('receipt','Приход')+
    (groups.size?actions('',''):'')+'</div>'+
    [...groups.values()].slice(0,limit).map(group=>{
      const row=group[0], location=h(warehouses.find(w=>w.id===row.warehouse_id)?.name||'Склад')+' / '+h(path(places,row.place_id))
      const total=summary(group)
      return '<article class="place-details"><button class="place-back" data-catalog-warehouse="'+h(row.warehouse_id)+
        '" data-catalog-place="'+h(row.place_id)+'">'+location+'</button><p>'+qty(total.quantity)+' · '+valuation(total)+'</p>'+
        '<div class="stock-row-actions">'+actions(row.warehouse_id,row.place_id)+
        (!row.place_id?action('transfer','Разместить имущество','data-arrange data-source="'+h(row.warehouse_id)+'"'):'')+'</div></article>'
    }).join('')+
    [...loansByEmployee].slice(0,limit).map(([employee,loans])=>{
      const actual=loans.reduce((sum,row)=>sum+row.confirmed,0n)
      const pending=loans.reduce((sum,row)=>sum+row.projected,0n)
      const source=loans.map(row=>amountsByLoan.get(row.id)).filter(Boolean)
      return '<article class="place-details"><button class="place-back" data-catalog-employee="'+h(employee)+'">'+
        h(people.get(employee)?.name||'Сотрудник')+'</button><p>На руках: '+qty(actual)+
        (source.length?' · '+valuation(summary(source)):'')+'</p>'+
        (pending!==actual?'<p>Предварительно: '+qty(pending)+'</p>':'')+
        loans.filter(row=>row.projected>0n).slice(0,limit).map(row=>
          '<div class="stock-row-actions">'+action('return','Вернуть · '+qty(row.projected)+' · '+h(stockDate(row.document?.document_date)||'выдача'),
            'data-loan="'+h(row.id)+'" data-employee="'+h(employee)+'"')+'</div>').join('')+
        '</article>'
    }).join('')+(groups.size>limit||loansByEmployee.size>limit||[...loansByEmployee.values()].some(list=>list.length>limit)?
      '<button data-catalog-more>Показать ещё позиции</button>':'')+'</div>'


}

export function createStockView(section,stock,sources,cloud,openJournal,mountInstanceHistory,openItem) {
  let screen='balances', model=null, receiptId=null, message='', postedId=null, generation=0, startOptions=null, incomingDocument=null
  let writes=Promise.resolve(), employeeEditor=null, passport=null
  let employeeProfile=null,objectProfile=null,objectPage=0,employeeLimit=60
  let employeeQuery='', employeeArchive=false
  let objectEditor=null, objectQuery='', objectArchive=false, openInstance=null
  let loanFilters={employee:'',object:'',item:'',instance:'',deadline:''}
  const enqueueWrite=work=>{
    const next=writes.catch(()=>{}).then(work)
    writes=next
    return next
  }
  let lastRenderedScreen, primaryFilters
  let filters={warehouse:'',place:'',query:'',mode:'balances'}, balanceLimit=80

  let totalsController
  function cancelTotals(){totalsController?.abort();totalsController=null}
  async function render() {
    cancelTotals()
    const focusQuery=section.querySelector('[data-filter=query]')===document.activeElement
    const turn=++generation
    const owner=cloud.session()?.id
    if (!owner) {
      section.innerHTML='<h1>Складской учёт</h1><p>Войдите в аккаунт для оформления прихода и просмотра остатков.</p>'
      return
    }
    try {
      const {warehouses,items,places}=await sources(owner)
      if(turn!==generation||owner!==cloud.session()?.id) return
      const currentModel=incomingDocument?.command||model
      const availableIds=warehouses.filter(row=>!row.deleted&&!row.archived&&!row.createConflict).map(row=>row.id)
      const defaultWarehouse=availableIds.length===1?availableIds[0]:''
      const draftKinds=screen==='expense'?Object.keys(expenseKinds):screen==='return'?['return','loan_writeoff']:[screen]
      const balanceScope={view:'balances',limit:balanceLimit+1,filters:{...filters},names:items}
      let snapshot=await stock.snapshot(owner,screen==='balances'?
        balanceScope:
        editing(screen)?{view:'operation',allSources:true,source:{warehouseId:currentModel?.warehouseId||currentModel?.lines?.[0]?.from?.warehouseId||startOptions?.warehouseId||defaultWarehouse,
          placeId:currentModel?.placeId??currentModel?.lines?.[0]?.from?.placeId??startOptions?.placeId},lines:currentModel?.lines||[],draftKinds:!currentModel&&!startOptions?draftKinds:null}:
        screen==='passport'?{view:'item',item:passport.item}:{view:screen==='docs'?'docs':'refs'})
      const posted=screen==='docs'&&postedId?await stock.operation(owner,postedId):null
      if (turn!==generation || owner!==cloud.session()?.id) return
      const postMessage=posted?.status==='synced'?'Документ подтверждён сервером'+(posted.receipt?.number?' · № '+posted.receipt.number:'')+'.':
        posted?.status==='pending'?'Документ сохранён. Ожидает подтверждения сервера.':
        posted?.status==='conflict'?'Документ отклонён сервером. Данные сохранены для исправления.':''
      const available=warehouses.filter(row=>!row.deleted&&!row.archived&&!row.createConflict)
      const selectable=[...items.values()].filter(row=>row.kind==='item'&&!row.deleted&&
        ancestry(items,row.id).nodes.every(parent=>!parent.archived))
      const optionsFor=warehouse=>[...places.values()].filter(row=>row.warehouseId===warehouse&&
        ancestry(places,row.id).valid && ancestry(places,row.id).nodes.every(parent=>!parent.archived))
      const receiptLocations=['receipt','transfer','return'].includes(screen)?stockLocations(snapshot):new Map()
      const stepEditor=()=>editing(screen)
      const activeLineKey=()=>({receipt:'activeReceiptLine',expense:'activeExpenseLine',transfer:'activeTransferLine',issue:'activeIssueLine',return:'activeReturnLine'}[screen])
      const projectedItems=new Set(stepEditor()?snapshot.operations.filter(op=>
        op.command.type==='document'&&projecting(op,snapshot.confirmed?.cursor))
        .flatMap(op=>op.command.lines.map(line=>line.itemId)):[])
      const employees=employeeRecords(snapshot)
      const loans=loanRows(snapshot)
      const employeeList=[...employees.values()].filter(row=>!row.deleted)
      const employeeName=id=>{
        const row=employees.get(id)
        return row?(row.is_owner?'Я · ':'')+row.name:'Сотрудник'
      }
      const queue=snapshot.operations.filter(op=>op.command.type==='document' &&
        Object.hasOwn(documentNames,op.command.kind) && op.status!=='replaced')
      const pendingObjects=new Map(snapshot.operations.filter(op=>op.command.type==='object'&&projecting(op,snapshot.confirmed?.cursor))
        .map(op=>[op.command.objectId,op]))
      const objectRecords=new Map((snapshot.confirmed?.objects||[]).map(row=>[row.id,row]))
      for(const [id,op] of pendingObjects) {
        const old=objectRecords.get(id), cmd=op.command
        objectRecords.set(id,{...old,id,name:cmd.name??old?.name,archived:cmd.archived??old?.archived,
          deleted:cmd.deleted??old?.deleted,revision:String(BigInt(cmd.baseVersion)+1n),dependency:op.id})
      }
      const objects=new Map([...objectRecords].map(([id,row])=>[id,row.name]))
      const objectChoices=selected=>[...objectRecords.values()].filter(row=>!row.deleted&&(!row.archived||row.id===selected))
        .map(row=>option(row.id,row.name,selected)).join('')
      const pending=queue.filter(op=>op.status==='pending').length
      const conflicts=queue.filter(op=>op.status==='conflict').length
      const tabs='<div class="place-tabs">'+[['balances','Остатки'],['receipt','Приход'],['expense','Расход'],['transfer','Перемещение'],['issue','Выдача'],['return','Возврат'],
        ['loans','Выданное имущество'],['employees','Сотрудники'],['objects','Объекты'],
        ['docs','Документы'+(pending+conflicts?' · '+(pending+conflicts):'')]].map(([id,label])=>
        '<button type="button" aria-pressed="'+(screen===id)+'" data-stock-tab="'+id+'">'+label+'</button>').join('')+'</div>'

      function openDocument(op) {
        model=structuredClone(op.editCommand||op.command)
        receiptId=op.id
        screen=editorScreen(model.kind)
        model.receiptDetails||={}
        model.expenseDetails||={}
        model.warehouseId??=model.lines[0]?.[moving(screen)?'from':'to']?.warehouseId||''
        model.placeId??=model.lines[0]?.[moving(screen)?'from':'to']?.placeId||''
        if(screen==='receipt') {
          // Preserve explicit line destinations from drafts and journal copies, including unplaced stock.
          for(const line of model.lines) {
            const dest=line.to??line.originalSource??coordinates(model.warehouseId,model.placeId)
            line.to=coordinates(dest.warehouseId,dest.placeId)
            line.receiptPicker=Boolean(line.receiptPicker||!dest.warehouseId)
          }
          if(!model.lines.some(line=>line.id===model.activeReceiptLine)) model.activeReceiptLine=null
        }
        if(moving(screen)) {
          // Older drafts and journal copies used a shared header. Freeze their actual sources before changing filters.
          for(const line of model.lines) line.from=coordinates(
            (line.from||line.originalSource)?.warehouseId||model.warehouseId,
            (line.from||line.originalSource)?(line.from||line.originalSource).placeId:model.placeId)
          if(!model.lines.some(line=>line.id===model[activeLineKey()])) model[activeLineKey()]=null
          if(!model.sourceFilters) {
            model.placeId=model.warehouseId?model.placeId||'none':''
            model.sourceFilters=true
          }
        }
        model.destinationWarehouse??=model.lines[0]?.to?.warehouseId||''
        model.destinationPlace??=model.lines[0]?.to?.placeId||''
        // Freeze legacy document-level coordinates into each line, including journal copies.
        if(screen==='transfer'||screen==='return') {
          const header=screen==='transfer'?coordinates(model.destinationWarehouse,model.destinationPlace):coordinates(model.warehouseId,model.placeId)
          for(const line of model.lines) {
            const previous=screen==='transfer'?
              (line.originalTarget&&model.importedTarget&&samePlace(header,model.importedTarget)&&line.destinationPlace===line.importedDestination?line.originalTarget:
                coordinates(header.warehouseId,line.destinationPlace?line.destinationPlace==='none'?null:line.destinationPlace:header.placeId)):
              (line.originalSource&&model.importedSource&&samePlace(header,model.importedSource)?line.originalSource:header)
            const dest=line.to??previous
            line.to=coordinates(dest.warehouseId,dest.placeId)
          }
          if(!model.lines.some(line=>line.id===model[activeLineKey()])) model[activeLineKey()]=null
        }
        if(['issue','return'].includes(screen)) for(const line of model.lines) {
          if(line.instanceId&&!line.condition) line.condition=loans.find(row=>row.id===line.loanId)?.condition||instanceInfo(line.instanceId)?.condition||'unchecked'
        }
      }
      function instanceInfo(id) {
        if(!id) return
        return snapshot.confirmed?.instances.find(row=>row.id===id)||
          queue.filter(op=>op.status==='pending').flatMap(op=>op.command.lines)
            .filter(line=>line.instance).map(line=>({id:line.instanceId,item_id:line.itemId,inventory_no:line.instance.inventoryNo,serial_no:line.instance.serialNo,
              condition:line.instance.condition,acquired_on:line.instance.acquiredOn,acquisition_cost:line.unitCost,
              warranty_until:line.instance.warrantyUntil,note:line.instance.note})).find(row=>row.id===id)
      }
      function addOutgoing(itemId,instanceId,from,toPlace) {
        addDocumentLine(model.lines,{id:crypto.randomUUID(),itemId,quantity:'1',from,...(instanceId?{instanceId,
          ...(screen==='issue'?{condition:instanceInfo(instanceId)?.condition||'unchecked'}:{})}:{}),
          ...(screen==='transfer'?{to:coordinates(model.destinationWarehouse,toPlace||model.destinationPlace)}:{})},candidate=>
          !quantityIssue(candidate,items.get(itemId)?.details.accounting) &&
          samePlace(candidate.from,from) && (screen!=='transfer'||
          samePlace(candidate.to,coordinates(model.destinationWarehouse,toPlace||model.destinationPlace))))
      }
      function addLoan(id) {
        const loan=loans.find(row=>row.id===id)
        if(!loan||loan.employee_id!==model.employeeId) return
        addDocumentLine(model.lines,{id:crypto.randomUUID(),itemId:loan.item_id,loanId:id,
          quantity:displayDecimal(loan.projected,quantityScale,false),to:coordinates(available.length===1?available[0].id:'',''),
          ...(loan.instance_id?{instanceId:loan.instance_id,condition:loan.condition||instanceInfo(loan.instance_id)?.condition||'unchecked'}:{})})
      }
      function newDocument() {
        receiptId=null
        const options=startOptions||{}
        const quick=Boolean(startOptions)
        startOptions=null
        model={objectId:crypto.randomUUID(),kind:options.kind||(screen==='expense'?'consume':screen),date:localDay(),
          employeeId:options.employeeId||'',workObjectId:options.workObjectId||'',
          warehouseId:options.warehouseId||(!moving(screen)&&available.length===1?available[0].id:''),
          placeId:options.placeId||(moving(screen)&&options.warehouseId?'none':''),
          ...(moving(screen)?{sourceFilters:true}:{}),destinationWarehouse:options.placeOnly?options.warehouseId||'':'',
          destinationPlace:'',receiptDetails:{},expenseDetails:{},note:'',lines:[],initialSearch:options.name||''}
        if(options.loanId) {addLoan(options.loanId);if(model.lines.length) {model[activeLineKey()]=model.lines[0].id;model.initialSearch=''}}
        else if (quick && options.itemId && screen==='receipt' && items.has(options.itemId)) {
          const line={id:crypto.randomUUID(),itemId:options.itemId,quantity:'1',unitCost:'',to:coordinates(options.warehouseId,options.placeId),receiptPicker:!options.warehouseId}
          if(options.individual) Object.assign(line,{instanceId:crypto.randomUUID(),instance:{condition:'unchecked'}})
          model.lines.push(line)
          model.activeReceiptLine=line.id;model.initialSearch=''
        } else if (quick && options.itemId && model.warehouseId && (!options.individual||options.instanceId)) {
          addOutgoing(options.itemId,options.instanceId,coordinates(options.warehouseId,options.placeId))
          if(moving(screen)&&model.lines.length) {model[activeLineKey()]=model.lines[0].id;model.initialSearch=''}
        }
      }
      function placeOptions(warehouse,selected) {
        return option('','Не размещено',selected)+optionsFor(warehouse)
          .map(row=>option(row.id,path(places,row.id),selected)).join('')
      }
      function sourcePlaceOptions(warehouse,selected) {
        const choices=available.filter(w=>!warehouse||w.id===warehouse).flatMap(w=>
          optionsFor(w.id).map(row=>option(row.id,(warehouse?'':w.name+' / ')+path(places,row.id),selected)))
        return option('','Все места',selected)+option('none','Не размещено',selected)+choices.join('')
      }
      function sourceLabel(location) {
        return (warehouses.find(w=>w.id===location?.warehouseId)?.name||'Склад недоступен')+' / '+path(places,location?.placeId)
      }
      function validReceiptDestination(location) {
        return available.some(w=>w.id===location?.warehouseId)&&
          (!location.placeId||optionsFor(location.warehouseId).some(p=>p.id===location.placeId))
      }
      function receiptStockMarkup(itemId,line=null) {
        const unit=items.get(itemId)?.details.unit||''
        const rows=(receiptLocations.get(itemId)||[]).slice().sort((a,b)=>
          sourceLabel(a.from).localeCompare(sourceLabel(b.from),'ru'))
        const total=rows.reduce((sum,row)=>sum+row.quantity,0n)
        const amount=qty=>h(stockQuantity(qty,unit))
        const leading=!snapshot.confirmed?'Подтверждённые остатки ещё не загружены':
          projectedItems.has(itemId)?'На складах (предварительно): '+amount(total):
          'На складах: '+amount(total)
        return '<div class="receipt-stock-info" data-receipt-existing><span class="receipt-stock-total">'+leading+'</span>'+
          rows.map(row=>{
            const usable=validReceiptDestination(row.from)
            return '<button type="button" class="receipt-stock-location" '+(line?'data-set-receipt-location="'+h(line.id)+'"':'data-add-item="'+h(itemId)+'"')+
              ' data-receipt-warehouse="'+h(row.from.warehouseId)+'" data-receipt-place="'+h(row.from.placeId)+'"'+(usable?'':' disabled')+'>'+
              '<span class="receipt-location-name"><span class="receipt-warehouse-name">'+h(warehouses.find(w=>w.id===row.from.warehouseId)?.name||'Склад недоступен')+'</span>'+
              '<span class="receipt-location-path">'+h(path(places,row.from.placeId))+(usable?'':' · недоступно')+'</span></span><span class="receipt-location-qty">'+amount(row.quantity)+'</span><span aria-hidden="true" class="receipt-chevron">›</span></button>'
          }).join('')+'</div>'
      }
      function expenseSameLine(itemId,instanceId,from,except) {
        return model.lines.find(line=>line.id!==except&&(instanceId?line.instanceId===instanceId:
          !line.instanceId&&line.itemId===itemId&&samePlace(line.from,from)))
      }
      const expenseSourcesByItem=new Map()
      if(moving(screen)) for(const row of outgoingStock(snapshot)) {
        if(!validReceiptDestination(row.from)) continue
        if(!expenseSourcesByItem.has(row.itemId)) expenseSourcesByItem.set(row.itemId,[])
        expenseSourcesByItem.get(row.itemId).push(row)
      }
      function expenseAvailableSources(itemId) {return expenseSourcesByItem.get(itemId)||[]}
      function expenseSourceRow(entry,changingLine=null) {
        const item=items.get(entry.itemId),info=instanceInfo(entry.instanceId)
        const existing=expenseSameLine(entry.itemId,entry.instanceId,entry.from,changingLine?.id)
        const disabled=entry.unavailable||Boolean(changingLine&&existing)
        const caption=entry.from?warehouses.find(w=>w.id===entry.from.warehouseId)?.name||'Склад недоступен':'Нет в доступном остатке'
        return '<button type="button" class="receipt-stock-location" '+(changingLine?'data-change-expense-source="'+h(changingLine.id)+'"':'data-add-item="'+h(entry.itemId)+'"')+
          ' data-instance="'+h(entry.instanceId)+'" data-source-warehouse="'+h(entry.from?.warehouseId)+'" data-source-place="'+h(entry.from?.placeId)+'"'+(disabled?' disabled':'')+'>'+
          '<span class="receipt-location-name"><span class="receipt-warehouse-name">'+h(caption)+'</span>'+
          '<span class="receipt-location-path">'+h(entry.from?path(places,entry.from.placeId):entry.unavailable)+(info?' · № '+h(inventoryLabel(info.inventory_no)):'')+
          (existing?' · В документе: '+h(existing.quantity):'')+'</span></span><span class="receipt-location-qty">'+
          (entry.from?h(stockQuantity(entry.quantity,item?.details.unit||'')):'')+'</span><span aria-hidden="true" class="receipt-chevron">›</span></button>'
      }
      function expenseSourceFields(line) {
        const choices=!line.instanceId?expenseAvailableSources(line.itemId).filter(entry=>!entry.instanceId&&!samePlace(entry.from,line.from)):[]
        return '<div class="receipt-target-row"><p class="receipt-target" data-line-source>Источник: '+h(sourceLabel(line.from))+'</p>'+
          (choices.length?'<button type="button" class="receipt-change-place" data-toggle-expense-source="'+h(line.id)+'" aria-expanded="false">Изменить</button>':'')+'</div>'+
          (choices.length?'<div class="receipt-stock-info" data-expense-source-picker hidden>'+choices.map(entry=>expenseSourceRow(entry,line)).join('')+'</div>':'')
      }
      function moveDestinationFields(line) {
        const dest=line.to||coordinates('',''), w=dest.warehouseId,p=dest.placeId||''
        const valid=validReceiptDestination(dest)&&!(screen==='transfer'&&samePlace(dest,line.from)), open=!valid||line.targetPicker
        const options=(receiptLocations.get(line.itemId)||[]).filter(row=>validReceiptDestination(row.from)&&
          !(screen==='transfer'&&samePlace(row.from,line.from))).slice(0,8)
        return '<div data-move-destination'+(screen==='return'&&model.kind==='loan_writeoff'?' hidden':'')+'>'+
          '<div class="receipt-target-row"><p class="receipt-target" data-move-target></p>'+
          '<button type="button" class="receipt-change-place" data-toggle-move-target aria-expanded="'+Boolean(open)+'">'+(open?'Свернуть':'Изменить')+'</button></div>'+
          '<div class="stock-location receipt-picker" data-move-picker'+(open?'':' hidden')+'>'+
          (options.length?'<div class="receipt-stock-info"><span class="receipt-stock-total">Где уже хранится</span>'+
            options.map(row=>'<button type="button" class="receipt-stock-location" data-move-warehouse="'+h(row.from.warehouseId)+'" data-move-place="'+h(row.from.placeId)+'">'+
              '<span class="receipt-location-name"><span class="receipt-warehouse-name">'+h(warehouses.find(w=>w.id===row.from.warehouseId)?.name)+'</span><span class="receipt-location-path">'+h(path(places,row.from.placeId))+'</span></span>'+
              '<span class="receipt-location-qty">'+h(stockQuantity(row.quantity,items.get(line.itemId)?.details.unit))+'</span><span aria-hidden="true" class="receipt-chevron">›</span></button>').join('')+'</div>':'')+
          '<label>Склад назначения<select name="lineWarehouse" autocomplete="off">'+option('','Выберите склад',w)+available.map(row=>option(row.id,row.name,w)).join('')+
          (w&&!available.some(row=>row.id===w)?option(w,'Сохранённый склад недоступен',w):'')+'</select></label>'+
          '<label>Место назначения<select name="linePlace" autocomplete="off">'+placeOptions(w,p)+
          (p&&!optionsFor(w).some(row=>row.id===p)?option(p,'Сохранённое место недоступно',p):'')+'</select></label></div></div>'
      }
      function returnSourceRow(entry) {
        const loan=entry.loan, item=items.get(entry.itemId), info=instanceInfo(entry.instanceId)
        const existing=model.lines.find(line=>line.loanId===loan.id)
        return '<button type="button" class="receipt-stock-location" data-add-item="'+h(entry.itemId)+'" data-add-loan="'+h(loan.id)+'" data-instance="'+h(entry.instanceId)+'"'+(entry.unavailable?' disabled':'')+'>'+
          '<span class="receipt-location-name"><span class="receipt-warehouse-name">'+h(employeeName(loan.employee_id))+'</span>'+
          '<span class="receipt-location-path">Выдача '+h(loan.document?.number?'№ '+loan.document.number:'от '+stockDate(loan.document?.document_date))+
          (info?' · № '+h(inventoryLabel(info.inventory_no)):'')+(existing?' · В документе: '+h(existing.quantity):'')+'</span></span>'+
          '<span class="receipt-location-qty">'+h(stockQuantity(loan.projected,item?.details.unit||''))+'</span><span aria-hidden="true" class="receipt-chevron">›</span></button>'
      }
      function receiptDestinationFields(line) {
        const dest=line.to||coordinates('',''), w=dest.warehouseId,p=dest.placeId||''
        const pickerOpen=Boolean(line.receiptPicker||!validReceiptDestination(dest))
        return '<div class="receipt-target-row"><p class="receipt-target" data-line-receipt-target></p>'+
          '<button type="button" class="receipt-change-place" data-toggle-receipt-place="'+h(line.id)+'" aria-expanded="'+pickerOpen+'">'+
          (pickerOpen?'Свернуть':'Изменить')+'</button></div>'+
          '<div class="stock-location receipt-picker" data-receipt-picker'+(pickerOpen?'':' hidden')+'>'+
          receiptStockMarkup(line.itemId,line)+
          '<label>Склад<select name="receiptWarehouse" autocomplete="off">'+option('','Выберите склад',w)+available.map(row=>option(row.id,row.name,w)).join('')+
          (w&&!available.some(row=>row.id===w)?option(w,'Сохранённый склад недоступен',w):'')+'</select></label>'+
          '<label>Место хранения<select name="receiptPlace" autocomplete="off">'+placeOptions(w,p)+
          (p&&!optionsFor(w).some(row=>row.id===p)?option(p,'Сохранённое место недоступно',p):'')+'</select></label></div>'
      }
      function receiptItemLabel(item) {
        return [item?.name||'Карточка недоступна',item?.details?.model].filter(Boolean).join(' · ')
      }
      function receiptSameLine(itemId,to,except) {
        return validReceiptDestination(to)&&model.lines.find(line=>line.id!==except&&!line.instanceId&&
          line.itemId===itemId&&samePlace(line.to,to))
      }
      function receiptDuplicate(line) {
        const original=model.lines.find(row=>row.id===line.id)
        return Boolean(!line.instanceId&&original?.receiptCheckDuplicate&&!original.receiptSeparate&&
          receiptSameLine(line.itemId,line.to,line.id))
      }
      function locationFields(warehouseName,placeName,w,p,title,optional=false,hidden=false) {
        return '<div class="stock-location"'+(hidden?' hidden':'')+'><label>'+title+'<select name="'+warehouseName+'" aria-label="'+title+'">'+
          option('',moving(screen)&&!optional?'Все склады':'Выберите склад',w)+available.map(row=>option(row.id,row.name,w)).join('')+'</select></label>'+
          '<label>'+placeName+'<select name="'+(optional?'destinationPlace':'placeId')+'" aria-label="'+placeName+'">'+
          (moving(screen)&&!optional?sourcePlaceOptions(w,p):placeOptions(w,p))+'</select></label></div>'
      }
      function documentForm() {
        const receipt=screen==='receipt'
        const expense=screen==='expense'
        const stepped=stepEditor()
        const issue=screen==='issue', returning=screen==='return'
        const docStatus=queue.find(op=>op.id===receiptId)?.status==='conflict'?'Требуется проверка':'Черновик'
        const caption=expense?'Расход':titleFor(model.kind)
        const details='<details class="stock-extra"'+(model.detailsOpen||model.objectName||model.workObjectId?' open':'')+'><summary>Дополнительные сведения</summary>'+
          (stepped?input('Дата','date',model.date,'type="date"'):'')+
          (receipt?input('Поставщик','supplier',model.receiptDetails.supplier,'maxlength="200"')+
            input('Накладная','invoice',model.receiptDetails.invoice,'maxlength="200"')+
            input('Чек','check',model.receiptDetails.check,'maxlength="200"'):'')+
          (issue?input('Планируемый возврат','dueOn',model.dueOn,'type="date"')+'<p class="stock-line-error" data-due-error role="alert" hidden>Срок возврата не может быть раньше даты выдачи.</p>'+
            input('Назначение выдачи','loanPurpose',model.loanPurpose,'maxlength="200"'):'')+
          (expense?input('Назначение','purpose',model.expenseDetails.purpose,'maxlength="200"')+
            input('Получатель','recipient',model.expenseDetails.recipient,'maxlength="200"'):'')+
          '<label>Объект<select name="workObjectId" aria-label="Объект">'+option('','Без объекта',model.workObjectId)+
            objectChoices(model.workObjectId)+'</select></label><div data-inline-object'+(model.workObjectId?' hidden':'')+'>'+
          input('Новый объект','objectName',model.objectName,'maxlength="120"')+
          '<button type="button" data-new-object>Создать объект</button></div>'+
          '<label>'+(returning?'Примечание о повреждениях':'Примечание')+'<textarea name="note" maxlength="2000">'+h(model.note)+'</textarea></label></details>'
        const expenseFilters=moving(screen)?'<details class="expense-filters" data-expense-filters'+(model.expenseFiltersOpen?' open':'')+'><summary data-expense-filter-caption></summary>'+
          locationFields('warehouseId','Исходное место',model.warehouseId,model.placeId,'Склад-источник')+'</details>':''
        const expenseSettings=expense?'<details class="expense-settings" data-expense-settings'+(model.expenseSettingsOpen||model.kind==='writeoff'&&!model.expenseDetails.cause?' open':'')+'><summary data-expense-kind-caption>'+h(expenseKinds[model.kind])+'</summary>'+
          '<label>Вид расхода<select name="kind" aria-label="Вид расхода">'+Object.entries(expenseKinds).map(([id,label])=>option(id,label,model.kind)).join('')+'</select></label>'+
          '<label data-writeoff-fields'+(model.kind==='writeoff'?'':' hidden')+'>Причина списания<select name="cause" aria-label="Причина списания">'+option('','Выберите причину',model.expenseDetails.cause)+
            Object.entries(writeoffCauses).map(([id,label])=>option(id,label,model.expenseDetails.cause)).join('')+'</select></label></details>':''
        const employeeSelect=(issue||returning)?'<label>'+ (issue?'Кому выдать':'От кого вернуть')+'<select name="employeeId" aria-label="Сотрудник"'+(returning&&model.lines.length?' disabled':'')+'>'+option('',returning?'Все сотрудники':'Выберите сотрудника',model.employeeId)+
          employeeList.filter(row=>(!issue||!row.archived)&&(!returning||!model.lines.length||row.id===model.employeeId)).map(row=>option(row.id,employeeName(row.id),model.employeeId)).join('')+'</select></label>':''
        const issueRecipient=issue?'<details class="expense-settings" data-custody-recipient'+(model.recipientOpen?' open':'')+'><summary data-recipient-caption></summary>'+
          employeeSelect+'<div data-inline-employee'+(model.employeeId?' hidden':'')+'>'+input('Имя нового сотрудника','newEmployee',model.newEmployee,'maxlength="120"')+
          '<button type="button" data-new-employee-inline>Создать сотрудника</button></div></details>':''
        const returnSettings=returning?'<details class="expense-settings" data-return-settings'+(model.returnSettingsOpen||model.kind==='loan_writeoff'&&!model.expenseDetails.cause?' open':'')+'><summary data-return-caption></summary>'+
          '<label>Операция с выдачей<select name="kind" aria-label="Операция с выдачей">'+option('return','Возврат',model.kind)+option('loan_writeoff','Списание на руках',model.kind)+'</select></label>'+
          '<label data-writeoff-fields'+(model.kind==='loan_writeoff'?'':' hidden')+'>Причина списания<select name="cause" aria-label="Причина списания">'+option('','Выберите причину',model.expenseDetails.cause)+
          Object.entries(writeoffCauses).map(([id,label])=>option(id,label,model.expenseDetails.cause)).join('')+'</select></label></details>':''
        const search=(stepped?'<div data-receipt-search>':'')+'<label>Поиск имущества<input type="search" data-item-search value="'+h(model.initialSearch||'')+
            '" placeholder="Название, модель или артикул"'+(stepped?' autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search"':'')+'></label>'+expenseFilters+(returning?employeeSelect:'')+
          '<div class="stock-matches" data-stock-matches></div>'+(stepped?'</div>':'')
        return '<form class="stock-form stock-document'+(stepped?' stock-receipt-form':'')+(!receipt?' stock-expense-form':'')+'" data-receipt autocomplete="off">'+
          '<div class="stock-document-body"><div class="stock-document-head"><h2 data-document-heading>'+caption+'</h2>'+
          '<p class="place-meta">'+docStatus+' · <time data-document-date>'+h(stockDate(model.date))+'</time></p></div>'+
          (stepped?search:input('Дата','date',model.date,'type="date"'))+
          (stepped?'':details+search)+
          (stepped?'<p class="receipt-list-heading" data-receipt-lines-heading></p>':'')+
          '<div data-receipt-lines>'+model.lines.map(lineForm).join('')+'</div>'+expenseSettings+issueRecipient+returnSettings+(stepped?details:'')+
          (model.correctionReverseId?'<p class="place-meta">Исправление проводится вместе с отменой исходного документа.</p>':'')+'</div>'+
          '<div class="stock-document-footer">'+(receipt?'<p class="receipt-target" data-receipt-target></p>':'')+'<p data-receipt-total></p><p role="status" data-draft-status>'+
          (receiptId?'Черновик сохранён на устройстве.':'Черновик ещё не сохранён.')+'</p><p role="alert" data-stock-error></p>'+
          '<div class="place-actions"><button type="button" data-save-draft>Сохранить черновик</button>'+
          '<button type="button" data-delete-draft'+(receiptId?'':' hidden')+'>Удалить черновик</button></div>'+
          '<button class="primary stock-post" type="submit">'+({receipt:'Провести приход',expense:'Провести расход',transfer:'Провести перемещение',
            issue:'Провести выдачу',return:model.kind==='loan_writeoff'?'Провести списание':'Провести возврат'}[screen])+
          '</button></div></form>'
      }
      function titleFor(kind) {
        return documentNames[kind]||'Складской документ'
      }
      function lineForm(line) {
        const item=items.get(line.itemId)
        const individual=Boolean(line.instanceId)
        const data=line.instance||{}
        const lockedNumber=model.correctionReverseId&&snapshot.confirmed?.instances.some(row=>row.id===line.instanceId)
        const receipt=screen==='receipt'
        const stepped=stepEditor()
        const isOutgoing=!receipt, instance=isOutgoing&&line.instanceId?instanceInfo(line.instanceId):null
        const hasCondition=['issue','return'].includes(screen)&&line.instanceId
        const loan=loans.find(row=>row.id===line.loanId)
        return '<fieldset class="stock-line'+(stepped?' receipt-line':'')+'" data-line="'+h(line.id)+'">'+
          (stepped?'<button type="button" class="receipt-summary" data-edit-receipt-line="'+h(line.id)+'"><span class="receipt-summary-name">'+h(receiptItemLabel(item))+'</span>'+
            '<span class="receipt-summary-place" data-summary-place></span><span class="receipt-summary-amount" data-summary-amount></span><span aria-hidden="true" class="receipt-chevron">›</span></button>'+
            '<div class="receipt-line-editor" data-receipt-editor><div class="receipt-editor-heading"><span>'+h(receiptItemLabel(item))+'</span>'+
            '<button type="button" class="receipt-delete-line" data-remove-line="'+h(line.id)+'" aria-label="Удалить позицию" title="Удалить позицию">×</button></div>'+
            '<p class="receipt-reopen-note" data-receipt-reopen hidden>Позиция уже в документе. Измените количество'+(receipt?' или добавьте отдельную партию':'')+'.</p>':
            '<legend>'+h(item?.name||'Карточка недоступна')+'</legend><p class="place-meta">'+h(accounting[item?.details.accounting]||'')+' · '+h(item?.details.unit||'')+'</p>')+
          (moving(screen)?expenseSourceFields(line):loan?'<p class="receipt-target">От кого: '+h(employeeName(loan.employee_id))+'</p>':'')+
          (screen==='receipt'?receiptDestinationFields(line):'')+
          (isOutgoing?'':'<div class="receipt-quantity-fields">')+
          (individual?'<p>Количество: '+h(quantityIssue(line,item?.details.accounting)?line.quantity:stockQuantity(line.quantity,item?.details.unit))+'</p>':input(stepped?'Количество, '+(item?.details.unit||''): 'Количество','quantity',line.quantity,'inputmode="decimal"'+(stepped?' autocomplete="off"':'') ))+
          (isOutgoing?'':input(individual?'Стоимость экземпляра':'Цена за единицу','unitCost',line.unitCost,'inputmode="decimal" autocomplete="off" placeholder="Не указана"')+'</div>')+
          (instance?'<p>Инвентарный № '+h(inventoryLabel(instance.inventory_no))+'</p>':'')+
          '<p class="stock-line-error" id="stock-line-error-'+h(line.id)+'" data-line-error role="alert" hidden></p>'+
          (isOutgoing?'<p class="place-meta" data-line-balance></p>':'')+
          (loan?'<p class="place-meta">Выдача '+h(loan.document?.number?'№ '+loan.document.number:'от '+stockDate(loan.document?.document_date))+'</p>':'')+
          (hasCondition?'<label>Состояние<select name="assetCondition" aria-label="Состояние">'+
            conditionOptions(line.condition)+'</select></label>'+
            input('Примечание о состоянии','conditionNote',line.conditionNote,'maxlength="2000"'):'')+
          (screen==='transfer'||screen==='return'?moveDestinationFields(line):'')+
          (individual&&!isOutgoing?'<details'+(line.detailsOpen?' open':'')+'><summary>Данные экземпляра</summary>'+
            input('Инвентарный номер','inventoryNo',lockedNumber&&inventoryLabel(data.inventoryNo)!==data.inventoryNo?'':data.inventoryNo,
              'maxlength="120" placeholder="Автоматически"'+(lockedNumber?' readonly':''))+
            input('Серийный номер','serialNo',data.serialNo,'maxlength="120"')+
            '<label>Состояние<select name="condition" aria-label="Состояние">'+conditionOptions(data.condition)+'</select></label>'+
            input('Гарантия до','warrantyUntil',data.warrantyUntil,'type="date"')+
            '<label>Примечание экземпляра<textarea name="instanceNote" maxlength="2000">'+h(data.note)+'</textarea></label></details>'+
            '<button type="button" data-clone-line="'+h(line.id)+'">Добавить такой же экземпляр</button>':'')+
          (receipt?'<div class="receipt-line-preview" data-line-receipt-preview></div>'+
            '<div class="receipt-duplicate" data-receipt-duplicate hidden><p>Этот материал уже есть в документе для выбранного места.</p><button type="button" data-allow-receipt-party="'+h(line.id)+'">Оформить отдельной партией</button></div>'+
            (!individual?'<button class="receipt-separate-party" type="button" data-new-receipt-party="'+h(line.id)+'" hidden>+ Отдельная партия с другой ценой</button>':'')+
            '<button type="button" class="primary receipt-done" data-receipt-done="'+h(line.id)+'">Готово · добавить ещё</button></div>':
            stepped?((screen==='transfer'||screen==='return')&&!line.instanceId?'<button type="button" class="receipt-separate-party" data-split-move="'+h(line.id)+'" hidden>+ Разделить по местам назначения</button>':'')+
            '<button type="button" class="primary receipt-done" data-receipt-done="'+h(line.id)+'">Готово · добавить ещё</button></div>':
            '<button type="button" data-remove-line="'+h(line.id)+'">Удалить позицию</button>')+'</fieldset>'
      }
      function instanceCard(instance,locationLabel,full=false) {
        if(!instance) return ''
        const loan=loans.find(row=>row.confirmed>0n&&row.instance_id===instance.id)
        const linked=loan?.document
        const item=items.get(instance.item_id||loan?.item_id)
        if(!item) return ''
        const position=(snapshot.confirmed?.balances||[]).find(row=>row.instance_id===instance.id&&row.warehouse_id&&decimal(row.quantity,quantityScale)>0n)
        const projected=[...snapshot.tentative.balances].find(([key,amount])=>amount>0n&&JSON.parse(key)[1]===instance.id)
        const parts=projected?JSON.parse(projected[0]):null
        const ready=position&&available.some(w=>w.id===position.warehouse_id)&&(!position.place_id||optionsFor(position.warehouse_id).some(p=>p.id===position.place_id))
        const location=loan?'Сотрудник · '+employeeName(loan.employee_id):
          position?(warehouses.find(w=>w.id===position.warehouse_id)?.name||'Склад')+' / '+path(places,position.place_id):locationLabel
        const fields=[
          ['Производитель',item.details.manufacturer],['Модель',item.details.model],
          ['Инвентарный №',inventoryLabel(instance.inventory_no)],['Серийный №',instance.serial_no],
          ['Техническое состояние',states[instance.condition]||'Не проверено'],['Дата приобретения',stockDate(instance.acquired_on)],
          ['Стоимость приобретения',signedRubles(instance.acquisition_cost)],['Гарантия до',stockDate(instance.warranty_until)],
          ['Примечания',instance.note],['Местонахождение',location],
          ['Объект',linked?.work_object_id?objects.get(linked.work_object_id)||'Связанный объект':''],
          ['Дата выдачи',stockDate(linked?.document_date)],['Срок возврата',stockDate(linked?.due_on)]
        ]
        const action=(id,label)=>'<button data-passport-action="'+id+'">'+label+'</button>'
        const projectedChanged=Boolean(loan?parts?.[4]!==loan.id:position?
          parts?.[2]!==position.warehouse_id||parts?.[3]!==(position.place_id||null):parts)
        const canAct=!projectedChanged && (loan?loan.projected>0n:ready)
        return (full?'<article class="place-details asset-passport" data-item="'+h(item.id)+'"><h2>'+h(item.name)+'</h2>':
          '<details'+(openInstance===instance.id?' open':'')+' data-instance-card="'+h(instance.id)+'" data-item="'+h(item.id)+'"><summary>Электронный паспорт</summary>')+
          '<dl>'+fields.map(([name,value])=>'<dt>'+name+'</dt><dd>'+h(value||'—')+'</dd>').join('')+
          (item.details.attributes||[]).map(attr=>'<dt>'+h(attr.name)+'</dt><dd>'+h([attr.value,attr.unit].filter(Boolean).join(' '))+'</dd>').join('')+'</dl>'+
          (linked?.due_on&&linked.due_on<localDay()?'<p class="stock-deadline">Возврат просрочен</p>':'')+
          (projectedChanged?'<p>Местонахождение меняется после подтверждения ожидающей операции.</p>':'')+
          (canAct?'<div class="stock-row-actions" data-asset="'+h(instance.id)+'">'+(loan?action('return','Вернуть'):
            action('issue','Выдать')+action('transfer','Переместить'))+action('writeoff','Списать')+'</div>':
            '<p class="place-meta">Операции недоступны для текущего местонахождения.</p>')+
          (linked?.id?'<button data-open-posted="'+h(linked.id)+'">Документ выдачи</button>':'')+
          '<h3>Последние операции</h3><div data-instance-history></div>'+
          (full?'</article>':'</details>')
      }
      function matchesSearch(itemId,instanceId) {
        const item=items.get(itemId), asset=instanceInfo(instanceId)
        return matchesTerms(searchTerms(filters.query),[item?.name,item?.details?.model,asset?.inventory_no,asset?.serial_no])
      }
      const heldCost=new Map((snapshot.confirmed?.balances||[]).filter(row=>row.loan_id).map(row=>[row.loan_id,row]))
      const groupedLoans={employee:new Map(),object:new Map()}
      for(const loan of loans) for(const [kind,id] of [['employee',loan.employee_id],['object',loan.document?.work_object_id]]) {
        if(!id) continue
        if(!groupedLoans[kind].has(id)) groupedLoans[kind].set(id,[])
        groupedLoans[kind].get(id).push(loan)
      }
      const heldBy=(key,id)=>groupedLoans[key].get(id)||[]
      const late=loan=>loan.confirmed>0n&&loan.document?.due_on&&loan.document.due_on<localDay()
      const holdings=list=>list.map(loan=>{
        const item=items.get(loan.item_id), instance=instanceInfo(loan.instance_id)
        const balance=heldCost.get(loan.id)
        return '<article class="place-details directory-card"><button class="place-back" data-directory-item="'+h(loan.item_id)+
          '" data-directory-instance="'+h(loan.instance_id)+'">'+h(item?.name||'Имущество')+'</button>'+
          (instance?'<p>'+h(inventoryLabel(instance.inventory_no))+' · '+h(states[instance.condition]||'Не проверено')+'</p>':'')+
          '<p>На руках: '+h(stockQuantity(loan.confirmed,item?.details.unit))+(balance?' · '+valuation(summary([balance])):'')+'</p>'+
          (loan.projected!==loan.confirmed?'<p>Предварительно: '+h(stockQuantity(loan.projected,item?.details.unit))+'</p>':'')+
          '<p>Выдача: '+h(stockDate(loan.document?.document_date))+' · Возврат: '+h(stockDate(loan.document?.due_on)||'Не указан')+'</p>'+
          (late(loan)?'<p class="stock-deadline">Просрочено</p>':'')+
          (screen==='objects'?'<button data-employee-profile="'+h(loan.employee_id)+'">'+h(employeeName(loan.employee_id))+'</button>':'')+
          (loan.document?.work_object_id?'<p>Объект: '+h(objects.get(loan.document.work_object_id)||'Рабочий объект')+'</p>':'')+
          '<div class="stock-row-actions">'+(loan.projected>0n?'<button data-return-loan="'+h(loan.id)+'">Оформить возврат</button>':'')+
          (loan.confirmed>0n&&loan.document_id?'<button data-open-posted="'+h(loan.document_id)+'">Документ выдачи</button>':'')+'</div></article>'
      }).join('')||'<p>Имущества на руках нет.</p>'
      const linkedStock=(kind,operation,id,label)=>'<button data-dir-operation="'+operation+'" data-dir-'+kind+'="'+h(id)+'">'+label+'</button>'
      function employeeCard(row) {
        const list=heldBy('employee',row.id)
        const occupied=list.some(loan=>loan.confirmed>0n||loan.projected>0n)
        return '<button class="place-back" data-directory-back>К сотрудникам</button><h2>'+h(employeeName(row.id))+'</h2>'+
          '<p>'+(row.archived?'В архиве':'Действующий сотрудник')+(row.dependency?' · Ожидает синхронизации':'')+'</p>'+
          [row.position,row.phone,row.note].filter(Boolean).map(value=>'<p>'+h(value)+'</p>').join('')+
          '<div class="stock-row-actions">'+(!row.archived?linkedStock('employee','issue',row.id,'Выдать имущество'):'')+
          '<button data-directory-history="employee" data-owner-ref="'+h(row.id)+'">История операций</button>'+
          '<button data-employee-edit="'+h(row.id)+'">Редактировать</button>'+
          (!row.is_owner&&(row.archived||!occupied)?'<button data-employee-toggle="'+h(row.id)+'">'+(row.archived?'Восстановить':'Архивировать')+'</button>':'')+
          '</div>'+(occupied&&!row.archived?'<p>Архивирование доступно после возврата всего имущества.</p>':'')+
          '<h3>Имущество на руках</h3>'+holdings(list)
      }
      const objectArchiveAction=row=>row.archived||!heldBy('object',row.id).some(loan=>loan.projected>0n)?
        '<button data-object-toggle="'+h(row.id)+'">'+(row.archived?'Восстановить':'Архивировать')+'</button>':
        '<p>Архивирование доступно после возврата всего имущества.</p>'
      function objectCard(row) {
        const list=heldBy('object',row.id)
        return '<button class="place-back" data-directory-back>К объектам</button><h2>'+h(row.name)+'</h2>'+
          '<p>'+(row.archived?'В архиве':'Действующий объект')+(row.dependency?' · Ожидает синхронизации':'')+'</p>'+
          '<div class="stock-row-actions">'+(!row.archived?linkedStock('object','expense',row.id,'Расход на объект')+
            linkedStock('object','issue',row.id,'Выдать имущество'):'')+
          '<button data-directory-history="object" data-owner-ref="'+h(row.id)+'">Связанные документы</button>'+
          '<button data-object-edit="'+h(row.id)+'">Редактировать</button>'+
          objectArchiveAction(row)+'</div>'+
          '<h3>Израсходованные материалы</h3><div data-object-materials role="status">Загрузка итогов…</div>'+
          (queue.some(op=>op.status==='pending'&&op.command.workObjectId===row.id)?'<p>Ожидающие документы показаны отдельно в журнале.</p>':'')+
          '<h3>Временно выданное имущество</h3>'+holdings(list)
      }
      function objectsPage() {
        const editor=objectEditor
        if(editor) return '<h2>Объекты</h2><form class="stock-form" data-object-form>'+
          input(editor.id?'Название объекта':'Новый объект','name',editor.name,'required maxlength="120"')+
          '<button class="primary">Сохранить объект</button><button type="button" data-object-close>Отмена</button><p role="alert"></p></form>'
        if(objectProfile&&objectRecords.has(objectProfile)) return objectCard(objectRecords.get(objectProfile))
        const query=objectQuery.trim().toLocaleLowerCase('ru')
        const errors=snapshot.operations.filter(op=>op.command.type==='object'&&op.status==='conflict')
        const rows=[...objectRecords.values()].filter(row=>!row.deleted&&!!row.archived===objectArchive&&
          row.name.toLocaleLowerCase('ru').includes(query)).sort((a,b)=>a.name.localeCompare(b.name,'ru'))
        return '<h2>Объекты</h2><label>Поиск объектов<input type="search" data-object-search value="'+h(objectQuery)+'"></label>'+
          '<label class="stock-checkbox"><input type="checkbox" data-object-archive'+(objectArchive?' checked':'')+'> Архив</label>'+
          '<button class="primary" data-object-new>Добавить объект</button>'+
          errors.map(op=>'<p role="status">'+h(failureMessages[op.receipt.reason]||'Изменение объекта отклонено.')+
            ' <button data-object-retry="'+h(op.id)+'">Проверить изменение</button></p>').join('')+
          '<div data-object-results>'+(rows.slice(objectPage*60,(objectPage+1)*60).map(row=>{
            const used=row.has_history||loans.some(loan=>loan.document?.work_object_id===row.id)||
              queue.some(op=>op.status==='pending'&&op.command.workObjectId===row.id)
            return '<article class="place-details directory-card"><button class="place-back" data-object-profile="'+h(row.id)+'">'+h(row.name)+'</button>'+
              '<p data-object-total="'+h(row.id)+'">Итог расхода загружается…</p>'+
              '<p>На руках: '+heldBy('object',row.id).filter(loan=>loan.confirmed>0n).length+' поз.</p>'+
              (row.dependency?'<p>Ожидает синхронизации</p>':'')+
              '<div class="stock-row-actions"><button data-object-edit="'+h(row.id)+'">Редактировать</button>'+
              objectArchiveAction(row)+
              (!used&&row.archived?'<button data-object-remove="'+h(row.id)+'">Удалить объект</button>':'')+'</div>'+
              (used?'<p>Есть история операций.</p>':'')+'</article>'
          }).join('')||'<p>Объекты не найдены.</p>')+'</div>'+
          '<div class="stock-row-actions" data-object-pager>'+(objectPage>0?'<button data-object-page="prev">Предыдущая страница</button>':'')+
          (rows.length>(objectPage+1)*60?'<button data-object-page="next">Следующая страница</button>':'')+'</div>'
      }
      function employeesPage() {
        const row=employeeEditor
        if(row) return '<form class="stock-form" data-employee-form><h2>'+ (row.id?'Сотрудник':'Новый сотрудник')+'</h2>'+
          input('Имя или ФИО','name',row.name,'required maxlength="120"')+
          input('Должность','position',row.position,'maxlength="120"')+
          input('Телефон','phone',row.phone,'type="tel" maxlength="80"')+
          '<label>Примечание<textarea name="note" maxlength="2000">'+h(row.note)+'</textarea></label>'+
          (!row.id&&![...employees.values()].some(entry=>entry.is_owner)?
            '<label class="stock-checkbox"><input type="checkbox" name="isOwner"> Это я</label>':
            row.is_owner?'<p>Карточка владельца</p>':'')+
          '<div class="place-actions"><button class="primary" type="submit">Сохранить сотрудника</button>'+
          '<button type="button" data-employee-cancel>Отмена</button></div><p role="alert" data-employee-error></p></form>'
        if(employeeProfile&&employees.has(employeeProfile)) return employeeCard(employees.get(employeeProfile))
        const query=employeeQuery.trim().toLocaleLowerCase('ru')
        const matching=employeeList.filter(row=>row.archived===employeeArchive||!row.archived&&!employeeArchive)
          .filter(row=>[row.name,row.position,row.phone].some(value=>String(value||'').toLocaleLowerCase('ru').includes(query)))
        const failed=snapshot.operations.filter(op=>op.command.type==='employee'&&op.status==='conflict')
        return '<h2>Сотрудники</h2><div class="stock-filters"><label>Поиск сотрудников<input type="search" data-employee-search value="'+h(employeeQuery)+'"></label>'+
          '<label class="stock-checkbox"><input type="checkbox" data-employee-archive'+(employeeArchive?' checked':'')+'> Архив</label></div>'+
          '<button type="button" class="primary" data-employee-new>Добавить сотрудника</button>'+
          failed.map(op=>'<article class="place-details"><p role="status">'+h(failureMessages[op.receipt.reason]||'Изменение сотрудника отклонено.')+'</p>'+
            '<button data-employee-retry="'+h(op.id)+'">Проверить изменение</button></article>').join('')+
          '<div data-employee-results>'+employeeResults(matching)+'</div>'
      }
      function employeeResults(matching) {
        return matching.slice(0,employeeLimit).map(row=>{
          const hasHistory=row.has_history||(snapshot.confirmed?.documents||[]).some(doc=>doc.employee_id===row.id)||
            loans.some(loan=>loan.employee_id===row.id)||queue.some(op=>op.status==='pending'&&op.command.employeeId===row.id)
          const list=heldBy('employee',row.id)
          return '<article class="place-details directory-card"><button class="place-back" data-employee-profile="'+h(row.id)+'">'+h(employeeName(row.id))+'</button>'+
            '<p>На руках: '+list.filter(loan=>loan.confirmed>0n).length+' поз.'+(list.some(late)?' · Есть просроченные возвраты':'')+'</p>'+
            (row.position?'<p>'+h(row.position)+'</p>':'')+(row.phone?'<p>'+h(row.phone)+'</p>':'')+
            (row.note?'<p>'+h(row.note)+'</p>':'')+(row.dependency?'<p class="place-meta">Ожидает синхронизации</p>':'')+
            '<div class="stock-row-actions"><button data-employee-edit="'+h(row.id)+'">Редактировать</button>'+
            (!row.is_owner&&(row.archived||!list.length)?'<button data-employee-toggle="'+h(row.id)+'">'+(row.archived?'Восстановить':'Архивировать')+'</button>':'')+
            (!row.is_owner&&!hasHistory&&row.archived?'<button data-employee-remove="'+h(row.id)+'">Удалить сотрудника</button>':'')+'</div>'+
            (hasHistory?'<p class="place-meta">Есть имущество или история операций. Удаление недоступно.</p>':'')+'</article>'
        }).join('')+(matching.length>employeeLimit?'<button data-employee-more>Показать ещё сотрудников</button>':'')||'<p>Сотрудники не найдены.</p>'
      }
      function loansPage() {
        const today=localDay()
        const itemOptions=[...new Set(loans.map(row=>row.item_id))].map(id=>option(id,items.get(id)?.name||'Карточка имущества',loanFilters.item))
        const instanceQuery=loanFilters.instance.trim().toLocaleLowerCase('ru')
        const filter=(key,label,values)=>'<label>'+label+'<select data-loan-filter="'+key+'" aria-label="'+label+'">'+
          option('','Все',loanFilters[key])+values.join('')+'</select></label>'
        const rows=loans.filter(loan=>{
          const due=loan.document?.due_on, overdue=due&&due<today
          const info=instanceInfo(loan.instance_id)
          return (!loanFilters.employee||loan.employee_id===loanFilters.employee)&&
            (!loanFilters.object||loan.document?.work_object_id===loanFilters.object)&&
            (!loanFilters.item||loan.item_id===loanFilters.item)&&
            (!instanceQuery||[info?.inventory_no,info?.serial_no].some(v=>String(v||'').toLocaleLowerCase('ru').includes(instanceQuery)))&&
            (!loanFilters.deadline||(loanFilters.deadline==='overdue'&&overdue)||
              (loanFilters.deadline==='scheduled'&&due&&!overdue)||(loanFilters.deadline==='none'&&!due))
        })
        return '<h2>Выданное имущество</h2><div class="stock-filters">'+
          filter('employee','Сотрудник',employeeList.map(row=>option(row.id,employeeName(row.id),loanFilters.employee)))+
          filter('object','Объект',[...objects].map(([id,name])=>option(id,name,loanFilters.object)))+
          filter('item','Карточка имущества',itemOptions)+
          filter('deadline','Срок возврата',[['overdue','Просрочено'],['scheduled','Срок впереди'],['none','Без срока']]
            .map(([id,label])=>option(id,label,loanFilters.deadline)))+
          '<label>Инвентарный или серийный номер<input type="search" data-loan-filter="instance" value="'+h(loanFilters.instance)+'"></label></div>'+
          '<div data-held-results>'+rows.map(loan=>{
            const due=loan.document?.due_on, info=instanceInfo(loan.instance_id)
            const overdue=due&&due<today, label=employeeName(loan.employee_id)
            const issued=snapshot.confirmed?.lines.find(line=>line.document_id===loan.document_id&&line.loan_id===loan.id)?.quantity||
              queue.find(op=>op.id===loan.dependency)?.command.lines.find(line=>(line.loanId||line.id)===loan.id)?.quantity
            return '<article class="place-details stock-loan'+(overdue?' stock-overdue':'')+'"><b>'+h(items.get(loan.item_id)?.name||'Имущество')+
              (info?' · '+h(inventoryLabel(info.inventory_no)):'')+'</b><p>'+h(label)+'</p>'+
              '<p>Выдача '+(loan.document?.number?'№ '+h(loan.document.number)+' · ':'')+h(stockDate(loan.document?.document_date))+'</p>'+
              (issued?'<p>Выдано: '+displayDecimal(decimal(issued,quantityScale),quantityScale)+'</p>':'')+
              '<p>На руках: '+displayDecimal(loan.confirmed,quantityScale)+'</p>'+
              (loan.confirmed!==loan.projected?'<p>Предварительный остаток на руках: '+displayDecimal(loan.projected,quantityScale)+'</p>':'')+
              '<p>'+(due?'Срок возврата: '+h(stockDate(due))+(overdue?' · <b class="stock-deadline">Просрочено</b>':''):'Срок возврата не установлен')+'</p>'+
              (loan.document?.work_object_id?'<p>Объект: '+h(objects.get(loan.document.work_object_id)||'Связанный объект')+'</p>':'')+
              instanceCard(info,label)+(loan.projected>0n?'<button data-return-loan="'+h(loan.id)+'">Оформить возврат</button>':'')+'</article>'
          }).join('')+'</div>'+(rows.length?'':'<p data-empty-held>Нет выдач по выбранным условиям.</p>')
      }
      function heldSearch() {
        const matches=loans.filter(loan=>(loan.confirmed>0n||loan.projected>0n)&&
          (filters.mode!=='instances'||loan.instance_id)&&matchesSearch(loan.item_id,loan.instance_id))
        if(!matches.length) return ''
        return '<h2>На руках</h2>'+matches.slice(0,balanceLimit).map(loan=>{
          const asset=instanceInfo(loan.instance_id), item=items.get(loan.item_id)
          return '<article class="place-details"><b>'+h(item?.name||'Имущество')+'</b>'+
            (item?.details?.model?'<p>Модель: '+h(item.details.model)+'</p>':'')+
            '<p>'+h(employeeName(loan.employee_id))+'</p>'+
            (loan.document?.work_object_id?'<p>Объект: '+h(objects.get(loan.document.work_object_id)||'Связанный объект')+'</p>':'')+
            '<p>На руках: '+displayDecimal(loan.confirmed,quantityScale)+'</p>'+
            (loan.projected!==loan.confirmed?'<p>Предварительно: '+displayDecimal(loan.projected,quantityScale)+'</p>':'')+
            instanceCard(asset,employeeName(loan.employee_id))+'</article>'
        }).join('')+(matches.length>balanceLimit?'<button data-more-balances>Показать ещё</button>':'')
      }
      function balancesPage() {
        const place=filters.place==='none'?null:filters.place||undefined
        const {rows,tentative}=stockRows(snapshot,null,filters.warehouse,place)
        const getName=id=>items.get(id)?.name||'Карточка имущества'
        const matched=matchesSearch
        const displayInstance=id=>snapshot.confirmed?.instances.find(i=>i.id===id)
        const grouped=new Map()
        for (const row of rows.filter(row=>matched(row.item_id,row.instance_id)&&(!snapshot.confirmed?.visible||snapshot.confirmed.visible.has(row.id)))) {
          if (filters.mode==='instances'&&!row.instance_id) continue
          const key=JSON.stringify([row.item_id,row.warehouse_id,row.place_id,row.instance_id])
          if (!grouped.has(key)) grouped.set(key,[])
          grouped.get(key).push(row)
        }
        const rowsMarkup=[...grouped.values()].slice(0,balanceLimit).map(group=>{
          const row=group[0], totals=summary(group)
          const instance=displayInstance(row.instance_id)
          return '<article class="place-details stock-row"><b>'+h(getName(row.item_id))+'</b>'+(items.get(row.item_id)?.details?.model?'<p>Модель: '+h(items.get(row.item_id).details.model)+'</p>':'')+'<p class="place-meta">'+
            h(warehouses.find(w=>w.id===row.warehouse_id)?.name||'Склад')+' / '+h(path(places,row.place_id))+'</p>'+
            (instance?'<p>Инвентарный № '+h(inventoryLabel(instance.inventory_no))+' · '+h(states[instance.condition])+'</p>'+
              instanceCard(instance,(warehouses.find(w=>w.id===row.warehouse_id)?.name||'Склад')+' / '+path(places,row.place_id)):'')+
            '<p>'+displayDecimal(totals.quantity,quantityScale)+' '+h(items.get(row.item_id)?.details.unit||'')+'</p>'+
            '<p>'+valuation(totals)+'</p>'+
            '<div class="stock-row-actions"><button data-quick="expense" data-stock-id="'+h(row.id)+'">Расход</button>'+
              '<button data-quick="transfer" data-stock-id="'+h(row.id)+'">Переместить</button>'+
              '<button data-quick="issue" data-stock-id="'+h(row.id)+'">Выдать</button></div>'+
            (snapshot.confirmed&&totals.quantity>0n&&!totals.incomplete?'<p class="place-meta">Средняя цена: '+
             rubles((totals.value*quantityScale+totals.quantity/2n)/totals.quantity)+'</p>':'')+'</article>'
        }).join('')
        const positionKey=row=>JSON.stringify([row.item_id,row.instance_id,row.warehouse_id,row.place_id])
        const tentativeKeys=new Set(tentative.map(positionKey))
        const confirmedQuantities=new Map(rows.map(row=>[positionKey(row),decimal(row.quantity,quantityScale)]))
        const zeroed=rows.filter(row=>!tentativeKeys.has(positionKey(row))).map(row=>({...row,quantity:0n}))
        const preliminary=[...tentative,...zeroed].filter(row=>matched(row.item_id,row.instance_id)&&(filters.mode!=='instances'||row.instance_id)&&
          (confirmedQuantities.get(positionKey(row))||0n)!==row.quantity)
        return '<div class="stock-filters"><label>Склад<select data-filter="warehouse" aria-label="Склад">'+option('','Все склады',filters.warehouse)+
          warehouses.filter(row=>!row.deleted).map(row=>option(row.id,row.name,filters.warehouse)).join('')+'</select></label>'+
          '<label>Место хранения<select data-filter="place" aria-label="Место хранения">'+option('','Все места',filters.place)+option('none','Не размещено',filters.place)+
          [...places.values()].filter(row=>!row.deleted&&(!filters.warehouse||row.warehouseId===filters.warehouse))
            .map(row=>option(row.id,path(places,row.id),filters.place)).join('')+'</select></label>'+
          '<label>Представление<select data-filter="mode" aria-label="Представление">'+option('balances','Имущество',filters.mode)+
          option('instances','Индивидуальные экземпляры',filters.mode)+'</select></label>'+
          '<label>Поиск имущества<input type="search" data-filter="query" placeholder="Название, модель или номер" value="'+h(filters.query)+'"></label>'+
          '<button type="button" data-reset-asset-filters>Сбросить фильтры</button></div>'+
          ((!filters.warehouse&&!filters.place)?heldSearch():'')+
          '<div data-stock-results>'+(filters.place==='none'?
            '<button type="button" class="primary" data-quick="arrange">Разместить имущество</button>':'')+
          '<h2>Подтверждённые остатки</h2><p data-stock-filter-total role="status">'+(snapshot.confirmed?'Подсчитываем итог по фильтрам…':'')+'</p>'+
          (snapshot.confirmed?(rowsMarkup||'<p>Остатков по выбранным условиям нет.</p>'):'<p>Остатки ещё не загружены.</p>')+
          ((grouped.size>balanceLimit||preliminary.length>balanceLimit)?
            '<button type="button" data-more-balances>Показать ещё остатки</button>':'')+
          (preliminary.length?'<h2>Предварительные остатки</h2><p class="place-meta">После учёта ожидающих документов.</p>'+
            preliminary.slice(0,balanceLimit).map(row=>'<p class="stock-preview-row">'+h(getName(row.item_id))+' · '+
              h(warehouses.find(w=>w.id===row.warehouse_id)?.name||'Склад')+' / '+h(path(places,row.place_id))+
              ' · '+displayDecimal(row.quantity,quantityScale)+'</p>').join(''):'')+'</div>'
      }
      function documents() {
        const label={draft:'Черновик',pending:'Ожидает синхронизации',synced:'Синхронизирован',conflict:'Требуется проверка'}
        const local=queue.filter(op=>op.status!=='synced'||!snapshot.confirmed?.documents.some(doc=>doc.id===op.command.objectId))
        const remote=(snapshot.confirmed?.documents||[]).filter(doc=>Object.hasOwn(documentNames,doc.kind)&&
          !local.some(op=>op.command.objectId===doc.id)).slice().reverse()
        return '<p><button data-unified-journal>Открыть единый журнал</button></p>'+
          local.slice().reverse().map(op=>'<article class="place-details"><b>'+
          (op.status==='synced'?h(documentNames[op.command.kind])+' № '+h(op.receipt.number):label[op.status])+'</b>'+
          '<p>'+h(documentNames[op.command.kind])+' · '+h(stockDate(op.command.date))+' · Позиций: '+op.command.lines.length+'</p>'+
          (op.status==='synced'?Object.entries({supplier:'Поставщик',invoice:'Накладная',check:'Чек'}).filter(([key])=>op.command.receiptDetails?.[key])
            .map(([key,field])=>'<p>'+field+': '+h(op.command.receiptDetails[key])+'</p>').join(''):'')+
          (op.status==='conflict'?'<p role="status">'+h(op.receipt.reason==='duplicate_identifier'?
            'Проверьте инвентарные номера: один из них уже используется. Данные сохранены.':
            failureMessages[op.receipt.reason]||'Сервер отклонил документ. Откройте его для исправления.')+'</p>':'')+
          (['draft','conflict'].includes(op.status)?'<button data-open-receipt="'+h(op.id)+'">Открыть документ</button>':'')+
          (op.status==='synced'?'<button data-open-posted="'+h(op.command.objectId)+'">Открыть документ</button>':'')+
          (op.status==='draft'?'<button data-discard-receipt="'+h(op.id)+'">Удалить черновик</button>':'')+'</article>').join('')+
          remote.map(doc=>'<article class="place-details"><b>'+h(documentNames[doc.kind])+' № '+h(doc.number)+'</b><p>'+h(stockDate(doc.document_date))+
            ' · '+(doc.status==='cancelled'?'Отменён':'Проведён')+'</p>'+
            Object.entries({supplier:'Поставщик',invoice:'Накладная',check:'Чек'}).filter(([key])=>doc.receipt_details?.[key])
              .map(([key,label])=>'<p>'+label+': '+h(doc.receipt_details[key])+'</p>').join('')+
            Object.entries({purpose:'Назначение',recipient:'Получатель',cause:'Причина'}).filter(([key])=>doc.expense_details?.[key])
              .map(([key,label])=>'<p>'+label+': '+h(key==='cause'?writeoffCauses[doc.expense_details[key]]:doc.expense_details[key])+'</p>').join('')+
            (doc.employee_id?'<p>Сотрудник: '+h(employeeName(doc.employee_id))+'</p>':'')+
            (doc.due_on?'<p>Планируемый возврат: '+h(stockDate(doc.due_on))+'</p>':'')+
            (doc.loan_purpose?'<p>Назначение: '+h(doc.loan_purpose)+'</p>':'')+
            (doc.work_object_id?'<p>Объект: '+h(objects.get(doc.work_object_id)||'Связанный объект')+'</p>':'')+
            (doc.note?'<p>'+h(doc.note)+'</p>':'')+'<button data-open-posted="'+h(doc.id)+'">Открыть документ</button>'+
            (snapshot.confirmed?.lines.some(line=>line.document_id===doc.id&&line.condition_after)?
              '<details><summary>История состояния</summary>'+snapshot.confirmed.lines.filter(line=>line.document_id===doc.id&&line.condition_after)
                .map(line=>'<p>'+h(items.get(line.item_id)?.name||'Имущество')+' · '+
                  h(inventoryLabel(instanceInfo(line.instance_id)?.inventory_no))+' · '+
                  h(states[line.condition_before]||'—')+' → '+h(states[line.condition_after])+
                  (line.condition_note?' · '+h(line.condition_note):'')+'</p>').join('')+'</details>':'')+'</article>').join('')
      }
      const quickStart=Boolean(startOptions||incomingDocument)
      if(incomingDocument) {
        openDocument(incomingDocument)
        incomingDocument=null
      }
      if (editing(screen)&&(!model||startOptions)) {
        const previous=!startOptions&&queue.slice().reverse().find(op=>op.status==='draft'&&editorScreen(op.command.kind)===screen)
        if (previous) openDocument(previous)
        else newDocument()
      }
      section.innerHTML='<div class="stock-screen'+(editing(screen)?' stock-editor-screen':'')+(stepEditor()?' stock-receipt-screen':'')+'"><h1>'+(screen==='passport'?'Электронный паспорт':screen==='balances'?'Остатки':'Складской учёт')+'</h1>'+(screen==='passport'?'':tabs)+
        '<p class="place-status" role="status">'+(navigator.onLine?'':'Без интернета. ')+
        (pending?'Ожидают синхронизации: '+pending+'. ':'')+(conflicts?'Отклонены: '+conflicts+'. ':'')+h(cloud.stockStatus())+'</p>'+
        '<p role="status" data-operation-status>'+h(postMessage||message)+'</p>'+
        (editing(screen)?documentForm():screen==='docs'?'<h2>Складские документы</h2>'+(documents()||'<p>Документов пока нет.</p>'):
          screen==='passport'?(instanceCard(instanceInfo(passport.id),'Нет в наличии',true)||'<p>Экземпляр недоступен.</p>'):
          screen==='loans'?loansPage():screen==='employees'?employeesPage():screen==='objects'?
          objectsPage():balancesPage())+'</div>'
      if(screen==='balances'&&snapshot.confirmed) {
        const total=section.querySelector('[data-stock-filter-total]')
        const show=text=>{if(turn===generation&&total.isConnected) total.textContent=text}
        totalsController=new AbortController()
        void stock.snapshot(owner,{...balanceScope,totalsOnly:true,signal:totalsController.signal}).then(({confirmed})=>{
          const totals=confirmed?.filteredTotals
          show(totals?'Итог на складах по фильтрам · '+valuation(totals):'Итог по фильтрам недоступен.')
        }).catch(()=>show('Итог по фильтрам недоступен.'))
      }
      const passportHistory=section.querySelector('.asset-passport [data-instance-history]')
      if(passportHistory) mountInstanceHistory?.(passportHistory,owner,passport.item,passport.id)
      for(const card of section.querySelectorAll('[data-instance-card]')) {
        const open=()=>{
          if(!card.open) {
            if(openInstance===card.dataset.instanceCard) openInstance=null
            return
          }
          openInstance=card.dataset.instanceCard
          const history=card.querySelector('[data-instance-history]')
          if(history&&!history.dataset.mounted) {
            history.dataset.mounted='true'
            mountInstanceHistory?.(history,owner,card.dataset.item,card.dataset.instanceCard)
          }
        }
        card.ontoggle=open
        open()
      }
      let materialCursor, materialRows=[]
      async function objectTotals(after=null) {
        const totals=[...section.querySelectorAll('[data-object-total]')]
        const detail=section.querySelector('[data-object-materials]')
        if(!totals.length&&!detail) return
        const ids=totals.map(node=>node.dataset.objectTotal)
        const key=detail?'object:'+objectProfile+':'+(after||''):'list:'+ids.slice().sort().join(',')
        let data, cached=false
        try {
          if(!navigator.onLine) throw Error()
          data=await cloud.objectTotals(ids,detail?objectProfile:null,after)
          if(turn===generation) await stock.directoryCache(owner,key,data).catch(()=>{})
        } catch {
          cached=true;data=await stock.directoryCache(owner,key).catch(()=>null)
        }
        if(turn!==generation||owner!==cloud.session()?.id) return
        for(const node of totals) {
          const value=data?.totals[node.dataset.objectTotal]
          node.textContent=value?'Известная стоимость расхода: '+signedRubles(value.incomplete&&!value.has_known?null:value.known_value)+
            (value.incomplete?' · оценка неполная':'')+(cached?' · сохранённый итог':''):'Итог расхода недоступен.'
        }
        if(!detail) return
        if(!data) {detail.textContent='Подробности расхода недоступны на устройстве.';return}
        materialRows=after?[...materialRows,...data.materials]:data.materials
        materialCursor=data.next
        const value=data.totals[objectProfile]
        detail.innerHTML=(cached?'<p>Сохранённые итоги могут быть неполными.</p>':'')+
          (value?'<p>Известная стоимость расхода: '+signedRubles(value.incomplete&&!value.has_known?null:value.known_value)+(value.incomplete?' · оценка неполная':'')+'</p>':'')+
          (materialRows.map(row=>'<article class="place-details directory-card"><button class="place-back" data-directory-item="'+h(row.item_id)+'">'+
            h(items.get(row.item_id)?.name||'Имущество')+'</button><p>'+h(stockQuantity(row.quantity,items.get(row.item_id)?.details.unit))+
            ' · '+signedRubles(row.has_known?row.known_value:null)+(row.incomplete?' · оценка неполная':'')+'</p></article>').join('')||
            '<p>Проведённого расхода нет.</p>')+
          (data.employees.length?'<h3>Связанные сотрудники</h3>'+data.employees.map(id=>'<button data-employee-profile="'+h(id)+'">'+h(employeeName(id))+'</button>').join(''):'')+
          (materialCursor?'<button data-object-material-next>Следующие материалы</button>':'')
      }
      if(screen==='objects') void objectTotals()
      const form=section.querySelector('[data-receipt]')
      if(form && lastRenderedScreen!==screen) {
        if(window.matchMedia('(max-width:650px), (pointer:coarse) and (hover:none)').matches) {
          const tab=section.querySelector('[data-stock-tab][aria-pressed=true]')
          const bar=tab?.parentElement
          if(bar&&tab) bar.scrollLeft=Math.max(0,tab.offsetLeft-bar.offsetLeft-(bar.clientWidth-tab.offsetWidth)/2)
        } else form.scrollIntoView({block:'start'})
      }
      lastRenderedScreen=screen
      function readForm() {
        if (!form) return
        const values=new FormData(form)
        for (const key of ['warehouseId','placeId','date','note','destinationWarehouse','destinationPlace','kind','workObjectId','objectName','employeeId','newEmployee','dueOn','loanPurpose']) {
          if (values.has(key)) model[key]=values.get(key)
        }
        model.initialSearch=form.querySelector('[data-item-search]').value
        model.detailsOpen=form.querySelector('.stock-extra').open
        if(screen==='receipt') {
          for(const key of ['supplier','invoice','check']) model.receiptDetails[key]=values.get(key)
        }
        if(screen==='return') {
          model.expenseDetails=model.kind==='loan_writeoff'&&values.get('cause')?{cause:values.get('cause')}:{}
          model.returnSettingsOpen=form.querySelector('[data-return-settings]').open
        }
        if(screen==='issue') model.recipientOpen=form.querySelector('[data-custody-recipient]').open
        if(moving(screen)) model.expenseFiltersOpen=form.querySelector('[data-expense-filters]').open
        if(screen==='expense') {
          model.expenseFiltersOpen=form.querySelector('[data-expense-filters]').open
          model.expenseSettingsOpen=form.querySelector('[data-expense-settings]').open
          model.expenseDetails={purpose:values.get('purpose'),recipient:values.get('recipient')}
          if(model.kind==='writeoff'&&values.get('cause')) model.expenseDetails.cause=values.get('cause')
        }
        for(const block of form.querySelectorAll('[data-line]')) {
          const line=model.lines.find(line=>line.id===block.dataset.line)
          const get=name=>block.querySelector('[name="'+name+'"]')?.value
          if(!line.instanceId) line.quantity=get('quantity')
          if(screen==='transfer'||screen==='return') {
            line.to=coordinates(get('lineWarehouse'),get('linePlace'))
            line.targetPicker=!block.querySelector('[data-move-picker]').hidden
          }
          if(['issue','return'].includes(screen)&&line.instanceId) {
            line.condition=get('assetCondition')
            line.conditionNote=get('conditionNote')
          }
          if(screen==='receipt') {
            line.to=coordinates(get('receiptWarehouse'),get('receiptPlace'))
            line.receiptPicker=!block.querySelector('[data-receipt-picker]').hidden
            line.unitCost=get('unitCost')
            if(line.instanceId) {
              line.detailsOpen=block.querySelector('details').open
              line.instance={inventoryNo:get('inventoryNo'),serialNo:get('serialNo'),condition:get('condition'),
                warrantyUntil:get('warrantyUntil')||null,note:get('instanceNote')}
            }
          }
        }
      }
      const origin=()=>coordinates(model.warehouseId,model.placeId)
      const sourceFor=line=>moving(screen)?line.from:line.to||coordinates('','')
      const targetFor=line=>line.to||coordinates('','')
      let indexedSnapshot, instanceIndex, activeSources=[], sourceTotals=new Map(), matchLimit=12
      function search() {
        if(indexedSnapshot!==snapshot) {
          indexedSnapshot=snapshot
          if(moving(screen)) {
            const warehousesById=new Set(available.map(w=>w.id))
            const usablePlaces=new Set([...places.values()].filter(row=>warehousesById.has(row.warehouseId)&&
              ancestry(places,row.id).valid&&ancestry(places,row.id).nodes.every(parent=>!parent.archived)).map(row=>row.id))
            activeSources=outgoingStock(snapshot).filter(entry=>warehousesById.has(entry.from.warehouseId)&&
              (!entry.from.placeId||usablePlaces.has(entry.from.placeId)&&places.get(entry.from.placeId).warehouseId===entry.from.warehouseId))
            sourceTotals=new Map()
            for(const entry of activeSources) sourceTotals.set(entry.itemId,(sourceTotals.get(entry.itemId)||0n)+entry.quantity)
          }
          instanceIndex=new Map((snapshot.confirmed?.instances||[]).map(row=>[row.id,row]))
          for(const op of snapshot.operations) if(op.status==='pending') {
            for(const line of op.command.lines||[]) if(line.instance&&!instanceIndex.has(line.instanceId)) {
              instanceIndex.set(line.instanceId,{inventory_no:line.instance.inventoryNo,serial_no:line.instance.serialNo})
            }
          }
        }
        const query=form.querySelector('[data-item-search]').value.trim().toLocaleLowerCase('ru')
        const leaving=moving(screen)
        const candidates=screen==='return'?loans.filter(loan=>(!model.employeeId||loan.employee_id===model.employeeId)&&(loan.projected>0n||query&&loan.instance_id))
          .map(loan=>({itemId:loan.item_id,instanceId:loan.instance_id,loan,
            unavailable:loan.projected<=0n?'По выдаче ничего не осталось.':''})):
          leaving?activeSources.filter(entry=>
            (!model.warehouseId||entry.from.warehouseId===model.warehouseId)&&
            (!model.placeId||entry.from.placeId===(model.placeId==='none'?null:model.placeId))):selectable.map(item=>({itemId:item.id}))
        if(leaving && query) {
          const availableInstances=new Set(candidates.map(entry=>entry.instanceId))
          for(const row of snapshot.confirmed?.instances||[]) if(!availableInstances.has(row.id)) {
            candidates.push({itemId:row.item_id,instanceId:row.id,unavailable:'Нет в доступном остатке выбранного места.'})
          }
        }
        const listing=candidates.filter(entry=>{
          const item=items.get(entry.itemId)
          if(!item||item.deleted) return false
          const info=instanceIndex.get(entry.instanceId)
          return [item.name,item.details.model,item.details.article,item.details.manufacturer,info?.inventory_no,info?.serial_no]
            .some(v=>String(v||'').toLocaleLowerCase('ru').includes(query))
        })
        if(stepEditor()) form.toggleAttribute('data-receipt-searching',Boolean((query||screen!=='receipt'&&model.expenseBrowse)&&!model[activeLineKey()]))
        if(screen!=='receipt') {
          const caption=form.querySelector('[data-expense-filter-caption]')
          if(caption) caption.textContent='Фильтры · '+(model.warehouseId?warehouses.find(w=>w.id===model.warehouseId)?.name||'Склад':'Все склады')+
            (model.placeId?' / '+(model.placeId==='none'?'Не размещено':path(places,model.placeId)):'')
          const matches=form.querySelector('[data-stock-matches]')
          if(model[activeLineKey()]) {matches.innerHTML='';return}
          if(!query&&!model.expenseBrowse) {
            matches.innerHTML='<button type="button" class="expense-browse" data-expense-browse>Показать доступное имущество</button>'
            return
          }
          const grouped=new Map()
          for(const row of listing) {
            if(!grouped.has(row.itemId)) grouped.set(row.itemId,[])
            grouped.get(row.itemId).push(row)
          }
          let remaining=matchLimit
          matches.innerHTML=[...grouped].flatMap(([id,rows])=>{
            if(remaining<=0) return []
            const visible=rows.slice(0,remaining)
            remaining-=visible.length
            const item=items.get(id),sum=screen==='return'?rows.reduce((n,row)=>n+row.loan.projected,0n):sourceTotals.get(id)||0n
            return '<div class="receipt-result" data-expense-result><div class="receipt-result-title">'+h(receiptItemLabel(item))+'</div>'+
              (item.details.manufacturer||item.details.article?'<span class="place-meta">'+h([item.details.manufacturer,item.details.article].filter(Boolean).join(' · '))+'</span>':'')+
              '<div class="receipt-stock-info"><span class="receipt-stock-total">'+(screen==='return'?(projectedItems.has(id)?'Предварительно на руках: ':'На руках: '):projectedItems.has(id)?'Предварительно на доступных складах: ':'Всего на доступных складах: ')+h(stockQuantity(sum,item.details.unit))+'</span>'+
              visible.map(row=>screen==='return'?returnSourceRow(row):expenseSourceRow(row)).join('')+'</div></div>'
          }).join('')+(listing.length>matchLimit?'<button type="button" data-more-matches>Показать ещё</button>':'')||'<p>Доступное имущество не найдено.</p>'
          if(model.expenseBrowse&&!query) matches.insertAdjacentHTML('beforeend','<button type="button" data-close-expense-browse>Свернуть список</button>')
          return
        }
        form.querySelector('[data-stock-matches]').innerHTML=query?listing.slice(0,matchLimit).map(entry=>{
          const item=items.get(entry.itemId)
          return '<div class="receipt-result" data-receipt-result><div class="receipt-result-title">'+h(receiptItemLabel(item))+'</div>'+
            (item.details.manufacturer||item.details.article?'<span class="place-meta">'+
              h([item.details.manufacturer,item.details.article].filter(Boolean).join(' · '))+'</span>':'')+
            receiptStockMarkup(entry.itemId)+'<button type="button" data-add-item="'+h(entry.itemId)+
            '" data-receipt-other>+ Выбрать другое место хранения</button></div>'
        }).join('')+(listing.length>matchLimit?'<button type="button" data-more-matches>Показать ещё</button>':'')||'<p>Доступное имущество не найдено.</p>':''
      }
      function lineIssues(lines) {
        const counts=instanceCounts(lines)
        const outgoing=moving(screen), returning=screen==='return'
        const remainders=model.correctionReverseId?[]:returning?loanRemainders(loans,lines):
          outgoing?lineRemainder(snapshot,origin(),lines):[]
        return lines.map((line,i)=>{
          const balance=remainders[i]
          const error=counts.get(line.instanceId)>1?failureMessages.duplicate_document_instance:
            quantityIssue(line,items.get(line.itemId)?.details.accounting)||
            (screen==='receipt'&&!validReceiptDestination(line.to)?'Выберите доступный склад и место.':'')||
            (outgoing&&!validReceiptDestination(line.from)?'Источник недоступен. Выберите доступное место.':'')||
            ((screen==='transfer'||returning&&model.kind==='return')&&!validReceiptDestination(line.to)?'Выберите доступный склад и место назначения.':'')||
            (screen==='transfer'&&samePlace(line.from,line.to)?failureMessages.same_location:'')||
            (returning&&!model.correctionReverseId&&!loans.some(row=>row.id===line.loanId&&row.employee_id===model.employeeId)?'Выдача недоступна или принадлежит другому сотруднику.':'')||
            (['issue','return'].includes(screen)&&line.instanceId&&!Object.hasOwn(states,line.condition||'')?failureMessages.instance_condition_required:'')||
            (screen==='receipt'&&receiptDuplicate(line)?'Подтвердите отдельную партию или выберите другое место.':'')||
            (screen==='receipt'&&normalized(line.unitCost)&&!/^\d{1,14}(\.\d{1,12})?$/.test(normalized(line.unitCost))?'Проверьте цену.':'')||
            (balance?.after<0n?(line.instanceId?'Экземпляр недоступен в выбранном месте или выдаче.':
              'Сумма по строкам превышает доступное количество.'): '')
          return {error,balance}
        })
      }
      function syncReceiptMode() {
        if(!stepEditor()||!form) return
        const active=model.lines.find(line=>line.id===model[activeLineKey()])
        if(!active) model[activeLineKey()]=null
        form.toggleAttribute('data-receipt-editing',Boolean(active))
        form.querySelector('[data-receipt-search]').hidden=Boolean(active)
        form.querySelector('.stock-extra').hidden=Boolean(active)
        const heading=form.querySelector('[data-receipt-lines-heading]')
        heading.hidden=Boolean(active)||!model.lines.length
        heading.textContent='Позиции документа: '+model.lines.length
        for(const block of form.querySelectorAll('[data-line]')) {
          const editing=active?.id===block.dataset.line
          block.hidden=Boolean(active)&&!editing
          block.querySelector('[data-receipt-editor]').hidden=!editing
          block.querySelector('[data-edit-receipt-line]').hidden=editing
          block.toggleAttribute('data-receipt-active',editing)
        }
      }
      function showReceiptLine(id,notice=false) {
        model[activeLineKey()]=id||null
        model.receiptReopen=notice
        if(screen!=='receipt') model.expenseBrowse=false
        if(form.contains(document.activeElement)) document.activeElement.blur()
        form.querySelector('[data-item-search]').value=''
        model.initialSearch=''
        matchLimit=12
        syncReceiptMode();search();total()
        // Only reposition on a deliberate step, never during typing.
        if(window.matchMedia('(max-width:650px), (pointer:coarse) and (hover:none)').matches) {
          requestAnimationFrame(()=>{
            if(!form.isConnected) return
            const element=id?[...form.querySelectorAll('[data-line]')].find(block=>block.dataset.line===id):form.querySelector('[data-receipt-search]')
            if(element) element.scrollIntoView({block:'start',behavior:'instant'})
          })
        }
      }
      function total() {
        if (!form) return
        const issues=lineIssues(model.lines)
        form.querySelectorAll('[data-line]').forEach((block,index)=>{
          const {error,balance}=issues[index]
          block.toggleAttribute('data-invalid',Boolean(error))
          const warning=block.querySelector('[data-line-error]')
          if(warning.textContent!==error) warning.textContent=error
          warning.hidden=!error
          const input=block.querySelector('[name=quantity]')
          const line=model.lines[index]
          if(input) {
            const invalid=Boolean(quantityIssue(line,items.get(line.itemId)?.details.accounting)||balance?.after<0n)
            input.setAttribute('aria-invalid',String(invalid))
            if(invalid) input.setAttribute('aria-describedby',warning.id)
            else input.removeAttribute('aria-describedby')
          }
          const label=block.querySelector('[data-line-balance]')
          if(label&&screen!=='receipt'&&balance) {
            const unit=items.get(line.itemId)?.details.unit||''
            const available=(projectedItems.has(line.itemId)?'Предварительно доступно: ':'Доступно: ')+stockQuantity(balance.before,unit)+' · '
            const after=document.createElement('span')
            after.dataset.stockLevel=balance.after<0n?'alarm':balance.after===0n&&!error?'attention':'normal'
            after.textContent=({expense:'После расхода: ',transfer:'После перемещения: ',issue:'После выдачи: ',return:model.kind==='loan_writeoff'?'Останется на руках: ':'Останется на руках: '}[screen])+stockQuantity(balance.after,unit)
            label.replaceChildren(available,after)
          } else if(label) label.textContent=balance?
            'Доступно: '+displayDecimal(balance.before,quantityScale)+' · После: '+displayDecimal(balance.after,quantityScale):
            'Остаток проверяется сервером после обратной проводки.'
        })
        if(screen==='receipt') {
          const targets=new Set()
          form.querySelectorAll('[data-line]').forEach((block,index)=>{
            const line=model.lines[index], destination=sourceFor(line), item=items.get(line.itemId), unit=item?.details.unit||''
            const valid=validReceiptDestination(destination)
            const label=valid?sourceLabel(destination):'выберите склад и место'
            block.querySelector('[data-line-receipt-target]').textContent=label
            block.querySelector('[data-summary-place]').textContent=label
            targets.add(label)
            const estimate=documentValue([line],'receipt',[])
            let quantityText=line.quantity||'—'
            try { quantityText=stockQuantity(line.quantity,unit) } catch {}
            const price=normalized(line.unitCost)
            let priceText='цена не указана'
            try { if(price) priceText=signedRubles(price)+' / '+unit } catch {priceText='проверьте цену'}
            block.querySelector('[data-summary-amount]').textContent=quantityText+' · '+priceText+(issues[index].error?' · Требуется проверка':'')
            let after=''
            if(valid&&snapshot.confirmed&&!model.correctionReverseId) {
              try {
                const before=(receiptLocations.get(line.itemId)||[]).find(row=>samePlace(row.from,destination))?.quantity||0n
                const incoming=model.lines.filter(row=>row.itemId===line.itemId&&samePlace(row.to,destination))
                  .reduce((sum,row)=>sum+decimal(row.quantity,quantityScale),0n)
                after=(projectedItems.has(line.itemId)?'Предварительно после прихода: ':'После прихода: ')+stockQuantity(before+incoming,unit)
              } catch {}
            }
            block.querySelector('[data-line-receipt-preview]').textContent=[after,
              'Стоимость позиции: '+(estimate.hasKnown?rubles(estimate.value):'не указана')].filter(Boolean).join(' · ')
            const duplicate=receiptDuplicate(line)
            block.querySelector('[data-receipt-duplicate]').hidden=!duplicate
            const separate=block.querySelector('[data-new-receipt-party]')
            const reopened=Boolean(model.receiptReopen&&model.activeReceiptLine===line.id)
            block.querySelector('[data-receipt-reopen]').hidden=!reopened
            if(separate) separate.hidden=!reopened
            block.querySelector('[data-receipt-done]').disabled=Boolean(issues[index].error)
          })
          form.querySelector('[data-receipt-target]').textContent=targets.size?'Места поступления: '+[...targets].join('; '):''
          form.querySelector('.stock-post').disabled=!model.lines.length||issues.some(issue=>issue.error)||!model.date
        }
        if(screen!=='receipt') {
          form.querySelectorAll('[data-line]').forEach((block,index)=>{
            const line=model.lines[index], item=items.get(line.itemId)
            const loan=loans.find(row=>row.id===line.loanId)
            const destination=screen==='transfer'||screen==='return'&&model.kind==='return'
            const label=destination?(validReceiptDestination(line.to)?sourceLabel(line.to):'выберите склад и место'):''
            const target=block.querySelector('[data-move-target]')
            if(target) target.textContent='Куда: '+label
            block.querySelector('[data-summary-place]').textContent=(screen==='return'?'От кого: '+employeeName(loan?.employee_id||model.employeeId):sourceLabel(line.from))+
              (destination?' → '+label:'')+(line.instanceId?' · № '+inventoryLabel(instanceInfo(line.instanceId)?.inventory_no):'')
            let amount=line.quantity||'—'
            try {amount=stockQuantity(line.quantity,item?.details.unit||'')} catch {}
            block.querySelector('[data-summary-amount]').textContent=amount+(issues[index].error?' · Требуется проверка':'')
            const reopened=Boolean(model.receiptReopen&&model[activeLineKey()]===line.id)
            block.querySelector('[data-receipt-reopen]').hidden=!reopened
            const split=block.querySelector('[data-split-move]')
            if(split) split.hidden=!reopened||model.kind==='loan_writeoff'
            block.querySelector('[data-receipt-done]').disabled=Boolean(issues[index].error)
          })
          const missingCause=['writeoff','loan_writeoff'].includes(model.kind)&&!model.expenseDetails.cause
          const kindCaption=form.querySelector('[data-expense-kind-caption]')
          if(kindCaption) kindCaption.textContent='Вид расхода · '+expenseKinds[model.kind]+(missingCause?' · укажите причину':'')
          const recipient=form.querySelector('[data-recipient-caption]')
          if(recipient) {recipient.textContent='Кому выдать · '+(model.employeeId?employeeName(model.employeeId):'выберите сотрудника');recipient.dataset.stockLevel=model.employeeId?'normal':'attention'}
          const returnCaption=form.querySelector('[data-return-caption]')
          if(returnCaption) returnCaption.textContent='Операция · '+titleFor(model.kind)+(missingCause?' · укажите причину':'')
          const missingEmployee=['issue','return'].includes(screen)&&!employeeList.some(row=>row.id===model.employeeId&&(screen!=='issue'||!row.archived))
          const badDate=screen==='issue'&&model.dueOn&&model.dueOn<model.date
          if(screen==='issue') {form.querySelector('[data-due-error]').hidden=!badDate;form.elements.dueOn.setAttribute('aria-invalid',String(Boolean(badDate)))}
          form.querySelector('.stock-post').disabled=!model.lines.length||issues.some(issue=>issue.error)||!model.date||missingCause||missingEmployee||Boolean(badDate)
        }
        const movingItems=new Set(snapshot.operations.filter(op=>op.command.type==='document'&&projecting(op,snapshot.confirmed?.cursor))
          .flatMap(op=>op.command.lines.map(line=>line.itemId)))
        const estimate=documentValue(model.lines.map(line=>({...line,
          from:moving(screen)?sourceFor(line):null,to:screen==='transfer'?targetFor(line):null})),
          model.kind,snapshot.confirmed?.balances||[],movingItems,Boolean(model.correctionReverseId))
        form.querySelector('[data-receipt-total]').textContent=model.lines.length?
          (stepEditor()?'Итого по документу ('+model.lines.length+' поз.): ':'Предварительная стоимость: ')+(estimate.hasKnown?rubles(estimate.value):'Не указана')+
          (estimate.incomplete?' · оценка неполная':''):''
      }

      function commandFor(post) {
        const leaving=moving(screen), returning=screen==='return', issue=screen==='issue'
        const from=null
        const lines=model.lines.map(({detailsOpen,...line})=>{
          const result={id:line.id,itemId:line.itemId,quantity:normalized(line.quantity)}
          if(line.instanceId) result.instanceId=line.instanceId
          if(screen==='receipt') {
            result.to=sourceFor(line)
            result.unitCost=normalized(line.unitCost)||null
            if(line.instance) result.instance=line.instance
          } else if (returning) {
            result.loanId=line.loanId
            if(model.kind==='return') result.to=sourceFor(line)
          } else {
            result.from=sourceFor(line)
            if(screen==='transfer') result.to=targetFor(line)
          }
          if((issue||returning)&&line.instanceId) {
            result.condition=line.condition
            result.conditionNote=line.conditionNote||''
          }
          if(!post) return {...line,...result,quantity:line.quantity,unitCost:line.unitCost}
          return result
        })
        if (post) {
          if((issue||returning)&&!employeeList.some(row=>row.id===model.employeeId&&(!issue||!row.archived))) {
            throw Error('Выберите сотрудника.')
          }
          if(issue&&model.dueOn&&model.dueOn<model.date) throw Error('Срок возврата не может быть раньше даты выдачи.')
          if(!model.date||!lines.length) throw Error('Укажите дату и добавьте имущество.')
          if(['writeoff','loan_writeoff'].includes(model.kind)&&!model.expenseDetails.cause) throw Error('Укажите причину списания.')
          const invalid=lineIssues(lines).find(row=>row.error)
          if(invalid) throw Error(invalid.error)
          const inventory=new Set()
          for(const line of lines) {
            const item=leaving||returning?items.get(line.itemId):selectable.find(entry=>entry.id===line.itemId)
            if(returning&&!model.correctionReverseId&&!loans.some(row=>row.id===line.loanId&&row.employee_id===model.employeeId)) {
              throw Error('Выберите выдачу указанного сотрудника.')
            }
            if((issue||returning)&&line.instanceId&&!Object.hasOwn(states,line.condition||'')) throw Error('Укажите состояние экземпляра.')
            if(!item||item.deleted) throw Error('Карточка имущества недоступна.')
            if([line.from,line.to].filter(Boolean).some(location=>
              !available.some(w=>w.id===location.warehouseId)||
              location.placeId&&!optionsFor(location.warehouseId).some(p=>p.id===location.placeId))) {
              throw Error('Выберите доступный склад и место для каждой позиции.')
            }
            if(screen==='transfer'&&samePlace(line.from,line.to)) throw Error('Укажите место, отличное от исходного.')
            if(line.unitCost!=null) decimal(line.unitCost,moneyScale)
            const serial=line.instance?.inventoryNo?.trim().toLocaleLowerCase('ru')
            if(serial&&(inventory.has(serial)||snapshot.confirmed?.instances.some(row=>row.id!==line.instanceId&&row.inventory_no.trim().toLocaleLowerCase('ru')===serial))) {
              throw Error('Инвентарный номер уже используется.')
            }
            if(serial) inventory.add(serial)
          }
        }
        const locationDeps=location=>[available.find(w=>w.id===location?.warehouseId)?.pendingId,places.get(location?.placeId)?.pendingId]
        const dependsOn=[...new Set([...locationDeps(from),...lines.flatMap(line=>[...locationDeps(line.to),...locationDeps(line.from)]),
          pendingObjects.get(model.workObjectId)?.id,...lines.map(line=>items.get(line.itemId)?.pendingId),
          (issue||returning)?employees.get(model.employeeId)?.dependency:null,
          ...(returning?lines.map(line=>loans.find(l=>l.id===line.loanId)?.dependency):[]),
          ...(leaving?supplyDependencies(snapshot,lines,from):[])].filter(Boolean))]
        const base={objectId:model.objectId,type:'document',kind:model.kind,date:model.date,note:model.note,lines,dependsOn}
        if(model.correctionReverseId) Object.assign(base,{correctionReverseId:model.correctionReverseId,
          reversalDate:model.reversalDate,replaces:model.replaces})
        if(screen==='receipt') base.receiptDetails=model.receiptDetails
        if(screen==='expense'||model.kind==='loan_writeoff') base.expenseDetails=model.expenseDetails
        if(model.workObjectId) base.workObjectId=model.workObjectId
        if(issue||returning) base.employeeId=model.employeeId
        if(issue) {
          if(model.dueOn) base.dueOn=model.dueOn
          if(model.loanPurpose) base.loanPurpose=model.loanPurpose
        }
        // Keep the editor coordinates for grouped documents and for draft-only fields.
        return {...(!post?model:{}),...base,warehouseId:['receipt','return'].includes(screen)?(lines[0]?.to?.warehouseId||''):post&&leaving?lines[0].from.warehouseId:model.warehouseId,
          placeId:['receipt','return'].includes(screen)?(lines[0]?.to?.placeId||''):post&&leaving?(lines[0].from.placeId||''):model.placeId,
          ...(leaving?{sourceFilters:!post}:{}),
          ...(screen==='transfer'?{destinationWarehouse:lines[0]?.to?.warehouseId||'',destinationPlace:lines[0]?.to?.placeId||''}:{})}
      }
      let saving=false
      function remember() {
        const edit=model, previous=receiptId, command=structuredClone(commandFor(false))
        return enqueueWrite(()=>stock.persistDraft(owner,command,model===edit?receiptId:previous)).then(id=>{
          if(model===edit&&owner===cloud.session()?.id) receiptId=id
          if(form?.isConnected) {
            form.querySelector('[data-draft-status]').textContent='Черновик сохранён на устройстве.'
            form.querySelector('[data-delete-draft]').hidden=false
          }
          return id
        })
      }
      function autoSave() {
        if(saving) return
        void remember().catch(error=>{
          if(form.isConnected) form.querySelector('[data-stock-error]').textContent=error.message
        })
      }
      async function save(post,button) {
        if (saving) return
        saving=true;form.inert=true;button.disabled=true
        try {
          readForm()
          const command=commandFor(post)
          if(post) {
            await remember()
            await writes
            postedId=await stock.enqueue(owner,command,receiptId)
          } else {await remember();postedId=null}
          if(owner!==cloud.session()?.id||turn!==generation) return
          screen='docs';model=null;receiptId=null
          message=post?'':'Черновик сохранён.'
          await render()
          if(post) cloud.syncStock()
        } catch(error) {
          if(post && form.isConnected) await remember().catch(()=>{})
          if(form.isConnected) form.querySelector('[data-stock-error]').textContent=failureMessages[error.message]||error.message
        } finally { saving=false;form.inert=false;button.disabled=false;if(stepEditor()&&form.isConnected) total() }
      }
      if(form) {
        form.oninput=event=>{
          if(['receiptWarehouse','receiptPlace','lineWarehouse','linePlace','warehouseId','placeId','kind','employeeId'].includes(event.target.name)) return
          readForm();total()
          form.querySelector('[data-document-date]').textContent=stockDate(model.date)
          form.querySelector('[data-stock-error]').textContent=''
          if(event.target.hasAttribute('data-item-search')) {matchLimit=12;search()}
          else autoSave()
        }
        form.onchange=event=>{
          const name=event.target.name
          if(screen==='receipt'&&['receiptWarehouse','receiptPlace'].includes(name)) {
            const block=event.target.closest('[data-line]')
            const line=model.lines.find(row=>row.id===block.dataset.line), before=line.to
            if(name==='receiptWarehouse') block.querySelector('[name=receiptPlace]').innerHTML=placeOptions(event.target.value,'')
            readForm()
            if(!samePlace(before,line.to)) {line.receiptCheckDuplicate=true;line.receiptSeparate=false}
            total();autoSave();return
          }
          if(['lineWarehouse','linePlace'].includes(name)) {
            const block=event.target.closest('[data-line]')
            if(name==='lineWarehouse') block.querySelector('[name=linePlace]').innerHTML=placeOptions(event.target.value,'')
            readForm();total();autoSave();return
          }
          if(!['warehouseId','placeId','kind','employeeId','workObjectId'].includes(name)) return
          if(name==='employeeId'&&screen==='return'&&model.lines.length&&event.target.value!==model.employeeId) {
            event.target.value=model.employeeId;return
          }
          readForm()
          if(name==='warehouseId') {
            model.placeId=''
            form.elements.placeId.innerHTML=moving(screen)?sourcePlaceOptions(model.warehouseId,''):placeOptions(model.warehouseId,'')
          }
          if(name==='employeeId'&&screen==='issue') form.querySelector('[data-inline-employee]').hidden=Boolean(model.employeeId)
          if(name==='workObjectId') form.querySelector('[data-inline-object]').hidden=Boolean(model.workObjectId)
          if(name==='kind') {
            form.querySelector('[data-document-heading]').textContent=screen==='expense'?'Расход':titleFor(model.kind)
            const writeoff=['writeoff','loan_writeoff'].includes(model.kind)
            form.querySelector('[data-writeoff-fields]').hidden=!writeoff
            if(screen==='return') {
              form.querySelectorAll('[data-move-destination]').forEach(node=>node.hidden=writeoff)
              form.querySelector('[type=submit]').textContent=writeoff?'Провести списание':'Провести возврат'
            }
          }
          if(['warehouseId','placeId'].includes(name)||screen==='return'&&name==='employeeId') {matchLimit=12;model.expenseBrowse=true}
          autoSave();search();total()
        }
        form.onkeydown=event=>{
          if(stepEditor()&&event.key==='Enter'&&event.target.matches('input:not([type]),input[type=text],input[type=search],input[type=number]')) {
            event.preventDefault()
            const price=event.target.name==='quantity'&&event.target.closest('[data-line]')?.querySelector('[name=unitCost]')
            if(price) price.focus()
            else event.target.blur()
          }
        }
        form.onsubmit=event=>{event.preventDefault();if(!form.querySelector('.stock-post').disabled) void save(true,event.submitter||form.querySelector('[type=submit]'))}
        syncReceiptMode();search();total()
        if(quickStart&&model.lines.length) autoSave()
      }
      for (const filter of section.querySelectorAll('[data-filter]')) {
        const change=event=>{
          balanceLimit=80
          filters[filter.dataset.filter]=event.target.value
          if (filter.dataset.filter==='warehouse') filters.place=''
          primaryFilters={...filters}
          void render()
        }
        if (filter.dataset.filter==='query') {
          filter.oninput=change
          if(focusQuery) filter.focus({preventScroll:true})
        }
        else filter.onchange=change
      }
      async function changeObject(row,patch,replaceId) {
        if(patch.archived&&heldBy('object',row.id).some(loan=>loan.projected>0n)) {
          throw Error('Сначала верните всё имущество по объекту.')
        }
        const name=(patch.name??row.name??'').trim()
        if(!name) throw Error('Введите название объекта.')
        await stock.enqueue(owner,{type:'object',objectId:row.id||crypto.randomUUID(),baseVersion:row.revision||'0',
          ...(row.dependency?{dependsOn:[row.dependency]}:{}),...patch,name},replaceId)
        cloud.syncStock()
      }
      const objectForm=section.querySelector('[data-object-form]')
      if(objectForm) objectForm.onsubmit=async event=>{
        event.preventDefault()
        const button=objectForm.querySelector('button')
        if(button.disabled) return
        button.disabled=true
        try {
          await changeObject(objectEditor,{...objectEditor.retryPatch,name:objectForm.elements.name.value},objectEditor.replaceId)
          objectEditor=null
          message='Объект сохранён.'
          if(turn===generation) await render()
        } catch(error) {objectForm.querySelector('[role=alert]').textContent=error.message}
        finally {button.disabled=false}
      }
      const objectSearch=section.querySelector('[data-object-search]')
      if(objectSearch) objectSearch.oninput=()=>{
        objectQuery=objectSearch.value;objectPage=0
        const sample=document.createElement('div')
        sample.innerHTML=objectsPage()
        section.querySelector('[data-object-results]').innerHTML=sample.querySelector('[data-object-results]').innerHTML
        section.querySelector('[data-object-pager]').innerHTML=sample.querySelector('[data-object-pager]').innerHTML
        void objectTotals()
      }
      const showObjectArchive=section.querySelector('[data-object-archive]')
      if(showObjectArchive) showObjectArchive.onchange=()=>{objectArchive=showObjectArchive.checked;void render()}
      const staffForm=section.querySelector('[data-employee-form]')
      async function changeEmployee(row,patch,replaceId) {
        if(row.is_owner&&(patch.archived||patch.deleted)) throw Error(failureMessages.owner_card_protected)
        if(patch.archived&&heldBy('employee',row.id).some(loan=>loan.projected>0n)) {
          throw Error('Сначала верните всё имущество сотрудника.')
        }
        const name=(patch.name??row.name??'').trim()
        if(!name) throw Error('Введите имя или ФИО сотрудника.')
        const id=row.id||crypto.randomUUID()
        await stock.enqueue(owner,{type:'employee',objectId:id,baseVersion:row.revision||'0',
          ...(row.dependency?{dependsOn:[row.dependency]}:{}),...patch,name},replaceId)
        cloud.syncStock()
        return id
      }
      if(staffForm) staffForm.onsubmit=async event=>{
        event.preventDefault()
        const values=new FormData(staffForm)
        const button=staffForm.querySelector('[type=submit]')
        if(button.disabled) return
        button.disabled=true
        try {
          await changeEmployee(employeeEditor,{name:values.get('name'),position:values.get('position'),phone:values.get('phone'),
            note:values.get('note'),...(!employeeEditor.id&&values.has('isOwner')?{isOwner:true}:{})},employeeEditor.replaceId)
          if(turn!==generation||owner!==cloud.session()?.id) return
          employeeEditor=null;message='Изменение сотрудника сохранено.';await render()
        } catch(error) {
          if(staffForm.isConnected) staffForm.querySelector('[data-employee-error]').textContent=error.message
        } finally { button.disabled=false }
      }
      const staffSearch=section.querySelector('[data-employee-search]')
      if(staffSearch) staffSearch.oninput=()=>{
        employeeQuery=staffSearch.value
        const sample=document.createElement('div')
        sample.innerHTML=employeesPage()
        section.querySelector('[data-employee-results]').innerHTML=sample.querySelector('[data-employee-results]').innerHTML
      }
      const archivedFilter=section.querySelector('[data-employee-archive]')
      if(archivedFilter) archivedFilter.onchange=()=>{employeeArchive=archivedFilter.checked;void render()}
      for(const field of section.querySelectorAll('[data-loan-filter]')) {
        const update=()=>{
          loanFilters[field.dataset.loanFilter]=field.value
          if(field.dataset.loanFilter!=='instance') return render()
          const sample=document.createElement('div')
          sample.innerHTML=loansPage()
          const result=section.querySelector('[data-held-results]')
          result.innerHTML=sample.querySelector('[data-held-results]').innerHTML
          section.querySelector('[data-empty-held]')?.remove()
          const empty=sample.querySelector('[data-empty-held]')
          if(empty) result.after(empty)
        }
        if(field.dataset.loanFilter==='instance') field.oninput=update
        else field.onchange=update
      }
      section.onclick=async event=>{
        const button=event.target.closest('button')
        if(!button) return
        if(button.hasAttribute('data-reset-asset-filters')) {
          filters={warehouse:'',place:'',query:'',mode:'balances'};primaryFilters={...filters};balanceLimit=80;openInstance=null
          return render()
        }
        if(button.hasAttribute('data-employee-more')) {employeeLimit+=60;return render()}
        if(button.dataset.objectPage) {objectPage+=button.dataset.objectPage==='next'?1:-1;return render()}
        if(button.hasAttribute('data-object-material-next')) {button.disabled=true;return objectTotals(materialCursor)}
        if(button.hasAttribute('data-directory-back')) {employeeProfile=null;objectProfile=null;return render()}
        if(button.dataset.employeeProfile) {employeeProfile=button.dataset.employeeProfile;screen='employees';return render()}
        if(button.dataset.objectProfile) {objectProfile=button.dataset.objectProfile;screen='objects';return render()}
        if(button.dataset.directoryHistory) return openJournal?.(null,{[button.dataset.directoryHistory]:button.dataset.ownerRef})
        if(button.dataset.directoryItem) {
          if(button.dataset.directoryInstance) {passport={item:button.dataset.directoryItem,id:button.dataset.directoryInstance};screen='passport';return render()}
          return openItem?.(button.dataset.directoryItem)
        }
        if(button.dataset.dirOperation) {
          screen=button.dataset.dirOperation;model=null;receiptId=null
          startOptions={employeeId:button.dataset.dirEmployee,workObjectId:button.dataset.dirObject}
          return render()
        }
        if(button.dataset.passportAction) {
          const instance=instanceInfo(button.closest('[data-asset]').dataset.asset)
          if(!instance) return
          const row=snapshot.confirmed?.balances.find(b=>b.instance_id===instance.id&&decimal(b.quantity,quantityScale)>0n)
          if(!row) return
          const loan=loans.find(l=>l.id===row.loan_id)
          const operation=button.dataset.passportAction
          const options={itemId:instance.item_id,instanceId:instance.id,individual:true,
            warehouseId:row.warehouse_id,placeId:row.place_id,loanId:loan?.id,employeeId:loan?.employee_id,
            ...(operation==='writeoff'?{kind:loan?'loan_writeoff':'writeoff'}:{})}
          screen=loan?'return':operation==='writeoff'?'expense':operation
          model=null;receiptId=null;startOptions=options
          return render()
        }
        if(button.dataset.openPosted) return openJournal?.(button.dataset.openPosted)
        if(button.hasAttribute('data-object-new')||button.dataset.objectEdit||button.hasAttribute('data-object-close')) {
          objectEditor=button.hasAttribute('data-object-close')?null:objectRecords.get(button.dataset.objectEdit)||{}
          return render()
        }
        if(button.dataset.objectRetry) {
          const op=snapshot.operations.find(row=>row.id===button.dataset.objectRetry)
          if(!op) return
          objectEditor={...objectRecords.get(op.command.objectId),id:op.command.objectId,name:op.command.name,replaceId:op.id,
            retryPatch:Object.fromEntries(['archived','deleted'].filter(key=>Object.hasOwn(op.command,key)).map(key=>[key,op.command[key]]))}
          return render()
        }
        if(button.dataset.objectToggle||button.dataset.objectRemove) {
          const row=objectRecords.get(button.dataset.objectToggle||button.dataset.objectRemove)
          if(!row||(button.dataset.objectRemove&&!window.confirm('Удалить объект без истории?'))) return
          button.disabled=true
          try {await changeObject(row,button.dataset.objectRemove?{deleted:true}:{archived:!row.archived});message='Объект сохранён.'}
          catch(error) {message=error.message}
          return render()
        }
        if(button.hasAttribute('data-more-balances')) {
          balanceLimit+=80
          const sample=document.createElement('div')
          sample.innerHTML=balancesPage()
          section.querySelector('[data-stock-results]').innerHTML=sample.querySelector('[data-stock-results]').innerHTML
          return
        }
        if(button.hasAttribute('data-unified-journal')) return openJournal?.()
        if(button.dataset.returnLoan) {
          const loan=loans.find(row=>row.id===button.dataset.returnLoan)
          if(!loan) return
          screen='return';startOptions={loanId:loan.id,employeeId:loan.employee_id};message=''
          return render()
        }
        if(button.hasAttribute('data-employee-new')||button.dataset.employeeEdit||button.hasAttribute('data-employee-cancel')) {
          employeeEditor=button.hasAttribute('data-employee-cancel')?null:
            employees.get(button.dataset.employeeEdit)||{}
          message=''
          return render()
        }
        if(button.dataset.employeeRetry) {
          const failed=snapshot.operations.find(op=>op.id===button.dataset.employeeRetry)
          if(!failed) return
          const cmd=failed.command
          const current=employees.get(cmd.objectId)
          employeeEditor={...current,id:cmd.objectId,name:cmd.name,position:cmd.position??current?.position,
            phone:cmd.phone??current?.phone,note:cmd.note??current?.note,is_owner:current?.is_owner,
            replaceId:failed.id}
          return render()
        }
        if(button.dataset.employeeToggle||button.dataset.employeeRemove) {
          const row=employees.get(button.dataset.employeeToggle||button.dataset.employeeRemove)
          if(!row||(button.dataset.employeeRemove&&!window.confirm('Удалить сотрудника без истории?'))) return
          button.disabled=true
          try {
            await changeEmployee(row,button.dataset.employeeRemove?{deleted:true}:{archived:!row.archived})
            message='Изменение сотрудника сохранено.'
            return render()
          } catch(error) { message=error.message;return render() }
        }
        if(button.dataset.stockTab) {
          readForm();message=''
          if(screen!==button.dataset.stockTab) {model=null;receiptId=null;employeeEditor=null}
          screen=button.dataset.stockTab
          await writes.catch(()=>{})
          return render()
        }
        if(button.dataset.quick) {
          const row=snapshot.confirmed?.balances.find(row=>row.id===button.dataset.stockId)
          screen=['expense','issue'].includes(button.dataset.quick)?button.dataset.quick:'transfer'
          startOptions={warehouseId:row?.warehouse_id||filters.warehouse,placeId:row?.place_id,
            itemId:row?.item_id,name:items.get(row?.item_id)?.name,individual:Boolean(row?.instance_id),
            instanceId:row?.instance_id,
            placeOnly:button.dataset.quick==='arrange'}
          return render()
        }
        if(button.dataset.openReceipt) {
          const op=queue.find(op=>op.id===button.dataset.openReceipt)
          if(!op) return
          openDocument(op);message=''
          return render()
        }
        if(button.dataset.discardReceipt||button.hasAttribute('data-delete-draft')) {
          if(!window.confirm('Удалить локальный черновик?')) return
          await writes.catch(()=>{})
          const id=button.dataset.discardReceipt||receiptId
          if(id) await stock.deleteDraft(owner,id)
          model=null;receiptId=null;screen='docs';message='Черновик удалён.'
          return render()
        }
        if(!form||saving) return
        if(button.hasAttribute('data-save-draft')) return save(false,button)
        if(button.hasAttribute('data-new-employee-inline')) {
          readForm()
          const name=model.newEmployee?.trim()
          if(!name) return
          button.disabled=true
          try {
            const id=await changeEmployee({},{name})
            if(owner!==cloud.session()?.id||turn!==generation) return
            model.employeeId=id;model.newEmployee=''
            await remember()
            return render()
          } catch(error) {
            if(form.isConnected) form.querySelector('[data-stock-error]').textContent=error.message
            button.disabled=false
            return
          }
        }
        if(button.hasAttribute('data-new-object')) {
          readForm()
          const name=model.objectName?.trim()
          if(!name) return
          const id=crypto.randomUUID(), edit=model, previous=receiptId
          saving=true;form.inert=true
          try {
            const command=structuredClone(commandFor(false))
            const saved=await enqueueWrite(()=>stock.persistDraft(owner,command,model===edit?receiptId:previous,{id,name}))
            cloud.syncStock()
            if(owner!==cloud.session()?.id||model!==edit||turn!==generation) return
            receiptId=saved;model.workObjectId=id;model.objectName=''
            return render()
          } catch(error) {
            if(form.isConnected) form.querySelector('[data-stock-error]').textContent=error.message
          } finally { saving=false;form.inert=false }
        }
        if(button.hasAttribute('data-more-matches')) {matchLimit+=12;search();return}
        if(screen!=='receipt'&&(button.hasAttribute('data-expense-browse')||button.hasAttribute('data-close-expense-browse'))) {
          model.expenseBrowse=button.hasAttribute('data-expense-browse');matchLimit=12;search();return
        }
        if(moving(screen)&&(button.dataset.toggleExpenseSource||button.dataset.changeExpenseSource)) {
          readForm()
          const line=model.lines.find(row=>row.id===(button.dataset.toggleExpenseSource||button.dataset.changeExpenseSource))
          const block=button.closest('[data-line]')
          if(!line||line.instanceId) return
          if(button.dataset.toggleExpenseSource) {
            const picker=block.querySelector('[data-expense-source-picker]')
            picker.hidden=!picker.hidden
            button.setAttribute('aria-expanded',String(!picker.hidden));button.textContent=picker.hidden?'Изменить':'Свернуть'
            return
          }
          const from=coordinates(button.dataset.sourceWarehouse,button.dataset.sourcePlace)
          if(!expenseAvailableSources(line.itemId).some(row=>!row.instanceId&&samePlace(row.from,from))||
            expenseSameLine(line.itemId,null,from,line.id)) return
          line.from=from
          form.querySelector('[data-receipt-lines]').innerHTML=model.lines.map(lineForm).join('')
          showReceiptLine(line.id);autoSave();return
        }
        if(button.dataset.moveWarehouse) {
          const block=button.closest('[data-line]'), line=model.lines.find(row=>row.id===block.dataset.line)
          const target=coordinates(button.dataset.moveWarehouse,button.dataset.movePlace)
          if(!validReceiptDestination(target)||screen==='transfer'&&samePlace(line.from,target)) return
          block.querySelector('[name=lineWarehouse]').value=target.warehouseId
          block.querySelector('[name=linePlace]').innerHTML=placeOptions(target.warehouseId,target.placeId||'')
          block.querySelector('[data-move-picker]').hidden=true
          const toggle=block.querySelector('[data-toggle-move-target]')
          toggle.textContent='Изменить';toggle.setAttribute('aria-expanded','false')
          readForm();total();autoSave();return
        }
        if(button.hasAttribute('data-toggle-move-target')) {
          const picker=button.closest('[data-line]').querySelector('[data-move-picker]')
          picker.hidden=!picker.hidden;button.textContent=picker.hidden?'Изменить':'Свернуть'
          button.setAttribute('aria-expanded',String(!picker.hidden));readForm();autoSave();return
        }
        if(screen!=='receipt'&&(button.dataset.addItem||button.dataset.removeLine||button.dataset.splitMove)) {
          readForm()
          if(button.dataset.removeLine) {
            model.lines=model.lines.filter(line=>line.id!==button.dataset.removeLine)
            model[activeLineKey()]=null
          } else {
            const split=model.lines.find(line=>line.id===button.dataset.splitMove)
            if(split) {
              if(model.lines.length>=100||split.instanceId||!['transfer','return'].includes(screen)||model.kind==='loan_writeoff') return
              const line={...split,id:crypto.randomUUID(),quantity:'1',to:coordinates('',''),targetPicker:true}
              model.lines.push(line);model[activeLineKey()]=line.id
            } else if(screen==='return') {
              const loan=loans.find(row=>row.id===button.dataset.addLoan)
              if(!loan||loan.projected<=0n||model.employeeId&&loan.employee_id!==model.employeeId) return
              const existing=model.lines.find(line=>line.loanId===loan.id)
              if(existing) {showReceiptLine(existing.id,true);autoSave();return}
              if(model.lines.length>=100) return
              model.employeeId=loan.employee_id
              addLoan(loan.id)
              model[activeLineKey()]=model.lines.at(-1)?.id
            } else {
              const item=items.get(button.dataset.addItem), id=button.dataset.instance||null
              const from=coordinates(button.dataset.sourceWarehouse,button.dataset.sourcePlace)
              if(!item||!expenseAvailableSources(item.id).some(row=>(row.instanceId||null)===id&&samePlace(row.from,from))) return
              const existing=expenseSameLine(item.id,id,from)
              if(existing) {showReceiptLine(existing.id,true);autoSave();return}
              if(model.lines.length>=100) return
              const line={id:crypto.randomUUID(),itemId:item.id,quantity:'1',from,...(screen==='transfer'?{to:coordinates('','')}:{}),
                ...(id?{instanceId:id,...(screen==='issue'?{condition:instanceInfo(id)?.condition||'unchecked'}:{})}:{})}
              model.lines.push(line);model[activeLineKey()]=line.id
            }
          }
          if(screen==='return') {
            const select=form.elements.employeeId
            select.disabled=Boolean(model.lines.length)
            select.innerHTML=option('','Все сотрудники',model.employeeId)+employeeList.filter(row=>!model.lines.length||row.id===model.employeeId).map(row=>option(row.id,employeeName(row.id),model.employeeId)).join('')
          }
          form.querySelector('[data-receipt-lines]').innerHTML=model.lines.map(lineForm).join('')
          showReceiptLine(model[activeLineKey()]);autoSave();return
        }
        if(button.dataset.editReceiptLine||button.dataset.receiptDone||button.dataset.allowReceiptParty) {
          readForm()
          const line=model.lines.find(row=>row.id===(button.dataset.editReceiptLine||button.dataset.receiptDone||button.dataset.allowReceiptParty))
          if(!line) return
          if(button.dataset.allowReceiptParty) {line.receiptSeparate=true;total()}
          else if(button.dataset.receiptDone) {
            if(lineIssues(model.lines).find((_,index)=>model.lines[index].id===line.id)?.error) return
            if(screen==='receipt') line.receiptCheckDuplicate=false
            showReceiptLine(null)
          } else showReceiptLine(line.id)
          autoSave();return
        }
        if(button.dataset.toggleReceiptPlace||button.dataset.setReceiptLocation) {
          const block=button.closest('[data-line]')
          const picker=block.querySelector('[data-receipt-picker]')
          const toggle=block.querySelector('[data-toggle-receipt-place]')
          const line=model.lines.find(row=>row.id===block.dataset.line), before=line.to
          if(button.dataset.setReceiptLocation) {
            block.querySelector('[name=receiptWarehouse]').value=button.dataset.receiptWarehouse
            block.querySelector('[name=receiptPlace]').innerHTML=placeOptions(button.dataset.receiptWarehouse,button.dataset.receiptPlace)
            picker.hidden=true
          } else picker.hidden=!picker.hidden
          toggle.textContent=picker.hidden?'Изменить':'Свернуть'
          toggle.setAttribute('aria-expanded',String(!picker.hidden))
          readForm()
          if(!samePlace(before,line.to)) {line.receiptCheckDuplicate=true;line.receiptSeparate=false}
          total();autoSave();return
        }
        if(screen==='receipt'&&(button.dataset.addItem||button.dataset.cloneLine||button.dataset.newReceiptParty||button.dataset.removeLine)) {
          readForm()
          if(button.dataset.removeLine) {
            model.lines=model.lines.filter(line=>line.id!==button.dataset.removeLine)
            model.activeReceiptLine=null
          } else {
            const source=model.lines.find(line=>line.id===(button.dataset.cloneLine||button.dataset.newReceiptParty))
            const item=items.get(button.dataset.addItem||source?.itemId)
            if(!item) return
            const individual=item.details.accounting==='individual'
            const to=source?.to||coordinates(button.dataset.receiptWarehouse||'',button.dataset.receiptPlace)
            const existing=!individual&&!source&&receiptSameLine(item.id,to)
            if(existing) {showReceiptLine(existing.id,true);autoSave();return}
            if(model.lines.length>=100) return
            const line={id:crypto.randomUUID(),itemId:item.id,quantity:'1',unitCost:button.dataset.cloneLine?(source?.unitCost||''):'',
              to,receiptPicker:!validReceiptDestination(to),receiptCheckDuplicate:!source&&!validReceiptDestination(to),
              ...(button.dataset.newReceiptParty?{receiptSeparate:true}:{}),
              ...(individual?{instanceId:crypto.randomUUID(),instance:{condition:source?.instance?.condition||'unchecked',
                warrantyUntil:source?.instance?.warrantyUntil||null}}:{})}
            model.lines.push(line)
            model.activeReceiptLine=line.id
          }
          form.querySelector('[data-receipt-lines]').innerHTML=model.lines.map(lineForm).join('')
          showReceiptLine(model.activeReceiptLine);autoSave();return
        }

      }
    } catch(error) {
      if (turn===generation) section.innerHTML='<h1>Складской учёт</h1><p role="alert">'+h(error.message)+'</p>'
    }
  }
  return {render,
    navigationState:()=>({screen,passport,employeeProfile,objectProfile,filters:{...filters},loanFilters:{...loanFilters},balanceLimit}),
    restoreNavigation:state=>{
      screen=state.screen;passport=state.passport;employeeProfile=state.employeeProfile;objectProfile=state.objectProfile;filters={...state.filters};loanFilters={...state.loanFilters};balanceLimit=state.balanceLimit
      model=null;receiptId=null;startOptions=null;incomingDocument=null;openInstance=null
    },
    showPassport:(item,id)=>{passport={item,id};screen='passport';model=null;receiptId=null;startOptions=null},
    showEmployee:id=>{screen='employees';employeeProfile=id;model=null;receiptId=null;startOptions=null},
    showBalances:()=>{
      screen='balances';model=null;receiptId=null;startOptions=null;incomingDocument=null
      if(primaryFilters) filters={...primaryFilters}
    },
    isEditing:()=>editing(screen)&&Boolean(model)||screen==='employees'&&Boolean(employeeEditor)||screen==='objects'&&Boolean(objectEditor),
    openOperation:(operation,options)=>{screen=operation;startOptions=options&&Object.keys(options).length?options:null;model=null;receiptId=null},
    show:(area,filter)=>{
      screen=area==='search'?'balances':area;model=null;receiptId=null;startOptions=null;openInstance=null
      if(screen==='balances') {balanceLimit=80;filters={warehouse:'',query:'',mode:'balances',place:filter||''}}
      if(area==='loans') loanFilters={employee:'',object:'',item:'',instance:'',deadline:filter||''}
    },
    settleDraft:()=>writes,
    editDocument:(data,id=null)=>{
      incomingDocument={id,command:data}
      screen=editorScreen(data.kind);model=null;receiptId=id;startOptions=null
    },

    suspend:()=>{cancelTotals();generation++;lastRenderedScreen=null},reset:()=>{cancelTotals();generation++;passport=null;employeeProfile=null;objectProfile=null;objectPage=0;employeeLimit=60;lastRenderedScreen=null;primaryFilters=null;balanceLimit=80;screen='balances';model=null;receiptId=null;postedId=null;message='';startOptions=null;incomingDocument=null;employeeEditor=null;employeeQuery='';employeeArchive=false;objectEditor=null;objectQuery='';objectArchive=false;openInstance=null;
      loanFilters={employee:'',object:'',item:'',instance:'',deadline:''};filters={warehouse:'',place:'',query:'',mode:'balances'}}}
}
