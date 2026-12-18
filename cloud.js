import { synchronizeStock } from './stock.js'

const endpoint = 'https://zqawooarfwvssznyagxe.supabase.co'
const publicKey = 'sb_publishable_lvlep0UB_ZSBZk_B9Z1Q0Q_ruTmpagM'
const storageKey = 'moy-sklad-pro-auth-v1'

async function api(path, body, token, signal) {
  const response = await fetch(endpoint + path, {
    method: 'POST',
    headers: {
      apikey: publicKey,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(body),
    signal: signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)
  })
  const data = response.status === 204 ? null : await response.json()
  if (!response.ok) {
    throw Object.assign(Error(data?.msg || data?.message || 'Ошибка сервера'), {
      status: response.status, code: data?.error_code || data?.code
    })
  }
  return data
}
const tokenRequest = (grant, body) => api('/auth/v1/token?grant_type=' + grant, body)
const rpc = (name, body, token, signal) => api('/rest/v1/rpc/' + name, body, token, signal)
function readSession() {
  try { return JSON.parse(localStorage.getItem(storageKey)) } catch { return null }
}
function saveSession(data) {
  const session = {
    id: data.user.id, email: data.user.email, access: data.access_token,
    refresh: data.refresh_token, expires: Date.now() + data.expires_in * 1000
  }
  localStorage.setItem(storageKey, JSON.stringify(session))
  return session
}
function command(operation) {
  const { id, deviceId, type, objectId, payload, baseVersion } = operation
  const original = { id, deviceId, type, objectId, payload, baseVersion }
  return type === 'warehouse.create' ? original : { ...original, predecessor: operation.predecessor }
}

