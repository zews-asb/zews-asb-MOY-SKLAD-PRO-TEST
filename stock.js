import { instanceCounts } from './stock-operations.js'
import {applyReplica, confirmedReplica, cursorKey, installReplica, replicaMarker} from './stock-replica.js'
const database = 'moy-sklad-pro-stock-v1'
const scale = 1_000_000n

function units(value) {
  if (typeof value !== 'string' || !/^\d{1,18}(\.\d{1,6})?$/.test(value)) throw Error('Некорректное количество.')
  const [whole,fraction='']=value.split('.')
  return BigInt(whole)*scale+BigInt(fraction.padEnd(6,'0'))
}

const key = (itemId,instanceId,warehouseId,placeId,loanId) =>
  JSON.stringify([itemId,instanceId||null,warehouseId||null,placeId||null,loanId||null])
const balanceKey = row => key(row.item_id,row.instance_id,row.warehouse_id,row.place_id,row.loan_id)

export function projectStock(confirmed, operations) {
  const balances = new Map((confirmed?.balances||[]).map(row=>[balanceKey(row),units(row.quantity)]))
  const instanceTotals=new Map()
  for(const row of confirmed?.balances||[]) {
    if(row.instance_id) instanceTotals.set(row.instance_id,(instanceTotals.get(row.instance_id)||0n)+units(row.quantity))
  }
  const blocked = new Map()
  const statuses = new Map(operations.map(op=>[op.id,op.status]))
  const apply = operation => {
    const {command}=operation
    if ([...instanceCounts(command.lines).values()].some(count=>count>1)) throw Error('duplicate_document_instance')
    const next=new Map()
    const changedInstances=new Map()
    function add(bucket,amount) {
      const after=(next.get(bucket)??balances.get(bucket)??0n)+amount
      if (after<0n) throw Error('insufficient_stock')
      next.set(bucket,after)
    }
    for (const line of command.lines) {
      const qty=units(line.quantity)
      if (qty===0n || (line.instanceId&&qty!==scale)) throw Error('invalid_quantity')
      const at=location=>key(line.itemId,line.instanceId,location?.warehouseId,location?.placeId,null)
      const loan=id=>key(line.itemId,line.instanceId,null,null,id)
      const debits=command.kind!=='receipt'
      const credits=['receipt','transfer','return','issue'].includes(command.kind)
      if(debits) add(['return','loan_writeoff'].includes(command.kind)?loan(line.loanId):at(line.from),-qty)
      if(['receipt','transfer','return'].includes(command.kind)) add(at(line.to),qty)
      if(command.kind==='issue') add(loan(line.loanId||line.id),qty)
      if(line.instanceId) {
        const previous=changedInstances.get(line.instanceId)??instanceTotals.get(line.instanceId)??0n
        const current=previous+(debits?-qty:0n)+(credits?qty:0n)
        if(current!==0n&&current!==scale) throw Error('instance_already_in_stock')
        changedInstances.set(line.instanceId,current)
      }
    }
    for(const [bucket,quantity] of next) balances.set(bucket,quantity)
    for(const [id,quantity] of changedInstances) instanceTotals.set(id,quantity)
  }
  for (const operation of operations) {
    if (operation.command.type!=='document' || operation.command.kind==='reverse' || operation.command.correctionReverseId) continue
    const acknowledgedAhead=operation.status==='synced' &&
      BigInt(operation.receipt.cursor)>BigInt(confirmed?.cursor||'0')
    if (operation.status!=='pending' && !acknowledgedAhead) continue
    if (operation.command.dependsOn?.some(id=>(statuses.has(id) && !['synced','pending'].includes(statuses.get(id))) || blocked.has(id))) {
      blocked.set(operation.id,'dependency')
      continue
    }
    try { apply(operation) } catch(error) { blocked.set(operation.id,error.message) }
  }
  return {balances,blocked}
}

const result = request=>new Promise((resolve,reject)=>{
  request.onsuccess=()=>resolve(request.result)
  request.onerror=()=>reject(request.error)
})

