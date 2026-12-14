import { ancestry } from './places.js'
import { normalizeSearch, searchTerms, stockQuantity, inventoryLabel, summary, rubles } from './stock-format.js'
import { employeeRecords } from './stock-custody.js'
import { projecting } from './stock-replica.js'

const h=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))
const stash=(map,key,value)=>{
  if(!map.has(key)) map.set(key,[])
  map.get(key).push(value)
}
const names=nodes=>nodes.slice().reverse().map(node=>node.name)
export const placeLabel=(places,id)=>id?(names(ancestry(places,id).nodes).join(' / ')||'Место хранения'):'Не размещено'

export function indexAssets(snapshot,{items,places,warehouses}) {
  const people=employeeRecords(snapshot)
  const loans=new Map((snapshot.confirmed?.loans||[]).map(loan=>[loan.id,loan.employee_id]))
  const instances=new Map((snapshot.confirmed?.instances||[]).map(row=>[row.id,row]))
  for(const op of snapshot.operations) if(op.command.type==='document'&&projecting(op,snapshot.confirmed?.cursor)) {
    for(const line of op.command.lines) {
      if(op.command.kind==='issue') loans.set(line.loanId||line.id,op.command.employeeId)
      if(op.command.kind==='receipt'&&line.instanceId&&!instances.has(line.instanceId)) {
        instances.set(line.instanceId,{id:line.instanceId,item_id:line.itemId,
          inventory_no:line.instance?.inventoryNo,serial_no:line.instance?.serialNo})
      }
    }
  }
  const warehousesById=new Map(warehouses.map(row=>[row.id,row.name]))
  const paths=new Map()
  const at=new Map(),assets=new Map()
  for(const row of instances.values()) stash(assets,row.item_id,row)
  const confirmed= new Map((snapshot.confirmed?.balances||[]).map(row=>
    [JSON.stringify([row.item_id,row.instance_id||null,row.warehouse_id||null,row.place_id||null,row.loan_id||null]),row.quantity]))
  for(const [key,projected] of snapshot.tentative.balances) {
    const [item,instance,warehouse,place,loan]=JSON.parse(key)
    const actual=confirmed.get(key)||'0'
    if(projected<=0n&&!/[1-9]/.test(actual)) continue
    const employee=people.get(loans.get(loan))?.name||''
    if(!paths.has(place)) paths.set(place,placeLabel(places,place))
    const path=warehouse?paths.get(place):''
    const location=warehouse?[warehousesById.get(warehouse),path].filter(Boolean).join(' / '):employee||'На руках'
    stash(at,item,{instance,warehouse,loan,employee,path,location,actual,projected,status:loan?'held':'stock'})
  }
  const indexed=[]
  for(const item of items.values()) {
    if(item.deleted||item.kind!=='item') continue
    const details=item.details
    const categories=ancestry(items,item.parentId).nodes
    const categoryIds=categories.map(row=>row.id)
    const base=normalizeSearch([item.name,details.manufacturer,details.model,details.article,...names(categories),
      ...(details.attributes||[]).flatMap(({name,value,unit})=>[name,value,unit])].filter(Boolean).join(' '))
    const positions=at.get(item.id)||[]
    const present=new Set(positions.map(row=>row.instance))
    const absent=(assets.get(item.id)||[]).filter(row=>!present.has(row.id)).map(row=>row.id)
    const missing=instance=>({status:'absent',instance,actual:'0',projected:0n,location:'Нет в наличии'})
    for(const pos of [...positions,...absent.map(missing),...(!positions.length&&!absent.length?[missing(null)]:[])]) {
      const asset=instances.get(pos.instance)
      const context=normalizeSearch([asset?.inventory_no,asset?.serial_no,pos.location].filter(Boolean).join(' '))
      indexed.push({...pos,item:item.id,name:item.name,unit:details.unit,inventory:asset?.inventory_no,
        categories:categoryIds,text:base+' '+context})
    }
  }
  return indexed
}

export function searchAssets(index,{query='',status='',warehouse='',category=''},limit=60) {
  const terms=searchTerms(query)
  const rows=[]
  let total=0
  for(const row of index) {
    if((status&&row.status!==status)||(warehouse&&row.warehouse!==warehouse)||
      (category==='none'?row.categories.length:category&&!row.categories.includes(category))||
      !terms.every(term=>row.text.includes(term))) continue
    if(rows.length<limit) rows.push(row)
    total++
  }
  return {rows,total}
}