export function connect(store, places, catalog, stock) {
  const events = new EventTarget()
  let status = '', placeStatus = '', catalogStatus = '', stockStatus = '', running = false, stockRequested = false, accountAction = false
  let warehouseStatus='', lastExchange=null, exchangedOwner=null, continuation=false
  const lastFor=id=>{
    try { return Number(localStorage.getItem('sklad-last-exchange:'+id))||null } catch { return null }
  }
  const notify = () => events.dispatchEvent(new Event('change'))
  let localLock=Promise.resolve()
  const lock = work => {
    if(navigator.locks) return navigator.locks.request(storageKey,work)
    const next=localLock.then(work)
    localLock=next.catch(()=>{})
    return next
  }

  async function authenticate(email, password, register) {
    if (accountAction) return
    accountAction = true
    try {
      const message = await lock(async () => {
        if (register) throw Error('Регистрация на тестовом стенде закрыта.')
        const data = await tokenRequest('password', { email, password })
        if (!data?.access_token) return 'Подтвердите адрес по ссылке из письма, затем войдите.'
        await store.bind(data.user.id)
        await places.bind(data.user.id)
        await catalog.bind(data.user.id)
        saveSession(data)
        status = ''
        notify()
        return ''
      })
      return message
    } finally {
      accountAction = false
      void sync()
    }
  }

  async function signOut() {
    accountAction=true
    try { await lock(async () => {
      const session = readSession()
      if (session && navigator.onLine) {
        await api('/auth/v1/logout?scope=local', {}, session.access).catch(() => {})
      }
      localStorage.removeItem(storageKey)
      status = ''
      notify()
    }) } finally { accountAction=false }
  }

  function syncStock() {
    if (running) { stockRequested=true; return }
    void sync()
  }

  async function sync() {
    if (running || accountAction || !navigator.onLine || !readSession()) return
    running = true
    events.dispatchEvent(new Event('progress'))
    try {
      await lock(async () => {
        let session = readSession()
        if (!session || !navigator.onLine) return
        if (session.expires < Date.now() + 60000) {
          try {
            const refreshed=await tokenRequest('refresh_token', { refresh_token: session.refresh })
            if (readSession()?.refresh!==session.refresh) return
            session=saveSession(refreshed)
          } catch (error) {
            if (['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired'].includes(error.code)) {
              if(readSession()?.refresh===session.refresh) localStorage.removeItem(storageKey)
            }
            throw error
          }
        }
        const { id, access } = session
        if(exchangedOwner!==id) {
          exchangedOwner=id
          lastExchange=lastFor(id)
          continuation=false
          warehouseStatus=placeStatus=catalogStatus=stockStatus=''
        }
        continuation=false
        let changed = false
        const previousWarehouseStatus=warehouseStatus
        try {
          const local = await store.syncState(id)
          for (const operation of local.operations.filter(operation => operation.status === 'pending')) {
            const method = operation.type === 'warehouse.create' ? 'sklad_push_warehouse' : 'sklad_mutate_warehouse'
            const result = await rpc(method, { command: command(operation) }, access)
            await store.acknowledge(id, operation.id, result)
            changed = true
            notify()
          }
          // Bound a single run so authentication and other tabs can acquire the lock.
          for (let page = 0; page < 10; page++) {
            const { cursor } = await store.syncState(id,false)
            const changes = await rpc('sklad_pull_warehouses', { after_cursor: cursor }, access)
            if (!Array.isArray(changes)) throw Error('Неизвестный ответ сервера.')
            if (!changes.length) break
            await store.applyChanges(id, cursor, changes)
            changed = true
            if (changes.length < 100) break
            if(page===9) continuation=true
          }
          warehouseStatus=''
        } catch {
          warehouseStatus='Синхронизация складов прервана. Изменения сохранены на устройстве.'
        }
        const previousPlaceStatus = placeStatus
        try {
          await places.bind(id)
          const localPlaces = await places.syncState(id)
          const pendingPlaces=localPlaces.operations.filter(op=>op.status==='pending')
          for (const op of pendingPlaces.slice(0,50)) {
            const {id,deviceId,type,objectId,warehouseId,destinationWarehouseId,parentId,parentVersion,parentOperation,baseVersion,predecessor,payload,createdAt}=op
            const result = await rpc('sklad_mutate_place',{
              command:{id,deviceId,type,objectId,warehouseId,destinationWarehouseId,parentId,parentVersion,parentOperation,baseVersion,predecessor,payload,createdAt}
            },access)
            await places.acknowledge(session.id,op.id,result)
            changed = true
          }
          for (let page=0; page<10; page++) {
            const {cursor}=await places.syncState(id,false)
            const changes=await rpc('sklad_pull_places',{after_cursor:cursor},access)
            if (!Array.isArray(changes)) throw Error('Некорректный журнал мест.')
            if (!changes.length) break
            await places.apply(id,cursor,changes)
            changed=true
            if (changes.length<100) break
            if(page===9) continuation=true
          }
          continuation ||= pendingPlaces.length>50
          placeStatus=''
        } catch(error) {
          placeStatus=(error.status===404 && error.code==='PGRST202')
            ? 'Сервер ещё не принимает места хранения. Изменения сохранены на устройстве.'
            : 'Синхронизация мест прервана. Приложение повторит попытку.'
        }
        const previousCatalogStatus=catalogStatus
        try {
          await catalog.bind(id)
          const localCatalog=await catalog.syncState(id)
          const pendingCatalog=localCatalog.operations.filter(op=>op.status==='pending')
          for (const op of pendingCatalog.slice(0,50)) {
            const {id,deviceId,kind,type,objectId,parentId,parentVersion,parentOperation,baseVersion,predecessor,payload,createdAt,seed}=op
            const result=await rpc('sklad_mutate_catalog',{
              command:{id,deviceId,kind,type,objectId,parentId,parentVersion,parentOperation,baseVersion,predecessor,payload,createdAt,seed}
            },access)
            await catalog.acknowledge(session.id,op.id,result)
            changed=true
          }
          for(let page=0;page<10;page++) {
            const {cursor}=await catalog.syncState(id,false)
            const changes=await rpc('sklad_pull_catalog',{after_cursor:cursor},access)
            if (!Array.isArray(changes)) throw Error('Некорректный журнал каталога.')
            if (!changes.length) break
            await catalog.apply(id,cursor,changes)
            changed=true
            if (changes.length<100) break
            if(page===9) continuation=true
          }
          continuation ||= pendingCatalog.length>50
          catalogStatus=''
        } catch(error) {
          catalogStatus=(error.status===404 && error.code==='PGRST202')
            ? 'Сервер ещё не принимает каталог. Изменения остаются на устройстве.'
            : 'Синхронизация каталога прервана. Приложение повторит попытку.'
        }
        const previousStockStatus=stockStatus
        if (stock && readSession()?.id===id) {
          try {
            const batch=await synchronizeStock(stock,id,(name,request)=>rpc(name,request,access))
            changed ||= batch.changed
            stockRequested ||= batch.more
            continuation ||= batch.more
            stockStatus=''
          } catch {
            stockStatus='Синхронизация учёта прервана. Документы сохранены на устройстве.'
          }
        }
        changed ||= previousStockStatus!==stockStatus
        changed ||= previousCatalogStatus!==catalogStatus
        changed ||= previousPlaceStatus!==placeStatus
        changed ||= previousWarehouseStatus!==warehouseStatus
        const previous = status
        status = [warehouseStatus,placeStatus,catalogStatus,stockStatus].some(Boolean)
          ? 'Обмен завершился с ошибками.' : 'Облако подключено'
        if(continuation && ![warehouseStatus,placeStatus,catalogStatus,stockStatus].some(Boolean)) stockRequested=true
        if(!continuation && status==='Облако подключено') {
          lastExchange=Date.now()
          try { localStorage.setItem('sklad-last-exchange:'+id,String(lastExchange)) } catch {}
        }
        if (changed || previous !== status) notify()
      })
    } catch {
      const previous = status
      status = readSession()
        ? 'Связь с облаком прервана. Приложение повторит попытку.'
        : 'Сессия завершилась. Войдите снова.'
      if (previous !== status) notify()
    } finally {
      running = false
      events.dispatchEvent(new Event('progress'))
      if (stockRequested) { stockRequested=false;void sync() }
    }
  }

  return {
    authenticate, signOut, sync, syncStock, events,
    readJournal:(criteria,marker,pageSize=30,signal)=>rpc('sklad_stock_journal',{criteria,marker,page_size:pageSize},readSession()?.access,signal),
    objectTotals:(ids,detail,after)=>rpc('sklad_stock_object_totals',{object_ids:ids,detail_id:detail,after_item:after},readSession()?.access),
    readDocument:doc_id=>rpc('sklad_stock_document',{doc_id},readSession()?.access),
    inventoryPhoto:async(owner,image)=>{
      const session=readSession()
      if(!session||session.id!==owner||!navigator.onLine)throw Error('Для ИИ требуется интернет и вход.')
      const response=await fetch(endpoint+'/functions/v1/inventory-photo-ai',{method:'POST',headers:{apikey:publicKey,Authorization:'Bearer '+session.access,'Content-Type':'application/json'},body:JSON.stringify({image}),signal:AbortSignal.timeout(60000)})
      const data=await response.json()
      if(!response.ok)throw Object.assign(Error('ИИ недоступен'),{status:response.status})
      return data
    },
    inventoryProduct:async(owner,gtin)=>{
      const session=readSession()
      if(!session||session.id!==owner||!navigator.onLine)throw Error('Для внешнего поиска нужен интернет.')
      return api('/functions/v1/inventory-product-lookup',{gtin},session.access)
    },
    inventoryCode:(owner,action,code,target=null)=>lock(async()=>{
      const session=readSession()
      if(!session||session.id!==owner||!navigator.onLine)throw Error('Для проверки кода требуется интернет и вход в аккаунт.')
      return rpc('sklad_inventory_code',{action,code,target},session.access)
    }),
    session: readSession,
    exchange:()=>{
      const owner=readSession()?.id
      const current=owner&&exchangedOwner===owner
      return {running,continuation:Boolean(current&&continuation),last:current?lastExchange:owner?lastFor(owner):null,
        errors:current?{warehouses:warehouseStatus,places:placeStatus,catalog:catalogStatus,stock:stockStatus}:{},
        connectionError:current && (status.startsWith('Связь')||status.startsWith('Сессия'))?status:''}
    },
    status: () => status,
    placeStatus: () => placeStatus,
    catalogStatus: () => catalogStatus,
    stockStatus: () => stockStatus,
    start() {
      window.addEventListener('storage', event => {
        if (event.key === storageKey) { notify(); void sync() }
      })
      window.addEventListener('online', sync)
      window.addEventListener('focus', sync)
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void sync()
      })
      setInterval(() => { if (!document.hidden) void sync() }, 15000)
      void sync()
    }
  }
}
