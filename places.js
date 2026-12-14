import { cleanName } from './store.js'

export const kinds = {
  zone: ['Зона', '▱'], rack: ['Стеллаж', '▤'], cabinet: ['Шкаф', '▥'], shelf: ['Полка', '▬'],
  cell: ['Ячейка', '▦'], box: ['Ящик', '▣'], other: ['Прочее', '◇']
}

export const placeActions = {
  'place.create': 'Создание места', 'place.edit': 'Редактирование места', 'place.move': 'Перемещение',
  'place.archive': 'Архивирование', 'place.restore': 'Восстановление', 'place.delete': 'Удаление'
}

export const placeReasons = {
  warehouse: 'Склад недоступен или находится в архиве.',
  destination: 'Склад назначения недоступен или находится в архиве.',
  warehouse_changed: 'Место уже перенесено в другой склад.',
  missing: 'Место удалено или недоступно.', exists: 'Это место уже существует.',
  version: 'Место изменилось на другом устройстве.', parent_version: 'Родитель изменился на другом устройстве.',
  parent: 'Родитель недоступен в этом складе.', parent_archived: 'Вложенность ведёт в архив.',
  predecessor: 'Предыдущее изменение не применилось.', cycle: 'Нельзя вложить место в себя или его потомка.',
  name: 'В этом разделе уже есть место с таким названием.',
  contents: 'Место или его ветвь содержит вложенные элементы либо имущество. Для переноса остатков между складами оформите документ «Перемещение».',
  state: 'Операция недоступна в текущем состоянии места.'
}

export function ancestry(byId, id) {
  const nodes = []
  const seen = new Set()
  for (let key = id; key !== null && key !== undefined;) {
    if (seen.has(key) || !byId.has(key)) return { nodes, valid: false }
    const row = byId.get(key)
    if (row.deleted) return { nodes, valid: false }
    nodes.push(row)
    seen.add(key)
    key = row.parentId
  }
  return { nodes, valid: true }
}

export function placePath(byId, id) {
  return ancestry(byId, id).nodes.reverse().map(row => row.name)
}

export function descendants(rows, id, includeDeleted=false) {
  const children = new Map()
  for (const row of rows) {
    if (row.deleted && !includeDeleted) continue
    if (!children.has(row.parentId)) children.set(row.parentId, [])
    children.get(row.parentId).push(row.id)
  }
  const seen = new Set([id])
  const stack = [id]
  while (stack.length) {
    for (const child of children.get(stack.pop()) || []) {
      if (seen.has(child)) continue
      seen.add(child)
      stack.push(child)
    }
  }
  seen.delete(id)
  return seen
}

export function countDescendants(rows) {
  const childrenLeft = new Map(rows.map(row=>[row.id,0]))
  const parents = new Map(rows.map(row=>[row.id,row.parentId]))
  const totals = new Map(childrenLeft)
  for (const parent of parents.values()) {
    if (childrenLeft.has(parent)) childrenLeft.set(parent,childrenLeft.get(parent)+1)
  }
  const leaves = rows.filter(row=>childrenLeft.get(row.id)===0).map(row=>row.id)
  while (leaves.length) {
    const id = leaves.pop()
    const parent = parents.get(id)
    if (!childrenLeft.has(parent)) continue
    totals.set(parent,totals.get(parent)+totals.get(id)+1)
    const remaining=childrenLeft.get(parent)-1
    childrenLeft.set(parent,remaining)
    if (remaining===0) leaves.push(parent)
  }
  return totals
}

export const placeRevision = node => node.pendingId || String(node.version)
const version = node => String(node?.version || '0')

function problem(rows, op, statuses) {
  const current = rows.get(op.objectId)
  const proposedParent = ['place.create','place.move'].includes(op.type)
  const destination=op.destinationWarehouseId || op.warehouseId
  if (current && current.warehouseId !== op.warehouseId) return 'warehouse_changed'
  if (op.type !== 'place.create' && (!current || current.deleted)) return 'missing'
  if (op.type === 'place.create' && current) return 'exists'
  if (op.predecessor && !['pending','synced'].includes(statuses.get(op.predecessor))) return 'predecessor'
  if (version(current) !== op.baseVersion) return 'version'
  const place = { ...current, ...op.payload }
  const target = proposedParent ? op.parentId : current.parentId
  if (op.type === 'place.delete') {
    if (!current.archived) return 'state'
    if ([...rows.values()].some(row => !row.deleted && row.parentId === current.id)) return 'contents'
    return null
  }
  if ((op.type === 'place.restore' && !current.archived) ||
      (current?.archived && ['place.move','place.archive','place.edit'].includes(op.type))) return 'state'
  if (op.type==='place.move' && ancestry(rows,current.parentId).nodes.some(row=>row.archived)) {
    return 'parent_archived'
  }
  if (target) {
    const parent = rows.get(target)
    if (!parent || parent.deleted || parent.warehouseId !== destination) return 'parent'
    if (proposedParent && (version(parent) !== op.parentVersion ||
        (op.parentOperation && !['pending','synced'].includes(statuses.get(op.parentOperation))))) return 'parent_version'
    const path = ancestry(rows,target)
    if (path.nodes.some(row => row.id === op.objectId)) return 'cycle'
    if (!path.valid || path.nodes.some(row => row.archived)) return 'parent_archived'
  }
  if (['place.create','place.edit','place.move'].includes(op.type) &&
      [...rows.values()].some(row => row.id !== op.objectId && !row.deleted &&
        row.warehouseId === destination && row.parentId === target &&
        row.name.toLocaleLowerCase('ru') === place.name.toLocaleLowerCase('ru'))) return 'name'
  return null
}