export function mountAssetSearch(host,index,{items,warehouses},filters,ready,onOpen) {
  const options=(values,current)=>values.map(([value,label])=>
    '<option value="'+h(value)+'"'+(value===current?' selected':'')+'>'+h(label)+'</option>').join('')
  const field=(name,label,values)=>'<label>'+label+'<select name="'+name+'">'+options(values,filters[name])+'</select></label>'
  const categories=items=>[['','Все категории'],['none','Без категории'],...[...items.values()]
    .filter(row=>row.kind==='category'&&!row.deleted).map(row=>[row.id,row.name])]
  const warehousesList=warehouses=>[['','Все склады'],...warehouses.filter(row=>!row.deleted).map(row=>[row.id,row.name])]
  host.innerHTML='<h1>Найти имущество</h1><p role="status" data-search-incomplete'+(ready?' hidden':'')+
    '>Начальная синхронизация не завершена. Результаты могут быть неполными.</p>'+
    '<p data-search-connectivity'+(navigator.onLine?' hidden':'')+'>Без интернета · данные на устройстве</p>'+
    '<div class="explorer-filters"><label>Запрос<input name="query" type="search" value="'+h(filters.query)+'" placeholder="Например, Кабель 3×1,5"></label>'+
    field('status','Наличие',[['','Всё имущество'],['stock','В наличии'],['held','На руках'],['absent','Нет в наличии']])+
    field('warehouse','Склад',warehousesList(warehouses))+
    field('category','Категория',categories(items))+
    '<button data-search-reset>Сбросить фильтры</button></div><p data-search-total role="status"></p><div data-search-results></div>'
  const output=host.querySelector('[data-search-results]')
  let limit=60, timer, visible=[], signature
  function draw() {
    const result=searchAssets(index,filters,limit)
    visible=result.rows
    host.querySelector('[data-search-total]').textContent='Найдено позиций: '+result.total
    output.innerHTML=visible.map((row,i)=>'<article class="place-details"><button class="explorer-card" data-found="'+i+'"><b>'+h(row.name)+'</b>'+
      (row.instance?'<span>Инвентарный № '+h(inventoryLabel(row.inventory))+'</span>':'')+
      '<span>'+h(row.status==='stock'?'На складе':row.status==='held'?'На руках':'Нет в наличии')+' · '+h(stockQuantity(row.actual,row.unit))+'</span>'+
      '<span>'+h(row.location)+'</span>'+
      (stockQuantity(row.actual)!==stockQuantity(row.projected)?'<span>Предварительно: '+h(stockQuantity(row.projected,row.unit))+'</span>':'')+
      '</button></article>').join('')+(result.total>limit?'<button data-search-more>Показать ещё</button>':!result.total?'<p>Имущество не найдено.</p>':'')
  }
  host.oninput=event=>{
    const {name,value}=event.target
    if(!Object.hasOwn(filters,name)) return
    filters[name]=value;limit=60
    const key=[searchTerms(filters.query).sort().join(' '),filters.status,filters.warehouse,filters.category].join('|')
    if(key===signature) return
    signature=key
    clearTimeout(timer)
    timer=setTimeout(()=>{if(output.isConnected) draw()},name==='query'?20:0)
  }
  host.onclick=event=>{
    const button=event.target.closest('button')
    if(!button) return
    if(button.hasAttribute('data-found')) {const row=visible[Number(button.dataset.found)];if(row) onOpen(row)}
    if(button.hasAttribute('data-search-more')) {limit+=60;draw()}
    if(button.hasAttribute('data-search-reset')) {
      for(const field of host.querySelectorAll('input,select')) field.value=filters[field.name]=''
      limit=60;signature=undefined;clearTimeout(timer);draw()
    }
  }
  draw()
  return {output,update(next,sources,ready){
    host.querySelector('[data-search-incomplete]').hidden=ready
    host.querySelector('[data-search-connectivity]').hidden=navigator.onLine
    if(next===index) return
    clearTimeout(timer)
    index=next
    host.querySelector('select[name=warehouse]').innerHTML=options(warehousesList(sources.warehouses),filters.warehouse)
    host.querySelector('select[name=category]').innerHTML=options(categories(sources.items),filters.category)
    draw()
  }}
}

export function warehouseTree(places,balances) {
  const direct=new Map(), children=new Map(), branches=new Map(), parents=new Map()
  const zero=()=>({count:0,value:0n,incomplete:false})
  const add=(a,b)=>{a.count+=b.count;a.value+=b.value;a.incomplete ||= b.incomplete}
  for(const row of balances) if(row.warehouse_id&&/[1-9]/.test(row.quantity)) stash(direct,row.place_id||'',row)
  for(const place of places.values()) {
    const parent=places.has(place.parentId)?place.parentId:''
    parents.set(place.id,parent)
    stash(children,parent,place)
  }
  for(const [key,list] of direct) {
    const amount=summary(list)
    branches.set(key,{count:list.length,value:amount.value,incomplete:amount.incomplete})
  }
  const remaining=new Map([...parents.keys()].map(id=>[id,children.get(id)?.length||0]))
  const leaves=[...remaining.keys()].filter(id=>!remaining.get(id))
  for(let i=0;i<leaves.length;i++) {
    const id=leaves[i],parent=parents.get(id)
    if(!branches.has(id)) branches.set(id,zero())
    if(!branches.has(parent)) branches.set(parent,zero())
    add(branches.get(parent),branches.get(id))
    if(parent) {
      remaining.set(parent,remaining.get(parent)-1)
      if(!remaining.get(parent)) leaves.push(parent)
    }
  }
  return {direct,children,branches,parents}
}

export function branchLabel(total) {
  return total?total.count+' поз. · '+rubles(total.value)+(total.incomplete?' · оценка неполная':''):'0 поз.'
}
