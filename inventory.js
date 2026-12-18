import {marketplaceProduct,suggestCategory,productDraft} from './inventory-product.js'
import {ancestry} from './places.js'
import {catalogItems} from './catalog.js'
import {escape as h} from './stock-journal.js'

export function validGtin(value) {
  if(!/^\d+$/.test(value)||![8,12,13,14].includes(value.length)) return false
  let sum=0
  for(let i=value.length-2,weight=3;i>=0;i--,weight=4-weight) sum+=Number(value[i])*weight
  return (10-sum%10)%10===Number(value.at(-1))
}
export function identifyCode(value,format='') {
  const raw=String(value??'').trim()
  if(!raw||raw.length>2048) return {kind:'invalid',raw:'',keys:[]}
  const fmt=String(format).toUpperCase()
  if(/^https?:\/\//i.test(raw)) return {kind:'qr-link',raw,keys:[]}
  const gs=raw.replace(/^\]d2/,'')
  const match=gs.match(/^\(01\)(\d{14})(?:\(21\)([^\x1d(]+))?/)||gs.match(/^01(\d{14})(?:21([^\x1d]+))?/)
  if(match && validGtin(match[1]) && (fmt==='DATA_MATRIX'||raw.startsWith(']d2')||raw.startsWith('(01)'))) {
    return {kind:'gs1',raw,gtin:match[1],keys:[match[1]]}
  }
  if(validGtin(raw) && (!fmt||['EAN_8','EAN_13','UPC_A','ITF'].includes(fmt))) return {kind:'gtin',raw,gtin:raw,keys:[raw]}
  if(fmt==='QR_CODE'||fmt==='DATA_MATRIX') return {kind:'unverified',raw,keys:[]}
  if(['EAN_8','EAN_13','UPC_A'].includes(fmt)) return {kind:'invalid',raw,keys:[]}
  return {kind:'article',raw,keys:[raw]}
}
// A GTIN is shared across EAN/UPC and GS1 labels; no serial, URL or tracking metadata is stored.
export function inventoryCodeKey(code) {
  const market=marketplaceProduct(code.raw)
  if(market)return 'raw:'+(market.source==='Ozon'?'ozon:':'wb:')+market.id
  if(!code.raw||['invalid','qr-link'].includes(code.kind))return null
  const raw=code.gtin||code.raw
  if(validGtin(raw))return 'gtin:'+raw.padStart(14,'0')
  if(raw.length>200||/[\x00-\x1f\x7f]/.test(raw))return null
  return 'raw:'+raw
}
export function inventoryMatches(rows,code) {
  return catalogItems(rows).filter(item=>{
    const article=String(item.details.article||'').trim()
    return article && code.keys.some(key=>article===key || (code.gtin && validGtin(article) && article.padStart(14,'0')===code.gtin.padStart(14,'0')))
  })
}
const labels={gtin:'Товарный код GTIN',gs1:'GS1 / Data Matrix — GTIN',article:'Код или артикул (назначение не подтверждено)','qr-link':'QR со ссылкой — не открываем',unverified:'Код без подтверждённого товарного идентификатора',invalid:'Некорректный код'}
let loading
function decoder() {
  if(globalThis.ZXingBrowser) return Promise.resolve(globalThis.ZXingBrowser)
  if(!loading) loading=new Promise((resolve,reject)=>{
    const script=document.createElement('script')
    script.src=new URL('./zxing-browser.js',document.baseURI).href
    script.onload=()=>globalThis.ZXingBrowser?resolve(globalThis.ZXingBrowser):reject(Error('Декодер недоступен'))
    script.onerror=()=>reject(Error('Не удалось загрузить декодер'))
    document.head.append(script)
  }).catch(error=>{loading=null;throw error})
  return loading
}
export function mountInventory(host,rows,onReceipt,onCatalog,options={}) {
  host.innerHTML='<div class="inventory-screen"><h1>Умная инвентаризация</h1><p class="place-meta">Сканируйте код на товаре или этикетке.</p><button type="button" class="inventory-primary" data-camera>Сканировать камерой</button><video data-video playsinline muted hidden></video><button type="button" data-stop hidden>Остановить камеру</button><label class="inventory-photo">Распознать код на фото<input type="file" accept="image/*" data-photo></label><label class="inventory-photo">Фото предмета для ИИ<input type="file" accept="image/*" capture="environment" data-ai-photo></label><div data-ai-box class="inventory-external" hidden></div><form data-manual><label>Код или артикул<input type="text" data-code autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2048" placeholder="Код, ozon:123 или wb:123"></label><button>Найти</button></form><p data-status role="status"></p><div data-result></div><details><summary>Что пока поддерживается</summary><p>Коды запоминаются после подтверждения. Новая привязка требует интернета. Поиск GTIN в открытом справочнике выполняется по кнопке. Искусственный интеллект распознаёт предмет по фото после вашего подтверждения. Результаты — подсказки, не учётные данные.</p></details></div>'
  const el=sel=>host.querySelector(sel), video=el('[data-video]'), start=el('[data-camera]'), stop=el('[data-stop]'), status=el('[data-status]'), result=el('[data-result]'), input=el('[data-code]')
  let closed=false, generation=0, controls=null, matched=[], current=null, binding=null, choices=[], locations=[], productSuggestion=null, aiImage=null, aiSuggestion=null, aiBusy=false
  const aiBox=el('[data-ai-box]')
  function clearAI(){aiImage=null;aiSuggestion=null;aiBox.hidden=true;aiBox.replaceChildren()}
  function halt() {
    generation++; controls?.stop(); controls=null
    video.srcObject?.getTracks?.().forEach(track=>track.stop())
    video.srcObject=null;video.hidden=true;stop.hidden=true;start.disabled=false
  }
  const describe=row=>h([row.details.manufacturer,row.details.model,row.details.article].filter(Boolean).join(' · '))
  const footer='<button type="button" data-catalog>Открыть каталог</button><button type="button" data-again>Следующий код</button>'
  const heading=code=>{const market=marketplaceProduct(code.raw);return '<strong>'+h(market?market.source+' · '+market.id:labels[code.kind])+'</strong>'+(code.gtin?'<p>GTIN: '+h(code.gtin)+'</p>':'')}
  function chooser(query='') {
    choices=catalogItems(rows,{query}).slice(0,40)
    const list=result.querySelector('[data-choices]')
    if(!list)return
    list.innerHTML=choices.map((row,i)=>'<button type="button" class="inventory-match" data-bind="'+i+'"><strong>'+h(row.name)+'</strong><span>'+describe(row)+'</span><span>Привязать код ›</span></button>').join('')||'<p>Ничего не найдено.</p>'
  }
  async function renderBound(code,answer,turn) {
    binding=answer
    matched=catalogItems(rows).filter(row=>row.id===answer.itemId)
    const row=matched[0]
    result.innerHTML='<article class="place-details">'+heading(code)+
      (row&&answer.active!==false?'<p class="inventory-ok">✓ Код привязан</p><strong>'+h(row.name)+'</strong><span>'+describe(row)+'</span><div data-locations><p>Загружаем остатки…</p></div><button type="button" data-match="0">Приход в другое место</button>':'<p class="inventory-error">Код уже занят. Карточка недоступна на устройстве или в архиве. Сначала проверьте каталог.</p>')+
      '<button type="button" data-unbind>Отвязать код</button>'+footer+'</article>'
    if(!row||answer.active===false)return
    try {
      const found=await options.locations(row)
      if(closed||turn!==generation)return
      locations=found
      const box=result.querySelector('[data-locations]')
      if(!box)return
      box.innerHTML=locations.length?'<strong>Доступно по данным устройства</strong>'+locations.map((loc,i)=>'<button type="button" data-location="'+i+'" class="inventory-match"><strong>'+h(loc.warehouse)+'</strong><span>'+h(loc.place)+'</span><span>'+h(loc.quantity)+' · Пополнить ›</span></button>').join(''):'<p>Нет доступных складских остатков.</p>'
    }catch{if(!closed&&turn===generation&&result.querySelector('[data-locations]'))result.querySelector('[data-locations]').textContent='Остатки недоступны.'}
  }
  async function show(raw,format='') {
    halt();clearAI();const turn=generation,code=identifyCode(raw,format),key=inventoryCodeKey(code)
    current={raw,format,code,key};options.remember?.({raw,format})
    input.value=code.gtin||code.raw;binding=null;locations=[];productSuggestion=null
    status.textContent=''
    result.innerHTML='<article class="place-details">'+heading(code)+'<p>Проверяем код…</p></article>'
    let answer=null
    if(key) {
      try {
        answer=await options.request('lookup',key)
        if(closed||turn!==generation)return
        const fresh=await options.refreshRows()
        if(closed||turn!==generation)return
        rows=fresh
      }catch{if(closed||turn!==generation)return}
    }
    if(closed||turn!==generation)return
    if(answer?.status==='bound')return renderBound(code,answer,turn)
    matched=inventoryMatches(rows,code)
    const market=marketplaceProduct(code.raw)
    const external=code.gtin?'<div class="inventory-external"><button type="button" data-external>Найти товар во внешнем справочнике</button><small>Передаётся только GTIN, без серийного номера и данных склада.</small><div data-external-result></div></div>':
      market?'<div class="inventory-external"><strong>Карточка '+h(market.source)+'</strong><span>Артикул площадки: '+h(market.id)+'</span><a href="'+h(market.url)+'" target="_blank" rel="noopener noreferrer">Открыть товар на площадке ↗</a><p class="place-meta">Название и характеристики проверьте на странице товара.</p></div>':
      code.kind==='qr-link'?'<p class="place-meta">Неизвестный адрес не открывается автоматически.</p>':''
    const candidates=matched.length?'<p>Совпадение по артикулу (проверьте товар):</p>'+matched.map((row,i)=>'<button type="button" class="inventory-match" data-article="'+i+'"><strong>'+h(row.name)+'</strong><span>'+describe(row)+'</span><span>Выбрать ›</span></button>').join(''):''
    result.innerHTML='<article class="place-details">'+heading(code)+
      external+(key&&answer?.status==='unknown'?'<p class="inventory-attention">Код ещё не привязан.</p>'+candidates+'<label>Найти существующий товар<input type="search" data-find-item placeholder="Название, модель или артикул" autocomplete="off"></label><div data-choices></div><button type="button" data-new>Создать карточку товара</button>':
      (key?'<p class="inventory-attention">Связь с сервером недоступна. Привязка не проверена. Новые привязки возможны после подключения.</p>':'<p>Этот код нельзя привязать автоматически. Проверьте маркировку вручную.</p>')+
      matched.map((row,i)=>'<button type="button" class="inventory-match" data-match="'+i+'"><strong>'+h(row.name)+'</strong><span>'+describe(row)+'</span><span>Оформить приход ›</span></button>').join(''))+footer+'</article>'
    if(result.querySelector('[data-choices]'))chooser()
  }
  async function externalLookup(button) {
    if(!current?.code.gtin||!options.productLookup)return
    const turn=generation,gtin=current.code.gtin
    const box=result.querySelector('[data-external-result]')
    button.disabled=true;box.textContent='Ищем в открытом справочнике…'
    try {
      const answer=await options.productLookup(gtin)
      if(closed||turn!==generation)return
      if(answer?.status!=='found'||!answer.product?.name) {
        box.textContent=answer?.status==='incomplete'?'Код найден, но в справочнике недостаточно сведений о товаре. Создайте карточку вручную.':'Товар не найден. Можно создать карточку вручную или привязать существующую.'
        return
      }
      const product=answer.product
      if(!validGtin(product.gtin)||product.gtin.padStart(14,'0')!==gtin.padStart(14,'0'))throw Error('wrong product')
      const category=suggestCategory(product)
      const candidates=[...rows.values()].filter(r=>r.kind==='category'&&!r.deleted&&r.name.toLowerCase()===category.toLowerCase()&&ancestry(rows,r.id).valid&&!ancestry(rows,r.id).nodes.some(node=>node.archived||node.deleted))
      productSuggestion=productDraft(product,candidates.length===1?candidates[0].id:null)
      box.innerHTML='<div class="inventory-match"><strong>'+h(product.name)+'</strong>'+
        (product.brand?'<span>Бренд: '+h(product.brand)+'</span>':'')+
        (product.quantity?'<span>Упаковка: '+h(product.quantity)+'</span>':'')+
        (product.category?'<span>Категория источника: '+h(product.category)+'</span>':'')+
        (category?'<span class="inventory-attention">Предложение категории: '+h(category)+(candidates.length===1?'':' (выберите или создайте вручную)')+'</span>':'')+
        '<small>'+h(product.source)+' · данные требуют сверки с товаром</small></div><button type="button" data-use-product>Заполнить черновик карточки</button>'
    }catch{if(!closed&&turn===generation)box.textContent='Справочник недоступен или достигнут лимит запросов. Попробуйте позже.'}
    finally{if(!closed&&turn===generation)button.disabled=false}
  }
  async function bind(row) {
    if(!current?.key||!row)return
    if(!confirm('Привязать код к товару «'+row.name+'»?'))return
    const turn=generation,{key,raw,format}=current
    status.textContent='Сохраняем привязку…'
    result.querySelectorAll('button').forEach(b=>b.disabled=true)
    try{
      const answer=await options.request('bind',key,row.id)
      if(closed||turn!==generation)return
      if(answer.status==='conflict'){status.textContent='Код уже привязан к другому товару.';alert('Код уже занят другим товаром. Повторно проверим привязку.')}
      else if(answer.status!=='bound'){status.textContent='Карточка ещё не подтверждена сервером. Синхронизируйте каталог и повторите.';return}
      await show(raw,format)
    }catch{if(!closed&&turn===generation)status.textContent='Сохранение не подтверждено. Повторите поиск кода перед новой привязкой.'}
    finally{if(!closed&&turn===generation)result.querySelectorAll('button').forEach(b=>b.disabled=false)}
  }
  start.onclick=async()=>{
    halt();clearAI();const turn=generation
    start.disabled=true;stop.hidden=false;status.textContent='Подключение камеры…'
    try {
      if(!navigator.mediaDevices?.getUserMedia) throw Error('Камера недоступна в этом браузере')
      const lib=await decoder()
      if(closed||turn!==generation)return
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false})
      if(closed||turn!==generation){stream.getTracks().forEach(t=>t.stop());return}
      video.srcObject=stream;video.hidden=false;status.textContent='Наведите камеру на код.'
      const reader=new lib.BrowserMultiFormatReader()
      const current=await reader.decodeFromStream(stream,video,(r,e,c)=>{
        if(closed||turn!==generation){c?.stop();return}
        if(r){c?.stop();show(r.getText(),formatName(r.getBarcodeFormat()));}
      })
      if(closed||turn!==generation)current.stop();else controls=current
    } catch(e){if(!closed&&turn===generation){halt();status.textContent='Камера недоступна. Разрешите доступ или используйте фото / ручной ввод.'}}
  }
  stop.onclick=()=>{halt();status.textContent='Камера остановлена.'}
  el('[data-photo]').onchange=async e=>{
    const file=e.target.files?.[0];e.target.value=''
    if(!file)return
    halt();clearAI();const turn=generation
    if(file.size>20*1024*1024){status.textContent='Фото больше 20 МБ.';return}
    const url=URL.createObjectURL(file)
    status.textContent='Распознаём код на устройстве…'
    try {
      const lib=await decoder()
      const reader=new lib.BrowserMultiFormatReader()
      const r=await reader.decodeFromImageUrl(url)
      if(!closed&&turn===generation) show(r.getText(),formatName(r.getBarcodeFormat()))
    }catch{if(!closed&&turn===generation)status.textContent='Код не прочитан. Попробуйте более чёткое фото или ручной ввод.'}
    finally{URL.revokeObjectURL(url)}
  }
  el('[data-ai-photo]').onchange=async e=>{
    const file=e.target.files?.[0];e.target.value=''
    if(!file||aiBusy)return
    halt();clearAI();const turn=generation
    current=null;options.remember?.(null);result.replaceChildren();input.value=''
    if(file.size>20*1024*1024){status.textContent='Фото больше 20 МБ.';return}
    const url=URL.createObjectURL(file)
    try{
      const img=new Image();img.src=url;await img.decode()
      if(closed||turn!==generation)return
      const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight))
      const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale))
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height)
      aiImage=canvas.toDataURL('image/jpeg',.8)
      if(aiImage.length>1400000)aiImage=canvas.toDataURL('image/jpeg',.6)
      if(aiImage.length>1400000)throw Error('Фото слишком большое')
      aiBox.hidden=false
      aiBox.innerHTML='<img class="inventory-ai-preview" alt="Фото для распознавания"><small>Фото будет отправлено в OpenAI только по кнопке ниже. Это платный запрос. Не фотографируйте документы, людей и личные данные.</small><button type="button" class="inventory-primary" data-ai-send>Распознать с ИИ</button><button type="button" data-ai-cancel>Отменить</button><div data-ai-result></div>'
      aiBox.querySelector('img').src=aiImage;status.textContent=''
    }catch{if(!closed&&turn===generation)status.textContent='Не удалось открыть фото. Попробуйте JPEG или сделайте новый снимок.'}
    finally{URL.revokeObjectURL(url)}
  }
  aiBox.onclick=async e=>{
    const button=e.target.closest('button');if(!button)return
    if(button.hasAttribute('data-ai-cancel')){halt();clearAI();return}
    if(button.hasAttribute('data-ai-use')&&aiSuggestion){options.onNew?.(aiSuggestion);return}
    if(!button.hasAttribute('data-ai-send')||!aiImage||aiBusy)return
    if(!navigator.onLine){status.textContent='Распознавание ИИ требует интернета.';return}
    const turn=generation,box=aiBox.querySelector('[data-ai-result]')
    button.disabled=true;aiBusy=true;el('[data-ai-photo]').disabled=true
    box.textContent='ИИ изучает фотографию…'
    try{
      const answer=await options.photoLookup(aiImage)
      if(closed||turn!==generation)return
      aiImage=null
      const remaining=Number.isInteger(answer.remaining)?' · Осталось попыток: '+answer.remaining:''
      if(answer.status!=='found'||!answer.result?.name){box.textContent='Предмет не определён. Сделайте более чёткое фото или внесите вручную.'+remaining;return}
      const item=answer.result
      const candidates=[...rows.values()].filter(r=>r.kind==='category'&&!r.deleted&&r.name.toLowerCase()===String(item.category).toLowerCase()&&ancestry(rows,r.id).valid&&!ancestry(rows,r.id).nodes.some(node=>node.archived||node.deleted))
      aiSuggestion={name:item.name,manufacturer:item.manufacturer,model:item.model,article:item.article,parentId:candidates.length===1?candidates[0].id:null,attributes:item.attributes.map(a=>({...a,unit:''})),description:'Подсказка ИИ (требует проверки). Категория: '+[item.category,item.subcategory].filter(Boolean).join(' / ')+(item.marking?' · Маркировка: '+item.marking:'')}
      const fields=[['Категория',[item.category,item.subcategory].filter(Boolean).join(' / ')],['Производитель',item.manufacturer],['Модель',item.model],['Артикул',item.article],['Маркировка',item.marking],...item.attributes.map(a=>[a.name,a.value])]
      box.innerHTML='<strong class="inventory-attention">'+h(item.name)+'</strong><p class="inventory-attention">Предложение ИИ — проверьте по товару.</p>'+fields.map(([name,value])=>'<p>'+h(name)+': <span class="'+(value?'inventory-attention':'inventory-error')+'">'+h(value||'Не определено')+'</span></p>').join('')+(item.note?'<p>'+h(item.note)+'</p>':'')+'<small>'+h(remaining.replace(/^ · /,''))+'</small><button type="button" data-ai-use>Заполнить черновик карточки</button>'
    }catch(err){if(!closed&&turn===generation){aiImage=null;box.textContent=err.status===429?'Лимит испытаний достигнут.':'ИИ недоступен. Запрос мог быть учтён. Автоматического повтора нет.'}}
    finally{aiBusy=false;if(!closed)el('[data-ai-photo]').disabled=false}
  }
  el('[data-manual]').onsubmit=e=>{e.preventDefault();show(input.value)}
  result.oninput=e=>{if(e.target.matches('[data-find-item]'))chooser(e.target.value)}
  result.onclick=async e=>{
    const button=e.target.closest('button')
    if(!button)return
    if(button.hasAttribute('data-match')){const row=matched[Number(button.dataset.match)];if(row){options.remember?.(null);onReceipt(row)}}
    else if(button.hasAttribute('data-location')){const loc=locations[Number(button.dataset.location)];if(loc&&matched[0]){options.remember?.(null);onReceipt(matched[0],{warehouseId:loc.warehouseId,placeId:loc.placeId})}}
    else if(button.hasAttribute('data-bind'))await bind(choices[Number(button.dataset.bind)])
    else if(button.hasAttribute('data-article'))await bind(matched[Number(button.dataset.article)])
    else if(button.hasAttribute('data-unbind')&&binding&&current?.key){
      if(!confirm('Отвязать этот код? Сам товар и остатки не изменятся.'))return
      const turn=generation,{key,raw,format}=current
      button.disabled=true
      try{await options.request('unbind',key,binding.itemId);if(!closed&&turn===generation)await show(raw,format)}
      catch{if(!closed&&turn===generation){status.textContent='Отвязка не подтверждена. Проверьте код повторно.';button.disabled=false}}
    }
    else if(button.hasAttribute('data-external'))await externalLookup(button)
    else if(button.hasAttribute('data-use-product')&&productSuggestion)options.onNew?.(productSuggestion)
    else if(button.hasAttribute('data-new'))options.onNew?.()
    else if(button.hasAttribute('data-catalog'))onCatalog()
    else if(button.hasAttribute('data-again')){halt();current=null;options.remember?.(null);result.replaceChildren();input.value='';status.textContent='';input.focus()}
  }
  if(options.initial)void show(options.initial.raw,options.initial.format)
  const visibility=()=>{if(document.hidden)halt()}
  document.addEventListener('visibilitychange',visibility)
  return ()=>{closed=true;halt();document.removeEventListener('visibilitychange',visibility)}
}
// ZXing BarcodeFormat enum.
function formatName(n){return ({0:'AZTEC',1:'CODABAR',2:'CODE_39',3:'CODE_93',4:'CODE_128',5:'DATA_MATRIX',6:'EAN_8',7:'EAN_13',8:'ITF',9:'MAXICODE',10:'PDF_417',11:'QR_CODE',12:'RSS_14',13:'RSS_EXPANDED',14:'UPC_A',15:'UPC_E',16:'UPC_EAN_EXTENSION'})[n]||''}
