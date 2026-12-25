document.querySelectorAll('main details[open]').forEach(d=>d.open=false);
// El mapa y el selector electoral siguen disponibles para los 135 partidos.
;(()=>{
  const campo=document.querySelector('#buscar-partido')
  const filas=[...document.querySelectorAll('.unidades tbody tr')]
  const texto=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()
  const estado=document.querySelector('#coincidencias')
  campo.parentElement.hidden=false
  campo.oninput=()=>{
    const q=texto(campo.value)
    let n=0
    for(const tr of filas){
      tr.hidden=!texto(tr.cells[0].textContent).includes(q)
      if(!tr.hidden)n++
    }
    estado.textContent=q?n+' de '+filas.length:''
  }
  campo.onkeydown=e=>{
    if(e.key==='Enter'){
      const enlace=filas.find(f=>!f.hidden)?.querySelector('a')
      enlace?.focus()
      enlace?.click()
    }
  }
  const elegir=document.querySelector('#lugar')
  const limpiar=()=>{campo.value='';campo.oninput()}
  elegir.addEventListener('change',limpiar)
  document.querySelector('#limpiar').addEventListener('click',limpiar)
  document.querySelector('#mapa').addEventListener('click',e=>{
    if(e.target.closest('[data-zona],[data-label]'))limpiar()
  })
})();
(()=>{
  const uno=s=>document.querySelector(s),todos=s=>[...document.querySelectorAll(s)]
  const mapa=uno('#mapa'),estado=uno('#seleccion'),inicial=estado.textContent
  const limpiar=uno('#limpiar'),volver=uno('#volver'),lugar=uno('#lugar')
  const registros=new Map(todos('.unidades tr[data-id]').map(tr=>[tr.dataset.id,tr]))
  const nombres=ids=>ids.map(id=>registros.get(id).querySelector('a').dataset.nombre).join(' y ')
  function marcar(svg,ids){
    svg.classList.toggle('filtrado',!!ids.length)
    for(const el of svg.querySelectorAll('[data-zona],[data-label],[data-linea]')){
      const id=el.dataset.zona||el.dataset.label||el.dataset.linea
      el.classList.toggle('elegido',ids.some(k=>id.startsWith(k)||k.startsWith(id)))
    }
    // En el Gran Mendoza y el Gran San Juan hay departamentos de pocos píxeles.
    svg.querySelector('.ubicacion')?.remove()
    if(ids.length===1&&ids[0].length===5&&svg.getClientRects().length){
      const zona=svg.querySelector('[data-zona].elegido')
      const {x,y,width,height}=zona.getBBox()
      const matriz=zona.parentNode.transform.baseVal.consolidate().matrix
      if(Math.max(width,height)*matriz.a<48){
        const centro=new DOMPoint(x+width/2,y+height/2).matrixTransform(matriz)
        const aro=document.createElementNS(svg.namespaceURI,'circle')
        aro.setAttribute('class','ubicacion')
        aro.setAttribute('cx',centro.x)
        aro.setAttribute('cy',centro.y)
        aro.setAttribute('r',22)
        svg.append(aro)
      }
    }
  }
  function mostrar(seccion,ids){
    for(const panel of seccion.querySelectorAll('[data-resultado]'))panel.hidden=!ids.includes(panel.dataset.resultado)
  }
  const elecciones=uno('#elecciones')
  function elegir(ids,origen){
    const id=ids.length===1?ids[0]:'total'
    lugar.value=id
    mostrar(elecciones,[id])
    uno('#aviso-grupo').hidden=ids.length<=1
    marcar(uno('.electoral'),id==='total'?[]:ids)
    marcar(uno('.actual'),ids)
    for(const [clave,tr] of registros)tr.classList.toggle('activo',ids.includes(clave))
    const grupo=registros.get(id)?.closest('details.grupo')
    if(grupo&&!grupo.open){
      // Al desplegar una tabla más arriba, mantener a la vista los resultados.
      const arriba=grupo.getBoundingClientRect().bottom<=0
      const previo=elecciones.getBoundingClientRect().top
      grupo.open=true
      if(arriba)window.scrollBy(0,elecciones.getBoundingClientRect().top-previo)
    }
    estado.textContent=ids.length>2?origen.dataset.nombre:ids.length?nombres(ids):inicial
    limpiar.hidden=!ids.length
    volver.hidden=!origen
    if(origen){
      volver.href='#'+origen.closest('section').id
      volver.textContent=origen.closest('table')?'Volver a la tabla':'Volver al dato'
      volver.onclick=e=>{e.preventDefault();origen.focus({preventScroll:true});origen.scrollIntoView({block:'center'})}
      if(matchMedia('(max-width:960px)').matches||mapa.getBoundingClientRect().bottom>innerHeight) {
        mapa.focus({preventScroll:true});mapa.scrollIntoView({block:'center'})
      }
    }
  }
  for(const enlace of todos('[data-ids]'))enlace.onclick=e=>{
    e.preventDefault();elegir(enlace.dataset.ids.split(','),enlace)
  }
  limpiar.onclick=()=>elegir([])
  for(const svg of todos('.actual,.electoral'))svg.addEventListener('click',e=>{
    const objetivo=e.target.closest('[data-zona],[data-label]')
    if(!objetivo)return
    const id=objetivo.dataset.zona||objetivo.dataset.label
    elegir([id])
  })
  for(const tabla of todos('.unidades')){
    for(const th of tabla.querySelectorAll('thead th')){
      const boton=document.createElement('button')
      boton.textContent=th.textContent
      boton.dataset.col=th.cellIndex
      th.replaceChildren(boton)
      boton.onclick=()=>{
        const i=th.cellIndex
        const asc=th.hasAttribute('aria-sort')?th.getAttribute('aria-sort')==='descending':i===0
        tabla.querySelectorAll('[aria-sort]').forEach(h=>h.removeAttribute('aria-sort'))
        th.setAttribute('aria-sort',asc?'ascending':'descending')
        const cuerpo=tabla.tBodies[0],rows=[...cuerpo.rows]
        rows.sort((a,b)=>(asc?1:-1)*(i?Number(a.cells[i].dataset.n)-Number(b.cells[i].dataset.n):
          a.cells[i].textContent.localeCompare(b.cells[i].textContent,'es-AR')))
        cuerpo.append(...rows)
      }
    }
  }
  lugar.closest('label').hidden=false
  lugar.onchange=()=>elegir(lugar.value==='total'?[]:[lugar.value])
  elecciones.querySelector('details').ontoggle=()=>{
    if(lugar.value!=='total')marcar(uno('.electoral'),[lugar.value])
  }
  const regional=uno('#total-regional'),escenario=uno('#escenario')
  if(regional)regional.onclick=()=>{
    elegir([])
    elecciones.querySelector('details').open=true
    lugar.focus({preventScroll:true})
  }
  if(escenario){
    const simulacion=uno('#simulacion')
    escenario.closest('label').hidden=false
    escenario.onchange=()=>{
      const ambos=escenario.value==='ambos'
      simulacion.querySelector('.resultados').classList.toggle('individual',!ambos)
      mostrar(simulacion,ambos?['nuevo','resto']:[escenario.value])
    }
    escenario.onchange()
  }
  elegir([])
})()
