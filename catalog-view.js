import { stockDate } from './stock-format.js'
import { ancestry, descendants } from './places.js'
import { accounting, catalogActions, catalogItems, catalogReasons, exactDuplicate, fields, itemIdentity, revision, similarForEdit, suggested } from './catalog.js'

const h=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const option=(value,label,current)=>'<option value="'+h(value)+'"'+(value===current?' selected':'')+'>'+h(label)+'</option>'
const makerModel=data=>[data.manufacturer,data.model].filter(value=>value?.trim()).join(' · ')
const defaults=['шт.','м','м²','м³','кг','г','л','компл.','упак.']
const limits={manufacturer:120,model:120,article:120,unit:60,description:2000}

export function createCatalogView(section,catalog,cloud,notify,loadDistribution,onStockOperation,mountHistory,onThreshold,onLocation) {
  let tab='items', currentId=null, draft=null, category=null, message='', ticket=0
  let backToDraft=null, itemTab='balances', resultLimit=80, distributionLimit=60
  const filters={query:'',category:'',mode:'',status:'active',sort:'name'}

  async function draw() {
    const n=++ticket
    const owner=cloud.session()?.id
    try {
      const {rows,operations}=await catalog.snapshot(owner)
      if (n!==ticket) return
      const list=[...rows.values()].filter(row=>!row.deleted)
      const categories=list.filter(row=>row.kind==='category')
      const archived=row=>ancestry(rows,row.id).nodes.some(node=>node.archived)
      const path=id=>ancestry(rows,id).nodes.reverse().map(row=>row.name).join(' / ')
      const byPath=(a,b)=>path(a.id).localeCompare(path(b.id),'ru')
      const live=categories.filter(row=>!archived(row)).sort(byPath)
      const item=rows.get(currentId)
      const distribution=itemTab==='balances' && !draft && tab==='items' && item?.kind==='item' && !item.deleted && loadDistribution
        ? await loadDistribution(owner,item.id,distributionLimit).catch(()=>'<p>Остатки недоступны.</p>') : ''
      if (n!==ticket || owner!==cloud.session()?.id) return
      if (item?.deleted || !item) currentId=null
      if (category && !categories.some(row=>row.id===category)) category=null
      const currentCategory=rows.get(category)
      const queueCount=operations.filter(op=>['pending','conflict'].includes(op.status)).length
      const catalogStatus=cloud.catalogStatus()||(!navigator.onLine?'Работа офлайн':'')
      const unitValues=[...new Set([...defaults,...list.filter(row=>row.kind==='item').map(row=>row.details.unit)])]
      const tabs='<div class="place-tabs" aria-label="Разделы каталога">'+
        [['items','Имущество'],['categories','Категории'],['queue','Очередь'+(queueCount?' · '+queueCount:'')]]
          .map(([id,label])=>'<button data-tab="'+id+'" aria-pressed="'+(tab===id)+'">'+label+'</button>').join('')+'</div>'

      function itemFilter() {
        return '<div class="catalog-filters"><label for="cat-search">Поиск в каталоге</label>'+
          '<input id="cat-search" name="query" type="search" value="'+h(filters.query)+'" placeholder="Название, производитель, модель, артикул">'+
          '<details'+(filters.category||filters.mode||filters.status!=='active'||filters.sort!=='name'?' open':'')+'><summary>Фильтры и сортировка</summary>'+
          '<label for="filter-category">Категория</label><select id="filter-category" name="category">'+
          option('','Все категории',filters.category)+option('none','Без категории',filters.category)+
          categories.slice().sort(byPath).map(row=>option(row.id,path(row.id),filters.category)).join('')+'</select>'+
          '<label for="filter-mode">Вид учёта</label><select id="filter-mode" name="mode">'+
          option('','Все виды',filters.mode)+Object.entries(accounting).map(([id,label])=>option(id,label,filters.mode)).join('')+'</select>'+
          '<label for="filter-status">Статус</label><select id="filter-status" name="status">'+
          [['active','Активные'],['archive','Архив'],['all','Все']].map(([id,label])=>option(id,label,filters.status)).join('')+'</select>'+
          '<label for="filter-sort">Сортировка</label><select id="filter-sort" name="sort">'+
          [['name','По названию'],['maker','По производителю'],['changed','Сначала изменённые']].map(([id,label])=>option(id,label,filters.sort)).join('')+'</select></details></div>'
      }

      const rowCard=(row,meta)=>'<article class="place-row"><button class="place-row-link" data-open="'+h(row.id)+'">'+
        '<span class="place-icon" aria-hidden="true">'+(row.kind==='category'?'▤':'▣')+'</span>'+
        '<span class="place-row-text"><b>'+h(row.name)+'</b><span class="place-meta">'+h(meta)+'</span></span>'+
        '<span class="place-arrow" aria-hidden="true">›</span></button></article>'

      function results() {
        const matched=catalogItems(rows,filters)
        const rendered=matched.slice(0,resultLimit).map(row=>rowCard(row,[
          row.parentId?path(row.parentId):'Без категории',row.details.manufacturer,row.details.model,
          row.details.article,row.details.unit,archived(row)?'Архив':''
        ].filter(Boolean).join(' · '))).join('')
        return (rendered||'<p>Карточек по выбранным условиям нет.</p>')+
          (matched.length>resultLimit?'<button type="button" data-more-items>Показать ещё карточки</button>':'')
      }

      function categoryTree() {
        const trail=ancestry(rows,category).nodes.reverse()
        const crumb='<nav class="place-crumbs" aria-label="Путь категории"><button data-category="">Все категории</button>'+
          trail.map(row=>'<span aria-hidden="true">/</span><button data-category="'+h(row.id)+'">'+h(row.name)+'</button>').join('')+'</nav>'
        return crumb+(currentCategory?card(currentCategory):'')+
          '<div class="place-actions">'+
          (!currentCategory||!archived(currentCategory)?'<button class="primary" data-new="category">Добавить категорию</button>':'')+
          (!category && !categories.length?'<button data-seed title="'+h(suggested.join(', '))+'">Добавить 8 начальных категорий</button>':'')+
          '</div>'+
          (categories.filter(row=>row.parentId===category).sort((a,b)=>a.name.localeCompare(b.name,'ru'))
            .map(row=>rowCard(row,archived(row)?'Архив':'Категория')).join('')||'<p>Вложенных категорий нет.</p>')
      }

      function card(row) {
        const data=row.details
        const isArchive=archived(row)
        const inherited=isArchive&&!row.archived
        const isItem=row.kind==='item'
        const subtitle=isItem?makerModel(data):''
        const details=keys=>keys.filter(key=>data[key]?.trim()).map(key=>
          '<dt>'+fields[key]+'</dt><dd class="warehouse-text">'+h(data[key])+'</dd>').join('')
        const accountingDetail='<dt>Вид учёта</dt><dd>'+h(accounting[data.accounting])+'</dd>'
        const actions=inherited?'':row.archived
          ? '<button data-action="restore">Восстановить</button>'+
            (!list.some(child=>child.parentId===row.id)?'<button data-action="delete">Удалить</button>':'')
          : '<button data-action="edit">Редактировать</button>'+
            (row.kind==='item'?'<button data-copy>Копировать</button>':'')+
            '<button data-action="archive">Архивировать</button>'
        return '<article class="place-details catalog-details"><h2>'+h(row.name)+'</h2>'+
          (subtitle?'<p class="catalog-subtitle">'+h(subtitle)+'</p>':'')+
          '<p class="place-meta">'+h(row.parentId?path(row.parentId):row.kind==='item'?'Без категории':'Корневая категория')+
          (isArchive?' · Архив':'')+'</p>'+
          (row.kind==='item'?'<div class="place-tabs" aria-label="Карточка имущества">'+
            [['balances','Остатки'],['history','История'],['description','Описание']].map(([id,name])=>
              '<button data-item-tab="'+id+'" aria-pressed="'+(itemTab===id)+'">'+name+'</button>').join('')+'</div>':'')+
          (row.kind==='item'&&itemTab==='description'?'<dl class="catalog-data">'+details(Object.keys(fields))+
            accountingDetail+'</dl>'+
            (data.attributes.length?'<h3>Технические характеристики</h3><dl class="catalog-data">'+
            data.attributes.map(a=>'<dt>'+h(a.name)+'</dt><dd>'+h([a.value,a.unit].filter(Boolean).join(' '))+'</dd>').join('')+
            '</dl>':''):'')+
          '<details><summary>Сведения</summary><dl class="catalog-data">'+
          (isItem?details(['manufacturer','model','article','unit'])+accountingDetail:'')+
          '<dt>Создано</dt><dd>'+
          h(stockDate(row.createdAt))+'</dd><dt>Изменено</dt><dd>'+
          h(stockDate(row.updatedAt))+'</dd></dl></details>'+
          (actions?'<div class="place-actions">'+actions+'</div>':'')+(row.id===currentId?distribution:'')+
          (row.id===currentId&&itemTab==='history'?'<div data-item-history></div>':'')+'</article>'
      }

      const itemField=(key,label,value)=>'<label for="catalog-'+key+'">'+label+'</label>'+
        (key==='description'?'<textarea id="catalog-'+key+'" name="'+key+'" maxlength="2000">'+h(value)+'</textarea>':
          '<input id="catalog-'+key+'" name="'+key+'" value="'+h(value)+'" maxlength="'+limits[key]+'"'+
          (key==='unit'?' list="catalog-units" required':'')+'>')

      function attributes(values) {
        return values.map((attribute,index)=>'<fieldset><legend>Характеристика</legend>'+
          '<label>Название характеристики<input name="attr-name" maxlength="120" value="'+h(attribute.name)+'"></label>'+
          '<label>Значение<input name="attr-value" maxlength="300" value="'+h(attribute.value)+'"></label>'+
          '<label>Единица характеристики<input name="attr-unit" maxlength="60" list="catalog-units" value="'+h(attribute.unit)+'"></label>'+
          '<button type="button" data-remove-attribute="'+index+'">Удалить характеристику</button></fieldset>').join('')
      }

      function editor() {
        const {kind,values,type,id}=draft
        const children=descendants(list,id)
        const parentOptions=live.filter(row=>row.id!==id&&!children.has(row.id))
        const existing=rows.get(id)
        return '<form class="place-form catalog-editor" data-catalog-form><h2>'+
          (type==='catalog.create'?(kind==='item'?'Новая карточка':'Новая категория'):(kind==='item'?'Редактирование карточки':'Редактирование категории'))+'</h2>'+
          (draft.replaceId&&existing?'<p class="place-meta">Сейчас на сервере: '+h(existing.name)+
            (existing.parentId?' · '+h(path(existing.parentId)):'')+'</p>'+
            (existing.kind==='item'?'<details><summary>Поля серверной карточки</summary>'+
              Object.entries(fields).filter(([key])=>existing.details[key]).map(([key,label])=>
                '<p class="warehouse-text">'+h(label)+' — '+h(existing.details[key])+'</p>').join('')+
              '<p>'+h(accounting[existing.details.accounting])+'</p>'+
              existing.details.attributes.map(a=>'<p>'+h(a.name)+' — '+h(a.value)+' '+h(a.unit)+'</p>').join('')+'</details>':''):'')+
          '<label for="catalog-name">Название</label><input id="catalog-name" name="name" maxlength="120" required value="'+h(values.name)+'">'+
          '<label for="catalog-parent">'+(kind==='item'?'Категория':'Родительская категория')+'</label><select id="catalog-parent" name="parentId">'+
          option('',kind==='item'?'Без категории':'Корень каталога',values.parentId||'')+
          parentOptions.map(row=>option(row.id,path(row.id),values.parentId)).join('')+'</select>'+
          (values.parentId&&!parentOptions.some(row=>row.id===values.parentId)?'<p>Прежняя категория недоступна. Выберите категорию снова.</p>':'')+
          (kind==='item'?Object.entries(fields).map(([key,label])=>itemField(key,label,values[key])).join('')+
            '<datalist id="catalog-units">'+unitValues.map(unit=>'<option value="'+h(unit)+'"></option>').join('')+'</datalist>'+
            '<label for="catalog-accounting">Вид учёта</label><select id="catalog-accounting" name="accounting">'+
            Object.entries(accounting).map(([value,label])=>option(value,label,values.accounting)).join('')+'</select>'+
            '<div role="status" data-duplicates></div><div class="place-actions" data-duplicate-actions></div><h3>Технические характеристики</h3><div data-attributes>'+
            attributes(values.attributes)+'</div><button type="button" data-add-attribute>Добавить характеристику</button>':'')+
          '<div class="place-actions"><button class="primary">Сохранить</button><button type="button" data-cancel>Отмена</button></div></form>'
      }

      function history() {
        const statuses={pending:'Ожидает отправки',synced:'Синхронизировано',conflict:'Конфликт',replaced:'Повторено',dismissed:'В истории'}
        return operations.slice().reverse().map(op=>{
          const conflict=op.status==='conflict'
          return '<article class="place-history"><div><b>'+h(op.payload.name||op.label)+'</b><p>'+h(catalogActions[op.type])+'</p>'+
            (conflict?'<p>'+h(catalogReasons[op.reason]||'Проверьте изменения на сервере.')+'</p>'+
              (op.reason==='duplicate_item'?duplicateActions(rows.get(op.duplicateId)||exactDuplicate(rows,{id:op.objectId,...op.payload})):'')+
              (op.type==='catalog.create'||(rows.has(op.objectId)&&!rows.get(op.objectId).deleted)?
              '<button data-retry="'+h(op.id)+'">Проверить и повторить</button>':'')+
              '<button data-dismiss="'+h(op.id)+'">Оставить в истории</button>':'')+
            '</div><span>'+statuses[op.status]+'</span></article>'
        }).join('')||'<p>Очередь пуста.</p>'
      }

      function duplicateActions(match) {
        if (!match || match.deleted) return ''
        const archive=ancestry(rows,match.id).nodes.filter(node=>node.archived).at(-1)
        return '<button type="button" data-open-duplicate="'+h(match.id)+'">Открыть существующую карточку</button>'+
          (archive?'<button type="button" data-restore-duplicate="'+h(archive.id)+'">'+
            (archive.id===match.id?'Восстановить карточку':'Восстановить категорию «'+h(archive.name)+'»')+'</button>':'')
      }

      const current=rows.get(currentId)
      section.innerHTML='<div class="catalog-screen"><h1>Каталог</h1>'+
        (catalogStatus?'<p class="place-status">'+h(catalogStatus)+'</p>':'')+'<p role="alert">'+h(message)+'</p>'+
        (draft?editor():tabs+(tab==='queue'?history():tab==='categories'?categoryTree():
          current?'<button class="place-back" data-list>'+ (backToDraft?'‹ Продолжить редактирование':'‹ К списку')+'</button>'+card(current):
          '<div class="place-actions"><button class="primary" data-new="item">Добавить имущество</button></div>'+
          itemFilter()+'<div data-catalog-results>'+results()+'</div>'))+'</div>'

      const historyHost=section.querySelector('[data-item-history]')
      if(historyHost&&current&&mountHistory) void mountHistory(historyHost,owner,current.id)

      function currentValues(form) {
        const data=new FormData(form)
        return {...Object.fromEntries(data),attributes:data.getAll('attr-name').map((name,index)=>({
          name,value:data.getAll('attr-value')[index],unit:data.getAll('attr-unit')[index]}))}
      }
      function proposal(values) {
        return {id:draft.id,name:values.name,details:values}
      }
      let buttonRows=rows
      const form=section.querySelector('[data-catalog-form]')
      if (form) {
        const warning=form.querySelector('[data-duplicates]')
        const saveButton=form.querySelector('button.primary')
        let submitting=false
        function showMatches(entries,values) {
          const candidate=proposal(values)
          const source=entries.get(draft.copySourceId)
          // Single-line inputs can normalize a copied value before the user edits it.
          const unchangedCopy=source && !source.deleted && revision(source)===draft.copySourceRevision &&
            itemIdentity(candidate)===draft.copyIdentity
          const exact=exactDuplicate(entries,candidate)||(unchangedCopy?source:null)
          form.querySelector('[data-duplicate-actions]').innerHTML=duplicateActions(exact)
          saveButton.disabled=submitting||Boolean(exact)
          if (exact) {
            warning.dataset.match='exact'
            warning.innerHTML='<span aria-hidden="true">⚠</span> '+h(catalogReasons.duplicate_item)
            return {exact}
          }
          const original=draft.type==='catalog.edit'&&!draft.replaceId?entries.get(draft.id):null
          const similar=similarForEdit(entries,candidate,original)
          warning.dataset.match=similar.length?'similar':''
          warning.innerHTML=similar.length?'<p>Возможный дубликат:</p><ul>'+similar.slice(0,3).map(row=>{
            const subtitle=makerModel(row.details)
            return '<li>'+h(row.name)+(subtitle?' · '+h(subtitle):'')+'</li>'
          }).join('')+'</ul>':''
          return {similar}
        }
        if (warning) {
          if (draft.copySourceId && draft.copyIdentity===undefined) {
            draft.copyIdentity=itemIdentity(proposal(currentValues(form)))
          }
          form.oninput=()=>showMatches(buttonRows,currentValues(form))
          form.oninput()
        }
        form.onsubmit=async event=>{
          event.preventDefault()
          const button=event.submitter||form.querySelector("button.primary")
          if (button.disabled||submitting) return
          submitting=true
          button.disabled=true
          const edited=draft
          try {
            const {rows:latest}=warning?await catalog.snapshot(owner):{rows}
            if (draft!==edited || cloud.session()?.id!==owner || !form.isConnected) return
            const values=currentValues(form)
            if (warning) {
              buttonRows=latest
              const {exact,similar}=showMatches(latest,values)
              if (exact) {
                warning.scrollIntoView({block:'nearest'})
                return
              }
              if (similar.length&&!window.confirm('Есть похожая карточка. Сохранить эту запись?')) return
            }
            const parent=rows.get(values.parentId)
            await change({...draft,fields:values,parentId:values.parentId,parentRevision:parent&&revision(parent)},button)
          } catch(error) {
            if (form.isConnected) section.querySelector('[role=alert]').textContent=error.message
          } finally {
            submitting=false
            if (form.isConnected && draft===edited) {
              if (warning) showMatches(buttonRows,currentValues(form))
              else button.disabled=false
            }
          }
        }
      }

      const filter=section.querySelector('.catalog-filters')
      if (filter) {
        const changeFilter=event=>{
          resultLimit=80
          filters[event.target.name]=event.target.value
          section.querySelector('[data-catalog-results]').innerHTML=results()
        }
        filter.querySelector('input').oninput=changeFilter
        for (const select of filter.querySelectorAll('select')) select.onchange=changeFilter
      }

      function edit(kind,type,row,copy=false,op) {
        const data=op?.payload.details||row?.details||{}
        draft={kind,type,...(copy?{copySourceId:row.id,copySourceRevision:revision(row)}:{}),
          id:op?.objectId||(copy?undefined:row?.id),replaceId:op?.id,
          revision:row&&revision(row),values:{name:op?.payload.name||row?.name||'',
            parentId:op?op.parentId:row?.parentId||(kind==='category'?category:null),
            ...data,unit:data.unit||'шт.',accounting:data.accounting||'unit',attributes:data.attributes||[]}}
        void draw()
      }

      async function change(spec,button) {
        button.disabled=true
        try {
          const id=await catalog.change(spec,owner)
          draft=null
          message=''
          if(['catalog.create','catalog.edit'].includes(spec.type) && tab!=='queue') {
            if (spec.kind==='item') currentId=id
            else category=id
          }
          if (spec.type==='catalog.delete') {
            if (spec.kind==='item') currentId=null
            else category=null
          }
          notify()
          await draw()
          void cloud.sync()
        } catch(error) {
          message=error.message
          if (draft && error.code==='duplicate_item') {
            draft.values=spec.fields
            return draw()
          }
          section.querySelector('[role=alert]').textContent=message
          button.disabled=false
        }
      }

      section.onclick=async event=>{
        const button=event.target.closest('button')
        if (!button) return
        if(button.hasAttribute('data-more-items')) {
          resultLimit+=80
          section.querySelector('[data-catalog-results]').innerHTML=results()
          return
        }
        if(button.dataset.itemTab) {itemTab=button.dataset.itemTab;return draw()}
        if(current&&onThreshold&&(button.hasAttribute('data-save-threshold')||button.hasAttribute('data-delete-threshold'))) {
          button.disabled=true
          try {
            await onThreshold(owner,current,section.querySelector('[data-threshold]').value,button.hasAttribute('data-delete-threshold'))
            return draw()
          } catch(error) {
            section.querySelector('[data-threshold-error]').textContent=error.message
            button.disabled=false
            return
          }
        }
        if(button.hasAttribute('data-catalog-more')) {distributionLimit+=60;return draw()}
        if(button.hasAttribute('data-catalog-warehouse')) return onLocation?.('warehouse',button.dataset.catalogWarehouse,button.dataset.catalogPlace)
        if(button.dataset.catalogEmployee) return onLocation?.('employee',button.dataset.catalogEmployee)
        if(button.dataset.catalogStock&&current&&onStockOperation) {
          return onStockOperation(button.dataset.catalogStock,{itemId:current.id,name:current.name,
            individual:current.details.accounting==='individual',warehouseId:button.dataset.source,
            placeId:button.dataset.sourcePlace,employeeId:button.dataset.employee,loanId:button.dataset.loan,
            placeOnly:button.hasAttribute('data-arrange')})
        }
        message=''
        if (button.dataset.tab) { backToDraft=null;tab=button.dataset.tab;currentId=null;category=null;return draw() }
        if (button.hasAttribute('data-list')) {
          draft=backToDraft
          backToDraft=null
          currentId=null
          return draw()
        }
        if (button.dataset.openDuplicate) {
          if (draft) backToDraft={...draft,values:currentValues(form)}
          draft=null
          tab='items'
          currentId=button.dataset.openDuplicate
          return draw()
        }
        if (button.dataset.restoreDuplicate) {
          const row=buttonRows.get(button.dataset.restoreDuplicate)
          if (draft) draft.values=currentValues(form)
          button.disabled=true
          try {
            await catalog.change({id:row.id,kind:row.kind,type:'catalog.restore',revision:revision(row)},owner)
            notify()
            void cloud.sync()
          } catch(error) { message=error.message }
          return draw()
        }
        if (button.hasAttribute('data-category')) { category=button.dataset.category||null;return draw() }
        if (button.hasAttribute('data-cancel')) { draft=null;return draw() }
        if (button.dataset.open) {
          if (rows.get(button.dataset.open)?.kind==='category') category=button.dataset.open
          else {currentId=button.dataset.open;itemTab='balances'}
          return draw()
        }
        if (button.hasAttribute('data-seed')) {
          button.disabled=true
          try { await catalog.seed(owner);notify();await draw();void cloud.sync() }
          catch(error) { message=error.message;await draw() }
          return
        }
        if (button.hasAttribute('data-add-attribute')||button.hasAttribute('data-remove-attribute')) {
          const values=currentValues(form)
          if (button.hasAttribute('data-add-attribute')) {
            if (values.attributes.length>=80) return
            values.attributes.push({name:'',value:'',unit:''})
          } else values.attributes.splice(Number(button.dataset.removeAttribute),1)
          draft.values=values
          form.querySelector('[data-attributes]').innerHTML=attributes(values.attributes)
          form.oninput?.()
          return
        }
        if (button.dataset.new) return edit(button.dataset.new,'catalog.create')
        const op=operations.find(entry=>entry.id===button.dataset.retry)
        const row=op?rows.get(op.objectId):tab==='categories'?currentCategory:current
        const action=op?.type||(button.dataset.action&&'catalog.'+button.dataset.action)
        if (button.hasAttribute('data-copy')) return edit('item','catalog.create',row,true)
        if (action==='catalog.edit'||action==='catalog.create') return edit(op?.kind||row.kind,action,row,false,op)
        if (button.dataset.dismiss) {
          await catalog.dismiss(button.dataset.dismiss,owner)
          notify()
          return draw()
        }
        if (!action||!row) return
        if (action==='catalog.delete'&&!window.confirm('Удалить архивную запись «'+row.name+'»?')) return
        return change({id:row.id,kind:row.kind,type:action,revision:revision(row),replaceId:op?.id},button)
      }
    } catch(error) {
      if (n===ticket) section.innerHTML='<h1>Каталог</h1><p role="alert">'+h(error.message)+'</p>'
    }
  }

  return {render:draw,openNew:(proposal={})=>{tab='items';currentId=null;backToDraft=null;draft={kind:'item',type:'catalog.create',values:{name:'',parentId:null,unit:'шт.',accounting:'unit',attributes:[],...proposal}}},openItem:id=>{distributionLimit=60;tab='items';currentId=id;itemTab='balances';draft=null},
    suspend:()=>{ticket++},
    isHistory:()=>itemTab==='history'&&Boolean(currentId)&&!draft,showQueue:()=>{draft=null;backToDraft=null;tab='queue';currentId=null;message=''},isEditing:()=>Boolean(draft),close:()=>{ticket++;distributionLimit=60;resultLimit=80;draft=null;backToDraft=null;itemTab='balances';tab='items';currentId=null;category=null}}
}
