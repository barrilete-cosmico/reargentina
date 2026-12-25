;(()=>{
// El generador incorpora la configuración pública y las fichas aprobadas.
function iniciarMedicion(config) {
  const {sitio,website,tag,receptor,rutas,portales,eventos}=config
  const ruta=location.pathname
  if(location.origin!==sitio || !rutas.includes(ruta))return
  const ficha=portales.find(f=>f.ruta===ruta)
  const esFicha=r=>portales.some(f=>f.ruta===r)
  const clave='reargentina-visita-74'
  const claveCambio='reargentina-primer-cambio'
  const ventana=30*60*1000
  const canal=clasificar(document.referrer,sitio)
  let previo,cambio=false
  try{
    cambio=sessionStorage.getItem(claveCambio)==='1'
    previo=JSON.parse(sessionStorage.getItem(clave))
    sessionStorage.removeItem(clave)
  }catch{}
  const navegacion=performance.getEntriesByType('navigation')[0]?.type
  const recarga=navegacion==='reload'
  const retorno=navegacion==='back_forward'
  const codigo=location.hash.slice(1)
  const particular=ruta==='/' && (codigo.startsWith('ver=')||/^[\w-]{12}$/.test(codigo))
  const vigente=previo && Number.isFinite(previo.hora) && Date.now()>=previo.hora &&
    Date.now()-previo.hora<ventana && rutas.includes(previo.entrada) &&
    categorias.includes(previo.fuente)
  // El sitio no envía Referer. La intención de navegación se consume una sola vez.
  const interno=vigente && !particular && (retorno || (recarga && previo.ruta===ruta) ||
    ((!document.referrer || canal==='interno') && previo.destino===ruta))
  const datos={
    entrada:interno?previo.entrada:ruta,
    fuente:interno?previo.fuente:canal==='interno'?'directo':canal
  }
  if(ficha)datos.ficha=ruta
  else if(interno && esFicha(previo.ficha))datos.ficha=previo.ficha
  const origen=portales.find(f=>f.ruta===datos.ficha)
  if(ruta==='/' && interno && origen && acciones.includes(previo.accion) &&
    (codigo===origen[previo.accion] || (recarga && !codigo)))datos.accion=previo.accion

  function guardar(destino,accion=datos.accion){
    try{
      sessionStorage.setItem(clave,JSON.stringify({...datos,ruta,destino,accion,hora:Date.now()}))
    }catch{}
  }
  function enviar(name,extra){
    // Lista positiva, sin URL completa, títulos de documento, Referer ni identificadores de usuario.
    const payload={website,hostname:location.hostname,tag,url:ruta,title:ficha?'ReArgentina · Portal':'ReArgentina',referrer:'',
      data:{...datos,...extra}}
    if(name)payload.name=name
    try{
      fetch(receptor,{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',
        keepalive:true,redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'event',payload})}).catch(()=>{})
    }catch{}
  }
  guardar()
  enviar()
  document.addEventListener('click',e=>{
    const a=e.target.closest?.('a[href]')
    if(!a || e.defaultPrevented || e.button!==0 || a.hasAttribute('download'))return
    const url=new URL(a.href,location.href)
    if(url.origin!==sitio || !rutas.includes(url.pathname) || url.pathname===ruta)return
    const accion=ficha && url.pathname==='/' && acciones.find(k=>url.hash==='#'+ficha[k])
    if(accion)enviar(accion,{accion})
    if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey&&(!a.target||a.target==='_self'))
      guardar(url.pathname,accion||null)
  })

  if(ruta!=='/')return
  window.medir74=(nombre,valor)=>{
    if(!Object.hasOwn(eventos,nombre))return
    const [campo,...permitidos]=eventos[nombre]
    if(campo?!permitidos.includes(valor):valor!==undefined)return
    if(nombre==='primer_cambio'){
      if(cambio)return
      cambio=true
      try{sessionStorage.setItem(claveCambio,'1')}catch{}
    }
    // También puede abrirse un mapa compartido cambiando solo el fragmento.
    if(nombre==='abrir_enlace'){
      delete datos.ficha
      delete datos.accion
      datos.entrada='/'
    }
    if(nombre==='abrir_ejemplo' && (datos.accion!=='probar_simulacion'||origen?.id!==valor))
      delete datos.accion
    guardar()
    enviar(nombre,campo?{[campo]:valor}:undefined)
  }
}

