import { decimal, moneyScale, matchesTerms, searchTerms } from './stock-format.js'
const kinds=new Set(['balances','instances','loans','documents','lines','employees','objects','thresholds'])
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const cursor=/^\d{1,19}$/
const range=key=>IDBKeyRange.bound(key,[...key,[]])
const request=op=>new Promise((resolve,reject)=>{
  op.onsuccess=()=>resolve(op.result)
  op.onerror=()=>reject(op.error)
})

export const cursorKey=value=>String(value).padStart(19,'0')

export function installReplica(db,queue) {
  const rows=db.createObjectStore('stock-rows',{keyPath:['owner','generation','kind','id']})
  rows.createIndex('by-item',['owner','generation','kind','item','id'])
  rows.createIndex('by-group',['owner','generation','warehouse','place','item','id'])
  rows.createIndex('by-item-group',['owner','generation','item','warehouse','place','id'])
  rows.createIndex('by-loan',['owner','generation','loan'])
  rows.createIndex('by-document',['owner','generation','kind','document','id'])
  queue.createIndex('by-status',['owner','status'])
  queue.createIndex('by-ack',['owner','ackOrder'])
}

export const replicaMarker=local=>{
  const active=local?.loading||local?.replica
  if(!active) return {}
  return {epoch_id:active.epoch,after_cursor:active.cursor,part:active.part??null,
    after_id:active.afterId??null,need_metrics:!!local.loading}
}

export function sameMarker(a,b) {
  return ['epoch_id','after_cursor','part','after_id','need_metrics'].every(key=>a[key]===b[key])
}

export function applyReplica(state,rows,local,expected,page) {
  if(!sameMarker(replicaMarker(local),expected)) return false
  if(!uuid.test(page?.epoch)||!cursor.test(page?.cursor)) throw Error('Некорректный курсор складского учёта.')
  if(page.reset===true) {
    if(page.part!==1) throw Error('Некорректное начало складского снимка.')
    if(local.loading) rows.delete(range([local.owner,local.loading.generation]))
    state.put({...local,loading:{epoch:page.epoch,cursor:page.cursor,part:1,generation:crypto.randomUUID()}})
    return true
  }
  const loading=local.loading
  const active=loading||local.replica
  const initial=loading?.part!=null
  if(!active||active.epoch!==page.epoch||BigInt(page.cursor)<BigInt(active.cursor)||!Array.isArray(page.rows)||
    (initial&&(page.cursor!==active.cursor||!(page.part===null||page.part===active.part||page.part===active.part+1)))||
    (!initial&&typeof page.more!=='boolean')) throw Error('Некорректная страница складского учёта.')
  const {owner}=local, {generation}=active
  for(const entry of page.rows) {
    if(!Array.isArray(entry)||entry.length!==3) throw Error('Некорректная запись складского учёта.')
    const [kind,id,body]=entry
    if(!kinds.has(kind)||!uuid.test(id)||(body!==null&&body?.id!==id)) throw Error('Некорректная запись складского учёта.')
    if(body===null) rows.delete([owner,generation,kind,id])
    else rows.put({owner,generation,kind,id,body,item:body.item_id,document:kind==='documents'?cursorKey(body.number):body.document_id,
      warehouse:kind==='balances'&&body.warehouse_id?body.warehouse_id:undefined,place:body.place_id||'',
      loan:kind==='balances'&&body.loan_id?body.loan_id:undefined})
  }
  if(loading&&(initial||page.more)) {
    if(page.afterId!=null&&!uuid.test(page.afterId)) throw Error('Некорректный ключ складского снимка.')
    state.put({...local,loading:{...loading,cursor:page.cursor,
      part:initial?page.part:null,afterId:page.afterId??null}})
    return true
  }
  if(!loading&&page.cursor===active.cursor&&!page.metrics) return false
  const metrics=page.metrics??active.metrics
  if(loading&&!metrics) throw Error('Нет итогов складского снимка.')
  if(loading&&local.replica) rows.delete(range([owner,local.replica.generation]))
  const {confirmed:_old,loading:_loading,...keep}=local
  state.put({...keep,replica:{epoch:page.epoch,generation,cursor:page.cursor,metrics}})
  return true
}

