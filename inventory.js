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
export function mountInventory(host,rows,onReceipt,onCatalog) {
  host.innerHTML='<div class="inventory-screen"><h1>Умная инвентаризация</h1><p class="place-meta">Сканируйте код на товаре или этикетке.</p><button type="button" class="inventory-primary" data-camera>Сканировать камерой</button><video data-video playsinline muted hidden></video><button type="button" data-stop hidden>Остановить камеру</button><label class="inventory-photo">Распознать код на фото<input type="file" accept="image/*" data-photo></label><form data-manual><label>Код или артикул<input type="text" data-code autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2048"></label><button>Найти</button></form><p data-status role="status"></p><div data-result></div><details><summary>Что пока поддерживается</summary><p>Поиск по заполненному артикулу в каталоге. Фото без кода и внешние справочники пока не подключены. Никаких автоматических приходов.</p></details></div>'
  const el=sel=>host.querySelector(sel), video=el('[data-video]'), start=el('[data-camera]'), stop=el('[data-stop]'), status=el('[data-status]'), result=el('[data-result]'), input=el('[data-code]')
  let closed=false, generation=0, controls=null, matched=[]
  function halt() {
    generation++; controls?.stop(); controls=null
    video.srcObject?.getTracks?.().forEach(track=>track.stop())
    video.srcObject=null;video.hidden=true;stop.hidden=true;start.disabled=false
  }
  function show(raw,format='') {
    halt()
    const code=identifyCode(raw,format)
    input.value=code.gtin||code.raw
    matched=inventoryMatches(rows,code)
    status.textContent=''
    result.innerHTML='<article class="place-details"><strong>'+h(labels[code.kind])+'</strong>'+(code.gtin?'<p>GTIN: '+h(code.gtin)+'</p>':'')+
      (matched.length?'<p>Проверьте соответствие товара перед приходом.</p>'+matched.map((row,i)=>'<button type="button" class="inventory-match" data-match="'+i+'"><strong>'+h(row.name)+'</strong><span>'+h([row.details.manufacturer,row.details.model,row.details.article].filter(Boolean).join(' · '))+'</span><span>Оформить приход ›</span></button>').join(''):'<p>Точный артикул в каталоге не найден. Проверьте карточку вручную; код не привязан автоматически.</p>')+
      '<button type="button" data-catalog>Открыть каталог</button><button type="button" data-again>Следующий код</button></article>'
  }
  start.onclick=async()=>{
    halt();const turn=generation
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
    halt();const turn=generation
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
  el('[data-manual]').onsubmit=e=>{e.preventDefault();show(input.value)}
  result.onclick=e=>{
    const button=e.target.closest('button')
    if(!button)return
    if(button.hasAttribute('data-match')){const row=matched[Number(button.dataset.match)];if(row)onReceipt(row)}
    else if(button.hasAttribute('data-catalog'))onCatalog()
    else if(button.hasAttribute('data-again')){result.replaceChildren();input.value='';status.textContent='';input.focus()}
  }
  const visibility=()=>{if(document.hidden)halt()}
  document.addEventListener('visibilitychange',visibility)
  return ()=>{closed=true;halt();document.removeEventListener('visibilitychange',visibility)}
}
// ZXing BarcodeFormat enum.
function formatName(n){return ({0:'AZTEC',1:'CODABAR',2:'CODE_39',3:'CODE_93',4:'CODE_128',5:'DATA_MATRIX',6:'EAN_8',7:'EAN_13',8:'ITF',9:'MAXICODE',10:'PDF_417',11:'QR_CODE',12:'RSS_14',13:'RSS_EXPANDED',14:'UPC_A',15:'UPC_E',16:'UPC_EAN_EXTENSION'})[n]||''}