export function projectPlaces(confirmed, operations) {
  const rows = new Map(confirmed.map(node=>[node.id,node]))
  const statuses = new Map(operations.map(op=>[op.id,op.status]))
  for (const op of operations) {
    if (op.status !== 'pending') continue
    if (problem(rows,op,statuses)) {
      statuses.set(op.id,'blocked')
      continue
    }
    const current = rows.get(op.objectId)
    const destination=op.destinationWarehouseId || op.warehouseId
    if (op.type==='place.move' && destination!==op.warehouseId) {
      const subtree=descendants([...rows.values()],op.objectId,true)
      subtree.add(op.objectId)
      for (const id of subtree) {
        const row=rows.get(id)
        rows.set(id,{...row,warehouseId:destination,
          parentId:id===op.objectId?op.parentId:row.parentId,
          version:String(BigInt(row.version)+1n),updatedAt:op.createdAt,pendingId:op.id})
      }
      continue
    }
    const patch = {
      'place.archive':{archived:true}, 'place.restore':{archived:false}, 'place.delete':{deleted:true}
    }[op.type]
    rows.set(op.objectId,{
      id:op.objectId, warehouseId:op.warehouseId, createdAt:op.createdAt, archived:false, deleted:false,
      ...current, ...op.payload, ...patch,
      parentId:['place.create','place.move'].includes(op.type) ? op.parentId : current.parentId,
      version:String(BigInt(op.baseVersion)+1n), updatedAt:op.createdAt, pendingId:op.id
    })
  }
  return rows
}

const request = req => new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
})