export async function openStock(name=database) {
  const opening=indexedDB.open(name,2)
  opening.onupgradeneeded=event=>{
    const db=opening.result
    if(event.oldVersion===0) {
      db.createObjectStore('stock-state',{keyPath:'owner'})
      db.createObjectStore('stock-queue',{keyPath:['owner','id']}).createIndex('by-owner','owner')
    }
    installReplica(db,opening.transaction.objectStore('stock-queue'))
  }
  const db=await result(opening)
  db.onversionchange=()=>db.close()
  let journalDatabase
  function cachedHistoryDatabase() {
    if(journalDatabase) return journalDatabase
    const history=indexedDB.open(name+'-journal',1)
    history.onupgradeneeded=()=>{
      history.result.createObjectStore('stock-journal',{keyPath:['owner','id']}).createIndex('by-owner','owner')
    }
    journalDatabase=result(history).then(database=>{
      database.onversionchange=()=>{database.close();journalDatabase=null}
      return database
    }).catch(error=>{journalDatabase=null;throw error})
    return journalDatabase
  }
  async function transaction(mode,work,signal) {
    signal?.throwIfAborted()
    const tx=db.transaction(['stock-state','stock-queue','stock-rows'],mode)
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=resolve
      tx.onabort=()=>reject(tx.error||Error('Запись складских данных отменена.'))
    })
    const abort=()=>{try {tx.abort()} catch {}}
    signal?.addEventListener('abort',abort,{once:true})
    try {
      const value=await work(tx.objectStore('stock-state'),tx.objectStore('stock-queue'),tx.objectStore('stock-rows'))
      await done
      return value
    } catch(error) {
      try { tx.abort() } catch {}
      await done.catch(()=>{})
      throw error
    } finally {signal?.removeEventListener('abort',abort)}
  }
  async function stateFor(state,owner) {
    if(!owner) throw Error('Войдите для доступа к складскому учёту.')
    return (await result(state.get(owner)))||{owner,device:crypto.randomUUID(),sequence:0}
  }
  const byStatus=(queue,owner,status)=>result(queue.index('by-status').getAll([owner,status]))
  async function operationsFor(queue,owner,local,all=false) {
    if(all||!local.replica) return (await result(queue.index('by-owner').getAll(owner))).sort((a,b)=>a.sequence-b.sequence)
    const [pending,drafts,conflicts,ahead]=await Promise.all([
      byStatus(queue,owner,'pending'),byStatus(queue,owner,'draft'),byStatus(queue,owner,'conflict'),
      result(queue.index('by-ack').getAll(IDBKeyRange.bound([owner,cursorKey(local.replica.cursor)],[owner,[]],true)))
    ])
    const active=[...pending,...drafts,...conflicts,...ahead]
    const known=new Set(active.map(op=>op.id))
    const deps=new Set(active.flatMap(op=>op.command.dependsOn||[]).filter(id=>!known.has(id)))
    const historical=await Promise.all([...deps].map(id=>result(queue.get([owner,id]))))
    return [...active,...historical.filter(Boolean)].sort((a,b)=>a.sequence-b.sequence)
  }
  async function save(owner,command,status,replaceId) {
    return transaction('readwrite',async(state,queue,rows)=>{
      const local=await stateFor(state,owner)
      const old=replaceId?await result(queue.get([owner,replaceId])):null
      if (replaceId && (!old || !['draft','conflict'].includes(old.status) ||
        old.command.objectId!==command.objectId || old.command.type!==command.type)) throw Error('Запись уже обработана.')
      const id=crypto.randomUUID()
      const op={owner,id,status,sequence:local.sequence+1,
        command:{...structuredClone(command),id,deviceId:local.device}}
      if (status==='pending') {
        if (command.type==='document' && command.kind!=='reverse' &&
          [...instanceCounts(command.lines||[]).values()].some(count=>count>1)) throw Error('duplicate_document_instance')
        const waiting=op.command.dependsOn||[]
        if (!Array.isArray(waiting) || waiting.length>100 || waiting.some(key=>typeof key!=='string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key))) {
          throw Error('Некорректная зависимость складской операции.')
        }
        const operations=[...await operationsFor(queue,owner,local),op]
        const base=await confirmedReplica(rows,local,operations,{view:'validation'})
        const next=projectStock(base,operations)
        if (next.blocked.has(id)) throw Error(next.blocked.get(id))
      }
      queue.add(op)
      state.put({...local,sequence:op.sequence})
      if (old) queue.put({...old,status:'replaced',replacementId:id})
      return id
    })
  }
  async function journal(owner,entries) {
    if(!owner) return []
    const cacheDb=await cachedHistoryDatabase()
    const tx=cacheDb.transaction('stock-journal',entries?'readwrite':'readonly')
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=resolve
      tx.onabort=()=>reject(tx.error||Error('Не удалось сохранить историю.'))
    })
    try {
      const cache=tx.objectStore('stock-journal')
      if(entries) {
        const priorRows=await Promise.all(entries.map(entry=>result(cache.get([owner,entry.id]))))
        for(const [index,entry] of entries.entries()) {
          const prior=priorRows[index]||{}
          const doc={...prior,owner,id:entry.id,time:Date.now(),
            ...(entry.lines?{detail:entry}:{summary:entry})}
          if(doc.detail&&doc.summary&&doc.detail.status!==doc.summary.status) {
            if(entry.lines) doc.summary={...doc.summary,status:entry.status}
            else doc.detail={...doc.detail,status:entry.status}
          }
          cache.put(doc)
        }
        const byOwner=cache.index('by-owner')
        if(await result(byOwner.count(owner))>300) {
          const records=await result(byOwner.getAll(owner))
          for(const row of records.sort((a,b)=>b.time-a.time).slice(300)) cache.delete([owner,row.id])
        }
        await done
        return []
      }
      const previous=await result(cache.index('by-owner').getAll(owner))
      await done
      if(!previous.length) return previous
      return transaction('readonly',async(state,_queue,rows)=>{
        const local=await stateFor(state,owner)
        if(!local.replica) return previous
        return Promise.all(previous.map(async record=>{
          const fresh=await result(rows.get([owner,local.replica.generation,'documents',record.id]))
          if(fresh?.body?.status!=='cancelled') return record
          const merge=value=>value?{...value,status:fresh.body.status}:value
          return {...record,summary:merge(record.summary),detail:merge(record.detail)}
        }))
      })
    } catch(error) {
      try { tx.abort() } catch {}
      await done.catch(()=>{})
      throw error
    }
  }
  return {
    journal,
    close:()=>{
      db.close()
      void journalDatabase?.then(cache=>cache.close()).catch(()=>{})
    },
    directoryCache:(owner,key,value)=>transaction(value?'readwrite':'readonly',async(state)=>{
      if(!owner) return
      const slot='directory:'+owner
      const cached=await result(state.get(slot))
      if(!value) return cached?.entries.find(row=>row.key===key)?.value
      const entries=[{key,value},...(cached?.entries||[]).filter(row=>row.key!==key)].slice(0,40)
      state.put({owner:slot,entries})
    }),
    marker:owner=>transaction('readonly',async(state)=>replicaMarker(await stateFor(state,owner))),
    applyPage:(owner,expected,page)=>transaction('readwrite',async(state,_queue,rows)=>
      applyReplica(state,rows,await stateFor(state,owner),expected,page)),
    operation:(owner,id)=>transaction('readonly',(_state,queue)=>result(queue.get([owner,id]))),
    syncOperations:owner=>transaction('readonly',async(_state,queue)=>
      (await Promise.all(['pending','draft','conflict'].map(status=>byStatus(queue,owner,status)))).flat()),
    pending:owner=>transaction('readonly',async(_state,queue)=>
      (await byStatus(queue,owner,'pending')).sort((a,b)=>a.sequence-b.sequence)),
    snapshot:(owner,scope)=>transaction('readonly',async(state,queue,rows)=>{
      const local=await stateFor(state,owner)
      const operations=scope?.totalsOnly?[]:await operationsFor(queue,owner,local,!scope)
      const confirmed=await confirmedReplica(rows,local,operations,scope)
      return {confirmed,operations,tentative:projectStock(confirmed,operations)}
    },scope?.signal),
    draft:(owner,command,replaceId)=>save(owner,command,'draft',replaceId),
    persistDraft:(owner,command,id,newObject)=>transaction('readwrite',async(state,queue)=>{
      const local=await stateFor(state,owner)
      const draftId=id||command.objectId
      const prior=await result(queue.get([owner,draftId]))
      if (id && !prior || prior && (!['draft','conflict'].includes(prior.status) ||
        prior.command.objectId!==command.objectId)) throw Error('Документ уже обработан в другой вкладке.')
      let nextSequence=local.sequence
      if(newObject) {
        const operationId=crypto.randomUUID()
        queue.add({owner,id:operationId,status:'pending',sequence:++nextSequence,
          command:{type:'object',objectId:newObject.id,baseVersion:0,name:newObject.name,id:operationId,deviceId:local.device}})
        command={...command,workObjectId:newObject.id,objectName:'',
          dependsOn:[...new Set([...(command.dependsOn||[]),operationId])]}
      }
      if(prior?.status==='conflict') queue.put({...prior,editCommand:structuredClone(command)})
      else queue.put({owner,id:draftId,status:'draft',sequence:prior?.sequence??++nextSequence,
        command:{...structuredClone(command),id:draftId,deviceId:local.device}})
      if(nextSequence!==local.sequence) state.put({...local,sequence:nextSequence})
      return draftId
    }),
    deleteDraft:(owner,id)=>transaction('readwrite',async(_state,queue)=>{
      const prior=await result(queue.get([owner,id]))
      if (prior?.status==='draft') queue.delete([owner,id])
      else if (prior?.status==='conflict' && prior.editCommand) {
        const {editCommand,...original}=prior
        queue.put(original)
      }
    }),
    enqueue:(owner,command,replaceId)=>save(owner,command,'pending',replaceId),
    acknowledge:(owner,id,receipt)=>transaction('readwrite',async(_state,queue)=>{
      const op=await result(queue.get([owner,id]))
      if (op?.status!=='pending') return
      if (!['synced','conflict'].includes(receipt?.status) ||
          (receipt.status==='synced'&&!/^\d+$/.test(receipt.cursor)) ||
          (receipt.id && receipt.id!==op.command.objectId)) throw Error('Некорректное подтверждение складской операции.')
      queue.put({...op,status:receipt.status,receipt,ackOrder:receipt.status==='synced'?cursorKey(receipt.cursor):undefined})
    }),
  }
}

export async function synchronizeStock(store,owner,rpc) {
  async function pull() {
    let changed=false
    // Release the cloud lock between batches so the older journals and other tabs can progress.
    for(let i=0;i<32;i++) {
      const expected=await store.marker(owner)
      const page=await rpc('sklad_stock_replica',expected)
      const written=await store.applyPage(owner,expected,page)
      const complete=!page.reset&&page.part==null&&expected.part==null&&!page.more
      if(complete) return {changed:changed||written,more:false}
      if(written&&!expected.need_metrics&&!page.reset) changed=true
    }
    return {changed,more:true}
  }
  const received=await pull()
  if(received.more) return received
  const pending=await store.pending(owner)
  let changed=false
  for (const op of pending.slice(0,50)) {
    const answer=await rpc('sklad_stock_mutate',{command:op.command})
    if (answer.status==='waiting') continue
    await store.acknowledge(owner,op.id,answer)
    changed=true
  }
  if(!changed) return received
  const pulled=await pull()
  return {changed:true,more:pulled.more||pending.length>50}
}
