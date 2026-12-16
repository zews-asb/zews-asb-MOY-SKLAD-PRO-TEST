const statusLine = document.querySelector('#offline-status')
const retry = document.querySelector('#offline-retry')
const update = document.createElement('button')
update.type = 'button'
update.textContent = 'Загрузить новую версию'
update.hidden = true
update.onclick = () => {
  if (document.querySelector('main form[data-catalog-form], main form[data-place-form], main form[data-edit], main form[data-receipt]') &&
      !window.confirm('Перезагрузить приложение? Несохранённые поля формы могут быть потеряны.')) return
  location.reload()
}
retry.after(update)
const pageVersion = document.querySelector('meta[name="app-version"]')?.content
const pageRevision = document.querySelector('meta[name="app-revision"]')?.content
let generation = 0
let checking

async function checkForUpdate() {
  if (checking || !navigator.onLine || !navigator.serviceWorker || !isSecureContext) return
  checking = true
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    await registration?.update()
  } catch {
    // The verified offline copy remains usable if the network is unavailable.
  } finally { checking = false }
}

async function prepare() {
  const turn = ++generation
  retry.hidden = true
  statusLine.textContent = 'Подготовка к работе без интернета…'
  let timer, channel, interval, lastController
  let expired = false
  try {
    if (!navigator.serviceWorker || !isSecureContext) throw Error('Откройте приложение по прямой HTTPS-ссылке в Safari или другом браузере.')
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Подключитесь к интернету и повторите подготовку.')), 45000)
    })
    async function verify() {
      await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'})
      void checkForUpdate()
      await navigator.serviceWorker.ready
      // The old release does not answer this probe. An updating worker
      // can take control while the page is already open.
      return new Promise((resolve,reject) => {
        function probe() {
          const controller = navigator.serviceWorker.controller
          if (!controller || controller === lastController || controller.state !== 'activated') return
          lastController = controller
          channel?.port1.close()
          channel = new MessageChannel()
          channel.port1.onmessage = e => {
            if (controller !== navigator.serviceWorker.controller) return
            if (e.data?.ready) {
              const newerVersion = pageVersion && e.data.version && e.data.version!==pageVersion
              const newerRevision = pageRevision && e.data.revision && e.data.revision!==pageRevision
              update.hidden = !(newerVersion || newerRevision)
              resolve()
            }
            else reject(Error('Офлайн-копия неполна. Откройте приложение с интернетом и повторите подготовку.'))
          }
          controller.postMessage('verify-offline',[channel.port2])
        }
        if(turn!==generation || expired)return
        probe()
        interval=setInterval(probe,1500)
      })
    }
    await Promise.race([verify(),timeout])
    if(turn===generation)statusLine.textContent='Готово к работе без интернета'
  } catch(error) {
    if(turn===generation){
      statusLine.textContent='Офлайн-запуск не подтверждён. '+(error.message||'Повторите подготовку при подключении к интернету.')
      retry.hidden=false
    }
  } finally {
    expired=true
    clearTimeout(timer)
    clearInterval(interval)
    channel?.port1.close()
  }
}
retry.onclick=prepare
navigator.serviceWorker?.addEventListener('controllerchange',prepare)
window.addEventListener('pageshow',checkForUpdate)
window.addEventListener('online',()=>{if(!retry.hidden)prepare();else void checkForUpdate()})
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkForUpdate()})
prepare()