export async function openPlaces() {
  // Independent IndexedDB keeps the version and queue used by 0.3.0 readable.
  const open = indexedDB.open('moy-sklad-pro-places',1)
  open.onupgradeneeded=()=>{
    for (const name of ['places','queue','state']) open.result.createObjectStore(name,{keyPath:'id'})
  }
  const db=await request(open)
  db.onversionchange=()=>db.close()

  async function tx(mode,work) {
    const transaction=db.transaction(['places','queue','state'],mode)
    const done=new Promise((resolve,reject)=>{
      transaction.oncomplete=resolve
      transaction.onabort=()=>reject(transaction.error||Error('Сохранение отменено.'))
    })
    try {
      const result=await work(...['places','queue','state'].map(name=>transaction.objectStore(name)))
      await done
      return result
    } catch(error) {
      try { transaction.abort() } catch {}
      await done.catch(()=>{})
      throw error
    }
  }

  async function readState(state,userId) {
    const current=await request(state.get('local'))
    if (current?.userId && current.userId !== userId) throw Error('Войдите в исходный аккаунт.')
    return current
  }

  async function rowsAndQueue(places,queue) {
    const [all,operations]=await Promise.all([request(places.getAll()),request(queue.getAll())])
    operations.sort((a,b)=>a.sequence-b.sequence)
    return { rows:projectPlaces(all,operations), operations }
  }

  async function writeRemote(places,place) {
    if (!place || typeof place.id!=='string' || !/^\d+$/.test(place.version)) throw Error('Некорректное место с сервера.')
    const current=await request(places.get(place.id))
    if (!current || BigInt(place.version)>=BigInt(current.version)) places.put(place)
  }

  return {
    syncState:(userId,includeQueue=true)=>tx('readonly',async(_rows,queue,state)=>{
      const local=await readState(state,userId)
      const operations=includeQueue?(await request(queue.getAll()))
        .filter(op=>['pending','conflict'].includes(op.status)).sort((a,b)=>a.sequence-b.sequence):[]
      return {cursor:local?.cursor||'0',operations}
    }),
    snapshot: userId=>tx('readonly',async(places,queue,state)=>{
      const current=await readState(state,userId)
      return {...await rowsAndQueue(places,queue),cursor:current?.cursor||'0'}
    }),
    bind: userId=>tx('readwrite',async(_places,queue,state)=>{
      const current=await readState(state,userId)
      if (!current?.userId) {
        state.put({id:'local',deviceId:crypto.randomUUID(),sequence:0,cursor:'0',...current,userId})
        for (const op of await request(queue.getAll())) queue.put({...op,userId})
      }
    }),
    change: (spec,userId)=>tx('readwrite',async(places,queue,state)=>{
      const current=await readState(state,userId) ||
        {id:'local',deviceId:crypto.randomUUID(),userId:userId||null,sequence:0,cursor:'0'}
      const { rows,operations }=await rowsAndQueue(places,queue)
      const prior=spec.replaceId && operations.find(op=>op.id===spec.replaceId)
      const item=rows.get(spec.id)
      if (spec.replaceId && (prior?.status!=='conflict' || prior.objectId!==spec.id ||
          (spec.type==='place.create' && prior.warehouseId!==spec.warehouseId) || prior.type!==spec.type)) throw Error('Конфликт уже обработан.')
      if (spec.type!=='place.create' && (!item || placeRevision(item)!==spec.revision)) {
        throw Error('Место изменилось. Откройте его снова.')
      }
      let payload={}
      if (['place.create','place.edit'].includes(spec.type)) {
        const { name,kind,description }=spec.fields
        if (!Object.hasOwn(kinds,kind) || description.length>2000) throw Error('Проверьте тип и описание.')
        payload={name:cleanName(name),kind,description:description.trim()}
      }
      const parent=rows.get(spec.parentId)
      if (spec.parentId && spec.parentRevision!==undefined && (!parent || placeRevision(parent)!==spec.parentRevision)) {
        throw Error('Родитель изменился. Выберите место снова.')
      }
      const operation={
        id:crypto.randomUUID(), deviceId:current.deviceId, userId:current.userId, type:spec.type,
        objectId:spec.id||crypto.randomUUID(), warehouseId:spec.warehouseId,
        ...(spec.type==='place.move' ? {destinationWarehouseId:spec.destinationWarehouseId||spec.warehouseId} : {}), parentId:spec.parentId||null,
        parentVersion:parent ? version(parent) : null, parentOperation:parent?.pendingId||null,
        baseVersion:version(item), predecessor:item?.pendingId||null, label:item?.name||payload.name,
        payload, createdAt:new Date().toISOString(), status:'pending', sequence:current.sequence+1
      }
      const reason=problem(rows,operation,new Map(operations.map(op=>[op.id,op.status])))
      if (reason) throw Error(placeReasons[reason])
      queue.add(operation)
      state.put({...current,sequence:operation.sequence})
      if (prior) queue.put({...prior,status:'replaced'})
      return operation.objectId
    }),
    dismiss: (id,userId)=>tx('readwrite',async(_places,queue,state)=>{
      await readState(state,userId)
      const op=await request(queue.get(id))
      if (op?.status==='conflict') queue.put({...op,status:'dismissed'})
    }),
    acknowledge: (userId,id,result)=>tx('readwrite',async(places,queue,state)=>{
      await readState(state,userId)
      const op=await request(queue.get(id))
      if (op?.status!=='pending') return
      const destination=op.destinationWarehouseId||op.warehouseId
      if (!['synced','conflict'].includes(result?.status) ||
          (result.status==='synced' && result.place?.warehouseId!==destination) ||
          (result.place && result.place.id!==op.objectId)) {
        throw Error('Некорректное подтверждение места.')
      }
      if (result.places !== undefined) {
        if (result.status!=='synced' || !Array.isArray(result.places) ||
            !result.places.some(item=>item.id===op.objectId) ||
            result.places.some(item=>item.warehouseId!==destination)) {
          throw Error('Некорректное подтверждение переноса.')
        }
        for (const item of result.places) await writeRemote(places,item)
      } else if (result.place) await writeRemote(places,result.place)
      queue.put({...op,status:result.status,reason:result.reason})
    }),
    apply: (userId,after,changes)=>tx('readwrite',async(places,_queue,state)=>{
      const current=await readState(state,userId)
      if (current?.cursor!==after) return
      let cursor=after
      for (const change of changes) {
        if (!/^\d+$/.test(change.cursor) || BigInt(change.cursor)<=BigInt(cursor)) throw Error('Некорректный журнал мест.')
        if (Array.isArray(change.payload?.places)) {
          if (!change.payload.places.length) throw Error('Пустая запись переноса.')
          for (const item of change.payload.places) await writeRemote(places,item)
        } else await writeRemote(places,change.payload)
        cursor=change.cursor
      }
      state.put({...current,cursor})
    })
  }
}
