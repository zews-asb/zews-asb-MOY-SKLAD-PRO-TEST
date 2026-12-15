import { searchTerms } from './stock-format.js'
import { cleanName } from './store.js'
import { ancestry } from './places.js'

export const suggested = ['Электрика','КИПиА и автоматика','Инструменты','Оборудование','Крепёж',
  'Расходные материалы','Запасные части','Прочее']
const starterCategories=suggested.map((name,index)=>({
  name,id:'b6140e2f-217a-4e53-8fd7-'+String(index+1).padStart(12,'0')
}))
export const accounting = {consumable:'Расходный',unit:'Штучный',individual:'Индивидуальный'}
export const fields = {manufacturer:'Производитель',model:'Модель',article:'Артикул',description:'Описание',unit:'Единица измерения'}
export const catalogActions = {'catalog.create':'Создание','catalog.edit':'Изменение',
  'catalog.archive':'Архивирование','catalog.restore':'Восстановление','catalog.delete':'Удаление'}
export const catalogReasons = {
  exists:'Запись с таким идентификатором уже есть.', missing:'Запись удалена или недоступна.',
  version:'Запись изменилась на другом устройстве.', predecessor:'Предыдущая команда не применилась.',
  state:'Операция недоступна для текущего состояния.', contents:'В записи есть вложенные элементы или связи.',
  parent:'Категория недоступна.', parent_version:'Категория изменилась на другом устройстве.',
  cycle:'Нельзя переместить категорию в себя или в её потомка.',
  parent_archived:'Категория или её предок находится в архиве.',
  duplicate_item:'Такая карточка уже есть в каталоге. Измените отличительный параметр или откройте существующую карточку.',
  category_name:'На этом уровне уже есть категория с таким названием.'
}

const norm = value => String(value || '').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru')
const version = row => String(row?.version || '0')
export const revision = row => row.pendingId || version(row)

function matchesRevision(row,expected,operations) {
  if (!row) return false
  if (revision(row)===expected) return true
  if (row.pendingId) return false
  // An acknowledgement can replace the pending ID while a control is still visible.
  const acknowledged=operations.find(op=>op.id===expected && op.objectId===row.id && op.status==='synced')
  return Boolean(acknowledged && BigInt(acknowledged.baseVersion)+1n===BigInt(row.version))
}