async function visibleGroups(rows,key,{filters,limit,names,totalsOnly},matchingInstances) {
  const place=filters.place==='none'?'':filters.place
  const location=filters.warehouse?[filters.warehouse,...(filters.place?[place]:[])]:[]
  const query=searchTerms(filters.query)
  const itemMatches=new Set(), candidates=new Set()
  if(query.length) {
    for(const item of names.values()) if(item.kind==='item'&&matchesTerms(query,[item.name,item.details?.model])) {
      itemMatches.add(item.id);candidates.add(item.id)
    }
    for(const id of matchingInstances.values()) candidates.add(id)
  }
  const prefixes=query.length?[...candidates].map(id=>[...key,id,...location]):[[...key,...location]]
  const index=rows.index(query.length?'by-item-group':'by-group')
  const groups=new Set(), selected=[]
  const totals={value:0n,incomplete:false,hasKnown:false}
  if(totalsOnly) {
    // Batched reads avoid one IndexedDB callback per position and bound the working set.
    for(const prefix of prefixes) {
      let after
      for(;;) {
        const batch=await request(index.getAll(after?IDBKeyRange.bound(after,[...prefix,[]],true):range(prefix),768))
        for(const {body} of batch) {
          if((filters.place&&(body.place_id||'')!==place)||
            (filters.mode==='instances'&&!body.instance_id)||
            (query.length&&!itemMatches.has(body.item_id)&&!matchingInstances.has(body.instance_id))) continue
          const unknown=decimal(body.unknown_quantity,moneyScale)
          totals.value+=decimal(body.known_value,moneyScale)
          totals.incomplete ||= unknown>0n
          totals.hasKnown ||= decimal(body.quantity,moneyScale)>unknown
        }
        if(batch.length<768) break
        const row=batch.at(-1)
        after=query.length?[...key,row.item,row.warehouse,row.place,row.id]:
          [...key,row.warehouse,row.place,row.item,row.id]
      }
    }
    return totals
  }
  for(const prefix of prefixes) {
    await new Promise((resolve,reject)=>{
      const scan=index.openCursor(range(prefix))
      scan.onerror=()=>reject(scan.error)
      scan.onsuccess=()=>{
        const next=scan.result
        if(!next) {resolve();return}
        const {body}=next.value
        if((!filters.place||(body.place_id||'')===place)&&
          (filters.mode!=='instances'||body.instance_id)&&
          (!query.length||itemMatches.has(body.item_id)||matchingInstances.has(body.instance_id))) {
          groups.add([body.item_id,body.warehouse_id,body.place_id,body.instance_id].join('/'))
          if(groups.size>limit) {resolve();return}
          selected.push(body)
        }
        next.continue()
      }
    })
    if(groups.size>limit) break
  }
  return selected
}

export const projecting=(op,cursorValue)=>op.status==='pending'||
  (op.status==='synced'&&BigInt(op.receipt.cursor)>BigInt(cursorValue||'0'))

function latestDocuments(rows,primary) {
  return new Promise((resolve,reject)=>{
    const documents=[]
    const scan=rows.index('by-document').openCursor(range([...primary,'documents']),'prev')
    scan.onerror=()=>reject(scan.error)
    scan.onsuccess=()=>{
      const next=scan.result
      if(!next||documents.length===80) {resolve(documents);return}
      documents.push(next.value.body)
      next.continue()
    }
  })
}

