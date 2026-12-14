import { branchLabel, warehouseTree } from './stock-explorer.js'
import { stockDate, stockQuantity, summary, searchTerms, matchesTerms } from './stock-format.js'
import { ancestry, countDescendants, descendants, kinds, placeActions, placePath, placeReasons, placeRevision } from './places.js'

const h = text => String(text ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const date = stockDate
const icon = kind => '<span class="place-icon" aria-hidden="true">'+h(kinds[kind]?.[1] || '◇')+'</span>'
const byName = (a,b) => a.name.localeCompare(b.name,'ru')

export function createPlacesView(section,places,cloud,onBack,onChange,onWarehouse,inventory) {
  let selected=null, mode='browse', draft=null, query='', message='', renderId=0

  const expanded=new Set()
  let restored=false, rememberSelection=false, unplaced=false, nested=false, hideEmpty=false, treeLimit=60, itemLimit=60, cachedInventory
  async function render(warehouse,warehouses,reuse=false) {
    const ticket=++renderId
    const redraw=()=>render(warehouse,warehouses,true)
    try {
      const userId=cloud.session()?.id
      const localKey=userId?'sklad-last-place:'+userId+':'+warehouse.id:null
      if(!restored&&localKey) {
        try {
          const previous=localStorage.getItem(localKey)
          unplaced=previous==='unplaced'
          selected=unplaced?null:previous
        } catch {}
        restored=true
      }
      const [placeData,goods]=await Promise.all([places.snapshot(userId),
        !inventory||!userId?null:reuse&&cachedInventory?.warehouse===warehouse.id&&cachedInventory.owner===userId?
          cachedInventory.goods:inventory.snapshot(userId,warehouse.id).catch(()=>null)])
      if(ticket!==renderId||userId!==cloud.session()?.id) return
      cachedInventory={warehouse:warehouse.id,owner:userId,goods}
      const {rows:all,operations}=placeData
      const rows=new Map([...all].filter(([,item])=>item.warehouseId===warehouse.id && !item.deleted))
      const queue=operations.filter(op=>op.warehouseId===warehouse.id ||
        op.destinationWarehouseId===warehouse.id || rows.has(op.objectId))
      const activeWarehouses=warehouses.filter(w=>!w.deleted && !w.archived && !w.createConflict).sort(byName)
      const current=rows.get(selected)
      const trail=ancestry(rows,current?.id).nodes.reverse()
      if (!current) selected=null
      const isArchived = node => ancestry(rows,node?.id).nodes.some(row=>row.archived)
      const fullPath = id => [warehouses.find(w=>w.id===all.get(id)?.warehouseId)?.name||warehouse.name,
        ...placePath(all,id)].join(' / ')
      const liveRows = [...rows.values()]
      const counts=countDescendants(liveRows)
      const pending=queue.filter(op=>op.status==='pending').length
      const conflicts=queue.filter(op=>op.status==='conflict').length
      const crumb='<nav class="place-crumbs" aria-label="Путь к месту"><button data-open="">'+h(warehouse.name)+
        '</button>'+trail.map((node,index)=>'<span aria-hidden="true">/</span><button data-open="'+h(node.id)+'"'+
        (index===trail.length-1?' aria-current="location"':'')+'>'+h(node.name)+'</button>').join('')+'</nav>'

      const stock=goods?.[0]
      const items=goods?.[1].rows||new Map()
      const confirmed=stock?.confirmed?.balances?.filter(row=>row.warehouse_id===warehouse.id)||[]
      const tree=warehouseTree(rows,confirmed)
      const quantities=new Map(confirmed.map(row=>[JSON.stringify([row.item_id,row.instance_id||null,
        row.warehouse_id,row.place_id||null,null]),stockQuantity(row.quantity)]))
      const forecast=[]
      for(const [key,value] of stock?.tentative.balances||[]) {
        const [item,instance,w,place,loan]=JSON.parse(key)
        if(w===warehouse.id&&!loan&&(quantities.get(key)||'0')!==stockQuantity(value)) forecast.push({item,instance,place,value})
      }
      const save=()=>{
        if(localKey) try {localStorage.setItem(localKey,unplaced?'unplaced':selected||'')} catch {}
      }
      if(rememberSelection) {save();rememberSelection=false}
      const inInventory=place=>{
        if(unplaced) return !place
        if(!current) return true
        if(!nested) return place===current.id
        const seen=new Set()
        while(place&&!seen.has(place)) {
          if(place===current.id) return true
          seen.add(place);place=tree.parents.get(place)
        }
        return false
      }
      function goodsMarkup() {
        const selectedRows=confirmed.filter(row=>inInventory(row.place_id)&&/[1-9]/.test(row.quantity))
        const aggregate=()=>({...summary(selectedRows),count:selectedRows.length})
        const comparable=unplaced||current&&!nested?aggregate():tree.branches.get(current?.id||'')
        return '<h2>'+(unplaced?'Не размещено':'Имущество')+'</h2>'+
          (current?'<label class="stock-checkbox"><input type="checkbox" data-tree-nested'+(nested?' checked':'')+'> Учитывать вложенные места</label>':'')+
          (stock?.confirmed?'<p>'+branchLabel(comparable)+'</p>':'<p>Подтверждённые остатки ещё не загружены.</p>')+
          selectedRows.slice(0,itemLimit).map(row=>{
            const item=items.get(row.item_id)
            const total=branchLabel({...summary([row]),count:1})
            return '<article class="place-details"><button class="explorer-card" data-tree-item="'+h(row.item_id)+'" data-tree-instance="'+h(row.instance_id)+'"><b>'+
              h(item?.name||'Имущество')+'</b><span>'+h(stockQuantity(row.quantity,item?.details.unit))+' · '+h(total.replace(/^1 поз\. · /,''))+
              '</span><span>'+h(row.place_id?fullPath(row.place_id):warehouse.name+' / Не размещено')+'</span></button></article>'
          }).join('')+
          (selectedRows.length>itemLimit?'<button data-more-inventory>Показать ещё имущество</button>':'')+
          forecast.filter(row=>inInventory(row.place)).slice(0,itemLimit).map(row=>'<p class="stock-preview-row">Предварительно: '+
            h(items.get(row.item)?.name||'Имущество')+' · '+h(stockQuantity(row.value,items.get(row.item)?.details.unit))+'</p>').join('')
      }
      function cards() {
        if(unplaced) return ''
        const terms=searchTerms(query)
        const eligible=node=>!hideEmpty||!stock?.confirmed||tree.branches.get(node.id)?.count>0
        const materialized=[]
        if(terms.length) {
          for(const node of liveRows) if(eligible(node)&&(mode==='archive'?isArchived(node):!isArchived(node))&&
            matchesTerms(terms,[node.name,fullPath(node.id)])) {
            materialized.push([node,0])
            if(materialized.length>treeLimit) break
          }
        } else {
          const starting=mode==='archive'&&!current?liveRows.filter(node=>node.archived&&!isArchived(rows.get(node.parentId))):
            tree.children.get(current?.id||'')||[]
          const stack=starting.filter(node=>mode==='archive'||!isArchived(node)).filter(eligible).sort(byName).reverse().map(node=>[node,0])
          while(stack.length&&materialized.length<=treeLimit) {
            const [node,depth]=stack.pop()
            materialized.push([node,depth])
            if(expanded.has(node.id)) for(const child of (tree.children.get(node.id)||[])
              .filter(child=>(mode==='archive'||!isArchived(child))&&eligible(child)).sort(byName).reverse()) stack.push([child,depth+1])
          }
        }
        return materialized.slice(0,treeLimit).map(([node,depth])=>{
          const toggle=(tree.children.get(node.id)||[]).length?
            '<button type="button" class="tree-toggle" aria-expanded="'+expanded.has(node.id)+'" aria-label="'+
              (expanded.has(node.id)?'Свернуть ':'Развернуть ')+h(node.name)+'" data-tree-toggle="'+h(node.id)+'">'+(expanded.has(node.id)?'−':'+')+'</button>':''
          return '<article class="place-row tree-row" style="--tree-depth:'+Math.min(depth,5)+'">'+toggle+
            '<button type="button" class="place-row-link" data-open="'+h(node.id)+'">'+icon(node.kind)+
            '<span class="place-row-text"><b>'+h(node.name)+'</b><span class="place-meta">'+h(kinds[node.kind]?.[0])+
            ' · Вложено '+counts.get(node.id)+(isArchived(node)?' · Архив':'')+'</span>'+
            '<span class="place-meta">'+h(branchLabel(tree.branches.get(node.id)))+'</span>'+
            (terms.length?'<span class="place-meta">'+h(fullPath(node.id))+'</span>':'')+
            '</span></button></article>'
        }).join('')+(materialized.length>treeLimit?'<button data-more-tree>Показать ещё места</button>':'')||
          '<p>'+(terms.length?'Ничего не найдено.':'Мест в этом разделе нет.')+'</p>'
      }

      function details() {
        if (!current) return ''
        const blocked=warehouse.archived || (isArchived(current) && !current.archived)
        const actions=blocked?'':current.archived
          ? '<button data-action="restore">Восстановить</button>'+
            (!liveRows.some(row=>row.parentId===current.id)?'<button data-action="delete">Удалить пустое место</button>':'')
          : '<button data-action="edit">Редактировать</button><button data-action="move">Переместить</button>'+
            '<button data-action="archive">Архивировать</button>'
        return '<article class="place-details"><div class="place-detail-title">'+icon(current.kind)+'<div><h2>'+h(current.name)+
          '</h2><p>'+h(kinds[current.kind]?.[0])+(isArchived(current)?' · Архив':'')+'</p></div></div>'+
          (current.description?'<p class="warehouse-text">'+h(current.description)+'</p>':'')+
          '<p class="place-meta">'+h(fullPath(current.id))+'</p><p class="place-meta">Вложено '+counts.get(current.id)+
          '</p><details><summary>Сведения о месте</summary><dl>'+
          '<dt>Склад</dt><dd>'+h(warehouse.name)+'</dd><dt>Родитель</dt><dd>'+
          h(rows.get(current.parentId)?.name||'Корень склада')+'</dd><dt>Создано</dt><dd>'+h(date(current.createdAt))+
          '</dd><dt>Изменено</dt><dd>'+h(date(current.updatedAt))+'</dd></dl></details>'+
          (actions?'<div class="place-actions">'+actions+'</div>':'')+'</article>'
      }

      function editor() {
        if (!draft) return ''
        const {type,fields,parentId,id,destinationId}=draft
        const excluded=descendants(liveRows,id)
        excluded.add(id)
        const parents=[...all.values()].filter(item=>{
          if (item.deleted || item.warehouseId!==destinationId || excluded.has(item.id)) return false
          const path=ancestry(all,item.id)
          return path.valid && !path.nodes.some(node=>node.archived)
        }).sort(byName)
        const destinationField='<label for="place-warehouse">Склад назначения</label>'+
          '<select id="place-warehouse" name="destination">'+activeWarehouses.map(item=>
            '<option value="'+h(item.id)+'"'+(destinationId===item.id?' selected':'')+'>'+h(item.name)+'</option>').join('')+'</select>'
        const currentPlace=rows.get(id)
        const comparison=draft.replaceId && currentPlace
          ? '<p class="place-meta">Сейчас на сервере: '+h(fullPath(id))+' · '+h(kinds[currentPlace.kind]?.[0])+
            (currentPlace.description?' · '+h(currentPlace.description):'')+'</p>' : ''
        const parentField='<label for="place-parent">Родительское место</label><select id="place-parent" name="parent">'+
          '<option value="">Корень склада</option>'+parents.map(item=>'<option value="'+h(item.id)+'"'+
          (parentId===item.id?' selected':'')+'>'+h(fullPath(item.id))+'</option>').join('')+'</select>'
        const staleParent=parentId && !parents.some(item=>item.id===parentId)
        return '<form class="place-form" data-place-form><h2>'+h(placeActions[type])+'</h2>'+comparison+
          (type==='place.move'?'<p>'+h(rows.get(id)?.name)+'</p>':
            '<label for="place-name">Название</label><input id="place-name" name="name" maxlength="120" required value="'+h(fields.name)+
            '"><label for="place-kind">Тип</label><select name="kind" id="place-kind">'+
            Object.entries(kinds).map(([kind,[label]])=>'<option value="'+kind+'"'+(kind===fields.kind?' selected':'')+'>'+h(label)+'</option>').join('')+
            '</select><label for="place-description">Описание</label><textarea id="place-description" name="description" maxlength="2000">'+h(fields.description)+'</textarea>')+
          (type==='place.move'?destinationField:'')+
          (['place.create','place.move'].includes(type)?parentField:'')+
          (staleParent?'<p>Прежний родитель недоступен. Проверьте выбранное место.</p>':'')+
          '<div class="place-actions"><button class="primary">Сохранить</button><button type="button" data-cancel>Отмена</button></div></form>'
      }

      function history() {
        const status={pending:'Ожидает отправки',synced:'Синхронизировано',conflict:'Конфликт',replaced:'Создана новая команда',dismissed:'Оставлено в истории'}
        return '<h2>Очередь мест хранения</h2>'+([...queue].reverse().map(op=>{
          const canReview=(op.type==='place.create' && op.warehouseId===warehouse.id) || rows.has(op.objectId)
          const actual=all.get(op.objectId)
          const redirect=!canReview && actual && !actual.deleted
            ? '<button data-jump="'+h(actual.warehouseId)+'">К очереди текущего склада</button>' : ''
          return '<article class="place-history"><div><b>'+h(placeActions[op.type])+'</b><p>'+h(op.payload.name||op.label)+'</p>'+
            (op.status==='conflict'?'<p>'+h(placeReasons[op.reason]||'Проверьте изменения на сервере.')+'</p>'+
            (op.parentId?'<p class="place-meta">Родитель: '+h(all.has(op.parentId)?fullPath(op.parentId):op.parentId)+'</p>':'')+
            (op.payload.description?'<p class="warehouse-text">'+h(op.payload.description)+'</p>':'')+
            '<div class="place-actions">'+(canReview && !warehouse.archived?'<button data-retry="'+h(op.id)+'">Проверить и повторить</button>':'')+
            redirect+'<button data-dismiss="'+h(op.id)+'">Оставить в истории</button></div>':'')+
            '</div><span>'+h(status[op.status])+'</span></article>'
        }).join('') || '<p>Очередь пуста.</p>')
      }

      const status=cloud.placeStatus() || (!navigator.onLine?'Работа офлайн':'')
      const statuses=[status,warehouse.archived?'Склад в архиве':''].filter(Boolean)
      section.innerHTML='<div class="place-screen"><button class="place-back" data-back>‹ К складам</button>'+
        '<h1>Места хранения</h1>'+crumb+
        (statuses.length?'<p class="place-status">'+h(statuses.join(' · '))+'</p>':'')+
        '<p role="alert">'+h(message)+'</p>'+
        (draft?editor():'<div class="place-tabs" aria-label="Разделы мест хранения">'+
          [['browse','Места'],['archive','Архив'],['queue','Очередь'+(pending||conflicts?' · '+(pending+conflicts):'')]]
            .map(([view,label])=>'<button data-view="'+view+'" aria-pressed="'+(mode===view)+'">'+label+'</button>').join('')+
          '</div>'+(mode==='queue'?history():details()+
            (inventory&&mode==='browse'?'<div class="stock-row-actions"><button data-tree-search>Поиск имущества по складу</button>'+
              '<button data-tree-unplaced aria-pressed="'+unplaced+'">Не размещено</button>'+
              (!warehouse.archived&&!isArchived(current)?'<button data-tree-receipt>Быстрый приход</button>':'')+'</div>':'')+
            '<div class="place-list-tools"><label for="place-search">Поиск по названию</label>'+
            '<input type="search" id="place-search" value="'+h(query)+'" placeholder="Найти место на складе">'+
            (!warehouse.archived && mode==='browse' && !isArchived(current)?
              '<button class="primary" data-action="create">'+(current?'Добавить вложенное место':'Добавить место')+'</button>':'')+'</div>'+
            '<label><input type="checkbox" data-hide-empty'+(hideEmpty?' checked':'')+'> Скрыть пустые места</label>'+
            '<div data-place-results>'+cards()+'</div>'+
            (inventory&&mode==='browse'?'<div data-tree-inventory></div>':'')))+'</div>'

      const treeResults=section.querySelector('[data-place-results]')
      const goodsResults=section.querySelector('[data-tree-inventory]')
      const updateGoods=()=>{
        if(!goodsResults) return
        goodsResults.innerHTML=goodsMarkup()
        const control=goodsResults.querySelector('[data-tree-nested]')
        if(control) control.onchange=()=>{nested=control.checked;itemLimit=60;updateGoods()}
      }
      const empty=section.querySelector('[data-hide-empty]')
      if(empty) empty.onchange=()=>{hideEmpty=empty.checked;treeLimit=60;treeResults.innerHTML=cards()}
      updateGoods()
      const search=section.querySelector('#place-search')
      if (search) search.oninput=()=>{
        query=search.value
        treeLimit=60
        treeResults.innerHTML=cards()
      }

      function openDraft(type,node,op) {
        const proposal=op?.payload||node||{}
        const requested=op?.destinationWarehouseId || warehouse.id
        const destinationId=activeWarehouses.some(w=>w.id===requested) ? requested : warehouse.id
        const parentId=op ? op.parentId : type==='place.create' ? selected : node?.parentId
        draft={type,id:op?.objectId||node?.id,revision:node&&placeRevision(node),replaceId:op?.id,parentId,destinationId,
          fields:{name:proposal.name||'',kind:proposal.kind||'zone',description:proposal.description||''}}
        void redraw().then(()=>section.querySelector('.place-form input, .place-form select')?.focus())
      }

      async function change(spec) {
        if (warehouse.archived) throw Error('Склад в архиве.')
        const result=await places.change({...spec,warehouseId:warehouse.id},userId)
        draft=null
        if (spec.type==='place.create') { selected=result; mode='browse'; query=''; unplaced=false; save() }
        if (spec.type==='place.archive') { selected=result; mode='archive'; query='' }
        if (spec.type==='place.restore') { selected=result; mode='browse'; query='' }
        if (spec.type==='place.delete') selected=null
        onChange()
        if (spec.type==='place.move' && spec.destinationWarehouseId!==warehouse.id) {
          onWarehouse(spec.destinationWarehouseId,result)
        } else await redraw()
        void cloud.sync()
      }

      const form=section.querySelector('[data-place-form]')
      const destinationField=form?.querySelector('#place-warehouse')
      if (destinationField) destinationField.onchange=()=>{
        draft.destinationId=destinationField.value
        draft.parentId=null
        return redraw()
      }
      if (form) form.onsubmit=async event=>{
        event.preventDefault()
        const submit=form.querySelector('[type=submit],button')
        submit.disabled=true
        message=''
        try {
          const fields=Object.fromEntries(new FormData(form))
          const parent=all.get(fields.parent)
          if (draft.type==='place.move' && !activeWarehouses.some(w=>w.id===fields.destination)) {
            throw Error('Выберите доступный склад назначения.')
          }
          await change({...draft,fields,destinationWarehouseId:fields.destination,
            parentId:fields.parent,parentRevision:parent&&placeRevision(parent)})
        } catch(error) {
          message=error.message
          section.querySelector('[role=alert]').textContent=message
          submit.disabled=false
        }
      }

      section.onclick=async event=>{
        const button=event.target.closest('button')
        if (!button) return
        message=''
        if (button.hasAttribute('data-back')) return onBack()
        if(button.dataset.treeToggle) {
          const id=button.dataset.treeToggle
          if(expanded.has(id)) expanded.delete(id);else expanded.add(id)
          treeResults.innerHTML=cards()
          return
        }
        if(button.hasAttribute('data-more-tree')) {treeLimit+=60;treeResults.innerHTML=cards();return}
        if(button.hasAttribute('data-more-inventory')) {itemLimit+=60;updateGoods();return}
        if(button.hasAttribute('data-tree-unplaced')) {
          unplaced=!unplaced;selected=null;query='';itemLimit=60;save();return redraw()
        }
        if(button.hasAttribute('data-tree-search')) return inventory.search(warehouse.id)
        if(button.hasAttribute('data-tree-receipt')) return inventory.receipt(warehouse.id,selected)
        if(button.dataset.treeItem) return button.dataset.treeInstance?
          inventory.instance(button.dataset.treeItem,button.dataset.treeInstance):inventory.item(button.dataset.treeItem)
        if (button.dataset.jump) return onWarehouse(button.dataset.jump,null,'queue')
        if (button.hasAttribute('data-cancel')) { draft=null; return redraw() }
        if (button.dataset.view) {
          selected=null; unplaced=false; query=''; mode=button.dataset.view
          return redraw()
        }
        if (button.hasAttribute('data-open')) {
          draft=null; selected=button.dataset.open||null; unplaced=false; query='';itemLimit=60;treeLimit=60;save()
          mode=isArchived(rows.get(selected))?'archive':'browse'
          return redraw()
        }
        const action=button.dataset.action
        const retry=queue.find(op=>op.id===button.dataset.retry)
        const target=retry ? rows.get(retry.objectId) : current
        const type=retry?.type || 'place.'+action
        if (['place.create','place.edit','place.move'].includes(type)) {
          return openDraft(type,type==='place.create'?null:target,retry)
        }
        if (!action && !retry && !button.dataset.dismiss) return
        if (type==='place.delete' && !window.confirm('Удалить пустое архивное место «'+target.name+'»?')) return
        button.disabled=true
        try {
          if (button.dataset.dismiss) {
            await places.dismiss(button.dataset.dismiss,userId)
            onChange()
            await redraw()
          } else {
            await change({type,id:target.id,revision:placeRevision(target),replaceId:retry?.id})
          }
        } catch(error) {
          message=error.message
          section.querySelector('[role=alert]').textContent=message
          button.disabled=false
        }
      }
    } catch(error) {
      if (ticket===renderId) {
        section.innerHTML='<h1>Места хранения</h1><p role="alert">'+h(error.message)+'</p><button data-back>К складам</button>'
        section.onclick=event=>{if(event.target.closest('[data-back]')) onBack()}
      }
    }
  }

  return {
    render,
    reset(id,next='browse',none=false) { selected=id; mode=next; draft=null; query=''; message=''; unplaced=none;restored=true;rememberSelection=next==='browse'&&Boolean(id||none) },
    isEditing:()=>Boolean(draft),
    close:()=>{renderId++;cachedInventory=null}
  }
}