// Keep the whitespace set in sync with sklad_private.catalog_identity_text.
const identitySpace = /[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g
const identityText = value => String(value ?? '').replace(identitySpace,' ').replace(/^ | $/g,'').toLowerCase()

export function itemIdentity({name,details={}}) {
  const attributes=(details.attributes||[]).map(attribute=>[attribute.name,attribute.value,attribute.unit].map(identityText))
    .filter(attribute=>attribute.some(Boolean)).map(attribute=>JSON.stringify(attribute)).sort()
  return JSON.stringify([name,details.manufacturer,details.model,details.article,details.accounting,details.unit]
    .map(identityText).concat([attributes]))
}

export function exactDuplicate(rows,proposal) {
  const key=itemIdentity(proposal)
  return [...rows.values()].find(row=>row.kind==='item' && !row.deleted && row.id!==proposal.id && itemIdentity(row)===key)
}

export function duplicates(rows,proposal) {
  const name=norm(proposal.name)
  const details=proposal.details||{}
  const maker=norm(details.manufacturer), model=norm(details.model), article=norm(details.article)
  return [...rows.values()].filter(row=>{
    if (row.kind!=='item' || row.deleted || row.id===proposal.id) return false
    const known=row.details||{}
    const sameMaker=norm(known.manufacturer)===maker
    return (name && norm(row.name)===name) ||
      (article && norm(known.article)===article && (!maker || sameMaker || !known.manufacturer)) ||
      (maker && model && sameMaker && norm(known.model)===model)
  })
}

// Soft similarity depends only on the four matching fields, not technical
 // attributes or description. Exact duplicate validation is independent.
export function similarForEdit(rows,proposal,original) {
  const key=({name,details={}})=>[name,details.manufacturer,details.model,details.article].map(norm)
  if (original && key(original).every((value,i)=>value===key(proposal)[i])) return []
  return duplicates(rows,proposal)
}

const searchFields=new WeakMap()
function fieldsForSearch(entry) {
  let fields=searchFields.get(entry)
  if(!fields) {
    const {manufacturer,model,article}=entry.details
    fields=[entry.name,manufacturer,model,article].filter(Boolean).map(value=>searchTerms(value).join(' '))
    searchFields.set(entry,fields)
  }
  return fields
}

export function catalogItems(rows,{query='',category='',mode='',status='active',sort='name'}={}) {
  const terms=searchTerms(query)
  return [...rows.values()].filter(entry=>{
    if (entry.kind!=='item' || entry.deleted || (mode&&mode!==entry.details.accounting) ||
        (category==='none'&&entry.parentId)) return false
    const fields=fieldsForSearch(entry)
    if(!terms.every(term=>fields.some(field=>field.includes(term)))) return false
    const path=ancestry(rows,entry.id)
    const archived=path.nodes.some(row=>row.archived)
    if (!path.valid || (status!=='all' && archived!==(status==='archive'))) return false
    return !category||category==='none'||path.nodes.some(row=>row.id===category)
  }).sort((a,b)=> (sort==='changed' ? b.updatedAt.localeCompare(a.updatedAt) : sort==='maker'
    ? (a.details.manufacturer||'').localeCompare(b.details.manufacturer||'','ru') : 0)
    || a.name.localeCompare(b.name,'ru'))
}

function validateDetails(values) {
  const result={}
  for (const field of Object.keys(fields)) {
    const value=String(values[field]||'').trim()
    const limit=field==='description'?2000:field==='unit'?60:120
    if (value.length>limit || (field==='unit' && !value)) throw Error('Проверьте поле «'+fields[field]+'».')
    result[field]=value
  }
  if (!Object.hasOwn(accounting,values.accounting)) throw Error('Выберите вид учёта.')
  result.accounting=values.accounting
  if (values.attributes.length>80) throw Error('Можно добавить до 80 характеристик на карточку.')
  result.attributes=values.attributes.map(({name,value,unit})=>({name:name.trim(),value:value.trim(),unit:unit.trim()}))
    .filter(attribute=>attribute.name||attribute.value||attribute.unit)
  if (result.attributes.some(a=>!a.name || !a.value || a.name.length>120 || a.value.length>300 || a.unit.length>60)) {
    throw Error('Проверьте названия, значения и единицы характеристик.')
  }
  return result
}

function conflict(rows,op,statuses) {
  const row=rows.get(op.objectId)
  const create=op.type==='catalog.create'
  const edit=op.type==='catalog.edit'
  const dependency=id=>!id || ['pending','synced'].includes(statuses.get(id))
  if (create ? row : (!row || row.deleted || row.kind!==op.kind)) return create?'exists':'missing'
  if (!dependency(op.predecessor)) return 'predecessor'
  if (version(row)!==op.baseVersion) return 'version'
  if ((row?.archived && [ 'catalog.edit','catalog.archive'].includes(op.type)) ||
      (!row?.archived && [ 'catalog.restore','catalog.delete'].includes(op.type))) return 'state'
  if (op.type==='catalog.delete') {
    return [...rows.values()].some(child=>child.parentId===row.id && !child.deleted)?'contents':null
  }
  const parentId=create||edit?op.parentId:row.parentId
  if (edit && row.parentId!==parentId && ancestry(rows,row.parentId).nodes.some(parent=>parent.archived)) {
    return 'parent_archived'
  }
  if (parentId) {
    const parent=rows.get(parentId)
    if (!parent || parent.deleted || parent.kind!=='category') return 'parent'
    if ((create||edit) && (version(parent)!==op.parentVersion || !dependency(op.parentOperation))) return 'parent_version'
    const path=ancestry(rows,parentId)
    if (path.nodes.some(item=>item.id===op.objectId)) return 'cycle'
    if (!path.valid || path.nodes.some(item=>item.archived)) return 'parent_archived'
  }
  if ((create||edit) && op.kind==='category' && [...rows.values()].some(item=>item.id!==op.objectId &&
      !item.deleted && item.kind==='category' && item.parentId===parentId && norm(item.name)===norm(op.payload.name))) {
    return 'category_name'
  }
  return null
}

export function projectCatalog(confirmed,operations) {
  const rows=new Map(confirmed.map(row=>[row.id,row]))
  const statuses=new Map(operations.map(op=>[op.id,op.status]))
  for (const op of operations) {
    if (op.status!=='pending') continue
    // A server copy of the same starter can arrive before our receipt.
    if (op.seed && rows.has(op.objectId)) continue
    if (conflict(rows,op,statuses)) { statuses.set(op.id,'blocked'); continue }
    const current=rows.get(op.objectId)
    const patch={
      'catalog.archive':{archived:true},'catalog.restore':{archived:false},'catalog.delete':{deleted:true}
    }[op.type]
    rows.set(op.objectId,{
      id:op.objectId,kind:op.kind,createdAt:op.createdAt,archived:false,deleted:false,
      ...current,...op.payload,...patch,
      parentId:['catalog.create','catalog.edit'].includes(op.type)?op.parentId:current.parentId,
      version:String(BigInt(op.baseVersion)+1n),updatedAt:op.createdAt,pendingId:op.id
    })
  }
  return rows
}

const request=req=>new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
})

