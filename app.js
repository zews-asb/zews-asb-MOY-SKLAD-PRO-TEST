import {mountInventory} from './inventory.js'
import { indexAssets, mountAssetSearch } from './stock-explorer.js'
import { syncSummary, syncMarkup } from './sync-center.js'
import { ancestry } from './places.js'
import { stockLocations } from './stock-operations.js'
import { stockQuantity, stockDate } from './stock-format.js'
import { homeMarkup, thresholdMarkup, saveThreshold } from './stock-home.js'
import { mountJournal } from './stock-journal.js'
import { createStockView, stockDistribution } from './stock-view.js'
import { createCatalogView } from './catalog-view.js'
import { createPlacesView } from './places-view.js'
import { warehouseRevision } from './store.js'
import { appVersion } from './version.js'

const escapeHtml = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const actions = {
  'warehouse.create': 'Создание склада', 'warehouse.edit': 'Изменение склада',
  'warehouse.archive': 'Архивирование', 'warehouse.restore': 'Восстановление', 'warehouse.delete': 'Удаление'
}
const reasons = {
  name: 'Название уже занято.', version: 'На другом устройстве уже изменили склад.',
  predecessor: 'Предыдущее изменение не применилось.', state: 'Состояние склада изменилось.',
  contents: 'Сервер не подтвердил, что склад пуст.', missing: 'Склад удалён или недоступен.'
}
const tabs={
  Главная:'M3 11l9-8 9 8v9h-6v-6H9v6H3z',
  Склады:'M3 9l9-5 9 5v11H3z M7 20v-8h10v8 M7 16h10',
  Остатки:'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10',
  Журнал:'M6 4h13v16H6z M3 8h5 M3 12h5 M3 16h5 M11 9h5 M11 13h5',
  Ещё:'M5 11h2v2H5z M11 11h2v2h-2z M17 11h2v2h-2z'
}
const time = stockDate
// Mobile document forms use one scrolling surface. Only hide the fixed navigation
// while a stock editor text field really has a reduced visual viewport.
export function bindStockViewport(root) {
  const viewport=window.visualViewport
  let fullHeight=0, previousWidth=0, frame=0, settleTimer=0
  const compact=window.matchMedia('(max-width:650px), (pointer:coarse) and (hover:none)')
  const field=()=>{
    const active=document.activeElement
    return active&&root.contains(active)&&active.closest('.stock-document')&&
      active.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=number]')?active:null
  }
  const reveal=()=>{
    const active=field()
    if(!active||!compact.matches||!root.hasAttribute('data-stock-keyboard')) return
    const top=(viewport?.offsetTop||0)+12
    const bottom=(viewport?.offsetTop||0)+(viewport?.height||innerHeight)-12
    const rect=active.getBoundingClientRect()
    // Safari can pan the visual viewport without changing the layout viewport.
    // Correct only an obscured active control, never recenter on every keypress.
    const delta=rect.bottom>bottom?rect.bottom-bottom:rect.top<top?rect.top-top:0
    if(Math.abs(delta)>2) window.scrollBy({top:delta,behavior:'instant'})
  }
  const update=()=>{
    const height=viewport?.height||innerHeight, width=innerWidth
    const layoutHeight=Math.max(innerHeight,document.documentElement.clientHeight)
    const editing=Boolean(field())
    if(width!==previousWidth||!editing) {
      fullHeight=Math.max(layoutHeight,height)
      previousWidth=width
    } else fullHeight=Math.max(fullHeight,layoutHeight,height)
    root.style.setProperty('--visible-height',height+'px')
    const keyboard=compact.matches&&editing&&(viewport?.scale||1)<=1.05&&fullHeight-height>=120
    root.toggleAttribute('data-stock-keyboard',keyboard)
    clearTimeout(settleTimer)
    if(keyboard) settleTimer=setTimeout(reveal,160)
  }
  const afterFocus=()=>{
    cancelAnimationFrame(frame)
    frame=requestAnimationFrame(update)
  }
  update()
  viewport?.addEventListener('resize',update)
  window.addEventListener('resize',update)
  root.addEventListener('focusin',update)
  root.addEventListener('focusout',afterFocus)
  return ()=>{
    clearTimeout(settleTimer)
    cancelAnimationFrame(frame)
    viewport?.removeEventListener('resize',update)
    window.removeEventListener('resize',update)
    root.removeEventListener('focusin',update)
    root.removeEventListener('focusout',afterFocus)
    root.removeAttribute('data-stock-keyboard')
  }
}
export function mount(root,store,cloud,places,catalog,stock){
  let page='Главная', stamp=0, stopped=false, editor, placeView, placeWarehouse, releaseInventory, inventoryScan
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('sklad-change'):null
  let searchFilters={query:'',status:'',warehouse:'',category:''}, searchIndex=null, searchView
  let attention='', journalOptions={}, journalRefresh=false, releaseJournal
  const syncStatus=owner=>syncSummary(owner,store,places,catalog,stock,cloud)
  const heading={Главная:'Главная',Склады:'Мои склады',Очередь:'Очередь изменений',Каталог:'Каталог',Учёт:'Складской учёт'}
  root.innerHTML='<header><div class="brand"><span class="logo">▤</span> Мой склад <small>PRO</small></div><div><button id="cloud-center" type="button" aria-label="Центр синхронизации">☁</button> <button id="theme">Сменить тему</button></div></header><nav class="bottom-nav" aria-label="Главная навигация"></nav><aside id="account"></aside><aside id="catalog-conflicts" hidden></aside><main><p role="alert"></p><button type="button" class="app-back" data-app-back hidden>‹ Назад</button><section></section></main>'
  const nav=root.querySelector('nav'),section=root.querySelector('section'),err=root.querySelector('[role=alert]')
  nav.innerHTML=Object.entries(tabs).map(([name,path])=>'<button type="button" data-page="'+name+'">'+
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg><span>'+name+'</span></button>').join('')
  const back=root.querySelector('[data-app-back]')
  const visited=new Map()
  let entry=crypto.randomUUID()
  const topRoute=route=>Object.hasOwn(tabs,route)?route:['Учёт','Поиск'].includes(route)?'Остатки':route==='Очередь'?'Склады':'Ещё'
  if(Object.hasOwn(tabs,history.state?.skladTab)) page=history.state.skladTab==='Остатки'?'Учёт':history.state.skladTab
  history.replaceState({...history.state,skladEntry:entry,skladTab:topRoute(page)},'')
  const releaseViewport=bindStockViewport(root)
  let referencesOwner
  const references=new Map()
  const operationState=ops=>ops.map(op=>[op.id,op.status])
  async function reference(owner,name,source,full) {
    const current=await source.syncState(owner)
    if(!full) return current
    if(referencesOwner!==owner) {references.clear();referencesOwner=owner}
    const key=JSON.stringify([current.cursor,operationState(current.operations)])
    const previous=references.get(name)
    if(previous?.key===key) return {...current,rows:await previous.rows}
    const rows=source.snapshot(owner).then(snapshot=>snapshot.rows)
    const pending={key,rows}
    references.set(name,pending)
    try {return {...current,rows:await rows}}
    catch(error) {
      if(references.get(name)===pending) references.delete(name)
      throw error
    }
  }
  async function stockSources(owner,existing=null,home=false) {
    const [stocks,catalogData,placeData]=await Promise.all([existing||store.snapshot(owner),
      reference(owner,'catalog',catalog,!home||attention==='low'),reference(owner,'places',places,!home)])
    return {warehouses:stocks.warehouses,items:catalogData.rows||new Map(),places:placeData.rows,
      revisions:[catalogData.cursor,placeData.cursor,operationState(catalogData.operations),operationState(placeData.operations)],
      confirmedWarehouses:stocks.confirmedWarehouses||[],legacy:[...stocks.queue,...catalogData.operations,...placeData.operations]}
  }
  const stockView=createStockView(section,stock,stockSources,cloud,(document,fixed)=>{
    navigate('Журнал',Boolean(document||fixed),()=>{if(document||fixed) journalOptions={initialDoc:document,fixed}})
  },mountInstanceHistory,item=>navigate('Каталог',false,()=>catalogView.openItem(item)))
  function optionsForJournal(owner,snapshot,sources,extra={}) {
    return {stock,cloud,owner,snapshot,sources,...extra,
      onEdit:(kind,data,op)=>{
        navigate('Учёт',false,()=>stockView.editDocument(op?(op.editCommand||op.command):data,op?.id))
      },
      onClose:()=>{
        journalRefresh=true
        navigate('Журнал')
      },
      onConflict:(area,operation)=>{
        if(area==='catalog') {catalogView.showQueue();navigate('Каталог')}
        else if(area==='warehouses') navigate('Очередь')
        else if(operation?.warehouseId) {
          navigate('Склады',false,()=>openWarehouse(operation.warehouseId,null,'queue'))
        } else navigate('Склады')
      }}
  }
  async function mountHistory(host,owner,item) {
    if(!owner) {host.textContent='Войдите для просмотра истории.';return}
    try {
      const [snapshot,sources]=await Promise.all([stock.snapshot(owner,{view:'journal',item}),stockSources(owner)])
      if(host.isConnected&&owner===cloud.session()?.id) mountJournal(host,optionsForJournal(owner,snapshot,sources,{fixed:{item}}))
    } catch { if(host.isConnected) host.textContent='История недоступна на этом устройстве.' }
  }
  async function mountInstanceHistory(host,owner,item,instance) {
    try {
      const [snapshot,sources]=await Promise.all([stock.snapshot(owner,{view:'journal',item}),stockSources(owner)])
      if(host.isConnected&&owner===cloud.session()?.id)
        mountJournal(host,optionsForJournal(owner,snapshot,sources,{fixed:{item,instance,order:'date_desc'},preview:true}))
    } catch { if(host.isConnected) host.textContent='История недоступна на этом устройстве.' }
  }
  async function loadDistribution(owner,itemId,limit) {
    if (!owner || !stock) return ''
    const [snapshot,sources]=await Promise.all([stock.snapshot(owner,{view:'item',item:itemId}),stockSources(owner)])
    return stockDistribution(snapshot,sources.warehouses,sources.places,itemId,sources.items.get(itemId)?.details.unit,limit)+thresholdMarkup(snapshot,itemId)
  }
  const catalogView=createCatalogView(section,catalog,cloud,()=>{
    channel?.postMessage('update')
    void renderCatalogConflicts()
  },loadDistribution,(operation,options)=>{
    navigate('Учёт',false,()=>stockView.openOperation(operation,options))
  },mountHistory,async(owner,item,value,remove)=>{
    await saveThreshold(stock,owner,item,value,remove)
    cloud.syncStock()
  },(type,id,place)=>{
    if(type==='employee') return navigate('Учёт',false,()=>stockView.showEmployee(id))
    navigate('Склады',false,()=>openWarehouse(id,place))
  })
  const conflictNotice=root.querySelector('#catalog-conflicts')
  conflictNotice.innerHTML='<span role="status"></span> <button type="button">Открыть очередь каталога</button>'
  const conflictText=conflictNotice.querySelector('span')
  let conflictStamp=0
  async function renderCatalogConflicts() {
    const turn=++conflictStamp
    const owner=cloud.session()?.id
    const {operations}=await (owner?catalog.syncState(owner):Promise.resolve({operations:[]})).catch(()=>({operations:[]}))
    if (stopped || turn!==conflictStamp || cloud.session()?.id!==owner) return
    const count=operations.filter(op=>op.status==='conflict').length
    conflictNotice.hidden=count===0
    conflictText.textContent=count?'Каталог: есть отклонённые изменения ('+count+'). Они сохранены на устройстве.':''
  }
  conflictNotice.querySelector('button').onclick=()=>{
    const editing=editor || placeView?.isEditing() || (page==='Каталог' && catalogView.isEditing())
    if (editing && !window.confirm('Закрыть несохранённую форму и открыть очередь?')) return
    navigate('Каталог',false,()=>catalogView.showQueue())
  }
  const account = root.querySelector('#account')
  account.innerHTML = `<details><summary>Аккаунт и синхронизация</summary>
    <p role="status" id="cloud-status"></p>
    <form id="signin">
      <p>При первом входе склады на устройстве будут привязаны к этому аккаунту.</p>
      <label for="email">Электронная почта</label>
      <input id="email" type="email" autocomplete="email" name="email" required>
      <label for="password">Пароль</label>
      <input id="password" type="password" autocomplete="current-password" name="password" required minlength="6">
      <div class="row"><button class="primary">Войти</button></div>
    </form>
    <div id="signed-in" hidden><p id="account-email"></p><button id="sync-now">Синхронизировать</button> <button id="sign-out">Выйти</button></div>
    <p id="auth-result" aria-live="polite"></p></details>`
  const signin = account.querySelector('#signin')
  const authResult = account.querySelector('#auth-result')
  const signout = account.querySelector('#sign-out')
  function renderAccount() {
    const session = cloud.session()
    const exchange=cloud.exchange()
    cloudButton.title=!session?'Войдите для синхронизации':!navigator.onLine?'Без интернета':
      exchange.running?'Выполняется синхронизация':cloud.status()||'Подключение к облаку'
    cloudButton.dataset.state=!navigator.onLine?'offline':exchange.running?'busy':
      exchange.connectionError||Object.values(exchange.errors).some(Boolean)?'error':'ready'
    signin.hidden = Boolean(session)
    account.querySelector('#signed-in').hidden = !session
    account.querySelector('#account-email').textContent = session?.email || ''
    account.querySelector('#cloud-status').textContent = !navigator.onLine
      ? 'Без интернета. Изменения сохраняются на устройстве.'
      : session ? cloud.status() || 'Подключение к облаку…' : cloud.status() || 'Войдите для синхронизации.'
  }
  signin.onsubmit = async event => {
    event.preventDefault()
    const buttons = [...signin.querySelectorAll('button')]
    buttons.forEach(button => button.disabled = true)
    authResult.textContent = ''
    try {
      authResult.textContent = await cloud.authenticate(signin.elements.email.value.trim(),
        signin.elements.password.value, event.submitter?.name === 'register')
      signin.elements.password.value = ''
    } catch (error) {
      authResult.textContent = error.code === 'invalid_credentials' ? 'Проверьте почту и пароль.' :
        error.code === 'email_not_confirmed' ? 'Подтвердите адрес по ссылке из письма.' : error.message
    } finally {
      buttons.forEach(button => button.disabled = false)
    }
  }
  const cloudButton=root.querySelector('#cloud-center')
  cloudButton.onclick=()=>navigate('Синхронизация')
  account.querySelector('#sync-now').onclick=cloud.sync
  signout.onclick = async () => {
    signout.disabled = true
    authResult.textContent = ''
    try {
      await stockView.settleDraft()
      const owner=cloud.session()?.id
      const summary=await syncStatus(owner)
      if(owner!==cloud.session()?.id) return
      if((summary.pending||summary.conflicts||summary.drafts||summary.errors.size) &&
        !window.confirm('На устройстве есть черновики, неподтверждённые операции или ошибки обмена. Данные останутся в этом аккаунте. Выйти?')) return
      await cloud.signOut()
    }
    catch (error) { authResult.textContent = error.message }
    finally { signout.disabled = false }
  }
  function leavePlaces() {
    placeView?.close()
    placeView=undefined
    placeWarehouse=undefined
  }
  function openWarehouse(id,place,mode) {
    const actions={
      snapshot:async(owner,warehouse)=>(await Promise.all([stock.snapshot(owner,{view:'warehouse-tree',warehouse}),catalog.snapshot(owner)])),
      search:warehouse=>navigate('Поиск',false,()=>{searchFilters.warehouse=warehouse}),
      receipt:(warehouseId,placeId)=>navigate('Учёт',false,()=>stockView.openOperation('receipt',{warehouseId,placeId})),
      item:id=>navigate('Каталог',false,()=>catalogView.openItem(id)),
      instance:(item,id)=>navigate('Учёт',false,()=>stockView.showPassport(item,id))
    }
    placeWarehouse=id
    placeView=createPlacesView(section,places,cloud,()=>{leavePlaces();void render()},
      ()=>channel?.postMessage('update'),(destination,id,mode)=>{
        placeWarehouse=destination
        placeView?.reset(id,mode)
        void render()
      },actions)
    if(place!==undefined||mode) placeView.reset(place||null,mode,place==='')
  }
  let visibleOwner = cloud.session()?.id
  document.documentElement.dataset.theme=localStorage.getItem('sklad-theme')||'light'
  function theme(){const next=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=next;localStorage.setItem('sklad-theme',next)}
  root.querySelector('#theme').onclick=theme
  async function render(){
    const ticket=++stamp
    try{
      for (const button of nav.querySelectorAll('button[data-page]')) button.setAttribute('aria-current', button.dataset.page===topRoute(page)?'page':'false')
      root.dataset.home=String(page==='Главная')
      back.hidden=page==='Главная'||!history.state?.skladBack
      if(page==='Инвентаризация') {
        if(releaseInventory)return
        const owner=cloud.session()?.id
        if(!owner){section.innerHTML='<h1>Умная инвентаризация</h1><p>Войдите в аккаунт.</p>';return}
        const data=await catalog.snapshot(owner)
        if(stopped||ticket!==stamp||owner!==cloud.session()?.id)return
        releaseInventory=mountInventory(section,data.rows,(row,location)=>navigate('Учёт',false,()=>stockView.openOperation('receipt',{itemId:row.id,individual:row.details.accounting==='individual',...location})),()=>navigate('Каталог'),{
          request:(action,code,target)=>cloud.inventoryCode(owner,action,code,target),
          refreshRows:async()=> (await catalog.snapshot(owner)).rows,
          onNew:proposal=>navigate('Каталог',false,()=>catalogView.openNew(proposal)),
          productLookup:gtin=>cloud.inventoryProduct(owner,gtin),
          photoLookup:image=>cloud.inventoryPhoto(owner,image),
          remember:value=>{inventoryScan=value},
          initial:inventoryScan,
          locations:async row=>{
            const [snapshot,sources]=await Promise.all([stock.snapshot(owner,{view:'item',item:row.id}),stockSources(owner)])
            return (stockLocations(snapshot).get(row.id)||[]).map(({from,quantity})=>({
              ...from,warehouse:sources.warehouses.find(w=>w.id===from.warehouseId)?.name||'Склад недоступен',
              place:from.placeId&&from.placeId!=='none'?ancestry(sources.places,from.placeId).nodes.reverse().map(p=>p.name).join(' / ')||'Место недоступно':'Не размещено',
              quantity:stockQuantity(quantity,row.details.unit)
            }))
          }
        })
        return
      }
      if(page==='Поиск') {
        const owner=cloud.session()?.id
        if(!owner) {section.innerHTML='<h1>Найти имущество</h1><p>Войдите для поиска имущества.</p>';return}
        const [sources,marker,operations,warehouses]=await Promise.all([
          stockSources(owner),stock.marker(owner),stock.syncOperations(owner),store.syncState(owner)])
        if(stopped||ticket!==stamp||owner!==cloud.session()?.id)return
        const revision=JSON.stringify([owner,marker,sources.revisions,warehouses.cursor,operationState(warehouses.operations),
          operationState(operations.filter(op=>op.status==='pending'))])
        if(searchIndex?.revision!==revision) {
          const snapshot=await stock.snapshot(owner,{view:'asset-search'})
          if(stopped||ticket!==stamp||owner!==cloud.session()?.id)return
          searchIndex={revision,index:indexAssets(snapshot,sources)}
        }
        const ready=Boolean(marker.epoch_id&&!marker.need_metrics&&cloud.exchange().last)
        if(searchView?.output.isConnected) {
          searchView.update(searchIndex.index,sources,ready)
          return
        }
        searchView=mountAssetSearch(section,searchIndex.index,sources,searchFilters,ready,row=>{
          if(row.instance) navigate('Учёт',false,()=>stockView.showPassport(row.item,row.instance))
          else navigate('Каталог',false,()=>catalogView.openItem(row.item))
        })
        return
      }
      if (page==='Синхронизация') {
        const owner=cloud.session()?.id
        const summary=await syncStatus(owner)
        if(stopped||ticket!==stamp||owner!==cloud.session()?.id) return
        section.innerHTML=syncMarkup(summary,owner)
        section.onclick=event=>{
          const button=event.target.closest('button')
          if(button?.hasAttribute('data-run-sync')) {void cloud.sync();return}
          const area=button?.dataset.syncArea
          const operation=summary.groups[area]?.conflicts.find(op=>op.id===button.dataset.syncOp)
          if(!operation||owner!==cloud.session()?.id) return
          if(area==='documents'&&operation.command.kind!=='reverse') {
            stockView.editDocument(operation.editCommand||operation.command,operation.id)
            navigate('Учёт')
          } else if(area==='documents') {
            journalOptions={fixed:{status:'conflict'}}
            navigate('Журнал',true)
          } else if(area==='employees'||area==='objects') {
            stockView.show(area)
            navigate('Учёт')
          } else if(area==='catalog'&&operation.command?.type==='threshold') {
            catalogView.openItem(operation.command.itemId)
            navigate('Каталог')
          } else optionsForJournal(owner,null,null).onConflict(area,operation)
        }
        return
      }
      const {warehouses,queue,locked,confirmedWarehouses}=await store.snapshot(cloud.session()?.id)
      if(stopped||ticket!==stamp)return
      const list=warehouses.filter(w=>!w.deleted && !w.archived).sort((a,b)=>a.name.localeCompare(b.name,'ru'))
      if (page==='Ещё') {
        section.innerHTML='<h1>Ещё</h1><div class="stock-attention">'+[
          ['employees','Сотрудники'],['objects','Объекты'],['loans','Выданное имущество']]
          .map(([id,label])=>'<button data-more-stock="'+id+'">'+label+'</button>').join('')+
          '<button data-more-action="inventory">Умная инвентаризация</button><button data-more-action="catalog">Каталог имущества</button><button data-more-action="theme">Настройки темы</button><button data-more-action="sync">Синхронизация</button>'+
          '<button data-more-action="warehouse-queue">Очередь складов</button></div>'+
          '<p class="app-version">Версия '+appVersion+'</p>'
        section.onclick=event=>{
          const button=event.target.closest('button')
          if(button?.dataset.moreStock) navigate('Учёт',false,()=>stockView.show(button.dataset.moreStock))
          if(button?.dataset.moreAction==='inventory') navigate('Инвентаризация')
          if(button?.dataset.moreAction==='catalog') navigate('Каталог')
          if(button?.dataset.moreAction==='theme') theme()
          if(button?.dataset.moreAction==='sync') navigate('Синхронизация')
          if(button?.dataset.moreAction==='warehouse-queue') navigate('Очередь')
        }
        return
      }
      if (page==='Главная'||page==='Журнал') {
        const owner=cloud.session()?.id
        if(page==='Журнал'&&!owner) {
          section.innerHTML='<h1>Журнал</h1><p>Войдите, чтобы просмотреть документы.</p>'
          return
        }
        const [snapshot,sources]=owner&&!locked?await Promise.all([stock.snapshot(owner,{view:page==='Главная'?'home':'journal'}),stockSources(owner,{warehouses,queue,confirmedWarehouses},page==='Главная')]):
          [null,{warehouses,confirmedWarehouses:[],items:new Map(),places:new Map(),legacy:queue}]
        if(stopped||ticket!==stamp||owner!==cloud.session()?.id) return
        if(page==='Журнал') {
          if(!snapshot) {section.innerHTML='<h1>Журнал</h1><p>Откройте исходный аккаунт устройства.</p>';return}
          releaseJournal?.()
          section.innerHTML='<h1>Журнал операций</h1><div data-journal></div>'
          section.onclick=null
          const extra=journalOptions
          journalOptions={fixed:extra.fixed||{}}
          releaseJournal=mountJournal(section.querySelector('[data-journal]'),optionsForJournal(owner,snapshot,sources,extra))
          return
        }
        const operations=[...sources.legacy,...(snapshot?.operations||[])]
        section.innerHTML=homeMarkup(snapshot,sources,operations.filter(op=>op.status==='pending').length,
          operations.filter(op=>op.status==='conflict').length,attention)
        section.onclick=event=>{
          const button=event.target.closest('button')
          if(button?.hasAttribute('data-home-inventory')) return navigate('Инвентаризация')
          if(button?.dataset.homeOp) return navigate('Учёт',false,()=>stockView.openOperation(button.dataset.homeOp,{}))
          if(button?.hasAttribute('data-home-search')) return navigate('Поиск',false,()=>{searchFilters.warehouse=''})
          if(button?.dataset.lowItem) return navigate('Каталог',false,()=>catalogView.openItem(button.dataset.lowItem))
          const target=button?.dataset.attention
          if(target==='low') {attention=attention==='low'?'':'low';return render()}
          if(target==='unplaced') return navigate('Учёт',false,()=>stockView.show('balances','none'))
          if(target==='overdue') return navigate('Учёт',false,()=>stockView.show('loans','overdue'))
          if(target==='conflicts') return navigate('Синхронизация')
          if(target==='drafts') return navigate('Журнал',true,()=>{journalOptions={fixed:{status:'draft'}}})
        }
        return
      }
      if (page==='Учёт') { err.textContent=''; return await stockView.render() }
      if (page==='Каталог' && !locked) {
        err.textContent=''
        return await catalogView.render()
      }
      if (placeView && !locked) {
        const warehouse=warehouses.find(row=>row.id===placeWarehouse && !row.deleted && !row.createConflict)
        if (warehouse) return await placeView.render(warehouse,warehouses)
        leavePlaces()
      }
      const pending=queue.filter(o=>o.status==='pending')
      const form='<form><label for="warehouse">Название склада</label><div class="row"><input id="warehouse" name="name" required maxlength="120" placeholder="Например, мастерская"><button class="primary">Создать склад</button></div></form>'
      const details = row => [row.address, row.description].filter(Boolean)
        .map(value => '<p class="warehouse-text">'+escapeHtml(value)+'</p>').join('')
      const records = rows => rows.map(w => {
        const buttons = w.createConflict ? '<p>Проверьте конфликт в очереди.</p>' :
          '<div class="warehouse-actions"><button data-action="places">Места хранения</button><button data-action="edit">Редактировать</button>'+
          (w.archived ? '<button data-action="restore">Восстановить</button><button data-action="delete">Удалить пустой склад</button>' :
            '<button data-action="archive">Архивировать</button>')+'</div>'
        return '<article data-id="'+escapeHtml(w.id)+'"><div><b>'+escapeHtml(w.name)+'</b>'+
          details(w)+buttons+'</div><span>Создан '+time(w.createdAt)+'</span></article>'
      }).join('')
      const editForm = editor ? `<form data-edit><h2>Редактирование склада</h2>
        <label for="edit-name">Название склада</label>
        <input id="edit-name" name="name" required maxlength="120" value="${escapeHtml(editor.fields.name)}">
        <label for="edit-address">Адрес</label>
        <input id="edit-address" name="address" maxlength="300" value="${escapeHtml(editor.fields.address || '')}">
        <label for="edit-description">Описание</label>
        <textarea id="edit-description" name="description" maxlength="2000">${escapeHtml(editor.fields.description || '')}</textarea>
        <div class="row"><button class="primary">Сохранить изменения</button><button type="button" data-cancel>Отмена</button></div>
      </form>` : ''
      const statuses = { pending: 'Ожидает отправки', synced: 'Синхронизировано',
        conflict: 'Конфликт', replaced: 'Создана новая команда', dismissed: 'Оставлено в истории' }
      const log = [...queue].reverse().map(o => {
        let resolution = ''
        if (page === 'Очередь' && o.status === 'conflict') {
          const row = warehouses.find(w => w.id === o.objectId && !w.deleted)
          resolution = '<p>'+escapeHtml(reasons[o.reason] || 'Совпадение на сервере')+'</p>'
          if (o.type === 'warehouse.create') {
            resolution += '<form data-conflict="'+escapeHtml(o.id)+'"><label>Новое название<input name="name" maxlength="120" required></label><button>Отправить под новым названием</button></form>'
          } else if (o.type === 'warehouse.edit' && row && !row.createConflict) {
            resolution += '<p>Текущая версия: '+escapeHtml(row.name)+'</p>'+details(row)+
              '<button data-review="'+escapeHtml(o.id)+'">Проверить и применить правку</button>'
          }
          resolution += '<button data-dismiss="'+escapeHtml(o.id)+'">Оставить в истории</button>'
        }
        return '<article><div><b>'+actions[o.type]+'</b><p>'+escapeHtml(o.payload.name || o.label)+'</p>'+
          (o.type === 'warehouse.edit' && o.status === 'conflict' ? details(o.payload) : '')+resolution+
          '</div><span>'+time(o.createdAt)+'<br>'+escapeHtml(statuses[o.status] || o.status)+'</span></article>'
      })
      section.innerHTML='<div class="eyebrow">'+(navigator.onLine?'Локальная база':'Работа офлайн')+'</div><h1>'+heading[page]+'</h1>'+
        (locked ? '<p>Войдите в исходный аккаунт, чтобы открыть склады на этом устройстве.</p>' :
          editor ? editForm : page==='Обзор' ? '<div class="metrics"><div><label>Склады</label><strong>'+list.length+
            '</strong></div><div><label>Ожидают отправки</label><strong>'+pending.length+
            '</strong></div></div><h2>Новый склад</h2>'+form+'<h2>Последние изменения</h2>'+
            (log.slice(0,3).join('')||'<p>После создания склада здесь появится первая запись.</p>') :
          page==='Склады' ? form+'<h2>Все склады</h2>'+
            (records(list)||'<p>Пока нет активных складов.</p>')+'<h2>Архив</h2>'+
            (records(warehouses.filter(w => w.archived && !w.deleted)) || '<p>Архив пуст.</p>') :
          (log.join('')||'<p>Очередь пуста.</p>'))
      for (const f of section.querySelectorAll('form')) {
        f.onsubmit = async e => {
          e.preventDefault()
          const btn = f.querySelector('button')
          btn.disabled = true
          err.textContent = ''
          try {
            const userId = cloud.session()?.id
            if (f.dataset.conflict) await store.renameConflict(f.dataset.conflict, f.elements.name.value, userId)
            else if (f.hasAttribute('data-edit')) {
              const fields = Object.fromEntries(new FormData(f))
              await store.mutate('warehouse.edit', editor.id, editor.revision, fields, userId, editor.conflictId)
              editor = undefined
            } else await store.add(f.elements.name.value, userId)
            channel?.postMessage('update')
            await render()
            void cloud.sync()
          } catch (ex) { err.textContent = ex.message; btn.disabled = false }
        }
      }
      function openEditor(row, conflict) {
        editor = { id: row.id, revision: warehouseRevision(row), fields: conflict?.payload || row, conflictId: conflict?.id }
        void render().then(() => section.querySelector('#edit-name')?.focus())
      }
      section.onclick = async event => {
        const button = event.target.closest('button')
        if (!button) return
        if (button.hasAttribute('data-cancel')) {
          editor = undefined
          err.textContent = ''
          return render()
        }
        const action = button.dataset.action
        const conflict = queue.find(op => op.id === button.dataset.review)
        const id = conflict?.objectId || button.closest('[data-id]')?.dataset.id
        const row = warehouses.find(item => item.id === id)
        if (action==='places' && row) {openWarehouse(row.id);return render()}
        if ((action === 'edit' || conflict) && row) return openEditor(row, conflict)
        if (!action && !button.dataset.dismiss) return
        if (action === 'delete' && !window.confirm('Удалить пустой склад «'+row.name+'»? Склад исчезнет на всех устройствах.')) return
        button.disabled = true
        err.textContent = ''
        try {
          const userId = cloud.session()?.id
          if (button.dataset.dismiss) await store.dismissConflict(button.dataset.dismiss, userId)
          else {
            if (action==='archive' || action==='delete') {
              const {rows,operations}=await places.snapshot(userId)
              if (operations.some(op=>op.status==='pending' && [op.warehouseId,op.destinationWarehouseId].includes(id))) {
                throw Error('Дождитесь синхронизации команд мест для этого склада.')
              }
              if (action==='delete' && [...rows.values()].some(place=>place.warehouseId===id && !place.deleted)) {
                throw Error('В складе есть места хранения. Удаление недоступно.')
              }
            }
            await store.mutate('warehouse.'+action,id,warehouseRevision(row),null,userId)
          }
          channel?.postMessage('update')
          await render()
          void cloud.sync()
        } catch (error) {
          err.textContent = error.message
          button.disabled = false
        }
      }
    }catch(e){err.textContent='Не удалось открыть локальную базу. '+e.message}
  }
  function viewState() {
    return {page,attention,journalOptions,searchFilters:{...searchFilters},stock:page==='Учёт'?stockView.navigationState():null,
      places:placeView,warehouse:placeWarehouse,scroll:window.scrollY}
  }
  function changePage(next,keepJournal=false) {
    if(page==='Инвентаризация'&&next!=='Инвентаризация'){releaseInventory?.();releaseInventory=null}
    if(page==='Журнал'&&next!=='Журнал') {releaseJournal?.();releaseJournal=null}
    if(page==='Каталог'&&next!=='Каталог') catalogView.suspend()
    if(page==='Учёт'&&next!=='Учёт') stockView.suspend()
    if(next==='Журнал'&&!keepJournal) journalOptions={}
    leavePlaces()
    section.onclick=null
    section.oninput=null
    searchView=null
    page=next;editor=undefined;err.textContent=''
  }
  function navigate(next,keepJournal=false,prepare) {
    if(next===page && !prepare) {void render();return}
    visited.set(entry,viewState())
    if(visited.size>50) visited.delete(visited.keys().next().value)
    entry=crypto.randomUUID()
    history.pushState({skladEntry:entry,skladTab:topRoute(next),skladBack:true},'')
    changePage(next,keepJournal)
    prepare?.()
    window.scrollTo(0,0)
    void render()
  }
  function restore(event) {
    visited.set(entry,viewState())
    if(!event.state?.skladEntry) return
    entry=event.state.skladEntry
    const saved=visited.get(entry)
    const tab=event.state.skladTab
    changePage(saved?.page||(Object.hasOwn(tabs,tab)?tab==='Остатки'?'Учёт':tab:'Главная'))
    if(saved) {
      attention=saved.attention
      journalOptions=saved.journalOptions
      searchFilters=saved.searchFilters
      if(saved.stock) stockView.restoreNavigation(saved.stock)
      placeView=saved.places
      placeWarehouse=saved.warehouse
    } else if(page==='Учёт') stockView.showBalances()
    void render().then(()=>window.scrollTo(0,saved?.scroll||0))
  }
  back.onclick=()=>history.back()
  window.addEventListener('popstate',restore)
  nav.onclick=e=>{
    const next=e.target.closest('button')?.dataset.page
    if(next==='Остатки') {
      if(page==='Учёт'&&stockView.navigationState().screen==='balances') return
      navigate('Учёт',false,stockView.showBalances)
    } else if(next) navigate(next)
  }
  function refresh() {
    renderAccount()
    void renderCatalogConflicts()
    const owner = cloud.session()?.id
    const ownerChanged = visibleOwner !== owner
    visibleOwner = owner
    if (ownerChanged) {
      releaseInventory?.();releaseInventory=null;inventoryScan=null
      visited.clear()
      references.clear();referencesOwner=owner
      searchIndex=null;searchFilters={query:'',status:'',warehouse:'',category:''}
      conflictNotice.hidden=true
      releaseJournal?.();releaseJournal=null
      attention='';journalOptions={};journalRefresh=false
      stockView.reset()
      catalogView.close()
      leavePlaces()
      editor = undefined
      section.replaceChildren()
    }
    if(page==='Инвентаризация') {if(ownerChanged||!releaseInventory)void render();return}
    if(page==='Поиск') {void render();return}
    if(page==='Синхронизация') {void render();return}
    if (page==='Журнал'&&!ownerChanged) {
      if(journalRefresh) {journalRefresh=false;void render()}
      return
    }
    if (page==='Учёт') {
      if (!stockView.isEditing() && !document.activeElement?.matches('[data-filter=query], [data-employee-search], [data-loan-filter=instance]') || ownerChanged) void render()
      return
    }
    if (page==='Каталог') {
      if (!catalogView.isEditing() && !catalogView.isHistory() && !document.activeElement?.matches('#cat-search, [data-threshold]') || ownerChanged) void render()
      return
    }
    if (placeView) {
      if (!placeView.isEditing() && document.activeElement?.id!=='place-search') void render()
      return
    }
    if (ownerChanged || (!editor && ![...section.querySelectorAll('input')].some(input => input.value))) void render()
  }
  const progress=()=>{renderAccount();if(page==='Синхронизация') void render()}
  cloud.events.addEventListener('progress',progress)
  cloud.events.addEventListener('change', refresh)
  if(channel)channel.onmessage=refresh
  window.addEventListener('online',refresh);window.addEventListener('offline',refresh)
  refresh()
  return ()=>{stopped=true;releaseInventory?.();releaseJournal?.();stockView.reset();catalogView.close();leavePlaces();cloud.events.removeEventListener('change',refresh);cloud.events.removeEventListener('progress',progress);channel?.close();window.removeEventListener('online',refresh);window.removeEventListener('offline',refresh);
    window.removeEventListener('popstate',restore);releaseViewport()}
}
