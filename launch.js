import { openNative } from './store.js'
import { mount } from './app.js'
import { openCatalog } from './catalog.js'
import { openPlaces } from './places.js'
import { openStock } from './stock.js'
import { connect } from './cloud.js'

export async function launch(root) {
  try {
    const [store, places, catalog] = await Promise.all([openNative(), openPlaces(), openCatalog()])
    const stock = await openStock()
    const cloud = connect(store, places, catalog, stock)
    mount(root, store, cloud, places, catalog, stock)
    cloud.start()
  } catch (error) {
    root.textContent = 'Ошибка локального хранилища. ' + error.message
  }
}
