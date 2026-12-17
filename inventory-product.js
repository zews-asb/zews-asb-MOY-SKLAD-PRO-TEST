// Treat marketplace identifiers as product IDs only on a recognized product-card URL.
export function marketplaceProduct(raw) {
  const explicit=String(raw||'').match(/^(ozon|wb):([1-9]\d{0,14})$/i)
  if(explicit)return explicit[1].toLowerCase()==='ozon'?{source:'Ozon',id:explicit[2],url:'https://www.ozon.ru/product/'+explicit[2]+'/'}:{source:'Wildberries',id:explicit[2],url:'https://www.wildberries.ru/catalog/'+explicit[2]+'/detail.aspx'}
  let link
  try{link=new URL(raw)}catch{return null}
  if(link.protocol!=='https:'||link.username||link.password||link.port)return null
  let m
  if(['ozon.ru','www.ozon.ru'].includes(link.hostname)&&(m=link.pathname.match(/^\/product\/(?:[a-zA-Z0-9_%.-]+-)?([1-9]\d{0,14})\/?$/))) {
    return {source:'Ozon',id:m[1],url:'https://www.ozon.ru/product/'+m[1]+'/'}
  }
  if(['wildberries.ru','www.wildberries.ru'].includes(link.hostname)&&(m=link.pathname.match(/^\/catalog\/([1-9]\d{0,14})\/detail\.aspx\/?$/))) {
    return {source:'Wildberries',id:m[1],url:'https://www.wildberries.ru/catalog/'+m[1]+'/detail.aspx'}
  }
  return null
}
// A conservative category hint, not a model inference or an authoritative taxonomy.
const rules=[
  ['Крепёж',/\b(?:screws?|fasteners?|bolts?|nuts?|washers?|anchors?)\b|саморез|шуруп|болт|гайк|шайб|анкер|дюбел|закл[её]п/i],
  ['Электрика',/\b(?:electrical cable|circuit breaker|socket outlet|electrical wiring)\b|кабель|провод\b|автоматическ.{0,12}выключател|розетк|клемм/i],
  ['КИПиА и автоматика',/\b(?:pressure sensor|temperature sensor|controller|thermocouple)\b|датчик|термопар|манометр|контроллер/i],
  ['Инструменты',/\b(?:screwdriver|drill|wrench|pliers|hammer|tool set)\b|отв[её]ртк|шурупов[её]рт|дрель|плоскогуб|молоток|гаечн.{0,5}ключ/i],
  ['Сантехника',/\b(?:plumbing|pipe fittings|faucet)\b|сантехник|фитинг|смесител/i],
  ['Продукты питания',/\b(?:food|beverages|chocolate|biscuits)\b|продукт.{0,5}питан|шоколад|печенье|напиток/i],
  ['Бытовая химия',/\b(?:detergent|cleaning products|dishwashing)\b|моющ.{0,5}средств|стиральн.{0,5}порошок/i]
]
export function suggestCategory(product) {
  const match=rules.filter(([,test])=>test.test([product?.name,product?.category].filter(Boolean).join(' ')))
  // Multiple possible categories require a human choice.
  if(match.length===1)return match[0][0]
  if(!match.length&&product?.productType==='food')return 'Продукты питания'
  return ''
}
export function productDraft(product,parentId=null) {
  return {name:String(product.name||'').slice(0,120),parentId,
    attributes:[['Бренд',product.brand],['Количество в упаковке (по этикетке)',product.quantity]]
      .filter(([,value])=>typeof value==='string'&&value.trim()).map(([name,value])=>({name,value:value.slice(0,300),unit:''})),
    description:'Источник подсказки: '+product.source+'; GTIN '+product.gtin+'. Сведения требуют проверки.'}
}
