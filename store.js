export const dbName = 'moy-sklad-pro-v1'
export const tables = {
  warehouses:'id', locations:'id,parentId', categories:'id', products:'id', product_images:'id,productId',
  stock_movements:'id,productId', stock_balances:'id,productId', issuances:'id', issuance_returns:'id,issuanceId',
  inventory_sessions:'id', inventory_lines:'id,sessionId', pick_lists:'id', pick_list_items:'id,listId',
  sync_queue:'id,status', device_sync_state:'id'
}
export function cleanName(value) {
  const name = value.trim().replace(/\s+/g,' ')
  if (!name || name.length > 120) throw Error('Введите название длиной от 1 до 120 символов.')
  return name
}
export function createWarehouse(name, warehouses, state) {
  name = cleanName(name)
  if (warehouses.some(w => !w.deleted && w.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) throw Error('Склад с таким названием уже существует.')
  const now = new Date().toISOString()
  const device = state || {id:'local',deviceId:crypto.randomUUID(),userId:null,cursor:'0'}
  const warehouse = {id:crypto.randomUUID(),name,code:crypto.randomUUID(),version:0,deleted:false,createdAt:now}
  const operation = {id:crypto.randomUUID(),deviceId:device.deviceId,userId:device.userId,type:'warehouse.create',objectId:warehouse.id,payload:warehouse,createdAt:now,baseVersion:0,status:'pending',attempts:0,lastError:null}
  return {warehouse,operation,device}
}
const operationOrder = (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)
  || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

function project(warehouses, queue) {
  const rows = new Map(warehouses.map(row => [row.id, row]))
  queue.sort(operationOrder)
  const pending = new Set(queue.filter(op => op.status === 'pending').map(op => op.id))
  for (const op of queue) {
    const row = rows.get(op.objectId)
    if (op.type === 'warehouse.create') {
      if (op.status === 'conflict' && (!row || !Number(row.version))) {
        rows.set(op.objectId, { ...op.payload, createConflict: true })
      } else if (op.status === 'pending' && (!row || !Number(row.version))) {
        rows.set(op.objectId, { ...op.payload, pendingId: op.id })
      }
    } else if (op.status === 'pending' && row && !row.deleted && !row.createConflict
        && (row.pendingId || null) === (pending.has(op.predecessor) ? op.predecessor : null)
        && (row.version === 0 ? '1' : String(row.version)) === op.baseVersion) {
      rows.set(row.id, { ...row, ...op.payload, version: String(BigInt(op.baseVersion) + 1n), pendingId: op.id })
    }
  }
  return [...rows.values()]
}

export function warehouseRevision(row) {
  return row.pendingId || String(row.version)
}

const request = req => new Promise((resolve,reject) => {req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
export async function openNative() {
  const req=indexedDB.open(dbName,10)
  req.onupgradeneeded=()=>{
    for(const [name,schema] of Object.entries(tables)){
      const [keyPath,...indexes]=schema.split(',')
      if (req.result.objectStoreNames.contains(name)) continue
      const store=req.result.createObjectStore(name,{keyPath})
      for(const key of indexes) store.createIndex(key,key)
    }
  }
  const db=await request(req)
  db.onversionchange=()=>db.close()
  const stores = ['warehouses', 'sync_queue', 'device_sync_state']
  const inventory = Object.keys(tables).filter(name => !stores.includes(name))
  async function transaction(mode, work, extra = []) {
    const tx = db.transaction([...stores, ...extra], mode)
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error || Error('Сохранение отменено'))
    })
    try {
      const result = await work(...[...stores, ...extra].map(name => tx.objectStore(name)))
      await done
      return result
    } catch (error) {
      try { tx.abort() } catch {}
      await done.catch(() => {})
      throw error
    }
  }
  function checkOwner(device, userId) {
    if (device?.userId && device.userId !== userId) {
      throw Error('Хранилище привязано к другому аккаунту. Войдите в исходный аккаунт.')
    }
  }
  return {
    syncState:(userId,includeQueue=true)=>transaction('readonly',async(_rows,queue,state)=>{
      const local=await request(state.get('local'))
      checkOwner(local,userId)
      const operations=includeQueue?(await request(queue.getAll()))
        .filter(op=>['pending','conflict'].includes(op.status)).sort((a,b)=>a.sequence-b.sequence):[]
      return {cursor:local?.cursor||'0',operations}
    }),
    snapshot: userId => transaction('readonly', async (stock, operations, state) => {
      const device = await request(state.get('local'))
      if (device?.userId && device.userId !== userId) {
        return { warehouses: [], queue: [], locked: true }
      }
      const [warehouses, queue] = await Promise.all([request(stock.getAll()), request(operations.getAll())])
      return { warehouses: project(warehouses, queue), confirmedWarehouses:warehouses.filter(row=>Number(row.version)>0), queue, cursor: device?.cursor || '0' }
    }),
    bind: userId => transaction('readwrite', async (_stock, operations, state) => {
      const device = await request(state.get('local'))
      checkOwner(device, userId)
      if (device?.userId === userId) return
      state.put({ id: 'local', deviceId: crypto.randomUUID(), ...device, userId, cursor: '0' })
      for (const operation of await request(operations.getAll())) {
        operations.put({ ...operation, userId })
      }
    }),
    add: (name, userId) => transaction('readwrite', async (stock, operations, state) => {
      const [all, device, queue] = await Promise.all([request(stock.getAll()), request(state.get('local')), request(operations.getAll())])
      checkOwner(device, userId)
      const data = createWarehouse(name, project(all, queue), device)
      stock.add(data.warehouse)
      const sequence = (data.device.sequence || 0) + 1
      state.put({ ...data.device, sequence })
      operations.add({ ...data.operation, sequence })
    }),
    mutate: (type, warehouseId, revision, fields, userId, conflictId) => transaction('readwrite',
      async (stock, operations, state, ...related) => {
        const [all, queue, device] = await Promise.all([
          request(stock.getAll()), request(operations.getAll()), request(state.get('local'))
        ])
        checkOwner(device, userId)
        const rows = project(all, queue)
        const row = rows.find(item => item.id === warehouseId)
        if (!row || row.deleted || row.createConflict || warehouseRevision(row) !== revision) {
          throw Error('Склад изменился. Откройте его снова и проверьте данные.')
        }
        const old = conflictId && queue.find(op => op.id === conflictId)
        if (conflictId && (old?.status !== 'conflict' || old.objectId !== warehouseId || old.type !== type)) {
          throw Error('Конфликт уже обработан.')
        }
        let payload
        if (type === 'warehouse.edit') {
          const name = cleanName(fields.name)
          const address = fields.address.trim()
          const description = fields.description.trim()
          if (address.length > 300 || description.length > 2000) throw Error('Проверьте длину адреса и описания.')
          if (rows.some(other => other.id !== row.id && !other.deleted &&
              other.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) {
            throw Error('Склад с таким названием уже существует.')
          }
          payload = { name, address, description }
        } else if (type === 'warehouse.archive' && !row.archived) {
          payload = { archived: true }
        } else if (type === 'warehouse.restore' && row.archived) {
          payload = { archived: false }
        } else if (type === 'warehouse.delete' && row.archived) {
          const counts = await Promise.all(related.map(table => request(table.count())))
          if (counts.some(Boolean)) throw Error('Удаление недоступно: в локальной базе есть складские записи.')
          payload = { deleted: true }
        } else {
          throw Error('Операция недоступна для текущего состояния склада.')
        }
        const sequence = (device.sequence || 0) + 1
        operations.add({
          id: crypto.randomUUID(), type, objectId: row.id, deviceId: device.deviceId, userId: device.userId,
          payload, label: row.name, baseVersion: row.version === 0 ? '1' : String(row.version),
          predecessor: row.pendingId || null, sequence, createdAt: new Date().toISOString(), status: 'pending'
        })
        state.put({ ...device, sequence })
        if (old) operations.put({ ...old, status: 'replaced' })
      }, type === 'warehouse.delete' ? inventory : []),
    dismissConflict: (id, userId) => transaction('readwrite', async (stock, operations, state) => {
      checkOwner(await request(state.get('local')), userId)
      const old = await request(operations.get(id))
      if (old?.status !== 'conflict') return
      operations.put({ ...old, status: 'dismissed' })
      if (old.type === 'warehouse.create') {
        const row = await request(stock.get(old.objectId))
        if (row?.version === 0) stock.delete(row.id)
      }
    }),
    renameConflict: (id, name, userId) => transaction('readwrite', async (stock, operations, state) => {
      const [device, old, all] = await Promise.all([
        request(state.get('local')), request(operations.get(id)), request(stock.getAll())
      ])
      checkOwner(device, userId)
      if (old?.status !== 'conflict' || old.type !== 'warehouse.create') throw Error('Конфликт уже обработан.')
      const queue = await request(operations.getAll())
      const { warehouse, operation } = createWarehouse(name, project(all, queue).filter(row => row.id !== old.objectId), device)
      warehouse.id = old.objectId
      warehouse.code = old.payload.code
      warehouse.createdAt = old.payload.createdAt
      stock.put(warehouse)
      operations.put({ ...old, status: 'replaced' })
      const sequence = (device.sequence || 0) + 1
      state.put({ ...device, sequence })
      operations.add({ ...operation, sequence, objectId: warehouse.id })
    }),
    acknowledge: (userId, id, result) => transaction('readwrite', async (stock, operations, state) => {
      checkOwner(await request(state.get('local')), userId)
      const current = await request(operations.get(id))
      if (current?.status !== 'pending') return
      const remote = result.warehouse
      if (!['synced', 'conflict'].includes(result.status) ||
          (remote && (remote.id !== current.objectId || !/^\d+$/.test(remote.version))) ||
          (result.status === 'synced' && !remote)) throw Error('Неизвестный ответ сервера.')
      const existing = await request(stock.get(current.objectId))
      if (remote && (!existing || BigInt(remote.version) >= BigInt(existing.version))) stock.put(remote)
      operations.put({ ...current, status: result.status, reason: result.reason })
    }),
    applyChanges: (userId, after, changes) => transaction('readwrite', async (stock, _operations, state) => {
      const device = await request(state.get('local'))
      checkOwner(device, userId)
      if (device.cursor !== after) return
      let cursor = after
      for (const change of changes) {
        if (!/^\d+$/.test(change.cursor) || BigInt(change.cursor) <= BigInt(cursor) || !change.payload?.id) {
          throw Error('Некорректный журнал синхронизации.')
        }
        const existing = await request(stock.get(change.payload.id))
        if (!existing || BigInt(change.payload.version) >= BigInt(existing.version)) stock.put(change.payload)
        cursor = change.cursor
      }
      state.put({ ...device, cursor })
    })
  }
}