export async function confirmedReplica(rows,local,operations,scope) {
  if(!local.replica) return local.confirmed??null
  const {generation,cursor,metrics}=local.replica
  const primary=[local.owner,generation]
  const read=(kind,index)=>request((index?rows.index(index):rows).getAll(range([...primary,...kind])))
    .then(result=>result.map(row=>row.body))
  const get=(kind,id)=>request(rows.get([...primary,kind,id])).then(row=>row?.body)
  const base={cursor,compact:true,replicated:true,valuation:metrics?.valuation,metrics,
    thresholds:metrics?.thresholds??[]}
  const itemIndex='by-item'
  const employees=read(['employees']),objects=read(['objects'])
  if(scope?.view==='asset-search') {
    const [balances,instances,loans,people]=await Promise.all([
      read(['balances']),read(['instances']),read(['loans']),employees,objects])
    return {...base,balances,instances,loans,employees:people}
  }
  if(scope?.view==='journal') {
    const [people,work,instances]=await Promise.all([employees,objects,scope.item?read(['instances',scope.item],itemIndex):[]])
    return {...base,employees:people,objects:work,instances}
  }
  const activeItems=new Set(operations.filter(op=>projecting(op,cursor)&&op.command.type==='document')
    .flatMap(op=>op.command.lines.map(line=>line.itemId)))
  const relevant=Promise.all([...activeItems].map(item=>read(['balances',item],itemIndex)))
  if(scope?.view==='warehouse-tree') {
    const [localBalances,activeBalances]=await Promise.all([read([scope.warehouse],'by-group'),relevant,employees,objects])
    return {...base,balances:[...new Map([...localBalances,...activeBalances.flat()].map(row=>[row.id,row])).values()]}
  }
  if(scope?.view==='validation') return {...base,balances:(await relevant).flat()}
  const model=scope?.view==='operation'&&scope.draftKinds?
    operations.findLast(op=>op.status==='draft'&&scope.draftKinds.includes(op.command.kind))?.command:null
  const source=model?.lines?.[0]?.from||scope?.source
  const formLines=model?.lines??scope?.lines
  const scopedBalances=()=> {
    const terms=searchTerms(scope.filters.query)
    const matching=terms.length?read(['instances']).then(instances=>new Map(instances.filter(row=>{
      const item=scope.names.get(row.item_id)
      return matchesTerms(terms,[item?.name,item?.details?.model,row.inventory_no,row.serial_no])
    }).map(row=>[row.id,row.item_id]))):Promise.resolve(new Map())
    return matching.then(matches=>visibleGroups(rows,primary,scope,matches))
  }
  if(scope?.totalsOnly) return {...base,filteredTotals:await scopedBalances()}
  const item=scope?.item
  const loans=item?read(['loans',item],itemIndex):read(['loans'])
  const balances=['home','refs','docs'].includes(scope?.view)?[]:
    item?read(['balances',item],itemIndex):
    scope?.view==='balances'?scopedBalances():
    scope?.view==='operation'&&scope.allSources?read(['balances']):
    scope?.view==='operation'?Promise.all([source?.warehouseId?
      read([source.warehouseId,source.placeId||''],'by-group'):[],
      ...[...new Set(formLines?.map(line=>line.itemId))].map(id=>read(['balances',id],itemIndex))]).then(lists=>lists.flat()):
    read(['balances'])
  const instances=['home','refs','docs'].includes(scope?.view)?[]:
    item?read(['instances',item],itemIndex):
    scope?.view==='balances'?Promise.resolve(balances).then(data=>Promise.all(
      [...new Set(data.map(row=>row.instance_id).filter(Boolean))].map(id=>get('instances',id))).then(data=>data.filter(Boolean))):
    read(['instances'])
  const [shown,pending,held,assets,people,work]=await Promise.all([balances,relevant,loans,instances,employees,objects])
  const latest=scope?.view==='docs'?await latestDocuments(rows,primary):[]
  const latestIds=new Set(latest.map(row=>row.id))
  const documentIds=[...latestIds,...new Set(held.map(row=>row.document_id).filter(id=>!latestIds.has(id)))]
  const [docs,lines,heldBalances,heldAssets]=await Promise.all([
    Promise.all(documentIds.filter(id=>!latestIds.has(id)).map(id=>get('documents',id))),
    Promise.all(documentIds.map(id=>read(['lines',id],'by-document'))),
    Promise.all(held.map(row=>read([row.id],'by-loan'))),
    ['refs','balances'].includes(scope?.view)?Promise.all([...new Set(held.map(row=>row.instance_id).filter(Boolean))]
      .map(id=>get('instances',id))):[]
  ])
  const documentLines=lines.flat()
  const documentAssets=scope?.view==='docs'?await Promise.all(
    [...new Set(documentLines.map(line=>line.instance_id).filter(Boolean))].map(id=>get('instances',id))):[]
  const visible=new Set(shown.map(row=>row.id))
  const byId=new Map(shown.map(row=>[row.id,row]))
  for(const row of pending.flat()) byId.set(row.id,row)
  for(const row of heldBalances.flat()) if(row.loan_id) byId.set(row.id,row)
  return {...base,balances:[...byId.values()],visible:scope?.view==='balances'?visible:null,
    instances:assets.concat([...heldAssets,...documentAssets].filter(Boolean)),loans:held,
    documents:[...latest,...docs.filter(Boolean)].sort((a,b)=>BigInt(a.number)<BigInt(b.number)?-1:1),lines:documentLines,employees:people,objects:work}
}