export async function openCatalog() {
  const open=indexedDB.open('moy-sklad-pro-catalog',1)
  const stores=['entries','queue','state']
  open.onupgradeneeded=()=>stores.forEach(name=>open.result.createObjectStore(name,{keyPath:'id'}))
  const db=await request(open)
  db.onversionchange=()=>db.close()
  async function tx(mode,work) {
    const transaction=db.transaction(stores,mode)
    const done=new Promise((resolve,reject)=>{
      transaction.oncomplete=resolve
      transaction.onabort=()=>reject(transaction.error||Error('Сохранение отменено.'))
    })
    try {
      const result=await work(...stores.map(name=>transaction.objectStore(name)))
      await done
      return result
    } catch(error) {
      try { transaction.abort() } catch {}
      await done.catch(()=>{})
      throw error
    }
  }
  async function stateFor(state,userId) {
    const local=await request(state.get('local'))
    if (local?.userId && local.userId!==userId) throw Error('Войдите в исходный аккаунт.')
    return local
  }
  const initial=userId=>({id:'local',deviceId:crypto.randomUUID(),sequence:0,cursor:'0',userId:userId||null})
  async function contents(entries,queue) {
    const [all,operations]=await Promise.all([request(entries.getAll()),request(queue.getAll())])
    operations.sort((a,b)=>a.sequence-b.sequence)
    return {rows:projectCatalog(all,operations),operations}
  }
  async function put(entries,row) {
    if (typeof row?.id!=='string' || !['category','item'].includes(row.kind) || !/^\d+$/.test(row.version)) {
      throw Error('Некорректная запись каталога.')
    }
    const previous=await request(entries.get(row.id))
    if (!previous || BigInt(row.version)>=BigInt(previous.version)) entries.put(row)
  }
  function enqueue(queue,state,local,spec,data) {
    const {rows,operations}=data
    const previous=spec.replaceId && operations.find(op=>op.id===spec.replaceId)
    if (spec.replaceId && (previous?.status!=='conflict' || previous.objectId!==spec.id ||
        previous.kind!==spec.kind || previous.type!==spec.type)) throw Error('Конфликт уже обработан.')
    const row=rows.get(spec.id)
    if (spec.type!=='catalog.create' && !matchesRevision(row,spec.revision,operations)) {
      throw Error('Запись изменилась. Откройте её снова.')
    }
    const parent=rows.get(spec.parentId)
    if (spec.parentId && spec.parentRevision!==undefined && !matchesRevision(parent,spec.parentRevision,operations)) {
      throw Error('Категория изменилась. Выберите её снова.')
    }
    const payload=['catalog.create','catalog.edit'].includes(spec.type)?{
      name:cleanName(spec.fields.name),
      details:spec.kind==='item'?validateDetails(spec.fields):{}
    }:{}
    const op={
      id:crypto.randomUUID(),deviceId:local.deviceId,userId:local.userId,kind:spec.kind,type:spec.type,
      objectId:spec.id||crypto.randomUUID(),parentId:spec.parentId||null,parentVersion:parent?version(parent):null,
      parentOperation:parent?.pendingId||null,baseVersion:version(row),predecessor:row?.pendingId||null,
      label:row?.name||payload.name,payload,...(spec.seed?{seed:true}:{}),createdAt:new Date().toISOString(),status:'pending',sequence:local.sequence+1
    }
    if (op.kind==='item' && ['catalog.create','catalog.edit'].includes(op.type) &&
        exactDuplicate(rows,{id:op.objectId,...payload})) {
      throw Object.assign(Error(catalogReasons.duplicate_item),{code:'duplicate_item'})
    }
    const problem=conflict(rows,op,new Map(operations.map(entry=>[entry.id,entry.status])))
    if (problem) throw Error(catalogReasons[problem])
    local.sequence=op.sequence
    queue.add(op)
    state.put(local)
    if (previous) queue.put({...previous,status:'replaced'})
    return op.objectId
  }
  return {
    syncState:(userId,includeQueue=true)=>tx('readonly',async(_rows,queue,state)=>{
      const local=await stateFor(state,userId)
      const operations=includeQueue?(await request(queue.getAll()))
        .filter(op=>['pending','conflict'].includes(op.status)).sort((a,b)=>a.sequence-b.sequence):[]
      return {cursor:local?.cursor||'0',operations}
    }),
    snapshot:userId=>tx('readonly',async(entries,queue,state)=>{
      const local=await stateFor(state,userId)
      return {...await contents(entries,queue),cursor:local?.cursor||'0'}
    }),
    bind:userId=>tx('readwrite',async(_entries,queue,state)=>{
      const local=await stateFor(state,userId)
      if (!local?.userId) {
        state.put({...initial(userId),...local,userId})
        for(const op of await request(queue.getAll())) queue.put({...op,userId})
      }
    }),
    change:(spec,userId)=>tx('readwrite',async(entries,queue,state)=>{
      const local=await stateFor(state,userId)||initial(userId)
      return enqueue(queue,state,local,spec,await contents(entries,queue))
    }),
    seed:userId=>tx('readwrite',async(entries,queue,state)=>{
      const local=await stateFor(state,userId)||initial(userId)
      const data=await contents(entries,queue)
      const names=new Set([...data.rows.values()].filter(row=>!row.deleted&&!row.parentId&&row.kind==='category').map(row=>norm(row.name)))
      for (const {id,name} of starterCategories) {
        if (!data.rows.has(id) && !names.has(norm(name))) {
          enqueue(queue,state,local,{id,type:'catalog.create',kind:'category',fields:{name},seed:true},data)
        }
      }
    }),
    dismiss:(id,userId)=>tx('readwrite',async(_entries,queue,state)=>{
      await stateFor(state,userId)
      const op=await request(queue.get(id))
      if (op?.status==='conflict') queue.put({...op,status:'dismissed'})
    }),
    acknowledge:(userId,id,result)=>tx('readwrite',async(entries,queue,state)=>{
      await stateFor(state,userId)
      const op=await request(queue.get(id))
      if (op?.status!=='pending') return
      if (!['synced','conflict'].includes(result?.status) || (result.status==='synced'&&!result.entry) ||
          (result.entry&&result.entry.id!==op.objectId)) throw Error('Некорректное подтверждение каталога.')
      if (result.entry) await put(entries,result.entry)
      queue.put({...op,status:result.status,reason:result.reason,duplicateId:result.duplicateId})
    }),
    apply:(userId,after,changes)=>tx('readwrite',async(entries,_queue,state)=>{
      const local=await stateFor(state,userId)
      if (local?.cursor!==after) return
      let cursor=after
      for(const change of changes) {
        if (!/^\d+$/.test(change.cursor)||BigInt(change.cursor)<=BigInt(cursor)) throw Error('Некорректный журнал каталога.')
        await put(entries,change.payload)
        cursor=change.cursor
      }
      state.put({...local,cursor})
    })
  }
}