const plataformas={
  chatgpt:['chatgpt.com','chat.openai.com'],
  perplexity:['perplexity.ai','www.perplexity.ai'],
  claude:['claude.ai'],
  gemini:['gemini.google.com'],
  copilot:['copilot.microsoft.com','copilot.cloud.microsoft','copilot.microsoft365.com'],
  x:['x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com','t.co']
}
const categorias=[...Object.keys(plataformas),'google','bing','otros','directo']
const acciones=['explorar_mapa','probar_simulacion']
function clasificar(referencia,sitio){
  if(!referencia)return 'directo'
  let url
  try{url=new URL(referencia)}catch{return 'directo'}
  if(!['https:','http:'].includes(url.protocol))return 'directo'
  if(url.origin===sitio)return 'interno'
  const host=url.hostname.replace(/\.(?=$)/,'')
  for(const [nombre,dominios] of Object.entries(plataformas))
    if(dominios.includes(host))return nombre
  if(/(^|\.)google\.(com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(host))return 'google'
  if(host==='bing.com'||host.endsWith('.bing.com'))return 'bing'
  return 'otros'
}

iniciarMedicion({"sitio":"https://reargentina.app","website":"93724131-cbd3-45da-ab2f-df3b8c299b01","tag":"prueba","receptor":"https://gateway.umami.is/api/send","rutas":["/","/catalogo/","/cuyo/","/mesopotamia/","/conurbano/","/patagonia/","/noa/","/nea/","/region-pampeana/","/litoral/","/region-centro/","/buenos-aires/","/caba/","/catamarca/","/chaco/","/chubut/","/cordoba/","/corrientes/","/entre-rios/","/formosa/","/jujuy/","/la-pampa/","/la-rioja/","/mendoza/","/misiones/","/neuquen/","/rio-negro/","/salta/","/san-juan/","/san-luis/","/santa-cruz/","/santa-fe/","/santiago-del-estero/","/tierra-del-fuego/","/tucuman/","/amba/","/gran-cordoba/","/gran-mendoza/","/gran-rosario/","/regiones/"],"portales":[{"ruta":"/cuyo/","id":"cuyo","explorar_mapa":"region=cuyo","probar_simulacion":"cuyo"},{"ruta":"/mesopotamia/","id":"mesopotamia","explorar_mapa":"region=mesopotamia","probar_simulacion":"mesopotamia"},{"ruta":"/conurbano/","id":"conurbano","explorar_mapa":"region=conurbano","probar_simulacion":"conurbano"},{"ruta":"/patagonia/","id":"patagonia","explorar_mapa":"region=patagonia","probar_simulacion":"patagonia"},{"ruta":"/noa/","id":"noa","explorar_mapa":"region=noa","probar_simulacion":"noa"},{"ruta":"/nea/","id":"nea","explorar_mapa":"region=nea","probar_simulacion":"nea"},{"ruta":"/region-pampeana/","id":"region-pampeana","explorar_mapa":"region=region-pampeana","probar_simulacion":"region-pampeana"},{"ruta":"/litoral/","id":"litoral","explorar_mapa":"region=litoral","probar_simulacion":"litoral"},{"ruta":"/region-centro/","id":"region-centro","explorar_mapa":"region=region-centro","probar_simulacion":"region-centro"},{"ruta":"/buenos-aires/","id":"buenos-aires","explorar_mapa":"provincia=06","probar_simulacion":"ejemplo=buenos-aires"},{"ruta":"/caba/","id":"caba","explorar_mapa":"provincia=02","probar_simulacion":"caba"},{"ruta":"/catamarca/","id":"catamarca","explorar_mapa":"provincia=10","probar_simulacion":"catamarca"},{"ruta":"/chaco/","id":"chaco","explorar_mapa":"provincia=22","probar_simulacion":"chaco"},{"ruta":"/chubut/","id":"chubut","explorar_mapa":"provincia=26","probar_simulacion":"chubut"},{"ruta":"/cordoba/","id":"cordoba","explorar_mapa":"provincia=14","probar_simulacion":"cordoba"},{"ruta":"/corrientes/","id":"corrientes","explorar_mapa":"provincia=18","probar_simulacion":"corrientes"},{"ruta":"/entre-rios/","id":"entre-rios","explorar_mapa":"provincia=30","probar_simulacion":"entre-rios"},{"ruta":"/formosa/","id":"formosa","explorar_mapa":"provincia=34","probar_simulacion":"formosa"},{"ruta":"/jujuy/","id":"jujuy","explorar_mapa":"provincia=38","probar_simulacion":"jujuy"},{"ruta":"/la-pampa/","id":"la-pampa","explorar_mapa":"provincia=42","probar_simulacion":"la-pampa"},{"ruta":"/la-rioja/","id":"la-rioja","explorar_mapa":"provincia=46","probar_simulacion":"la-rioja"},{"ruta":"/mendoza/","id":"mendoza","explorar_mapa":"provincia=50","probar_simulacion":"mendoza"},{"ruta":"/misiones/","id":"misiones","explorar_mapa":"provincia=54","probar_simulacion":"misiones"},{"ruta":"/neuquen/","id":"neuquen","explorar_mapa":"provincia=58","probar_simulacion":"neuquen"},{"ruta":"/rio-negro/","id":"rio-negro","explorar_mapa":"provincia=62","probar_simulacion":"rio-negro"},{"ruta":"/salta/","id":"salta","explorar_mapa":"provincia=66","probar_simulacion":"salta"},{"ruta":"/san-juan/","id":"san-juan","explorar_mapa":"provincia=70","probar_simulacion":"san-juan"},{"ruta":"/san-luis/","id":"san-luis","explorar_mapa":"provincia=74","probar_simulacion":"san-luis"},{"ruta":"/santa-cruz/","id":"santa-cruz","explorar_mapa":"provincia=78","probar_simulacion":"santa-cruz"},{"ruta":"/santa-fe/","id":"santa-fe","explorar_mapa":"provincia=82","probar_simulacion":"santa-fe"},{"ruta":"/santiago-del-estero/","id":"santiago-del-estero","explorar_mapa":"provincia=86","probar_simulacion":"santiago-del-estero"},{"ruta":"/tierra-del-fuego/","id":"tierra-del-fuego","explorar_mapa":"provincia=94","probar_simulacion":"tierra-del-fuego"},{"ruta":"/tucuman/","id":"tucuman","explorar_mapa":"provincia=90","probar_simulacion":"tucuman"},{"ruta":"/amba/","id":"amba","explorar_mapa":"region=amba","probar_simulacion":"amba"},{"ruta":"/gran-cordoba/","id":"gran-cordoba","explorar_mapa":"region=gran-cordoba","probar_simulacion":"ejemplo=gran-cordoba"},{"ruta":"/gran-mendoza/","id":"gran-mendoza","explorar_mapa":"region=gran-mendoza","probar_simulacion":"ejemplo=gran-mendoza"},{"ruta":"/gran-rosario/","id":"gran-rosario","explorar_mapa":"region=gran-rosario","probar_simulacion":"ejemplo=gran-rosario"}],"eventos":{"abrir_ejemplo":["ejemplo","cuyo","mesopotamia","conurbano","patagonia","noa","nea","region-pampeana","litoral","region-centro","buenos-aires","caba","catamarca","chaco","chubut","cordoba","corrientes","entre-rios","formosa","jujuy","la-pampa","la-rioja","mendoza","misiones","neuquen","rio-negro","salta","san-juan","san-luis","santa-cruz","santa-fe","santiago-del-estero","tierra-del-fuego","tucuman","amba","gran-cordoba","gran-mendoza","gran-rosario"],"abrir_enlace":[],"abrir_editor":["origen","nuevo","ejemplo","enlace","guardado"],"primer_cambio":["operacion","crear","mover","unir"],"ver_resultado":["vista","comparar","presidenciales","congreso"],"compartir":["formato","enlace","png"]}})
})()