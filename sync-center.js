import { failureMessages } from './stock-operations.js'

const labels={warehouses:'Склады',places:'Места хранения',catalog:'Каталог имущества',
  documents:'Складские документы',employees:'Сотрудники',objects:'Рабочие объекты'}
const stockAreas={document:'documents',employee:'employees',object:'objects',threshold:'catalog'}
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[char]))
const conflictReasons={
  version:'Запись изменилась на другом устройстве.',
  predecessor:'Предыдущее изменение не применилось.',
  duplicate:'Такая запись уже существует.',
  missing:'Запись удалена или недоступна.',
  contents:'Запись содержит связанные данные.',
  name:'Название уже занято.'
}

export async function syncSummary(owner,store,places,catalog,stock,cloud) {
  const groups=Object.fromEntries(Object.keys(labels).map(key=>[key,{pending:0,conflicts:[],errors:[]}]))
  let drafts=0
  if(owner) {
    const results=await Promise.allSettled([store.syncState(owner),places.syncState(owner),catalog.syncState(owner),stock.syncOperations(owner)])
    for(const [index,key] of ['warehouses','places','catalog','stock'].entries()) {
      const result=results[index]
      const keys=key==='stock'?['documents','employees','objects']:[key]
      if(result.status==='rejected' || result.value?.locked) {
        for(const area of keys) groups[area].errors.push('Локальные данные этой подсистемы недоступны.')
        continue
      }
      const operations=index===3?result.value:result.value.operations
      for(const op of operations) {
        const group=groups[index===3?stockAreas[op.command.type]:key]
        if(!group) continue
        if(op.status==='draft') { drafts++;continue }
        if(op.status==='pending') group.pending++
        if(op.status==='conflict') group.conflicts.push(op)
      }
    }
  }
  const exchange=cloud.exchange()
  for(const [area,error] of Object.entries(exchange.errors)) {
    if(!error) continue
    for(const key of area==='stock'?['documents','employees','objects','catalog']:[area]) groups[key].errors.push(error)
  }
  const pending=Object.values(groups).reduce((sum,g)=>sum+g.pending,0)
  const conflicts=Object.values(groups).reduce((sum,g)=>sum+g.conflicts.length,0)
  const errors=new Set(Object.values(groups).flatMap(g=>g.errors))
  if(exchange.connectionError) errors.add(exchange.connectionError)
  const active=exchange.running||exchange.continuation
  const status=!owner?'Войдите для синхронизации.':!navigator.onLine?'Без интернета. Изменения сохранены на устройстве.':
    active?'Выполняется синхронизация…':errors.size||conflicts?'Требуется проверка.':
    pending?'Есть операции, ожидающие подтверждения.':exchange.last?'Все данные актуальны.':'Ожидается первый успешный обмен.'
  return {groups,pending,conflicts,errors,drafts,exchange,active,status}
}

export function syncMarkup(summary,owner) {
  const {groups,pending,conflicts,errors,drafts,exchange,active,status}=summary
  return '<h1>Центр синхронизации</h1><p role="status">'+status+'</p>'+
    '<p>Последний успешный обмен: '+(exchange.last?new Date(exchange.last).toLocaleString('ru-RU'):'—')+'</p>'+
    '<p class="sync-counts"><span>В очереди: '+pending+'</span><span>Ошибки: '+errors.size+'</span>'+
    '<span>Конфликты: '+conflicts+'</span><span>Черновики: '+drafts+'</span></p>'+
    '<button data-run-sync'+(!owner||!navigator.onLine||active?' disabled':'')+'>Синхронизировать</button>'+
    (exchange.connectionError?'<p>'+escapeHtml(exchange.connectionError)+'</p>':'')+
    Object.entries(groups).map(([key,group])=>'<article class="sync-details"><div><b>'+labels[key]+'</b>'+
      '<p>В очереди: '+group.pending+' · Конфликты: '+group.conflicts.length+'</p>'+
      group.errors.map(error=>'<p>'+escapeHtml(error)+'</p>').join('')+
      group.conflicts.map(op=>{
        const reason=op.receipt?.reason||op.reason
        const message=failureMessages[reason]||conflictReasons[reason]||'Проверьте отклонённую операцию в очереди.'
        return '<p>'+escapeHtml(op.command?.name||op.payload?.name||op.label||'Локальная операция')+' · '+escapeHtml(message)+
          ' <button data-sync-area="'+key+'" data-sync-op="'+escapeHtml(op.id)+'">Открыть</button></p>'
      }).join('')+'</div></article>').join('')
}
