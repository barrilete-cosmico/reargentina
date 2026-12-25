// Reglas independientes de la interfaz. El código territorial es siempre una cadena.
function crearModelo(atlas) {
  const version = 'reargentina-1'
  const base = 'indec-2022-georef-' + atlas.meta.version + '-527'
  const anterior = 'reargentina-prototipo-c22-v1'
  const codes = new Set(atlas.units.map((u) => u[0]))
  const norm = (s) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ')
  const ensure = (v, msg) => {
    if (!v) throw new Error(msg)
  }
  const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
  const incompatible = 'El mapa usa otra versión de los datos.'
  function validate(map, current) {
    ensure(record(map) && record(map.by) && record(map.groups), 'La estructura del mapa no es válida.')
    const keys = Object.keys(map.groups),
      names = new Set()
    ensure(keys.length > 0 && keys.length <= 600, 'Cantidad de provincias fuera de rango.')
    for (const id of keys) {
      const group = map.groups[id]
      ensure(
        (Object.hasOwn(atlas.provinces, id) || /^n[1-9]\d{0,8}$/.test(id) || id === 'pending') &&
          record(group),
        'Código de provincia desconocido.',
      )
      ensure(
        typeof group.name === 'string' &&
          group.name.length <= 45 &&
          norm(group.name) &&
          !/[\x00-\x1f]/.test(group.name),
        'Nombre de provincia no válido.',
      )
      ensure(typeof group.color === 'string' && /^#[\da-f]{6}$/i.test(group.color), 'Color no válido.')
      const name = norm(group.name)
      ensure(
        !names.has(name) && (name === 'sin asignar') === (id === 'pending'),
        'Nombre de provincia repetido o reservado.',
      )
      names.add(name)
    }
    ensure(
      typeof current === 'string' && Object.hasOwn(map.groups, current),
      'Provincia activa no válida.',
    )
    const ids = Object.keys(map.by)
    ensure(
      ids.length === codes.size && ids.every((id) => codes.has(id)),
      'Faltan unidades o hay códigos desconocidos.',
    )
    for (const id of ids)
      ensure(
        typeof map.by[id] === 'string' && Object.hasOwn(map.groups, map.by[id]),
        'Hay territorios sin un destino válido.',
      )
    ensure(
      !map.groups.pending || Object.values(map.by).includes('pending'),
      'El grupo sin asignar está vacío.',
    )
    return true
  }
  // JSON.parse por sí solo conservaría la última aparición de una clave repetida.
  function checkKeys(text) {
    const stack = []
    let last
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}:]/g)) {
      if (token === '{') stack.push(new Set())
      else if (token === '}') stack.pop()
      else if (token === ':') {
        const key = JSON.parse(last)
        ensure(!stack.at(-1).has(key), 'El archivo contiene un código o campo repetido.')
        stack.at(-1).add(key)
      } else last = token
    }
  }
  function read(text) {
    ensure(typeof text === 'string' && text.length <= 1000000, 'El archivo es demasiado grande.')
    const raw = JSON.parse(text)
    checkKeys(text)
    ensure(
      raw && (raw.version === anterior || (raw.version === version && raw.base === base)),
      incompatible,
    )
    validate(raw.map, raw.id)
    const groups = Object.fromEntries(
      Object.entries(raw.map.groups).map(([id, { name, color }]) => [id, { name: name.trim(), color }]),
    )
    return { map: { groups, by: raw.map.by }, id: raw.id }
  }
  function write(map, id) {
    validate(map, id)
    return JSON.stringify({ version, base, id, map })
  }
  function stats(rows) {
    let people = 0,
      area10 = 0,
      known = 0,
      areas = 0
    for (const [, , p, s] of rows) {
      if (Number.isFinite(p)) {
        people += p
        known++
      }
      if (Number.isFinite(s)) {
        area10 += s
        areas++
      }
    }
    return {
      count: rows.length,
      people,
      known,
      area: area10 / 10,
      areas,
      density: area10 && areas === rows.length && known === rows.length ? (people * 10) / area10 : null,
    }
  }
  function disconnected(ids) {
    const missing = new Set(ids)
    if (missing.size <= 1) return false
    const queue = [ids[0]]
    missing.delete(ids[0])
    while (queue.length)
      for (const next of atlas.adj[queue.pop()]) if (missing.delete(next)) queue.push(next)
    return missing.size > 0
  }
  function transfer(map, ids, target, remove) {
    const out = structuredClone(map),
      delta = {}
    ensure(Object.hasOwn(map.groups, target) && target !== 'pending', 'Elegí una provincia de destino.')
    const selected = new Set(ids)
    for (const [id, , p] of atlas.units) {
      if (!selected.delete(id)) continue
      const src = map.by[id]
      if (src === target) continue
      delta[src] = (delta[src] || 0) - p
      delta[target] = (delta[target] || 0) + p
      out.by[id] = target
    }
    ensure(!selected.size, 'Código no válido.')
    const occupied = new Set(Object.values(out.by))
    if (remove) {
      ensure(
        remove !== target && !occupied.has(remove),
        'La provincia de origen todavía tiene territorios.',
      )
      delete out.groups[remove]
    }
    // Solo se eliminan los orígenes del traslado. Las provincias recién creadas pueden estar vacías.
    for (const id of Object.keys(delta)) {
      if (id !== target && !occupied.has(id)) delete out.groups[id]
    }
    validate(out, target)
    const warnings = Object.keys(delta).filter(
      (k) =>
        k !== 'pending' &&
        out.groups[k] &&
        disconnected(Object.keys(out.by).filter((id) => out.by[id] === k)),
    )
    return { out, delta, warnings }
  }
  return { version, base, anterior, norm, validate, read, write, stats, disconnected, transfer }
}
if (typeof module !== 'undefined') module.exports = crearModelo

function crearMapaBase({ units, provinces }) {
  // Las posiciones alternan tonos en una o dos filas. Los códigos son jurisdicciones INDEC.
  const tonos = [
    ['Azul', '#72acd7', ['06', '50', '86']],
    ['Durazno', '#efaa88', ['30', '54', '62']],
    ['Celeste', '#8ecad7', ['26', '38', '90']],
    ['Rosa', '#e7899b', ['02', '10', '74']],
    ['Verde', '#8dc9a7', ['42', '58', '82']],
    ['Violeta', '#a99bda', ['18', '34', '94']],
    ['Amarillo', '#f0cb79', ['46', '66', '78']],
    ['Lila', '#d4b3dc', ['14', '22', '70']],
  ]
  const original = Object.fromEntries(
    tonos.flatMap(([, color, codigos]) => codigos.map((id) => [id, color])),
  )
  const base = () => ({
    groups: Object.fromEntries(
      Object.keys(provinces).map((id) => [id, { name: provinces[id], color: original[id] }]),
    ),
    by: Object.fromEntries(units.map(([id]) => [id, id.slice(0, 2)])),
  })

  // También se guardaba el mapa sin editar al explorar. Actualizar solo esa copia intacta.
  const anterior = {
    '02': '#df7f90',
    '06': '#438deb',
    10: '#e7ae81',
    14: '#a394e4',
    18: '#f4bc68',
    22: '#80cab9',
    26: '#f8c580',
    30: '#81ccb4',
    34: '#dec0eb',
    38: '#80cfce',
    42: '#edab94',
    46: '#f2cb73',
    50: '#74c9bd',
    54: '#ee9385',
    58: '#9eb7e6',
    62: '#78c6be',
    66: '#f1a67c',
    70: '#a997df',
    74: '#9dc6ed',
    78: '#98b8ed',
    82: '#ef9a89',
    86: '#8dbfe1',
    90: '#98d3a0',
    94: '#b693cf',
  }
  function restaurarMapa(map) {
    const ids = Object.keys(anterior)
    const intacto =
      Object.keys(map.groups).length === ids.length &&
      ids.every((id) => map.groups[id]?.name === provinces[id] && map.groups[id].color === anterior[id]) &&
      units.every(([id]) => map.by[id] === id.slice(0, 2))
    return intacto ? base() : map
  }
  return {
    base,
    restaurarMapa,
    palette: tonos.map(([, color]) => color),
    colorNames: tonos.map(([name]) => name),
  }
}
if (typeof module !== 'undefined') module.exports = crearMapaBase

async function iniciar71(atlas) {
  const host = document.getElementById('ra-atlas'),
    $ = (s) => host.querySelector(s),
    svg = $('.atlas')
  
  const { units, provinces, land, isles, frontiers } = atlas
  const model = crearModelo(atlas),
    { norm, stats } = model
  const embedded = false
// Solo se pasan categorías cerradas a Umami. Ningún objeto de la aplicación.
const medir42 = (nombre,valor)=>window.medir74?.(nombre,valor)

// Comparar el estado antes y después de una acción explícita. El arranque,
// el historial y el redibujado de un mapa no pasan por esta función.
function vista42() {
  if (elecciones.abierta) return elecciones.contexto().section === 'congress' ? 'congreso' : 'presidenciales'
  if (comparing) return 'comparar'
  if (edit && !readonly && !enInicio()) return 'editor'
  return ''
}
function navegar42(fn) {
  const antes = vista42()
  const anterior = active
  const origen = !readonly ? 'nuevo' : llegada4 ? 'enlace' : 'ejemplo'
  const resultado = fn()
  const despues = vista42()
  if (despues === 'editor') {
    if (active !== anterior) medir42('abrir_editor', origen)
    else if (antes !== 'editor') medir42('abrir_editor', 'guardado')
  } else if (despues && antes !== despues) medir42('ver_resultado', despues)
  return resultado
}


  host.classList.toggle('embedded', embedded)
  const icons = {
    vote: 'M4 11H2v10h20V11h-2M6 15h12M12 14l-7-7 6-6 8 8-5 5M10 7l2 2 2-3',
    house: 'M2 9h20L12 3 2 9ZM5 12v6m5-6v6m4-6v6m5-6v6M2 21h20',
    territory: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15',
    panelOpen: 'M3 4h18v16H3zM9 4v16m5-11 3 3-3 3',
    panelClose: 'M3 4h18v16H3zM9 4v16m8-11-3 3 3 3',
    compare: 'M3 4h7v16H3zM14 4h7v16h-7zM6 8h1m10 8h1',
    share: 'M12 15V3m-5 5 5-5 5 5M4 12v8h16v-8',
    copy: 'M8 8h13v13H8zM16 5V3H3v13h2',
    link: 'M10 14l4-4m-6 1-2 2a4 4 0 0 0 6 6l3-3M9 8l3-3a4 4 0 0 1 6 6l-2 2',
    picture: 'M3 4h18v16H3zM3 17l6-6 5 5 3-3 4 4M16 8a1.2 1.2 0 1 0 .01 0',
    table: 'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11',
    swap: 'M4 8h16l-4-4m4 12H4l4 4',
    focus:
      'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 1v5m0 12v5M1 12h5m12 0h5M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    compass: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M16 8l-2.5 5.5L8 16l2.5-5.5Z',
    pen: 'M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1ZM14 6l4 4',
    undo: 'M9 5 3 11l6 6M3 11h11q7 0 7 8',
    redo: 'M15 5l6 6-6 6m6-6H10q-7 0-7 8',
    down: 'm6 9 6 6 6-6',
    right: 'm9 6 6 6-6 6',
    left: 'm15 6-6 6 6 6',
    folder: 'M3 7V5h7l2 3h9v12H3ZM3 10h18',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    layers: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5',
    plus: 'M5 12h14M12 5v14',
    minus: 'M5 12h14',
    fit: 'M3 9V4h6m6 0h6v5m0 6v5h-6m-6 0H3v-5',
    sort: 'M6 4v16m-4-4 4 4 4-4m7 4V4m-4 4 4-4 4 4',
    x: 'M6 6l12 12M6 18 18 6',
    ok: 'm4 12 5 5L20 6',
    reset: 'M4 10a8 8 0 1 1 2 8M4 4v6h6',
    blank: 'M4 3h16v18H4z',
    save: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    load: 'M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5',
    traslado314:'M3 7h17l-4-4m4 4-4 4M21 17H4l4-4m-4 4 4 4',
    merge: 'M4 20v-3l8-8v-6m8 17v-3l-5-5M7 8l5-5 5 5',
    brush: 'M13 15 21 5c1-2-1-3-3-2L8 11zm-5-3q-5 0-5 6l-2 3q11 1 11-6Z',
    hand: 'M7 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-7a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v8q0 7-7 7-4 0-6-4L2 12q0-3 3-2Z',
    info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.2',
    trash: 'M3 6h18M9 3h6M5 6l1 15h12l1-15M10 9v8m4-8v8',
  }
  const ic = (n) =>
    n
      ? '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
        icons[n] +
        '"/></svg>'
      : ''
  const esc = (x) =>
    String(x)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const btn = (a, i, t = '', c = '', opt = '') =>
    '<button type="button" data-do="' + a + '" class="' + c + '" ' + opt + '>' + ic(i) + t + '</button>'
  const sq = (a, i, t, opt = '') => btn(a, i, '', 'square', 'aria-label="' + t + '" ' + opt)
  const fmt = (v, n = 0) =>
    Number.isFinite(v) ? v.toLocaleString('es-AR', { maximumFractionDigits: n }) : 'Sin dato'
  const dot = (c) => '<i class="dot" style="--sw:' + c + '"></i>'
  const { base, restaurarMapa, palette, colorNames } = crearMapaBase(atlas)
  const all = units.reduce((v, u) => v + u[2], 0),
    unit = Object.fromEntries(units.map((u) => [u[0], u])),
    key = 'reargentina-mapas'
  let state = base(),
    current = '06',
    detail = null,
    edit = false,
    paint = false,
    selected = new Set(),
    prior = [],
    later = [],
    fullRanking = false,
    fullSelection = false,
    ascending = false,
    showOriginal = false,
    provinceLabels = true,
    unitLabels = true,
    borders = true,
    color = palette[1],
    timer,
    modal = '',
    num = 1

  const strokes = [],
    undone = []
  let draftDestination = null
  let receipt = null
  function resetSelection() {
    receipt = null
    limpiarOperacion314()
    fullSelection = false
    selected.clear()
    strokes.length = undone.length = 0
  }
  function rememberSelection() {
    receipt = null
    strokes.push(new Set(selected))
    if (strokes.length > 100) strokes.shift()
    undone.length = 0
  }
  function selectionHistory(from, to) {
    to.push(selected)
    selected = from.pop()
    draw()
  }
  const data = (k) => units.filter((u) => state.by[u[0]] === k),
    sum = (arr, n) => arr.reduce((s, u) => s + u[n], 0)
  const type = (id) =>
    id.startsWith('06') ? 'Partido' : id.startsWith('02') ? 'Comuna' : 'Departamento'
  const gname = (id) => esc(state.groups[id]?.name || '')
  const pressed = (v) => 'aria-pressed="' + v + '"'
  const options = (k, exclude) =>
    Object.keys(state.groups)
      .filter((id) => id !== exclude && id !== 'pending')
      .sort((a, b) => gname(a).localeCompare(gname(b), 'es'))
      .map(
        (id) =>
          '<option value="' + id + '" ' + (id === k ? 'selected' : '') + '>' + gname(id) + '</option>',
      )
      .join('')
  let saveProblem = '',
    allowSave = true
  function toMove(){
    return [...selected].filter(id=>state.by[id]!==draftDestination)
  }
  // Formato 2. Los códigos censales son estables aunque cambie el orden del atlas.
const sitioPublico = 'https://reargentina.app/'
const avisoLargo = 2000
function linkBase(){return location.href.split('#')[0].split('?')[0]}
function base64Url(bytes) {
  let raw = ''
  for (const b of bytes) raw += String.fromCharCode(b)
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
async function encodedLink(item, baseURL = linkBase()) {
  const { map, title, focus } = item
  model.validate(map, focus)
  const changes = []
  for (const id of Object.keys(original.groups)) {
    if (!Object.hasOwn(map.groups, id)) changes.push([id])
  }
  for (const [id, { name, color }] of Object.entries(map.groups)) {
    const old = original.groups[id]
    if (old?.name !== name || paletaPublica[id] !== color) changes.push([id, name, color])
  }
  const transfers = new Map()
  for (const [id] of units) {
    const dest = map.by[id]
    if (original.by[id] !== dest) transfers.set(dest, (transfers.get(dest) || '') + id)
  }
  const data = JSON.stringify([model.base, title, focus, changes, [...transfers]])
  const bytes = new TextEncoder().encode(data)
  const prefix = baseURL + '#ver='
  if (typeof CompressionStream === 'function' && typeof DecompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    if (compressed.length < bytes.length) return prefix + '2z.' + base64Url(compressed)
  }
  return prefix + '2j.' + base64Url(bytes)
}
async function linkData(text, compressed) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw Error()
  const raw = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  if (!compressed) return JSON.parse(decoder.decode(bytes))
  // Limitar la salida mientras se descomprime, antes de construir el JSON.
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let size = 0,
    result = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 256000) {
      await reader.cancel()
      throw Error()
    }
    result += decoder.decode(value, { stream: true })
  }
  return JSON.parse(result + decoder.decode())
}
function applyChanges(map, changes, transfers) {
  if (
    !Array.isArray(changes) ||
    changes.length > 624 ||
    !Array.isArray(transfers) ||
    transfers.length > units.length
  )
    throw Error()
  const groups = new Set(),
    moved = new Set()
  for (const change of changes) {
    if (!Array.isArray(change)) throw Error()
    const [id, name, color] = change
    if (
      typeof id !== 'string' ||
      groups.has(id) ||
      !(Object.hasOwn(original.groups, id) || id === 'pending' || /^n[1-9]\d{0,8}$/.test(id))
    )
      throw Error()
    groups.add(id)
    if (change.length === 1 && Object.hasOwn(original.groups, id)) delete map.groups[id]
    else if (change.length === 3) map.groups[id] = { name, color }
    else throw Error()
  }
  for (const transfer of transfers) {
    if (!Array.isArray(transfer) || transfer.length !== 2) throw Error()
    const [dest, codes] = transfer
    if (
      typeof codes !== 'string' ||
      !codes.length ||
      codes.length % 5 ||
      codes.length > units.length * 5
    )
      throw Error()
    for (let n = 0; n < codes.length; n += 5) {
      const id = codes.slice(n, n + 5)
      if (!Object.hasOwn(map.by, id) || moved.has(id)) throw Error()
      moved.add(id)
      map.by[id] = dest
    }
  }
}
async function decodeLink(text) {
  if (text.length > 350000) throw Error()
  const map = base()
  let title, focus
  for(const [id,color] of Object.entries(paletaPublica)) map.groups[id].color=color
  if (/^2[zj]\./.test(text)) {
    const data = await linkData(text.slice(3), text[1] === 'z')
    if (!Array.isArray(data) || data.length !== 5 || data[0] !== model.base) throw Error()
    title = data[1]
    focus = data[2]
    applyChanges(map, data[3], data[4])
  } else {
    // Enlaces del prototipo inicial, con índices del atlas y provincias completas.
    if (text.length > 120000) throw Error()
    const { v, t, g, i, d } = await linkData(text, false)
    if (v !== model.base || !Array.isArray(d) || d.length > units.length) throw Error()
    title = t
    focus = i
    map.groups = g
    const seen = new Set()
    for (const [n, dest] of d) {
      if (!Number.isInteger(n) || !units[n] || seen.has(n)) throw Error()
      seen.add(n)
      map.by[units[n][0]] = dest
    }
  }
  if (typeof title !== 'string') throw Error()
  model.validate(map, focus)
  return { map, title: safeTitle(title), id: randomKey(), focus }
}

  const paletaPublica={"10":"#df7f90","14":"#dec0eb","18":"#a394e4","22":"#dec0eb","26":"#8dbfe1","30":"#edab94","34":"#a394e4","38":"#8dbfe1","42":"#98d3a0","46":"#f2d892","50":"#5893c9","54":"#edab94","58":"#98d3a0","62":"#edab94","66":"#f2d892","70":"#dec0eb","74":"#df7f90","78":"#f2d892","82":"#98d3a0","86":"#5893c9","90":"#8dbfe1","94":"#a394e4","02":"#df7f90","06":"#5893c9"}
  const original = base()
const baseline = { id: 'original', title: 'Mapa original', map: original, focus: '06' }
const randomKey = () => 's' + Math.random().toString(36).slice(2, 12)
const freshNumber = () => {
  let n
  do n = 1 + Math.floor(Math.random() * 999999990)
  while (library.some((s) => s.map.groups['n' + n]) || state.groups['n' + n])
  return n
}
const demoMode = /*PROTOTIPO*/ false
function examples() {
  function demo(id, title, group, name, color, ids) {
    const temp = base()
    temp.groups[group] = { name, color }
    return { id, title, focus: group, map: model.transfer(temp, ids, group).out }
  }
  return [
    demo('plata', 'Gran La Plata', 'n1', 'Gran La Plata', palette[5], ['06441', '06098', '06245']),
    demo('parana', 'Corredor del Paraná', 'n2', 'Paraná Sur', palette[6], ['06763', '82084']),
  ]
}
function userScenarios(items) {
  if (demoMode || !items.some(({ id }) => id === 'plata' || id === 'parana')) return items
  // La primera publicación guardaba las dos muestras junto con las propuestas.
  // Explorar cambia el foco, pero cualquier cambio de título o mapa debe conservarse.
  const samples = examples()
  return items.filter((item) => {
    const sample = samples.find((s) => s.id === item.id && s.title === item.title)
    if (!sample) return true
    const { groups, by } = item.map
    return (
      Object.keys(groups).length !== Object.keys(sample.map.groups).length ||
      Object.entries(sample.map.groups).some(
        ([id, group]) => groups[id]?.name !== group.name || groups[id]?.color !== group.color,
      ) ||
      units.some(([id]) => by[id] !== sample.map.by[id])
    )
  })
}
function argentinaActual(){
  return {id:'inicio',title:'Argentina actual',map:base(),focus:'06'}
}
let library = demoMode ? examples() : []
const enInicio = () => active.id === 'inicio'
let active = library[0] || argentinaActual(),
  readonly = false,
  comparing = demoMode,
  side = 'b',
  pair,
  previous = null,
  inspect = null,


  deferred = null,
  editingId = ''
const entry = (id) =>
  id === 'original' ? baseline : active.id === id ? active : readonly && otro4?.id===id ? otro4 : library.find((i) => i.id === id)
const safeTitle = (s) =>
  String(s || '')
    .replace(/[\x00-\x1f]/g, ' ')
    .trim()
    .slice(0, 55) || 'Mi Argentina'
function uniqueTitle(s, exclude) {
  const used = new Set([baseline, ...library.filter((i) => i.id !== exclude)].map((i) => norm(i.title)))
  const name = safeTitle(s)
  let title = name,
    i = 2
  while (used.has(norm(title))) title = name.slice(0, 49) + ' (' + i++ + ')'
  return title
}
function remember() {
  if (!readonly) {
    active.map = state
    active.focus = current
    if(!comparing)active.nivel4=alcanceMapa4==='pais'&&!detail?'pais':'provincia'
  }
}
function save() {
  if (readonly || enInicio()) return
  remember()
  return guardarBiblioteca()
}
function guardarBiblioteca() {
  if (readonly || !allowSave || !library.length) return
  try {
    if (embedded) {
      const payload = { ...active, map: state }
      if (JSON.stringify(payload).length < 14700)
        window.openai
          ?.setWidgetState?.({ modelContent: { escenario: active.title }, privateContent: payload })
          ?.catch(() => {})
    } else localStorage.setItem(key, JSON.stringify({ items: library, active: enInicio() ? null : active.id }))
    saveProblem = ''
  } catch {
    saveProblem = 'No se pudo guardar en este navegador. Descargá el archivo editable.'
  }
  $('.sinGuardar').hidden = !saveProblem
  return !embedded && !saveProblem
}
function acceptItem(obj) {
  if (!obj || !/^s[a-z0-9]+$|^plata$|^parana$/.test(obj.id) || typeof obj.title !== 'string')
    throw Error()
  model.validate(obj.map, obj.focus)
  return obj
}
function savedDemo(obj) {
  const item = acceptItem(structuredClone(obj))
  library = [item, ...library.filter((i) => i.id !== item.id)]
  active = item
}
try {
  if (embedded) {
    const saved = window.openai?.widgetState?.privateContent
    if (saved) savedDemo(saved)
  } else {
    const stored = JSON.parse(localStorage.getItem(key))
    if (stored) {
      const items = stored.items.map(acceptItem)
      if (!items.length || new Set(items.map((i) => i.id)).size !== items.length) throw Error()
      const kept = userScenarios(items)
      if (kept.length) {
        library = kept
        active = library.find(i=>i.id===stored.active) || argentinaActual()
      }
    }
  }
} catch {
  allowSave = false
  saveProblem = 'Guardado local no disponible. Descargá el archivo editable.'
  $('.sinGuardar').hidden = false
}
const datosEleccion = {"base":"indec-2022-georef-13.0.0-527","cargo":"Presidente y vicepresidente","denominador":"positivos","escrutinio":"provisorio","fecha":"2023-10-22","formato":1,"fuente":"https://www.argentina.gob.ar/sites/default/files/2023_generales_1.zip","fueraDelMapa":[{"distrito":24,"mesas":1,"mesasEnCero":0,"motivo":"Fuera de la cartografía editable","nombre":"Antártida Argentina","provincia":"94","seccion":3,"votos":{"132":44,"133":6,"134":8,"135":137,"136":4,"COMANDO":0,"EN BLANCO":1,"IMPUGNADO":0,"NULO":1,"RECURRIDO":0}}],"fuerzas":{"132":{"candidato":"Patricia Bullrich","nombre":"JUNTOS POR EL CAMBIO"},"133":{"candidato":"Juan Schiaretti","nombre":"HACEMOS POR NUESTRO PAIS"},"134":{"candidato":"Sergio Massa","nombre":"UNION POR LA PATRIA"},"135":{"candidato":"Javier Milei","nombre":"LA LIBERTAD AVANZA"},"136":{"candidato":"Myriam Bregman","nombre":"FRENTE DE IZQUIERDA Y DE TRABAJADORES - UNIDAD"}},"id":"ar-2023-presidente-general-provisorio","otros":["EN BLANCO","NULO","IMPUGNADO","RECURRIDO","COMANDO"],"sha256":"2562b18c741ba5740d264e5328f206cb25f709ed0a4f8cf962f301e423e79c6b","unidades":{"10007":{"mesas":21,"mesasEnCero":2,"votos":{"132":647,"133":150,"134":1965,"135":846,"136":27,"COMANDO":14,"EN BLANCO":473,"IMPUGNADO":0,"NULO":9,"RECURRIDO":0}},"10014":{"mesas":16,"mesasEnCero":1,"votos":{"132":914,"133":74,"134":893,"135":252,"136":28,"COMANDO":16,"EN BLANCO":228,"IMPUGNADO":0,"NULO":8,"RECURRIDO":1}},"10021":{"mesas":52,"mesasEnCero":2,"votos":{"132":2700,"133":430,"134":4652,"135":3102,"136":154,"COMANDO":16,"EN BLANCO":771,"IMPUGNADO":0,"NULO":80,"RECURRIDO":7}},"10028":{"mesas":7,"mesasEnCero":0,"votos":{"132":270,"133":38,"134":380,"135":356,"136":18,"COMANDO":76,"EN BLANCO":140,"IMPUGNADO":13,"NULO":17,"RECURRIDO":2}},"10035":{"mesas":80,"mesasEnCero":2,"votos":{"132":4366,"133":627,"134":7512,"135":4689,"136":154,"COMANDO":25,"EN BLANCO":1573,"IMPUGNADO":10,"NULO":101,"RECURRIDO":7}},"10042":{"mesas":50,"mesasEnCero":2,"votos":{"132":1132,"133":395,"134":5331,"135":2794,"136":131,"COMANDO":12,"EN BLANCO":639,"IMPUGNADO":0,"NULO":67,"RECURRIDO":0}},"10049":{"mesas":410,"mesasEnCero":17,"votos":{"132":15264,"133":8273,"134":35237,"135":34447,"136":2121,"COMANDO":126,"EN BLANCO":3056,"IMPUGNADO":17,"NULO":848,"RECURRIDO":98}},"10056":{"mesas":16,"mesasEnCero":1,"votos":{"132":548,"133":85,"134":1950,"135":562,"136":29,"COMANDO":14,"EN BLANCO":272,"IMPUGNADO":0,"NULO":8,"RECURRIDO":1}},"10063":{"mesas":38,"mesasEnCero":5,"votos":{"132":1288,"133":465,"134":2989,"135":2575,"136":90,"COMANDO":11,"EN BLANCO":777,"IMPUGNADO":1,"NULO":48,"RECURRIDO":9}},"10070":{"mesas":67,"mesasEnCero":6,"votos":{"132":1750,"133":562,"134":8411,"135":3397,"136":123,"COMANDO":21,"EN BLANCO":636,"IMPUGNADO":0,"NULO":80,"RECURRIDO":0}},"10077":{"mesas":17,"mesasEnCero":1,"votos":{"132":661,"133":97,"134":1976,"135":776,"136":30,"COMANDO":14,"EN BLANCO":145,"IMPUGNADO":0,"NULO":11,"RECURRIDO":1}},"10084":{"mesas":32,"mesasEnCero":1,"votos":{"132":869,"133":249,"134":3888,"135":1831,"136":44,"COMANDO":15,"EN BLANCO":873,"IMPUGNADO":1,"NULO":53,"RECURRIDO":3}},"10091":{"mesas":67,"mesasEnCero":1,"votos":{"132":2313,"133":1065,"134":5761,"135":5734,"136":187,"COMANDO":9,"EN BLANCO":1246,"IMPUGNADO":2,"NULO":128,"RECURRIDO":4}},"10098":{"mesas":37,"mesasEnCero":0,"votos":{"132":1039,"133":259,"134":4644,"135":2289,"136":64,"COMANDO":19,"EN BLANCO":559,"IMPUGNADO":0,"NULO":41,"RECURRIDO":2}},"10105":{"mesas":64,"mesasEnCero":2,"votos":{"132":2941,"133":598,"134":6106,"135":4012,"136":106,"COMANDO":24,"EN BLANCO":819,"IMPUGNADO":0,"NULO":81,"RECURRIDO":10}},"10112":{"mesas":84,"mesasEnCero":1,"votos":{"132":3258,"133":1600,"134":7917,"135":6908,"136":360,"COMANDO":23,"EN BLANCO":597,"IMPUGNADO":5,"NULO":186,"RECURRIDO":12}},"14007":{"mesas":193,"mesasEnCero":0,"votos":{"132":9668,"133":14038,"134":7061,"135":14708,"136":707,"COMANDO":1,"EN BLANCO":424,"IMPUGNADO":0,"NULO":534,"RECURRIDO":3}},"14014":{"mesas":3294,"mesasEnCero":5,"votos":{"132":202260,"133":250854,"134":107327,"135":275445,"136":14031,"COMANDO":35,"EN BLANCO":6812,"IMPUGNADO":76,"NULO":7309,"RECURRIDO":194}},"14021":{"mesas":736,"mesasEnCero":2,"votos":{"132":43337,"133":54238,"134":23333,"135":68074,"136":2858,"COMANDO":4,"EN BLANCO":1482,"IMPUGNADO":22,"NULO":1749,"RECURRIDO":22}},"14028":{"mesas":169,"mesasEnCero":1,"votos":{"132":6133,"133":12113,"134":10456,"135":8945,"136":445,"COMANDO":3,"EN BLANCO":272,"IMPUGNADO":6,"NULO":253,"RECURRIDO":10}},"14035":{"mesas":93,"mesasEnCero":1,"votos":{"132":5028,"133":5364,"134":2671,"135":7983,"136":189,"COMANDO":6,"EN BLANCO":160,"IMPUGNADO":0,"NULO":82,"RECURRIDO":1}},"14042":{"mesas":358,"mesasEnCero":1,"votos":{"132":20551,"133":24002,"134":15371,"135":30064,"136":1198,"COMANDO":22,"EN BLANCO":646,"IMPUGNADO":3,"NULO":607,"RECURRIDO":8}},"14049":{"mesas":94,"mesasEnCero":0,"votos":{"132":3468,"133":7739,"134":3813,"135":7032,"136":239,"COMANDO":3,"EN BLANCO":134,"IMPUGNADO":5,"NULO":145,"RECURRIDO":4}},"14056":{"mesas":170,"mesasEnCero":0,"votos":{"132":8377,"133":12171,"134":4768,"135":16599,"136":436,"COMANDO":1,"EN BLANCO":366,"IMPUGNADO":2,"NULO":290,"RECURRIDO":2}},"14063":{"mesas":267,"mesasEnCero":0,"votos":{"132":18171,"133":16296,"134":9236,"135":23803,"136":691,"COMANDO":10,"EN BLANCO":699,"IMPUGNADO":4,"NULO":348,"RECURRIDO":1}},"14070":{"mesas":23,"mesasEnCero":0,"votos":{"132":542,"133":1479,"134":592,"135":670,"136":21,"COMANDO":3,"EN BLANCO":29,"IMPUGNADO":1,"NULO":17,"RECURRIDO":0}},"14077":{"mesas":19,"mesasEnCero":0,"votos":{"132":773,"133":1274,"134":454,"135":733,"136":27,"COMANDO":0,"EN BLANCO":19,"IMPUGNADO":0,"NULO":5,"RECURRIDO":0}},"14084":{"mesas":95,"mesasEnCero":0,"votos":{"132":5926,"133":6522,"134":2940,"135":7793,"136":223,"COMANDO":0,"EN BLANCO":171,"IMPUGNADO":0,"NULO":143,"RECURRIDO":1}},"14091":{"mesas":553,"mesasEnCero":0,"votos":{"132":31101,"133":38419,"134":20771,"135":45116,"136":2468,"COMANDO":6,"EN BLANCO":1034,"IMPUGNADO":23,"NULO":1551,"RECURRIDO":39}},"14098":{"mesas":658,"mesasEnCero":1,"votos":{"132":36379,"133":46613,"134":22474,"135":59306,"136":2018,"COMANDO":0,"EN BLANCO":1171,"IMPUGNADO":5,"NULO":1593,"RECURRIDO":5}},"14105":{"mesas":143,"mesasEnCero":0,"votos":{"132":7389,"133":10129,"134":3611,"135":12889,"136":242,"COMANDO":2,"EN BLANCO":229,"IMPUGNADO":1,"NULO":191,"RECURRIDO":42}},"14112":{"mesas":48,"mesasEnCero":1,"votos":{"132":1819,"133":3079,"134":1414,"135":2813,"136":72,"COMANDO":0,"EN BLANCO":93,"IMPUGNADO":0,"NULO":36,"RECURRIDO":3}},"14119":{"mesas":284,"mesasEnCero":0,"votos":{"132":16950,"133":22308,"134":7078,"135":27605,"136":668,"COMANDO":6,"EN BLANCO":515,"IMPUGNADO":8,"NULO":515,"RECURRIDO":0}},"14126":{"mesas":123,"mesasEnCero":0,"votos":{"132":4710,"133":10097,"134":4679,"135":8604,"136":513,"COMANDO":0,"EN BLANCO":214,"IMPUGNADO":1,"NULO":231,"RECURRIDO":7}},"14133":{"mesas":160,"mesasEnCero":0,"votos":{"132":6935,"133":10096,"134":8994,"135":12536,"136":764,"COMANDO":0,"EN BLANCO":303,"IMPUGNADO":3,"NULO":356,"RECURRIDO":4}},"14140":{"mesas":566,"mesasEnCero":0,"votos":{"132":30115,"133":43321,"134":17110,"135":50740,"136":1296,"COMANDO":24,"EN BLANCO":936,"IMPUGNADO":2,"NULO":1020,"RECURRIDO":133}},"14147":{"mesas":339,"mesasEnCero":0,"votos":{"132":18002,"133":27192,"134":10561,"135":29387,"136":1135,"COMANDO":0,"EN BLANCO":702,"IMPUGNADO":13,"NULO":868,"RECURRIDO":4}},"14154":{"mesas":14,"mesasEnCero":0,"votos":{"132":1011,"133":1156,"134":316,"135":496,"136":20,"COMANDO":0,"EN BLANCO":21,"IMPUGNADO":0,"NULO":6,"RECURRIDO":0}},"14161":{"mesas":297,"mesasEnCero":1,"votos":{"132":17762,"133":23892,"134":9063,"135":25833,"136":733,"COMANDO":0,"EN BLANCO":593,"IMPUGNADO":2,"NULO":500,"RECURRIDO":0}},"14168":{"mesas":60,"mesasEnCero":0,"votos":{"132":3704,"133":3868,"134":1585,"135":5207,"136":84,"COMANDO":0,"EN BLANCO":119,"IMPUGNADO":2,"NULO":64,"RECURRIDO":0}},"14175":{"mesas":48,"mesasEnCero":0,"votos":{"132":1902,"133":3293,"134":1146,"135":2501,"136":67,"COMANDO":0,"EN BLANCO":63,"IMPUGNADO":0,"NULO":33,"RECURRIDO":0}},"14182":{"mesas":293,"mesasEnCero":2,"votos":{"132":17239,"133":16164,"134":11192,"135":24965,"136":750,"COMANDO":10,"EN BLANCO":645,"IMPUGNADO":1,"NULO":423,"RECURRIDO":1}},"18007":{"mesas":98,"mesasEnCero":0,"votos":{"132":7192,"133":892,"134":11359,"135":6427,"136":238,"COMANDO":4,"EN BLANCO":196,"IMPUGNADO":1,"NULO":173,"RECURRIDO":1}},"18014":{"mesas":9,"mesasEnCero":0,"votos":{"132":845,"133":33,"134":651,"135":479,"136":12,"COMANDO":4,"EN BLANCO":10,"IMPUGNADO":0,"NULO":22,"RECURRIDO":4}},"18021":{"mesas":899,"mesasEnCero":4,"votos":{"132":87094,"133":6272,"134":66176,"135":77547,"136":3317,"COMANDO":88,"EN BLANCO":2068,"IMPUGNADO":59,"NULO":2726,"RECURRIDO":243}},"18028":{"mesas":60,"mesasEnCero":0,"votos":{"132":4342,"133":282,"134":6938,"135":3244,"136":122,"COMANDO":0,"EN BLANCO":170,"IMPUGNADO":4,"NULO":127,"RECURRIDO":0}},"18035":{"mesas":117,"mesasEnCero":0,"votos":{"132":8297,"133":1211,"134":11700,"135":7167,"136":317,"COMANDO":4,"EN BLANCO":291,"IMPUGNADO":1,"NULO":308,"RECURRIDO":9}},"18042":{"mesas":45,"mesasEnCero":1,"votos":{"132":3753,"133":235,"134":4516,"135":2729,"136":109,"COMANDO":4,"EN BLANCO":106,"IMPUGNADO":0,"NULO":122,"RECURRIDO":2}},"18049":{"mesas":98,"mesasEnCero":0,"votos":{"132":5302,"133":741,"134":11077,"135":4769,"136":124,"COMANDO":182,"EN BLANCO":200,"IMPUGNADO":0,"NULO":187,"RECURRIDO":3}},"18056":{"mesas":23,"mesasEnCero":0,"votos":{"132":1779,"133":111,"134":2064,"135":983,"136":26,"COMANDO":3,"EN BLANCO":31,"IMPUGNADO":0,"NULO":53,"RECURRIDO":0}},"18063":{"mesas":48,"mesasEnCero":0,"votos":{"132":4132,"133":193,"134":4613,"135":2151,"136":80,"COMANDO":2,"EN BLANCO":82,"IMPUGNADO":0,"NULO":66,"RECURRIDO":7}},"18070":{"mesas":236,"mesasEnCero":2,"votos":{"132":17451,"133":1923,"134":29289,"135":12506,"136":591,"COMANDO":18,"EN BLANCO":553,"IMPUGNADO":5,"NULO":574,"RECURRIDO":10}},"18077":{"mesas":32,"mesasEnCero":0,"votos":{"132":3028,"133":92,"134":2482,"135":1503,"136":31,"COMANDO":1,"EN BLANCO":40,"IMPUGNADO":0,"NULO":32,"RECURRIDO":2}},"18084":{"mesas":118,"mesasEnCero":1,"votos":{"132":9595,"133":755,"134":8779,"135":8305,"136":249,"COMANDO":0,"EN BLANCO":246,"IMPUGNADO":0,"NULO":269,"RECURRIDO":14}},"18091":{"mesas":84,"mesasEnCero":3,"votos":{"132":5158,"133":418,"134":11437,"135":4123,"136":119,"COMANDO":10,"EN BLANCO":505,"IMPUGNADO":1,"NULO":155,"RECURRIDO":0}},"18098":{"mesas":30,"mesasEnCero":0,"votos":{"132":2363,"133":92,"134":3632,"135":1118,"136":48,"COMANDO":0,"EN BLANCO":71,"IMPUGNADO":0,"NULO":50,"RECURRIDO":1}},"18105":{"mesas":115,"mesasEnCero":1,"votos":{"132":7863,"133":1088,"134":11095,"135":8116,"136":263,"COMANDO":18,"EN BLANCO":789,"IMPUGNADO":4,"NULO":276,"RECURRIDO":27}},"18112":{"mesas":100,"mesasEnCero":0,"votos":{"132":6657,"133":912,"134":9906,"135":7495,"136":279,"COMANDO":3,"EN BLANCO":224,"IMPUGNADO":4,"NULO":188,"RECURRIDO":4}},"18119":{"mesas":140,"mesasEnCero":1,"votos":{"132":8666,"133":945,"134":14235,"135":8111,"136":312,"COMANDO":2,"EN BLANCO":574,"IMPUGNADO":7,"NULO":288,"RECURRIDO":4}},"18126":{"mesas":61,"mesasEnCero":0,"votos":{"132":5120,"133":269,"134":7590,"135":3317,"136":114,"COMANDO":5,"EN BLANCO":136,"IMPUGNADO":3,"NULO":130,"RECURRIDO":9}},"18133":{"mesas":74,"mesasEnCero":0,"votos":{"132":8121,"133":357,"134":4038,"135":5462,"136":168,"COMANDO":7,"EN BLANCO":73,"IMPUGNADO":2,"NULO":137,"RECURRIDO":0}},"18140":{"mesas":56,"mesasEnCero":1,"votos":{"132":5790,"133":255,"134":5274,"135":3015,"136":115,"COMANDO":7,"EN BLANCO":124,"IMPUGNADO":1,"NULO":127,"RECURRIDO":5}},"18147":{"mesas":38,"mesasEnCero":0,"votos":{"132":3145,"133":166,"134":3481,"135":1925,"136":81,"COMANDO":2,"EN BLANCO":115,"IMPUGNADO":1,"NULO":36,"RECURRIDO":2}},"18154":{"mesas":32,"mesasEnCero":0,"votos":{"132":1883,"133":113,"134":4586,"135":1287,"136":51,"COMANDO":1,"EN BLANCO":82,"IMPUGNADO":0,"NULO":76,"RECURRIDO":2}},"18161":{"mesas":57,"mesasEnCero":0,"votos":{"132":3837,"133":182,"134":7423,"135":2448,"136":87,"COMANDO":8,"EN BLANCO":253,"IMPUGNADO":1,"NULO":104,"RECURRIDO":4}},"18168":{"mesas":163,"mesasEnCero":0,"votos":{"132":11446,"133":1358,"134":14822,"135":12794,"136":423,"COMANDO":32,"EN BLANCO":878,"IMPUGNADO":3,"NULO":508,"RECURRIDO":16}},"18175":{"mesas":27,"mesasEnCero":0,"votos":{"132":1660,"133":223,"134":2877,"135":895,"136":39,"COMANDO":3,"EN BLANCO":62,"IMPUGNADO":1,"NULO":47,"RECURRIDO":0}},"22007":{"mesas":96,"mesasEnCero":0,"votos":{"132":4796,"133":560,"134":11031,"135":4611,"136":97,"COMANDO":3,"EN BLANCO":186,"IMPUGNADO":2,"NULO":92,"RECURRIDO":3}},"22014":{"mesas":79,"mesasEnCero":2,"votos":{"132":4003,"133":375,"134":10013,"135":3651,"136":130,"COMANDO":9,"EN BLANCO":205,"IMPUGNADO":2,"NULO":54,"RECURRIDO":3}},"22021":{"mesas":259,"mesasEnCero":2,"votos":{"132":16180,"133":3044,"134":22407,"135":20013,"136":468,"COMANDO":20,"EN BLANCO":838,"IMPUGNADO":0,"NULO":368,"RECURRIDO":5}},"22028":{"mesas":84,"mesasEnCero":0,"votos":{"132":6622,"133":1030,"134":7214,"135":5607,"136":156,"COMANDO":3,"EN BLANCO":201,"IMPUGNADO":3,"NULO":92,"RECURRIDO":4}},"22036":{"mesas":61,"mesasEnCero":0,"votos":{"132":2876,"133":509,"134":6866,"135":3623,"136":105,"COMANDO":3,"EN BLANCO":128,"IMPUGNADO":0,"NULO":57,"RECURRIDO":0}},"22039":{"mesas":20,"mesasEnCero":0,"votos":{"132":1026,"133":154,"134":1957,"135":1534,"136":37,"COMANDO":3,"EN BLANCO":42,"IMPUGNADO":0,"NULO":15,"RECURRIDO":1}},"22043":{"mesas":30,"mesasEnCero":0,"votos":{"132":1911,"133":247,"134":2729,"135":1816,"136":38,"COMANDO":0,"EN BLANCO":49,"IMPUGNADO":0,"NULO":18,"RECURRIDO":1}},"22049":{"mesas":33,"mesasEnCero":1,"votos":{"132":1083,"133":180,"134":4437,"135":1529,"136":36,"COMANDO":0,"EN BLANCO":95,"IMPUGNADO":1,"NULO":16,"RECURRIDO":0}},"22056":{"mesas":41,"mesasEnCero":0,"votos":{"132":2297,"133":308,"134":4775,"135":2838,"136":78,"COMANDO":0,"EN BLANCO":115,"IMPUGNADO":0,"NULO":48,"RECURRIDO":0}},"22063":{"mesas":222,"mesasEnCero":4,"votos":{"132":8967,"133":1075,"134":26190,"135":9779,"136":187,"COMANDO":127,"EN BLANCO":507,"IMPUGNADO":1,"NULO":236,"RECURRIDO":2}},"22070":{"mesas":61,"mesasEnCero":0,"votos":{"132":2026,"133":293,"134":7253,"135":3372,"136":57,"COMANDO":4,"EN BLANCO":259,"IMPUGNADO":0,"NULO":31,"RECURRIDO":2}},"22077":{"mesas":40,"mesasEnCero":0,"votos":{"132":2741,"133":254,"134":3982,"135":2872,"136":78,"COMANDO":1,"EN BLANCO":139,"IMPUGNADO":0,"NULO":34,"RECURRIDO":0}},"22084":{"mesas":163,"mesasEnCero":2,"votos":{"132":8441,"133":867,"134":21467,"135":9213,"136":373,"COMANDO":24,"EN BLANCO":406,"IMPUGNADO":0,"NULO":189,"RECURRIDO":1}},"22091":{"mesas":66,"mesasEnCero":0,"votos":{"132":2915,"133":420,"134":7295,"135":3897,"136":117,"COMANDO":4,"EN BLANCO":210,"IMPUGNADO":0,"NULO":18,"RECURRIDO":2}},"22098":{"mesas":154,"mesasEnCero":2,"votos":{"132":7833,"133":2213,"134":15552,"135":11299,"136":361,"COMANDO":13,"EN BLANCO":528,"IMPUGNADO":0,"NULO":159,"RECURRIDO":17}},"22105":{"mesas":76,"mesasEnCero":0,"votos":{"132":4216,"133":672,"134":8031,"135":4560,"136":120,"COMANDO":4,"EN BLANCO":190,"IMPUGNADO":2,"NULO":88,"RECURRIDO":2}},"22112":{"mesas":57,"mesasEnCero":0,"votos":{"132":1835,"133":405,"134":7489,"135":3313,"136":67,"COMANDO":9,"EN BLANCO":161,"IMPUGNADO":0,"NULO":33,"RECURRIDO":0}},"22119":{"mesas":34,"mesasEnCero":0,"votos":{"132":1932,"133":231,"134":3914,"135":1844,"136":37,"COMANDO":0,"EN BLANCO":103,"IMPUGNADO":3,"NULO":46,"RECURRIDO":0}},"22126":{"mesas":40,"mesasEnCero":0,"votos":{"132":2674,"133":302,"134":4308,"135":2835,"136":92,"COMANDO":6,"EN BLANCO":106,"IMPUGNADO":1,"NULO":26,"RECURRIDO":7}},"22133":{"mesas":88,"mesasEnCero":1,"votos":{"132":5021,"133":752,"134":8706,"135":5498,"136":68,"COMANDO":6,"EN BLANCO":263,"IMPUGNADO":0,"NULO":64,"RECURRIDO":3}},"22140":{"mesas":1062,"mesasEnCero":10,"votos":{"132":73064,"133":10778,"134":102150,"135":84828,"136":2508,"COMANDO":123,"EN BLANCO":2721,"IMPUGNADO":20,"NULO":2030,"RECURRIDO":685}},"22147":{"mesas":41,"mesasEnCero":0,"votos":{"132":1738,"133":250,"134":5689,"135":1981,"136":80,"COMANDO":2,"EN BLANCO":158,"IMPUGNADO":1,"NULO":32,"RECURRIDO":1}},"22154":{"mesas":47,"mesasEnCero":0,"votos":{"132":3094,"133":240,"134":6123,"135":2296,"136":62,"COMANDO":7,"EN BLANCO":125,"IMPUGNADO":0,"NULO":15,"RECURRIDO":0}},"22161":{"mesas":13,"mesasEnCero":0,"votos":{"132":595,"133":50,"134":1047,"135":467,"136":5,"COMANDO":2,"EN BLANCO":22,"IMPUGNADO":0,"NULO":11,"RECURRIDO":1}},"22168":{"mesas":80,"mesasEnCero":1,"votos":{"132":3870,"133":595,"134":10337,"135":4320,"136":125,"COMANDO":13,"EN BLANCO":203,"IMPUGNADO":2,"NULO":69,"RECURRIDO":1}},"26007":{"mesas":226,"mesasEnCero":1,"votos":{"132":10109,"133":4440,"134":17589,"135":22973,"136":2873,"COMANDO":11,"EN BLANCO":581,"IMPUGNADO":4,"NULO":1059,"RECURRIDO":35}},"26014":{"mesas":80,"mesasEnCero":0,"votos":{"132":3279,"133":800,"134":8274,"135":4488,"136":929,"COMANDO":6,"EN BLANCO":308,"IMPUGNADO":0,"NULO":347,"RECURRIDO":2}},"26021":{"mesas":493,"mesasEnCero":6,"votos":{"132":25295,"133":9047,"134":39886,"135":43371,"136":4694,"COMANDO":23,"EN BLANCO":1447,"IMPUGNADO":9,"NULO":1792,"RECURRIDO":198}},"26028":{"mesas":5,"mesasEnCero":0,"votos":{"132":141,"133":68,"134":323,"135":406,"136":31,"COMANDO":0,"EN BLANCO":12,"IMPUGNADO":0,"NULO":6,"RECURRIDO":0}},"26035":{"mesas":127,"mesasEnCero":1,"votos":{"132":6769,"133":2356,"134":9789,"135":9087,"136":1427,"COMANDO":4,"EN BLANCO":586,"IMPUGNADO":0,"NULO":460,"RECURRIDO":14}},"26042":{"mesas":32,"mesasEnCero":0,"votos":{"132":1795,"133":549,"134":2114,"135":3054,"136":274,"COMANDO":8,"EN BLANCO":98,"IMPUGNADO":0,"NULO":100,"RECURRIDO":0}},"26049":{"mesas":5,"mesasEnCero":0,"votos":{"132":78,"133":37,"134":224,"135":189,"136":16,"COMANDO":0,"EN BLANCO":10,"IMPUGNADO":0,"NULO":12,"RECURRIDO":0}},"26056":{"mesas":10,"mesasEnCero":0,"votos":{"132":310,"133":120,"134":700,"135":500,"136":61,"COMANDO":0,"EN BLANCO":47,"IMPUGNADO":0,"NULO":24,"RECURRIDO":0}},"26063":{"mesas":3,"mesasEnCero":0,"votos":{"132":75,"133":28,"134":128,"135":133,"136":7,"COMANDO":0,"EN BLANCO":2,"IMPUGNADO":0,"NULO":3,"RECURRIDO":0}},"26070":{"mesas":6,"mesasEnCero":0,"votos":{"132":224,"133":48,"134":399,"135":301,"136":15,"COMANDO":0,"EN BLANCO":10,"IMPUGNADO":0,"NULO":5,"RECURRIDO":0}},"26077":{"mesas":356,"mesasEnCero":2,"votos":{"132":19405,"133":8200,"134":26207,"135":30486,"136":4354,"COMANDO":12,"EN BLANCO":1067,"IMPUGNADO":4,"NULO":1423,"RECURRIDO":55}},"26084":{"mesas":18,"mesasEnCero":0,"votos":{"132":818,"133":126,"134":1231,"135":993,"136":88,"COMANDO":2,"EN BLANCO":167,"IMPUGNADO":0,"NULO":29,"RECURRIDO":0}},"26091":{"mesas":34,"mesasEnCero":0,"votos":{"132":1474,"133":513,"134":2409,"135":3123,"136":223,"COMANDO":6,"EN BLANCO":97,"IMPUGNADO":1,"NULO":107,"RECURRIDO":1}},"26098":{"mesas":16,"mesasEnCero":0,"votos":{"132":772,"133":159,"134":1269,"135":980,"136":92,"COMANDO":1,"EN BLANCO":59,"IMPUGNADO":0,"NULO":44,"RECURRIDO":0}},"26105":{"mesas":5,"mesasEnCero":0,"votos":{"132":173,"133":64,"134":278,"135":213,"136":38,"COMANDO":0,"EN BLANCO":11,"IMPUGNADO":0,"NULO":5,"RECURRIDO":0}},"30008":{"mesas":184,"mesasEnCero":3,"votos":{"132":12670,"133":3046,"134":12917,"135":13681,"136":775,"COMANDO":71,"EN BLANCO":1933,"IMPUGNADO":2,"NULO":438,"RECURRIDO":23}},"30015":{"mesas":438,"mesasEnCero":11,"votos":{"132":28380,"133":5065,"134":41478,"135":31451,"136":1800,"COMANDO":75,"EN BLANCO":4123,"IMPUGNADO":5,"NULO":1226,"RECURRIDO":47}},"30021":{"mesas":133,"mesasEnCero":2,"votos":{"132":9894,"133":1944,"134":8081,"135":10284,"136":321,"COMANDO":30,"EN BLANCO":1428,"IMPUGNADO":0,"NULO":319,"RECURRIDO":11}},"30028":{"mesas":191,"mesasEnCero":2,"votos":{"132":17198,"133":1683,"134":14166,"135":16004,"136":609,"COMANDO":25,"EN BLANCO":2455,"IMPUGNADO":20,"NULO":530,"RECURRIDO":33}},"30035":{"mesas":78,"mesasEnCero":1,"votos":{"132":5199,"133":546,"134":7777,"135":4494,"136":123,"COMANDO":41,"EN BLANCO":955,"IMPUGNADO":1,"NULO":136,"RECURRIDO":5}},"30042":{"mesas":42,"mesasEnCero":0,"votos":{"132":2846,"133":294,"134":4761,"135":2215,"136":76,"COMANDO":18,"EN BLANCO":505,"IMPUGNADO":0,"NULO":90,"RECURRIDO":12}},"30049":{"mesas":145,"mesasEnCero":2,"votos":{"132":10665,"133":1993,"134":9594,"135":11355,"136":555,"COMANDO":35,"EN BLANCO":2413,"IMPUGNADO":2,"NULO":323,"RECURRIDO":9}},"30056":{"mesas":309,"mesasEnCero":9,"votos":{"132":25177,"133":3787,"134":22989,"135":24122,"136":1342,"COMANDO":65,"EN BLANCO":2639,"IMPUGNADO":17,"NULO":795,"RECURRIDO":25}},"30063":{"mesas":39,"mesasEnCero":3,"votos":{"132":2736,"133":183,"134":3386,"135":2073,"136":39,"COMANDO":4,"EN BLANCO":423,"IMPUGNADO":0,"NULO":116,"RECURRIDO":3}},"30070":{"mesas":182,"mesasEnCero":3,"votos":{"132":12375,"133":1756,"134":19430,"135":10217,"136":441,"COMANDO":46,"EN BLANCO":2209,"IMPUGNADO":1,"NULO":471,"RECURRIDO":18}},"30077":{"mesas":109,"mesasEnCero":2,"votos":{"132":7179,"133":1343,"134":7590,"135":7483,"136":330,"COMANDO":43,"EN BLANCO":2139,"IMPUGNADO":0,"NULO":161,"RECURRIDO":9}},"30084":{"mesas":934,"mesasEnCero":12,"votos":{"132":72251,"133":14186,"134":73946,"135":68589,"136":3890,"COMANDO":143,"EN BLANCO":8613,"IMPUGNADO":10,"NULO":2447,"RECURRIDO":119}},"30088":{"mesas":53,"mesasEnCero":0,"votos":{"132":3762,"133":630,"134":4032,"135":3849,"136":107,"COMANDO":23,"EN BLANCO":1138,"IMPUGNADO":3,"NULO":112,"RECURRIDO":3}},"30091":{"mesas":78,"mesasEnCero":0,"votos":{"132":5647,"133":873,"134":5941,"135":5070,"136":224,"COMANDO":20,"EN BLANCO":1062,"IMPUGNADO":0,"NULO":156,"RECURRIDO":2}},"30098":{"mesas":281,"mesasEnCero":4,"votos":{"132":19975,"133":4299,"134":22179,"135":20271,"136":1479,"COMANDO":92,"EN BLANCO":2262,"IMPUGNADO":25,"NULO":712,"RECURRIDO":55}},"30105":{"mesas":102,"mesasEnCero":2,"votos":{"132":5989,"133":1662,"134":7365,"135":7684,"136":268,"COMANDO":49,"EN BLANCO":1825,"IMPUGNADO":1,"NULO":194,"RECURRIDO":67}},"30113":{"mesas":134,"mesasEnCero":1,"votos":{"132":8569,"133":1430,"134":11218,"135":8798,"136":381,"COMANDO":35,"EN BLANCO":1230,"IMPUGNADO":0,"NULO":229,"RECURRIDO":21}},"34007":{"mesas":48,"mesasEnCero":0,"votos":{"132":974,"133":95,"134":6660,"135":1808,"136":30,"COMANDO":8,"EN BLANCO":106,"IMPUGNADO":0,"NULO":14,"RECURRIDO":2}},"34014":{"mesas":614,"mesasEnCero":6,"votos":{"132":28113,"133":5531,"134":67231,"135":56494,"136":1614,"COMANDO":18,"EN BLANCO":2140,"IMPUGNADO":17,"NULO":1136,"RECURRIDO":34}},"34021":{"mesas":56,"mesasEnCero":1,"votos":{"132":1685,"133":232,"134":7450,"135":3602,"136":66,"COMANDO":5,"EN BLANCO":180,"IMPUGNADO":0,"NULO":51,"RECURRIDO":1}},"34028":{"mesas":41,"mesasEnCero":0,"votos":{"132":678,"133":143,"134":6942,"135":2113,"136":36,"COMANDO":6,"EN BLANCO":113,"IMPUGNADO":1,"NULO":38,"RECURRIDO":1}},"34035":{"mesas":220,"mesasEnCero":2,"votos":{"132":6554,"133":609,"134":28246,"135":10931,"136":243,"COMANDO":20,"EN BLANCO":578,"IMPUGNADO":3,"NULO":195,"RECURRIDO":64}},"34042":{"mesas":55,"mesasEnCero":0,"votos":{"132":1225,"133":158,"134":8402,"135":2920,"136":95,"COMANDO":10,"EN BLANCO":146,"IMPUGNADO":0,"NULO":54,"RECURRIDO":1}},"34049":{"mesas":230,"mesasEnCero":0,"votos":{"132":7895,"133":1086,"134":32787,"135":14313,"136":359,"COMANDO":21,"EN BLANCO":696,"IMPUGNADO":2,"NULO":283,"RECURRIDO":15}},"34056":{"mesas":180,"mesasEnCero":2,"votos":{"132":7161,"133":879,"134":22640,"135":10637,"136":304,"COMANDO":21,"EN BLANCO":620,"IMPUGNADO":1,"NULO":228,"RECURRIDO":1}},"34063":{"mesas":40,"mesasEnCero":2,"votos":{"132":812,"133":60,"134":6871,"135":1093,"136":25,"COMANDO":9,"EN BLANCO":96,"IMPUGNADO":0,"NULO":14,"RECURRIDO":4}},"38007":{"mesas":41,"mesasEnCero":0,"votos":{"132":863,"133":660,"134":2949,"135":2850,"136":813,"COMANDO":1,"EN BLANCO":157,"IMPUGNADO":0,"NULO":121,"RECURRIDO":10}},"38014":{"mesas":253,"mesasEnCero":2,"votos":{"132":12815,"133":3996,"134":18304,"135":30873,"136":1818,"COMANDO":4,"EN BLANCO":765,"IMPUGNADO":12,"NULO":570,"RECURRIDO":48}},"38021":{"mesas":689,"mesasEnCero":4,"votos":{"132":39727,"133":13505,"134":47278,"135":68530,"136":6453,"COMANDO":8,"EN BLANCO":2531,"IMPUGNADO":13,"NULO":1926,"RECURRIDO":100}},"38028":{"mesas":53,"mesasEnCero":0,"votos":{"132":1248,"133":1038,"134":4244,"135":3532,"136":948,"COMANDO":0,"EN BLANCO":180,"IMPUGNADO":1,"NULO":166,"RECURRIDO":13}},"38035":{"mesas":210,"mesasEnCero":2,"votos":{"132":8133,"133":3066,"134":21992,"135":17708,"136":1466,"COMANDO":1,"EN BLANCO":737,"IMPUGNADO":29,"NULO":508,"RECURRIDO":14}},"38042":{"mesas":144,"mesasEnCero":4,"votos":{"132":6732,"133":3561,"134":11221,"135":14010,"136":1625,"COMANDO":1,"EN BLANCO":547,"IMPUGNADO":3,"NULO":404,"RECURRIDO":15}},"38049":{"mesas":8,"mesasEnCero":0,"votos":{"132":172,"133":38,"134":540,"135":274,"136":31,"COMANDO":0,"EN BLANCO":12,"IMPUGNADO":0,"NULO":5,"RECURRIDO":1}},"38056":{"mesas":21,"mesasEnCero":0,"votos":{"132":1256,"133":266,"134":1286,"135":1874,"136":112,"COMANDO":0,"EN BLANCO":53,"IMPUGNADO":0,"NULO":40,"RECURRIDO":8}},"38063":{"mesas":198,"mesasEnCero":0,"votos":{"132":11226,"133":2753,"134":20451,"135":15735,"136":1072,"COMANDO":1,"EN BLANCO":661,"IMPUGNADO":1,"NULO":434,"RECURRIDO":10}},"38070":{"mesas":48,"mesasEnCero":0,"votos":{"132":3151,"133":269,"134":5337,"135":3258,"136":124,"COMANDO":0,"EN BLANCO":149,"IMPUGNADO":1,"NULO":53,"RECURRIDO":10}},"38077":{"mesas":13,"mesasEnCero":0,"votos":{"132":434,"133":45,"134":775,"135":472,"136":42,"COMANDO":1,"EN BLANCO":26,"IMPUGNADO":0,"NULO":22,"RECURRIDO":4}},"38084":{"mesas":14,"mesasEnCero":1,"votos":{"132":328,"133":109,"134":839,"135":716,"136":140,"COMANDO":0,"EN BLANCO":58,"IMPUGNADO":0,"NULO":41,"RECURRIDO":0}},"38094":{"mesas":42,"mesasEnCero":5,"votos":{"132":1229,"133":468,"134":3696,"135":2972,"136":506,"COMANDO":1,"EN BLANCO":131,"IMPUGNADO":1,"NULO":89,"RECURRIDO":5}},"38098":{"mesas":19,"mesasEnCero":0,"votos":{"132":1040,"133":144,"134":1493,"135":1205,"136":152,"COMANDO":0,"EN BLANCO":48,"IMPUGNADO":0,"NULO":37,"RECURRIDO":3}},"38105":{"mesas":14,"mesasEnCero":10,"votos":{"132":198,"133":9,"134":266,"135":83,"136":8,"COMANDO":0,"EN BLANCO":2,"IMPUGNADO":3,"NULO":1,"RECURRIDO":0}},"38112":{"mesas":58,"mesasEnCero":0,"votos":{"132":1543,"133":848,"134":5356,"135":4829,"136":696,"COMANDO":0,"EN BLANCO":196,"IMPUGNADO":0,"NULO":189,"RECURRIDO":11}},"42007":{"mesas":32,"mesasEnCero":0,"votos":{"132":2240,"133":531,"134":2373,"135":2606,"136":114,"COMANDO":0,"EN BLANCO":67,"IMPUGNADO":0,"NULO":65,"RECURRIDO":1}},"42014":{"mesas":7,"mesasEnCero":0,"votos":{"132":278,"133":117,"134":644,"135":596,"136":117,"COMANDO":2,"EN BLANCO":16,"IMPUGNADO":0,"NULO":24,"RECURRIDO":0}},"42021":{"mesas":276,"mesasEnCero":6,"votos":{"132":14386,"133":5851,"134":29748,"135":20923,"136":2115,"COMANDO":12,"EN BLANCO":598,"IMPUGNADO":7,"NULO":716,"RECURRIDO":8}},"42028":{"mesas":22,"mesasEnCero":0,"votos":{"132":1006,"133":274,"134":2182,"135":2158,"136":64,"COMANDO":2,"EN BLANCO":48,"IMPUGNADO":0,"NULO":43,"RECURRIDO":12}},"42035":{"mesas":41,"mesasEnCero":0,"votos":{"132":2119,"133":678,"134":3596,"135":3520,"136":161,"COMANDO":3,"EN BLANCO":86,"IMPUGNADO":0,"NULO":90,"RECURRIDO":1}},"42042":{"mesas":3,"mesasEnCero":0,"votos":{"132":82,"133":20,"134":381,"135":147,"136":17,"COMANDO":0,"EN BLANCO":3,"IMPUGNADO":0,"NULO":4,"RECURRIDO":1}},"42049":{"mesas":9,"mesasEnCero":0,"votos":{"132":279,"133":89,"134":916,"135":654,"136":45,"COMANDO":0,"EN BLANCO":14,"IMPUGNADO":0,"NULO":10,"RECURRIDO":0}},"42056":{"mesas":33,"mesasEnCero":0,"votos":{"132":2091,"133":611,"134":2454,"135":3193,"136":127,"COMANDO":5,"EN BLANCO":71,"IMPUGNADO":0,"NULO":62,"RECURRIDO":0}},"42063":{"mesas":5,"mesasEnCero":0,"votos":{"132":197,"133":48,"134":446,"135":327,"136":17,"COMANDO":4,"EN BLANCO":12,"IMPUGNADO":0,"NULO":7,"RECURRIDO":0}},"42070":{"mesas":27,"mesasEnCero":0,"votos":{"132":1781,"133":402,"134":1247,"135":2204,"136":122,"COMANDO":2,"EN BLANCO":91,"IMPUGNADO":0,"NULO":25,"RECURRIDO":0}},"42077":{"mesas":23,"mesasEnCero":0,"votos":{"132":1496,"133":456,"134":1350,"135":1906,"136":82,"COMANDO":2,"EN BLANCO":61,"IMPUGNADO":0,"NULO":76,"RECURRIDO":6}},"42084":{"mesas":1,"mesasEnCero":0,"votos":{"132":42,"133":12,"134":70,"135":61,"136":3,"COMANDO":0,"EN BLANCO":0,"IMPUGNADO":0,"NULO":2,"RECURRIDO":0}},"42091":{"mesas":2,"mesasEnCero":1,"votos":{"132":12,"133":2,"134":60,"135":35,"136":0,"COMANDO":0,"EN BLANCO":1,"IMPUGNADO":0,"NULO":0,"RECURRIDO":0}},"42098":{"mesas":26,"mesasEnCero":0,"votos":{"132":1222,"133":360,"134":2561,"135":1914,"136":137,"COMANDO":3,"EN BLANCO":62,"IMPUGNADO":0,"NULO":43,"RECURRIDO":1}},"42105":{"mesas":159,"mesasEnCero":2,"votos":{"132":9506,"133":3467,"134":12925,"135":15417,"136":1103,"COMANDO":3,"EN BLANCO":417,"IMPUGNADO":0,"NULO":474,"RECURRIDO":21}},"42112":{"mesas":27,"mesasEnCero":0,"votos":{"132":1091,"133":573,"134":1994,"135":3165,"136":118,"COMANDO":1,"EN BLANCO":73,"IMPUGNADO":0,"NULO":69,"RECURRIDO":0}},"42119":{"mesas":25,"mesasEnCero":0,"votos":{"132":1905,"133":420,"134":1479,"135":1974,"136":132,"COMANDO":0,"EN BLANCO":40,"IMPUGNADO":0,"NULO":50,"RECURRIDO":2}},"42126":{"mesas":32,"mesasEnCero":2,"votos":{"132":1551,"133":435,"134":2328,"135":2141,"136":103,"COMANDO":2,"EN BLANCO":73,"IMPUGNADO":0,"NULO":66,"RECURRIDO":1}},"42133":{"mesas":46,"mesasEnCero":0,"votos":{"132":3185,"133":865,"134":3374,"135":4074,"136":148,"COMANDO":7,"EN BLANCO":101,"IMPUGNADO":0,"NULO":124,"RECURRIDO":0}},"42140":{"mesas":47,"mesasEnCero":0,"votos":{"132":2138,"133":840,"134":4435,"135":4107,"136":300,"COMANDO":0,"EN BLANCO":79,"IMPUGNADO":0,"NULO":100,"RECURRIDO":1}},"42147":{"mesas":16,"mesasEnCero":0,"votos":{"132":685,"133":263,"134":1631,"135":1323,"136":36,"COMANDO":1,"EN BLANCO":43,"IMPUGNADO":0,"NULO":14,"RECURRIDO":0}},"42154":{"mesas":43,"mesasEnCero":2,"votos":{"132":2619,"133":633,"134":3035,"135":3896,"136":183,"COMANDO":3,"EN BLANCO":102,"IMPUGNADO":0,"NULO":90,"RECURRIDO":2}},"46007":{"mesas":41,"mesasEnCero":0,"votos":{"132":875,"133":524,"134":4503,"135":4174,"136":60,"COMANDO":6,"EN BLANCO":192,"IMPUGNADO":0,"NULO":83,"RECURRIDO":2}},"46014":{"mesas":485,"mesasEnCero":9,"votos":{"132":16661,"133":12365,"134":47197,"135":52122,"136":1324,"COMANDO":8,"EN BLANCO":1614,"IMPUGNADO":12,"NULO":989,"RECURRIDO":41}},"46021":{"mesas":19,"mesasEnCero":0,"votos":{"132":431,"133":211,"134":2326,"135":1176,"136":26,"COMANDO":1,"EN BLANCO":48,"IMPUGNADO":1,"NULO":22,"RECURRIDO":1}},"46028":{"mesas":33,"mesasEnCero":0,"votos":{"132":685,"133":399,"134":3715,"135":2354,"136":67,"COMANDO":0,"EN BLANCO":152,"IMPUGNADO":1,"NULO":25,"RECURRIDO":0}},"46035":{"mesas":40,"mesasEnCero":0,"votos":{"132":1152,"133":869,"134":4181,"135":3283,"136":58,"COMANDO":4,"EN BLANCO":145,"IMPUGNADO":0,"NULO":78,"RECURRIDO":0}},"46042":{"mesas":132,"mesasEnCero":0,"votos":{"132":3993,"133":2960,"134":12560,"135":14366,"136":318,"COMANDO":6,"EN BLANCO":797,"IMPUGNADO":0,"NULO":205,"RECURRIDO":1}},"46049":{"mesas":19,"mesasEnCero":0,"votos":{"132":563,"133":278,"134":2157,"135":1309,"136":46,"COMANDO":0,"EN BLANCO":66,"IMPUGNADO":0,"NULO":34,"RECURRIDO":1}},"46056":{"mesas":13,"mesasEnCero":0,"votos":{"132":154,"133":77,"134":1219,"135":589,"136":12,"COMANDO":3,"EN BLANCO":31,"IMPUGNADO":0,"NULO":12,"RECURRIDO":3}},"46063":{"mesas":23,"mesasEnCero":0,"votos":{"132":658,"133":482,"134":2105,"135":1610,"136":22,"COMANDO":1,"EN BLANCO":69,"IMPUGNADO":0,"NULO":45,"RECURRIDO":1}},"46070":{"mesas":15,"mesasEnCero":0,"votos":{"132":279,"133":237,"134":1277,"135":748,"136":27,"COMANDO":1,"EN BLANCO":72,"IMPUGNADO":0,"NULO":6,"RECURRIDO":0}},"46077":{"mesas":6,"mesasEnCero":0,"votos":{"132":109,"133":49,"134":897,"135":416,"136":9,"COMANDO":0,"EN BLANCO":17,"IMPUGNADO":0,"NULO":3,"RECURRIDO":0}},"46084":{"mesas":23,"mesasEnCero":0,"votos":{"132":350,"133":291,"134":3222,"135":1202,"136":33,"COMANDO":0,"EN BLANCO":97,"IMPUGNADO":0,"NULO":20,"RECURRIDO":3}},"46091":{"mesas":19,"mesasEnCero":0,"votos":{"132":315,"133":186,"134":1805,"135":787,"136":25,"COMANDO":1,"EN BLANCO":50,"IMPUGNADO":0,"NULO":28,"RECURRIDO":0}},"46098":{"mesas":10,"mesasEnCero":0,"votos":{"132":196,"133":97,"134":992,"135":474,"136":8,"COMANDO":4,"EN BLANCO":41,"IMPUGNADO":0,"NULO":4,"RECURRIDO":0}},"46105":{"mesas":9,"mesasEnCero":0,"votos":{"132":163,"133":93,"134":1278,"135":418,"136":17,"COMANDO":0,"EN BLANCO":24,"IMPUGNADO":0,"NULO":6,"RECURRIDO":0}},"46112":{"mesas":47,"mesasEnCero":0,"votos":{"132":805,"133":764,"134":5112,"135":2583,"136":92,"COMANDO":4,"EN BLANCO":136,"IMPUGNADO":0,"NULO":66,"RECURRIDO":3}},"46119":{"mesas":12,"mesasEnCero":0,"votos":{"132":373,"133":123,"134":1408,"135":882,"136":26,"COMANDO":0,"EN BLANCO":33,"IMPUGNADO":0,"NULO":20,"RECURRIDO":0}},"46126":{"mesas":9,"mesasEnCero":0,"votos":{"132":213,"133":174,"134":1458,"135":743,"136":19,"COMANDO":1,"EN BLANCO":22,"IMPUGNADO":0,"NULO":9,"RECURRIDO":1}},"50007":{"mesas":298,"mesasEnCero":3,"votos":{"132":28056,"133":2437,"134":15281,"135":24730,"136":2484,"COMANDO":23,"EN BLANCO":1118,"IMPUGNADO":5,"NULO":838,"RECURRIDO":27}},"50014":{"mesas":115,"mesasEnCero":1,"votos":{"132":6733,"133":2535,"134":8017,"135":9559,"136":578,"COMANDO":9,"EN BLANCO":529,"IMPUGNADO":1,"NULO":209,"RECURRIDO":28}},"50021":{"mesas":461,"mesasEnCero":1,"votos":{"132":38811,"133":4813,"134":25080,"135":44037,"136":4913,"COMANDO":8,"EN BLANCO":1906,"IMPUGNADO":15,"NULO":1537,"RECURRIDO":60}},"50028":{"mesas":681,"mesasEnCero":1,"votos":{"132":49054,"133":6921,"134":36683,"135":76488,"136":6953,"COMANDO":22,"EN BLANCO":2793,"IMPUGNADO":25,"NULO":2592,"RECURRIDO":93}},"50035":{"mesas":108,"mesasEnCero":0,"votos":{"132":7329,"133":1292,"134":6062,"135":13458,"136":1058,"COMANDO":4,"EN BLANCO":575,"IMPUGNADO":1,"NULO":407,"RECURRIDO":7}},"50042":{"mesas":29,"mesasEnCero":1,"votos":{"132":1838,"133":146,"134":3303,"135":1997,"136":64,"COMANDO":3,"EN BLANCO":78,"IMPUGNADO":0,"NULO":35,"RECURRIDO":4}},"50049":{"mesas":489,"mesasEnCero":4,"votos":{"132":28558,"133":5188,"134":32352,"135":51855,"136":5031,"COMANDO":34,"EN BLANCO":2194,"IMPUGNADO":9,"NULO":1863,"RECURRIDO":91}},"50056":{"mesas":108,"mesasEnCero":1,"votos":{"132":3966,"133":968,"134":9877,"135":11129,"136":854,"COMANDO":2,"EN BLANCO":587,"IMPUGNADO":0,"NULO":280,"RECURRIDO":13}},"50063":{"mesas":335,"mesasEnCero":3,"votos":{"132":25965,"133":3433,"134":16552,"135":39208,"136":3040,"COMANDO":16,"EN BLANCO":1466,"IMPUGNADO":6,"NULO":1329,"RECURRIDO":59}},"50070":{"mesas":446,"mesasEnCero":4,"votos":{"132":26099,"133":4943,"134":26806,"135":54651,"136":4560,"COMANDO":18,"EN BLANCO":1852,"IMPUGNADO":2,"NULO":1773,"RECURRIDO":32}},"50077":{"mesas":75,"mesasEnCero":1,"votos":{"132":3273,"133":1255,"134":5438,"135":7054,"136":376,"COMANDO":2,"EN BLANCO":351,"IMPUGNADO":0,"NULO":207,"RECURRIDO":6}},"50084":{"mesas":135,"mesasEnCero":1,"votos":{"132":8200,"133":1399,"134":9020,"135":15521,"136":1101,"COMANDO":9,"EN BLANCO":678,"IMPUGNADO":0,"NULO":470,"RECURRIDO":10}},"50091":{"mesas":86,"mesasEnCero":0,"votos":{"132":4279,"133":959,"134":4978,"135":11368,"136":683,"COMANDO":1,"EN BLANCO":354,"IMPUGNADO":0,"NULO":255,"RECURRIDO":4}},"50098":{"mesas":283,"mesasEnCero":7,"votos":{"132":18483,"133":3057,"134":18482,"135":28821,"136":2400,"COMANDO":21,"EN BLANCO":1593,"IMPUGNADO":3,"NULO":1037,"RECURRIDO":34}},"50105":{"mesas":450,"mesasEnCero":5,"votos":{"132":23921,"133":5859,"134":30040,"135":48032,"136":2612,"COMANDO":28,"EN BLANCO":1671,"IMPUGNADO":4,"NULO":1604,"RECURRIDO":35}},"50112":{"mesas":46,"mesasEnCero":0,"votos":{"132":2021,"133":347,"134":4829,"135":4194,"136":247,"COMANDO":3,"EN BLANCO":166,"IMPUGNADO":1,"NULO":111,"RECURRIDO":3}},"50119":{"mesas":128,"mesasEnCero":2,"votos":{"132":6210,"133":1478,"134":8480,"135":15808,"136":1008,"COMANDO":6,"EN BLANCO":524,"IMPUGNADO":0,"NULO":301,"RECURRIDO":4}},"50126":{"mesas":84,"mesasEnCero":1,"votos":{"132":3679,"133":928,"134":4460,"135":11457,"136":610,"COMANDO":7,"EN BLANCO":427,"IMPUGNADO":0,"NULO":183,"RECURRIDO":1}},"54007":{"mesas":109,"mesasEnCero":1,"votos":{"132":4774,"133":1099,"134":10761,"135":11542,"136":374,"COMANDO":11,"EN BLANCO":602,"IMPUGNADO":0,"NULO":179,"RECURRIDO":4}},"54014":{"mesas":138,"mesasEnCero":1,"votos":{"132":3028,"133":1356,"134":14278,"135":15416,"136":406,"COMANDO":2,"EN BLANCO":1604,"IMPUGNADO":0,"NULO":132,"RECURRIDO":3}},"54021":{"mesas":88,"mesasEnCero":0,"votos":{"132":3033,"133":846,"134":9362,"135":8236,"136":266,"COMANDO":6,"EN BLANCO":485,"IMPUGNADO":2,"NULO":134,"RECURRIDO":3}},"54028":{"mesas":852,"mesasEnCero":5,"votos":{"132":45084,"133":10642,"134":70709,"135":89756,"136":3108,"COMANDO":30,"EN BLANCO":4494,"IMPUGNADO":23,"NULO":1579,"RECURRIDO":130}},"54035":{"mesas":24,"mesasEnCero":0,"votos":{"132":1439,"133":206,"134":2461,"135":1698,"136":56,"COMANDO":0,"EN BLANCO":164,"IMPUGNADO":0,"NULO":21,"RECURRIDO":0}},"54042":{"mesas":202,"mesasEnCero":2,"votos":{"132":5991,"133":2339,"134":19934,"135":22055,"136":1354,"COMANDO":4,"EN BLANCO":1262,"IMPUGNADO":5,"NULO":353,"RECURRIDO":28}},"54049":{"mesas":109,"mesasEnCero":0,"votos":{"132":2151,"133":873,"134":10382,"135":12297,"136":330,"COMANDO":3,"EN BLANCO":847,"IMPUGNADO":0,"NULO":135,"RECURRIDO":3}},"54056":{"mesas":178,"mesasEnCero":1,"votos":{"132":3399,"133":1344,"134":17819,"135":18292,"136":451,"COMANDO":4,"EN BLANCO":2714,"IMPUGNADO":0,"NULO":228,"RECURRIDO":7}},"54063":{"mesas":225,"mesasEnCero":0,"votos":{"132":7268,"133":2287,"134":19478,"135":25901,"136":761,"COMANDO":1,"EN BLANCO":1098,"IMPUGNADO":17,"NULO":353,"RECURRIDO":19}},"54070":{"mesas":124,"mesasEnCero":1,"votos":{"132":4343,"133":1323,"134":11443,"135":14587,"136":331,"COMANDO":9,"EN BLANCO":1187,"IMPUGNADO":0,"NULO":173,"RECURRIDO":13}},"54077":{"mesas":121,"mesasEnCero":0,"votos":{"132":3837,"133":1218,"134":11580,"135":14202,"136":329,"COMANDO":7,"EN BLANCO":796,"IMPUGNADO":1,"NULO":181,"RECURRIDO":6}},"54084":{"mesas":88,"mesasEnCero":0,"votos":{"132":2542,"133":1019,"134":9310,"135":9374,"136":362,"COMANDO":1,"EN BLANCO":354,"IMPUGNADO":0,"NULO":129,"RECURRIDO":10}},"54091":{"mesas":271,"mesasEnCero":2,"votos":{"132":9123,"133":2671,"134":27163,"135":29977,"136":867,"COMANDO":4,"EN BLANCO":1817,"IMPUGNADO":7,"NULO":352,"RECURRIDO":6}},"54098":{"mesas":147,"mesasEnCero":1,"votos":{"132":4621,"133":1290,"134":16015,"135":14618,"136":357,"COMANDO":14,"EN BLANCO":862,"IMPUGNADO":2,"NULO":161,"RECURRIDO":7}},"54105":{"mesas":56,"mesasEnCero":0,"votos":{"132":1781,"133":375,"134":6230,"135":5116,"136":140,"COMANDO":2,"EN BLANCO":463,"IMPUGNADO":0,"NULO":71,"RECURRIDO":8}},"54112":{"mesas":70,"mesasEnCero":0,"votos":{"132":974,"133":614,"134":9201,"135":5983,"136":372,"COMANDO":0,"EN BLANCO":875,"IMPUGNADO":0,"NULO":17,"RECURRIDO":3}},"54119":{"mesas":77,"mesasEnCero":1,"votos":{"132":1399,"133":464,"134":8936,"135":6579,"136":172,"COMANDO":1,"EN BLANCO":946,"IMPUGNADO":0,"NULO":17,"RECURRIDO":0}},"58007":{"mesas":31,"mesasEnCero":0,"votos":{"132":1054,"133":442,"134":2425,"135":1952,"136":274,"COMANDO":0,"EN BLANCO":337,"IMPUGNADO":0,"NULO":116,"RECURRIDO":10}},"58014":{"mesas":48,"mesasEnCero":0,"votos":{"132":1035,"133":437,"134":3985,"135":5513,"136":291,"COMANDO":4,"EN BLANCO":331,"IMPUGNADO":1,"NULO":180,"RECURRIDO":17}},"58021":{"mesas":10,"mesasEnCero":0,"votos":{"132":131,"133":80,"134":605,"135":183,"136":50,"COMANDO":0,"EN BLANCO":111,"IMPUGNADO":0,"NULO":8,"RECURRIDO":0}},"58028":{"mesas":16,"mesasEnCero":0,"votos":{"132":495,"133":243,"134":1092,"135":922,"136":88,"COMANDO":0,"EN BLANCO":161,"IMPUGNADO":0,"NULO":45,"RECURRIDO":1}},"58035":{"mesas":1055,"mesasEnCero":7,"votos":{"132":59268,"133":16202,"134":89099,"135":104272,"136":15565,"COMANDO":82,"EN BLANCO":5871,"IMPUGNADO":19,"NULO":4466,"RECURRIDO":229}},"58042":{"mesas":44,"mesasEnCero":0,"votos":{"132":2178,"133":745,"134":3553,"135":3011,"136":404,"COMANDO":3,"EN BLANCO":460,"IMPUGNADO":0,"NULO":135,"RECURRIDO":5}},"58049":{"mesas":47,"mesasEnCero":1,"votos":{"132":2352,"133":817,"134":4222,"135":3474,"136":585,"COMANDO":0,"EN BLANCO":498,"IMPUGNADO":1,"NULO":218,"RECURRIDO":4}},"58056":{"mesas":100,"mesasEnCero":1,"votos":{"132":6674,"133":1484,"134":6080,"135":8185,"136":1245,"COMANDO":1,"EN BLANCO":533,"IMPUGNADO":1,"NULO":518,"RECURRIDO":13}},"58063":{"mesas":22,"mesasEnCero":0,"votos":{"132":658,"133":330,"134":1845,"135":1453,"136":148,"COMANDO":0,"EN BLANCO":373,"IMPUGNADO":0,"NULO":81,"RECURRIDO":6}},"58070":{"mesas":42,"mesasEnCero":1,"votos":{"132":2504,"133":629,"134":2307,"135":3244,"136":414,"COMANDO":12,"EN BLANCO":453,"IMPUGNADO":0,"NULO":117,"RECURRIDO":2}},"58077":{"mesas":26,"mesasEnCero":0,"votos":{"132":900,"133":421,"134":2000,"135":1574,"136":248,"COMANDO":0,"EN BLANCO":548,"IMPUGNADO":0,"NULO":129,"RECURRIDO":5}},"58084":{"mesas":19,"mesasEnCero":1,"votos":{"132":490,"133":184,"134":1567,"135":886,"136":122,"COMANDO":1,"EN BLANCO":345,"IMPUGNADO":0,"NULO":39,"RECURRIDO":0}},"58091":{"mesas":69,"mesasEnCero":0,"votos":{"132":1751,"133":991,"134":5106,"135":8203,"136":361,"COMANDO":1,"EN BLANCO":610,"IMPUGNADO":1,"NULO":250,"RECURRIDO":0}},"58098":{"mesas":15,"mesasEnCero":0,"votos":{"132":371,"133":218,"134":1391,"135":990,"136":123,"COMANDO":0,"EN BLANCO":132,"IMPUGNADO":0,"NULO":55,"RECURRIDO":3}},"58105":{"mesas":22,"mesasEnCero":0,"votos":{"132":1157,"133":245,"134":1295,"135":1838,"136":106,"COMANDO":1,"EN BLANCO":265,"IMPUGNADO":0,"NULO":69,"RECURRIDO":0}},"58112":{"mesas":104,"mesasEnCero":1,"votos":{"132":5909,"133":1747,"134":7938,"135":9694,"136":1214,"COMANDO":0,"EN BLANCO":890,"IMPUGNADO":0,"NULO":438,"RECURRIDO":6}},"62007":{"mesas":180,"mesasEnCero":4,"votos":{"132":8797,"133":2680,"134":16156,"135":13423,"136":1517,"COMANDO":145,"EN BLANCO":977,"IMPUGNADO":1,"NULO":588,"RECURRIDO":73}},"62014":{"mesas":95,"mesasEnCero":0,"votos":{"132":3799,"133":1366,"134":9353,"135":8719,"136":619,"COMANDO":46,"EN BLANCO":831,"IMPUGNADO":0,"NULO":362,"RECURRIDO":20}},"62021":{"mesas":386,"mesasEnCero":3,"votos":{"132":18494,"133":7577,"134":36657,"135":25169,"136":4859,"COMANDO":23,"EN BLANCO":1990,"IMPUGNADO":11,"NULO":1355,"RECURRIDO":42}},"62028":{"mesas":19,"mesasEnCero":0,"votos":{"132":686,"133":214,"134":1496,"135":1572,"136":104,"COMANDO":7,"EN BLANCO":88,"IMPUGNADO":0,"NULO":44,"RECURRIDO":1}},"62035":{"mesas":13,"mesasEnCero":0,"votos":{"132":269,"133":100,"134":1143,"135":710,"136":121,"COMANDO":5,"EN BLANCO":79,"IMPUGNADO":0,"NULO":50,"RECURRIDO":0}},"62042":{"mesas":863,"mesasEnCero":7,"votos":{"132":38998,"133":12365,"134":80004,"135":83233,"136":8944,"COMANDO":208,"EN BLANCO":6241,"IMPUGNADO":20,"NULO":3517,"RECURRIDO":112}},"62049":{"mesas":12,"mesasEnCero":0,"votos":{"132":194,"133":74,"134":1239,"135":555,"136":30,"COMANDO":11,"EN BLANCO":336,"IMPUGNADO":0,"NULO":21,"RECURRIDO":1}},"62056":{"mesas":8,"mesasEnCero":1,"votos":{"132":80,"133":39,"134":546,"135":112,"136":14,"COMANDO":0,"EN BLANCO":57,"IMPUGNADO":0,"NULO":8,"RECURRIDO":0}},"62063":{"mesas":38,"mesasEnCero":0,"votos":{"132":1985,"133":635,"134":3296,"135":3240,"136":268,"COMANDO":11,"EN BLANCO":230,"IMPUGNADO":0,"NULO":116,"RECURRIDO":6}},"62070":{"mesas":28,"mesasEnCero":0,"votos":{"132":1192,"133":404,"134":2753,"135":1586,"136":236,"COMANDO":3,"EN BLANCO":208,"IMPUGNADO":0,"NULO":82,"RECURRIDO":5}},"62077":{"mesas":89,"mesasEnCero":2,"votos":{"132":3551,"133":1553,"134":7995,"135":6783,"136":632,"COMANDO":0,"EN BLANCO":917,"IMPUGNADO":3,"NULO":263,"RECURRIDO":9}},"62084":{"mesas":17,"mesasEnCero":0,"votos":{"132":425,"133":129,"134":1297,"135":751,"136":74,"COMANDO":5,"EN BLANCO":46,"IMPUGNADO":0,"NULO":69,"RECURRIDO":2}},"62091":{"mesas":42,"mesasEnCero":0,"votos":{"132":1139,"133":346,"134":4200,"135":2184,"136":231,"COMANDO":13,"EN BLANCO":923,"IMPUGNADO":0,"NULO":117,"RECURRIDO":4}},"66007":{"mesas":160,"mesasEnCero":10,"votos":{"132":3945,"133":1148,"134":16596,"135":11863,"136":253,"COMANDO":10,"EN BLANCO":505,"IMPUGNADO":20,"NULO":210,"RECURRIDO":18}},"66014":{"mesas":26,"mesasEnCero":1,"votos":{"132":761,"133":226,"134":2058,"135":2244,"136":94,"COMANDO":1,"EN BLANCO":114,"IMPUGNADO":0,"NULO":37,"RECURRIDO":1}},"66021":{"mesas":46,"mesasEnCero":4,"votos":{"132":1199,"133":929,"134":4018,"135":3748,"136":189,"COMANDO":1,"EN BLANCO":171,"IMPUGNADO":3,"NULO":68,"RECURRIDO":6}},"66028":{"mesas":1321,"mesasEnCero":36,"votos":{"132":57663,"133":26430,"134":96286,"135":146818,"136":8091,"COMANDO":87,"EN BLANCO":3860,"IMPUGNADO":105,"NULO":4067,"RECURRIDO":502}},"66035":{"mesas":129,"mesasEnCero":4,"votos":{"132":4304,"133":2091,"134":10195,"135":15011,"136":593,"COMANDO":8,"EN BLANCO":293,"IMPUGNADO":12,"NULO":262,"RECURRIDO":31}},"66042":{"mesas":61,"mesasEnCero":4,"votos":{"132":1968,"133":782,"134":4574,"135":6755,"136":193,"COMANDO":9,"EN BLANCO":166,"IMPUGNADO":3,"NULO":94,"RECURRIDO":10}},"66049":{"mesas":126,"mesasEnCero":3,"votos":{"132":3580,"133":1671,"134":13032,"135":12719,"136":514,"COMANDO":11,"EN BLANCO":267,"IMPUGNADO":5,"NULO":235,"RECURRIDO":45}},"66056":{"mesas":414,"mesasEnCero":19,"votos":{"132":8236,"133":3095,"134":50297,"135":29339,"136":907,"COMANDO":56,"EN BLANCO":786,"IMPUGNADO":57,"NULO":660,"RECURRIDO":38}},"66063":{"mesas":14,"mesasEnCero":1,"votos":{"132":322,"133":89,"134":924,"135":1038,"136":21,"COMANDO":3,"EN BLANCO":45,"IMPUGNADO":0,"NULO":13,"RECURRIDO":3}},"66070":{"mesas":26,"mesasEnCero":20,"votos":{"132":40,"133":28,"134":717,"135":463,"136":2,"COMANDO":0,"EN BLANCO":26,"IMPUGNADO":1,"NULO":2,"RECURRIDO":0}},"66077":{"mesas":48,"mesasEnCero":4,"votos":{"132":2191,"133":685,"134":3363,"135":4897,"136":215,"COMANDO":4,"EN BLANCO":82,"IMPUGNADO":9,"NULO":68,"RECURRIDO":14}},"66084":{"mesas":19,"mesasEnCero":2,"votos":{"132":380,"133":162,"134":1816,"135":1449,"136":32,"COMANDO":1,"EN BLANCO":33,"IMPUGNADO":2,"NULO":32,"RECURRIDO":4}},"66091":{"mesas":5,"mesasEnCero":0,"votos":{"132":63,"133":48,"134":588,"135":361,"136":11,"COMANDO":1,"EN BLANCO":24,"IMPUGNADO":0,"NULO":4,"RECURRIDO":0}},"66098":{"mesas":25,"mesasEnCero":3,"votos":{"132":628,"133":278,"134":2158,"135":2363,"136":41,"COMANDO":1,"EN BLANCO":39,"IMPUGNADO":2,"NULO":39,"RECURRIDO":6}},"66105":{"mesas":20,"mesasEnCero":2,"votos":{"132":291,"133":239,"134":1737,"135":1792,"136":87,"COMANDO":0,"EN BLANCO":63,"IMPUGNADO":0,"NULO":32,"RECURRIDO":3}},"66112":{"mesas":110,"mesasEnCero":4,"votos":{"132":3358,"133":1945,"134":10400,"135":9378,"136":305,"COMANDO":15,"EN BLANCO":218,"IMPUGNADO":6,"NULO":194,"RECURRIDO":15}},"66119":{"mesas":19,"mesasEnCero":0,"votos":{"132":329,"133":86,"134":1779,"135":1442,"136":18,"COMANDO":1,"EN BLANCO":65,"IMPUGNADO":0,"NULO":13,"RECURRIDO":3}},"66126":{"mesas":360,"mesasEnCero":7,"votos":{"132":9393,"133":4287,"134":34550,"135":33405,"136":1128,"COMANDO":50,"EN BLANCO":950,"IMPUGNADO":22,"NULO":623,"RECURRIDO":56}},"66133":{"mesas":97,"mesasEnCero":11,"votos":{"132":634,"133":193,"134":12036,"135":3000,"136":86,"COMANDO":115,"EN BLANCO":109,"IMPUGNADO":4,"NULO":83,"RECURRIDO":34}},"66140":{"mesas":87,"mesasEnCero":5,"votos":{"132":2440,"133":1374,"134":8092,"135":5798,"136":177,"COMANDO":7,"EN BLANCO":237,"IMPUGNADO":0,"NULO":134,"RECURRIDO":31}},"66147":{"mesas":119,"mesasEnCero":1,"votos":{"132":4494,"133":1986,"134":9742,"135":13208,"136":501,"COMANDO":19,"EN BLANCO":417,"IMPUGNADO":7,"NULO":298,"RECURRIDO":34}},"66154":{"mesas":23,"mesasEnCero":3,"votos":{"132":386,"133":185,"134":2290,"135":1413,"136":64,"COMANDO":1,"EN BLANCO":52,"IMPUGNADO":2,"NULO":28,"RECURRIDO":0}},"66161":{"mesas":35,"mesasEnCero":28,"votos":{"132":79,"133":33,"134":508,"135":611,"136":11,"COMANDO":0,"EN BLANCO":7,"IMPUGNADO":0,"NULO":23,"RECURRIDO":1}},"70007":{"mesas":69,"mesasEnCero":6,"votos":{"132":2701,"133":875,"134":5869,"135":6489,"136":379,"COMANDO":9,"EN BLANCO":323,"IMPUGNADO":0,"NULO":153,"RECURRIDO":14}},"70014":{"mesas":27,"mesasEnCero":3,"votos":{"132":1143,"133":319,"134":2057,"135":2175,"136":139,"COMANDO":1,"EN BLANCO":74,"IMPUGNADO":0,"NULO":58,"RECURRIDO":0}},"70021":{"mesas":26,"mesasEnCero":3,"votos":{"132":1281,"133":289,"134":1740,"135":2169,"136":121,"COMANDO":0,"EN BLANCO":171,"IMPUGNADO":0,"NULO":75,"RECURRIDO":0}},"70028":{"mesas":284,"mesasEnCero":15,"votos":{"132":24955,"133":4310,"134":15810,"135":22204,"136":1337,"COMANDO":2,"EN BLANCO":664,"IMPUGNADO":8,"NULO":574,"RECURRIDO":28}},"70035":{"mesas":95,"mesasEnCero":1,"votos":{"132":4149,"133":1307,"134":10373,"135":7383,"136":515,"COMANDO":1,"EN BLANCO":247,"IMPUGNADO":1,"NULO":157,"RECURRIDO":7}},"70042":{"mesas":212,"mesasEnCero":13,"votos":{"132":8590,"133":3319,"134":19800,"135":19246,"136":1352,"COMANDO":6,"EN BLANCO":861,"IMPUGNADO":9,"NULO":633,"RECURRIDO":38}},"70049":{"mesas":25,"mesasEnCero":1,"votos":{"132":1347,"133":296,"134":1675,"135":1989,"136":111,"COMANDO":2,"EN BLANCO":117,"IMPUGNADO":0,"NULO":50,"RECURRIDO":1}},"70056":{"mesas":65,"mesasEnCero":1,"votos":{"132":2826,"133":894,"134":7620,"135":3709,"136":336,"COMANDO":3,"EN BLANCO":225,"IMPUGNADO":0,"NULO":148,"RECURRIDO":6}},"70063":{"mesas":28,"mesasEnCero":1,"votos":{"132":1172,"133":336,"134":2623,"135":2715,"136":162,"COMANDO":1,"EN BLANCO":114,"IMPUGNADO":0,"NULO":47,"RECURRIDO":11}},"70070":{"mesas":146,"mesasEnCero":8,"votos":{"132":5575,"133":2214,"134":12678,"135":14692,"136":884,"COMANDO":9,"EN BLANCO":627,"IMPUGNADO":1,"NULO":333,"RECURRIDO":7}},"70077":{"mesas":291,"mesasEnCero":14,"votos":{"132":14085,"133":5434,"134":23744,"135":27288,"136":1847,"COMANDO":20,"EN BLANCO":939,"IMPUGNADO":1,"NULO":792,"RECURRIDO":104}},"70084":{"mesas":219,"mesasEnCero":7,"votos":{"132":16550,"133":3659,"134":16337,"135":19130,"136":1246,"COMANDO":7,"EN BLANCO":804,"IMPUGNADO":4,"NULO":528,"RECURRIDO":39}},"70091":{"mesas":32,"mesasEnCero":0,"votos":{"132":1163,"133":594,"134":3506,"135":2929,"136":179,"COMANDO":0,"EN BLANCO":220,"IMPUGNADO":0,"NULO":80,"RECURRIDO":7}},"70098":{"mesas":132,"mesasEnCero":5,"votos":{"132":10703,"133":1947,"134":8632,"135":11641,"136":725,"COMANDO":0,"EN BLANCO":484,"IMPUGNADO":1,"NULO":374,"RECURRIDO":11}},"70105":{"mesas":62,"mesasEnCero":2,"votos":{"132":3439,"133":643,"134":5095,"135":5353,"136":245,"COMANDO":1,"EN BLANCO":246,"IMPUGNADO":4,"NULO":150,"RECURRIDO":0}},"70112":{"mesas":14,"mesasEnCero":2,"votos":{"132":388,"133":0,"134":2057,"135":907,"136":90,"COMANDO":2,"EN BLANCO":55,"IMPUGNADO":0,"NULO":8,"RECURRIDO":1}},"70119":{"mesas":23,"mesasEnCero":3,"votos":{"132":1012,"133":318,"134":1660,"135":1455,"136":80,"COMANDO":0,"EN BLANCO":63,"IMPUGNADO":0,"NULO":30,"RECURRIDO":0}},"70126":{"mesas":46,"mesasEnCero":2,"votos":{"132":1626,"133":511,"134":4876,"135":3339,"136":208,"COMANDO":3,"EN BLANCO":199,"IMPUGNADO":2,"NULO":66,"RECURRIDO":2}},"70133":{"mesas":14,"mesasEnCero":3,"votos":{"132":413,"133":162,"134":1371,"135":1008,"136":69,"COMANDO":0,"EN BLANCO":41,"IMPUGNADO":0,"NULO":17,"RECURRIDO":2}},"74007":{"mesas":63,"mesasEnCero":0,"votos":{"132":2427,"133":727,"134":5226,"135":5205,"136":200,"COMANDO":1,"EN BLANCO":321,"IMPUGNADO":0,"NULO":148,"RECURRIDO":2}},"74014":{"mesas":24,"mesasEnCero":3,"votos":{"132":661,"133":121,"134":1059,"135":963,"136":56,"COMANDO":2,"EN BLANCO":57,"IMPUGNADO":0,"NULO":15,"RECURRIDO":0}},"74021":{"mesas":49,"mesasEnCero":2,"votos":{"132":1976,"133":404,"134":3157,"135":3982,"136":135,"COMANDO":2,"EN BLANCO":204,"IMPUGNADO":1,"NULO":110,"RECURRIDO":3}},"74028":{"mesas":64,"mesasEnCero":1,"votos":{"132":2957,"133":1113,"134":4792,"135":6584,"136":246,"COMANDO":1,"EN BLANCO":292,"IMPUGNADO":0,"NULO":155,"RECURRIDO":2}},"74035":{"mesas":354,"mesasEnCero":4,"votos":{"132":19622,"133":5807,"134":21472,"135":41110,"136":1763,"COMANDO":3,"EN BLANCO":1557,"IMPUGNADO":15,"NULO":940,"RECURRIDO":30}},"74042":{"mesas":40,"mesasEnCero":0,"votos":{"132":1617,"133":247,"134":2834,"135":3576,"136":90,"COMANDO":1,"EN BLANCO":189,"IMPUGNADO":0,"NULO":37,"RECURRIDO":2}},"74049":{"mesas":105,"mesasEnCero":1,"votos":{"132":5322,"133":2553,"134":6895,"135":9171,"136":541,"COMANDO":0,"EN BLANCO":398,"IMPUGNADO":4,"NULO":379,"RECURRIDO":5}},"74056":{"mesas":594,"mesasEnCero":3,"votos":{"132":31565,"133":8903,"134":39736,"135":66623,"136":3896,"COMANDO":28,"EN BLANCO":2757,"IMPUGNADO":10,"NULO":1603,"RECURRIDO":224}},"74063":{"mesas":18,"mesasEnCero":0,"votos":{"132":677,"133":142,"134":1510,"135":1037,"136":37,"COMANDO":0,"EN BLANCO":92,"IMPUGNADO":1,"NULO":25,"RECURRIDO":2}},"78007":{"mesas":42,"mesasEnCero":1,"votos":{"132":1090,"133":468,"134":3077,"135":3177,"136":176,"COMANDO":9,"EN BLANCO":656,"IMPUGNADO":0,"NULO":111,"RECURRIDO":4}},"78014":{"mesas":342,"mesasEnCero":12,"votos":{"132":8655,"133":5410,"134":23700,"135":23619,"136":1857,"COMANDO":69,"EN BLANCO":5333,"IMPUGNADO":8,"NULO":1231,"RECURRIDO":47}},"78021":{"mesas":362,"mesasEnCero":16,"votos":{"132":13997,"133":3754,"134":26160,"135":24359,"136":1833,"COMANDO":17,"EN BLANCO":3236,"IMPUGNADO":11,"NULO":1237,"RECURRIDO":43}},"78028":{"mesas":76,"mesasEnCero":2,"votos":{"132":1985,"133":766,"134":6212,"135":4759,"136":616,"COMANDO":37,"EN BLANCO":553,"IMPUGNADO":5,"NULO":310,"RECURRIDO":5}},"78035":{"mesas":36,"mesasEnCero":0,"votos":{"132":854,"133":283,"134":2864,"135":2581,"136":176,"COMANDO":16,"EN BLANCO":596,"IMPUGNADO":0,"NULO":107,"RECURRIDO":2}},"78042":{"mesas":36,"mesasEnCero":0,"votos":{"132":1141,"133":476,"134":1837,"135":2867,"136":184,"COMANDO":7,"EN BLANCO":517,"IMPUGNADO":0,"NULO":68,"RECURRIDO":4}},"78049":{"mesas":17,"mesasEnCero":0,"votos":{"132":379,"133":154,"134":1212,"135":988,"136":106,"COMANDO":14,"EN BLANCO":377,"IMPUGNADO":0,"NULO":39,"RECURRIDO":0}},"82007":{"mesas":115,"mesasEnCero":0,"votos":{"132":8272,"133":4093,"134":6038,"135":10957,"136":333,"COMANDO":0,"EN BLANCO":354,"IMPUGNADO":0,"NULO":253,"RECURRIDO":2}},"82014":{"mesas":214,"mesasEnCero":1,"votos":{"132":15939,"133":7131,"134":11612,"135":18238,"136":899,"COMANDO":13,"EN BLANCO":587,"IMPUGNADO":8,"NULO":552,"RECURRIDO":0}},"82021":{"mesas":459,"mesasEnCero":4,"votos":{"132":33085,"133":16537,"134":21353,"135":39564,"136":1350,"COMANDO":53,"EN BLANCO":933,"IMPUGNADO":3,"NULO":1106,"RECURRIDO":4}},"82028":{"mesas":228,"mesasEnCero":3,"votos":{"132":14256,"133":6378,"134":18339,"135":17747,"136":1229,"COMANDO":24,"EN BLANCO":599,"IMPUGNADO":2,"NULO":635,"RECURRIDO":1}},"82035":{"mesas":62,"mesasEnCero":0,"votos":{"132":3381,"133":716,"134":4314,"135":4827,"136":133,"COMANDO":9,"EN BLANCO":118,"IMPUGNADO":0,"NULO":141,"RECURRIDO":0}},"82042":{"mesas":494,"mesasEnCero":2,"votos":{"132":36915,"133":13354,"134":26609,"135":44550,"136":1856,"COMANDO":7,"EN BLANCO":1193,"IMPUGNADO":4,"NULO":1165,"RECURRIDO":1}},"82049":{"mesas":464,"mesasEnCero":4,"votos":{"132":27734,"133":8056,"134":36272,"135":38440,"136":1185,"COMANDO":51,"EN BLANCO":859,"IMPUGNADO":0,"NULO":1064,"RECURRIDO":1}},"82056":{"mesas":179,"mesasEnCero":0,"votos":{"132":11564,"133":5710,"134":11021,"135":15749,"136":744,"COMANDO":0,"EN BLANCO":507,"IMPUGNADO":0,"NULO":421,"RECURRIDO":0}},"82063":{"mesas":1330,"mesasEnCero":12,"votos":{"132":85542,"133":25068,"134":94217,"135":97083,"136":5661,"COMANDO":190,"EN BLANCO":2615,"IMPUGNADO":16,"NULO":4075,"RECURRIDO":49}},"82070":{"mesas":282,"mesasEnCero":0,"votos":{"132":20094,"133":6852,"134":11560,"135":28144,"136":766,"COMANDO":40,"EN BLANCO":655,"IMPUGNADO":0,"NULO":690,"RECURRIDO":8}},"82077":{"mesas":82,"mesasEnCero":0,"votos":{"132":4029,"133":1130,"134":5278,"135":7342,"136":172,"COMANDO":9,"EN BLANCO":142,"IMPUGNADO":0,"NULO":119,"RECURRIDO":5}},"82084":{"mesas":3050,"mesasEnCero":25,"votos":{"132":203995,"133":54449,"134":262897,"135":219820,"136":19504,"COMANDO":392,"EN BLANCO":7157,"IMPUGNADO":31,"NULO":11072,"RECURRIDO":79}},"82091":{"mesas":189,"mesasEnCero":1,"votos":{"132":10545,"133":5221,"134":10249,"135":14275,"136":416,"COMANDO":35,"EN BLANCO":325,"IMPUGNADO":0,"NULO":326,"RECURRIDO":0}},"82098":{"mesas":89,"mesasEnCero":1,"votos":{"132":4519,"133":1410,"134":6710,"135":5728,"136":166,"COMANDO":1,"EN BLANCO":200,"IMPUGNADO":0,"NULO":232,"RECURRIDO":0}},"82105":{"mesas":211,"mesasEnCero":1,"votos":{"132":13367,"133":5278,"134":13648,"135":17065,"136":688,"COMANDO":11,"EN BLANCO":562,"IMPUGNADO":0,"NULO":489,"RECURRIDO":2}},"82112":{"mesas":117,"mesasEnCero":1,"votos":{"132":7342,"133":2680,"134":6304,"135":9888,"136":246,"COMANDO":1,"EN BLANCO":202,"IMPUGNADO":1,"NULO":303,"RECURRIDO":1}},"82119":{"mesas":455,"mesasEnCero":2,"votos":{"132":26104,"133":11091,"134":35170,"135":43498,"136":2489,"COMANDO":27,"EN BLANCO":1145,"IMPUGNADO":8,"NULO":1470,"RECURRIDO":167}},"82126":{"mesas":165,"mesasEnCero":0,"votos":{"132":11214,"133":5984,"134":7693,"135":15461,"136":425,"COMANDO":0,"EN BLANCO":327,"IMPUGNADO":0,"NULO":513,"RECURRIDO":1}},"82133":{"mesas":147,"mesasEnCero":0,"votos":{"132":6780,"133":2067,"134":11957,"135":9437,"136":291,"COMANDO":14,"EN BLANCO":311,"IMPUGNADO":0,"NULO":309,"RECURRIDO":0}},"86007":{"mesas":24,"mesasEnCero":1,"votos":{"132":977,"133":109,"134":3018,"135":1142,"136":32,"COMANDO":3,"EN BLANCO":72,"IMPUGNADO":2,"NULO":31,"RECURRIDO":1}},"86014":{"mesas":44,"mesasEnCero":2,"votos":{"132":459,"133":84,"134":7279,"135":1888,"136":44,"COMANDO":7,"EN BLANCO":84,"IMPUGNADO":3,"NULO":24,"RECURRIDO":0}},"86021":{"mesas":35,"mesasEnCero":1,"votos":{"132":236,"133":105,"134":6477,"135":1305,"136":46,"COMANDO":7,"EN BLANCO":61,"IMPUGNADO":3,"NULO":29,"RECURRIDO":9}},"86028":{"mesas":59,"mesasEnCero":0,"votos":{"132":730,"133":199,"134":11407,"135":2612,"136":133,"COMANDO":22,"EN BLANCO":117,"IMPUGNADO":0,"NULO":41,"RECURRIDO":0}},"86035":{"mesas":395,"mesasEnCero":7,"votos":{"132":7840,"133":2189,"134":65175,"135":24562,"136":1385,"COMANDO":68,"EN BLANCO":1617,"IMPUGNADO":32,"NULO":801,"RECURRIDO":86}},"86042":{"mesas":26,"mesasEnCero":1,"votos":{"132":808,"133":156,"134":2737,"135":2532,"136":64,"COMANDO":6,"EN BLANCO":68,"IMPUGNADO":0,"NULO":34,"RECURRIDO":1}},"86049":{"mesas":750,"mesasEnCero":16,"votos":{"132":22506,"133":5020,"134":114186,"135":52471,"136":3786,"COMANDO":217,"EN BLANCO":3192,"IMPUGNADO":31,"NULO":1670,"RECURRIDO":76}},"86056":{"mesas":78,"mesasEnCero":2,"votos":{"132":910,"133":304,"134":13970,"135":3837,"136":157,"COMANDO":14,"EN BLANCO":177,"IMPUGNADO":2,"NULO":47,"RECURRIDO":5}},"86063":{"mesas":99,"mesasEnCero":0,"votos":{"132":1674,"133":887,"134":17402,"135":4345,"136":331,"COMANDO":26,"EN BLANCO":277,"IMPUGNADO":3,"NULO":171,"RECURRIDO":1}},"86070":{"mesas":49,"mesasEnCero":1,"votos":{"132":284,"133":113,"134":9736,"135":900,"136":59,"COMANDO":10,"EN BLANCO":52,"IMPUGNADO":1,"NULO":40,"RECURRIDO":1}},"86077":{"mesas":108,"mesasEnCero":1,"votos":{"132":1866,"133":594,"134":19011,"135":6213,"136":230,"COMANDO":23,"EN BLANCO":332,"IMPUGNADO":10,"NULO":140,"RECURRIDO":4}},"86084":{"mesas":26,"mesasEnCero":0,"votos":{"132":283,"133":73,"134":4441,"135":822,"136":51,"COMANDO":6,"EN BLANCO":42,"IMPUGNADO":0,"NULO":14,"RECURRIDO":0}},"86091":{"mesas":40,"mesasEnCero":2,"votos":{"132":278,"133":77,"134":7203,"135":1287,"136":42,"COMANDO":11,"EN BLANCO":63,"IMPUGNADO":12,"NULO":28,"RECURRIDO":0}},"86098":{"mesas":47,"mesasEnCero":1,"votos":{"132":633,"133":154,"134":7992,"135":2035,"136":77,"COMANDO":9,"EN BLANCO":106,"IMPUGNADO":1,"NULO":38,"RECURRIDO":0}},"86105":{"mesas":61,"mesasEnCero":0,"votos":{"132":968,"133":360,"134":9553,"135":3416,"136":125,"COMANDO":20,"EN BLANCO":178,"IMPUGNADO":0,"NULO":78,"RECURRIDO":4}},"86112":{"mesas":6,"mesasEnCero":0,"votos":{"132":121,"133":18,"134":375,"135":138,"136":3,"COMANDO":4,"EN BLANCO":10,"IMPUGNADO":1,"NULO":3,"RECURRIDO":0}},"86119":{"mesas":93,"mesasEnCero":0,"votos":{"132":1361,"133":353,"134":14830,"135":5774,"136":117,"COMANDO":29,"EN BLANCO":214,"IMPUGNADO":8,"NULO":83,"RECURRIDO":5}},"86126":{"mesas":43,"mesasEnCero":0,"votos":{"132":805,"133":470,"134":5931,"135":2373,"136":68,"COMANDO":21,"EN BLANCO":160,"IMPUGNADO":1,"NULO":60,"RECURRIDO":3}},"86133":{"mesas":61,"mesasEnCero":1,"votos":{"132":611,"133":131,"134":11086,"135":2322,"136":54,"COMANDO":18,"EN BLANCO":128,"IMPUGNADO":2,"NULO":27,"RECURRIDO":3}},"86140":{"mesas":30,"mesasEnCero":1,"votos":{"132":604,"133":319,"134":3143,"135":1807,"136":64,"COMANDO":16,"EN BLANCO":49,"IMPUGNADO":0,"NULO":38,"RECURRIDO":2}},"86147":{"mesas":155,"mesasEnCero":2,"votos":{"132":2183,"133":633,"134":27974,"135":8044,"136":530,"COMANDO":38,"EN BLANCO":472,"IMPUGNADO":5,"NULO":340,"RECURRIDO":6}},"86154":{"mesas":14,"mesasEnCero":1,"votos":{"132":669,"133":132,"134":1286,"135":909,"136":22,"COMANDO":7,"EN BLANCO":9,"IMPUGNADO":0,"NULO":11,"RECURRIDO":0}},"86161":{"mesas":123,"mesasEnCero":0,"votos":{"132":2138,"133":569,"134":21413,"135":7612,"136":236,"COMANDO":29,"EN BLANCO":365,"IMPUGNADO":2,"NULO":148,"RECURRIDO":9}},"86168":{"mesas":33,"mesasEnCero":1,"votos":{"132":267,"133":88,"134":5135,"135":1307,"136":31,"COMANDO":13,"EN BLANCO":58,"IMPUGNADO":1,"NULO":26,"RECURRIDO":0}},"86175":{"mesas":28,"mesasEnCero":0,"votos":{"132":161,"133":60,"134":4973,"135":652,"136":35,"COMANDO":9,"EN BLANCO":44,"IMPUGNADO":0,"NULO":31,"RECURRIDO":2}},"86182":{"mesas":12,"mesasEnCero":0,"votos":{"132":114,"133":20,"134":2012,"135":298,"136":12,"COMANDO":10,"EN BLANCO":31,"IMPUGNADO":1,"NULO":4,"RECURRIDO":0}},"86189":{"mesas":25,"mesasEnCero":0,"votos":{"132":275,"133":88,"134":5118,"135":741,"136":51,"COMANDO":7,"EN BLANCO":77,"IMPUGNADO":0,"NULO":28,"RECURRIDO":0}},"90007":{"mesas":124,"mesasEnCero":3,"votos":{"132":1956,"133":563,"134":19127,"135":7960,"136":222,"COMANDO":1,"EN BLANCO":412,"IMPUGNADO":0,"NULO":115,"RECURRIDO":8}},"90014":{"mesas":515,"mesasEnCero":2,"votos":{"132":11459,"133":4207,"134":75761,"135":49213,"136":2197,"COMANDO":23,"EN BLANCO":2852,"IMPUGNADO":11,"NULO":1069,"RECURRIDO":71}},"90021":{"mesas":210,"mesasEnCero":2,"votos":{"132":8898,"133":2241,"134":26068,"135":18871,"136":590,"COMANDO":0,"EN BLANCO":1029,"IMPUGNADO":1,"NULO":401,"RECURRIDO":2}},"90028":{"mesas":99,"mesasEnCero":0,"votos":{"132":2143,"133":872,"134":13591,"135":9638,"136":257,"COMANDO":1,"EN BLANCO":492,"IMPUGNADO":1,"NULO":197,"RECURRIDO":3}},"90035":{"mesas":40,"mesasEnCero":1,"votos":{"132":658,"133":205,"134":7029,"135":2113,"136":61,"COMANDO":0,"EN BLANCO":171,"IMPUGNADO":0,"NULO":32,"RECURRIDO":2}},"90042":{"mesas":81,"mesasEnCero":1,"votos":{"132":2778,"133":694,"134":10992,"135":6909,"136":173,"COMANDO":0,"EN BLANCO":335,"IMPUGNADO":2,"NULO":103,"RECURRIDO":2}},"90049":{"mesas":54,"mesasEnCero":0,"votos":{"132":1218,"133":324,"134":7961,"135":4317,"136":82,"COMANDO":0,"EN BLANCO":213,"IMPUGNADO":0,"NULO":87,"RECURRIDO":1}},"90056":{"mesas":156,"mesasEnCero":2,"votos":{"132":5262,"133":992,"134":23924,"135":11221,"136":275,"COMANDO":8,"EN BLANCO":631,"IMPUGNADO":1,"NULO":262,"RECURRIDO":9}},"90063":{"mesas":169,"mesasEnCero":2,"votos":{"132":5859,"133":1918,"134":20199,"135":18228,"136":495,"COMANDO":37,"EN BLANCO":987,"IMPUGNADO":1,"NULO":406,"RECURRIDO":21}},"90070":{"mesas":176,"mesasEnCero":2,"votos":{"132":4300,"133":1705,"134":27605,"135":13817,"136":449,"COMANDO":0,"EN BLANCO":741,"IMPUGNADO":1,"NULO":208,"RECURRIDO":15}},"90077":{"mesas":151,"mesasEnCero":2,"votos":{"132":3504,"133":1313,"134":25969,"135":11107,"136":373,"COMANDO":1,"EN BLANCO":802,"IMPUGNADO":2,"NULO":173,"RECURRIDO":10}},"90084":{"mesas":1344,"mesasEnCero":12,"votos":{"132":70807,"133":17570,"134":124880,"135":134068,"136":6799,"COMANDO":55,"EN BLANCO":9506,"IMPUGNADO":26,"NULO":3697,"RECURRIDO":215}},"90091":{"mesas":93,"mesasEnCero":0,"votos":{"132":2053,"133":561,"134":15310,"135":6006,"136":134,"COMANDO":0,"EN BLANCO":315,"IMPUGNADO":0,"NULO":78,"RECURRIDO":1}},"90098":{"mesas":49,"mesasEnCero":1,"votos":{"132":1098,"133":448,"134":7003,"135":3932,"136":194,"COMANDO":23,"EN BLANCO":257,"IMPUGNADO":0,"NULO":129,"RECURRIDO":5}},"90105":{"mesas":371,"mesasEnCero":8,"votos":{"132":12111,"133":4961,"134":40079,"135":41138,"136":1784,"COMANDO":71,"EN BLANCO":2054,"IMPUGNADO":14,"NULO":1048,"RECURRIDO":50}},"90112":{"mesas":56,"mesasEnCero":0,"votos":{"132":1236,"133":453,"134":6585,"135":4982,"136":106,"COMANDO":18,"EN BLANCO":283,"IMPUGNADO":0,"NULO":112,"RECURRIDO":1}},"90119":{"mesas":231,"mesasEnCero":4,"votos":{"132":17790,"133":3059,"134":19062,"135":22472,"136":961,"COMANDO":0,"EN BLANCO":1336,"IMPUGNADO":9,"NULO":544,"RECURRIDO":100}},"94008":{"mesas":264,"mesasEnCero":1,"votos":{"132":7473,"133":4576,"134":23712,"135":17943,"136":2219,"COMANDO":6,"EN BLANCO":759,"IMPUGNADO":44,"NULO":979,"RECURRIDO":21}},"94011":{"mesas":21,"mesasEnCero":0,"votos":{"132":434,"133":238,"134":1475,"135":1883,"136":88,"COMANDO":0,"EN BLANCO":46,"IMPUGNADO":1,"NULO":72,"RECURRIDO":12}},"94015":{"mesas":225,"mesasEnCero":2,"votos":{"132":7924,"133":4894,"134":15353,"135":15928,"136":1780,"COMANDO":4,"EN BLANCO":782,"IMPUGNADO":22,"NULO":734,"RECURRIDO":49}},"02007":{"mesas":515,"mesasEnCero":7,"votos":{"132":45975,"133":3230,"134":38645,"135":25657,"136":3981,"COMANDO":309,"EN BLANCO":2456,"IMPUGNADO":15,"NULO":949,"RECURRIDO":33}},"02014":{"mesas":400,"mesasEnCero":6,"votos":{"132":57022,"133":2250,"134":19225,"135":17875,"136":1912,"COMANDO":64,"EN BLANCO":1244,"IMPUGNADO":16,"NULO":581,"RECURRIDO":46}},"02021":{"mesas":450,"mesasEnCero":5,"votos":{"132":39075,"133":3362,"134":38993,"135":23562,"136":4571,"COMANDO":27,"EN BLANCO":1798,"IMPUGNADO":7,"NULO":1038,"RECURRIDO":32}},"02028":{"mesas":526,"mesasEnCero":12,"votos":{"132":39963,"133":4211,"134":51401,"135":29077,"136":5586,"COMANDO":142,"EN BLANCO":2712,"IMPUGNADO":25,"NULO":1384,"RECURRIDO":20}},"02035":{"mesas":446,"mesasEnCero":7,"votos":{"132":43259,"133":3675,"134":42504,"135":20595,"136":4814,"COMANDO":39,"EN BLANCO":1860,"IMPUGNADO":15,"NULO":867,"RECURRIDO":34}},"02042":{"mesas":459,"mesasEnCero":7,"votos":{"132":54873,"133":3698,"134":39230,"135":20043,"136":4208,"COMANDO":101,"EN BLANCO":1687,"IMPUGNADO":7,"NULO":825,"RECURRIDO":29}},"02049":{"mesas":504,"mesasEnCero":4,"votos":{"132":48420,"133":4193,"134":44622,"135":28137,"136":4863,"COMANDO":121,"EN BLANCO":2410,"IMPUGNADO":5,"NULO":1072,"RECURRIDO":46}},"02056":{"mesas":422,"mesasEnCero":13,"votos":{"132":26068,"133":3238,"134":43136,"135":27845,"136":4285,"COMANDO":72,"EN BLANCO":3289,"IMPUGNADO":18,"NULO":1225,"RECURRIDO":16}},"02063":{"mesas":427,"mesasEnCero":10,"votos":{"132":37413,"133":4047,"134":39233,"135":25544,"136":4578,"COMANDO":122,"EN BLANCO":2054,"IMPUGNADO":15,"NULO":1036,"RECURRIDO":23}},"02070":{"mesas":426,"mesasEnCero":10,"votos":{"132":41986,"133":4164,"134":37457,"135":23062,"136":4719,"COMANDO":87,"EN BLANCO":1915,"IMPUGNADO":13,"NULO":988,"RECURRIDO":26}},"02077":{"mesas":498,"mesasEnCero":7,"votos":{"132":54758,"133":4588,"134":41468,"135":25858,"136":5061,"COMANDO":53,"EN BLANCO":2191,"IMPUGNADO":12,"NULO":1173,"RECURRIDO":44}},"02084":{"mesas":552,"mesasEnCero":2,"votos":{"132":64831,"133":5013,"134":45856,"135":27422,"136":5307,"COMANDO":126,"EN BLANCO":2263,"IMPUGNADO":11,"NULO":1211,"RECURRIDO":32}},"02091":{"mesas":628,"mesasEnCero":7,"votos":{"132":87321,"133":4321,"134":37526,"135":27643,"136":3887,"COMANDO":145,"EN BLANCO":2390,"IMPUGNADO":15,"NULO":1034,"RECURRIDO":29}},"02098":{"mesas":599,"mesasEnCero":7,"votos":{"132":80939,"133":3621,"134":35459,"135":25920,"136":3613,"COMANDO":221,"EN BLANCO":1894,"IMPUGNADO":8,"NULO":889,"RECURRIDO":41}},"02105":{"mesas":474,"mesasEnCero":8,"votos":{"132":45464,"133":3996,"134":46077,"135":21184,"136":4760,"COMANDO":81,"EN BLANCO":2148,"IMPUGNADO":1,"NULO":1095,"RECURRIDO":34}},"06007":{"mesas":46,"mesasEnCero":1,"votos":{"132":3426,"133":599,"134":2611,"135":3422,"136":169,"COMANDO":19,"EN BLANCO":361,"IMPUGNADO":0,"NULO":51,"RECURRIDO":2}},"06014":{"mesas":32,"mesasEnCero":1,"votos":{"132":1934,"133":438,"134":2991,"135":2312,"136":119,"COMANDO":16,"EN BLANCO":441,"IMPUGNADO":0,"NULO":72,"RECURRIDO":2}},"06021":{"mesas":30,"mesasEnCero":0,"votos":{"132":2268,"133":356,"134":2710,"135":2179,"136":123,"COMANDO":1,"EN BLANCO":292,"IMPUGNADO":0,"NULO":1,"RECURRIDO":2}},"06028":{"mesas":1307,"mesasEnCero":31,"votos":{"132":63045,"133":12191,"134":173547,"135":79349,"136":15165,"COMANDO":185,"EN BLANCO":8821,"IMPUGNADO":69,"NULO":2709,"RECURRIDO":89}},"06035":{"mesas":847,"mesasEnCero":13,"votos":{"132":53651,"133":6563,"134":110106,"135":45868,"136":8370,"COMANDO":279,"EN BLANCO":5110,"IMPUGNADO":14,"NULO":1087,"RECURRIDO":66}},"06042":{"mesas":61,"mesasEnCero":0,"votos":{"132":4253,"133":868,"134":4332,"135":3623,"136":297,"COMANDO":36,"EN BLANCO":676,"IMPUGNADO":0,"NULO":75,"RECURRIDO":6}},"06049":{"mesas":177,"mesasEnCero":2,"votos":{"132":11662,"133":2807,"134":14306,"135":13076,"136":1095,"COMANDO":22,"EN BLANCO":1316,"IMPUGNADO":6,"NULO":464,"RECURRIDO":11}},"06056":{"mesas":726,"mesasEnCero":6,"votos":{"132":55366,"133":8270,"134":52967,"135":60996,"136":7387,"COMANDO":211,"EN BLANCO":5242,"IMPUGNADO":26,"NULO":2008,"RECURRIDO":84}},"06063":{"mesas":121,"mesasEnCero":2,"votos":{"132":9986,"133":1942,"134":7835,"135":10100,"136":575,"COMANDO":23,"EN BLANCO":987,"IMPUGNADO":2,"NULO":215,"RECURRIDO":1}},"06070":{"mesas":94,"mesasEnCero":3,"votos":{"132":4576,"133":1232,"134":10528,"135":6227,"136":453,"COMANDO":7,"EN BLANCO":879,"IMPUGNADO":15,"NULO":185,"RECURRIDO":29}},"06077":{"mesas":77,"mesasEnCero":3,"votos":{"132":5334,"133":1073,"134":6993,"135":5902,"136":252,"COMANDO":11,"EN BLANCO":643,"IMPUGNADO":0,"NULO":78,"RECURRIDO":5}},"06084":{"mesas":56,"mesasEnCero":0,"votos":{"132":2770,"133":768,"134":5471,"135":3749,"136":304,"COMANDO":17,"EN BLANCO":1138,"IMPUGNADO":1,"NULO":75,"RECURRIDO":3}},"06091":{"mesas":787,"mesasEnCero":15,"votos":{"132":39351,"133":7307,"134":103047,"135":54563,"136":9382,"COMANDO":267,"EN BLANCO":5709,"IMPUGNADO":36,"NULO":1140,"RECURRIDO":40}},"06098":{"mesas":235,"mesasEnCero":6,"votos":{"132":13605,"133":2028,"134":29945,"135":14244,"136":2306,"COMANDO":66,"EN BLANCO":2022,"IMPUGNADO":10,"NULO":212,"RECURRIDO":17}},"06105":{"mesas":96,"mesasEnCero":0,"votos":{"132":7832,"133":1041,"134":7817,"135":6948,"136":461,"COMANDO":41,"EN BLANCO":696,"IMPUGNADO":1,"NULO":127,"RECURRIDO":6}},"06112":{"mesas":114,"mesasEnCero":3,"votos":{"132":8341,"133":1622,"134":9593,"135":7832,"136":450,"COMANDO":17,"EN BLANCO":926,"IMPUGNADO":4,"NULO":208,"RECURRIDO":13}},"06119":{"mesas":78,"mesasEnCero":0,"votos":{"132":5778,"133":931,"134":7628,"135":5890,"136":387,"COMANDO":32,"EN BLANCO":711,"IMPUGNADO":1,"NULO":126,"RECURRIDO":18}},"06126":{"mesas":248,"mesasEnCero":6,"votos":{"132":19820,"133":2199,"134":23910,"135":17199,"136":2106,"COMANDO":39,"EN BLANCO":2291,"IMPUGNADO":4,"NULO":418,"RECURRIDO":8}},"06134":{"mesas":149,"mesasEnCero":9,"votos":{"132":8013,"133":1431,"134":16412,"135":10819,"136":1323,"COMANDO":73,"EN BLANCO":913,"IMPUGNADO":10,"NULO":200,"RECURRIDO":23}},"06140":{"mesas":39,"mesasEnCero":0,"votos":{"132":3408,"133":703,"134":2783,"135":3467,"136":175,"COMANDO":0,"EN BLANCO":412,"IMPUGNADO":0,"NULO":34,"RECURRIDO":4}},"06147":{"mesas":62,"mesasEnCero":0,"votos":{"132":4143,"133":761,"134":4746,"135":5221,"136":303,"COMANDO":35,"EN BLANCO":594,"IMPUGNADO":0,"NULO":21,"RECURRIDO":60}},"06154":{"mesas":32,"mesasEnCero":0,"votos":{"132":2531,"133":347,"134":3402,"135":1825,"136":148,"COMANDO":11,"EN BLANCO":442,"IMPUGNADO":0,"NULO":17,"RECURRIDO":2}},"06161":{"mesas":41,"mesasEnCero":0,"votos":{"132":2745,"133":576,"134":4050,"135":3285,"136":133,"COMANDO":0,"EN BLANCO":523,"IMPUGNADO":1,"NULO":7,"RECURRIDO":2}},"06168":{"mesas":25,"mesasEnCero":0,"votos":{"132":1760,"133":241,"134":2593,"135":1572,"136":86,"COMANDO":9,"EN BLANCO":205,"IMPUGNADO":1,"NULO":37,"RECURRIDO":0}},"06175":{"mesas":65,"mesasEnCero":0,"votos":{"132":4138,"133":1207,"134":6826,"135":4343,"136":307,"COMANDO":18,"EN BLANCO":642,"IMPUGNADO":0,"NULO":65,"RECURRIDO":5}},"06182":{"mesas":151,"mesasEnCero":2,"votos":{"132":12037,"133":1637,"134":7485,"135":15121,"136":890,"COMANDO":13,"EN BLANCO":1122,"IMPUGNADO":4,"NULO":277,"RECURRIDO":11}},"06189":{"mesas":47,"mesasEnCero":0,"votos":{"132":3755,"133":418,"134":3030,"135":3139,"136":174,"COMANDO":35,"EN BLANCO":452,"IMPUGNADO":0,"NULO":60,"RECURRIDO":6}},"06196":{"mesas":60,"mesasEnCero":2,"votos":{"132":4597,"133":647,"134":3534,"135":5007,"136":380,"COMANDO":34,"EN BLANCO":557,"IMPUGNADO":0,"NULO":127,"RECURRIDO":3}},"06203":{"mesas":106,"mesasEnCero":1,"votos":{"132":7173,"133":2100,"134":7095,"135":8533,"136":720,"COMANDO":83,"EN BLANCO":857,"IMPUGNADO":0,"NULO":322,"RECURRIDO":5}},"06210":{"mesas":131,"mesasEnCero":0,"votos":{"132":8128,"133":2007,"134":13379,"135":10193,"136":765,"COMANDO":42,"EN BLANCO":818,"IMPUGNADO":0,"NULO":243,"RECURRIDO":21}},"06218":{"mesas":107,"mesasEnCero":1,"votos":{"132":8714,"133":1503,"134":8367,"135":7139,"136":595,"COMANDO":35,"EN BLANCO":1157,"IMPUGNADO":2,"NULO":63,"RECURRIDO":3}},"06224":{"mesas":181,"mesasEnCero":3,"votos":{"132":10400,"133":5925,"134":15845,"135":12573,"136":780,"COMANDO":48,"EN BLANCO":2252,"IMPUGNADO":7,"NULO":219,"RECURRIDO":30}},"06231":{"mesas":46,"mesasEnCero":0,"votos":{"132":3619,"133":375,"134":3768,"135":3614,"136":154,"COMANDO":25,"EN BLANCO":486,"IMPUGNADO":0,"NULO":48,"RECURRIDO":2}},"06238":{"mesas":75,"mesasEnCero":1,"votos":{"132":7151,"133":657,"134":6506,"135":5415,"136":228,"COMANDO":25,"EN BLANCO":817,"IMPUGNADO":3,"NULO":147,"RECURRIDO":12}},"06245":{"mesas":167,"mesasEnCero":3,"votos":{"132":7665,"133":1088,"134":24388,"135":9447,"136":1629,"COMANDO":110,"EN BLANCO":1281,"IMPUGNADO":1,"NULO":121,"RECURRIDO":18}},"06252":{"mesas":565,"mesasEnCero":11,"votos":{"132":29676,"133":5403,"134":63308,"135":44742,"136":5274,"COMANDO":91,"EN BLANCO":4448,"IMPUGNADO":23,"NULO":833,"RECURRIDO":155}},"06260":{"mesas":687,"mesasEnCero":23,"votos":{"132":35116,"133":6367,"134":82369,"135":49147,"136":7584,"COMANDO":148,"EN BLANCO":5133,"IMPUGNADO":42,"NULO":1448,"RECURRIDO":46}},"06266":{"mesas":96,"mesasEnCero":1,"votos":{"132":6269,"133":1149,"134":8363,"135":8142,"136":569,"COMANDO":27,"EN BLANCO":707,"IMPUGNADO":64,"NULO":172,"RECURRIDO":21}},"06270":{"mesas":410,"mesasEnCero":10,"votos":{"132":17902,"133":3339,"134":51731,"135":32832,"136":4084,"COMANDO":54,"EN BLANCO":3916,"IMPUGNADO":4,"NULO":490,"RECURRIDO":17}},"06274":{"mesas":962,"mesasEnCero":28,"votos":{"132":31242,"133":7330,"134":138034,"135":59727,"136":10133,"COMANDO":123,"EN BLANCO":9167,"IMPUGNADO":8,"NULO":1030,"RECURRIDO":36}},"06277":{"mesas":24,"mesasEnCero":1,"votos":{"132":2186,"133":153,"134":2184,"135":1667,"136":73,"COMANDO":11,"EN BLANCO":159,"IMPUGNADO":0,"NULO":36,"RECURRIDO":4}},"06280":{"mesas":114,"mesasEnCero":1,"votos":{"132":8514,"133":1020,"134":10489,"135":7897,"136":773,"COMANDO":72,"EN BLANCO":903,"IMPUGNADO":2,"NULO":170,"RECURRIDO":15}},"06287":{"mesas":29,"mesasEnCero":1,"votos":{"132":2461,"133":233,"134":2202,"135":1919,"136":50,"COMANDO":14,"EN BLANCO":279,"IMPUGNADO":0,"NULO":9,"RECURRIDO":3}},"06294":{"mesas":48,"mesasEnCero":0,"votos":{"132":3912,"133":510,"134":3297,"135":3776,"136":118,"COMANDO":17,"EN BLANCO":386,"IMPUGNADO":0,"NULO":33,"RECURRIDO":0}},"06301":{"mesas":50,"mesasEnCero":1,"votos":{"132":4507,"133":546,"134":4169,"135":3356,"136":211,"COMANDO":19,"EN BLANCO":470,"IMPUGNADO":0,"NULO":35,"RECURRIDO":6}},"06308":{"mesas":11,"mesasEnCero":0,"votos":{"132":740,"133":84,"134":968,"135":402,"136":24,"COMANDO":7,"EN BLANCO":140,"IMPUGNADO":1,"NULO":4,"RECURRIDO":3}},"06315":{"mesas":58,"mesasEnCero":0,"votos":{"132":4604,"133":707,"134":3932,"135":4216,"136":402,"COMANDO":20,"EN BLANCO":690,"IMPUGNADO":4,"NULO":30,"RECURRIDO":0}},"06322":{"mesas":30,"mesasEnCero":2,"votos":{"132":2195,"133":282,"134":1998,"135":2153,"136":113,"COMANDO":31,"EN BLANCO":347,"IMPUGNADO":0,"NULO":109,"RECURRIDO":3}},"06329":{"mesas":42,"mesasEnCero":1,"votos":{"132":2924,"133":470,"134":4694,"135":2822,"136":275,"COMANDO":4,"EN BLANCO":364,"IMPUGNADO":4,"NULO":50,"RECURRIDO":4}},"06336":{"mesas":16,"mesasEnCero":1,"votos":{"132":1328,"133":102,"134":1233,"135":1020,"136":50,"COMANDO":5,"EN BLANCO":97,"IMPUGNADO":0,"NULO":23,"RECURRIDO":1}},"06343":{"mesas":39,"mesasEnCero":1,"votos":{"132":2429,"133":245,"134":3726,"135":2593,"136":149,"COMANDO":15,"EN BLANCO":343,"IMPUGNADO":0,"NULO":22,"RECURRIDO":8}},"06351":{"mesas":31,"mesasEnCero":0,"votos":{"132":2395,"133":256,"134":3248,"135":2183,"136":121,"COMANDO":6,"EN BLANCO":300,"IMPUGNADO":0,"NULO":49,"RECURRIDO":2}},"06357":{"mesas":1643,"mesasEnCero":17,"votos":{"132":121752,"133":16320,"134":140990,"135":113464,"136":14925,"COMANDO":248,"EN BLANCO":10077,"IMPUGNADO":79,"NULO":4659,"RECURRIDO":226}},"06364":{"mesas":264,"mesasEnCero":2,"votos":{"132":12543,"133":1985,"134":31331,"135":19316,"136":2153,"COMANDO":6,"EN BLANCO":2411,"IMPUGNADO":16,"NULO":319,"RECURRIDO":20}},"06371":{"mesas":1012,"mesasEnCero":23,"votos":{"132":62941,"133":8584,"134":113590,"135":63294,"136":10200,"COMANDO":235,"EN BLANCO":4989,"IMPUGNADO":25,"NULO":1848,"RECURRIDO":97}},"06385":{"mesas":49,"mesasEnCero":0,"votos":{"132":3871,"133":545,"134":4549,"135":3284,"136":204,"COMANDO":11,"EN BLANCO":416,"IMPUGNADO":0,"NULO":35,"RECURRIDO":13}},"06392":{"mesas":79,"mesasEnCero":1,"votos":{"132":5773,"133":1427,"134":4417,"135":6720,"136":172,"COMANDO":22,"EN BLANCO":925,"IMPUGNADO":1,"NULO":122,"RECURRIDO":3}},"06399":{"mesas":31,"mesasEnCero":1,"votos":{"132":2292,"133":262,"134":2839,"135":2099,"136":113,"COMANDO":16,"EN BLANCO":299,"IMPUGNADO":0,"NULO":4,"RECURRIDO":0}},"06406":{"mesas":26,"mesasEnCero":0,"votos":{"132":1865,"133":265,"134":2089,"135":1777,"136":88,"COMANDO":10,"EN BLANCO":212,"IMPUGNADO":2,"NULO":37,"RECURRIDO":4}},"06408":{"mesas":453,"mesasEnCero":3,"votos":{"132":27228,"133":3920,"134":54804,"135":29293,"136":4978,"COMANDO":138,"EN BLANCO":2082,"IMPUGNADO":27,"NULO":976,"RECURRIDO":68}},"06410":{"mesas":423,"mesasEnCero":4,"votos":{"132":29404,"133":4168,"134":49586,"135":26170,"136":4688,"COMANDO":72,"EN BLANCO":2050,"IMPUGNADO":30,"NULO":643,"RECURRIDO":85}},"06412":{"mesas":658,"mesasEnCero":10,"votos":{"132":24765,"133":5206,"134":92431,"135":43166,"136":7221,"COMANDO":134,"EN BLANCO":5868,"IMPUGNADO":36,"NULO":1008,"RECURRIDO":29}},"06413":{"mesas":242,"mesasEnCero":2,"votos":{"132":18367,"133":3942,"134":21918,"135":17067,"136":1412,"COMANDO":32,"EN BLANCO":1576,"IMPUGNADO":0,"NULO":421,"RECURRIDO":14}},"06420":{"mesas":229,"mesasEnCero":2,"votos":{"132":14798,"133":2758,"134":19645,"135":17435,"136":2058,"COMANDO":70,"EN BLANCO":1422,"IMPUGNADO":9,"NULO":345,"RECURRIDO":35}},"06427":{"mesas":2994,"mesasEnCero":51,"votos":{"132":131684,"133":25429,"134":422105,"135":178951,"136":35022,"COMANDO":564,"EN BLANCO":21273,"IMPUGNADO":87,"NULO":4477,"RECURRIDO":117}},"06434":{"mesas":1084,"mesasEnCero":20,"votos":{"132":75390,"133":8784,"134":131751,"135":58031,"136":11609,"COMANDO":153,"EN BLANCO":6431,"IMPUGNADO":43,"NULO":1417,"RECURRIDO":150}},"06441":{"mesas":1653,"mesasEnCero":37,"votos":{"132":129295,"133":14317,"134":171174,"135":97324,"136":16797,"COMANDO":478,"EN BLANCO":8685,"IMPUGNADO":61,"NULO":3044,"RECURRIDO":187}},"06448":{"mesas":31,"mesasEnCero":0,"votos":{"132":2143,"133":230,"134":2974,"135":2047,"136":113,"COMANDO":7,"EN BLANCO":316,"IMPUGNADO":0,"NULO":43,"RECURRIDO":8}},"06455":{"mesas":70,"mesasEnCero":2,"votos":{"132":4539,"133":938,"134":5881,"135":4878,"136":407,"COMANDO":44,"EN BLANCO":687,"IMPUGNADO":0,"NULO":88,"RECURRIDO":4}},"06462":{"mesas":46,"mesasEnCero":0,"votos":{"132":3136,"133":547,"134":4450,"135":3536,"136":160,"COMANDO":12,"EN BLANCO":429,"IMPUGNADO":1,"NULO":70,"RECURRIDO":4}},"06466":{"mesas":15,"mesasEnCero":0,"votos":{"132":1431,"133":164,"134":1203,"135":1067,"136":70,"COMANDO":4,"EN BLANCO":194,"IMPUGNADO":0,"NULO":15,"RECURRIDO":0}},"06469":{"mesas":119,"mesasEnCero":2,"votos":{"132":9790,"133":1477,"134":8687,"135":8263,"136":558,"COMANDO":37,"EN BLANCO":910,"IMPUGNADO":15,"NULO":102,"RECURRIDO":19}},"06476":{"mesas":46,"mesasEnCero":1,"votos":{"132":3306,"133":495,"134":3640,"135":3209,"136":176,"COMANDO":20,"EN BLANCO":419,"IMPUGNADO":2,"NULO":105,"RECURRIDO":6}},"06483":{"mesas":99,"mesasEnCero":4,"votos":{"132":8375,"133":1356,"134":7351,"135":6963,"136":494,"COMANDO":23,"EN BLANCO":925,"IMPUGNADO":0,"NULO":65,"RECURRIDO":3}},"06490":{"mesas":1474,"mesasEnCero":29,"votos":{"132":84525,"133":11925,"134":195846,"135":85401,"136":15635,"COMANDO":298,"EN BLANCO":8654,"IMPUGNADO":47,"NULO":2900,"RECURRIDO":122}},"06497":{"mesas":278,"mesasEnCero":5,"votos":{"132":19909,"133":2580,"134":26535,"135":19762,"136":2254,"COMANDO":0,"EN BLANCO":2030,"IMPUGNADO":7,"NULO":485,"RECURRIDO":29}},"06505":{"mesas":50,"mesasEnCero":6,"votos":{"132":3523,"133":395,"134":3442,"135":2906,"136":227,"COMANDO":45,"EN BLANCO":593,"IMPUGNADO":0,"NULO":11,"RECURRIDO":1}},"06511":{"mesas":32,"mesasEnCero":0,"votos":{"132":3188,"133":237,"134":2750,"135":1929,"136":122,"COMANDO":13,"EN BLANCO":282,"IMPUGNADO":0,"NULO":39,"RECURRIDO":3}},"06515":{"mesas":801,"mesasEnCero":11,"votos":{"132":34784,"133":6633,"134":108950,"135":56008,"136":9019,"COMANDO":153,"EN BLANCO":4977,"IMPUGNADO":44,"NULO":1032,"RECURRIDO":105}},"06518":{"mesas":95,"mesasEnCero":0,"votos":{"132":5845,"133":844,"134":9142,"135":6524,"136":687,"COMANDO":31,"EN BLANCO":713,"IMPUGNADO":3,"NULO":116,"RECURRIDO":1}},"06525":{"mesas":140,"mesasEnCero":2,"votos":{"132":6340,"133":1341,"134":18885,"135":8959,"136":1009,"COMANDO":0,"EN BLANCO":1569,"IMPUGNADO":7,"NULO":236,"RECURRIDO":19}},"06532":{"mesas":172,"mesasEnCero":1,"votos":{"132":13725,"133":1552,"134":15840,"135":12947,"136":1309,"COMANDO":2,"EN BLANCO":1108,"IMPUGNADO":9,"NULO":305,"RECURRIDO":20}},"06539":{"mesas":1219,"mesasEnCero":49,"votos":{"132":48504,"133":9629,"134":161408,"135":75188,"136":13432,"COMANDO":192,"EN BLANCO":10109,"IMPUGNADO":66,"NULO":1765,"RECURRIDO":111}},"06547":{"mesas":62,"mesasEnCero":0,"votos":{"132":4842,"133":742,"134":4882,"135":4181,"136":307,"COMANDO":23,"EN BLANCO":599,"IMPUGNADO":0,"NULO":82,"RECURRIDO":3}},"06553":{"mesas":27,"mesasEnCero":1,"votos":{"132":1417,"133":234,"134":2672,"135":1867,"136":141,"COMANDO":13,"EN BLANCO":190,"IMPUGNADO":0,"NULO":35,"RECURRIDO":0}},"06560":{"mesas":1038,"mesasEnCero":34,"votos":{"132":38583,"133":8105,"134":139547,"135":68498,"136":10816,"COMANDO":197,"EN BLANCO":7876,"IMPUGNADO":28,"NULO":1337,"RECURRIDO":30}},"06568":{"mesas":798,"mesasEnCero":15,"votos":{"132":61878,"133":7912,"134":85720,"135":48000,"136":8744,"COMANDO":128,"EN BLANCO":3337,"IMPUGNADO":39,"NULO":1462,"RECURRIDO":108}},"06574":{"mesas":50,"mesasEnCero":0,"votos":{"132":3686,"133":489,"134":3872,"135":3824,"136":112,"COMANDO":21,"EN BLANCO":683,"IMPUGNADO":0,"NULO":86,"RECURRIDO":7}},"06581":{"mesas":250,"mesasEnCero":1,"votos":{"132":18124,"133":3362,"134":17361,"135":20030,"136":1691,"COMANDO":55,"EN BLANCO":3212,"IMPUGNADO":13,"NULO":440,"RECURRIDO":2}},"06588":{"mesas":133,"mesasEnCero":1,"votos":{"132":11177,"133":1753,"134":9028,"135":10223,"136":720,"COMANDO":1,"EN BLANCO":746,"IMPUGNADO":0,"NULO":210,"RECURRIDO":9}},"06595":{"mesas":292,"mesasEnCero":2,"votos":{"132":18903,"133":4834,"134":24134,"135":23314,"136":2284,"COMANDO":31,"EN BLANCO":1890,"IMPUGNADO":9,"NULO":623,"RECURRIDO":35}},"06602":{"mesas":86,"mesasEnCero":1,"votos":{"132":5685,"133":922,"134":7253,"135":6616,"136":485,"COMANDO":32,"EN BLANCO":532,"IMPUGNADO":0,"NULO":159,"RECURRIDO":3}},"06609":{"mesas":107,"mesasEnCero":3,"votos":{"132":7828,"133":1276,"134":9655,"135":7752,"136":534,"COMANDO":55,"EN BLANCO":1060,"IMPUGNADO":0,"NULO":232,"RECURRIDO":6}},"06616":{"mesas":16,"mesasEnCero":0,"votos":{"132":1510,"133":154,"134":1190,"135":1406,"136":39,"COMANDO":5,"EN BLANCO":203,"IMPUGNADO":0,"NULO":27,"RECURRIDO":3}},"06623":{"mesas":275,"mesasEnCero":4,"votos":{"132":21934,"133":4220,"134":20299,"135":21187,"136":1352,"COMANDO":10,"EN BLANCO":1682,"IMPUGNADO":10,"NULO":599,"RECURRIDO":14}},"06630":{"mesas":12,"mesasEnCero":0,"votos":{"132":688,"133":109,"134":1082,"135":850,"136":31,"COMANDO":9,"EN BLANCO":141,"IMPUGNADO":0,"NULO":14,"RECURRIDO":0}},"06638":{"mesas":794,"mesasEnCero":15,"votos":{"132":42954,"133":6631,"134":90537,"135":62486,"136":6617,"COMANDO":185,"EN BLANCO":5124,"IMPUGNADO":59,"NULO":1338,"RECURRIDO":59}},"06644":{"mesas":89,"mesasEnCero":1,"votos":{"132":5968,"133":862,"134":6076,"135":7653,"136":551,"COMANDO":40,"EN BLANCO":444,"IMPUGNADO":0,"NULO":161,"RECURRIDO":3}},"06648":{"mesas":204,"mesasEnCero":9,"votos":{"132":6803,"133":1555,"134":27430,"135":13499,"136":2037,"COMANDO":25,"EN BLANCO":2131,"IMPUGNADO":1,"NULO":467,"RECURRIDO":11}},"06651":{"mesas":45,"mesasEnCero":0,"votos":{"132":3794,"133":671,"134":2232,"135":3528,"136":201,"COMANDO":31,"EN BLANCO":278,"IMPUGNADO":1,"NULO":89,"RECURRIDO":2}},"06655":{"mesas":31,"mesasEnCero":2,"votos":{"132":2116,"133":300,"134":2580,"135":2037,"136":190,"COMANDO":5,"EN BLANCO":223,"IMPUGNADO":0,"NULO":45,"RECURRIDO":4}},"06658":{"mesas":1368,"mesasEnCero":25,"votos":{"132":83457,"133":10075,"134":177161,"135":81488,"136":13171,"COMANDO":389,"EN BLANCO":9323,"IMPUGNADO":33,"NULO":1483,"RECURRIDO":63}},"06665":{"mesas":93,"mesasEnCero":4,"votos":{"132":6229,"133":1168,"134":9182,"135":6592,"136":391,"COMANDO":2,"EN BLANCO":1000,"IMPUGNADO":0,"NULO":81,"RECURRIDO":3}},"06672":{"mesas":46,"mesasEnCero":0,"votos":{"132":3061,"133":619,"134":4015,"135":2748,"136":187,"COMANDO":20,"EN BLANCO":579,"IMPUGNADO":2,"NULO":13,"RECURRIDO":3}},"06679":{"mesas":46,"mesasEnCero":0,"votos":{"132":3867,"133":459,"134":3346,"135":3996,"136":141,"COMANDO":12,"EN BLANCO":725,"IMPUGNADO":0,"NULO":21,"RECURRIDO":3}},"06686":{"mesas":66,"mesasEnCero":1,"votos":{"132":5365,"133":1121,"134":4407,"135":4745,"136":275,"COMANDO":28,"EN BLANCO":621,"IMPUGNADO":1,"NULO":108,"RECURRIDO":1}},"06693":{"mesas":36,"mesasEnCero":0,"votos":{"132":3120,"133":393,"134":2919,"135":2376,"136":132,"COMANDO":14,"EN BLANCO":372,"IMPUGNADO":0,"NULO":54,"RECURRIDO":1}},"06700":{"mesas":56,"mesasEnCero":1,"votos":{"132":4072,"133":850,"134":3034,"135":4697,"136":247,"COMANDO":12,"EN BLANCO":719,"IMPUGNADO":0,"NULO":133,"RECURRIDO":3}},"06707":{"mesas":89,"mesasEnCero":0,"votos":{"132":7113,"133":1112,"134":6153,"135":7145,"136":368,"COMANDO":36,"EN BLANCO":762,"IMPUGNADO":0,"NULO":273,"RECURRIDO":9}},"06714":{"mesas":91,"mesasEnCero":1,"votos":{"132":5949,"133":1463,"134":7697,"135":7403,"136":470,"COMANDO":13,"EN BLANCO":688,"IMPUGNADO":1,"NULO":34,"RECURRIDO":17}},"06721":{"mesas":23,"mesasEnCero":0,"votos":{"132":2038,"133":264,"134":2093,"135":1612,"136":62,"COMANDO":10,"EN BLANCO":250,"IMPUGNADO":0,"NULO":27,"RECURRIDO":2}},"06728":{"mesas":63,"mesasEnCero":0,"votos":{"132":4231,"133":952,"134":5462,"135":4851,"136":281,"COMANDO":9,"EN BLANCO":694,"IMPUGNADO":0,"NULO":17,"RECURRIDO":6}},"06735":{"mesas":63,"mesasEnCero":2,"votos":{"132":5359,"133":700,"134":4977,"135":4658,"136":372,"COMANDO":21,"EN BLANCO":470,"IMPUGNADO":3,"NULO":109,"RECURRIDO":3}},"06742":{"mesas":24,"mesasEnCero":0,"votos":{"132":2330,"133":276,"134":1314,"135":1619,"136":57,"COMANDO":16,"EN BLANCO":181,"IMPUGNADO":0,"NULO":18,"RECURRIDO":1}},"06749":{"mesas":397,"mesasEnCero":6,"votos":{"132":25862,"133":2989,"134":45000,"135":25623,"136":3530,"COMANDO":17,"EN BLANCO":2277,"IMPUGNADO":7,"NULO":274,"RECURRIDO":43}},"06756":{"mesas":781,"mesasEnCero":10,"votos":{"132":85782,"133":6626,"134":57708,"135":49062,"136":6219,"COMANDO":172,"EN BLANCO":2740,"IMPUGNADO":32,"NULO":1537,"RECURRIDO":92}},"06760":{"mesas":704,"mesasEnCero":8,"votos":{"132":49453,"133":5514,"134":75578,"135":48338,"136":7081,"COMANDO":145,"EN BLANCO":4471,"IMPUGNADO":29,"NULO":1342,"RECURRIDO":64}},"06763":{"mesas":373,"mesasEnCero":9,"votos":{"132":25752,"133":5575,"134":33112,"135":28245,"136":2801,"COMANDO":31,"EN BLANCO":3336,"IMPUGNADO":8,"NULO":462,"RECURRIDO":3}},"06770":{"mesas":160,"mesasEnCero":3,"votos":{"132":9916,"133":2784,"134":14392,"135":13229,"136":742,"COMANDO":52,"EN BLANCO":1710,"IMPUGNADO":18,"NULO":226,"RECURRIDO":28}},"06778":{"mesas":188,"mesasEnCero":4,"votos":{"132":8264,"133":1464,"134":24691,"135":12616,"136":1386,"COMANDO":43,"EN BLANCO":1837,"IMPUGNADO":3,"NULO":355,"RECURRIDO":9}},"06784":{"mesas":30,"mesasEnCero":0,"votos":{"132":2430,"133":234,"134":3018,"135":2099,"136":104,"COMANDO":0,"EN BLANCO":298,"IMPUGNADO":0,"NULO":32,"RECURRIDO":10}},"06791":{"mesas":337,"mesasEnCero":4,"votos":{"132":25805,"133":6019,"134":25405,"135":25659,"136":2478,"COMANDO":18,"EN BLANCO":2296,"IMPUGNADO":4,"NULO":837,"RECURRIDO":11}},"06798":{"mesas":29,"mesasEnCero":1,"votos":{"132":2173,"133":211,"134":2368,"135":1729,"136":53,"COMANDO":18,"EN BLANCO":318,"IMPUGNADO":0,"NULO":16,"RECURRIDO":4}},"06805":{"mesas":947,"mesasEnCero":8,"votos":{"132":60506,"133":8263,"134":104456,"135":67521,"136":9691,"COMANDO":162,"EN BLANCO":5639,"IMPUGNADO":102,"NULO":1878,"RECURRIDO":58}},"06812":{"mesas":7,"mesasEnCero":0,"votos":{"132":590,"133":32,"134":751,"135":513,"136":13,"COMANDO":5,"EN BLANCO":117,"IMPUGNADO":0,"NULO":13,"RECURRIDO":1}},"06819":{"mesas":47,"mesasEnCero":0,"votos":{"132":2993,"133":662,"134":3295,"135":3860,"136":246,"COMANDO":14,"EN BLANCO":307,"IMPUGNADO":0,"NULO":59,"RECURRIDO":1}},"06826":{"mesas":122,"mesasEnCero":1,"votos":{"132":9594,"133":1799,"134":8571,"135":9368,"136":618,"COMANDO":34,"EN BLANCO":1062,"IMPUGNADO":1,"NULO":239,"RECURRIDO":9}},"06833":{"mesas":158,"mesasEnCero":1,"votos":{"132":10639,"133":2569,"134":13193,"135":11083,"136":1002,"COMANDO":78,"EN BLANCO":1437,"IMPUGNADO":2,"NULO":291,"RECURRIDO":12}},"06840":{"mesas":817,"mesasEnCero":10,"votos":{"132":59827,"133":7142,"134":87587,"135":51717,"136":8993,"COMANDO":187,"EN BLANCO":4413,"IMPUGNADO":42,"NULO":1592,"RECURRIDO":89}},"06847":{"mesas":21,"mesasEnCero":1,"votos":{"132":1489,"133":260,"134":1747,"135":1421,"136":72,"COMANDO":8,"EN BLANCO":338,"IMPUGNADO":0,"NULO":25,"RECURRIDO":3}},"06854":{"mesas":97,"mesasEnCero":2,"votos":{"132":7709,"133":1058,"134":7681,"135":7166,"136":351,"COMANDO":35,"EN BLANCO":925,"IMPUGNADO":0,"NULO":150,"RECURRIDO":10}},"06861":{"mesas":668,"mesasEnCero":8,"votos":{"132":75960,"133":5914,"134":48940,"135":38616,"136":5980,"COMANDO":160,"EN BLANCO":2574,"IMPUGNADO":41,"NULO":1407,"RECURRIDO":64}},"06868":{"mesas":94,"mesasEnCero":1,"votos":{"132":5829,"133":1049,"134":8250,"135":6709,"136":573,"COMANDO":24,"EN BLANCO":529,"IMPUGNADO":0,"NULO":192,"RECURRIDO":6}},"06875":{"mesas":74,"mesasEnCero":0,"votos":{"132":4692,"133":749,"134":3961,"135":8034,"136":283,"COMANDO":96,"EN BLANCO":1444,"IMPUGNADO":0,"NULO":176,"RECURRIDO":0}},"06882":{"mesas":295,"mesasEnCero":13,"votos":{"132":18271,"133":2652,"134":30980,"135":20380,"136":2062,"COMANDO":61,"EN BLANCO":2574,"IMPUGNADO":5,"NULO":451,"RECURRIDO":20}}},"vuelta":1}
// La vista viaja en el fragmento, separada de la copia del escenario.
// No se escriben votos, nombres de unidades ni resultados calculados en el enlace.
const nombresModelo4={fixed:'Ajuste local',national:'Redistribución nacional',census:'Cámara variable'}
function modeloDe4(item){
  const key=item?.modelo
  return typeof key==='string'&&Object.hasOwn(nombresModelo4,key)?key:'fixed'
}
// Una jurisdicción intacta conserva todas sus unidades y sólo las suyas.
// Esto también reconoce fusiones que conservan el identificador de una provincia.
function alcanceReparto4(mapa,unidades){
  const salidas=new Map(),entradas=new Map()
  for(const [id] of unidades){
    const desde=id.slice(0,2),hasta=mapa.by[id]
    if(!salidas.has(desde))salidas.set(desde,new Set())
    if(!entradas.has(hasta))entradas.set(hasta,new Set())
    salidas.get(desde).add(hasta)
    entradas.get(hasta).add(desde)
  }
  let afectadas=0
  for(const destinos of salidas.values()){
    if(destinos.size>1||entradas.get([...destinos][0]).size>1)afectadas++
  }
  const total=salidas.size
  const sugerido=entradas.has('pending')||entradas.size>51?'':afectadas*2>=total?'national':'fixed'
  return {afectadas,total,sugerido}
}

const reglasCongreso = '1'
function vistaElectoral(datos, ui, doble) {
  const p = new URLSearchParams({eleccion:datos.id})
  if (doble) {
    p.set('comparar','1')
    if (ui.mapSide==='a') p.set('mapa','a')
    if(ui.section==='pres'&&ui.group&&ui.origen641==='a')p.set('origen','a')
  }
  if (ui.layer==='who') p.set('candidato',ui.force)
  if (ui.group) p.set('distrito',ui.group)
  if (ui.local) p.set('unidad',ui.local)
  if (ui.section==='congress') {
    p.set('congreso',reglasCongreso)
    p.set('camara',ui.chamber)
    p.set('modelo',ui.model)
    if (ui.chamber==='districts' && ui.row) p.set('fila',ui.row)
  }
  return p.toString()
}
function leerVistaElectoral(params, datos, map, original) {
  const p = new URLSearchParams(params.join('&'))
  const claves = new Set(['origen','eleccion','comparar','mapa','candidato','distrito','unidad','congreso','camara','modelo','fila'])
  for (const key of p.keys()) {
    if (!claves.delete(key) || !p.get(key)) throw Error('Parámetro electoral inválido')
  }
  if (p.get('eleccion')!==datos.id) throw Error('Elección no disponible')
  const compare=p.has('comparar'), force=p.get('candidato')
  if (compare && p.get('comparar')!=='1') throw Error('Comparación inválida')
  if (p.has('mapa') && (!compare || p.get('mapa')!=='a')) throw Error('Vista inválida')
  if (force && !Object.hasOwn(datos.fuerzas,force)) throw Error('Candidato inválido')
  const group=p.get('distrito')||'', local=p.get('unidad')||''
  const maps=compare?[map,original]:[map]
  if (group && !maps.some(m=>Object.values(m.by).includes(group))) throw Error('Distrito sin territorio')
  if (local && (!group || !Object.hasOwn(datos.unidades,local) || !maps.some(m=>m.by[local]===group)))
    throw Error('Unidad ajena al distrito')
  const vista={compare,mapSide:p.get('mapa')||'b',group,local,layer:force?'who':'win',...(force?{force}:{})}
  if(p.has('origen')&&(!compare||!group||p.get('origen')!=='a'||p.has('congreso')))throw Error('Origen electoral inválido')
  if(compare&&group&&!p.has('congreso')){
    const existe=m=>local?m.by[local]===group:Object.values(m.by).includes(group)
    vista.origen641=p.has('origen')||!existe(map)?'a':'b'
    if(vista.origen641==='a'&&!existe(original))throw Error('Selección original inválida')
  }
  if (p.has('congreso')) {
    const chamber=p.get('camara'),model=p.get('modelo'),row=p.get('fila')||''
    if (p.get('congreso')!==reglasCongreso || !['dip','sen','districts'].includes(chamber) ||
        !Object.hasOwn(nombresModelo4,model)) throw Error('Simulación no disponible')
    if (row && (chamber!=='districts' || row==='pending' || !maps.some(m=>Object.values(m.by).includes(row))))
      throw Error('Provincia sin representación')
    Object.assign(vista,{section:'congress',chamber,model,row,pinned:row})
  } else if (p.has('camara')||p.has('modelo')||p.has('fila')) throw Error('Vista incompleta')
  return vista
}
if (typeof module !== 'undefined') module.exports={vistaElectoral,leerVistaElectoral}

  const xy = ([a, b]) => [(a + 64) * 820, (-b - 38) * 1000]
// Referencias geográficas fijas. Las únicas unidades editables siguen siendo las 527 originales.
const ciudades393 = [
  {"id":"0200701005","nombre":"Buenos Aires","rotulo":"Buenos Aires","alias":"CABA capital federal ciudad autónoma de Buenos Aires","unidad":"02007","lon":-58.381597,"lat":-34.60377},
  {"id":"14014010","nombre":"Córdoba","rotulo":"Córdoba","alias":"","unidad":"14014","lon":-64.183607,"lat":-31.416804,"capital":true},
  {"id":"82084270","nombre":"Rosario","rotulo":"Rosario","alias":"","unidad":"82084","lon":-60.633176,"lat":-32.947213},
  {"id":"50007010","nombre":"Mendoza","rotulo":"Mendoza","alias":"","unidad":"50007","lon":-68.844444,"lat":-32.889733,"capital":true},
  {"id":"90084010","nombre":"San Miguel de Tucumán","rotulo":"S. M. de Tucumán","alias":"Tucumán","unidad":"90084","lon":-65.20378,"lat":-26.830389,"capital":true},
  {"id":"66028050","nombre":"Salta","rotulo":"Salta","alias":"","unidad":"66028","lon":-65.410286,"lat":-24.789272,"capital":true},
  {"id":"06357110","nombre":"Mar del Plata","rotulo":"Mar del Plata","alias":"","unidad":"06357","lon":-57.548162,"lat":-37.997611},
  {"id":"70028010","nombre":"San Juan","rotulo":"San Juan","alias":"","unidad":"70028","lon":-68.525017,"lat":-31.537259,"capital":true},
  {"id":"82063170","nombre":"Santa Fe","rotulo":"Santa Fe","alias":"","unidad":"82063","lon":-60.710478,"lat":-31.657475,"capital":true},
  {"id":"58035070","nombre":"Neuquén","rotulo":"Neuquén","alias":"","unidad":"58035","lon":-68.059181,"lat":-38.951829,"capital":true},
  {"id":"86049110","nombre":"Santiago del Estero","rotulo":"Santiago del Estero","alias":"","unidad":"86049","lon":-64.259668,"lat":-27.787684,"capital":true},
  {"id":"18021020","nombre":"Corrientes","rotulo":"Corrientes","alias":"","unidad":"18021","lon":-58.839473,"lat":-27.463345,"capital":true},
  {"id":"22140060","nombre":"Resistencia","rotulo":"Resistencia","alias":"","unidad":"22140","lon":-58.986484,"lat":-27.451076,"capital":true},
  {"id":"54028030","nombre":"Posadas","rotulo":"Posadas","alias":"","unidad":"54028","lon":-55.89398,"lat":-27.366426,"capital":true},
  {"id":"38021060","nombre":"San Salvador de Jujuy","rotulo":"Jujuy","alias":"Jujuy","unidad":"38021","lon":-65.299483,"lat":-24.185829,"capital":true},
  {"id":"06056010","nombre":"Bahía Blanca","rotulo":"Bahía Blanca","alias":"","unidad":"06056","lon":-62.265447,"lat":-38.717605},
  {"id":"30084160","nombre":"Paraná","rotulo":"Paraná","alias":"","unidad":"30084","lon":-60.527426,"lat":-31.74016,"capital":true},
  {"id":"34014020","nombre":"Formosa","rotulo":"Formosa","alias":"","unidad":"34014","lon":-58.174896,"lat":-26.185009,"capital":true},
  {"id":"10049030","nombre":"San Fernando del Valle de Catamarca","rotulo":"Catamarca","alias":"Catamarca","unidad":"10049","lon":-65.778917,"lat":-28.469013,"capital":true},
  {"id":"74056150","nombre":"San Luis","rotulo":"San Luis","alias":"","unidad":"74056","lon":-66.336855,"lat":-33.302086,"capital":true},
  {"id":"46014010","nombre":"La Rioja","rotulo":"La Rioja","alias":"","unidad":"46014","lon":-66.855828,"lat":-29.412884,"capital":true},
  {"id":"26021030","nombre":"Comodoro Rivadavia","rotulo":"Comodoro Rivadavia","alias":"","unidad":"26021","lon":-67.48216,"lat":-45.865418},
  {"id":"14091250","nombre":"Villa Carlos Paz","rotulo":"Villa Carlos Paz","alias":"","unidad":"14091","lon":-64.494029,"lat":-31.417917},
  {"id":"14098230","nombre":"Río Cuarto","rotulo":"Río Cuarto","alias":"","unidad":"14098","lon":-64.349003,"lat":-33.123837},
  {"id":"30015060","nombre":"Concordia","rotulo":"Concordia","alias":"","unidad":"30015","lon":-58.017008,"lat":-31.391965},
  {"id":"06763050","nombre":"San Nicolás de los Arroyos","rotulo":"San Nicolás","alias":"","unidad":"06763","lon":-60.217058,"lat":-33.327581},
  {"id":"50105210","nombre":"San Rafael","rotulo":"San Rafael","alias":"","unidad":"50105","lon":-68.330417,"lat":-34.612861},
  {"id":"06791050","nombre":"Tandil","rotulo":"Tandil","alias":"","unidad":"06791","lon":-59.136898,"lat":-37.328695},
  {"id":"62021060","nombre":"San Carlos de Bariloche","rotulo":"Bariloche","alias":"Bariloche","unidad":"62021","lon":-71.310958,"lat":-41.134197},
  {"id":"42021020","nombre":"Santa Rosa","rotulo":"Santa Rosa","alias":"","unidad":"42021","lon":-64.29063,"lat":-36.620401,"capital":true},
  {"id":"74035070","nombre":"Villa Mercedes","rotulo":"Villa Mercedes","alias":"","unidad":"74035","lon":-65.462198,"lat":-33.674471},
  {"id":"14042170","nombre":"Villa María","rotulo":"Villa María","alias":"","unidad":"14042","lon":-63.248329,"lat":-32.413504},
  {"id":"78021040","nombre":"Río Gallegos","rotulo":"Río Gallegos","alias":"","unidad":"78021","lon":-69.215865,"lat":-51.623463,"capital":true},
  {"id":"82049180","nombre":"Reconquista","rotulo":"Reconquista","alias":"","unidad":"82049","lon":-59.643548,"lat":-29.144517},
  {"id":"06595070","nombre":"Olavarría","rotulo":"Olavarría","alias":"","unidad":"06595","lon":-60.323194,"lat":-36.893842},
  {"id":"50098100","nombre":"San Martín","rotulo":"San Martín","alias":"","unidad":"50098","lon":-68.475807,"lat":-33.087714},
  {"id":"26077040","nombre":"Trelew","rotulo":"Trelew","alias":"","unidad":"26077","lon":-65.309381,"lat":-43.253187},
  {"id":"62042450","nombre":"General Roca","rotulo":"General Roca","alias":"","unidad":"62042","lon":-67.574836,"lat":-39.02682},
  {"id":"06623100","nombre":"Pergamino","rotulo":"Pergamino","alias":"","unidad":"06623","lon":-60.574586,"lat":-33.891109},
  {"id":"82021310","nombre":"Rafaela","rotulo":"Rafaela","alias":"","unidad":"82021","lon":-61.491662,"lat":-31.252668},
  {"id":"30056070","nombre":"Gualeguaychú","rotulo":"Gualeguaychú","alias":"","unidad":"30056","lon":-58.51077,"lat":-33.007798},
  {"id":"26007020","nombre":"Puerto Madryn","rotulo":"Puerto Madryn","alias":"","unidad":"26007","lon":-65.036676,"lat":-42.767281},
  {"id":"94008010","nombre":"Río Grande","rotulo":"Río Grande","alias":"","unidad":"94008","lon":-67.696328,"lat":-53.786326},
  {"id":"22021010","nombre":"Presidencia Roque Sáenz Peña","rotulo":"Sáenz Peña","alias":"Saenz Peña","unidad":"22021","lon":-60.441248,"lat":-26.790972},
  {"id":"06413050","nombre":"Junín","rotulo":"Junín","alias":"","unidad":"06413","lon":-60.946431,"lat":-34.593942},
  {"id":"0658104001","nombre":"Necochea","rotulo":"Necochea","alias":"","unidad":"06581","lon":-58.726242,"lat":-38.571223},
  {"id":"18070020","nombre":"Goya","rotulo":"Goya","alias":"","unidad":"18070","lon":-59.259891,"lat":-29.140076},
  {"id":"66056220","nombre":"Tartagal","rotulo":"Tartagal","alias":"","unidad":"66056","lon":-63.805605,"lat":-22.516818},
  {"id":"66126070","nombre":"San Ramón de la Nueva Orán","rotulo":"Orán","alias":"Orán","unidad":"66126","lon":-64.322927,"lat":-23.136089},
  {"id":"30098040","nombre":"Concepción del Uruguay","rotulo":"Concepción del Uruguay","alias":"","unidad":"30098","lon":-58.232121,"lat":-32.484661},
  {"id":"06441030","nombre":"La Plata","rotulo":"La Plata","alias":"","unidad":"06441","lon":-57.954503,"lat":-34.921352,"capital":true},
  {"id":"26077030","nombre":"Rawson","rotulo":"Rawson","alias":"","unidad":"26077","lon":-65.103696,"lat":-43.305224,"capital":true},
  {"id":"62007090","nombre":"Viedma","rotulo":"Viedma","alias":"","unidad":"62007","lon":-62.994929,"lat":-40.808368,"capital":true},
  {"id":"94015020","nombre":"Ushuaia","rotulo":"Ushuaia","alias":"","unidad":"94015","lon":-68.303757,"lat":-54.807404,"capital":true}
].map(c=>({...c,punto:xy([c.lon,c.lat])}))
const porId393 = new Map(ciudades393.map(c=>[c.id,c]))
let verCiudades393=false, destacada393=null
const esDestacada393=c=>c===destacada393&&!comparing
function rotulos393(space){
  const puntos=[], rotulos=new Set(), cortos=W<490||H<440
  const total=z<1.45?10:z<2.2?22:z<3.6?35:ciudades393.length
  const candidatas=verCiudades393?ciudades393.filter((c,i)=>i<total||(z>=1.45&&c.capital)):[]
  if(destacada393&&!comparing){
    const i=candidatas.indexOf(destacada393)
    if(i>=0)candidatas.splice(i,1)
    candidatas.unshift(destacada393)
  }
  const radio=z<1.45&&cortos?Math.max(1.85,Math.min(2.75,scale*290)):Math.max(1.85,Math.min(3.5,scale*180))
  for(const c of candidatas){
    const [x,y]=pos(c.punto),activa=esDestacada393(c)
    const r=activa?5.5:radio
    if(!space.free(x,y,2*r+1,2*r+1))continue
    if(puntos.some(p=>Math.hypot(x-p.x,y-p.y)<p.r+r+1.1))continue
    puntos.push({c,x,y,r,activa})
  }
  for(const {x,y,r} of puntos)space.reserve(x,y,2*r+1,2*r+1)
  let textos='',marcas=''
  for(const {c,x,y,r,activa} of puntos){
    const nombre=activa||z>=6||!cortos&&c.rotulo==='S. M. de Tucumán'?c.nombre:c.rotulo
    const size=activa?(measure(nombre,14,700)+30>W?13:14):cortos?11.5:12.5
    const peso=activa?700:600
    const w=measure(nombre,size,peso)+(activa?20:6),h=activa?27:size+4
    const lado=x>W/2?1:-1
    const dx=w/2+r+(activa?10:5),dy=h/2+r+5
    const opciones=[[lado*dx,0],[-lado*dx,0],[0,-dy],[0,dy]]
    if(activa)for(const d of [8,16,24,36,48,60])opciones.push([0,-dy-d],[0,dy+d])
    for(const delta of [-dy,dy,-2*dy,2*dy]){
      for(const sentido of [lado,-lado])opciones.push([sentido*(dx+5),delta])
    }
    if(z<1.45&&cortos){
      for(const delta of [0,-dy,dy,-2*dy,2*dy]){
        for(const sentido of [lado,-lado])opciones.push([sentido*(dx+26),delta])
      }
    }
    for(const [mx,my] of opciones){
      const tx=x+mx,ty=y+my
      if(!space.free(tx,ty,w,h))continue
      // En los desplazamientos diagonales, el conector tampoco cruza otros nombres.
      const ex=mx?tx-Math.sign(mx)*(w/2+1):x
      const ey=mx?ty:ty-Math.sign(my)*(h/2+1)
      const largo=Math.hypot(ex-x,ey-y)
      let libre=true
      if(mx&&my||largo>15)for(let d=r+6;d<largo-1;d+=3){
        if(!space.free(x+(ex-x)*d/largo,y+(ey-y)*d/largo,1,1)){libre=false;break}
      }
      if(!libre)continue
      space.reserve(tx,ty,w,h)
      if(mx&&my||activa||largo>15){
        textos+='<line class="guia393" x1="'+x+'" y1="'+y+'" x2="'+ex+'" y2="'+ey+'"/>'
        for(let d=r;d<largo;d+=4)space.reserve(x+(ex-x)*d/largo,y+(ey-y)*d/largo,1,1)
      }
      if(activa)textos+='<rect x="'+(tx-w/2)+'" y="'+(ty-h/2)+'" width="'+w+'" height="'+h+'" rx="8" fill="#104d93" stroke="white"/>'
      textos+='<text class="nombre393'+(activa?' activa393':'')+'" x="'+tx+'" y="'+(ty+size*.34)+'" text-anchor="middle" style="font-size:'+size+'px;font-weight:'+peso+'">'+esc(nombre)+'</text>'
      rotulos.add(norm(nombre))
      break
    }
    marcas+='<circle data-ciudad="'+c.id+'" class="punto393'+(activa?' activa393':'')+'" cx="'+x+'" cy="'+y+'" r="'+r+'"><title>'+esc(c.nombre)+'</title></circle>'
  }
  space.ciudades393=rotulos
  return '<g class="ciudades393" pointer-events="none">'+textos+marcas+'</g>'
}
function resultados393(q,match){
  const resultados=[]
  for(const c of ciudades393){
    const provincia=state.groups[state.by[c.unidad]].name
    const nombre=norm(c.nombre),alias=norm(c.alias),texto=norm(c.rotulo)
    const palabras=q.split(' ')
    if(!palabras.some(w=>nombre.includes(w)||alias.includes(w))||
       !match([c.nombre,c.alias,provincia,provinces[c.unidad.slice(0,2)]].join(' ')))continue
    const exacto=q===texto||q===alias||q===nombre||(c.id==='0200701005'&&q==='caba')
    const zona=type(c.unidad)+' '+unit[c.unidad][1]
    const subtitulo='Ciudad · '+(norm(provincia)===nombre?zona:provincia)
    resultados.push([exacto?q:c.nombre,btn('ciudad393:'+c.id,'',
      '<i class="dot393" aria-hidden="true"></i><span><b>'+esc(c.nombre)+'</b><small>'+esc(subtitulo)+'</small>'+
      (edit?'<small>Ubicar sin seleccionar</small>':'')+'</span>',
      'resultado393','title="'+esc(zona)+'"')])
  }
  return resultados
}
function ubicar393(c){
  if(!c||comparing)return
  cerrarInicio()
  if(readonly)cerrarFicha4()
  $('.search input').blur()
  if(!edit){
    current=state.by[c.unidad]
    alcanceMapa4='provincia'
    detail=c.unidad
  }
  destacada393=c
  if(edit)receipt=null
  panel()
  $('.rail').scrollTop=0
  if(!edit&&allowSave)save()
  // Dejar a la vista los límites alrededor de la ciudad, aun en unidades extensas.
  const b=frameBox(c.unidad)
  const ancho=Math.max(210,Math.min(1200,Math.max(b.width,b.height)*1.55))
  z=Math.min(430,Math.max(5,Math.min(W-60,H-116)/(S*ancho)))
  ;[cx,cy]=c.punto
  if(edit&&H<350)cy+=20/(S*z)
  view()
  recolor()
  if(innerWidth<=670)window.scrollTo(0,0)
  $('.search-trigger').focus({preventScroll:true})
}
function guia393(c){
  const id=c.unidad,nombre=unit[id][1],ya=selected.has(id)
  return '<div class="ciudad314"><div><b>'+esc(c.nombre)+'</b> · '+gname(state.by[id])+'</div>'+
    btn('unidadCiudad314:'+id,ya?'x':'plus',(ya?'Quitar ':'Seleccionar ')+type(id).toLowerCase()+' · '+esc(nombre),'outline')+'</div>'
}
const codigo61=/^[A-Za-z0-9_-]{12}$/
const api61="https://reargentina-enlaces.alfred-amasanti.workers.dev" // Separar del sitio sólo cuando se configure un servicio.
const servicio61=api61 || (['localhost','127.0.0.1'].includes(location.hostname)&&location.protocol==='http:'?location.origin:'')
function enlace61(hash){return hash.startsWith('#ver=')||codigo61.test(hash.slice(1))}
async function pedir61(ruta,opciones={}){
  if(!servicio61)throw Error('temporal')
  const control=new AbortController()
  const limite=setTimeout(()=>control.abort(),6500)
  try{
    const respuesta=await fetch(servicio61+'/api/mapas'+ruta,{...opciones,signal:control.signal,
      cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'})
    if(!respuesta.ok)throw Error(respuesta.status===404?'no_encontrado':'temporal')
    return await respuesta.json()
  }finally{clearTimeout(limite)}
}
async function recuperar61(codigo){
  const datos=await pedir61('/'+codigo)
  if(datos.version!==1||typeof datos.fragmento!=='string'||datos.fragmento.length>720000||
    !datos.fragmento.startsWith('ver='))throw Error('invalido')
  return '#'+datos.fragmento
}
function necesita61(q){return !!servicio61&&!local4&&!q.fallo61&&q.url===q.largo61}
function etiqueta61(q){return q.fallo61?'Copiar enlace largo':!necesita61(q)&&q.url?.length>avisoLargo?'Copiar de todos modos':'Copiar enlace'}
function botones61(q){
  const disponible=!necesita61(q)
  $('.linkResult').innerHTML=(q.fallo61?'<div class="hint">No se pudo generar el enlace corto. El enlace largo no depende del servicio.</div>':'')+
    (disponible&&q.url.length>avisoLargo?'<div class="hint">Algunas aplicaciones podrían cortar este enlace largo. Guardá el archivo editable desde Más opciones.</div>':'')+
    '<div class="botones4">'+btn('copyUrl','copy',etiqueta61(q),'primary copyUrl')+
    (q.nativo&&!local4?sq('nativa4','share',q.fallo61?'Compartir enlace largo con otra aplicación':'Compartir enlace con otra aplicación'):'')+'</div>'
  $('.urlField').value=disponible?q.url:''
  $('.urlField').placeholder=disponible?'':'Preparando enlace…'
  $('.ver4 details').hidden=false
  $('.ver4 a').hidden=false
  $('.ver4 a').href=disponible?q.url:'#'
}
// Compartir o consultar el enlace son acciones explícitas. Una misma versión
// utiliza un único pedido, incluso si se pulsa otro control mientras se crea.
function publicar61(q){
  if(!necesita61(q))return Promise.resolve(q.url)
  if(q.pedido61)return q.pedido61.promesa
  const original=q.largo61,pedido={}
  q.pedido61=pedido
  const vigente=()=>q.caja.isConnected&&q.pedido61===pedido&&q.largo61===original
  $('.copyUrl').disabled=true
  $('.copyUrl').textContent='Preparando enlace…'
  if(q.nativo&&!local4)$('[data-do=nativa4]').disabled=true
  pedido.promesa=(async()=>{
    try{
      const datos=await pedir61('',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({version:1,fragmento:new URL(original).hash.slice(1)})})
      if(typeof datos.codigo!=='string'||!codigo61.test(datos.codigo))throw Error('formato')
      if(!vigente())throw Error('cancelado')
      q.url=new URL(original).href.split('#')[0]+'#'+datos.codigo
      q.pedido61=null
      botones61(q)
      return q.url
    }catch(e){
      if(vigente()){
        q.pedido61=null
        q.fallo61=true
        botones61(q)
        $('.copyUrl').focus({preventScroll:true})
      }
      throw e
    }
  })()
  return pedido.promesa
}
async function copiar61(q){
  if(!necesita61(q))return copyUrl(q)
  const vigente=iniciarEnvio53(q),promesa=publicar61(q)
  // Reservar el permiso de escritura durante el gesto del usuario; Safari
  // puede rechazar writeText si la llamada la precede una petición de red.
  if(typeof ClipboardItem==='function'&&typeof navigator.clipboard?.write==='function'){
    const contenido=promesa.then(url=>{
      if(!vigente())throw Error('cancelado')
      return new Blob([url],{type:'text/plain'})
    })
    contenido.catch(()=>{})
    try{
      await navigator.clipboard.write([new ClipboardItem({'text/plain':contenido})])
      medir42('compartir','enlace')
      if(!vigente())return
      const b=q.caja.querySelector('.copyUrl')
      b.classList.add('copiado');b.textContent='Enlace copiado'
      invitar53(q,true)
      return
    }catch{} // Si se deniega el permiso, conservar la alternativa de 5.3.
  }
  try{await promesa;if(vigente())await copyUrl(q)}catch{}
}
async function nativo61(q){
  if(!necesita61(q))return compartirNativo53(q,false)
  const vigente=iniciarEnvio53(q)
  let url
  try{url=await publicar61(q)}catch{return}
  if(!vigente())return
  try{
    await navigator.share({title:q.titulo,url})
    if(vigente())invitar53(q,false)
  }catch(e){
    if(vigente()&&e?.name!=='AbortError')$('.estado4').textContent=e?.name==='NotAllowedError'?
      'Enlace listo. Tocá Compartir enlace nuevamente.':'Podés copiar el enlace o descargar la imagen.'
  }
}
async function visitar61(q,e){
  if(!necesita61(q))return
  e.preventDefault()
  const vigente=iniciarEnvio53(q)
  // Abrir durante el gesto para no perder el permiso al esperar el servicio.
  const ventana=window.open('about:blank','_blank')
  if(ventana)ventana.opener=null
  try{
    const url=await publicar61(q)
    if(!vigente()){ventana?.close();return}
    if(ventana)ventana.location.replace(url)
    else $('.estado4').textContent='Enlace listo. Tocá Abrir como visitante nuevamente.'
  }catch{ventana?.close()}
}

let vistaCompartida = null
let fallo61=null
const solicitado61=location.hash
let invalidLink = false, llegada4=null, otro4=null
if (!embedded)
  window.addEventListener('hashchange', (event) => {
    if(window.history.state?.ra316===sesion316)return
    if ([event.oldURL, event.newURL].some((url) => enlace61(new URL(url).hash)))
      location.reload()
  })
if (!embedded && enlace61(location.hash)) {
  try {
    let hash=location.hash
    if(codigo61.test(hash.slice(1))){
      try{hash=await recuperar61(hash.slice(1))}
      catch(e){fallo61=e.message==='no_encontrado'?'no_encontrado':'temporal';throw e}
    }
    const [payload, ...params] = hash.slice(5).split('&')
    const shared = await decodeLink(payload)
    llegada4=await leerEnlace4(params,shared)
    vistaCompartida=llegada4.electoral
    otro4=llegada4.otro

    active = shared
    readonly = true
    comparing = false
  } catch {
    invalidLink = true
  }
}
state = active.map
current = active.focus
let alcanceMapa4=nivelInicial4(active)
const initialPair = () => ({ a: 'original', b: active.id })
pair = initialPair()
if (embedded)
  window.addEventListener('openai:set_globals', (e) => {
    const obj = e.detail?.globals?.widgetState?.privateContent
    if (!obj || readonly || JSON.stringify(obj) === JSON.stringify(active)) return
    try {
      savedDemo(obj)
      openItem(active, false)
    } catch {}
  })
function draftHint(item, label = false) {
  const count = Object.values(item.map.by).filter((id) => id === 'pending').length
  if (!count) return ''
  return (
    '<div class="hint draftHint">' +
    (label ? '<b>' + esc(item.title) + '</b><br>' : '') +
    'Borrador · ' +
    count +
    ' de ' +
    units.length +
    ' unidades sin asignar</div>'
  )
}
function topBar() {
  host.classList.toggle('comparing', comparing)
  syncLayout()
  if (!comparing) svg.setAttribute('aria-label', originalLabel)
  host.classList.toggle('readonly', readonly)
  host.classList.toggle('compartido51', readonly && !!llegada4?.datos)
  host.classList.toggle('inicio310', enInicio())
  actualizarLogo()
  $('.project').innerHTML = enInicio() ? proyectoInicio() : readonly
    ? btn('tituloCompleto','','<b>'+esc(active.title)+'</b>','tituloCompleto','title="Ver nombre completo"') + '<span class="minor">Solo lectura' +
      (active.map.groups.pending ? ' · Borrador' : '') +
      '</span>'
    : botonPropio()
  $('.seg').innerHTML =
    btn('explore', 'compass', 'Explorar', '', pressed(!edit && !comparing)) +
    (readonly || enInicio() ? '' : btn('edit', 'pen', 'Rediseñar', '', pressed(edit))) +
    btn('compare', 'compare', 'Comparar', '', pressed(comparing)) + btn('elections','vote','Elecciones','',pressed(false))
  $('.tools').innerHTML = accionesMapa()
  $('.split').innerHTML = ''
}
function openItem(item, persist = true) {
  if(elecciones.abierta)elecciones.salir()
  if(comparing)exitComparison(false)
  close()
  territory = null
  editor364=null
  active = item
  state = item.map
  current = item.focus
  alcanceMapa4=nivelInicial4(item)
  edit = false
  paint = false
  detail = null
  prior = []
  later = []
  resetSelection()
  previous = null
  inspect = null
  pair = initialPair()
  side = 'b'
  header()
  fit()
  draw()
  if(!pais4())focus(data(current).map(u=>u[0]))
  if (persist) save()
  $('.rail').scrollTop = 0
}
function createItem(title, map, focus, modelo="fixed") {
  const item = { id: randomKey(), title: uniqueTitle(title), map: structuredClone(map), focus, modelo }
  library.unshift(item)
  openItem(item)
}

function claveTitulo316(ctx,anterior=false){
  const {modo,alcance,unidad}=ctx.datos,e=ctx.e?.ui
  const detalle=anterior||!e?[]:e.section==='congress'?(e.chamber==='sen'?[]:[e.model]):e.layer==='who'?[e.force]:[]
  return JSON.stringify([modo,alcance,alcance==='pais'?'':unidad||(!anterior&&e?.local)||ctx.provincia,
    ctx.c&&[pair.a,pair.b,...(ctx.datos.zona&&alcance==='provincia'?[ctx.datos.zona[0]]:[])],e&&[e.section,e.section==='congress'?e.chamber:e.layer,e.original,e.compare,...detalle,...(e.section==='pres'&&e.compare&&e.origen641==='a'&&alcance!=='pais'?['antes']:[])]])
}
function sugerencia316(ctx,p){
  // Una propuesta recibida se puede reenviar con su título original.
  const recibido=readonly&&llegada4?.clave361===claveTitulo316(ctx)&&llegada4.base===p.titulo&&llegada4.datos.titulo
  const titulos=active.titulos316,id=claveTitulo316(ctx),previo=claveTitulo316(ctx,true)
  // La versión previa no distinguía candidato, unidad electoral ni reparto.
  if(id!==previo&&typeof titulos?.[previo]==='string'){
    titulos[id]??=titulos[previo]
    delete titulos[previo]
  }
  const propio=titulos?.[id]
  return (typeof propio==='string'&&propio.trim()||recibido||p.titulo).slice(0,100).toWellFormed()
}
function recordarTitulo316(q,restablecer){
  const id=claveTitulo316(q.ctx)
  if(!active.titulos316||typeof active.titulos316!=='object'||Array.isArray(active.titulos316))active.titulos316={}
  if(restablecer)delete active.titulos316[id]
  else active.titulos316[id]=q.titulo
  if(!readonly&&!enInicio())save()
}
function avisoGuardado316(){
  const texto=saveProblem||(embedded?'Las copias duran hasta cerrar esta sesión. Descargá el archivo editable para conservarlas.':
    'Los cambios confirmados se guardan en este navegador. Para descargar un mapa, abrilo y tocá su nombre.')
  return '<p class="aviso316">'+ic('info')+'<span>'+esc(texto)+'</span></p>'
}
function pendiente316(){
  return !readonly&&(selected.size>0||!!nueva314)
}
function compartirPendiente316(abrir,archivo=false){
  deferred=abrir
  const borrador=nueva314?'La provincia «'+esc(nueva314.name)+'» todavía no está confirmada.':
    'Tenés '+cantidad4(selected.size,'territorio seleccionado','territorios seleccionados')+' en Rediseñar.'
  dialog('guard','Cambios sin confirmar','<p>'+borrador+(archivo?' Se descargará':' Se compartirá')+' solo la última versión confirmada. Tu selección seguirá en el editor.</p>'+
    btn('close','left','Volver','outline wide')+btn('continue',archivo?'save':'share',archivo?'Descargar versión confirmada':'Compartir versión confirmada','primary wide'))
}

function showLibrary() {
  remember()
  dialog(
    'library',
    'Mis mapas',
    '<div class="lib-actions">' +
      btn('newItem','plus','Crear mi mapa','primary') +
      btn('importItem','load','Importar archivo','outline') +
      '</div>' + btn('createBlank','blank','Crear un mapa vacío','wide link vacio366') +





      (library.length ? '' : '<p class="vacio310">Todavía no guardaste mapas. Cuando crees uno, lo vas a encontrar acá.</p>') +
      '<div class="collection">' +
      library
        .map((i) => {
          const on = active.id === i.id
          return (
            '<div class="file-row' +
            (on ? ' chosen' : '') +
            '">' +
            btn(
              'openItem:' + i.id,
              on ? 'ok' : 'folder',
              '<span>' +
                esc(i.title) +
                '<small>' +
                (on ? 'En uso · ' : '') +
                (i.map.groups.pending ? 'Borrador · ' : '') +
                new Set(Object.values(i.map.by).filter((k) => k !== 'pending')).size +
                ' jurisdicciones</small></span>',
              'file',
            ) +
            '<div>' +
            sq('renameItem:' + i.id, 'pen', 'Renombrar ' + esc(i.title)) +
            sq('duplicate:' + i.id, 'copy', 'Duplicar ' + esc(i.title)) +
            sq(
              'deleteItem:' + i.id,
              'trash',
              'Eliminar ' + esc(i.title),
              library.length === 1 ? 'disabled' : '',
            ) +
            '</div></div>'
          )
        })
        .join('') +
      '</div>'+avisoGuardado316(),




  )
}
function askName(action, title, value, confirm) {
  dialog(
    action,
    title,
    '<label class="field">Nombre del mapa<input class="namebox" maxlength="55" autocomplete="off" value="' +
      esc(value) +
      '"></label>' +
      btn('nameItem', 'ok', confirm, 'wide primary'),
  )
  $('.namebox').focus()
  $('.namebox').select()
}
function actName() {
  const value = safeTitle($('.namebox').value)
  if (uniqueTitle(value, modal === 'renameItem' ? editingId : null) !== value)
    return error('Ya existe un mapa con ese nombre.')
  if (modal === 'renameItem') {
    entry(editingId).title = value
    enInicio() ? guardarBiblioteca() : save()
    close()
    draw()
  } else if (modal === 'newItem') createItem(value, base(), '06')
  else if (modal === 'import') {
    createItem(value, incoming.map, incoming.id, incoming.modelo)
    incoming = null
  } else if (modal === 'duplicate') {
    const source = entry(editingId)
    createItem(value, source.map, source.focus, modeloDe4(source))
  }
}
function guard(action, leaving = false) {
  const n = toMove().length
  if(leaving&&nueva314&&!selected.size){
      deferred=action
      dialog('guard','Provincia sin confirmar','<p>Se descartará el borrador de '+esc(nueva314.name)+'.</p>'+
        btn('close','','Seguir editando','primary wide')+btn('continue','','Descartar y continuar','outline wide'))
      return
    }
  if (!(leaving ? selected.size : n)) return action()
  deferred = action
  dialog(
    'guard',
    nueva314?'Provincia sin confirmar':draftDestination&&n?'Traslado sin confirmar':'Selección pendiente',
    '<p>' +
      (leaving
        ? 'Se descartará la selección de ' +
          selected.size +
          (selected.size === 1 ? ' unidad' : ' unidades') +
          ' · ' +
          n +
          ' por confirmar.'
        : 'Se compartirá la última versión confirmada, sin el traslado de ' +
          (n === 1 ? '1 unidad' : n + ' unidades') +
          '. La selección seguirá en el mapa.') +
      '</p>' +
      btn('close', '', 'Volver a la selección', 'wide primary') +
      btn(
        'continue',
        '',
        '' + (leaving ? 'Descartar selección y continuar' : 'Usar versión confirmada'),
        'wide link',
      ),
  )
}
function phaseAction(a, k) {
  if (a === 'close') return false
  if (
    readonly &&
    ![
      'backPreview',
      'copyView',
      'compare',
      'explore',
      'side',
      'togglePanel',
      'centerTerritory',


      'changes',


      'place',
      'inspect',
      'backToBreakdown',
      'toggleList',

      'sources',
      'layers',
      'plus',
      'minus',
      'fit',
      'centrar371',
      'openSearch',
      'closeSearch',
      'sort',
      'all',
      'back',
      'unit',
      'province',
      'pick',
    ].includes(a)
  )
    return true
  switch (a) {
    case 'compare':
      if (!comparing) compararSeleccion364()
      break
    case 'explore':
    case 'edit':
      if (comparing) exitComparison(a === 'edit',true)
      else return false
      break
    case 'library':
      showLibrary()
      break
    case 'openItem':
      if (k === active.id) close()
      else guard(() => { if (elecciones.abierta) elecciones.salir(); if (comparing) exitComparison(false); openItem(entry(k)) }, true)
      break
    case 'renameItem':
      editingId = k
      askName(a, 'Renombrar mapa', entry(k).title, 'Guardar nombre')
      break
    case 'newItem':
      guard(() => empezarEdicion(true), true)
      break
    case 'duplicate':
      editingId = k
      guard(
        () => askName(a, 'Duplicar mapa', uniqueTitle(entry(k).title + ' · Copia'), 'Crear copia'),
        true,
      )
      break
    case 'nameItem':
      actName()
      break
    case 'importItem':
      guard(() => {
        close()
        $('.uploader').click()
      }, true)
      break
    case 'deleteItem':
      if (library.length <= 1) break
      editingId = k
      dialog(
        'deleteItem',
        'Eliminar mapa',
        '<p>Se eliminará «' +
          esc(entry(k).title) +
          '» de este navegador. Esta acción no se puede deshacer.</p>' +
          btn('library', '', 'Cancelar', 'wide primary') +
          btn('confirmDelete', 'trash', 'Eliminar', 'wide danger'),
      )
      break
    case 'confirmDelete': {
      const drop = () => {
        library = library.filter((i) => i.id !== editingId)
        if (editingId === active.id) openItem(library[0])
        else {
          if ([pair.a, pair.b].includes(editingId)) {
            pair = initialPair()
            territory = null
            side = 'b'
          }
          enInicio() ? guardarBiblioteca() : save()
          draw()
          showLibrary()
        }
      }
      if (editingId === active.id) guard(drop, true)
      else drop()
      break
    }
    case 'continue': {
      const cb = deferred
      deferred = null
      close()
      cb?.()
      break
    }

    case 'activeJson':
      sharing = active
      if(pendiente316())compartirPendiente316(()=>shareAs('json'),true)
      else shareAs('json')
      break
    case 'json': {
      guard(()=>shareAs('json'))
      break
    }

    case 'side':
      side = k
      compareColors()
      sideButtons()
      if(!dual)$('.mapSides [aria-pressed=true]')?.focus({preventScroll:true})
      break
    case 'changePair':
      showPairDialog()
      break
    case 'resetPair':
      editPair('reset')
      break
    case 'swap':
      editPair('swap')
      break
    case 'applyPair':
      applyPair()
      break
    case 'togglePanel':
      togglePanel()
      break
    case 'centerTerritory':
      if(!dual&&inspect)return focus([inspect],true)
      inspect = null
      $('.toast').textContent = ''
      centerTerritory()
      compareColors()
      break






    case 'changes':
      focusChanges()
      break











    case 'place':
      showRegion(k)
      break
    case 'inspect':
      inspectUnit(k)
      break
    case 'backToBreakdown':
      backToBreakdown()
      break
    case 'toggleList':
      toggleList(k)
      break
    default:
      return false
  }
  return true
}

  function notice(t) {
    clearTimeout(timer)
    $('.toast').textContent = t
    timer = setTimeout(() => ($('.toast').textContent = ''), 3300)
  }
  function closeMenus(keepSearch = false) {
    if (!keepSearch && $('.search').classList.contains('open')) {
      $('.search').classList.remove('open')
      requestAnimationFrame(decorate)
      $('.search-trigger').setAttribute('aria-expanded', 'false')
      $('.search input').value = ''
    }

    $('.pop').innerHTML = ''
    $('.scenario').innerHTML = ''
    $('.pop').classList.remove('results')
  }
  let returnFocus = null
  function close() {
    $('.recibido4').inert=false
    if ($('.elec')) $('.elec').inert=false
    const hadDialog = Boolean(modal)
    const focoAnterior = returnFocus?.dataset.do
    modal = ''
    $('.veil').innerHTML = ''
    closeMenus()
    $('.top').inert = $('.stage').inert = false
    if (hadDialog && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    else if(hadDialog && focoAnterior) recuperarFoco(focoAnterior)
    returnFocus = null
  }
  function historyControls() {
    if (!edit) {
      $('.history').innerHTML = ''
      return
    }
    const canRedo = undone.length || (!strokes.length && later.length)
    $('.history').innerHTML =
      btn(
        'undo',
        'undo',
        '<span>Deshacer</span>',
        '',
        'aria-label="Deshacer" ' + (strokes.length || prior.length ? '' : 'disabled'),
      ) +
      btn(
        'redo',
        'redo',
        '<span>Rehacer</span>',
        '',
        'aria-label="Rehacer" ' + (canRedo ? '' : 'disabled'),
      )
  }
  function header() {
    host.classList.toggle('editing', edit)
    topBar()



    historyControls()
    if (host.classList.contains('voting')) elecciones.refrescar()
    $('.toolbox').innerHTML = edit
      ? btn('pan', 'hand', 'Seleccionar', '', pressed(!paint)) +
        btn('paint', 'brush', 'Pintar', '', pressed(paint))
      : ''
  }
  $('.search-trigger').innerHTML = ic('search')+'<span>Buscar ciudad o territorio</span>'
  $('.search-close').innerHTML = ic('x')
  function openSearch() {
    closeMenus()
    $('.search').classList.add('open')
    decorate()
    $('.search-trigger').setAttribute('aria-expanded', 'true')
    $('.search input').focus({ preventScroll: true })
  }
  function dismissSearch() {
    closeMenus()
    $('.search-trigger').focus({ preventScroll: true })
  }
  $('.maptools').innerHTML =
    btn('layers', 'layers', '<span>Capas</span>', 'layers floating', 'aria-label="Capas del mapa"') +
    '<div class="zoom floating">' +
    sq('plus', 'plus', 'Acercar') +
    sq('minus', 'minus', 'Alejar') +
    sq('fit', 'fit', 'Ver el país') +
    '</div>'+encuadre371('simple371',btn('fit','fit','Ver país'),btn('centrar371','focus','Centrar')) +
    btn('sources', 'info', 'Acerca de', 'credits') + btn('tema', '', iconoTema(), 'tema floating', 'aria-label="Apariencia del mapa" title="Apariencia del mapa"')
// El mapa ocupa todo el contenedor. Sólo el encuadre inicial y Centrar
// dejan libre el espacio del selector (6 + 46 px) y de los controles de abajo.
const margenMapa371=52
const pasoZoom371=1.55
// Ambos mapas usan las mismas coordenadas del atlas. La caja se calcula
// con las unidades del territorio seleccionado, también al mirar el otro lado.
function escalaMovil371(w,h,doble){
  const margen=doble?margenMapa371:20
  const alto=Math.max(32,h-2*margen-12)
  const base=Math.min((w-28)/17900,alto/34200)
  return {base,alto,margen}
}
function centroMovil371(w,escala,caja,local){
  const ajuste=Math.min((w-64)/Math.max(caja.w,25),escala.alto/Math.max(caja.h,25))
  const zoom=Math.min(430,Math.max(1,ajuste*(local ? 0.54 : 0.88)/escala.base))
  return limitarMovil371(caja.x,caja.y,zoom)
}
function limitarMovil371(x,y,zoom,centrar=true){
  if(centrar&&zoom===1)return {x:0,y:0,zoom:1}
  return {x:Math.max(-9500,Math.min(9500,x)),y:Math.max(-17500,Math.min(17500,y)),zoom}
}
// Mantener el punto medio de los dos dedos como ancla del zoom.
function pellizco371(dedos,previo,rect,ampliar){
  const [a,b]=dedos.values()
  const distancia=Math.hypot(a.x-b.x,a.y-b.y)
  if(previo>0)ampliar(distancia/previo,(a.x+b.x)/2-rect.left,(a.y+b.y)/2-rect.top)
  return distancia
}
function ampliarMovil371(x,y,previo,factor,dx,dy){
  const zoom=Math.max(1,Math.min(430,previo*factor))
  const delta=1-previo/zoom
  return limitarMovil371(x+dx*delta,y+dy*delta,zoom)
}
function zoomComparar371(f,x,y){
  compareFrame=null
  const c=ampliarMovil371(cx,cy,z,f,(x-W/2)/scale,(y-H/2)/scale)
  cx=c.x;cy=c.y;z=c.zoom
  view()
}
// Una cámara manual sólo tiene sentido si ambas vistas representan la misma zona.
function mismoFoco371(v){
  if(!comparing||host.clientWidth>760||pair.a!=='original'||pair.b!==active.id)return false
  const ref=seleccion364()
  if(ref.unidad||v.local)return ref.unidad===v.local
  if(!ref.id&&!v.group)return true
  return ref.id===v.group&&ref.scenario===(v.origen641==='a'?'original':active.id)
}
function desdeComparar371(v){
  if(!mismoFoco371(v))return
  v.mapSide=side
  if(!compareFrame)Object.assign(v,{x:cx,y:cy,zoom:z,manual4:true})
}
function volverComparar371(v){
  if(!v||v.section!=='pres'||!mismoFoco371(v))return
  if(side!==v.mapSide){side=v.mapSide;sideButtons();compareColors()}
  if(v.fit)focus(v.local?[v.local]:[...territory.ids],!!v.local)
  else{
    compareFrame=null
    cx=v.x;cy=v.y;z=v.zoom
    view()
  }
}
// El atlas y el mapa electoral comparten estructura, nombres y estados accesibles.
function lados371(clase,activo,boton,titulo){
  return '<div class="lados371 '+clase+'" role="group" aria-label="Mapa visible">'+
    ['a','b'].map(k=>{
      const nombre=titulo?titulo(k):k==='a'?'Antes':'Después'
      const letra=titulo?k.toUpperCase():''
      const texto=(letra?'<span>'+letra+'</span>':'')+'<b>'+esc(nombre)+'</b>'
      return boton(k,texto,pressed(k===activo)+' aria-label="'+esc(letra?letra+' · '+nombre:nombre)+'"')
    }).join('')+'</div>'
}
function encuadre371(clase,pais,centro){
  return '<div class="extents encuadre371 '+clase+'" role="group" aria-label="Encuadre del mapa">'+pais+centro+'</div>'
}
function actualizarCentro371(){
  const b=$('[data-do=centrar371]')
  if(b)b.hidden=comparing||!(edit?selected.size||destacada393:!pais4())
}
function centrar371(){
  if(destacada393&&(!edit||!selected.size))return ubicar393(destacada393)
  if(edit)return focus([...selected],true)
  if(detail)return focus([detail],true)
  if(!pais4())focus(data(current).map(u=>u[0]))
}

  // Los centros se guardan en coordenadas del atlas. Sólo cambia la clave cuando
// cambia la composición territorial, incluso al deshacer o comparar dos mapas.
const centers = new Map()
const mask = document.createElement('canvas')
const resolution = 112
mask.width = mask.height = resolution
const pen = mask.getContext('2d', { willReadFrequently: true })
const fontFamily = getComputedStyle(host).fontFamily
const measure = (text, size = 12, weight = 600) => {
  pen.font = weight + ' ' + size + 'px ' + fontFamily
  return Math.ceil(pen.measureText(text).width)
}
function mainRegion(ids) {
  const remaining = new Set(ids)
  let winner = [],
    largest = -1
  while (remaining.size) {
    const part = [remaining.values().next().value]
    remaining.delete(part[0])
    let area = 0
    for (const id of part) {
      area += unit[id][3] || 1
      for (const neighbor of atlas.adj[id]) if (remaining.delete(neighbor)) part.push(neighbor)
    }
    if (area > largest) {
      winner = part
      largest = area
    }
  }
  return winner
}
function labelShape(rows) {
  const ids = rows.map((row) => row[0])
  const key = ids.join('')
  if (centers.has(key)) return centers.get(key)
  const region = mainRegion(ids)
  const box = bounds(region, true)
  // Rasterizar la unión sin fronteras internas, con margen para medir las costas.
  const n = resolution,
    k = (n - 4) / Math.max(box.w, box.h, 1)
  const x0 = box.x - n / 2 / k,
    y0 = box.y - n / 2 / k
  pen.resetTransform()
  pen.clearRect(0, 0, n, n)
  pen.setTransform(k, 0, 0, k, -x0 * k, -y0 * k)
  pen.lineWidth = 0.55 / k
  pen.lineJoin = 'round'
  for (const id of region) {
    const p = new Path2D(unit[id][4])
    pen.fill(p, 'evenodd')
    pen.stroke(p)
  }
  pen.resetTransform()
  const pixels = pen.getImageData(0, 0, n, n).data
  const distance = new Float32Array(n * n)
  let sx = 0,
    sy = 0,
    count = 0
  // Dos barridos aproximan la distancia al límite exterior. El centro de masa
  // modera la preferencia por las partes anchas de provincias alargadas.
  for (let y = 1; y < n - 1; y++)
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x
      if (pixels[i * 4 + 3] < 148) continue
      sx += x
      sy += y
      count++
      distance[i] = Math.min(
        distance[i - 1] + 1,
        distance[i - n] + 1,
        distance[i - n - 1] + 1.414,
        distance[i - n + 1] + 1.414,
      )
    }
  const cells = new Map()
  for (let y = n - 2; y > 0; y--)
    for (let x = n - 2; x > 0; x--) {
      const i = y * n + x
      if (!distance[i]) continue
      const d = (distance[i] = Math.min(
        distance[i],
        distance[i + 1] + 1,
        distance[i + n] + 1,
        distance[i + n + 1] + 1.414,
        distance[i + n - 1] + 1.414,
      ))
      const rank = Math.min(20, d) - 0.68 * Math.hypot(x - sx / count, y - sy / count)
      const cell = (y >> 3) * n + (x >> 3)
      if (!cells.has(cell) || cells.get(cell).rank < rank) cells.set(cell, { rank, x, y })
    }
  const options = [...cells.values()].sort((a, b) => b.rank - a.rank)
  const anchors = []
  for (const { x, y } of options) {
    const point = [x0 + (x + 0.5) / k, y0 + (y + 0.5) / k]
    const check = new DOMPoint(...point)
    if (
      !region.some((id) => {
        const b = boxes[id]
        return (
          point[0] >= b.x &&
          point[0] <= b.x + b.width &&
          point[1] >= b.y &&
          point[1] <= b.y + b.height &&
          (host.classList.contains('voting')?pen.isPointInPath(new Path2D(unit[id][4]),point[0],point[1],'evenodd'):paths[id].isPointInFill(check))
        )
      })
    )
      continue
    // El ancho total puede venir de otro tramo de una provincia irregular.
    // Medir cuánto espacio hay a ambos lados de este punto para centrar el texto.
    let radius = 1
    const i = y * n + x
    while (distance[i - radius] && distance[i + radius]) radius++
    anchors.push([...point, 2 * radius / k])
    if (anchors.length >= 32) break
  }
  const shape = { box, anchors, area: count / (k * k) }
  if (centers.size >= 192) centers.delete(centers.keys().next().value)
  centers.set(key, shape)
  return shape
}
function labelSpace(surface) {
  const occupied = []
  const off = mapOffset()
  const rect = surface.getBoundingClientRect()
  const reserve = (x, y, w, h) => occupied.push({ x, y, w, h })
  function free(x, y, w, h) {
    return (
      x >= w / 2 + 3 &&
      x <= W - w / 2 - 3 &&
      y + off >= h / 2 + 3 &&
      y + off <= H - h / 2 - 3 &&
      !occupied.some(
        (b) => Math.abs(b.x - x) < (w + b.w) / 2 + 3 && Math.abs(b.y - y) < (h + b.h) / 2 + 2,
      )
    )
  }
  for (const el of host.querySelectorAll(
    '.map .search,.map .layers,.map .zoom,.map .scale,.map .credits,.map .tema,.map .extents,.map .mapSides',
  )) {
    const b = el.getBoundingClientRect()
    if (b.width && b.height)
      reserve(b.left - rect.left + b.width / 2, b.top - rect.top + b.height / 2 - off, b.width, b.height)
  }
  return { reserve, free }
}
function splitName(name) {
  const words = name.trim().split(/\s+/)
  let best = null,
    width = Infinity
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
    const w = Math.max(...lines.map((line) => measure(line)))
    if (w < width) {
      best = lines
      width = w
    }
  }
  return best
}
function svgLines(lines, x, y, size) {
  return lines
    .map(
      (line, i) =>
        '<tspan x="' +
        x +
        '" y="' +
        (y + (i - (lines.length - 1) / 2) * (size + 1) + size * 0.34) +
        '">' +
        esc(line) +
        '</tspan>',
    )
    .join(' ')
}
function provinceName(space, part, priority) {
  const {
    group: { name },
    key,
    shape: { anchors, box, area },
  } = part
  if (!anchors.length) return ''
  const [ax, ay] = pos(anchors[0])
  const locations = anchors
    .map(point=>[...pos(point),point[2]*scale])
    .filter(
      ([x, y]) =>
        Math.hypot(x - ax, y - ay) <= Math.max(18, Math.min(80, Math.max(box.w, box.h) * scale * 0.26)),
    )
  const two = splitName(name)
  const sizes = priority ? [14,13,12] : (z>1.6 ? [13,12,11] : [12,11])
  for (const size of sizes)
    for (const lines of two ? [[name], two] : [[name]]) {
      const w = Math.max(...lines.map((line) => measure(line, size, 700))) + 3
      const h = (size + 1) * lines.length + 1
      if (
        !priority &&
        (w > box.w * scale * 1.45 + 9 || h > box.h * scale + 6 || area * scale * scale < w * h * .62)
      )
        continue
      if (priority && (w > box.w * scale * 1.5 + 35 || h > box.h * scale + 14) && size > 11) continue
      for (const [x, y, span] of locations) {
        if (two && lines.length === 1 && w > span * 1.15 + 12 && h * 2 <= box.h * scale + 6) continue
        if (!space.free(x, y, w, h)) continue
        space.reserve(x, y, w, h)
        return (
          '<text class="provinceName' +
          (priority ? ' primaryName' : '') +
          '" data-province="' +
          key +
          '" aria-label="' +
          esc(name) +
          '" text-anchor="middle" font-size="' +
          size +
          '">' +
          svgLines(lines, x, y, size) +
          '</text>'
        )
      }
    }
  return ''
}
function provinceNames(space, groups, preferred, skip = new Set()) {
  if (!provinceLabels) return ''
  const parts = []
  for (const part of groups) {
    if (!part.rows.length || skip.has(part.key) || part.key === 'pending' || (z<3 && space.ciudades393?.has(norm(part.group.name)))) continue
    const b = bounds(
      part.rows.map((u) => u[0]),
      true,
    )
    const [x, y] = pos([b.x, b.y])
    if (Math.abs(x - W / 2) > (W + b.w * scale) / 2 || Math.abs(y - H / 2) > (H + b.h * scale) / 2)
      continue
    if (part.key !== preferred && (b.w * scale < 9 || b.h * scale < 7)) continue
    parts.push({ ...part, shape: labelShape(part.rows) })
  }
  parts.sort(
    (a, b) => Number(b.key === preferred) - Number(a.key === preferred) || b.shape.area - a.shape.area,
  )
  return parts.map((part) => provinceName(space, part, part.key === preferred)).join('')
}
// La ficha de Explorar apunta al mismo centro que usa el texto en Rediseñar.
function selectionLabel(space, rows, name) {
  const anchor = labelShape(rows).anchors[0]
  if (!anchor) return ''
  const [x, y] = pos(anchor)
  if (!space.free(x, y, 9, 9)) return ''
  const lines = measure(name) > Math.min(190, W * 0.5) ? splitName(name) || [name] : [name]
  const w = Math.min(W - 14, Math.max(74, ...lines.map((line) => measure(line, 12, 700) + 22)))
  const h = lines.length === 1 ? 30 : 41
  const mid = Math.max(w / 2 + 6, Math.min(W - w / 2 - 6, x))
  const sites = [
    [x + w / 2 + 24, y],
    [x - w / 2 - 24, y],
    [mid, y - h / 2 - 21],
    [mid, y + h / 2 + 21],
  ]
  for (const [tx, ty] of sites) {
    if (!space.free(tx, ty, w, h)) continue
    space.reserve(tx, ty, w, h)
    space.reserve((x + tx) / 2, (y + ty) / 2, Math.abs(tx - x) + 8, Math.abs(ty - y) + 8)
    const text = lines.map((line) => {
      if (measure(line) <= w - 12) return line
      while (line.length && measure(line + '…') > w - 12) line = line.slice(0, -1)
      return line + '…'
    })
    return `<g class="selectionName"><line x1="${x}" y1="${y}" x2="${tx}" y2="${ty}" stroke="var(--ink)" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="5" fill="var(--blue)" stroke="white" stroke-width="2.5"/><rect x="${tx - w / 2}" y="${ty - h / 2}" width="${w}" height="${h}" rx="7" fill="var(--ink)"/><text text-anchor="middle" font-size="12" fill="var(--paper)" aria-label="${esc(name)}">${svgLines(text, tx, ty, 12)}</text></g>`
  }
  return ''
}

  let W,
    H,
    S,
    cx = 0,
    cy = 0,
    z = 1,
    scale = 1

  const pos = ([x, y]) => [(x - cx) * scale + W / 2, (y - cy) * scale + H / 2]
  let grid = ''
  for (let i = -110; i < -10; i += 5) {
    const x = xy([i, 0])[0]
    grid += 'M' + x + ' -45000v90000'
  }
  for (let i = -75; i < 0; i += 5) {
    const y = xy([0, i])[1]
    grid += 'M-52000 ' + y + 'h104000'
  }
  svg.innerHTML =
    '<g class="world"><path class="land" d="' +
    land +
    '"/><path fill="none" d="' +
    grid +
    '" stroke="var(--coast)" opacity=".085" stroke-width=".7" vector-effect="non-scaling-stroke"/><path d="' +
    isles +
    '" fill="var(--river)"/><g class="outlines" pointer-events="none"></g><g class="areas">' +
    units.map((u) => '<path class="unit" data-id="' + u[0] + '" d="' + u[4] + '"/>').join('') +
    '</g><g class="over" pointer-events="none"></g><g class="picked" pointer-events="none"></g></g><g class="labels"></g>'
  const indexUnits = (surface) =>
    Object.fromEntries([...surface.querySelectorAll('[data-id]')].map((p) => [p.dataset.id, p]))
  const paths = indexUnits(svg)
  const originalLabel = svg.getAttribute('aria-label')
  const twin = svg.cloneNode(true)
  const twinPaths = indexUnits(twin)
  let dual = false
  function syncLayout() {
    const next = comparing && host.clientWidth > 760
    if (next === dual) return false
    dual = next
    host.classList.toggle('dual', dual)
    if (dual) svg.after(twin)
    else twin.remove()
    return true
  }
  const boxes = Object.fromEntries(units.map(([id]) => [id, paths[id].getBBox()]))
  // Centrar los acercamientos en la parte continental de La Plata, manteniendo todas las islas en el mapa.
  const mainland = paths['06441'].cloneNode(false)
  mainland.setAttribute('d', 'M' + unit['06441'][4].split('M')[1])
  svg.append(mainland)
  const mainlandBox = mainland.getBBox()
  mainland.remove()
  function frameBox(id) {
    return id === '06441' ? mainlandBox : boxes[id]
  }
  function bounds(ids, localFrame = false) {
    const bs = ids.map((id) => (localFrame ? frameBox(id) : boxes[id])),
      x = Math.min(...bs.map((b) => b.x)),
      y = Math.min(...bs.map((b) => b.y)),
      x2 = Math.max(...bs.map((b) => b.x + b.width)),
      y2 = Math.max(...bs.map((b) => b.y + b.height))
    return { x: (x + x2) / 2, y: (y + y2) / 2, w: x2 - x, h: y2 - y }
  }
  // Mantener el encuadre automático al cambiar el ancho de los mapas.
  // Al navegar a mano se conserva el centro elegido por el usuario.
  let compareFrame = null, marco51 = null
  function fit() {
    marco51 = null
    destacada393=null
    if (comparing) compareFrame = null
    z = 1
    cx = 0
    cy = 0
    view()
  }
  function focus(ids, department = false) {
    marco51 = null
    if (!ids.length) return
    const frame = { box: bounds(ids, comparing || (edit && department)), department }
    if (comparing) compareFrame = frame
    else frameCamera(frame)
    view()
  }
  function margen363(){
    return comparing&&!dual ? H-escalaMovil371(W,H,!report?.iguales371).alto : 125
  }
  function frameCamera({ box: b, department }) {
    if(comparing&&!dual){
      const c=centroMovil371(W,escalaMovil371(W,H,!report?.iguales371),b,department)
      cx=c.x;cy=c.y;z=c.zoom
      return
    }
    z = Math.min(
      430,
      Math.max(
        1,
        (Math.min((W - 64) / Math.max(b.w, 25), (H - margen363()) / Math.max(b.h, 25)) / S) *
          (department ? 0.54 : 0.88),
      ),
    )
    cx = b.x
    cy = b.y + (edit && department && W <= 670 ? 20 : -12) / (z * S)
    if (comparing && z === 1) cx = cy = 0
  }
  function zoom(f, x = W / 2, y = H / 2) {
    marco51 = null
    if(comparing&&!dual)return zoomComparar371(f,x,y)
    if (comparing) compareFrame = null
    const prev = z
    z = Math.min(430, Math.max(1, z * f))
    cx += ((x - W / 2) / S) * (1 / prev - 1 / z)
    cy += ((y - H / 2) / S) * (1 / prev - 1 / z)
    if (z === 1) {
      cx = cy = 0
    }
    view()
  }
  function view() {
    const resized = syncLayout()
    W = svg.clientWidth
    H = svg.clientHeight
    if (!W || !H) return
    $('.search input').placeholder = W < 385 ? 'Ciudad o territorio' : 'Buscar ciudad o territorio'
    const compactEditor = edit && (host.clientWidth <= 920 || W / 2 - H * 0.23 < 236)
    S = comparing&&!dual ? escalaMovil371(W,H,!report?.iguales371).base : Math.min((H - (compactEditor ? 148 : 56)) / 34200, (W - 28) / 17900)
    if (comparing && compareFrame) frameCamera(compareFrame)
    else if (marco51 && readonly && !comparing && !detail && current===marco51.id)
      frameCamera(marco51)
    scale = S * z
    if(comparing&&!dual){
      const c=limitarMovil371(cx,cy,z,false)
      cx=c.x;cy=c.y
    }else{
      cx=Math.max(-8800,Math.min(9100,cx))
      cy=Math.max(-15800,Math.min(17200,cy))
    }

    const transform =
      'translate(' +
      (W / 2 - cx * scale) +
      ' ' +
      (H / 2 - cy * scale + mapOffset()) +
      ') scale(' +
      scale +
      ')'
    for (const surface of dual ? [svg, twin] : [svg]) {
      surface.querySelector('.world').setAttribute('transform', transform)
      surface.style.setProperty('--div', borders ? (comparing&&territory?.ids ? .85 : Math.min(.95,.24+Math.max(0,z-1)*.34)) : 0)
      surface.classList.toggle('overview', comparing && z < 3)
    }
    const kmPerPixel = (0.11132 * Math.cos(((38 + cy / 1000) * Math.PI) / 180)) / (0.82 * scale)
    let s = 58 * kmPerPixel,
      km = [1, 2, 5, 10, 20, 50, 100, 200, 500].filter((n) => n <= s).pop() || 1
    $('.scale').style.width = km / kmPerPixel + 'px'
    $('.scale').textContent = km + ' km'
    if (comparing && resized && report) {
      sideButtons()
      return compareColors()
    }
    decorate()
  }
  function mapOffset() {
    if (comparing) return 0
    return z === 1
      ? edit && (host.clientWidth <= 920 || W / 2 - H * 0.23 < 236)
        ? -14
        : W < 530
          ? 19
          : 0
      : 0
  }
  function decorate() {
    if (comparing) return compareLabels()
    const small = W < 530,
      offs = mapOffset()
    let t = '<g transform="translate(0 ' + offs + ')">'
    const space = labelSpace(svg)
    t += rotulos393(space)
    const rows = detail ? [unit[detail]] : data(current)
    let callout = ''
    if (!edit && !destacada393 && !pais4() && rows.length && (detail ? unitLabels : provinceLabels)) {
      callout = selectionLabel(space, rows, detail ? unit[detail][1] : state.groups[current].name)
      t += callout
    }
    if (provinceLabels) {
      const skip = new Set(callout && !detail ? [current] : [])
      t += provinceNames(space, groupUnits(units, state), edit?draftDestination:pais4()?'':current, skip)
    }
    if (unitLabels && z > 3.1) {
      for (const [id, name] of units) {
        if(space.ciudades393.has(norm(name)))continue
        if ((!edit&&state.by[id]!==current)||(!edit&&pais4())||(detail === id && callout)) continue
        const b = frameBox(id)
        if (b.width * scale < name.length * 4 || b.height * scale < 12) continue
        const pt = [b.x + b.width / 2, b.y + b.height / 2]
        const [x, y] = pos(pt)
        if (x < 0 || x > W || y < 0 || y > H) continue
        const w = measure(name, 12, 600) + 3
        if (
          b.width * scale < w * 0.88 ||
          !space.free(x, y, w, 16) ||
          !paths[id].isPointInFill(new DOMPoint(...pt))
        )
          continue
        space.reserve(x, y, w, 16)
        t +=
          '<text class="unitName" text-anchor="middle" x="' +
          x +
          '" y="' +
          (y + 4) +
          '" font-weight="500">' +
          esc(name) +
          '</text>'
      }
    }
    if (provinceLabels || unitLabels) {
      for (let [name, lon, lat, angle] of [
        ['CHILE', -73.5, -36, -78],
        ['BRASIL', -49.7, -26, 0],
        ['URUGUAY', -55.85, -32.8, 0],
        ['BOLIVIA', -65.6, -20, 0],
        ['PARAGUAY', -58.15, -22.4, 0],
        ['Océano Atlántico', -54.7, -45, 0],
        ['Océano Pacífico', -79, -40, 0],
      ]) {
        let [x, y] = pos(xy([lon, lat])),
          sea = name.startsWith('Océano')
        if (z >= 3.3 || (small && name !== 'CHILE' && name !== 'BRASIL')) continue
        const w = measure(name, sea ? 14 : 10, 500) + name.length * 2
        const rw = angle ? Math.abs(w * Math.cos((angle * Math.PI) / 180)) + 12 : w
        const rh = angle ? w : 16
        if (!space.free(x, y, rw, rh)) continue
        space.reserve(x, y, rw, rh)
        const style = sea
          ? 'font-family="Georgia,serif" font-style="italic" font-weight="400" font-size="14" letter-spacing="1"'
          : 'font-size="10" letter-spacing="1.8"'
        t +=
          '<text text-anchor="middle" x="' +
          x +
          '" y="' +
          (y + 4) +
          '" transform="rotate(' +
          angle +
          ' ' +
          x +
          ' ' +
          y +
          ')" fill="var(--coast)" ' +
          style +
          '>' +
          esc(name) +
          '</text>'
      }
    }
    $('.labels').innerHTML = t + '</g>'
  }
  function outline(d, stroke, width, extra = '') {
    return (
      '<path d="' +
      d +
      '" fill="none" stroke="' +
      stroke +
      '" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-width="' +
      width +
      '" ' +
      extra +
      '/>'
    )
  }
  // Las fronteras internas se conservan separadas de las rutas de cada unidad.
  const front = Object.entries(frontiers).map(([k, d]) => [k.slice(0, 5), k.slice(5), d])
  function recolor() {
    const region=region723()
    host.classList.toggle('regionActual723',!!region)
    if (comparing) return compareColors()
    clearProvinceHover()
    const visibleSelection = edit ? selected : new Set()
    let regular = '',
      active = '',
      reference = ''
    for (let [a, b, d] of front) {
      const l = state.by[a],
        r = state.by[b]
      if (showOriginal && a.slice(0, 2) !== b.slice(0, 2) && r) reference += d
      if (l !== r) {
        if ((edit ? draftDestination : !pais4()) && (l === current || r === current) && !detail && current !== 'pending' && r) active += d
        else if (r) regular += d
      }
    }
    for (let [id, , , , d] of units) {
      let k = state.by[id]
      paths[id].dataset.province=k
      paths[id].classList.toggle('fuera723',!!region&&!region.ids.includes(id))
      paths[id].classList.toggle('interior4',!edit&&!pais4()&&k===current&&k!=='pending')
      paths[id].setAttribute(
        'fill',
        visibleSelection.has(id) ? colorSeleccion314() : state.groups[k].color,
      )
    }
    const contour =
      limite641(regular) + limite641(active,true) +

      (showOriginal ? outline(reference, '#182942', 2, 'stroke-dasharray="4 4"') : '') +
      (detail ? outline(unit[detail][4], '#fff', 5) + outline(unit[detail][4], '#102d47', 2.6) : '')
    $('.over').innerHTML = contour
    updateSelection()
    decorate()
  }
  function updateSelection() {
    if(edit)actualizarCentro371()
    $('.picked').innerHTML = edit
      ? [...selected]
          .map((id) => outline(unit[id][4], '#fff', 3.5) + outline(unit[id][4], '#112b45', 2.4, 'stroke-dasharray="5 3"'))
          .join('')
      : ''
  }
  function ranking(limit) {
    let a = Object.keys(state.groups)
      .map((k) => [k, sum(data(k), 2)])
      .sort((a, b) => (a[1] - b[1]) * (ascending ? 1 : -1))
    return a
      .slice(0, limit)
      .map(([k, n]) =>
        btn(
          'pick:' + k,
          '',
          '<span class="flex">' +
            dot(state.groups[k].color) +
            '<span class="nombreFila">'+gname(k)+'</span>' +
            '</span><span class="amount">' +
            fmt(n) +
            '</span>',
          'row ' + (!pais4() && current === k && !detail ? 'active' : ''),
          (!pais4() && current === k && !detail ? 'aria-current="true"' : ''),
        ),
      )
      .join('')
  }
  function renameButton() {
    return btn('settings', 'pen', 'Editar', 'link rename')
  }
// La provincia elegida para editar no implica que estemos dentro de ella.
  function nivelInicial4(item){
    return item.nivel4==='provincia'&&item.focus!=='pending'?'provincia':'pais'
  }
  function pais4(){
    return !edit&&!comparing&&!detail&&alcanceMapa4==='pais'
  }
  function entraProvincia4(id){
    const destino=state.by[id]
    return !edit&&!comparing&&destino!=='pending'&&(pais4()||destino!==current)
  }
  function tocarMapa4(id,surface){
    if(!edit)return paso316(()=>tocar316(id,surface))
    return tocar316(id,surface)
  }
  function tocar316(id,surface){
    const region=region723()
    if(region&&["conurbano","amba","gran-cordoba","gran-mendoza","gran-rosario"].includes(active.region723)&&region.ids.includes(id))return choose(id,true,surface)
    if(entraProvincia4(id))return selectGroup(state.by[id],true)
    choose(id,!edit&&!comparing,surface)
  }
  function volverPais4(){
    if(enInicio())delete active.region723
    destacada393=null
    clearProvinceHover()
    alcanceMapa4='pais'
    detail=null
    draw()
    fit()
    $('.rail').scrollTop=0
    if(allowSave)save()
  }
  function nombreUnidades4(rows){
    const tipos=new Set(rows.map(([id])=>type(id)))
    if(tipos.size!==1)return rows.length===1?'unidad territorial':'unidades territoriales'
    const nombre=type(rows[0][0]).toLowerCase()
    return rows.length===1?nombre:nombre+'s'
  }
  function listaLocal4(){
    const rows=data(current).sort((a,b)=>a[1].localeCompare(b[1],'es',{numeric:true}))
    const titulo=rows.length+' '+nombreUnidades4(rows)
    const lista=rows.map(([id,name,p])=>btn('unit:'+id,'','<span>'+esc(name)+'</span><b>'+fmt(p)+'</b>'+ic('right'),'filaLocal4')).join('')
    dialog('locales4',state.groups[current].name,
      '<div class="cabeceraLocal4"><b>'+titulo+'</b><span>Habitantes</span></div>'+
      (rows.length>8?'<input class="filtroLocal4" type="search" aria-label="Filtrar por nombre" placeholder="Filtrar por nombre">':'')+
      '<div class="listaLocal4">'+lista+'</div><p class="sinLocales4" role="status" hidden>Sin coincidencias.</p>')
    const filtro=$('.filtroLocal4')
    if(filtro)filtro.addEventListener('input',()=>{
      const q=norm(filtro.value.trim())
      let n=0
      for(const fila of host.querySelectorAll('.filaLocal4')){
        fila.hidden=!norm(fila.firstElementChild.textContent).includes(q)
        if(!fila.hidden)n++
      }
      $('.sinLocales4').hidden=n>0
    })
  }
  function summary() {
    const pais=pais4(),g=state.groups[current],u=detail&&unit[detail]
    const ar=filasVista(state,pais?'pais':u?'unidad':'provincia',current,detail)
    const {people:p,area:surf,density,known,areas}=stats(ar),pc=(p/all)*100
    const titulo=pais?'Argentina':u?esc(u[1]):gname(current)
    const tipo=pais?'País completo':u?type(detail):current==='pending'?'Sin asignar':
      current==='02'?'Ciudad autónoma':current.startsWith('n')?'Provincia simulada':'Provincia'
    const padre=u&&current!=='pending'
    const destino=padre?g.name:'País'
    const volver=pais?'':btn('back','left','<span>'+esc(destino)+'</span>','volverNivel4 link',
      'aria-label="Volver a '+esc(padre?destino:'la vista del país')+'"')
    const cantidad=pais?new Set(Object.values(state.by).filter(k=>k!=='pending')).size:0
    const subtitulo=pais?cantidad4(cantidad,'jurisdicción','jurisdicciones')+' · '+units.length+' unidades territoriales':
      u?'Origen · '+esc(provinces[detail.slice(0,2)])+' · '+detail:
      ar.length?btn('locales4','', 'Ver '+ar.length+' '+nombreUnidades4(ar)+ic('right'),'link verLocales4','aria-haspopup="dialog"'):'Sin territorio asignado'
    const ref393=destacada393?.unidad===detail&&u?destacada393:null
    const ubicacion393=ref393?'<div class="referencia393"><i class="dot393"></i>Ciudad de '+esc(ref393.nombre)+'</div>':''
    const ayuda=pais?'<div class="ayudaPais4">'+(cantidad?'Elegí una provincia. Después, tocá un departamento, partido o comuna.':'Tocá una unidad para ver su ficha.')+'</div>':''
    const parte=pais?'':'<div class="share"><i style="width:'+pc+'%"></i></div><div class="minor">'+
      (known<ar.length?'Población parcial · '+known+' de '+ar.length+' unidades':fmt(pc,2)+' % de la población total')+'</div>'
    const principal=readonly
      ? propuesta313({pais,u,ar,titulo,tipo,volver,subtitulo,ubicacion393,p,known,parte})
      : '<div class="entreNiveles4">'+volver+'<div class="legend flex">'+(pais?'':dot(g.color))+tipo+'</div></div>'+
        '<h2 class="title">'+titulo+'</h2>'+ubicacion393+'<div class="minor">'+subtitulo+'</div>'+
        '<div class="num"><div class="minor">Población'+(ref393?(type(detail)==='Comuna'?' de la comuna':' del '+type(detail).toLowerCase()):'')+' · INDEC 2022</div><div class="big">'+(ar.length&&!known?'Sin dato':fmt(p))+'</div>'+parte+'</div>'
    return '<div class="summary'+(readonly?' propuesta313':'')+'" data-nivel="'+(pais?'pais':u?'unidad':'provincia')+'" style="--sw:'+(pais?'var(--link)':g.color)+'">'+principal+
      '<div class="stats"><div><div class="minor">Superficie</div><div class="value">'+
      (areas<ar.length?'Sin dato':fmt(surf,1)+' <span class="minor">km²</span>')+'</div></div>'+
      '<div><div class="minor">Densidad</div><div class="value">'+(ar.length?fmt(density,1):'—')+
      ' <span class="minor">hab/km²</span></div></div></div>'+ayuda+'</div>'
  }

  function moreRows(action, count, expanded) {
    return count > 0
      ? btn(
          action,
          '',
          expanded ? 'Mostrar menos' : 'Mostrar ' + count + ' más',
          'link wide',
          'aria-expanded="' + expanded + '"',
        )
      : ''
  }
// El foco de la cámara (current) nunca es una orden de traslado.
// Sólo las operaciones confirmadas entran en state y en el historial de mapas.
let operacion314='', nueva314=null, union314=null
function limpiarOperacion314(){
  operacion314=''
  draftDestination=null
  nueva314=null
  union314=null
}
function colorSeleccion314(){
  return nueva314?.color || state.groups[draftDestination]?.color || '#1461d8'
}
function volverEditor314(){
  close()
  draw()
  $('.rail').scrollTop=0
  if(host.clientWidth<=670)window.scrollTo(0,0)
}
function asignarDestino314(k){
  draftDestination=k||null
  if(k)current=k
  alcanceMapa4='pais'
}
function iniciarTraslado314(){
  limpiarOperacion314()
  operacion314='mover'
  receipt=null
  // Explorar, elegir un destino o cancelar no cuentan como ediciones.
  const k=active.ultimaEditada314
  if(typeof k==='string'&&k!=='pending'&&Object.hasOwn(state.groups,k))asignarDestino314(k)
  volverEditor314()
  if(!draftDestination)$('.destination').focus({preventScroll:true})
}
function elegirDestino314(k){
  asignarDestino314(k)
  panel()
  recolor()
}
function resumenSeleccion314(ids,revisar=false){
  const filas=ids.map(id=>unit[id])
  const datos='<b>'+unitCount(filas)+'</b><span>'+fmt(sum(filas,2))+' hab.</span>'
  if(revisar&&host.clientWidth<=670)return btn('revisar314','',datos+ic('down'),'cuenta314','aria-label="Revisar cambios de población · '+unitCount(filas)+' · '+fmt(sum(filas,2))+' habitantes"')
  return '<div class="cuenta314" role="status">'+datos+'</div>'
}
function origenes314(ids){
  const grupos=groupUnits(ids.map(id=>unit[id]),state)
  return '<div class="origenes314">'+grupos.map(({group,rows,people})=>
    '<div>'+dot(group.color)+'<span>'+esc(group.name)+'</span><small>'+unitCount(rows)+'</small><b>'+fmt(people)+'</b></div>').join('')+'</div>'
}
function impacto314(ids){
  // Agrupar una vez por trazo. La provincia de destino no se suma a sí misma.
  const filas=ids.map(id=>unit[id])
  const poblacion=sum(filas,2)
  const porOrigen=groupUnits(filas,state)
  const totales=new Map()
  for(const [id,,p] of units){
    const k=state.by[id]
    totales.set(k,(totales.get(k)||0)+p)
  }
  function fila(grupo,delta,total,clase){
    return '<tr class="'+clase+'"><th scope="row">'+dot(grupo.color)+esc(grupo.name)+'</th><td>'+
      (delta<0?'−':'+')+fmt(Math.abs(delta))+'</td><td>'+fmt(total)+'</td></tr>'
  }
  const objetivo=nueva314||state.groups[draftDestination]
  const destino=fila(objetivo,poblacion,(totales.get(draftDestination)||0)+poblacion,'suma314')
  const fuentes=porOrigen.map(({key,group,people})=>fila(group,-people,totales.get(key)-people,'resta314')).join('')
  return '<table class="impacto314" aria-label="Población después de confirmar"><thead><tr><th>Provincia</th><th>Cambio</th><th>Quedan</th></tr></thead><tbody>'+
    destino+fuentes+'</tbody></table>'
}
function opciones314(sel){
  const cantidad=new Set(Object.values(state.by).filter(k=>k!=='pending')).size
  const opcion=(accion,icono,titulo)=>{
    const breve=receipt&&host.clientWidth<=670
    const texto=breve?titulo.split(' ')[0]:titulo
    return btn(accion,icono,'<span>'+texto+'</span>'+ic('right'),'opcion314',breve?'aria-label="'+titulo+'"':'')
  }
  return (receipt?'':sel.length?resumenSeleccion314(sel):'<h2>¿Qué querés hacer?</h2>')+
    '<div class="operaciones314">'+opcion('new','plus',sel.length?'Crear con la selección':'Crear una provincia')+
    (cantidad?opcion('mover314','traslado314',sel.length?'Mover a otra provincia':'Mover territorios'):'')+
    (!sel.length&&cantidad>1?opcion('merge','merge','Unir provincias'):'')+'</div>'+
    (receipt?'':sel.length?origenes314(sel):'<p class="ayuda314">'+(paint?'Arrastrá para seleccionar varios territorios. Empezá sobre uno seleccionado para quitarlo.':'También podés empezar tocando el mapa, pintando o usando el buscador.')+'</p>')
}
function confirmarAccion366(crear,ids){
  const de=ids.length===1?unit[ids[0]][1]:unitCount(ids.map(id=>unit[id]))
  const mensaje=crear?'Crear '+nueva314.name:'Mover '+de+' a '+state.groups[draftDestination].name
  const largo=mensaje.length>30
  const rotulo=largo?(crear?'Confirmar creación':'Confirmar traslado'):mensaje
  return '<div class="pie314">'+
    (largo?'<p class="accion366" id="accion366">'+esc(mensaje)+'</p>':'')+
    btn('apply','ok',esc(rotulo),'primary wide confirmar314',largo?'aria-describedby="accion366"':'')+'</div>'
}
function mostrarResultado366(){
  if(host.clientWidth>670)return
  const resultado=$('.resultado314'),acciones=$('.operaciones314')
  if(!resultado||!acciones)return
  // Mover sólo lo necesario para que queden juntas la confirmación y la siguiente acción.
  const borde=acciones.getBoundingClientRect().bottom
  const inicio=resultado.getBoundingClientRect().top
  const falta=Math.max(0,borde-window.innerHeight+10)
  const barra=$('.toolbox').getBoundingClientRect()
  const ajuste=falta>barra.top&&falta<barra.bottom?barra.bottom+4:falta
  if(falta||inicio<0)window.scrollBy(0,Math.min(inicio,Math.max(ajuste,barra.top-4)))
}

function operacionActiva314(sel){
  const crear=operacion314==='crear',dif=toMove(),listo=crear||draftDestination
  const accion=crear?'Crear provincia':'Mover territorios'
  const cabecera='<div class="cabecera314"><h2>'+accion+'</h2>'+btn('cancelar314','','Cancelar','link')+'</div>'
  const control=crear?
    btn('new','',dot(nueva314.color)+'<b>'+esc(nueva314.name)+'</b>'+ic('pen'),'nombre314 outline','aria-label="Editar nombre y color de '+esc(nueva314.name)+'"'):
    '<div class="destino314"><label for="destino366">Destino</label><select id="destino366" class="destination">'+
    '<option value="">Elegí una provincia</option>'+options(draftDestination)+'</select>'+

    (draftDestination?sq('settings','pen','Editar provincia de destino'):'')+'</div>'
  let contenido=''
  if(!sel.length){
    contenido='<p class="ayuda314">'+(paint?'Arrastrá sobre los territorios que querés sumar.':'Tocá, pintá o buscá los territorios que querés '+(crear?'sumar.':'mover.'))+'</p>'
  }else if(!listo)contenido=resumenSeleccion314(sel)+origenes314(sel)
  else if(!dif.length)contenido='<p class="ayuda314">La selección ya pertenece a '+gname(draftDestination)+'. Elegí otra provincia.</p>'
  else{
    const ignorados=sel.length-dif.length
    contenido=resumenSeleccion314(dif,true)+impacto314(dif)+
      (ignorados?'<p class="ayuda314">'+ignorados+' ya '+(ignorados===1?'pertenece':'pertenecen')+' al destino.</p>':'')+
      confirmarAccion366(crear,dif)
  }
  return cabecera+control+contenido+(sel.length?btn('cambiar314','left','Cambiar operación','link cambiar314'):'')
}
function lista314(sel){
  if(!sel.length)return ''
  return '<div class="lista314"><div class="between"><h3>Selección ('+sel.length+')</h3>'+btn('clear','','Limpiar','link')+'</div>'+
    sel.slice(0,fullSelection?undefined:3).map(id=>btn('remove:'+id,'','<span>'+esc(unit[id][1])+
      '<br><span class="minor">'+gname(state.by[id])+' · '+id+'</span></span>'+ic('x'),'row',
      'aria-label="Quitar '+esc(unit[id][1])+'"')).join('')+moreRows('selections',sel.length-3,fullSelection)+'</div>'
}
function editor314(){
  const sel=[...selected]
  const avance=state.groups.pending?'<div class="pendientes314">Sin asignar · '+unitCount(data('pending'))+' · '+fmt(sum(data('pending'),2))+' hab.</div>':''
  return '<div class="editor314">'+(destacada393?guia393(destacada393):'')+
    (receipt?'<div class="resultado314">'+receipt.summary()+'</div>':'')+
    '<section class="operacion314">'+(operacion314?operacionActiva314(sel):opciones314(sel))+avance+'</section>'+
    lista314(sel)+'</div>'
}

function unir314(seleccion=[]){
  const grupos=groupUnits(units,state).filter(g=>g.key!=='pending')
    .sort((a,b)=>a.group.name.localeCompare(b.group.name,'es'))
  const fila=({key,group,people})=>'<label><input type="checkbox" name="unir314" value="'+esc(key)+'" '+
    (seleccion.includes(key)?'checked':'')+'>'+dot(group.color)+'<span>'+esc(group.name)+'</span><small>'+fmt(people)+'</small></label>'
  dialog('merge','Unir provincias','<p>Elegí dos o más provincias completas.</p><div class="union314">'+
    grupos.map(fila).join('')+'</div><p class="total314" role="status"></p>'+btn('doMerge','','Continuar'+ic('right'),'primary wide'))
  contarUnion314()
}
function contarUnion314(){
  const elegidas=[...host.querySelectorAll('[name=unir314]:checked')].map(el=>el.value)
  const filas=units.filter(([id])=>elegidas.includes(state.by[id]))
  $('.total314').textContent=cantidad4(elegidas.length,'provincia')+' · '+fmt(sum(filas,2))+' habitantes'
  $('[data-do=doMerge]').disabled=elegidas.length<2
  return elegidas
}
function resumenUnion314(origenes){
  const filas=units.filter(([id])=>origenes.includes(state.by[id]))
  return '<div class="previaUnion314">'+btn('volverUnion314','left','Cambiar provincias','link')+
    '<p>'+new Intl.ListFormat('es-AR').format(origenes.map(gname))+' formarían una sola provincia.</p>'+
    resumenSeleccion314(filas.map(u=>u[0]))+'</div>'
}
function confirmar314(){
  const ids=toMove()
  if(!ids.length)return
  if(nueva314)move(ids,'n'+freshNumber(),false,nueva314)
  else if(draftDestination)move(ids,draftDestination)
}


  function region723(){
    if(enInicio() && pais4() && !readonly && active.region723)return muestras38[active.region723]
  }
  function panelRegion723(region){
    const filas=region.ids.map(id=>unit[id])
    const {people,area,density}=stats(filas)
    const parcial=({"conurbano":{"unidad":"partidos","contexto":"Provincia de Buenos Aires","ayuda":"Elegí un partido para ver sus datos. CABA queda aparte."},"amba":{"unidad":"unidades","contexto":"40 partidos y 15 comunas","ayuda":"Elegí un partido o una comuna para ver sus datos."},"gran-cordoba":{"unidad":"departamentos","contexto":"Provincia de Córdoba","ayuda":"Elegí un departamento para ver sus datos."},"gran-mendoza":{"unidad":"departamentos","contexto":"Provincia de Mendoza","ayuda":"Elegí un departamento para ver sus datos."},"gran-rosario":{"unidad":"departamentos","contexto":"Provincia de Santa Fe","ayuda":"Elegí un departamento para ver sus datos."}})[active.region723]
    const secciones=parcial?filas.map(([id,n,p])=>btn('unit:'+id,'','<span class="nombreFila">'+esc(n)+'</span><span class="amount">'+fmt(p)+'</span>','row')).join(''):region.origenes.map(k=>btn('pick:'+k,'','<span class="flex">'+dot(state.groups[k].color)+
      '<span class="nombreFila">'+gname(k)+'</span></span><span class="amount">'+fmt(sum(data(k),2))+'</span>','row')).join('')
    return '<div class="summary region723" style="--sw:var(--link)"><div class="entreNiveles4">'+
      btn('back','left','País','volverNivel4 link')+'<span class="legend">Región</span></div>'+
      '<h2 class="title">'+esc(region.title)+'</h2><div class="minor">'+(parcial?filas.length+' '+esc(parcial.unidad)+' · '+esc(parcial.contexto):region.origenes.length+' provincias · '+filas.length+(region.origenes.includes('06')?' departamentos y partidos':' departamentos'))+'</div><div class="num"><div class="minor">Población · INDEC 2022</div><div class="big">'+fmt(people)+'</div></div>'+
      '<div class="stats"><div><div class="minor">Superficie</div><div class="value">'+fmt(area)+' km²</div></div>'+
      '<div><div class="minor">Densidad</div><div class="value">'+fmt(density,1)+' hab/km²</div></div></div>'+
      '<div class="ayudaPais4">'+(parcial?esc(parcial.ayuda):'Elegí una provincia para explorar sus unidades.')+'</div></div><div class="list">'+secciones+'</div>'
  }
  function panel() {
    if(region723()){
      actualizarCentro371()
      $('.rail').innerHTML=panelRegion723(region723())
      return
    }
    if (comparing) return reportPanel()
    actualizarCentro371()
    if (!edit) {
      $('.rail').innerHTML =
        inicio() + estadoPendiente() +
        summary() +

        '<div class="list"><div class="between" style="padding:0 8px 5px"><div class="flex"><h3 class="subhead">Jurisdicciones</h3><span class="badge">' +
        Object.keys(state.groups).length +
        '</span></div>' +
        btn('sort', 'sort', 'Población', 'minor', 'aria-label="Ordenar por población '+(ascending?'descendente':'ascendente')+'"') +
        '</div>' +
        ranking(fullRanking ? undefined : 6) +
        moreRows('all', Object.keys(state.groups).length - 6, fullRanking) +
        '</div>'
    } else {
      $('.rail').innerHTML=editor314()
    }
  }
  function draw() {
    header()
    panel()
    recolor()
  }
  function selectGroup(k, fly = false) {
    if(enInicio())delete active.region723
    destacada393=null
    if(readonly)cerrarFicha4()
    alcanceMapa4='provincia'
    cerrarInicio()
    current = k
    detail = null
    draw()
    $('.rail').scrollTop = 0
    if (fly) focus(data(k).map((u) => u[0]))
    if (innerWidth<=670 && !edit) window.scrollTo(0,0)
    if (allowSave) save()
  }
  function comparisonSide(surface) {
    return dual ? (surface === svg ? 'a' : 'b') : side
  }
  function choose(id, fly = false, surface = svg) {
    if(region723())delete active.region723
    destacada393=null
    if(readonly)cerrarFicha4()
    cerrarInicio()
    if (comparing) {
      const k = comparisonSide(surface)
      return selectTerritory(k, entry(pair[k]).map.by[id])
    }
    if (edit) {
      rememberSelection()
      if (selected.has(id)) selected.delete(id)
      else selected.add(id)
      historyControls()
    } else {
      current = state.by[id]
      alcanceMapa4='provincia'
      detail = id
      $('.rail').scrollTop = 0
    }
    if (fly) focus([id], true)
    panel()
    recolor()
    if (!edit && allowSave) save()
  }
  function snapshot() {
    return { state: structuredClone(state), current, ultimaEditada314: active.ultimaEditada314 }
  }
  function commit(fn, keepSelection = false) {
    destacada393=null
    receipt = null
    prior.push(snapshot())
    if (prior.length > 50) prior.shift()
    later = []
    fn()
    detail = null
    if (!keepSelection) resetSelection()
    close()
    draw()
    const guardado=save()
    if (saveProblem) notice(saveProblem)
    return guardado
  }
  function history(from, to) {
    if (!from.length) return
    to.push(snapshot())
    let s = from.pop()
    state = s.state
    current = s.current
    active.ultimaEditada314 = s.ultimaEditada314
    detail = null
    resetSelection()
    close()
    draw()
    save()
    if (saveProblem) notice(saveProblem)
  }
  function dialog(id, title, html) {
    if (!modal) returnFocus = document.activeElement
    closeMenus()
    modal = id
    $('.recibido4').inert=true
    $('.elec').inert=true
    $('.top').inert = $('.stage').inert = true
    $('.veil').innerHTML =
      '<div class="dialog" role="dialog" aria-modal="true" aria-label="' +
      esc(title) +
      '"><div class="between"><h2>' +
      esc(title) +
      '</h2>' +
      sq('close', 'x', 'Cerrar') +
      '</div>' +
      html +
      '<div class="error" role="alert"></div></div>'

    $('.dialog').dataset.modal = id
    $('.dialog button')?.focus({ preventScroll: true })
  }
  const error = (t) => ($('.error').textContent = t)
  function settings(create,origenes=null) {
    union314=origenes
    const used = new Set(Object.values(state.groups).map((g) => g.color.toLowerCase()))
    const g = create
      ? nueva314 || { name: '', color: palette.find((c) => !used.has(c)) || palette[num % palette.length] }
      : state.groups[current]
    color = g.color.toLowerCase()
    dialog(
      create ? 'new' : 'settings',
      origenes?'Provincia resultante':create?'Crear una provincia':'Editar provincia',
      (origenes?resumenUnion314(origenes):'')+'<label class="field">Nombre<input maxlength="40" class="namebox" autocomplete="off" placeholder="Ej. Gran La Plata" value="' +
        esc(g.name) +
        '"></label><div class="between"><span class="field">Color en el mapa</span><span class="saved-color"></span></div><div class="palette"></div>' +
        btn(
          'confirmName',
          'ok',
          origenes?'Confirmar unión':create?(nueva314?'Listo':selected.size?'Revisar selección':'Elegir territorios'):'Guardar cambios',
          'primary wide',
        ) +
        (!create && !data(current).length && Object.keys(state.groups).length > 1
          ? btn('delete', 'trash', 'Eliminar provincia vacía', 'wide')
          : ''),
    )
    swatches()
    $('.namebox').focus({ preventScroll: true })
    if (!create) $('.namebox').select()
  }
  function swatches() {
    const saved = modal === 'settings' && state.groups[current].color.toLowerCase()
    $('.saved-color').innerHTML =
      saved && !palette.includes(saved)
        ? btn(
            'color:' + saved,
            color === saved ? 'ok' : '',
            dot(saved) + 'Actual',
            'link',
            pressed(color === saved),
          )
        : ''
    $('.palette').innerHTML = palette
      .map((c, i) =>
        btn(
          'color:' + c,
          '',
          color === c ? ic('ok') : '',
          '',
          'style="--sw:' + c + '" aria-label="' + colorNames[i] + '" ' + pressed(color === c),
        ),
      )
      .join('')
  }
  function confirmName() {
    const name = $('.namebox').value.trim(),
      isNew = modal === 'new'
    if (isNew && Object.keys(state.groups).length >= 600)
      return error('Eliminá una provincia vacía antes de crear otra.')
    if (
      !norm(name) ||
      norm(name) === 'sin asignar' ||
      Object.keys(state.groups).some(
        (k) => (isNew || current !== k) && !union314?.includes(k) && norm(state.groups[k].name) === norm(name),
      )
    )
      return error('Elegí un nombre único y no vacío.')
    if(!isNew)return commit(()=>{
      state.groups[current]={name,color}
      active.ultimaEditada314=current
    },true)
    if(union314){
      const ids=units.filter(([id])=>union314.includes(state.by[id])).map(u=>u[0])
      const destino=union314.find(k=>norm(state.groups[k].name)===norm(name))||'n'+freshNumber()
      return move(ids,destino,true,{name,color})
    }
    nueva314={name,color}
    draftDestination=null
    operacion314='crear'
    receipt=null
    volverEditor314()
  }
  function move(ids,k,remove,nueva){
    const estreno = !data(k).length
    const names = nueva?{...state.groups,[k]:nueva}:state.groups
    // transfer elimina los orígenes vacíos y valida el resultado antes de guardar.
    const {out,delta,warnings}=model.transfer({groups:names,by:state.by},ids,k)
    const complete = Boolean(state.groups.pending && !out.groups.pending)
    const previo=state
    const guardado=commit(() => {
      state = out
      current = k
      active.ultimaEditada314 = k
      alcanceMapa4=estreno||remove?'provincia':'traslado'
    })
    if(ids.some(id=>previo.by[id]!==out.by[id])) medir42('primer_cambio',remove?'unir':nueva?'crear':'mover')
    const rows = Object.entries(delta)
      .map(
        ([id, n]) =>
          '<div class="between action"><span class="flex">' +
          dot(names[id].color) +
          esc(names[id].name) +
          (id !== 'pending' && !out.groups[id] ? ' (eliminada)' : '') +
          '</span><b>' +
          (n >= 0 ? '+' : '−') +
          fmt(Math.abs(n)) +
          '</b></div>',
      )
      .join('')
    const warning = warnings.length
      ? '<div class="hint">Hay zonas separadas en ' +
        warnings.map(gname).join(', ') +
        '. Podés conservar el cambio o deshacerlo.</div>'
      : ''
    const status = complete
      ? '<div class="hint">Mapa completo · Las 527 unidades están asignadas.</div>'
      : ''
    const receiptTitle = (remove
          ? 'Provincias unidas'
          : estreno ? 'Provincia creada' : territorios361(ids.map(id=>unit[id]))+' '+(ids.length===1?'trasladado':'trasladados')) +
        (estreno || remove ? '' : ' · +' + fmt(delta[k] || 0) + ' hab.')

    receipt = { destino:k, resultado:receiptTitle,
      summary:()=>resumen315(k,previo,ids,remove,estreno,guardado,warning+status),
      title: remove ? 'Provincias fusionadas' : 'Cambios en la población',
      body:
        '<div class="action">' +
        (rows || '<p>La fusión no modificó la población.</p>') +
        '</div>' +
        warning +
        status +
        (saveProblem ? '<p>' + esc(saveProblem) + '</p>' : '') +
        '<div class="between">' +
        btn('undoMove', 'undo', 'Deshacer', 'outline') +
        btn('close', 'ok', 'Listo', 'primary') +
        '</div>',
    }
    panel()
    $('.rail').scrollTop=0
    if(remove){
      focus(ids)
      if(host.clientWidth<=670)window.scrollTo(0,0)
    }
    mostrarResultado366()
  }
  function search() {
    closeMenus(true)
    const q = norm($('.search input').value)
    if (!q) return
    const match = (str) => q.split(' ').every((w) => norm(str).includes(w))
    let groups = Object.keys(state.groups).filter(
      (k) => match(state.groups[k].name) && (!edit || k !== 'pending'),
    )
    let results = units.filter(([id, name]) => match(name + ' ' + provinces[id.slice(0, 2)] + ' ' + id))
    $('.pop').classList.add('results')
    const matches = resultados393(q,match).concat(groups
      .map((k) => [
        state.groups[k].name,
        btn('province:' + k, '', dot(state.groups[k].color) + gname(k) + (edit&&operacion314==='mover' ? ' · Destino' : k==='02'?' · Ciudad autónoma':k==='pending'?'':' · Provincia')),
      ])
      .concat(
        results.map(([id, n]) => [
          n,
          btn(
            'unit:' + id,
            edit && selected.has(id) ? 'ok' : '',
            '<span>' +
              esc(n) +
              '<br><span class="minor">' +
              type(id) +
              ' · ' +
              esc(provinces[id.slice(0, 2)]) +
              ' · ' +
              id +
              '</span></span>',
          ),
        ]),
      )
    )
    const score = (n) => (norm(n) === q ? 0 : norm(n).startsWith(q) ? 1 : 2)
    $('.pop').innerHTML =
      matches
        .sort((a, b) => score(a[0]) - score(b[0]))
        .map((m) => m[1])
        .join('') || '<div class="hint">No hay coincidencias.</div>'
  }
  let report

let panelHidden = false
// La unión de ambas versiones conserva en el encuadre tanto las altas como las bajas.
let territory = null
function groupUnits(list, map) {
  const groups = new Map()
  for (const item of list) {
    const key = map.by[item[0]]
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups]
    .map(([key, rows]) => ({ key, group: map.groups[key], rows, ...stats(rows) }))
    .sort((l, r) => r.people - l.people || r.count - l.count)
}
// Una selección pertenece a un escenario. En el otro se observa exactamente
// el mismo conjunto de departamentos, aunque se hayan creado o reciclado claves.
// La selección queda ligada al mapa donde se eligió, aunque cambie el lado visible.
function area641(mapa,id){
  const rows=id?units.filter(([code])=>mapa.by[code]===id):[]
  return {rows,ids:codigosVista(rows)}
}
function limite641(linea,seleccion=false,clase=''){
  if(!linea)return ''
  const attrs='pointer-events="none" stroke-linecap="round"'+(clase?' class="'+clase+'"':'')
  return seleccion
    ? outline(linea,'white',4.1,attrs)+outline(linea,'#103854',2.1,attrs)
    : outline(linea,'#25425e',1.05,attrs+' opacity=".68"')
}
function bordeInterno641(linea){
  return limite641(linea,true,'limite362')
}

function territoryFor(scenario,id){
  const source=pair.a===scenario?'a':pair.b===scenario?'b':null
  if(!source||!id)return null
  const other=source==='a'?'b':'a'
  const maps={a:entry(pair.a).map,b:entry(pair.b).map}
  const {rows,ids}=area641(maps[source],id)
  if(!rows.length)return null


  const labels={a:groupUnits(rows,maps.a),b:groupUnits(rows,maps.b)}
  const parts=labels[other]
  const group=maps[source].groups[id]
  // Contar solo lo que queda fuera de la selección, sin sumar incorporaciones de otros orígenes.
  for(const p of parts){
    const resto=units.filter(([u])=>maps[other].by[u]===p.key&&maps[source].by[u]!==id)
    p.whole=!resto.length
    p.rest=groupUnits(resto,maps[source])
  }
  const union=source==='b'&&id!=='pending'&&parts.length>1&&parts.every(p=>p.whole&&p.key!=='pending')
  const same=parts.length===1&&parts[0].whole
  return {scenario,id,source,other,ids,group,labels,rows,parts,union,same,total:stats(rows)}
}
function proporcion363(g,t){
  if(!t.total.people||t.total.known!==t.total.count)return '—'
  const v=100*g.people/t.total.people
  return (v>0&&v<.1?'<0,1':v<100&&v>99.9?'>99,9':fmt(v,v===100||v===0?0:1))+' %'
}
function pregunta363(t){
  if(t.same)return 'Mismo territorio'
  if(t.id==='pending')return t.source==='a'?'¿Dónde se asignó?':'¿De dónde proviene?'
  return t.source==='a'?'¿Cómo quedó distribuida?':'¿Cómo se formó?'
}
// Solo el título sugerido necesita reconocer una provincia que conserva su nombre.
function cambiosTitulo363(t){
  if(t.id==='pending')return null
  const a=entry(pair.a).map,b=entry(pair.b).map
  const coincidencias=map=>Object.keys(map.groups).filter(k=>k!=='pending'&&norm(map.groups[k].name)===norm(t.group.name))
  const origen=coincidencias(a)
  if(origen.length!==1||coincidencias(b).length!==1)return null
  const anteriores=t.parts.find(p=>p.key===origen[0])
  if(!anteriores)return null
  return {departures:anteriores.rest,arrivals:t.parts.filter(p=>p!==anteriores)}
}
function titulo363(t){
  const plural=/^(Sierras|Islas|Tierras|Llanuras) /i.test(t.group.name)
  const nombre=plural?'las '+t.group.name:/^(Cuenca|Región|Patagonia) /i.test(t.group.name)?'la '+t.group.name:sujeto361(t.group.name)
  if(t.same){
    const antes=t.labels.a[0].group.name,despues=t.labels.b[0].group.name
    return antes===despues?inicio361(nombre)+(plural?' conservarían':' conservaría')+' sus límites':antes+' pasaría a llamarse '+despues
  }
  if(t.source==='a')return '¿Cómo se repartiría el territorio '+de361(nombre)+'?'
  if(t.union)return '¿Y si '+nombre+' fuera una sola provincia?'
  const saldo=cambiosTitulo363(t)
  if(saldo&&saldo.departures.length===1&&!saldo.arrivals.length){
    const destino=saldo.departures[0]
    const completo=units.filter(([u])=>entry(pair.b).map.by[u]===destino.key).length===destino.rows.length
    if(completo&&destino.key!=='pending')return '¿Cómo quedaría '+nombre+' sin '+sujeto361(destino.group.name)+'?'
  }
  if(saldo)return '¿Cómo cambiaría '+nombre+'?'
  return '¿Cómo se '+(plural?'formarían ':'formaría ')+nombre+'?'
}

function selectTerritory(k, id) {
  if(readonly)cerrarFicha4()
  close()
  inspect = null
  $('.toast').textContent = ''
  side = k
  territory = id ? { scenario: pair[k], id } : null

  reportPanel()
  rail.scrollTop = 0
  compareColors()
  centerTerritory()
  if(id&&!dual&&$('.map').getBoundingClientRect().bottom<0)
    $('.map').scrollIntoView({block:'start'})
}
function centerTerritory() {
  if (territory) focus([...territory.ids])
  else fit()
}
function unitLabel(ids, plural = true) {
  const kinds = new Set(Array.from(ids, type))
  const name = kinds.size === 1 ? [...kinds][0] : 'Unidad'
  return !plural ? name : name === 'Unidad' ? 'Unidades' : name + 's'
}
function unitCount(rows) {
  return (
    fmt(rows.length) +
    ' ' +
    unitLabel(
      rows.map((u) => u[0]),
      rows.length !== 1,
    ).toLowerCase()
  )
}

function unitRows(rows) {
  return rows
    .slice()
    .sort((a, b) => b[2] - a[2])
    .map(([code, name, p]) =>
      btn(
        'inspect:' + code,
        '',
        '<span>' + esc(name) + '</span><span class="minor">' + fmt(p) + ' hab.</span>' + ic('right'),
        'movement',
      ),
    )
    .join('')
}

// Los aportes se calculan sobre las unidades transferidas. El saldo usa los dos mapas completos.
function particionIgual315(a,b){
  const ida=new Map(), vuelta=new Map()
  for(const [id] of units){
    const x=a.by[id],y=b.by[id]
    if((x==='pending')!==(y==='pending') || (ida.has(x)&&ida.get(x)!==y) || (vuelta.has(y)&&vuelta.get(y)!==x))return false
    ida.set(x,y)
    vuelta.set(y,x)
  }
  return true
}
function etiqueta315(k){
  return pair.a==='original'?(k==='a'?'Antes':'Después'):entry(pair[k]).title
}
function sinCambios315(a){
  const origen=enInicio()?'Estás viendo la Argentina actual. Usá «Crear mi mapa» para cambiar los límites o probá un ejemplo.':
    a.id==='original'?'Los territorios siguen agrupados como en el mapa original.':'Ambos mapas agrupan los mismos territorios.'
  const ediciones=report.changedRows.filter(r=>r.renamed||r.recolored)
  const notas=ediciones.length?'<p>Hay cambios de nombre o color en '+ediciones.map(r=>esc(r.name)).join(', ')+'.</p>':''
  return '<section class="sinCambios315"><h3>Los límites coinciden</h3><p>'+origen+'</p>'+notas+
    (readonly?'<p>Usá «Editar una copia» para probar otros límites.</p>':
      '<div>'+btn('ejemplos315','','Ver ejemplos','outline')+
      (enInicio()?'':btn('editar315','','Rediseñar','primary'))+'</div>')+'</section>'
}
function impacto363(t,p){
  if(p.key==='pending'||t.same)return ''
  const nombre=esc(p.group.name)
  if(p.whole)return '<p>'+(t.source==='b'?'Se incorporó todo el territorio de '+nombre+'.':'Todo el territorio de '+nombre+' proviene de esta selección.')+'</p>'
  return '<p class="tituloDetalle363">El resto de '+nombre+'</p><ul class="resto363">'+
    p.rest.map(g=>'<li class="flujo363"><span>'+dot(g.group.color)+esc(g.group.name)+'</span><span>'+unitCount(g.rows)+' · '+fmt(g.people)+' hab.</span></li>').join('')+'</ul>'+accesoOrigen365(t,p)
}
function ficha363(t,p){
  const atributo=t.source==='b'?'data-origen':'data-destino'
  const impacto=impacto363(t,p)
  return '<details class="origen315 detalle315 parte363" '+atributo+'="'+esc(p.key)+'">'+
    '<summary>'+dot(p.group.color)+'<strong>'+esc(p.group.name)+'</strong><span class="hab363">'+fmt(p.people)+' hab.</span>'+
    '<span class="unidades363">'+unitCount(p.rows)+'</span><span class="pct363">'+esc(proporcion363(p,t))+'</span>'+ic('down')+'</summary>'+
    '<div class="interior363">'+impacto+'<p class="tituloDetalle363">'+unitCount(p.rows)+' · '+fmt(p.area,1)+' km²</p>'+unitRows(p.rows)+'</div></details>'
}
function territoryPanel(){
  const t=territory
  const union=t.union?'<div class="union315"><strong>Unión de '+t.parts.length+' provincias</strong>'+
    bancas315(entry(pair.a).map,entry(pair.b).map,t.parts.map(g=>g.key),t.id,modeloDe4(entry(pair.b)))+'</div>':''
  const contexto=pair.a==='original'?'':esc(entry(t.scenario).title)+' · '
  const aviso=t.same?(t.parts[0].group.name===t.group.name?'Sin cambios territoriales.':
    esc(t.labels.a[0].group.name)+' → '+esc(t.labels.b[0].group.name)):''
  return '<section class="territoryReport ficha363" data-source="'+t.source+'">'+
    '<div class="minor">'+contexto+'Censo 2022</div>'+
    '<h2 class="selectedProvince">'+dot(t.group.color)+esc(t.group.name)+'</h2>'+
    '<div class="total363"><strong>'+fmt(t.total.people)+'</strong> habitantes</div>'+
    '<div class="datos363">'+unitCount(t.rows)+' · '+fmt(t.total.area,1)+' km²</div>'+
    '<h3>'+pregunta363(t)+'</h3>'+(aviso?'<p class="minor">'+aviso+'</p>':'')+
    '<div class="lista363">'+t.parts.map(p=>ficha363(t,p)).join('')+'</div>'+
    union+'</section>'
}

const rail = $('.rail')
rail.id = 'comparison-panel'
function togglePanel() {
  if (!dual) return
  panelHidden = !panelHidden
  host.classList.toggle('mapsOnly', panelHidden)
  sideButtons()
  view()
  host.querySelector(panelHidden ? '.restorePanel' : '.hidePanel').focus({ preventScroll: true })
}
// Los códigos identifican territorios. Las claves de provincia son locales a cada mapa.
function comparison(a,b) {
  const grupos=m=>groupUnits(units,m).filter(g=>g.key!=='pending')
  const antes=grupos(a),despues=grupos(b)
  const draft=units.some(([u])=>a.by[u]==='pending'||b.by[u]==='pending')
  const ida=new Map(),vuelta=new Map()
  const emparejar=(x,y)=>{ida.set(x.key,y);vuelta.set(y.key,x)}
  // Mismo conjunto, incluso si se cambió el nombre, color o la clave.
  const porClave=new Map(despues.map(g=>[g.key,g]))
  for(const x of antes){
    const y=porClave.get(b.by[x.rows[0][0]])
    if(y&&x.count===y.count&&x.rows.every(([u])=>b.by[u]===y.key))emparejar(x,y)
  }
  // Con límites distintos exigimos nombre compartido y territorio común, en ambos sentidos.
  // El validador exige nombres únicos normalizados dentro de cada mapa.
  const nombre=g=>norm(g.group.name)
  const porNombre=new Map(despues.map(g=>[nombre(g),g]))
  for(const x of antes){
    if(ida.has(x.key))continue
    const y=porNombre.get(nombre(x))
    if(y&&!vuelta.has(y.key)&&x.rows.some(([u])=>b.by[u]===y.key))emparejar(x,y)
  }
  const transfers=units.filter(([u])=>a.by[u]!=='pending'&&b.by[u]!=='pending'&&ida.get(a.by[u])?.key!==b.by[u])
    .sort((x,y)=>y[2]-x[2])
  const ids=codigosVista(transfers)
  function fila(x,y){
    const anterior=x?.group,actual=y?.group
    const renamed=!!(x&&y&&anterior.name!==actual.name)
    const recolored=!!(x&&y&&anterior.color.toLowerCase()!==actual.color.toLowerCase())
    const changed=!!(x?.rows.some(([u])=>ids.has(u))||y?.rows.some(([u])=>ids.has(u)))
    const from=x?.people??0,to=y?.people??0
    const origenes=y?groupUnits(y.rows,a):[]
    return {x,y,renamed,recolored,changed,id:y?.key||x.key,accion:y?'place:'+y.key:'place:antes-'+x.key,
      name:(actual||anterior).name,color:(actual||anterior).color,from,to,delta:to-from,
      origenes}
  }
  const rows=despues.map(y=>fila(vuelta.get(y.key),y))
  for(const x of antes)if(!ida.has(x.key))rows.push(fila(x,null))
  const changedRows=rows.filter(r=>r.changed||r.renamed||r.recolored)
    .sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta)||y.delta-x.delta||x.name.localeCompare(y.name,'es'))
  const edited=new Set(changedRows.filter(r=>r.renamed||r.recolored).map(r=>r.id))
  const affected=units.filter(([u])=>ids.has(u)||edited.has(b.by[u]))
  const total=despues.length,previo=antes.length
  const comunas=units.filter(([u])=>type(u)==='Comuna')
  const destinos=groupUnits(comunas,b)
  const caba=destinos.length===1&&porClave.get(destinos[0].key)?.count===comunas.length&&
    ['caba','ciudad autonoma de buenos aires'].includes(nombre(destinos[0]))
  return {rows,changedRows,draft,transfers,moved:transfers,affected,people:sum(transfers,2),destinos,
    total,previo,change:total-previo,caba,
    vigentes:changedRows.filter(r=>r.y)}
}
function escala365(r){
  if(r.draft)return 'Comparación parcial'
  if(r.change)return 'Argentina pasaría de '+fmt(r.previo)+' a '+cantidad4(r.total,'jurisdicción','jurisdicciones')
  if(r.moved.length===1){
    const [code,n]=r.moved[0],a=entry(pair.a).map,b=entry(pair.b).map
    const titulo=n+' pasaría '+de361(sujeto361(a.groups[a.by[code]].name))+' '+a361(sujeto361(b.groups[b.by[code]].name))
    if(titulo.length<=80)return titulo
  }
  if(!r.moved.length)return 'Los límites coinciden'
  return 'Cambiarían los límites de '+cantidad4(r.vigentes.filter(x=>x.changed).length,'jurisdicción','jurisdicciones')
}
function composicion365(r){
  const total=cantidad4(r.total,'jurisdicción','jurisdicciones')
  if(r.draft)return 'Se comparan solo los territorios asignados en ambos mapas.'
  const composicion=r.caba?cantidad4(r.total-1,'provincia')+' y CABA':total
  if(!r.caba)return r.destinos.length===1?'Las comunas de CABA quedarían en '+r.destinos[0].group.name+'.':
    'Las comunas de CABA se repartirían entre '+r.destinos.length+' jurisdicciones.'
  if(r.change)return composicion
  return 'Se mantienen '+total+(r.caba?' · '+composicion:'')
}


































































// El identificador provincial sólo tiene significado dentro de su propio mapa.
// Los códigos de partidos, departamentos y comunas son estables entre mapas.
function seleccion364(){
  if(comparing){
    const scenario=territory?.scenario||pair[side]
    const id=inspect?entry(scenario).map.by[inspect]:territory?.id
    return {scenario,id,unidad:inspect}
  }
  if(edit){
    const ocupado=selected.size||operacion314
    const id=ocupado?null:receipt?.destino||(alcanceMapa4==='provincia'?current:null)
    return {scenario:active.id,id,unidad:ocupado?null:destacada393?.unidad}
  }
  return {scenario:active.id,id:pais4()?null:current,unidad:detail}
}
function equivalente364(ref,objetivo){
  if(ref.unidad)return objetivo.map.by[ref.unidad]
  if(!ref.id||ref.id==='pending')return null
  const origen=entry(ref.scenario)?.map
  if(!origen)return null
  if(origen===objetivo.map)return ref.id
  const primera=units.find(([u])=>origen.by[u]===ref.id)
  if(!primera)return null
  const id=objetivo.map.by[primera[0]]
  return id!=='pending'&&units.every(([u])=>(origen.by[u]===ref.id)===(objetivo.map.by[u]===id))?id:null
}
function avisoPais364(ref){
  const origen=entry(ref.scenario)?.map
  const nombre=origen?.groups[ref.id]?.name
  if(!nombre)return 'Mostramos todo el país.'
  const destino=ref.scenario===active.id?original:state
  const partes=new Set(units.filter(([u])=>origen.by[u]===ref.id).map(([u])=>destino.by[u]))
  if(partes.size>1&&!partes.has('pending'))
    return 'El territorio de '+nombre+' abarca '+partes.size+' provincias en este mapa. Mostramos todo el país.'
  return 'Los límites de '+nombre+' cambiaron. Mostramos todo el país.'
}

// El borrador y las pilas de deshacer siguen en el editor. Sólo se aparta su vista.
let editor364=null
function guardarEditor364(){
  if(!edit)return
  editor364={mapa:active.id,cx,cy,z,paint,ciudad:destacada393,current,nivel:alcanceMapa4,scroll:rail.scrollTop}
}
function recuperarEditor364(){
  const v=editor364
  editor364=null
  if(!v||v.mapa!==active.id)return false
  // Si no hay una operación en curso, una búsqueda nueva tiene prioridad.
  if(!selected.size&&!operacion314&&destacada393&&destacada393!==v.ciudad)return false
  ;[cx,cy,z]=[v.cx,v.cy,v.z]
  current=draftDestination||(state.groups[v.current]?v.current:current)
  alcanceMapa4=v.nivel
  destacada393=v.ciudad
  detail=null
  paint=v.paint
  draw()
  view()
  rail.scrollTop=v.scroll
  window.scrollTo(0,0)
  return true
}
function compararSeleccion364(){
  const ref=seleccion364()
  guardarEditor364()
  enterComparison()
  const id=equivalente364(ref,active)
  if(id)selectTerritory('b',id)
  if(ref.unidad)inspectUnit(ref.unidad)
  window.scrollTo(0,0)
}
function explorarSeleccion364(ref,prev){
  const id=equivalente364(ref,active)
  const unidad=ref.unidad||null
  const mismo=prev&&!prev.edit&&id===prev.current&&unidad===prev.detail
  destacada393=unidad&&prev?.ciudad?.unidad===unidad?prev.ciudad:null
  detail=unidad
  alcanceMapa4=id?'provincia':'pais'
  if(id)current=id
  draw()
  if(mismo||(!id&&!ref.id&&prev?.nivel==='pais'&&!prev.edit))view()
  else if(unidad)focus([unidad],true)
  else if(id)focus(data(id).map(u=>u[0]))
  else fit()
  if(!id&&ref.id&&ref.id!=='pending'){
    rail.insertAdjacentHTML('afterbegin','<div class="pendiente312 aviso364" aria-live="polite">'+esc(avisoPais364(ref))+'</div>')
  }
  if(allowSave)save()
  window.scrollTo(0,0)
}

function enterComparison() {
  remember()
  previous = { cx, cy, z, edit, detail, current, ciudad:destacada393,nivel:alcanceMapa4 }
  // La comparación deja intacto el borrador del editor.
  comparing = true
  territory = null

  panelHidden = false
  host.classList.remove('mapsOnly')
  edit = false
  pair = initialPair()
  side = 'b'
  inspect = null
  draw()
  fit()
  $('.rail').scrollTop = 0
}
function exitComparison(toEdit,navegar=false) {
  const ref=seleccion364(),prev=previous
  comparing = false
  host.classList.remove('mapsOnly')
  edit = toEdit
  if (previous) {
    cx = previous.cx
    cy = previous.cy
    z = previous.z
    current = previous.current
    detail = toEdit ? null : previous.detail
  } else {
    z = 1
    cx = cy = 0
    detail = null
  }
  if (edit && draftDestination) current = draftDestination
  if (edit && current === 'pending')
    current = Object.keys(state.groups).find((k) => k !== 'pending') || current
  previous = null
  inspect = null
  $('.rail').scrollTop = 0
  if(navegar&&!edit)return explorarSeleccion364(ref,prev)
  if(navegar&&edit&&recuperarEditor364())return
  draw()
  view()
}
let draftPair
function showPairDialog() {
  draftPair = { ...pair }
  const picker = (k) =>
    '<label class="pick"><b>' +
    k.toUpperCase() +
    '</b><select aria-label="' +
    (k === 'a' ? 'Mapa de referencia' : 'Mapa a comparar') +
    '" data-side="' +
    k +
    '">' +
    [baseline, ...library]
      .map(
        (i) =>
          '<option value="' +
          i.id +
          '" ' +
          (i.id === pair[k] ? 'selected' : '') +
          '>' +
          esc(i.title) +
          (i.id === active.id ? ' (activo)' : '') +
          '</option>',
      )
      .join('') +
    '</select></label>'

  dialog(
    'comparison',
    'Cambiar comparación',
    '<div class="pair">' +
      picker('a') +
      sq('swap', 'swap', 'Invertir comparación') +
      picker('b') +
      '</div>' +
      btn('resetPair', 'reset', 'Usar original y rediseño activo', 'link resetPair') +
      '<div class="pairActions">' +
      btn('close', '', 'Cancelar', 'outline') +
      btn('applyPair', '', 'Aplicar', 'primary') +
      '</div>',
  )
  $('.pair select').focus({ preventScroll: true })
}
function editPair(which, id) {
  if (which === 'reset') draftPair = initialPair()
  else if (which === 'swap') draftPair = { a: draftPair.b, b: draftPair.a }
  else {
    const other = which === 'a' ? 'b' : 'a'
    if (draftPair[other] === id) draftPair[other] = draftPair[which]
    draftPair[which] = id
  }
  $('[data-side=a]').value = draftPair.a
  $('[data-side=b]').value = draftPair.b
}
function applyPair() {
  const next = draftPair
  close()
  if (pair.a === next.a && pair.b === next.b) return
  const invert = pair.a === next.b && pair.b === next.a
  pair = next
  if (territory && !Object.values(pair).includes(territory.scenario)) territory = null
  refreshPair(invert)
  $('.changePair').focus({ preventScroll: true })
}
function refreshPair(keepView = false) {
  $('.toast').textContent = ''
  side = 'b'
  inspect = null
  reportPanel()
  compareColors()
  if (!keepView) {
    if (territory) centerTerritory()
    else fit()
  }
}
function sideButtons() {
  const title = etiqueta315
  const regionLabel = territory ? ' · Territorio de ' + territory.group.name : ''
  svg.setAttribute('aria-label', 'Mapa de Argentina · ' + title(dual ? 'a' : side) + regionLabel)
  if (dual) twin.setAttribute('aria-label', 'Mapa de Argentina · ' + title('b') + regionLabel)
  const headings = dual ? ['a', 'b']
    .map((k) => {
      const badge = pair.a==='original'?'':'<span>' + k.toUpperCase() + '</span>'
      if (dual)
        return (
          '<div class="mapTitle">' +
          badge +
          '<b data-tooltip="' +
          esc(title(k)) +
          '">' +
          esc(title(k)) +
          '</b>'+(pair.a==='original'?'<small class="escenario363">'+esc(entry(pair[k]).title)+'</small>':'')+'</div>'
        )







    })
    .join('') : report.iguales371&&pair.a==='original'?'':lados371('mapSides',side,(k,rotulo,attrs)=>
      btn('side:'+k,'',rotulo,'',attrs),pair.a==='original'?null:title)
  $('.split').innerHTML =
    (dual?'<div class="mapSides">':'') +
    headings +
    (dual && panelHidden
      ? btn(
          'togglePanel',
          'panelOpen',
          'Mostrar panel',
          'restorePanel',
          'aria-expanded="false" aria-controls="comparison-panel"',
        )
      : '') +
    (dual?'</div>':'') +
    encuadre371('floating',btn('fit','fit','Ver país'),territory
      ? btn('centerTerritory','focus','Centrar')
      : report.affected.length?btn('changes','focus','Enfocar cambios'):'')








}
function delta(n) {
  return (
    '<span class="delta ' +
    (n > 0 ? 'positive' : n < 0 ? 'negative' : '') +
    '">' +
    (n < 0 ? '−' : n > 0 ? '+' : '') +
    fmt(Math.abs(n)) +
    '</span>'
  )
}



function reportPanel() {
  const a = entry(pair.a),
    b = entry(pair.b)
  report = comparison(a.map, b.map)
  if (territory) territory = territoryFor(territory.scenario, territory.id)
  if (territory) {
    report.transfers = report.transfers.filter(([code]) => territory.ids.has(code))
    report.affected = report.transfers
  }
  const iguales=particionIgual315(a.map,b.map)
  report.iguales371=iguales

  $('.rail').innerHTML =
    '<div class="report"><div class="compareSetup"><div class="between reportTitle"><h2>' +
    (territory ? 'Detalle provincial' : 'Resumen nacional') +
    '</h2>' +
    btn(
      'togglePanel',
      'panelClose',
      'Ocultar',
      'hidePanel',
      'aria-label="Ocultar panel" aria-expanded="true" aria-controls="comparison-panel" data-tooltip="Ocultar panel"',
    ) +
    '</div>' +
    (readonly || enInicio()
      ? ''
      : btn('changePair', 'swap', 'Cambiar comparación', 'link changePair', 'aria-haspopup="dialog"')) +



    '</div><div class="reportInfo">' +
    draftHint(a, true) +
    draftHint(b, a.id !== 'original') +
    (!readonly && selected.size
      ? '<div class="hint">Se comparan los cambios confirmados. Tu selección sigue en Rediseñar.</div>'
      : '') +
    (territory
      ? territoryPanel()
      : iguales ? sinCambios315(a)
      : resumen365()+'<div class="reportBody"></div>') +












    '</div></div>'
  if (!territory&&!iguales) renderBreakdown()
  sideButtons()
}
function resumen365(){
  const r=report
  const cantidad=r.moved.length
  const texto=cantidad?territorios361(r.moved)+(cantidad===1?' cambiaría':' cambiarían')+' de jurisdicción.':
    'Sin cambios de jurisdicción en los territorios asignados.'
  return '<section class="escala365"><h3>'+esc(escala365(r))+'</h3><p>'+esc(composicion365(r))+'</p>'+
    '<p class="conteo365">'+esc(texto)+'</p></section>'
}
function guia365(){
  if(!report.moved.length)return ''
  const lado=pair.a==='original'?'«Antes»':'el mapa A'
  return '<p class="guia365">Elegí una provincia en '+lado+' para ver cómo se repartió.</p>'
}
function accesoOrigen365(t,p){
  if(t.source!=='b')return ''
  const lado=pair.a==='original'?'Antes':'el mapa A'
  return btn('place:antes-'+p.key,'','Ver '+esc(p.group.name)+' en '+lado+ic('right'),'link origen365')
}
function detalle365(r,draft){
  if(draft)return territorios361(r.y.rows)
  if(!r.x){
    const unidades=territorios361(r.y.rows)
    const nombres=r.origenes.map(g=>g.group.name)
    if(nombres.length===1)return unidades+' '+de361(sujeto361(nombres[0]))
    if(nombres.length<=3){
      const texto=unidades+' de '+lista361(nombres)
      if(texto.length<=65)return texto
    }
    const tipo=r.y.rows.some(([u])=>type(u)==='Comuna')?'jurisdicciones':'provincias'
    return unidades+' de '+nombres.length+' '+tipo
  }
  if(!r.changed)return r.renamed?'Antes '+r.x.group.name:'Cambio de color'
  return fmt(r.from)+' → '+fmt(r.to)+' hab.'
}
function fila365(r){
  const detalle=detalle365(r,report.draft)
  const valor=r.x&&r.changed&&!report.draft?delta(r.delta):'<strong>'+fmt(r.to)+' hab.</strong>'
  return btn(r.accion,'','<span class="nombre365">'+dot(r.color)+'<b>'+esc(r.name)+'</b></span>'+
    valor+'<small>'+esc(detalle)+'</small>'+ic('right'),'impact fila365')
}
function renderBreakdown(){
  $('.reportBody').innerHTML=breakdownSection()+
    '<p class="minor fuente365">Población según el Censo 2022</p>'
}


function breakdownSection(){
  const kind='provinces'
  const rows=report.vigentes
  const title='Cambios por provincia'
  const limit=5,row=fila365


























  const remaining = rows.length - limit
  const id = 'extra-' + kind
  return (
    '<section class="breakdownSection"><div class="between sub"><h3>' +
    title+'</h3></div>'+guia365()+





    (rows.length
      ? rows.slice(0, limit).map(row).join('')
      : report.draft
        ? '<p class="minor">Todavía no hay cambios en las unidades asignadas.</p>'
        : '<p class="minor">Los límites coinciden. Para ver cambios, elegí otro mapa o mové territorios en Rediseñar.</p>') +
    (remaining > 0
      ? '<div id="' +
        id +
        '" hidden>' +
        rows.slice(limit).map(row).join('') +
        '</div>' +
        btn(
          'toggleList:' + kind,
          '',
          'Mostrar ' + fmt(remaining) + ' más',
          'wide link listToggle',
          'aria-expanded="false" aria-controls="' +
            id +
            '" aria-label="Mostrar ' +
            fmt(remaining) +
            ' más · ' +
            title +
            '"',
        )
      : '') +
    '</section>'
  )
}
function toggleList(kind) {
  const extra = $('#extra-' + kind)
  const button = extra.nextElementSibling
  const expand = extra.hidden
  const label = expand ? 'Mostrar menos' : 'Mostrar ' + fmt(extra.childElementCount) + ' más'
  button.textContent = label
  button.setAttribute('aria-expanded', String(expand))
  button.setAttribute('aria-label', label + ' · ' + extra.parentElement.querySelector('h3').textContent)
  extra.hidden = !expand
  const target = expand ? extra.firstElementChild : button
  target.focus({ preventScroll: true })
  // Mostrar varias filas nuevas sin desplazar el foco de la primera ni mover los mapas.
  const reveal = expand ? extra.children[Math.min(3, extra.childElementCount - 1)] : button
  reveal.scrollIntoView({ block: 'nearest' })
  if (expand) target.scrollIntoView({ block: 'nearest' })
}





































































































































































































function showRegion(k) {
  if(k.startsWith('antes-'))return selectTerritory('a',k.slice(6))
  const source = Object.values(entry(pair.b).map.by).includes(k) ? 'b' : 'a'
  selectTerritory(source, k)
}
// Solo las filas del panel y su lista ampliada abren la ficha de una unidad.
let beforeInspection
function inspectUnit(id) {
  close()
  beforeInspection = { cx, cy, z, compareFrame, scrollTop: rail.scrollTop }
  inspect = id
  focus([id], true)
  compareColors()
  rail.scrollTop = 0
  if (host.clientWidth <= 670) $('.map').scrollIntoView({ block: 'nearest' })
  $('.unitSheet button').focus({ preventScroll: true })
}
function backToBreakdown() {
  const row = rail.querySelector('[data-do="inspect:' + inspect + '"]')
  inspect = null
  ;({ cx, cy, z, compareFrame } = beforeInspection)
  view()
  compareColors()
  rail.scrollTop = beforeInspection.scrollTop
  if (row) row.focus({ preventScroll: true })
}
function renderUnitDetail() {
  const info = $('.reportInfo')
  const sheet = info.querySelector('.unitSheet')
  if (!inspect) {
    sheet?.remove()
    return
  }
  if (sheet?.dataset.code === inspect) return
  sheet?.remove()
  const { people, area, density } = stats([unit[inspect]])
  const assignments = ['a', 'b']
    .map((k) => {
      const { map, title } = entry(pair[k])
      const province = map.groups[map.by[inspect]]
      return `<div class="unitSide"><div class="minor">${esc(etiqueta315(k))}</div>
        <strong>${dot(province.color)}${esc(province.name)}</strong></div>`
    })
    .join('')
  const back = territory ? 'Volver a ' + territory.group.name : 'Volver a la comparación'
  info.insertAdjacentHTML(
    'afterbegin',
    `<section class="unitSheet" data-code="${inspect}">
    ${btn('backToBreakdown', 'left', esc(back), 'link')}
    <div class="minor">${type(inspect)} · Censo 2022</div>
    <h2>${esc(unit[inspect][1])}</h2>
    <dl><dt>Población</dt><dd>${fmt(people)} hab.</dd>
    <dt>Superficie</dt><dd>${fmt(area, 1)} km²</dd>
    <dt>Densidad</dt><dd>${density === null ? '—' : fmt(density, 1) + ' hab./km²'}</dd></dl>
    ${assignments}</section>`,
  )
}
function focusChanges() {
  inspect = null
  const ids = report.affected.map((u) => u[0])
  if (ids.length) focus(ids)
  else fit()
  compareColors()
}
function eachMap(render) {
  render(svg, dual ? 'a' : side, paths)
  if (dual) render(twin, 'b', twinPaths)
}















function compareColors() {
  clearProvinceHover()
  renderUnitDetail()


  eachMap((surface, key, elements) => {
    const map = entry(pair[key]).map
    let line = '',
      border = '',
      reference = ''

    for (const [i, j, d] of front) {
      if (territory) {
        const inside = territory.ids.has(i)
        if (inside !== territory.ids.has(j)) {
          border += d
          continue
        }
        if (!inside) continue
      }
      if (showOriginal && i.slice(0, 2) !== j.slice(0, 2) && map.by[j]) reference += d
      if(map.by[i]!==map.by[j]&&map.by[j])line+=d

    }
    for (const [id] of units) {
      const el=elements[id]

      el.dataset.province = map.by[id]
      el.setAttribute('fill', map.groups[map.by[id]].color)
      el.classList.toggle('insideArea', !!territory?.ids.has(id))

      el.classList.toggle('mutedArea', !!territory && !territory.ids.has(id))
      el.classList.remove('interior4')

    }
    surface.querySelector('.picked').innerHTML = ''
    surface.querySelector('.over').innerHTML =
      (territory?bordeInterno641(line):limite641(line)) + limite641(border,true) +




      (reference ? outline(reference, '#182942', 2, 'stroke-dasharray="4 4"') : '') +

      (inspect ? outline(unit[inspect][4], '#153267', 3) : '')
  })
  compareLabels()
}
function compareLabels() {
  if (!report || !scale) return
  eachMap(labelsForMap)
}
// Ampliar una zona pequeña en el Atlántico sin tapar el territorio ni las islas.
function inset(map, key, b, x, y, radius, space) {
  if (!dual || z !== 1 || cx || cy || W < 260 || report.affected.length > 12) return ''
  const [mx, my] = pos([4300, 7200])
  const r = Math.min(44, 3400 * scale, W - mx - 12)
  if (r < 28 || y > my - r - 40 || x < W / 2) return ''
  const factor = (r * 1.46) / Math.max(1, b.w, b.h)
  const ids = report.affected.map(([id]) => id)
  const regions = new Set(ids.map((id) => map.by[id]))
  const name = regions.size === 1 ? map.groups[map.by[ids[0]]].name : ''
  const caption =
    provinceLabels && name && name.length * 3.6 < W - mx - 5 && name.length * 3.6 < mx - W / 2
      ? `<text class="insetName" text-anchor="middle" x="${mx}" y="${my + r + 17}">${esc(name)}</text>`
      : ''
  space.reserve(mx, my, r * 2, r * 2)
  if (caption) space.reserve(mx, my + r + 13, measure(name), 16)
  const shapes = ids
    .map(
      (id) =>
        `<path class="insetUnit" data-inset="${id}" d="${unit[id][4]}" fill="${map.groups[map.by[id]].color}"/>`,
    )
    .join('')
  const edge = Math.min(W - 8, Math.max(x + radius, mx + r * 0.92))
  return `<path class="insetLine" d="M${x + radius} ${y} L${edge} ${y} L${mx} ${my}"/>
    <g class="zoomTarget" ${regions.size === 1 ? 'data-inset="' + ids[0] + '"' : ''}><circle class="insetDisc" cx="${mx}" cy="${my}" r="${r}"/>
    <clipPath id="lens-${key}"><circle cx="${mx}" cy="${my}" r="${r - 1}"/></clipPath>
    <g clip-path="url(#lens-${key})"><g transform="translate(${mx} ${my}) scale(${factor}) translate(${-b.x} ${-b.y})">${shapes}</g></g>${caption}</g>`
}
function labelsForMap(surface, key) {
  const map = entry(pair[key]).map,
    space = labelSpace(surface)
  let html = ''
  const point = (id) => {
    const b = frameBox(id)
    for (const [x, y] of [
      [0.5, 0.5],
      [0.4, 0.6],
      [0.6, 0.45],
      [0.35, 0.4],
      [0.65, 0.6],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.45, 0.75],
    ]) {
      const p = new DOMPoint(b.x + b.width * x, b.y + b.height * y)
      if (paths[id].isPointInFill(p)) return pos([p.x, p.y])
    }
    return pos([b.x + b.width / 2, b.y + b.height / 2])
  }
  const mark = (name, x, y, cls = '', w = name.length * 6.5 + 10) => {
    const h = cls === 'mainName' ? 18 : 16
    w = Math.max(w, measure(name, h - 4, cls === 'mainName' ? 750 : 500) + 4)
    if (!space.free(x, y - 4, w, h)) return false
    html +=
      '<text text-anchor="middle" class="' +
      cls +
      '" x="' +
      x +
      '" y="' +
      y +
      '">' +
      esc(name) +
      '</text>'
    space.reserve(x, y - 4, w, h)
    return true
  }
  // Cuando las unidades quedan muy pequeñas, señalar su ubicación en las dos vistas.
  if (report.affected.length && !territory) {
    const b = bounds(
      report.affected.map((u) => u[0]),
      true,
    )
    const size = Math.max(b.w, b.h) * scale
    if (size < 32) {
      const [x, y] = pos([b.x, b.y])
      const radius = Math.max(10, size * 0.65 + 4)
      space.reserve(x, y, radius * 2, radius * 2)
      html +=
        `<circle class="locatorHalo" cx="${x}" cy="${y}" r="${radius}"/>
      <circle class="locatorRing" cx="${x}" cy="${y}" r="${radius}"/>` +
        inset(map, key, b, x, y, radius, space)
    }
  }
  html += rotulos393(space)
  if (provinceLabels || unitLabels) {
    const groups = territory ? territory.labels[key] : groupUnits(units, map)
    const skip = new Set()
    if (inspect) mark(unit[inspect][1], ...point(inspect), 'mainName')
    html += provinceNames(space, groups, territory?.source===key?territory.id:null, skip)
    // La vista inicial prioriza provincias. Los nombres locales aparecen al ampliar.
    const radio=territory?bounds([...territory.ids],true):null
    const detalle=radio&&Math.max(radio.w*scale/Math.max(1,W-64),radio.h*scale/Math.max(1,H-margen363()))>1.22
    if (unitLabels && (territory?detalle:z>3)) {
      if(!territory)for(const [id,n] of report.moved){
        if(id===inspect)continue
        const [x,y]=point(id)
        if(boxes[id].width*scale>20&&!mark(n,x,y,'mainName',n.length*7.5+12)&&report.affected.length<7)
          mark(n,x,y-27,'mainName',n.length*7.5+12)
      }
      for (const [id, n] of units)
        if (
          id!==inspect && (!territory || territory.ids.has(id)) &&
          boxes[id].width * scale > n.length * 7 + 22 &&
          boxes[id].height * scale > 36
        )
          mark(n, ...point(id), 'contextName')
      if (z > 30 && report.affected.some((u) => u[0] === '06441')) {
        const [x, y] = point('06441')
        mark('Río de la Plata', x + scale * 165, y - scale * 282, 'riverName', 125)
      }
    }
  }
  surface.querySelector('.labels').innerHTML = html
}

  let sharing
function fileName(title, ext = 'json') {
  return safeTitle(title).replace(/[^\p{L}\p{N}-]+/gu, '-') + '-ReArgentina.' + ext
}

function downloadFile(blob, ext, title = active.title) {
  const a = document.createElement('a')
  a.download = fileName(title, ext)
  a.href = URL.createObjectURL(blob)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 6000)
}
async function copyUrl(q){
  const vigente=iniciarEnvio53(q)
  const field=q.caja.querySelector('.urlField')
  const url=field.value
  try{
    await navigator.clipboard.writeText(url)
  }catch{
    if(!vigente())return
    field.closest('.mas367').open=true
    field.closest('details').open=true
    field.focus()
    field.select()
    let copiado=false
    try{copiado=document.execCommand('copy')}catch{}
    if(!copiado)return error('Enlace seleccionado. Usá la opción Copiar de tu dispositivo.')
  }
  medir42('compartir','enlace')
  if(!vigente())return
  const b=q.caja.querySelector('.copyUrl')
  b.classList.add('copiado')
  b.textContent='Enlace copiado'
  invitar53(q,true)
}
function shareAs(method) {
  close()
  if (method === 'json') {
    const data = JSON.parse(model.write(sharing.map, sharing.focus))
    downloadFile(
      new Blob([JSON.stringify({ ...data, title: sharing.title, modelo:modeloDe4(sharing) })], { type: 'application/json' }),
      'json',
      sharing.title,
    )
  }
}
function historyReplace() {
  window.history.replaceState(null, '', location.href.split('#')[0])
}

function ejemplos38(base, modelo) {
  function armar(focus, title, color, origenes, unidades) {
    const inicial = base()
    inicial.groups[focus] = {name:title, color}
    const ids = unidades || Object.keys(inicial.by).filter(id=>origenes.includes(inicial.by[id]))
    const {out} = modelo.transfer(inicial,ids,focus)
    return {title, focus, map:out, ids, origenes}
  }
  const casos = [{"id":"cuyo","destino":"n3","nombre":"Cuyo","color":"#ae93e2","provincias":["50","70","74"],"modelo":"fixed"},{"id":"mesopotamia","destino":"n2","nombre":"Mesopotamia","color":"#50b5b0","provincias":["30","18","54"],"modelo":"fixed"},{"id":"conurbano","destino":"n1","nombre":"Conurbano","color":"#f2bd5b","provincias":["06"],"unidades":["06028","06035","06091","06260","06270","06274","06371","06408","06410","06412","06427","06434","06490","06515","06539","06560","06568","06658","06749","06756","06760","06805","06840","06861"],"modelo":"fixed"},{"id":"patagonia","destino":"n50","nombre":"Patagonia","color":"#459f96","provincias":["58","62","26","78","94"],"modelo":"fixed"},{"id":"noa","destino":"n51","nombre":"NOA","color":"#459f96","provincias":["38","66","90","10","46","86"],"modelo":"fixed"},{"id":"nea","destino":"n52","nombre":"NEA","color":"#459f96","provincias":["34","22","18","54"],"modelo":"fixed"},{"id":"region-pampeana","destino":"n53","nombre":"Región Pampeana","color":"#459f96","provincias":["06","14","30","42","82"],"modelo":"fixed"},{"id":"litoral","destino":"n54","nombre":"Litoral","color":"#459f96","provincias":["34","22","54","18","30","82"],"modelo":"fixed"},{"id":"region-centro","destino":"n55","nombre":"Región Centro","color":"#459f96","provincias":["14","82","30"],"modelo":"fixed"},{"id":"buenos-aires","destino":"n102","nombre":"Sur bonaerense","color":"#f2bd5b","provincias":["06"],"unidades":["06056","06182","06602","06819","06875"],"modelo":"fixed"},{"id":"caba","destino":"n122","nombre":"Sur porteño","color":"#f2bd5b","provincias":["02"],"unidades":["02028","02056","02063"],"modelo":"fixed"},{"id":"catamarca","destino":"n103","nombre":"Oeste catamarqueño","color":"#f2bd5b","provincias":["10"],"unidades":["10028","10035","10105"],"modelo":"fixed"},{"id":"chaco","destino":"n106","nombre":"Noroeste chaqueño","color":"#f2bd5b","provincias":["22"],"unidades":["22007","22063"],"modelo":"fixed"},{"id":"chubut","destino":"n107","nombre":"Costa de Chubut","color":"#f2bd5b","provincias":["26"],"unidades":["26007","26021","26028","26077"],"modelo":"fixed"},{"id":"cordoba","destino":"n104","nombre":"Sur cordobés","color":"#f2bd5b","provincias":["14"],"unidades":["14035","14084","14098"],"modelo":"fixed"},{"id":"corrientes","destino":"n105","nombre":"Costa del Uruguay","color":"#f2bd5b","provincias":["18"],"unidades":["18056","18112","18119","18147","18168"],"modelo":"fixed"},{"id":"entre-rios","destino":"n108","nombre":"Costa oriental","color":"#f2bd5b","provincias":["30"],"unidades":["30008","30015","30028","30056","30098"],"modelo":"fixed"},{"id":"formosa","destino":"n109","nombre":"Oeste formoseño","color":"#f2bd5b","provincias":["34"],"unidades":["34007","34028","34063"],"modelo":"fixed"},{"id":"jujuy","destino":"n110","nombre":"Puna jujeña","color":"#f2bd5b","provincias":["38"],"unidades":["38007","38049","38077","38084","38112"],"modelo":"fixed"},{"id":"la-pampa","destino":"n111","nombre":"Oeste pampeano","color":"#f2bd5b","provincias":["42"],"unidades":["42049","42063","42112"],"modelo":"fixed"},{"id":"la-rioja","destino":"n112","nombre":"Oeste riojano","color":"#f2bd5b","provincias":["46"],"unidades":["46028","46077","46098"],"modelo":"fixed"},{"id":"mendoza","destino":"n4","nombre":"Sur de Mendoza","color":"#f2bd5b","provincias":["50"],"unidades":["50105","50014","50077"],"modelo":"fixed"},{"id":"misiones","destino":"n100","nombre":"Norte misionero","color":"#f2bd5b","provincias":["54"],"unidades":["54063","54042","54049"],"modelo":"fixed"},{"id":"neuquen","destino":"n113","nombre":"Sur neuquino","color":"#f2bd5b","provincias":["58"],"unidades":["58028","58049","58056","58070"],"modelo":"fixed"},{"id":"rio-negro","destino":"n114","nombre":"Oeste rionegrino","color":"#f2bd5b","provincias":["62"],"unidades":["62021","62056","62070"],"modelo":"fixed"},{"id":"salta","destino":"n101","nombre":"Norte salteño","color":"#f2bd5b","provincias":["66"],"unidades":["66056","66070","66126","66133","66161"],"modelo":"fixed"},{"id":"san-juan","destino":"n115","nombre":"Norte sanjuanino","color":"#f2bd5b","provincias":["70"],"unidades":["70049","70056"],"modelo":"fixed"},{"id":"san-luis","destino":"n116","nombre":"Sur puntano","color":"#f2bd5b","provincias":["74"],"unidades":["74035","74042"],"modelo":"fixed"},{"id":"santa-cruz","destino":"n117","nombre":"Norte santacruceño","color":"#f2bd5b","provincias":["78"],"unidades":["78014","78035"],"modelo":"fixed"},{"id":"santa-fe","destino":"n118","nombre":"Sur santafesino","color":"#f2bd5b","provincias":["82"],"unidades":["82014","82028","82042","82084","82119"],"modelo":"fixed"},{"id":"santiago-del-estero","destino":"n119","nombre":"Norte santiagueño","color":"#f2bd5b","provincias":["86"],"unidades":["86014","86056","86133"],"modelo":"fixed"},{"id":"tierra-del-fuego","destino":"n121","nombre":"Río Grande","color":"#f2bd5b","provincias":["94"],"unidades":["94008"],"modelo":"fixed"},{"id":"tucuman","destino":"n120","nombre":"Sur tucumano","color":"#f2bd5b","provincias":["90"],"unidades":["90021","90035","90042","90049","90077"],"modelo":"fixed"},{"id":"amba","destino":"n200","nombre":"AMBA","color":"#f2bd5b","provincias":["06","02"],"unidades":["06028","06035","06091","06260","06270","06274","06371","06408","06410","06412","06427","06434","06490","06515","06539","06560","06568","06658","06749","06756","06760","06805","06840","06861","06098","06119","06126","06134","06245","06252","06266","06329","06364","06441","06497","06525","06638","06648","06778","06882","02007","02014","02021","02028","02035","02042","02049","02056","02063","02070","02077","02084","02091","02098","02105"],"modelo":"fixed"},{"id":"gran-cordoba","destino":"n201","nombre":"Gran Córdoba","color":"#f2bd5b","provincias":["14"],"unidades":["14014","14021"],"modelo":"fixed"},{"id":"gran-mendoza","destino":"n202","nombre":"Gran Mendoza","color":"#f2bd5b","provincias":["50"],"unidades":["50007","50021","50028","50049","50063","50070"],"modelo":"fixed"},{"id":"gran-rosario","destino":"n203","nombre":"Gran Rosario","color":"#f2bd5b","provincias":["82"],"unidades":["82084","82119"],"modelo":"fixed"}]
  const ejemplos={}
  for(const c of casos){
    let ejemplo
    Object.defineProperty(ejemplos,c.id,{enumerable:true,get(){
      return ejemplo??={...armar(c.destino,c.nombre,c.color,c.provincias,c.unidades),modelo:c.modelo,id:c.id}
    }})
  }
  return ejemplos
}
if (typeof module !== 'undefined') module.exports = ejemplos38

let bienvenida = enInicio() && !invalidLink

// En esta pestaña sólo se aprende el icono después de abrir una propuesta.
const claveEjemplos = key + '-ejemplos'
let ejemploVisto = false
try { ejemploVisto = sessionStorage.getItem(claveEjemplos)==='1' } catch {}
function recordarEjemplo() {
  ejemploVisto = true
  try { sessionStorage.setItem(claveEjemplos,'1') } catch {}
}
function accesoEjemplos() {
  const compacto = ejemploVisto
  // La cabecera se vuelve a construir al editar. Evitar que la etiqueta
  // reaparezca con cada cambio o con cada actualización de la selección.
  const recoger = compacto && $('.tools .acceso38:not(.breve312)')
  return btn('abrirEjemplos','territory','<span>Ejemplos</span>',
    'outline acceso38' + (compacto?' breve312':'') + (recoger?' recoger312':''),
    'aria-label="Ejemplos" title="Ejemplos" aria-haspopup="dialog"')
}
function actualizarLogo() {
  const logo = $('.brand')
  logo.title = enInicio() ? 'Volver a la bienvenida' : 'Explorar ' + active.title
  logo.setAttribute('aria-label','ReArgentina · '+logo.title)
}
function usarLogo() {
  // Explorar ya conserva la selección, su destino y las pilas de deshacer.
  // Abrir otro mapa con openItem borraría ese contexto.
  if (enInicio()) volverAlInicio()
  else {
    activate('explore')
    window.scrollTo(0,0)
    $('.rail').scrollTop=0
  }
}
function botonPropio(){
  return btn('misMapas316','folder','<span>Mis mapas</span>','biblioteca316','aria-label="Mis mapas" title="Mis mapas" aria-haspopup="dialog"')+
    btn('menuMapa','','<span>'+esc(active.title)+'</span>'+ic('down'),
    'project-btn','aria-haspopup="dialog" aria-label="Menú del mapa '+esc(active.title)+'"')
}
function menuMapa(){
  dialog('menuMapa',active.title,
    '<div class="opciones312">'+
      btn('renameItem:'+active.id,'pen','Renombrar')+
      btn('duplicate:'+active.id,'copy','Duplicar')+
      btn('activeJson','save','Descargar archivo editable')+
      btn('reset','reset','Restablecer mapa original')+
      btn('blank','blank','Vaciar este mapa')+
      btn('inicio310','left','Volver a Argentina actual')+




    '</div>')
  $('.veil').style.setProperty('--inicioMenu', $('.project-btn').getBoundingClientRect().left+'px')
  $('.opciones312 button').focus({preventScroll:true})
}
function estadoPendiente(){
  if (!selected.size || readonly || enInicio()) return ''
  return '<div role="status" class="pendiente312">'+ic('pen')+
    cantidad4(selected.size,'territorio seleccionado','territorios seleccionados')+
    ' en Rediseñar</div>'
}
function accionesCabecera(action) {
  if(action==='logo312') usarLogo()
  else if(action==='misMapas316'&&!readonly)showLibrary()
  else if(action==='menuMapa' && !enInicio() && !readonly) menuMapa()
  else return false
  return true
}

function cerrarInicio() {
  if (!bienvenida) return
  bienvenida = false
  $('.intro38')?.remove()
  if (enInicio()) $('.tools').innerHTML = accionesMapa()
}
function inicio() {
  if (!bienvenida || readonly || edit || comparing) return ''
  const acceso = (id,titulo,detalle) => btn('ejemplo:'+id,'',
    silueta38(muestras38[id])+'<span>'+titulo+'<small>'+detalle+'</small></span>'+ic('right'),'probar39')
  return '<section class="intro38" aria-label="Primeros pasos">'+relieve+
    sq('omitirInicio','x','Cerrar bienvenida')+
    '<h2>¿Y si Argentina tuviera otras provincias?</h2>'+
    '<p>Elegí un ejemplo o creá tu mapa para ver cómo cambiaría el Congreso.</p>'+
    '<div class="opciones39">'+
    acceso("conurbano","Separar el Conurbano","24 partidos de Buenos Aires")+
    acceso("mesopotamia","Unir la Mesopotamia","Entre Ríos, Corrientes y Misiones")+
    btn('crearMapa','pen','Crear mi mapa','propio39')+'</div></section>'
}


const muestras38 = ejemplos38(base,model)
function silueta38(ej) {
  const {x,y,w,h} = bounds(ej.ids)
  const d = ej.ids.map(id=>unit[id][4]).join(' ')
  const color = ej.map.groups[ej.focus].color
  return '<svg class="silueta38" aria-hidden="true" viewBox="'+[x-w/2,y-h/2,w,h].join(' ')+
    '"><path fill="'+color+'" stroke="'+color+'" stroke-width="'+Math.max(w,h)/120+'" d="'+d+'"/></svg>'
}
function verEjemplos() {
  function tarjeta(id, tipo, titulo, bajada) {
    return btn('ejemplo:'+id,'',silueta38(muestras38[id])+'<span><b>'+tipo+'</b>'+
      titulo+'<small>'+bajada+'</small></span>'+ic('right'),'ejemplo38')
  }
  dialog('ejemplos','Probar un ejemplo',
    '<p>Explorá un mapa sin cambiar el tuyo. Para editarlo, creá una copia.</p>' +
    tarjeta("conurbano","Nueva provincia","Separar el Conurbano","¿Qué cambiaría si el Conurbano fuera una provincia?") +
    tarjeta("mesopotamia","Fusión de provincias","Unir la Mesopotamia","¿Y si la Mesopotamia fuera una sola provincia?") +
    "<p style=\"margin:18px 0 0\">Cifras y fuentes · <a href=\"conurbano/\" target=\"_blank\" rel=\"noopener\">Conurbano</a> · <a href=\"mesopotamia/\" target=\"_blank\" rel=\"noopener\">Mesopotamia</a> · <a href=\"catalogo/\" target=\"_blank\" rel=\"noopener\">Ver todos los mapas</a></p>")
}
// 3.10.1 · Una vista temporal nunca forma parte de la biblioteca.
function proyectoInicio() {
  return btn('library','folder','<span>Mis mapas</span>','project-btn','aria-label="Mis mapas" aria-haspopup="dialog"')
}
function accionesMapa() {
  if (readonly) return accesoCompartir4() +
    btn('backPreview','','Inicio','outline','title="Volver al inicio"') +
    btn('copyView','copy','Editar una copia','primary')
  if (enInicio()) return accesoEjemplos() + accesoCompartir4() +
    (bienvenida ? '' : btn('crearMapa','pen','Crear mi mapa','primary'))
  return accesoEjemplos() + btn('share','share','<span>Compartir</span>','primary','aria-label="Compartir"')
}

function limpiarVisita() {
  if (elecciones.abierta) elecciones.salir()
  cerrarFicha4()
  if (!embedded && !habilitado316 && enlace61(location.hash)) {
    try { historyReplace() } catch {}
  }
  readonly = false
  llegada4 = otro4 = null
  comparing = panelHidden = false
  compareFrame = null
  host.classList.remove('mapsOnly')
  $('.search input').value = ''
  closeMenus()
}
function volverAlInicio() {
  limpiarVisita()
  bienvenida = true
  openItem(argentinaActual(),false)
  if (library.length) guardarBiblioteca()
  window.scrollTo(0,0)
}

// Fijar la vista antes de cerrar Elecciones o Comparar. Los enlaces de
// dos propuestas conservan también la referencia como copia independiente.
function empezarEdicion(desdeCero=false) {
  const fuente = desdeCero ? argentinaActual() : active
  const vista = !desdeCero && elecciones.abierta ? elecciones.contexto() : null
  const comparacion = !desdeCero && !vista && comparing ? comparacion4() : null
  const ref = comparacion?.otro
  const ciudad = desdeCero || vista || comparing ? null : destacada393
  const camara = desdeCero ? [0,0,1] : [cx,cy,z]
  // La barra de edición modifica la escala de base del lienzo en celular.
  const escalaPrevia = vista?.section==='pres'
    ? Number($('.elec .e-map')?.dataset.scale) : scale
  const ref364=vista?{scenario:(vista.original||vista.section==='pres'&&vista.compare&&vista.origen641==='a')?'original':active.id,
    id:vista.section==='congress'?vista.row:vista.group,unidad:vista.local}:seleccion364()
  const seleccionInicial=!desdeCero&&equivalente364(ref364,fuente)
  let destino = seleccionInicial || (desdeCero ? fuente.focus : current)
  if (vista) {
    if (vista.section==='pres') {
      camara.splice(0,3,vista.x,vista.y,vista.zoom)
    }
  }
  const map = structuredClone(fuente.map)
  if (!map.groups[destino] || destino==='pending')
    destino = Object.keys(map.groups).find(k=>k!=='pending') || 'pending'
  const nombre = readonly && !desdeCero ? fuente.title+' · Copia' : 'Mi Argentina'
  limpiarVisita()
  bienvenida = false
  if (ref && ref!==baseline && ref!==fuente)
    library.unshift({ ...structuredClone(ref), id:randomKey(), title:uniqueTitle(ref.title+' · Copia') })
  const item = {id:randomKey(), title:uniqueTitle(nombre), map, focus:destino,
    modelo:vista?.model || modeloDe4(fuente)}
  library.unshift(item)
  openItem(item,false)
  edit = true
  alcanceMapa4 = seleccionInicial ? 'provincia' : 'pais'
  destacada393 = ciudad
  ;[cx,cy,z] = camara
  draw()
  view()
  if (camara[2]>1 && escalaPrevia>0 && S>0 && vista?.section!=='congress') {
    z = Math.min(430,Math.max(1,escalaPrevia/S))
    view()
  }
  if (vista && (vista.section==='congress' || vista.zoom<=1) && seleccionInicial)
    focus(data(current).map(u=>u[0]))
  save()
  window.scrollTo(0,0)
}

function probarEjemplo(ej) {
  guard(()=>{
    remember()
    cerrarInicio()
    limpiarVisita()
    readonly = true
    const {title,focus:destino,map} = ej
    recordarEjemplo()
    openItem({id:randomKey(),title,focus:destino,map:structuredClone(map),
      ejemplo38:true,nivel4:'provincia',modelo:ej.modelo},false)
    medir42('abrir_ejemplo', ej.id)
    window.scrollTo(0,0)
    const ficha=$('.principal313')
    if(ficha){
      ficha.tabIndex=-1
      ficha.setAttribute('aria-label',title)
      ficha.focus({preventScroll:true})
    }
  },true)
}

function abrirCongreso313(id){
  elecciones.abrir({section:'congress',chamber:'districts',model:modeloDe4(active),
    group:id,row:id,pinned:id,local:'',original:false,compare:true,mapSide:'b',layer:'win'})
}

// Sólo sumar bancas previas si las jurisdicciones de origen pasaron completas.
// Una fracción de Buenos Aires no tenía diputados propios antes de separarse.
function alcance313(pais,ar){
  if(pais){
    const cambios=units.filter(([id])=>state.by[id]!==original.by[id])
    const total=new Set(Object.values(state.by).filter(k=>k!=='pending')).size
    return {origenes:Object.keys(original.groups),completo:true,
      texto:cantidad4(total,'jurisdicción','jurisdicciones')+' · '+
        (cambios.length?cantidad4(cambios.length,'territorio modificado','territorios modificados'):units.length+' unidades territoriales')}
  }
  const origenes=[...new Set(ar.map(([id])=>original.by[id]))]
  const completo=origenes.length>0&&units.every(([id])=>!origenes.includes(original.by[id])||state.by[id]===current)
  const nombres=origenes.map(k=>original.groups[k].name)
  const cantidad=ar.length+' '+nombreUnidades4(ar)
  let texto=cantidad
  if(completo&&nombres.length>1&&nombres.length<=3)
    texto=new Intl.ListFormat('es-AR').format(nombres)
  else if(nombres.length===1&&state.groups[current].name!==nombres[0])
    texto+=' de '+nombres[0]
  else if(nombres.length>1)texto+=' de '+nombres.length+' jurisdicciones'
  return {origenes,completo,texto}
}
function consecuencia313(pais,region,local){
  const modelo=modeloDe4(active)
  if(state.groups.pending)return '<div class="impacto313">Borrador · El reparto es parcial porque quedan territorios sin asignar.</div>'
  const reparto=elecciones.reparto313(state,modelo)
  const ahora=pais?reparto.pais:reparto.distritos[current]
  if(!ahora||reparto.error)return '<div class="impacto313">Reparto no disponible con este modelo. Podés elegir otro en Congreso.</div>'
  const antes=region.completo?elecciones.reparto313(original,modelo).distritos:null
  function cifra(campo){
    const n=ahora[campo]
    const previo=antes&&region.origenes.reduce((s,k)=>s+antes[k][campo],0)
    const cambio=previo!=null&&previo!==n
    const valor=cambio?'<span class="antes313">'+fmt(previo)+' →</span>'+fmt(n):fmt(n)
    const etiqueta=(cambio?'De '+fmt(previo)+' a ':'')+fmt(n)+' '+campo
    return '<div aria-label="'+etiqueta+'"><b>'+valor+'</b> '+campo+'</div>'
  }
  return '<section class="impacto313" aria-label="Simulación del Congreso">'+
    '<div class="modelo313">'+(local?'Bancas de '+gname(current):'Congreso simulado')+' · '+nombresModelo4[modelo]+'</div>'+
    '<div class="bancas313">'+cifra('diputados')+cifra('senadores')+'</div></section>'
}
function propuesta313({pais,u,ar,titulo,tipo,volver,subtitulo,ubicacion393,p,known,parte}){
  const region=alcance313(pais,u?data(current):ar)
  const territorio=u?tipo+' · '+gname(current):esc(region.texto)
  const cantidad=known?fmt(p):'Sin dato'
  const acciones='<div class="acciones313">'+
    btn('congresoEjemplo','house','Ver Congreso','primary')+
    btn('compararEjemplo','compare','Comparar mapas','outline')+'</div>'
  const encabezado='<div class="nombre313"><h2>'+(pais?'':dot(state.groups[current].color))+titulo+'</h2>'+volver+'</div>'
  const poblacion='<div class="poblacion313"><strong>'+cantidad+'</strong> '+
    (known===ar.length?'habitantes':'población parcial')+' <small>INDEC 2022</small></div>'
  return '<div class="principal313">'+encabezado+ubicacion393+'<div class="territorios313">'+territorio+'</div>'+
    poblacion+consecuencia313(pais,region,!!u)+acciones+'</div>'+
    '<div class="detalle313">'+(pais?'':parte+'<div class="minor">'+subtitulo+'</div>')+'</div>'
}


function controles38(action) {
  if(action==='editar315'){activate('edit');return true}
  if(action==='ejemplos315')action='abrirEjemplos'

  if (accionesCabecera(action)) return true
  if (bienvenida && ['edit','compare','elections','library','share','omitirInicio','crearMapa','ejemplos'].includes(action)) cerrarInicio()
  if (action === 'omitirInicio') { $('.project-btn')?.focus(); return true }
  if (action === 'inicio310' || action === 'backPreview') {
    guard(volverAlInicio,true)
    return true
  }
  if ((enInicio() && action === 'crearMapa') || (readonly && action === 'copyView')) {
    empezarEdicion()
    return true
  }
  if (enInicio() && action === 'edit') return true
  if (!readonly && (action === 'ejemplos' || action === 'abrirEjemplos')) { verEjemplos(); return true }
  if (!readonly && action.startsWith('ejemplo:') && Object.hasOwn(muestras38,action.slice(8))) {
    probarEjemplo(muestras38[action.slice(8)])
    return true
  }
  if(readonly && ['compararEjemplo','congresoEjemplo'].includes(action)){
    const id=pais4()||current==='pending'?'':current
    cerrarFicha4()
    if(action==='compararEjemplo')compararSeleccion364()
    else abrirCongreso313(id)
    window.scrollTo(0,0)
    return true
  }







  if (receipt && !readonly && action === 'compararCambio') {
    compararSeleccion364()
    window.scrollTo(0,0)
    return true
  }
  if (receipt && !readonly && action === 'impactoCambio') {
    const id = receipt.destino
    elecciones.abrir({section:'congress',chamber:'districts',model:modeloDe4(active),
      original:false,compare:true,group:id,row:id,pinned:id,local:'',mapSide:'b'})
    return true
  }
  return false
}
function bancas315(antes,despues,claves,k,modelo){
  const a=claves.length?elecciones.reparto313(antes,modelo):null
  const b=elecciones.reparto313(despues,modelo)
  function valor(campo){
    const n=b.distritos[k]?.[campo]
    if(n==null)return '—'
    const previo=a&&claves.map(id=>a.distritos[id]?.[campo])
    if(!previo||previo.some(v=>v==null))return fmt(n)
    const suma=previo.reduce((s,v)=>s+v,0)
    return suma===n?fmt(n):fmt(suma)+' → '+fmt(n)
  }
  return '<div class="bancas315"><span><b>'+valor('diputados')+'</b> diputados</span><span><b>'+
    valor('senadores')+'</b> senadores</span></div><small class="regla315">'+
    (b.error?'Diputados sin reparto disponible':(despues.groups.pending?'Simulación parcial':'Simulación')+' · '+nombresModelo4[modelo])+'</small>'
}
function resumen315(k,previo,ids,union,nueva,guardado,alertas){
  const modelo=modeloDe4(active)
  const filas=data(k)
  const fuentes=union?[...new Set(ids.map(id=>previo.by[id]))]:nueva?[]:[k]
  const titulo=union?'Provincias unidas':nueva?'Provincia creada':'Traslado confirmado'
  const trasladadas=ids.map(id=>unit[id])
  const cambio=union?'Antes eran '+fuentes.length+' provincias':nueva?'':
    '+'+unitCount(trasladadas)+' · +'+fmt(sum(trasladadas,2))+' hab.'
  const mensaje=saveProblem?'<p class="hint">'+esc(saveProblem)+'</p>':
    guardado?'<small class="guardado315">'+ic('ok')+'Guardado en este navegador</small>':''
  const nombre=gname(k)
  return '<div class="receipt recibo315" role="status">'+
    '<div class="between cabecera366"><b>'+titulo+'</b>'+sq('dismissReceipt','x','Cerrar aviso')+'</div>'+
    '<h3>'+btn('moveDetail','',dot(state.groups[k].color)+'<span>'+nombre+'</span>'+ic('right'),
      'detalle366','aria-label="Ver detalle de '+nombre+'"')+'</h3>'+
    '<div class="total315">'+unitCount(filas)+' · <strong>'+fmt(sum(filas,2))+' hab.</strong></div>'+
    (cambio?'<p class="variacion315">'+cambio+'</p>':'')+
    bancas315(previo,state,fuentes,k,modelo)+alertas+
    '<div class="estado366">'+mensaje+btn('undoMove','undo','Deshacer','link')+'</div>'+
    '<div class="acciones38">'+btn('impactoCambio','','Ver Congreso','outline')+
    btn('compararCambio','','Comparar mapas','outline')+'</div></div>'










}

  function activate(action) {

    return paso316(()=>accion316(action))
  }
  function accion316(action) {
    if(['back','backPreview','openItem','blank','province','pick','omitirInicio'].includes(action.split(':')[0])||action.startsWith('ejemplo:'))destacada393=null
    if (elecciones.accionModelo4(action) || accionCompartir4(action) || accionVisual(action)) return
    if (controles38(action)) return
    if (action === 'elections') return elecciones.abrir()
    if (action === 'metodo') return elecciones.metodo()
    const volver371=action==='compare'&&elecciones.abierta&&host.clientWidth<=760 ? elecciones.contexto() : null
    if (elecciones.abierta) {



      if (action === 'json' && !readonly) return shareAs('json')
      if (['edit','explore','compare','copyView','backPreview'].includes(action)) elecciones.salir()
      if(volver371){
        if(!comparing)compararSeleccion364()
        volverComparar371(volver371)
        return
      }
    }
    if (action === 'openSearch') return openSearch()
    if (action === 'closeSearch') return dismissSearch()
    const [a, k] = action.split(':'),
      pop = $('.pop'),
      menu = $('.scenario')
    let opened =
      a === 'scenario'
        ? !!menu.innerHTML
        : a === 'layers' && pop.innerHTML && !pop.classList.contains('results')
    closeMenus()
    if (opened) return
    if (a === 'ciudad393')return ubicar393(porId393.get(k))
    if (a === 'pick' || a === 'province') {
      close()
      $('.search input').value = ''
      if (edit) {
        if(operacion314==='mover')elegirDestino314(k)
        draw()
        focus(data(k).map((u) => u[0]))
      } else selectGroup(k, true)
      return
    }
    if(a==='locales4')return listaLocal4()
    if(a==='unidadCiudad314'){choose(k);return}
    if (a === 'unit') {
      if(modal==='locales4')close()
      $('.search input').value = ''
      $('.search input').blur()
      choose(k, true)
      return
    }
    if (a === 'remove') {
      const rail = $('.rail'),
        top = rail.scrollTop
      choose(k)
      rail.scrollTop = top
      return
    }
    if (phaseAction(a, k)) return
    switch (a) {
      case 'explore':
      case 'edit':
        if (edit === (a === 'edit')) break
        const escalaCiudad314 = destacada393 && !edit ? scale : 0
        if(edit)guardarEditor364()
        edit = a === 'edit'
        if(edit&&recuperarEditor364())return
        if(!edit)destacada393=null
        if(alcanceMapa4==='traslado')alcanceMapa4='provincia'
        detail = null
        if (edit && draftDestination) current = draftDestination
        if (edit && current === 'pending')
          current = Object.keys(state.groups).find((k) => k !== 'pending') || current
        $('.rail').scrollTop = 0
        draw()
        view()
        if(escalaCiudad314&&S>0){
          z=Math.min(430,Math.max(1,escalaCiudad314/S))
          view()
        }
        window.scrollTo(0,0)
        break
      case 'back':
        if(detail&&current!=='pending')return selectGroup(current,true)
        return volverPais4()
      case 'apply':
        confirmar314()
        break
      case 'clear':
        rememberSelection()
        selected.clear()
        draw()
        break
      case 'plus':
        zoom(pasoZoom371)
        break
      case 'minus':
        zoom(1 / pasoZoom371)
        break
      case 'centrar371': return centrar371()
      case 'fit':
        if(edit&&destacada393){destacada393=null;panel()}
        if(!edit&&!comparing)return volverPais4()
        if (comparing && territory) return selectTerritory(side, '')
        if (comparing && inspect) {
          inspect = null
          compareColors()
        }
        fit()
        break
      case 'paint':
      case 'pan':
        paint = a === 'paint'
        header()
        panel()
        break
      case 'moveDetail':
        if (receipt) dialog('done', receipt.title, receipt.body)
        break
      case 'dismissReceipt':
        receipt = null
        panel()
        break
      case 'undoMove':
        if (receipt) history(prior, later)
        break
      case 'undo':
        if (strokes.length) selectionHistory(strokes, undone)
        else history(prior, later)
        break
      case 'redo':
        if (undone.length) selectionHistory(undone, strokes)
        else if (!strokes.length) history(later, prior)
        break
      case 'all':
      case 'selections': {
        const rail = $('.rail'),
          top = rail.scrollTop
        if (a === 'all') fullRanking = !fullRanking
        else fullSelection = !fullSelection
        panel()
        rail.scrollTop = top
        rail.querySelector('[data-do="' + a + '"]')?.focus({ preventScroll: true })
        break
      }
      case 'sort':
        ascending = !ascending
        panel()
        break
      case 'new':
      case 'settings':
        settings(a === 'new')
        break
      case 'color':
        color = k
        swatches()
        break
      case 'confirmName':
        confirmName()
        break
      case 'delete':
        commit(() => {
          if(active.ultimaEditada314===current)delete active.ultimaEditada314
          delete state.groups[current]
          current = Object.keys(state.groups)[0]
        })
        break
      case 'close':
        close()
        break
      case 'revisar314':
        $('.operacion314').scrollIntoView({block:'start'})
        break
      case 'mover314':
        iniciarTraslado314()
        break
      case 'cambiar314':
        limpiarOperacion314()
        volverEditor314()
        break
      case 'cancelar314':
        resetSelection()
        volverEditor314()
        break
      case 'merge':
        unir314()
        break
      case 'volverUnion314':
        unir314(union314)
        break
      case 'doMerge':{
        const origenes=contarUnion314()
        if(origenes.length>=2)settings(true,origenes)
        break
      }
      case 'layers':
        pop.innerHTML = [
          ['ciudades393', '<span><b>Ciudades</b><small>54 en total · Más al acercarte</small></span>',verCiudades393],
          ['provinces', 'Límites originales', showOriginal],
          ['internal', 'Divisiones internas', borders],
          ['provinceNames', 'Nombres de provincias', provinceLabels],
          ['unitNames', 'Nombres de departamentos y municipios', unitLabels],
        ]
          .map(
            ([id, t, b]) =>
              '<label'+(id==='ciudades393'?' class="opcion393"':'')+'><input type="checkbox" data-option="' +
              id +
              '" ' +
              (b ? 'checked' : '') +
              '>' +
              t +
              '</label>',
          )
          .join('')
        break
      case 'blank':
      case 'reset': {
        const vaciar=a==='blank'
        const titulo=vaciar?'Vaciar este mapa':'Restablecer mapa original'
        const efecto=vaciar?'Los '+units.length+' territorios quedarán sin asignar.':
          'Se recuperarán los límites de Argentina actual.'
        dialog(a,titulo,'<p><b>'+esc(active.title)+'</b></p><p>'+efecto+
          ' Podés deshacer este cambio en Rediseñar.</p>'+
          btn('close','','Cancelar','wide outline')+
          btn(vaciar?'emptyActive':'doReset',a,vaciar?'Vaciar mapa':'Restablecer mapa','wide danger confirmar366'))
        break
      }




























      case 'doReset':
      case 'emptyActive':
      case 'createBlank':
        guard(() => {
          const blank = a !== 'doReset'
          const next = base()
          if (blank) {
            next.groups = { pending: { name: 'Sin asignar', color: '#b9c9d7' } }
            for (const id in next.by) next.by[id] = 'pending'
          }
          if (a === 'createBlank') {
            remember()
            createItem('Mi Argentina', next, 'pending')
            edit = true
            draw()
          } else {
            if(elecciones.abierta)elecciones.salir()
            if(comparing)exitComparison(true)
            edit=true
            editor364=null
            territory=null
            commit(() => {
              state = next
              delete active.ultimaEditada314
              alcanceMapa4='pais'
              current = blank ? 'pending' : '06'
              paint = false
            })
          }
          fit()
          $('.rail').scrollTop=0
          window.scrollTo(0,0)
          if (a === "createBlank") settings(true)
        }, true)
        break
      case 'sources':
        dialog('sources','Acerca de ReArgentina',acerca52())
        break
    }
  }
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-do]')
    if (b) {
      const accion=b.dataset.do
      navegar42(()=>activate(accion))
      if (e.detail===0 && !modal && !b.isConnected) recuperarFoco(accion)
      return
    }
    if (e.target === $('.veil')) close()
    if (!e.target.closest('.drop,.search')) closeMenus()
  })
  let incoming = null
  host.addEventListener('change', async (e) => {
    const t = e.target


    if (t.matches('[data-side]')) return editPair(t.dataset.side, t.value)
    if(t.matches('[name=unir314]'))return contarUnion314()
    if(t.matches('.destination')){
      elegirDestino314(t.value)
      $('.destination').focus({preventScroll:true})
      return
    }
    if (t.dataset.option) {
      if (t.dataset.option === 'provinces') showOriginal = t.checked
      if (t.dataset.option === 'internal') borders = t.checked
      if (t.dataset.option === 'provinceNames') provinceLabels = t.checked
      if (t.dataset.option === 'unitNames') unitLabels = t.checked
      if(t.dataset.option==='ciudades393'){
        verCiudades393=t.checked
        if(!verCiudades393&&destacada393){destacada393=null;panel()}
      }
      recolor()
      view()
    }
    if (t.matches('.uploader') && t.files[0]) {
      const file = t.files[0]
      incoming = null
      try {
        if (file.size > 1000000) throw new Error('El archivo es demasiado grande.')
        const raw = await file.text()
        const parsed = model.read(raw)
        const archivo4=JSON.parse(raw), title=archivo4.title
        if (!readonly) {
          incoming = {
            ...parsed, modelo:modeloDe4(archivo4),
            title: uniqueTitle(typeof title === 'string' ? title : file.name.replace(/\.json$/i, '')),
          }
          askName('import', 'Importar mapa', incoming.title, 'Importar como copia')
        }
      } catch (err) {
        const why = err instanceof SyntaxError ? 'El archivo no es JSON válido.' : err.message
        dialog(
          'failure',
          'No se pudo importar',
          '<p>' + esc(why) + ' Se conservó el mapa abierto.</p>' + btn('close', '', 'Cerrar', 'outline'),
        )
      }
      t.value = ''
    }
  })
  $('.search input').addEventListener('input', search)
  host.addEventListener('focusin', (e) => {
    if ($('.search').classList.contains('open') && !e.target.closest('.search,.results')) closeMenus()
  })
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('.search').classList.contains('open')) {
        e.preventDefault()
        dismissSearch()
        return
      }

      abortGesture()
      close()
      $('.search input').value = ''
      return
    }
    if (modal && e.key === 'Tab') {
      const nodes = [...$('.dialog').querySelectorAll('button:enabled,input,select,textarea,summary,a')].filter(el=>el.getClientRects().length)
      const first = nodes[0],
        last = nodes.at(-1)
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    if (!modal && !elecciones.abierta && edit && !drag && (e.ctrlKey || e.metaKey) && !e.target.matches('input,select')) {
      const k = e.key.toLowerCase()
      if (k === 'z' || k === 'y') {
        e.preventDefault()
        activate(k === 'y' || e.shiftKey ? 'redo' : 'undo')
      }
    }
    if (e.key === 'Enter' && e.target.matches('.search input')) { e.preventDefault(); $('.results button')?.click() }
    if (e.key === 'Enter' && e.target.matches('input.namebox:not([readonly])')) {
      if (modal === 'new' || modal === 'settings') confirmName()
      else paso316(actName)
    }
  })
  let drag = null,
    touches = new Map(),
    dist = 0
  const hovered = $('.hover')
  let paintFrame = 0
  let hoverGroup = null
  function clearProvinceHover() {
    hovered.textContent = ''
    if (!hoverGroup) return
    for (const el of hoverGroup.paths) el.classList.remove('provinceHover')
    hoverGroup = null
  }
  function mapUnit(target) {
    return target.dataset.id || (comparing ? target.closest('[data-inset]')?.dataset.inset : null)
  }
  function hover(id, x, y, surface) {
    if (!id || (!dual && W < 490 && !comparing) || drag) return clearProvinceHover()
    const key = comparisonSide(surface)
    const shown = comparing ? entry(pair[key]).map : state
    if (comparing || entraProvincia4(id)) {
      const group = shown.by[id]
      if (hoverGroup?.group !== group || hoverGroup.surface !== surface) {
        clearProvinceHover()
        const paths = surface.querySelectorAll('[data-province="' + group + '"]')
        for (const el of paths) el.classList.add('provinceHover')
        hoverGroup = { group, surface, paths }
        hovered.innerHTML = '<b>' + (comparing?esc(etiqueta315(key))+' · ':'') + esc(shown.groups[group].name) + '</b>' +
          (comparing?'':'<br>'+fmt(sum(data(group),2))+' habitantes')
      }
    } else {
      clearProvinceHover()
      hovered.innerHTML =
        '<b>' +
        esc(unit[id][1]) +
        '</b><br>' +
        esc(shown.groups[shown.by[id]].name) +
        ' · ' +
        fmt(unit[id][2])
    }
    hovered.style.left =
      Math.max(
        5,
        Math.min(x + (surface === twin ? W : 0) + 12, $('.map').clientWidth - hovered.offsetWidth - 6),
      ) + 'px'
    hovered.style.top =
      Math.max(
        5,
        y +
          surface.getBoundingClientRect().top -
          $('.map').getBoundingClientRect().top -
          hovered.offsetHeight -
          8,
      ) + 'px'
  }
  function stroke(id) {
    if (!id || !unit[id]) return
    // El inicio define el sentido del trazo. Volver a pasar no invierte el efecto.
    if (drag.erase === undefined) {
      drag.erase = selected.has(id)
      drag.start = new Set(selected)
      drag.redo = [...undone]
      rememberSelection()
      historyControls()
    }
    if (selected.has(id) !== drag.erase) return
    if (drag.erase) selected.delete(id)
    else selected.add(id)
    paths[id].setAttribute('fill', drag.erase?state.groups[state.by[id]].color:colorSeleccion314())
    if (!paintFrame)
      paintFrame = requestAnimationFrame(() => {
        paintFrame = 0
        panel()
        updateSelection()
      })
  }
  function abortGesture() {
    if (drag?.start) {
      selected = drag.start
      strokes.pop()
      undone.splice(0, undone.length, ...drag.redo)
      draw()
    }
    drag = null
    svg.classList.remove('panning')
    twin.classList.remove('panning')
  }
  const distance = () => {
    let [a, b] = touches.values()
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  function wireMap(surface) {
    surface.addEventListener('contextmenu', (e) => e.preventDefault())
    surface.addEventListener('pointerdown', (e) => {
      const right = e.pointerType === 'mouse' && e.button === 2
      if (!right && e.button !== 0) return
      if (right) e.preventDefault()
      closeMenus()
      clearProvinceHover()
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      surface.setPointerCapture(e.pointerId)
      if (touches.size > 1) {
        dist = distance()
        abortGesture()
        return
      }
      const id = right ? null : mapUnit(e.target)
      drag = { x: e.clientX, y: e.clientY, cx, cy, id, draw: edit && paint && !right, moved: false }
      drag.showChanges = comparing && !right && !id && e.target.closest('.zoomTarget')
      if (right) surface.classList.add('panning')
      if (drag.draw) {
        drag.lastX = e.clientX
        drag.lastY = e.clientY
        stroke(id)
      }
    })
    surface.addEventListener('pointermove', (e) => {
      const rect = surface.getBoundingClientRect(),
        x = e.clientX - rect.left,
        y = e.clientY - rect.top
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.size === 2) {
        dist=pellizco371(touches,dist,rect,zoom)



        return
      }
      if (!drag) {
        if (e.pointerType === 'mouse') hover(mapUnit(e.target), x, y, surface)
        return
      }
      if (drag.draw) {
        const dx = e.clientX - drag.lastX,
          dy = e.clientY - drag.lastY
        const steps = Math.min(150, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 2)))
        for (let i = 1; i <= steps; i++) {
          const target = document.elementFromPoint(
            drag.lastX + (dx * i) / steps,
            drag.lastY + (dy * i) / steps,
          )
          stroke(target?.dataset.id)
        }
        drag.lastX = e.clientX
        drag.lastY = e.clientY
        return
      }
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y
      if (Math.hypot(dx, dy) > 4) drag.moved = true
      if (drag.moved) {
        if (comparing) compareFrame = null
        marco51 = null
        cx = drag.cx - dx / scale
        cy = drag.cy - dy / scale
        view()
      }
    })
    surface.addEventListener('pointerleave', clearProvinceHover)
    surface.addEventListener('pointerup', (e) => {
      surface.classList.remove('panning')
      touches.delete(e.pointerId)
      if (drag && !drag.moved && !drag.draw) {
        if (drag.showChanges) focusChanges()
        else if (drag.id) tocarMapa4(drag.id,surface)
      }
      drag = null
    })
    surface.addEventListener('pointercancel', (e) => {
      touches.delete(e.pointerId)
      abortGesture()
    })
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!e.altKey && (!(comparing&&!dual)&&!window.matchMedia('(max-width:670px)').matches || e.ctrlKey)) {
          e.preventDefault()
          const r = surface.getBoundingClientRect()
          zoom(Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top)
        }
      },
      { passive: false },
    )
  }
  // Sin estado de edición ni dependencias del navegador. Una instancia por elección.
function crearMotorElectoral(datos, atlas, modelo) {
  const exigir = (ok, motivo) => {
    if (!ok) throw new Error(motivo)
  }
  exigir(datos.formato === 1 && datos.base === modelo.base && datos.denominador === 'positivos',
    'Elección incompatible con el mapa o el método de cálculo.')
  const fuerzas = Object.keys(datos.fuerzas)
  const campos = [...fuerzas, ...datos.otros]
  const codigos = atlas.units.map(([id]) => id)
  exigir(fuerzas.length >= 2 && new Set(campos).size === campos.length, 'Categorías no válidas.')
  exigir(Object.keys(datos.unidades).length === codigos.length &&
    codigos.every(id => Object.hasOwn(datos.unidades, id)), 'Faltan unidades o hay códigos desconocidos.')
  const entero = n => Number.isSafeInteger(n) && n >= 0
  function validar(fila) {
    exigir(fila && entero(fila.mesas) && entero(fila.mesasEnCero) && fila.mesasEnCero <= fila.mesas &&
      fila.votos && Object.keys(fila.votos).length === campos.length &&
      campos.every(c => Object.hasOwn(fila.votos, c) && entero(fila.votos[c])),
      'Registro electoral incompleto o no válido.')
  }
  for (const fila of Object.values(datos.unidades)) if (fila !== null) validar(fila)
  datos.fueraDelMapa.forEach(validar)

  function resumir(ids, esPendiente = false) {
    const votos = Object.fromEntries(campos.map(c => [c, 0]))
    const faltantes = []
    let mesas = 0, mesasEnCero = 0
    for (const id of ids) {
      const fila = datos.unidades[id]
      if (fila === null) {
        faltantes.push(id)
        continue
      }
      mesas += fila.mesas
      mesasEnCero += fila.mesasEnCero
      for (const c of campos) votos[c] += fila.votos[c]
    }
    const total = campos.reduce((n, c) => n + votos[c], 0)
    const positivos = fuerzas.reduce((n, c) => n + votos[c], 0)
    exigir(entero(total), 'Total fuera del rango de enteros seguros.')
    const conDatos = ids.length - faltantes.length
    const cobertura = !ids.length ? 'vacia' : !conDatos ? 'sinDatos' :
      faltantes.length ? 'parcial' : 'completa'
    const ranking = fuerzas.map(id => ({
      id, votos: votos[id], porcentaje: positivos ? 100 * votos[id] / positivos : null,
    })).sort((a, b) => b.votos - a.votos)
    const resultado = { unidades: ids.length, conDatos, faltantes, cobertura, mesas, mesasEnCero,
      votos: conDatos ? votos : null, total: conDatos ? total : null, positivos: conDatos ? positivos : null,
      ranking: conDatos ? ranking : [], ganador: null, empate: [], margenVotos: null, margenPuntos: null }
    // Una suma parcial sirve para auditar. Sólo un territorio completo puede tener ganador.
    if (!esPendiente && cobertura === 'completa' && positivos > 0) {
      const ventaja = ranking[0].votos - ranking[1].votos
      resultado.margenVotos = ventaja
      resultado.margenPuntos = 100 * ventaja / positivos
      if (ventaja) resultado.ganador = ranking[0].id
      else resultado.empate = ranking.filter(r => r.votos === ranking[0].votos).map(r => r.id)
    }
    return resultado
  }

  function calcular(mapa) {
    modelo.validate(mapa, Object.keys(mapa.groups)[0])
    const grupos = new Map(Object.keys(mapa.groups).map(id => [id, []]))
    for (const id of codigos) grupos.get(mapa.by[id]).push(id)
    const pendientes = grupos.get('pending') || []
    grupos.delete('pending')
    return {
      eleccion: datos.id,
      provincias: Object.fromEntries(Array.from(grupos, ([id, ids]) => [id, resumir(ids)])),
      pendientes: resumir(pendientes, true),
      totalMapa: resumir(codigos), // Incluye pendientes una sola vez.
      fueraDelMapa: structuredClone(datos.fueraDelMapa),
    }
  }
  function unidad(id) {
    exigir(typeof id === 'string' && Object.hasOwn(datos.unidades, id), 'Unidad desconocida.')
    return resumir([id])
  }
  return { calcular, unidad }
}
if (typeof module !== 'undefined') module.exports = crearMotorElectoral

  // HCDN, distribución de bancas por distrito, p. 27.
// https://www4.hcdn.gob.ar/archivos/genero/archivos/InfDemocraciaParitaria2021.pdf#page=27
function repartoFijo(mapa, unidades, distritos, nacional=false) {
  const actuales = {'02':25,'06':70,10:5,14:18,18:7,22:7,26:5,30:9,34:5,38:6,42:5,46:5,
    50:10,54:7,58:5,62:5,66:7,70:6,74:5,78:5,82:19,86:7,90:9,94:5}
  const ids = Object.keys(distritos).sort()
  if (ids.length*5>257) return {error:'Con más de 51 distritos, 257 bancas no alcanzan para asignar 5 a cada uno. Elegí «Cámara variable».'}
  if (unidades.some(([id])=>mapa.by[id]==='pending')) return {error:'Para repartir las 257 bancas, asigná todas las unidades o elegí «Cámara variable».'}
  if(nacional)return {bancas:proporcional(ids,257,k=>distritos[k].poblacion,5),ajuste:0}
  // Usar la partición final evita depender de nombres, IDs originales o pasos de edición.
  const origenes=new Map(), destinos=new Map()
  for(const [codigo] of unidades) {
    const origen=codigo.slice(0,2), destino=mapa.by[codigo]
    if(!origenes.has(destino)) origenes.set(destino,new Set())
    if(!destinos.has(origen)) destinos.set(origen,new Set())
    origenes.get(destino).add(origen)
    destinos.get(origen).add(destino)
  }
  const bancas={}, vistos=new Set()
  let ajuste=0
  for(const id of ids) {
    if(vistos.has(id))continue
    const grupo=new Set([id]), fuentes=new Set()
    for(const destino of grupo){
      vistos.add(destino)
      for(const origen of origenes.get(destino)){
        if(fuentes.has(origen))continue
        fuentes.add(origen)
        for(const vecino of destinos.get(origen))grupo.add(vecino)
      }
    }
    const disponibles=[...fuentes].reduce((n,k)=>n+actuales[k],0)
    const minimo=5*grupo.size
    ajuste+=Math.max(0,minimo-disponibles)
    Object.assign(bancas,proporcional([...grupo],Math.max(minimo,disponibles),k=>distritos[k].poblacion,5))
  }
  if(ajuste){
    const aportes=proporcional(ids,ajuste,k=>bancas[k]-5,0)
    for(const k of ids)bancas[k]-=aportes[k]
  }
  if(ids.reduce((n,k)=>n+bancas[k],0)!==257)throw Error('Revisar distritos de origen')
  return {bancas,ajuste}
}

// Restos mayores con piso. Fijar primero los distritos bajo el piso y recalcular
// las cuotas de los restantes. Los productos son enteros exactos para este atlas.
function proporcional(ids,total,peso,piso){
  const out={}
  while(ids.length){
    const suma=ids.reduce((n,id)=>n+peso(id),0)
    const bajos=ids.filter(id=>peso(id)*total<piso*suma)
    if(bajos.length){
      for(const id of bajos){out[id]=piso;total-=piso}
      ids=ids.filter(id=>!bajos.includes(id))
      continue
    }
    const divisor=suma||ids.length
    const cuota=id=>(suma?peso(id):1)*total
    let faltan=total
    for(const id of ids){out[id]=Math.floor(cuota(id)/divisor);faltan-=out[id]}
    ids.sort((a,b)=>cuota(b)%divisor-cuota(a)%divisor || (a<b?-1:a>b?1:0))
    for(const id of ids.slice(0,faltan))out[id]++
    break
  }
  return out
}

function simularCongreso(mapa, recuento, unidades, fuerzas, modelo='fixed') {
  const crear = () => ({ poblacion:0, diputados:0, senadores:0,
    dip:Object.fromEntries(fuerzas.map(k=>[k,0])), sen:Object.fromEntries(fuerzas.map(k=>[k,0])) })
  const pais = crear(), distritos = {}
  for (const [id,,poblacion] of unidades) {
    const distrito = mapa.by[id]
    if (distrito !== 'pending') (distritos[distrito] ??= crear()).poblacion += poblacion
  }
  const fijo=modelo==='census'?null:repartoFijo(mapa,unidades,distritos,modelo==='national')
  for (const [id, d] of Object.entries(distritos)) {
    d.diputados = fijo ? (fijo.bancas?.[id]??null) : Math.max(5, 3 + Math.floor((d.poblacion + 80500) / 161000))
    d.senadores = 3
    const r = recuento.provincias[id]
    if (r.cobertura === 'completa' && r.positivos > 0) {
      const listas = r.ranking.filter(f => f.votos > 0)
      const [a,b,c] = listas
      if (!b || a.votos > b.votos) {
        d.sen[a.id] = 2
        if (b && (!c || b.votos > c.votos)) d.sen[b.id] = 1
      } else if (!c || b.votos > c.votos) {
        // Dos primeras empatadas tienen una banca asegurada cada una.
        d.sen[a.id] = d.sen[b.id] = 1
      }
      const cocientes = listas.flatMap(f => Array.from({length:d.diputados},(_,i)=>
        ({id:f.id,n:f.votos,div:i+1})))
      const comparar = (a,b) => b.n*a.div - a.n*b.div
      cocientes.sort(comparar)
      const corte = cocientes[d.diputados]
      for (const q of cocientes.slice(0,d.diputados)) {
        if (corte && comparar(q,corte) === 0) break
        d.dip[q.id]++
      }
    }
    for (const campo of ['poblacion','senadores','diputados']) pais[campo] += d[campo]
    for (const camara of ['dip','sen']) for (const k of fuerzas) pais[camara][k] += d[camara][k]
  }
  if(fijo?.error)pais.diputados=null
  return { pais, distritos, error:fijo?.error, ajuste:fijo?.ajuste||0 }
}
if (typeof module !== 'undefined') module.exports = simularCongreso

  function iniciarElecciones(datos) {
  const motor = crearMotorElectoral(datos,atlas,model)
  const root = document.createElement('section')
  root.className = 'elec'
  root.setAttribute('aria-label','Elecciones')
  $('.stage').after(root)
  const ids = ['134','135','132','133','136']
  const tonos = ['#116d9b','#7444ad','#e7a81c','#10775e','#bc354f']
  const partidos = ['Unión por la Patria','La Libertad Avanza','Juntos por el Cambio','Hacemos por Nuestro País','Frente de Izquierda']
  const simulacion='Simulación con votos presidenciales de 2023 · Primera vuelta · Renovación total'
  const fecha317='<div class="fecha317"><b>22 oct 2023</b> · Primera vuelta presidencial <span>· DINE</span></div>'
  const camaras={dip:'Diputados',sen:'Senado',districts:'Por provincia'}
const modelos=nombresModelo4
  const descripciones4={
    fixed:'Redistribuí las bancas entre los distritos afectados según su población.',
    national:'Repartí las 257 bancas entre todos los distritos según su población.',
    census:'El Censo 2022 define las bancas de cada distrito y el tamaño de la Cámara.'
  }
  function simularModelos4(item,r){
    const resultados={}
    for(const key of Object.keys(modelos))resultados[key]=simularCongreso(item.map,r,units,ids,key)
    return resultados
  }
  function selectorModelo4(){
    return '<div class="v-model">'+btn('reparto4','',
      'Reparto de diputados <b>'+modelos[ui.model]+'</b>'+ic('down'),'abrirModelo4 link',
      'aria-haspopup="dialog" data-model="'+ui.model+'"')+'</div>'


  }
  function elegirModelo4(){
    const s=actual()
    const opciones=Object.entries(modelos).map(([key,nombre])=>{
      const calc=s.modelos4[key],elegido=ui.model===key
      const total=calc.pais.diputados
      const etiquetas=(elegido?'<em>En uso</em>':'')+(s.alcance4.sugerido===key?'<em>Recomendado</em>':'')
      const cantidad=calc.error?'No disponible':fmt(total)+' bancas'+(s.rows.pending?' · parcial':'')
      return btn('modelo4:'+key,'','<span class="filaModelo4"><strong>'+nombre+'</strong><b>'+cantidad+'</b></span>'+
        '<span class="textoModelo4">'+descripciones4[key]+'</span>'+(etiquetas?'<span class="marcas4">'+etiquetas+'</span>':''),
        'opcionModelo4',pressed(elegido)+(calc.error?' disabled':''))
    }).join('')
    dialog('modelos4','¿Cómo repartir los diputados?',
      '<div class="listaModelos4">'+opciones+'</div>'+sugerencia4()+'<p class="minor">'+
      (s.modelos4.fixed.error||'Los tres modelos asignan al menos cinco bancas por distrito. Si hace falta para llegar a ese mínimo, el ajuste local toma bancas de otros distritos.')+
      (mapaDoble()?' La comparación usa el mismo modelo en ambos mapas.':'')+'</p>')
  }

  function sugerencia4(){
    const s=actual(),{afectadas,total,sugerido}=s.alcance4
    if(sugerido!=='national')return ''





    const local=s.modelos4.fixed,nacional=s.modelos4.national
    const media=local.pais.poblacion/257
    const diferencia=id=>{
      const d=local.distritos[id]
      return Math.abs(d.poblacion/d.diputados-media)
    }
    const id=Object.keys(local.distritos).filter(k=>local.distritos[k].diputados!==nacional.distritos[k].diputados)
      .sort((a,b)=>diferencia(b)-diferencia(a))[0]
    const ejemplo=id?' '+esc(nombre(s,id))+' pasaría de '+local.distritos[id].diputados+' a '+nacional.distritos[id].diputados+' diputados.':' Los dos modelos dan el mismo reparto en este mapa.'
    return '<p class="motivo317">Cambiaron los límites de '+afectadas+' de las '+total+
      ' jurisdicciones originales. La redistribución nacional usa la población de todo el país.'+
      (ui.model==='fixed'?ejemplo:'')+'</p>'



  }
  function accionModelo4(a){
    if(!open||ui.section!=='congress')return false
    if(a==='reparto4'){elegirModelo4();return true}
    if(a.startsWith('modelo4:')){



      const key=a.slice(8)
      if(!Object.hasOwn(modelos,key)||actual().modelos4[key].error)return true
      if(modal==='modelos4')close()

      update('model',key)
    }else return false
    root.querySelector('[data-do=reparto4]')?.focus({preventScroll:true})
    return true
  }

  const f = Object.fromEntries(ids.map((id,i)=>[id,{
    color:tonos[i], partido:partidos[i], candidato:datos.fuerzas[id].candidato,
    apellido:datos.fuerzas[id].candidato.split(' ').at(-1)
  }]))
  const signo = n => n>0 ? '+'+fmt(n,2) : fmt(n,2)
  const pct = n => n==null?'—':n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2})+' %'
  const color = id => f[id]?.color || '#929daa'
  const punto = id => `<i class="e-dot" style="background:${color(id)}"></i>`
  const op = (id,name,chosen) => `<option value="${esc(id)}" ${chosen===id?'selected':''}>${esc(name)}</option>`
  const choice = (key,label,opts,cls='') => `<select class="${cls}" data-ek="${key}" aria-label="${label}">${opts}</select>`
  const action = (key,value,label,cls='',a11y='') => `<button class="${cls}" data-ek="${key}" value="${esc(value)}" ${a11y}>${label}</button>`
  const tabs = (key,name,items,cls='') => `<div class="e-tabs ${cls}" role="group" aria-label="${name}">${items.map(([id,label,icon])=>
    action(key,id,ic(icon)+label,'',pressed(ui[key]===id))).join('')}</div>`

  const ui = {section:'pres',chamber:'dip',model:'fixed',row:'',pinned:'',original:false,compare:false,mapSide:'b',layer:'win',force:'134',
    group:'',local:'',zoom:1,x:0,y:0,expanded:false}
  let scenarios,open=false,last='',drag=null
  const dedos371=new Map()
  let distancia371=0
  function prepare(item,k) {
    const r=motor.calcular(item.map)
    const modelos4=simularModelos4(item,r),c=modelos4[ui.model],alcance4=alcanceReparto4(item.map,units)
    const rows={}
    for(const u of units) (rows[item.map.by[u[0]]]??=[]).push(u)
    const moves=units.filter(([code])=>item.map.by[code]!==code.slice(0,2))
    // Verificar la partición, incluso si una provincia sólo cambió de ID.
    const equal=!rows.pending && Object.keys(rows).length===Object.keys(provinces).length &&
      Object.values(rows).every(group=>group.every(([id])=>id.slice(0,2)===group[0][0].slice(0,2)))
    return {k,name:item.title,map:item.map,r,c,modelos4,alcance4,rows,moves:equal?[]:moves,equal}
  }
  const mapaDoble=()=>!ui.original && ui.compare && !scenarios.b.equal
  let movil371=false
  function preparar371(){
    movil371=host.clientWidth<=760
    if(movil371&&!scenarios.b.equal&&!ui.original)ui.compare=true
  }
  const ancho371=new ResizeObserver(()=>{
    if(open&&movil371!==(host.clientWidth<=760))render(true)
  })
  const actual=()=>ui.original?scenarios.a:scenarios.b
  const list=()=>mapaDoble()?[scenarios.a,scenarios.b]:[actual()]
  const visible=()=>fuente641()
  const nombre=(s,id)=>s.map.groups[id]?.name || ''
  const districtName=id=>nombre(actual(),id)||nombre(scenarios.a,id)
  const resultado=(s,id)=>id==='pending'?s.r.pendientes:id?s.r.provincias[id]:s.r.totalMapa
  function estado(r,pending=false){
    if(pending)return 'Sin asignar'
    if(r.cobertura!=='completa')return 'Cobertura insuficiente'
    if(!r.positivos)return 'Sin votos positivos'
    if(r.empate.length)return 'Empate'
    return ''
  }
  const resetZoom=()=>Object.assign(ui,{zoom:1,x:0,y:0,fit:null})
  const decimal=n=>n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2})
  const pp=n=>(n>0?'+':'')+decimal(n)+' pp'
  const cmp=(a,b)=>a.localeCompare(b,'es')
  const sameDistrict=id=>!!scenarios.a.rows[id] && scenarios.a.rows[id].length===scenarios.b.rows[id]?.length &&
    scenarios.a.rows[id].every(([k])=>scenarios.b.map.by[k]===id)
  const localResults=new Map()
  function localResult(code){
    if(!localResults.has(code))localResults.set(code,motor.unidad(code))
    return localResults.get(code)
  }
// origen641 identifica el distrito. mapSide sólo indica la superficie visible.
function fuente641(v=ui){
  if(!mapaDoble()||v.section!=='pres'||!v.group)return actual()
  const lado=scenarios[v.origen641]
  if(lado?.rows[v.group])return lado
  return scenarios.b.rows[v.group]?scenarios.b:scenarios.a
}
function focusRows(s,v=ui){
  if(!v.group)return []
  return area641(fuente641(v).map,v.group).rows
}
function distrito641(v=ui){
  const s=fuente641(v)
  return (mapaDoble()&&s.k==='a'?'a:':'')+v.group
}
function districtSelect(){
  const valor=distrito641()
  const opciones=s=>Object.keys(s.rows).filter(k=>k!=='pending')
    .sort((l,r)=>cmp(nombre(s,l),nombre(s,r)))
    .map(k=>op(mapaDoble()&&s.k==='a'?'a:'+k:k,nombre(s,k),valor)).join('')+
    (s.rows.pending?op('pending','Sin asignar',valor):'')
  const lista=mapaDoble()
    ? '<optgroup label="Después">'+opciones(scenarios.b)+'</optgroup><optgroup label="Antes">'+opciones(scenarios.a)+'</optgroup>'
    : opciones(actual())
  return choice('group','Distrito',op('','Todo el país',valor)+lista,'e-district')
}
function cambiarTerritorio(id='',local='',lado=actual().k){
  ui.aviso364=''
  ui.group=id
  ui.local=local
  ui.origen641=lado
  if(!id)ui.row=ui.pinned=''
  if(!mapaDoble())ui.mapSide=actual().k
  centre()
}
// Compartir un código no basta para identificar a una provincia rediseñada.
function distritoRedisenado317(conservarComparacion=false){
  const id=ui.group
  const ref={scenario:'original',id,unidad:ui.local}
  const {a,b}=scenarios
  const continua=nombre(a,id)===nombre(b,id)&&a.rows[id]?.some(([u])=>b.map.by[u]===id)
  const nuevo=equivalente364(ref,active)||(continua?id:'')
  ui.group=nuevo
  ui.origen641='b'
  ui.row=ui.row?nuevo:''
  ui.pinned=ui.pinned?nuevo:''
  if(!nuevo){
    ui.aviso364=avisoPais364(ref)
    ui.local=''
    if(!conservarComparacion)limpiarAlSalir=true
    resetZoom()
  }
}
function comparar641(){
  const doble=mapaDoble()
  if(doble&&ui.group&&(ui.section==='pres'?fuente641().k==='a':!scenarios.b.rows[ui.group]))
    distritoRedisenado317()
  ui.original=false
  ui.compare=!doble
  ui.mapSide='b'
  ui.origen641='b'
  if(ui.group&&ui.fit)centre()
}




























































  function nombres362(s,filas,{x,y,w,h,pad,scale,used,labels}){
    for(const {key,rows} of groupUnits(filas,s.map)){
      if(key==='pending')continue
      const name=nombre(s,key)
      const {anchors,box}=labelShape(rows)
      if(box.h*scale<25)continue
      const alternativas=[[name],splitName(name)].filter(Boolean)
      for(const lineas of alternativas){
        const largo=Math.max(...lineas.map(l=>measure(l,14,800)))+6
        const alto=18*lineas.length
        if(largo>Math.max(box.w*scale*1.45,70)&&rows.length!==filas.length||alto>box.h*scale)continue
        const punto=anchors.find(([px,py])=>{
          const tx=x+px*scale,ty=y+py*scale
          return tx>=largo/2+4&&tx<w-largo/2-4&&ty>pad+alto/2&&ty<h-alto/2-5&&!(host.clientWidth<=760&&tx-largo/2<130&&ty+alto/2>h-40)&&
            (tx<w-58||ty<h-90)&&used.every(([a,b,l])=>Math.abs(a-tx)>(l+largo)/2+4||Math.abs(b-ty)>alto/2+12)
        })
        if(!punto)continue
        const tx=x+punto[0]*scale
        lineas.forEach((l,i)=>{
          const ty=y+punto[1]*scale+18*(i-(lineas.length-1)/2)
          used.push([tx,ty,largo+8])
          labels.push('<text class="distrito362" x="'+tx+'" y="'+ty+'" dy=".35em">'+esc(l)+'</text>')
        })
        break
      }
    }
  }

  function escalaLocal(){
    if(!ui.group)return ''
    const tipos=new Set()
    for(const s of list()){
      for(const [code] of focusRows(s))tipos.add(type(code).toLowerCase())
    }
    return tipos.size===1?'Resultados por '+[...tipos][0]:'Resultados locales'
  }









  function refrescar(vista){
    if(!open)return
    // Los dos mapas deben calcularse con la regla del enlace desde el primer render.
    ui.model=vista?.model||modeloDe4(active)
    if(scenarios)scenarios.a.c=scenarios.a.modelos4[ui.model]
    const changed=last!==active.id
    scenarios={a:scenarios?.a||prepare(baseline,'a'),b:prepare({title:active.title,map:state},'b')}
    if(changed){
      Object.assign(ui,{original:false,compare:false,group:'',local:'',row:'',pinned:'',mapSide:'b',expanded:false})

      last=active.id
      resetZoom()
    }
    if(vista){
      Object.assign(ui,vista)
      preparar371()
      ui.origen641=vista.origen641||(ui.original||ui.group&&!scenarios.b.rows[ui.group]?'a':'b')
      if(!vista.manual4)centre()
      else ui.fit=null
    }else if(!changed && ui.group && ui.fit && list().some(s=>s.rows[ui.group]))centre()
    if(scenarios.b.equal)ui.original=ui.compare=false
    $('.seg').querySelectorAll('button').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.do==='elections')))
    $('.tools').innerHTML=accionesMapa()
    render()
  }
  let limpiarAlSalir=false
function territorioDeEntrada(){
    // Una operación o su comprobante no son una selección electoral.
    if(edit)return {group:'',local:''}
    const ref=seleccion364()
    const local=ref.unidad||''
    if(ref.scenario==='original'&&(ref.id||local)){
      // La serie original ya existe en Presidenciales y en Congreso.
      // Si ambos mapas coinciden, la interfaz electoral usa una sola serie.
      if(!particionIgual315(original,state)){
        return {group:local?original.by[local]:ref.id,local,original:false,compare:true,mapSide:'a',origen641:'a'}
      }
    }
    const group=equivalente364(ref,active)
    if(!group&&ref.id&&ref.id!=='pending'){
      return {group:'',local:'',original:false,compare:false,mapSide:'b',aviso364:avisoPais364(ref)}
    }
    return {group:group||(ref.id==='pending'&&ref.scenario===active.id?'pending':''),local,original:false,mapSide:'b',origen641:'b'}
  }























  function abrir(vista){
    if(open)return
    close()
    remember()
    open=true
    host.classList.add('voting')
    window.scrollTo(0,0)
    limpiarAlSalir=false
    const entrada=vista??territorioDeEntrada()
    if(!vista&&comparing&&host.clientWidth<=760){entrada.expanded=false;desdeComparar371(entrada)}
    refrescar({section:'pres',row:'',pinned:'',manual4:false,aviso364:'',...entrada})
    ancho371.observe(host)
  }

  function salir(){

    ancho371.disconnect()
    mapObserver.disconnect()
    dedos371.clear();drag=null
    open=false
    ui.original=false
    root.innerHTML=''
    host.classList.remove('voting')
    if(limpiarAlSalir && !edit){
      if(comparing){
        // Comparar guarda el detalle y la cámara para volver a Explorar.
        if(!previous?.edit){
          alcanceMapa4='pais'
          if(previous)Object.assign(previous,{detail:null,cx:0,cy:0,z:1})
        }
        selectTerritory(side,'')
      }else if(!pais4())volverPais4()
    }
    header()
    view()
    if(comparing)draw()
    else if(readonly)panel()
    window.scrollTo(0,0)
  }
  function metodo(){
    if(ui.section==='congress')return metodoCongreso()
    dialog('calculo','Cómo se calcula',`<p>Sumamos los votos de cada partido, comuna o departamento según los límites de tu mapa. Los porcentajes se calculan sobre los votos positivos de cada territorio.</p>
      <p>El color indica quién ganó y la intensidad, por cuántos puntos. Elegí un candidato para ver su porcentaje.</p>
      <p>Dentro de la provincia elegida ves los resultados locales. Al comparar, se resaltan los mismos territorios a ambos lados. Los límites muestran cómo se agrupan en cada mapa. Los votos son los mismos.</p>
      <p>Reagrupamos votos reales. No predecimos cómo se habría votado con otros límites.</p>
      <details class="v-method"><summary>Datos y cobertura</summary>
      <p>${cobertura()} Las unidades sin asignar cuentan en el total nacional y se muestran aparte de las provincias.</p>
      <p><a href="https://www.argentina.gob.ar/dine/resultados-electorales/elecciones-2023" target="_blank" rel="noopener">DINE · Escrutinio provisorio de 2023</a></p></details>`)
  }
  const cobertura=()=>`${fmt(actual().r.totalMapa.total)} votos en el mapa. ${datos.fueraDelMapa.map(d=>fmt(Object.values(d.votos).reduce((a,b)=>a+b,0))+' votos de '+esc(d.nombre)).join(', ')} fuera del mapa.`
  const countDistricts=s=>Object.keys(s.rows).filter(id=>id!=='pending').length
  function districts(){
    return [...new Set(list().flatMap(s=>Object.keys(s.rows)))].filter(id=>id!=='pending')
      .sort((a,b)=>cmp(districtName(a),districtName(b)))
  }






  const back=()=>action('group','',ic('left')+'Total nacional','v-back','aria-label="Volver al total nacional"')
  const locationPicker=()=>`<div class="v-place">${ui.group?back():''}${districtSelect()}</div>`
  function selectorElectoral(){
    if(!mapaDoble())return ''
    return lados371('v-sides',ui.mapSide,(k,t,attrs)=>action('surface',k,t,'',attrs))

  }






















  function compareButton(){
    if(enInicio())return ''
    if(scenarios.b.equal)return '<small class="v-same">Mismos límites que el original</small>'
    if(movil371)return ''
    return action('compare','','<i aria-hidden="true"></i><span>Comparar con el original</span>',
      'v-compare',pressed(mapaDoble()))

  }

  function render(redimensionando=false){
    preparar371()
    if(readonly&&!redimensionando)cerrarFicha4()
    if(ui.group&&!list().some(s=>s.rows[ui.group]))cambiarTerritorio()
    if(ui.local&&!list().some(s=>s.map.by[ui.local]===ui.group))cambiarTerritorio(actual().map.by[ui.local],ui.local)
    if(ui.row&&!list().some(s=>s.rows[ui.row]))ui.row=''
    if(ui.pinned&&!list().some(s=>s.rows[ui.pinned]))ui.pinned=''
    if(!mapaDoble())ui.mapSide=actual().k
    const focus=document.activeElement
    const key=focus?.dataset.ek, val=focus?.value
    const details=[...root.querySelectorAll('details[open]')].map(el=>el.dataset.disclosure)
    mapObserver.disconnect()
    dedos371.clear();drag=null
    const b=scenarios.b
    root.innerHTML=`<div class="e-nav">
      ${tabs('section','Análisis',[['pres','Presidenciales','vote'],['congress','Congreso','house']],'e-main')}
      <div class="controles312">${compareButton()}${sq('metodo','info','Cómo se calcula','title="Cómo se calcula" aria-haspopup="dialog"')}</div></div>

      ${ui.aviso364?`<div class="e-warning aviso364" aria-live="polite">${esc(ui.aviso364)}</div>`:''}
      ${selected.size&&!readonly&&!ui.original?'<div class="e-warning">Se muestra el último mapa confirmado. Tu selección sigue en Rediseñar.</div>':''}
      ${!ui.original&&b.rows.pending?`<div class="e-warning">Borrador parcial · ${fmt(b.r.pendientes.unidades)} unidades sin asignar · ${fmt(b.r.pendientes.total)} votos incluidos en el total nacional.</div>`:''}
      ${ui.section==='pres'?presidenciales():congreso()}`
    for(const d of root.querySelectorAll('details'))d.open=details.includes(d.dataset.disclosure)
    if(ui.section==='pres')drawMaps()
    if(key && !focus.isConnected){
      const nodes=[...root.querySelectorAll('[data-ek]')]
      const next=nodes.find(n=>n.dataset.ek===key&&n.value===val)||
        nodes.find(n=>n.matches('select[data-ek=group]'))
      next?.focus({preventScroll:true})
    }
  }
  function presidenciales(){
    const win=ui.layer==='win'
    const legend=`<div class="v-candidates" role="group" aria-label="Colorear el mapa">
      ${action('layer','win','Ganadores','',pressed(win))}
      ${ids.map(id=>action('layer',id,punto(id)+f[id].apellido,'',pressed(!win&&ui.force===id))).join('')}
      </div><div class="v-scale">${win?`Ventaja en puntos ${['< 5','5–10','10–20','20–30','30+'].map((t,i)=>`<span><i style="background:${shade('#415575',i)}"></i>${t}</span>`).join('')}`:
        `Voto a ${f[ui.force].apellido} · 0 % <i class="e-gradient" style="--tone:${color(ui.force)}"></i> 60 % o más`}</div>`
    const neutral=new Set()
    for(const s of list()){
      const local=new Set(focusRows(s).map(u=>u[0]))
      const note=reason=>{if(reason&&(win||reason!=='Empate'))neutral.add(reason)}
      for(const [k,rows] of Object.entries(s.rows)){
        if(rows.some(([code])=>!local.has(code)))note(estado(resultado(s,k),k==='pending'))
      }
      for(const code of local)note(estado(localResult(code)))
    }
    return `<div class="e-pres ${ui.expanded?'sheet-up':''}">
      <aside class="e-panel">${panelElectoral()}</aside>
      <div class="e-canvas">
        <div class="e-maps ${mapaDoble()?'is-pair':''}">
        ${selectorElectoral()}
        ${list().map(s=>`<div data-frame="${s.k}" class="e-frame ${s.k===ui.mapSide?'on':''}">
        ${mapaDoble()?`<div class="e-caption"><strong>${s.k==='a'?'Antes':'Después'}</strong><span>${esc(s.name)}</span></div>`:''}
          <svg class="e-map" data-map="${s.k}" role="img" aria-label="Mapa electoral · ${esc(s.name)}"></svg>
          ${pin(s)}
        </div>`).join('')}
        ${encuadre371('control641',action('zoom','reset',ic('fit')+' Ver país'),
          ui.group?action('zoom','center',ic('focus')+' Centrar'):'')}



        <div class="e-zoom">${[['in','plus','Acercar'],['out','minus','Alejar']].map(([id,icon,label])=>action('zoom',id,ic(icon),'','aria-label="'+label+'" title="'+label+'"')).join('')}</div>
        <div class="e-tip" hidden></div></div>
        <div class="e-legend">${ui.group?`<b class="v-level">${escalaLocal()}</b>`:''}${legend}${neutral.size?'<span>'+punto('')+[...neutral].join(' · ')+'</span>':''}</div>
      </div></div>`
  }
  function pin(s){
    if(s.k!=='b'||ui.group||!s.moves.length)return ''
    const [code]=s.moves[0], target=s.map.by[code]
    if(target==='pending'||!s.moves.every(([k])=>s.map.by[k]===target))return ''
    const ids=s.moves.map(u=>u[0])
    if(mainRegion(ids).length!==ids.length)return ''
    const box=bounds(ids,true)
    if(Math.max(box.w,box.h)>2200)return ''
    return action('group',target,esc(nombre(s,target))+ic('right'),'e-pin')
  }
  function tagDistrito(id){
    if(!id||id==='pending'||!mapaDoble())return ''
    const a=scenarios.a,b=scenarios.b
    if(a.rows[id]&&b.rows[id])return ''
    const nuevo=!!b.rows[id], otro=nuevo?a:b
    const rows=(nuevo?b:a).rows[id]
    const names=[...new Set(rows.map(([code])=>nombre(otro,otro.map.by[code])))]
    const namesText=names.slice(0,3).map(esc).join(', ')+(names.length>3?' y otros distritos':'')
    const count=territorios361(rows)

    return `<p class="v-context">${nuevo?'Nuevo distrito · '+count+' de '+namesText:'Distrito anterior · Su territorio pasó a '+namesText}.</p>`
  }
  function panelElectoral(){
    const {id,local,r}=resultadosVista(ui)
    const {a,b}=scenarios

    const win=f[r.ganador]
    const highlight=ui.layer==='who'?ui.force:r.ganador
    const nacional=()=>{
      const changed=ids.filter(k=>ganados(a,k)!==ganados(b,k))
      const count=countDistricts(a)===countDistricts(b)?'':`${countDistricts(a)} → ${countDistricts(b)} distritos · `
      const flips=Object.keys(a.r.provincias).filter(k=>nombre(a,k)===nombre(b,k)&&a.r.provincias[k].ganador&&b.r.provincias[k]?.ganador&&a.r.provincias[k].ganador!==b.r.provincias[k].ganador)
      const detalle=changed.length?changed.map(k=>`${f[k].apellido} ${ganados(a,k)} → ${ganados(b,k)}`).join(' · '):
        flips.length?'Cambió el ganador en '+flips.map(k=>esc(districtName(k))).join(', '):'Mismo reparto de distritos por fuerza'
      return `<strong>${changed.length?'Distritos ganados · ':''}${detalle}</strong><span>${count}Los votos nacionales se mantienen.</span>`
    }
    const outcome=()=>{
      if(r.cobertura!=='completa')return `<strong>Cobertura insuficiente</strong><span>${r.conDatos} de ${r.unidades} unidades con datos. Sólo se muestran los votos disponibles.</span>`
      if(!local&&id==='pending')return `<strong>Sin asignar</strong><span>${fmt(r.total)} votos incluidos en el total nacional.</span>`
      if(!r.positivos)return 'Sin votos positivos'
      if(r.empate.length){
        const empatados=r.empate.map(k=>f[k].apellido).join(' y ')
        const elegido=ui.layer==='who'?f[highlight].apellido+' · '+pct(r.ranking.find(x=>x.id===highlight).porcentaje)+' · ':''
        return `<strong>${elegido}Empate en el primer puesto</strong><span>${empatados} · 0,00 puntos de diferencia</span>`
      }
      if(ui.layer==='win'&&!id&&mapaDoble()&&!b.rows.pending)return nacional()
      const lead=decimal(r.margenPuntos)

      if(ui.layer==='who'){
        const row=r.ranking.find(x=>x.id===highlight)
        const puesto=1+r.ranking.filter(x=>x.votos>row.votos).length
        const estado=`${f[highlight].apellido} · ${pct(row.porcentaje)} · ${puesto}.º puesto`
        const frase=
          puesto===1?`${lead} puntos sobre ${f[r.ranking[1].id].apellido}`:
          `A ${decimal(r.ranking[0].porcentaje-row.porcentaje)} puntos de ${win.apellido}`
        return `<strong>${estado}</strong><span>${frase}</span>`
      }

        const row=r.ranking[0]
        return `<div class="e-rank v-first">
          <div><b>${win.candidato}</b><strong>${pct(row.porcentaje)}</strong></div>
          <div class="e-meter"><i style="width:${row.porcentaje}%;background:${color(r.ganador)}"></i></div>
          <div><small>${win.partido}</small><small>${fmt(row.votos)}</small></div>
          <span>${lead} puntos sobre ${f[r.ranking[1].id].apellido}</span></div>`





    }


    const localHeader=local?`<nav class="v-crumbs" aria-label="Ubicación">${action('group','','Argentina')} › ${action('group',distrito641(),esc(nombre(visible(),id)))} › <b>${esc(unit[local][1])}</b></nav>`:locationPicker()
    const conteo=id?'':`<details data-disclosure="wins"><summary>Distritos ganados por fuerza</summary>
      ${mapaDoble()?'<small>Antes → Después</small>':''}
      ${ids.map(k=>`<div class="e-line">${f[k].partido}<b>${list().map(t=>ganados(t,k)).join(' → ')}</b></div>`).join('')}
      ${['Empate','Cobertura insuficiente','Sin votos positivos'].map(label=>{
        const counts=list().map(t=>Object.values(t.r.provincias).filter(p=>p.unidades&&estado(p)===label).length)
        return counts.some(Boolean)?`<div class="e-line">${label}<b>${counts.join(' → ')}</b></div>`:''
      }).join('')}</details>`
    const ranking=




      r.ranking.filter(row=>!win||ui.layer==='who'||row.id!==r.ganador||(!id&&mapaDoble()&&!b.rows.pending)).map(row=>`<div class="e-rank ${row.id===highlight?'v-marked':''}">
        <div>${punto(row.id)}<b>${f[row.id].candidato}</b><strong>${pct(row.porcentaje)}</strong></div>
        <div class="e-meter"><i style="width:${row.porcentaje||0}%;background:${color(row.id)}"></i></div>
        <div><small>${f[row.id].partido}</small><small>${fmt(row.votos)}</small></div></div>`).join('')
    const filas=local?[unit[local]]:id?visible().rows[id]:units
    const lado=mapaDoble()&&id?(visible().k==='a'?'Antes · ':'Después · '):''
    const alcance=lado+(local?type(local):id?unitCount(filas):'País')
    const habitantes=fmt(sum(filas,2))




    return `<div class="v-panel-head">
      ${action('expand','',`<span>${ui.expanded?'Ampliar mapa':'Ampliar ficha'}</span>`+ic('down'),'v-grip',`aria-expanded="${ui.expanded}"`)}
      ${fecha317}<div class="baseVotos">Porcentajes sobre votos positivos</div>
      ${localHeader}
      <h3 class="alcance315">${alcance} · ${habitantes} hab.</h3>
      <div class="e-leader" aria-live="polite" style="--stripe:${color(highlight)}">${outcome()}</div>


      </div>
      ${ranking}
      ${local?'':id?unidades(id):ui.original?'':diferencias()}
      <details data-disclosure="votes"><summary>${fmt(r.positivos)} votos positivos · Ver detalle</summary>
        <table class="e-table"><thead><tr><th>Categoría</th><th>Votos</th></tr></thead><tbody>
        ${[...datos.otros,'total'].map(k=>{


          const n=x=>k==='total'?x.total:x.votos?.[k]
          return `<tr><th>${f[k]?.apellido||(k[0].toUpperCase()+k.slice(1).toLowerCase())}</th><td>${fmt(n(r))}</td></tr>`
        }).join('')}</tbody></table>
      </details>
      ${conteo}
      <div class="e-source">DINE · Escrutinio provisorio de 2023.${!id?' '+cobertura():''}</div>`
  }
  function unidades(id){
    const rows=visible().rows[id].slice().sort((a,b)=>cmp(a[1],b[1]))
    const tipos=new Set(rows.map(([code])=>type(code).toLowerCase()))
    const nivel=tipos.size===1?[...tipos][0]:'territorio'
    return '<details data-disclosure="units-'+visible().k+'-'+id+'"><summary>Ver resultados por '+nivel+'</summary>'+
      (rows.length>8?'<input class="v-search" placeholder="Buscar por nombre o código" aria-label="Buscar por nombre o código" type="search">':'')+
      '<div class="v-rows">'+rows.map(([code,n])=>{
        const r=localResult(code),k=ui.layer==='who'?ui.force:r.ganador
        const ganador=estado(r)||(f[k].apellido+' · '+pct(100*r.votos[k]/r.positivos))
        return action('inspect',code,'<b>'+esc(n)+'</b><small>'+esc(ganador)+'</small>','e-unit')
      }).join('')+'</div><small class="v-empty" hidden>Sin coincidencias</small></details>'





















  }
  function diferencias(){
    const {a,b}=scenarios,id=ui.group
    const dif=b.moves.filter(([k])=>!id||[a.map.by[k],b.map.by[k]].includes(id))
    if(!dif.length)return ''
    const switches=Object.keys(a.r.provincias).filter(k=>nombre(a,k)===nombre(b,k)&&(!id||k===id)&&a.r.provincias[k].ganador&&
      b.r.provincias[k]?.ganador&&a.r.provincias[k].ganador!==b.r.provincias[k].ganador)
    return `<details data-disclosure="moves-${id}"><summary>Ver ${territorios361(dif)} que ${dif.length===1?"cambia":"cambian"} de distrito</summary>
      ${switches.map(k=>action('group',k,esc(nombre(b,k))+' · '+f[a.r.provincias[k].ganador].apellido+' → '+f[b.r.provincias[k].ganador].apellido,'e-jump')).join('')}
      <div class="v-rows">${dif.map(([k,n])=>action('inspect',k,`<b>${esc(n)}</b><small>${esc(nombre(a,a.map.by[k]))} → ${esc(nombre(b,b.map.by[k]))}</small>`,'e-unit')).join('')}</div></details>`
  }
  function shade(tone,step){
    return `color-mix(in srgb, ${tone} ${[36,52,68,84,100][step]}%, white)`
  }
  function paintResult(r){
    if(!r || r.cobertura!=='completa'|| !r.positivos) return color('')
    if(ui.layer==='win'){
      const m=r.margenPuntos
      return r.ganador?shade(color(r.ganador),m<5?0:m<10?1:m<20?2:m<30?3:4):color('')
    }
    return tonoVoto(ui.force,r.ranking.find(x=>x.id===ui.force).porcentaje)
  }
function drawMaps(){
  const {rows,ids:foco}=area641(fuente641().map,ui.group)
  for(const surface of root.querySelectorAll('.e-map')){
    const s=scenarios[surface.dataset.map],by=s.map.by
    function tile([id,,,,d],fill){
      return '<path data-code="'+id+'" d="'+d+'" fill-rule="evenodd" fill="'+fill+'" stroke="'+fill+'" stroke-width=".85" vector-effect="non-scaling-stroke"/>'
    }
    const districts=Object.entries(s.rows).map(([k,grupo])=>{
      const fill=k==='pending'?color(''):paintResult(s.r.provincias[k])
      const paths=grupo.filter(([code])=>!foco.has(code)).map(u=>tile(u,fill)).join('')
      return paths?'<g data-district="'+esc(k)+'">'+paths+'</g>':''
    }).join('')
    let provincias='',perimetro='',internas='',departamentos=''
    for(const [i,j,d] of front){
      const dentro=foco.has(i)
      if(dentro!==foco.has(j))perimetro+=d
      else if(dentro){
        if(by[i]!==by[j])internas+=d
        else departamentos+=d
      }else if(by[j]&&by[i]!==by[j])provincias+=d
    }
    const locales=rows.map(u=>tile(u,paintResult(localResult(u[0])))).join('')
    const sel=locales?'<g class="v-focused" data-district="'+esc(ui.group)+'" data-origin="'+fuente641().k+'">'+locales+'</g>':''
    surface.innerHTML='<g class="e-world"><path fill="var(--land)" d="'+land+'"/><path fill="var(--river)" d="'+isles+'"/>'+
      '<path d="'+grid+'" stroke="var(--coast)" opacity=".14" vector-effect="non-scaling-stroke"/>'+
      '<g class="contexto641" opacity="'+(rows.length?'.18':'1')+'">'+districts+limite641(provincias)+'</g>'+sel+
      outline(departamentos,'white',.85,'class="v-inside" stroke-opacity=".7" pointer-events="none"')+
      bordeInterno641(internas)+limite641(perimetro,true)+
      (ui.local?'<g class="v-local-outline">'+limite641(unit[ui.local][4],true)+'</g>':'')+
      '</g><g class="e-labels" pointer-events="none"></g>'
    mapObserver.observe(surface)
  }
  positionMaps()
}






































  function positionMaps(){
    for(const surface of root.querySelectorAll('.e-map')){
      const s=scenarios[surface.dataset.map], w=surface.clientWidth,h=surface.clientHeight
      if(!w||!h)continue
      const movil=host.clientWidth<=760
      const movilEscala=movil?escalaMovil371(w,h,mapaDoble()):null
      const pad=movil?movilEscala.margen:mapaDoble()?48:6,pie=movil?movilEscala.margen:46
      const baseScale=movil?movilEscala.base:Math.min((w-14)/17900,Math.max(32,h-12-pad-pie)/34200)
      if(ui.fit&&movil)Object.assign(ui,centroMovil371(w,movilEscala,ui.fit,!!ui.local))
      else if(ui.fit){


        const fitScale=Math.min((w-24)/Math.max(1,ui.fit.w),Math.max(32,h-pad-pie-12)/Math.max(1,ui.fit.h))
        ui.zoom=Math.max(1,Math.min(180,.87*fitScale/baseScale))
      }
      
      const scale=baseScale*ui.zoom
      surface.dataset.scale=scale
      const x=w/2-ui.x*scale,y=(h+pad-pie)/2-ui.y*scale
      const pin=surface.parentElement.querySelector('.e-pin')
      if(pin){
        const [code]=s.moves[0],b=bounds(s.moves.map(u=>u[0]),true)
        const left=x+b.x*scale,top=y+b.y*scale
        pin.hidden=ui.zoom>1 || left<0 || left>w || top<0 || top>h
        pin.style.left=left+'px'
        pin.style.top=top+'px'
        pin.classList.toggle('e-pin-left',left>w-pin.offsetWidth-24)
        pin.title=nombre(s,s.map.by[code])
      }
      surface.querySelector('.e-world').setAttribute('transform',`translate(${x},${y}) scale(${scale})`)
      const labels=[],used=[]
      const rowsLocal=focusRows(s)
      if(rowsLocal.length&&!ui.local)nombres362(s,rowsLocal,{x,y,w,h:h-pie,pad,scale,used,labels})
      const priorizar362=rowsLocal.length&&!ui.local&&ui.fit








      const entries=rowsLocal.length?rowsLocal.map(u=>[u[0],[u]]).sort(([a],[b])=>Number(b===ui.local)-Number(a===ui.local)):Object.entries(s.rows)
      for(const [id,rows] of entries){
        if(priorizar362)break
        if(rows.length===0||rows.length>180 && id==='pending')continue
        const {box,anchors}=labelShape(rows)
        const name=rowsLocal.length?unit[id][1]:nombre(s,id),len=measure(name,11,650)
        if(id===ui.local){
          const [px,py]=anchors[0]||[box.x,box.y],tx=x+px*scale,ty=y+py*scale
          if(tx>=0&&tx<w&&ty>=0&&ty<h){
            const l=Math.min(w-12,Math.ceil(len*1.3))
            const cx=Math.max(6+l/2,Math.min(w-l/2-6,tx)),cy=Math.max(pad+8,Math.min(h-pie-12,ty))
            used.push([cx,cy,l])
            labels.push('<text class="distrito362" x="'+cx+'" y="'+cy+'" dy=".35em" '+(l===w-12?'textLength="'+l+'" lengthAdjust="spacingAndGlyphs"':'')+'>'+esc(name)+'</text>')
          }
          continue
        }
        if(box.w*scale<len*.94||box.h*scale<21)continue
        const [px,py]=anchors[0]||[box.x,box.y]
        const tx=x+px*scale,ty=y+py*scale
        if(tx<len/2||ty<pad+4||tx>w-len/2||ty>h-pie-10||used.some(([a,b,l])=>Math.abs(a-tx)<(len+l)/2+5&&Math.abs(b-ty)<16))continue
        used.push([tx,ty,len])
        labels.push(`<text x="${tx}" y="${ty}" dy=".35em">${esc(name)}</text>`)
      }
      surface.querySelector('.e-labels').innerHTML=labels.join('')
    }
  }
  const mapObserver=new ResizeObserver(()=>positionMaps())
  function centre(){
    const rows=visible().rows[ui.group]
    if(!rows || ui.group==='pending') return resetZoom()
    const b=bounds(ui.local?[ui.local]:rows.map(u=>u[0]),true)
    ui.fit=b
    ui.x=b.x;ui.y=b.y
  }
  function magnify(ratio,dx=0,dy=0){
    ui.fit=null
    if(movil371){
      Object.assign(ui,ampliarMovil371(ui.x,ui.y,ui.zoom,ratio,dx,dy))
      return positionMaps()
    }
    const old=ui.zoom
    ui.zoom=Math.max(1,Math.min(180,ui.zoom*ratio))
    ui.x+=dx*(1-old/ui.zoom)
    ui.y+=dy*(1-old/ui.zoom)
    if(ui.zoom===1)resetZoom()
    positionMaps()
  }
  root.addEventListener('wheel',e=>{
    const surface=e.target.closest('.e-map')
    if(!surface || (host.clientWidth<=760&&!e.ctrlKey))return
    e.preventDefault()
    const b=surface.getBoundingClientRect()
    magnify(Math.exp(-e.deltaY*.002),(e.clientX-b.left-b.width/2)/surface.dataset.scale,(e.clientY-b.top-b.height/2)/surface.dataset.scale)
  },{passive:false})
  root.addEventListener('pointerdown',e=>{
    const el=e.target.closest('.e-map')
    if(!el||e.button!==0)return
    if(movil371&&e.pointerType==='touch'){
      dedos371.set(e.pointerId,{x:e.clientX,y:e.clientY})
      if(dedos371.size>1){
        drag=null
        el.setPointerCapture(e.pointerId)
        distancia371=pellizco371(dedos371,0)
        return
      }
    }
    drag={el,x:e.clientX,y:e.clientY,code:e.target.dataset.code,local:!!e.target.closest('.v-focused'),x0:ui.x,y0:ui.y,id:e.pointerId}
    el.setPointerCapture(e.pointerId)
    $('.e-tip').hidden=true
  })
  root.addEventListener('pointermove',e=>{
    const el=e.target.closest('.e-map'), tip=$('.e-tip')
    if(!tip)return
    tip.hidden=true
    if(!el)return
    if(dedos371.has(e.pointerId)){
      dedos371.set(e.pointerId,{x:e.clientX,y:e.clientY})
      if(dedos371.size===2){
        const r=el.getBoundingClientRect()
        distancia371=pellizco371(dedos371,distancia371,r,(f,x,y)=>
          magnify(f,(x-r.width/2)/el.dataset.scale,(y-r.height/2)/el.dataset.scale))
        return
      }
    }
    if(drag && drag.id===e.pointerId){
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y
      if(Math.hypot(dx,dy)>4)drag.moved=true
      if(drag.moved){
        ui.fit=null
        Object.assign(ui,limitarMovil371(drag.x0-dx/el.dataset.scale,drag.y0-dy/el.dataset.scale,ui.zoom,false))

        positionMaps()
      }
      return
    }
    const code=e.target.dataset.code
    if(!code||e.pointerType==='touch')return
    const s=scenarios[el.dataset.map],k=s.map.by[code], local=!!e.target.closest('.v-focused')
    const r=local?localResult(code):resultado(s,k)
    const reason=estado(r,!local&&k==='pending')
    const text=ui.layer==='who'&&(!reason||reason==='Empate')?f[ui.force].apellido+' · '+pct(100*r.votos[ui.force]/r.positivos):
      reason||f[r.ganador].apellido+' · '+pct(r.ranking[0].porcentaje)+' · +'+fmt(r.margenPuntos,2)+' pts.'
    tip.textContent=(local?unit[code][1]:nombre(s,k))+' · '+text
    tip.hidden=false
    const b=$('.e-maps').getBoundingClientRect()
    tip.style.left=Math.max(6,Math.min(b.width-tip.offsetWidth-6,e.clientX-b.left+12))+'px'
    tip.style.top=Math.max(4,e.clientY-b.top-tip.offsetHeight-12)+'px'
  })
  root.addEventListener('pointerleave',()=>{if($('.e-tip'))$('.e-tip').hidden=true})
  root.addEventListener('pointercancel',e=>{dedos371.delete(e.pointerId);drag=null})
  root.addEventListener('pointerup',e=>{
    dedos371.delete(e.pointerId)
    if(!drag||drag.id!==e.pointerId)return
    const {code,el,moved,local}=drag
    drag=null
    if(moved||!code)return

    const k=scenarios[el.dataset.map].map.by[code]
    cambiarTerritorio(local?ui.group:k,local?code:'',local?visible().k:el.dataset.map)
    ui.mapSide=el.dataset.map
    render()
    showPanel()
  })
  function metodoCongreso(){
    const dip=ui.chamber!=='sen',sen=ui.chamber!=='dip',fixed=ui.model==='fixed'
    const regla=ui.model==='national'?
      'Redistribuimos las 257 bancas entre todos los distritos según el Censo 2022, con un mínimo de cinco por distrito. También se recalcula el mapa original.':
      fixed?
      'Conservamos las 257 bancas. Si cambian los límites, repartimos las bancas de las provincias involucradas según su población, con un mínimo de cinco por distrito.':
      'Aplicamos la regla de población de la Ley 22.847 al Censo 2022. La cantidad total de bancas puede cambiar.'
    const ley='La Ley 22.847 cuenta un diputado cada 161.000 habitantes y otro si sobran al menos 80.500. Suma tres por distrito y garantiza un mínimo de cinco.'
    const detalles=ui.model==='national'?
      'Es una simulación. Asignamos cinco bancas a quienes quedan por debajo del mínimo y recalculamos las cuotas restantes. Las bancas que sobran se asignan por mayores restos.':
      fixed?
      'El ajuste local es una hipótesis del simulador. Repartimos por mayores restos dentro de cada conjunto de provincias conectadas por traslados. Si faltan bancas para el mínimo, las tomamos de las que superan el piso en todo el país, en proporción a ese excedente.':
      'Omitimos el piso histórico de 1976. Con los límites originales, este cálculo da 359 diputados frente a las 257 bancas de referencia.'
    dialog('calculo','Cómo se calcula',`<p><b>${simulacion}</b></p>${dip?'<h3>'+modelos[ui.model]+'</h3>':''}
      <p>Suponemos que cada persona votó por la misma fuerza para presidente y para ambas cámaras. Se renuevan todas las bancas a la vez.</p>
      ${dip?`<p><b>Diputados.</b> ${regla} En cada distrito distribuimos las bancas entre las fuerzas por D’Hondt, sin umbral.</p>`:''}
      ${sen?'<p><b>Senado.</b> Cada distrito con territorio elige tres senadores. La primera fuerza recibe dos bancas y la segunda recibe una.</p>':''}
      <details class="v-method"><summary>${dip?'Ley y detalles del reparto':'Detalles del reparto'}</summary>
        ${dip?`<p>${ui.model==='census'?ley:''} ${detalles}</p>
        <p>Para D’Hondt dividimos los votos de cada fuerza por 1, 2, 3 y así sucesivamente. Ganan los cocientes más altos, sin redondear.</p>`:''}
        <p>La mayoría absoluta requiere más de la mitad de las bancas. Si faltan datos o un empate impide adjudicar una banca, queda sin resolver.</p>
        <p><a href="https://www.argentina.gob.ar/dine/resultados-electorales/elecciones-2023" target="_blank" rel="noopener">DINE 2023</a>
        ${dip?' · <a href="https://www.argentina.gob.ar/normativa/nacional/ley-22847-195989/texto" target="_blank" rel="noopener">Ley 22.847, art. 3</a> · <a href="https://www4.hcdn.gob.ar/archivos/genero/archivos/InfDemocraciaParitaria2021.pdf#page=27" target="_blank" rel="noopener">Bancas por distrito</a>':''}
        ${sen?' · <a href="https://www.argentina.gob.ar/normativa/nacional/ley-24467-804/texto" target="_blank" rel="noopener">Constitución, art. 54</a>':''}</p>
      </details>`)
  }
  function congreso(){
    const territory=ui.chamber==='districts'
    const sen=ui.chamber==='sen'
    const {error,ajuste}=actual().c
    const aviso=sen?'':error|| (ajuste?`Para asegurar el mínimo de cinco, ${ajuste===1?'se redistribuyó una banca':'se redistribuyeron '+ajuste+' bancas'} entre distritos a nivel nacional.`:'')
    const modelo=sen?'':selectorModelo4()
    return `<div class="e-congress"><div class="e-inner">

      <div class="e-options">${tabs('chamber','Vista del Congreso',Object.entries(camaras))}
      ${modelo}</div>

      <div class="simula">${fecha317}<div class="baseVotos">Simulación de bancas con esos votos · Renovación total</div></div>
      ${aviso?`<div class="e-warning" role="status">${aviso}</div>`:''}
      ${territory?territorio():!sen&&error?'':politica()}
      </div></div>`
  }
  function datosCamara(cam){
    const total=cam==='dip'?'diputados':'senadores'
    return list().map(s=>{
      const d=s.c.pais
      if(!d||!d[total])return null
      const asignadas=d[cam], n=d[total]
      const top=Math.max(...Object.values(asignadas))
      const leaders=ids.filter(k=>asignadas[k]===top)
      return {s,n,asignadas,leaders,top,maj:Math.floor(n/2)+1,faltan:n-ids.reduce((a,k)=>a+asignadas[k],0)}
    }).filter(Boolean)
  }
  function politica(){
    if(!countDistricts(actual()))return '<div class="e-card">Todavía no hay distritos con territorio.</div>'
    const info=datosCamara(ui.chamber)
    if(!info.length)return '<div class="e-card">Todavía no hay distritos con territorio.</div>'
    const compare=info.length===2
    const {keys,valor,share}=distribucion(info)
    const resultadoActual=info.at(-1)
    const {leaders,maj,top}=resultadoActual
    function conclusion(){
      if(list().some(s=>s.rows.pending))return '<p class="v-context">Reparto parcial. La mayoría se calculará al completar el mapa.</p>'
      if(info.some(x=>x.faltan))return '<p class="v-context">Hay bancas sin resolver. La mayoría queda pendiente.</p>'
      if(leaders.length!==1)return '<p class="v-context">Empate entre las primeras fuerzas.</p>'
      const k=leaders[0],gap=maj-top
      const verbo=compare&&valor(info[0],k)!==top?`pasa de ${valor(info[0],k)} a ${top}`:'tiene '+top
      const texto=gap<=0?'Alcanza la mayoría absoluta.':`Le ${gap===1?'falta una banca':'faltan '+gap+' bancas'} para la mayoría.`
      return `<p class="v-majority" style="--stripe:${color(k)}"><b>${f[k].partido} ${verbo} bancas.</b> ${texto}</p>`
    }
    const shared=compare&&info[0].n===info[1].n&&!info.some(x=>x.s.rows.pending||x.faltan)
    const size=x=>`${x.n} bancas${x.s.rows.pending||x.faltan?'':' · Mayoría con '+x.maj}`
    const barra=x=>`<div class="e-block"><div class="e-line"><strong>${compare?(x.s.k==='a'?'Antes':'Después'):x.s.rows.pending?'Total parcial':'Total nacional'}</strong>
      ${shared?'':`<span>${size(x)}</span>`}</div>
      <div class="e-stack">${keys.filter(k=>valor(x,k)>0).map(k=>`<div style="width:${share(x,k)}%;background:${color(k)};color:${k==='132'?'#152740':'white'}" title="${f[k]?.partido||'Sin resolver'} · ${valor(x,k)}">${share(x,k)>6?valor(x,k):''}</div>`).join('')}</div></div>`
    const porc=n=>n.toLocaleString('es-AR',{minimumFractionDigits:1,maximumFractionDigits:1})+' %'
    const table=`<table class="e-table v-seats"><thead><tr><th>Fuerza</th>${compare?'<th>Antes</th><th>Después</th><th>Cambio</th>':'<th>Bancas</th>'}</tr></thead><tbody>
      ${keys.map(k=>{
        const [a,b]=info
        const delta=compare?valor(b,k)-valor(a,k):0
        return `<tr><th>${punto(k)}${f[k]?.partido||'Sin resolver'}</th>${info.map(x=>`<td><b>${valor(x,k)}</b> <small>${porc(share(x,k))}</small></td>`).join('')}
        ${compare?`<td class="${delta>0?'e-up':delta<0?'e-down':''}">${delta?signo(delta):'—'}</td>`:''}</tr>`
      }).join('')}</tbody></table>`
    return `<h2 class="titulo315">País · ${camaras[ui.chamber]}</h2><div class="e-card">${conclusion()}${shared?`<div class="v-common">${size(resultadoActual)}</div>`:''}${info.map(barra).join('')}${table}</div>`
  }
  function territorio(){
    const rows=ordenDistritos(ui), partial=list().some(s=>s.rows.pending)
    const cuantos=list().map(countDistricts)
    const n=cuantos.length===2&&cuantos[0]!==cuantos[1]?cuantos.join(' → '):cuantos[0]
    const summary=[[partial?'Hab. asignados':'Habitantes',s=>s.c.pais.poblacion],['Diputados',s=>s.c.pais.diputados],
      ['Senadores',s=>s.c.pais.senadores]].map(([label,get])=>{
        const [a,b]=list().map(get)
        return `<div><span>${label}</span><b>${a==null?'—':fmt(a)}${mapaDoble()&&a!==b?' → '+(b==null?'—':fmt(b)):''}</b></div>`
      }).join('')
    function cell(id,key){
      if(key==='diputados' && actual().c.error)return '<td>—</td>'
      const [a,b]=list().map(s=>s.c.distritos[id]?.[key])
      if(mapaDoble()&&b==null)return `<td>—<small>Antes ${fmt(a)}</small></td>`
      const delta=b-a
      return `<td>${fmt(b??a)}${delta?`<small class="${delta>0?'e-up':'e-down'}">${signo(delta)}</small>`:''}</td>`
    }
    return `<h2 class="titulo315">País · ${n} ${n===1?'distrito':'distritos'}</h2>
      <div class="v-totals">${summary}</div>
      <h2 class="titulo315">Resultados por distrito</h2>
      <p class="e-note">${mapaDoble()?'Valores de «Después» y cambio respecto de «Antes». ':''}${ui.row?'':'Elegí una provincia para ver las bancas por fuerza.'}</p>
      <div class="e-card v-territory"><table class="e-table v-overview"><thead><tr><th>Provincia</th><th>Población</th><th><span class="larga391">Diputados</span><abbr title="Diputados">Dip.</abbr></th><th><span class="larga391">Senadores</span><abbr title="Senadores">Sen.</abbr></th></tr></thead>
      <tbody>${rows.map(id=>`<tr class="v-province" data-row="${esc(id)}"><th>${action('row',id,ic('right')+esc(districtName(id)),'link',`aria-expanded="${ui.row===id}"`)}
      ${mapaDoble()&&!scenarios.a.rows[id]?'<small>Nueva</small>':mapaDoble()&&!scenarios.b.rows[id]?'<small>Anterior</small>':''}</th>${['poblacion','diputados','senadores'].map(k=>cell(id,k)).join('')}</tr>
      ${id===ui.row?detalleTerritorial(id,partial):''}`).join('')}</tbody></table>
      ${rows.length?'':'Sin distritos asignados.'}</div>`
  }
  function repartoLocal(data,id){
    const {distritos,valor}=bancasDistrito(data,id)
    function celda(cam,k){
      const values=distritos.map(d=>valor(d,cam,k)??'—')
      return values.length===2&&values[0]!==values[1]?
        `<span class="v-change">${values[0]} → </span><b>${values[1]}</b>`:`<b>${values[0]}</b>`
    }
    const keys=[...ids,'?'].filter(k=>distritos.some(d=>valor(d,'dip',k)||valor(d,'sen',k)))
    const row=k=>`<tr><th scope="row">${k?punto(k)+(f[k]?.partido||'Sin resolver'):'Total'}</th>
      <td>${celda('dip',k)}</td><td>${celda('sen',k)}</td></tr>`
    return `<table class="v-breakdown" aria-label="Bancas por fuerza en ${esc(districtName(id))}">
      <thead><tr><th>Fuerza</th><th>Diputados</th><th>Senadores</th></tr></thead>
      <tbody>${keys.map(row).join('')}</tbody><tfoot>${row('')}</tfoot></table>`
  }
  function detalleTerritorial(id,partial){
    const {data,sinCambios}=serieDistrito(id)
    const moved=ui.local&&!ui.original&&scenarios.a.map.by[ui.local]!==scenarios.b.map.by[ui.local]
    const context=ui.local&&actual().map.by[ui.local]===id?
      `<p class="v-context">${esc(unit[ui.local][1])} · ${moved?[scenarios.a,scenarios.b].map(s=>esc(nombre(s,s.map.by[ui.local]))).join(' → '):'Bancas de '+esc(districtName(id))}</p>`:''
    const label=sinCambios?'Sin cambios':data.length===2?'Antes → Después':''
    const metrics=metricasDistrito(id,partial)
    return `<tr class="v-extra"><td colspan="4">
      <h3 class="distrito315">Distrito · ${esc(districtName(id))}</h3>
      ${data.length===2&&nombre(data[0],id)!==nombre(data[1],id)?
        '<p class="v-context">Antes · '+esc(nombre(data[0],id))+' → Después · '+esc(nombre(data[1],id))+'</p>':''}
      ${context||tagDistrito(id)}
      ${label?`<div class="v-detail-head">${label}</div>`:''}
      ${repartoLocal(data,id)}
      <div class="v-metrics" style="--cols:${data.length}">
      ${data.length===2?'<span></span><b>Antes</b><b>Después</b>':''}
      ${metrics.map(([label,value])=>`<span>${label}</span>${data.map(s=>`<b>${value(s.c.distritos[id],s)}</b>`).join('')}`).join('')}</div>
    </td></tr>`
  }

  function abrirFila(id){
    const row=root.querySelector(`[data-row="${id}"]`)
    const y=row.getBoundingClientRect().top
    const close=ui.row===id
    root.querySelector('.v-extra')?.remove()
    root.querySelector('.v-province [aria-expanded=true]')?.setAttribute('aria-expanded','false')
    ui.row=close?'':id
    if(ui.group!==ui.row)cambiarTerritorio(ui.row)
    if(!close){
      row.querySelector('button').setAttribute('aria-expanded','true')
      row.insertAdjacentHTML('afterend',detalleTerritorial(id,list().some(s=>s.rows.pending)))
    }
    const h=close?0:row.nextElementSibling.offsetHeight
    const target=Math.max(50,Math.min(y,innerHeight-h-row.offsetHeight-16))
    window.scrollBy(0,row.getBoundingClientRect().top-target)
  }
  function entrarCongreso(){
    const id=ui.local?actual().map.by[ui.local]:ui.group
    ui.pinned=ui.row=id&&id!=='pending'?id:''
    if(ui.row)ui.chamber='districts'
  }
  function showPanel(){
    const panel=$('.e-panel')
    if(!panel)return
    panel.scrollTop=0
    if(host.clientWidth<=760){
      const y=panel.getBoundingClientRect().top
      const bottom=panel.querySelector('.e-leader').getBoundingClientRect().bottom
      // Mantener a la vista tanto la selección como su resultado al volver de una búsqueda.
      if(y<innerHeight*.45||bottom>innerHeight){
        const limite=$('.e-maps').getBoundingClientRect().top
        window.scrollTo(0,Math.max(0,window.scrollY+Math.min(limite,bottom-innerHeight+12)))
      }
    }
  }
  function update(key,value){
    if(key==='section'||key==='chamber')return navegar42(()=>paso316(()=>actualizar316(key,value)))
    return actualizar316(key,value)
  }
  function actualizar316(key,value){
    switch(key){
      case 'zoom':
        if(value==='reset'){
          update('group','')
          if(movil371)window.scrollTo(0,0)
          return
        }
        if(value==='center'){centre();positionMaps();return}
        {const paso=movil371?pasoZoom371:1.8
         return magnify(value==='in'?paso:1/paso)}
      case 'row':return abrirFila(value)
      case 'surface':
        if(!mapaDoble()||ui.mapSide===value)return
        ui.mapSide=value



        break
      case 'expand':
        ui.expanded=!ui.expanded
        $('.e-pres').classList.toggle('sheet-up',ui.expanded)
        positionMaps()
        const grip=$('.v-grip')
        grip.querySelector('span').textContent=ui.expanded?'Ampliar mapa':'Ampliar ficha'
        grip.setAttribute('aria-expanded',String(ui.expanded))
        if(!ui.expanded)window.scrollTo(0,0)
        return
      case 'inspect':
        cambiarTerritorio(visible().map.by[value],value,visible().k)
        break
      case 'group':
        if(!value)limpiarAlSalir=true
        cambiarTerritorio(value.replace(/^a:/,''),'',value.startsWith('a:')?'a':actual().k)
        break
      case 'compare':
        comparar641()

        break
      case 'layer':
        ui.layer=f[value]?'who':value
        if(f[value])ui.force=value
        break
      case 'model':
        ui.model=value
        for(const s of Object.values(scenarios))s.c=s.modelos4[value]
        active.modelo=value
        save()
        break
      case 'section':
      case 'chamber':
        if(ui[key]===value)return
        if(key==='section'&&value==='congress'&&mapaDoble()&&ui.group&&fuente641().k==='a')
          distritoRedisenado317(true)


        ui[key]=value
        if(key==='section'&&value==='congress')entrarCongreso()
        if(key==='section'&&value==='pres'&&ui.row&&ui.row!==ui.group)cambiarTerritorio(ui.row)
        break
      default:return
    }
    render()
    if(['section','chamber'].includes(key))window.scrollTo(0,0)
    if(['inspect','group','layer'].includes(key))showPanel()
  }
  root.addEventListener('click',e=>{
    const el=e.target.closest('button[data-ek]')
    if(el)update(el.dataset.ek,el.value)
    else if(e.target.closest('[data-row]'))abrirFila(e.target.closest('[data-row]').dataset.row)
  })
  root.addEventListener('input',e=>{
    if(!e.target.matches('.v-search'))return
    const q=norm(e.target.value),parent=e.target.closest('details')
    let count=0
    for(const row of parent.querySelectorAll('.e-unit')){
      row.hidden=!norm(row.textContent+' '+row.value).includes(q)
      if(!row.hidden)count++
    }
    parent.querySelector('.v-empty').hidden=!!count
  })
  host.addEventListener('change',e=>{
    const key=e.target.dataset.ek,value=e.target.value
    if(!key)return
    update(key,value)
  })
    // Se usa el mismo recuento que en la pantalla. El archivo no contiene la URL
  // del escenario, referencias a la biblioteca ni elementos de la interfaz.
  // Funciones de la vista electoral compartidas con las tablas y el mapa de pantalla.
  function bancasDistrito(data,id){
    const distritos=data.map(s=>s.c.distritos[id])
    function valor(d,cam,k){
      const n=cam==='dip'?d.diputados:d.senadores
      if(n==null)return null
      return !k?n:k==='?'?n-ids.reduce((sum,key)=>sum+d[cam][key],0):d[cam][k]
    }
    return {distritos,valor}
  }
  function serieDistrito(id){
    let data=list().filter(s=>s.c.distritos[id])
    const [a,b]=data.map(s=>s.c.distritos[id])
    const sinCambios=b&&sameDistrict(id)&&a.diputados===b.diputados&&
      data[0].c.pais.diputados===data[1].c.pais.diputados&&data[0].c.pais.senadores===data[1].c.pais.senadores
    if(sinCambios)data=data.slice(1)
    return {data,sinCambios}
  }
  function metricasDistrito(id,partial){
    const pc=(n,t)=>n!=null&&t?pct(n*100/t):'—'
    return [
      ['Habitantes por diputado',d=>d.diputados?fmt(Math.round(d.poblacion/d.diputados)):'—'],
      ['Habitantes por senador',d=>fmt(Math.round(d.poblacion/d.senadores))],
      ...partial?[]:[
        ['% de población',(d,s)=>pc(d.poblacion,s.c.pais.poblacion)],
        ['% de votos positivos',(d,s)=>s.r.totalMapa.cobertura==='completa'?pc(s.r.provincias[id].positivos,s.r.totalMapa.positivos):'—'],
        ['% de diputados',(d,s)=>pc(d.diputados,s.c.pais.diputados)],
        ['% de senadores',(d,s)=>pc(d.senadores,s.c.pais.senadores)]]
    ]
  }
  function ordenDistritos(vista){
    const rows=districts()
    if(rows.includes(vista.pinned))rows.unshift(...rows.splice(rows.indexOf(vista.pinned),1))
    return rows
  }
  function distribucion(info){
    const keys=info.some(x=>x.faltan)?[...ids,'?']:ids
    const valor=(x,k)=>k==='?'?x.faltan:x.asignadas[k]
    return {keys,valor,share:(x,k)=>100*valor(x,k)/x.n}
  }
  function resultadosVista(vista){
    const {group:id,local}=vista
    return {id,local,r:local?localResult(local):resultado(fuente641(vista),id)}
  }








  function ganados(s,k){
    return Object.values(s.r.provincias).filter(p=>p.ganador===k).length
  }
  function datos4(alcance){
    const vista={...ui}
    if(alcance)Object.assign(vista,{local:'',zoom:1,fit:null,x:0,y:0})
    if(alcance==='pais')Object.assign(vista,{group:'',row:'',pinned:''})
    const doble=mapaDoble(),pendientes=actual().rows.pending?.length
    const pieza={mapas:[],cifras:[],tablas:[],marca:pendientes?'Borrador · '+pendientes+' sin asignar':'',
      escenario:nombre4(actual().name),fuente:'DINE · Primera vuelta 2023  /  INDEC 2022'}
    if(vista.section==='pres')presidencialVista(pieza,vista)
    else{
      pieza.tipo='Congreso · Simulación'
      pieza.pie='Votos presidenciales de 2023 · Renovación total · '+(vista.chamber==='sen'?'3 senadores por distrito':modelos[vista.model])
      if(vista.chamber==='districts')distritosVista(pieza,vista)
      else camaraVista(pieza,vista)
    }
    return {ui:vista,params:vistaElectoral(datos,vista,doble),pieza,doble}
  }
  function tonoVoto(k,porcentaje){
    return 'color-mix(in srgb, '+color(k)+' '+Math.min(100,8+92*porcentaje/60)+'%,white)'
  }
  function presidencialVista(p,vista){
    const {id,local,r}=resultadosVista(vista)
    const escenarios=list(),doble=mapaDoble(),porCandidato=vista.layer==='who'
    const k=porCandidato?vista.force:r.ganador
    const elegido=r.ranking.find(row=>row.id===k)
    const motivo=estado(r,id==='pending'&&!local)
    const zona=local?unit[local][1]:id?nombre(fuente641(vista),id):'Total nacional'
    p.tipo='Presidenciales · Primera vuelta 2023'
    p.titulo=porCandidato?'Voto a '+f[k].apellido+' · '+zona:tituloVista(zona,p.escenario)
    p.pie='Escrutinio provisorio · Porcentajes sobre votos positivos'
    p.bajada=motivo|| (porCandidato?f[k].candidato+' · '+(1+r.ranking.filter(x=>x.votos>elegido.votos).length)+'.º puesto':
      f[k].candidato+' gana con '+pct(elegido.porcentaje))


    p.cifras=motivo?[[fmt(r.positivos),'Votos positivos']]:[[pct(elegido.porcentaje),f[k].apellido],
      [fmt(elegido.votos),'Votos'],k===r.ganador?[decimal(r.margenPuntos)+' pp','Ventaja sobre el segundo']:
        [decimal(r.ranking[0].porcentaje-elegido.porcentaje)+' pp','Diferencia con '+f[r.ganador].apellido]]
    p.leyenda=porCandidato?'Voto a '+f[k].apellido+' · De 0 % a 60 % o más':'Ventaja en puntos · < 5, 5–10, 10–20, 20–30, 30+'
    p.escala=porCandidato?[0,15,30,45,60].map(porcentaje=>tonoVoto(k,porcentaje)):
      [0,1,2,3,4].map(i=>shade('#415575',i))
    const seleccion=local?[unit[local]]:id?focusRows(fuente641(vista),vista):units
    const foco=codigosVista(seleccion)
    p.mapas=escenarios.map(s=>{
      const mapa=mapaVista(s.map,seleccion,doble?(s.k==='a'?'Antes · Mapa original':'Después · '+s.name):p.escenario)
      mapa.color=code=>paintResult(id&&foco.has(code)?localResult(code):s.r.provincias[s.map.by[code]])
      mapa.original=false
      mapa.divisiones=!!id
      mapa.locales=false
      mapa.grupos=local?[{key:local,rows:seleccion,nombreLocal:unit[local][1]}]:groupUnits(seleccion,s.map).filter(g=>g.key!=='pending')
      return mapa
    })
    const filas=r.ranking.map(row=>[f[row.id].candidato,fmt(row.votos),pct(row.porcentaje)])
    p.tablas.push({...tablaVista(['Candidato','Votos','Porcentaje'],filas),
      colores:r.ranking.map(row=>color(row.id)),destacada:r.ranking.findIndex(row=>row.id===k)})
























    if(doble&&!id){
      p.tablas.push(tablaVista(['Distritos ganados','Antes','Después'],
        ids.map(key=>[f[key].apellido,...escenarios.map(s=>fmt(ganados(s,key)))])))
      const giros=Object.keys(scenarios.a.r.provincias).flatMap(key=>{
        const a=scenarios.a.r.provincias[key].ganador,b=scenarios.b.r.provincias[key]?.ganador
        return a&&b&&nombre(scenarios.a,key)===nombre(scenarios.b,key)&&a!==b?[[districtName(key),f[a].apellido,f[b].apellido]]:[]
      })
      p.tablas.push(tablaVista(['Cambia el ganador','Antes','Después'],giros))
    }
  }
  const valorVisible=n=>n==null?'—':fmt(n)
  function serie(valores){
    return [...new Set(valores.map(valorVisible))].join(' → ')
  }
  function distritosVista(p,vista){
    const k=vista.row,parcial=list().some(s=>s.rows.pending)
    p.titulo=tituloVista(k?districtName(k):'Por provincia',p.escenario)
    const {data,sinCambios}=k?serieDistrito(k):{data:list()}
    const ds=data.map(s=>k?s.c.distritos[k]:s.c.pais)
    const anteriores=data.length===2
    p.bajada=sinCambios?'Sin cambios':anteriores?'Mapa original → Rediseño':
      data[0].k==='a'?'Mapa original':mapaDoble()?'Nuevo distrito':modelos[vista.model]
    if(actual().c.error)p.bajada=actual().c.error
    p.cifras=[k?[serie(ds.map(d=>d.poblacion)),'Habitantes']:[serie(data.map(countDistricts)),'Distritos'],
      [serie(ds.map(d=>d.diputados)),'Diputados'],[serie(ds.map(d=>d.senadores)),'Senadores']]
    if(!k){
      const columnas=['Provincia','Población','Diputados','Senadores']
      const filas=ordenDistritos(vista).map(id=>{
        const distritos=data.map(s=>s.c.distritos[id])
        const estado=!distritos[0]?' · Nueva':!distritos.at(-1)?' · Anterior':''
        return [districtName(id)+estado,...['poblacion','diputados','senadores'].map(c=>serie(distritos.map(d=>d?.[c])))]
      })
      if(!filas.length)p.bajada='Sin distritos con territorio'
      p.tablas.push(tablaVista(columnas,filas))
      return
    }
    const {distritos,valor}=bancasDistrito(data,k)
    const keys=[...ids,'?'].filter(key=>distritos.some(d=>valor(d,'dip',key)||valor(d,'sen',key)))
    const filas=keys.map(key=>[f[key]?.partido||'Sin resolver',...['dip','sen'].map(cam=>serie(ds.map(d=>valor(d,cam,key))))])
    p.tablas.push({...tablaVista(['Fuerza','Diputados','Senadores'],filas),colores:keys.map(color)})
    p.tablas.push(tablaVista(['Indicador',...data.map(s=>s.k==='a'?'Antes':'Después')],
      metricasDistrito(k,parcial).map(([label,get])=>[label,...data.map((s,i)=>get(ds[i],s))])))
  }
  function camaraVista(p,vista){
    const info=datosCamara(vista.chamber)
    p.titulo=camaras[vista.chamber]+' · '+p.escenario
    if(!countDistricts(actual())||!info.length||vista.chamber==='dip'&&actual().c.error){
      p.bajada=actual().c.error||'Todavía no hay distritos con territorio'
      return
    }
    const {keys,valor,share}=distribucion(info),ultimo=info.at(-1)
    const {leaders,maj,top}=ultimo
    const pendiente=info.some(x=>x.s.rows.pending||x.faltan)
    p.bajada=pendiente?'Reparto parcial · Mayoría pendiente':leaders.length!==1?'Empate entre las primeras fuerzas':
      f[leaders[0]].partido+(top>=maj?' alcanza la mayoría absoluta':' queda a '+cantidad4(maj-top,'banca')+' de la mayoría')
    p.cifras=[[serie(info.map(x=>x.n)),'Bancas'],[pendiente?'Pendiente':serie(info.map(x=>x.maj)),'Mayoría absoluta']]
    const etiquetas=info.map(x=>x.s.k==='a'?'Antes':'Después')
    p.barras=info.map((x,i)=>({label:etiquetas[i],n:x.n,datos:keys.map(k=>[valor(x,k),color(k)])}))
    const filas=keys.map(k=>{
      const valores=info.map(x=>fmt(valor(x,k))+' · '+fmt(share(x,k),1)+' %')
      if(info.length===2)valores.push(diferenciaVista(valor(ultimo,k)-valor(info[0],k)))
      return [f[k]?.partido||'Sin resolver',...valores]
    })
    p.tablas.push({...tablaVista(['Fuerza',...etiquetas,...(info.length===2?['Cambio']:[])],filas),colores:keys.map(color)})
  }


  // Sólo para mapas de lectura. Las simulaciones cambian si cambia el reparto.
  const cacheLectura313=new WeakMap()
  function reparto313(mapa,modelo){
    if(!readonly&&mapa!==original)return simularCongreso(mapa,motor.calcular(mapa),units,ids,modelo)
    let calculos=cacheLectura313.get(mapa)
    if(!calculos)cacheLectura313.set(mapa,calculos={})
    return calculos[modelo]??=simularCongreso(mapa,motor.calcular(mapa),units,ids,modelo)
  }
  function bancas(k,modelo) {
    const c=simularCongreso(state,motor.calcular(state),units,ids,modelo)
    const d=c.distritos[k]
    if(!d) return 'Sin territorio asignado'
    if(state.groups.pending) return 'Borrador · Reparto parcial'
    if(c.error) return 'Cámara fija no disponible · Consultá «Cámara variable»'
    return d.diputados+' diputados · '+d.senadores+' senadores<br><small>Simulación · '+modelos[modelo]+'</small>'
  }
  return {abrir,salir,metodo,refrescar,datos4,bancas,reparto313,accionModelo4,contexto:()=>({...ui}),get abierta(){return open}}
}

  const elecciones = iniciarElecciones(datosEleccion)
// Elementos propios de la revisión visual. Los temas se guardan aparte del mapa.
const relieve = '<svg aria-hidden="true" class="relieve" viewBox="-48 0 220 235" fill="none">' +
  Array.from({length:19},(_,i)=>'<path transform="translate('+(i*6-42)+' '+(i*4-44)+')" d="M38 -65 C-50 46 132 14 109 99 S11 188 94 222 S138 290 82 325"/>').join('')+'</svg>'
const modosTema = {auto:'Automático',light:'Claro',dark:'Oscuro'}
let modoTema='auto'
try {
  const valor=localStorage.getItem(key+'-tema')
  if (Object.hasOwn(modosTema,valor)) modoTema=valor
} catch {}
function iconoTema(){
  return '<svg class="ic" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 1 1 0 17Z" fill="currentColor"/></svg>'
}
function aplicarTema(){
  const valor=modoTema==='auto'?'light dark':modoTema
  document.documentElement.style.colorScheme=valor
  host.style.colorScheme=valor
  for(const b of host.querySelectorAll('[data-do^="aspecto:"]'))
    b.setAttribute('aria-pressed',String(b.dataset.do==='aspecto:'+modoTema))
}
aplicarTema()
function recuperarFoco(accion){
  queueMicrotask(()=>{
    if(modal || document.activeElement!==document.body) return
    const destino=host.querySelector('[data-do="'+CSS.escape(accion)+'"]')
    const fallback=$('.seg [aria-pressed=true]')
    ;(destino?.getClientRects().length && !destino.disabled ? destino : fallback)?.focus({preventScroll:true})
  })
}
function selectorTema(){
  return '<div role="group" aria-label="Tema" class="selectorTema">'+Object.entries(modosTema).map(([k,t])=>
    btn('aspecto:'+k,'',t,'',pressed(k===modoTema))).join('')+'</div>'
}
const correo53='hola@reargentina.app'
const perfil53='<a href="https://x.com/reargentinaapp" target="_blank" rel="noopener noreferrer">@reargentinaapp</a>'

function contacto53(){
  return `<p>¿Tenés alguna sugerencia, encontraste un error o querés compartir una idea?</p>
    <div class="correo53">
      <a href="mailto:${correo53}">${correo53}</a>
      ${btn('copiarCorreo53','copy','Copiar dirección','outline')}
    </div>
    <div class="avisoCorreo53" role="status"></div>
    <p>En X somos ${perfil53}.</p>`
}

async function copiarCorreo53(){
  const aviso=$('.avisoCorreo53')
  try{
    await navigator.clipboard.writeText(correo53)
    aviso.textContent='Dirección copiada.'
  }catch{
    if(!aviso.isConnected)return
    const seleccion=window.getSelection()
    seleccion.selectAllChildren($('.correo53 a'))
    aviso.textContent='Dirección seleccionada. Usá Copiar en tu dispositivo.'
  }
}

// Cada operación invalida respuestas pendientes, incluso si la URL no cambió.
function iniciarEnvio53(q){
  const turno=++q.turno
  q.caja.querySelector('.mencion53').replaceChildren()
  q.caja.querySelector('.estado4').textContent=''
  error('')
  const b=q.caja.querySelector('.copyUrl.copiado')
  if(b){
    b.classList.remove('copiado')
    b.innerHTML=ic('copy')+etiqueta61(q)
  }
  return ()=>q.caja.isConnected&&q.turno===turno
}

function invitar53(q,copia){
  const mensaje=q.caja.querySelector('.mencion53')
  const inicio=copia?'Si lo publicás en X, mencioná a ':'¿Lo publicaste en X? Mencioná a '
  mensaje.innerHTML=inicio+perfil53+' para que podamos verlo'
  mensaje.scrollIntoView({block:'nearest'})
}

async function compartirNativo53(q,archivo){
  const vigente=iniciarEnvio53(q)
  const estado=q.caja.querySelector('.estado4')
  if(archivo&&!q.archivo){estado.textContent='Se está preparando la imagen.';return}
  try{
    await navigator.share(archivo?{files:[q.archivo],title:q.titulo}:{title:q.titulo,url:q.url})
  }catch(e){
    if(vigente()&&e?.name!=='AbortError')estado.textContent='Podés copiar el enlace o descargar la imagen.'
    return
  }
  if(vigente())invitar53(q,false)
}

function acerca52(){
  const fuente=(nombre,url,descripcion='')=>
    `<a href="${url}" target="_blank" rel="noopener noreferrer"${descripcion?' aria-label="'+descripcion+'"':''}>${nombre}</a>`
  return `<section class="acerca52">
    <h3>¿Qué pasaría si Argentina tuviera otras provincias?</h3>
    <p>ReArgentina es un proyecto independiente que te permite rediseñar el mapa del país y explorar cómo cambiarían su población, sus resultados electorales y su representación en el Congreso.</p>

    <details class="tema391" name="acerca53"><summary>Privacidad y almacenamiento${ic('down')}</summary>
    <p>Tu mapa es privado hasta que decidas compartirlo. Si se borran los datos del navegador, podés perderlo. Para conservarlo, guardá el enlace o descargá una copia editable desde «Compartir».</p>
    <p>Cuando generás un enlace corto, guardamos una copia del mapa en el servidor. Cualquier persona con el enlace puede verla. No hay vencimiento automático. Para solicitar la eliminación, escribinos a <a href="mailto:hola@reargentina.app">hola@reargentina.app</a> con el enlace.</p>
    </details>
    <details class="tema391" name="acerca53"><summary>Fuentes y cobertura${ic('down')}</summary>
    <ul>
      <li>${fuente('INDEC','https://www.indec.gob.ar/indec/web/Nivel4-Tema-2-41-165?lang=es')} — Censo Nacional 2022.</li>
      <li>${fuente('IGN','https://www.ign.gob.ar/NuestrasActividades/InformacionGeoespacial/CapasSIG','IGN · Capas cartográficas')} y ${fuente('Georef','https://www.argentina.gob.ar/georef/descarga-de-la-base-completa')} — Límites territoriales y cartografía.</li>
      <li>${fuente('DINE','https://www.argentina.gob.ar/dine/resultados-electorales/elecciones-2023')} — Primera vuelta presidencial de 2023 (escrutinio provisorio).</li>
      <li>${fuente('Worldometer','https://www.worldometers.info/population/largest-cities-in-argentina/')} e ${fuente('IGN','https://www.ign.gob.ar/nuestrasactividades/geografia/datosargentina/divisionpolitica','IGN · Capitales provinciales')} — Ciudades y capitales.</li>
    </ul>
    <p>El mapa incluye 527 departamentos, partidos y comunas. Quedan fuera Antártida Argentina e Islas del Atlántico Sur.</p>
    </details>
    <details class="tema391" name="acerca53"><summary>Contacto y redes${ic('down')}</summary>
      ${contacto53()}
    </details>
  </section>`
}

function accionVisual(a){
  if(a==='tituloCompleto'){
    dialog('titulo','Mapa de solo lectura','<p class="nombreEscenario">'+esc(active.title)+'</p>'+btn('close','ok','Listo','wide primary'))
    return true
  }
  if(a==='tema'){
    dialog('tema','Apariencia',selectorTema()+'<p class="minor">Automático usa el tema de tu dispositivo. Los colores que elegiste para las provincias se mantienen.</p>'+
      btn('close','ok','Listo','wide primary'))
    return true
  }
  if(a.startsWith('aspecto:')&&Object.hasOwn(modosTema,a.slice(8))){
    modoTema=a.slice(8)
    aplicarTema()
    try{localStorage.setItem(key+'-tema',modoTema)}catch{}
    return true
  }

  if(a==='copiarCorreo53'){copiarCorreo53();return true}
  return false
}

// El título completo queda disponible incluso cuando la cabecera lo trunca.
function rotulos(){
  const titulo=$('.project-btn') || $('.project b') || $('.project select')
  if(titulo)titulo.title=titulo.selectedOptions?.[0]?.textContent || titulo.textContent.trim()
  for (const b of host.querySelectorAll('button[aria-label]:not([title])')) {
    if(!b.textContent.trim()) b.title=b.getAttribute('aria-label')
  }
}
new MutationObserver(rotulos).observe($('.top'),{childList:true,subtree:true})
host.addEventListener('focusin',e=>{
  if(e.target.matches('button, input, select, summary, textarea') && e.target.closest('.dialog,.rail,.e-panel') && e.target.matches(':focus-visible'))
    e.target.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
})
// Asegurar que los controles de los diálogos sigan disponibles con teclado virtual.
function ajustarAltura(){
  const vv=window.visualViewport
  if(!vv)return
  host.style.setProperty('--altoVisible',Math.round(vv.height*vv.scale)+'px')
  host.style.setProperty('--techo',Math.round(vv.offsetTop)+'px')
}
window.visualViewport?.addEventListener('resize',ajustarAltura)
window.visualViewport?.addEventListener('scroll',ajustarAltura)
ajustarAltura()

// Cada vista entrega mapas, indicadores y tablas con valores listos para presentar.
const nombre4 = s => s.trim() || 'Mi Argentina'
const tituloVista = (...partes) => [...new Set(partes.filter(Boolean))].join(' · ')
const cantidad4 = (n,uno,varios=uno+'s') => fmt(n)+' '+(n===1?uno:varios)
const codigosVista = filas => new Set(filas.map(u=>u[0]))
const diferenciaVista = (n,decimales=0) => (n>0?'+':'')+fmt(n,decimales)
function filasVista(m,alcance,provincia,codigo){
  if(alcance==='pais')return units
  if(alcance==='unidad')return [unit[codigo]]
  return units.filter(([id])=>m.by[id]===provincia)
}
function indicadoresProvincia(ids){
  return [['people','Población'],['count',unitLabel(ids)],['area','Área (km²)']]
}









function tablaVista(columnas,filas){
  return {columnas,filas}
}
function cifrasTerritorio(filas){
  const d=stats(filas)
  return [[d.known===d.count?fmt(d.people):'Sin dato','Habitantes'],
    [d.areas===d.count?fmt(d.area,1)+' km²':'Sin dato','Superficie'],
    [d.density==null?'—':fmt(d.density,1)+' hab/km²','Densidad']]
}
function mapaVista(m,filas,rotulo,seleccion=filas){
  return {m,ids:filas===units?[]:filas.map(u=>u[0]),rotulo,
    zona:seleccion===units?null:codigosVista(seleccion),
    grupos:provinceLabels?groupUnits(seleccion,m).filter(g=>g.key!=='pending'):[],
    original:showOriginal,divisiones:borders,locales:unitLabels&&filas!==units}
}
// Solo redacta el encabezado. La ficha ya tiene su alcance, mapas, tablas y cifras.
function fichaDatos4(ctx){
  const pieza=datosOriginales39(ctx)
  const [titulo,bajada]=titular361(ctx,pieza)
  const corto=titulo&&titulo.length<=100?titulo:pieza.titulo
  return {...pieza,titulo:corto.slice(0,100).toWellFormed(),bajada:bajada||pieza.bajada}
}
function titular361(ctx,p){
  const {alcance,unidad}=ctx.datos
  const a=ctx.c?entry(pair.a).map:original
  const b=ctx.c?entry(pair.b).map:ctx.objeto.map
  const id=ctx.provincia
  const nombre=ctx.opciones.find(([k])=>k===alcance)?.[1]
  if(p.marca){
    const zona=alcance==='pais'?'Mapa de Argentina':nombre
    return [ctx.e?p.titulo:zona+' · Borrador']
  }
  if(p.titular365)return [p.titular365,p.bajada]
  if(ctx.e)return electoral361(ctx,p,nombre)
  if(alcance==='unidad'){
    const antes=a.groups[a.by[unidad]].name,despues=b.groups[b.by[unidad]].name
    if(antes===despues)return [nombre,type(unidad)+' '+de361(sujeto361(despues))]
    return [ctx.c?'¿Qué cambiaría para '+nombre+'?':'¿Y si '+nombre+' pasara '+a361(sujeto361(despues))+'?',antes+' → '+despues]
  }
  if(p.titular363)return [p.titular363,p.bajada]
  if(alcance==='provincia')return provincia361(ctx,a,b,id,nombre)
  return pais361(ctx,a,b)
}
const lista361=valores=>new Intl.ListFormat('es-AR').format(valores)
const sujeto361=nombre=>nombre==='Conurbano'?'el Conurbano':nombre==='Mesopotamia'?'la Mesopotamia':nombre
const inicio361=s=>s.charAt(0).toUpperCase()+s.slice(1)
const de361=s=>s.startsWith('el ')?'del '+s.slice(3):'de '+s
const a361=s=>s.startsWith('el ')?'al '+s.slice(3):'a '+s
const poblacion361=filas=>fmt(stats(filas).people)+' habitantes'
function territorios361(filas){
  const texto=unitCount(filas)
  return texto.replace(/unidades$/,'territorios').replace(/unidad$/,'territorio')
}
function mismaZona361(a,b,k){
  return units.every(([id])=>(a.by[id]===k)===(b.by[id]===k))
}
function traspaso361(filas,desde,hacia){
  const sujeto=filas.length===1?filas[0][1]:territorios361(filas)
  const verbo=filas.length===1?' pasaría ':' pasarían '
  const texto=sujeto+verbo+de361(sujeto361(desde))+' '+a361(sujeto361(hacia))
  return [texto.length<=100?texto:'¿Qué cambiaría en '+hacia+'?',poblacion361(filas)+' · '+territorios361(filas)]
}
function provincia361(ctx,a,b,k,nombre){
  const antes=units.filter(([id])=>a.by[id]===k)
  const ahora=units.filter(([id])=>b.by[id]===k)
  const salen=antes.filter(([id])=>b.by[id]!==k)
  const entran=ahora.filter(([id])=>a.by[id]!==k)
  const destinos=groupUnits(salen,b),origenes=groupUnits(entran,a)
  const gruposOrigen=origenes.length+(origenes.some(g=>g.key==='02')?' jurisdicciones':' provincias')
  const sujeto=sujeto361(nombre)
  const llena=g=>g.rows.length===units.filter(([id])=>a.by[id]===g.key).length
  const union=!salen.length&&origenes.length+(antes.length?1:0)>1&&origenes.every(llena)
  const total=poblacion361(ahora)
  const resumen=territorios361(ahora)+' · '+total
  const cambio=stats(ahora).people-stats(antes).people
  const saldo=cambio?total+' · '+fmt(Math.abs(cambio))+(cambio<0?' menos':' más'):resumen
  if(!ahora.length){
    return ['¿Cómo se repartiría el territorio '+de361(sujeto)+'?',territorios361(antes)+(antes.length===1?' pasaría a ':' pasarían a ')+lista361(destinos.map(g=>g.group.name))]
  }
  if(!antes.length&&union){
    const nombres=lista361(origenes.map(g=>g.group.name).sort((x,y)=>x.localeCompare(y,'es')))
    return [ctx.c?'¿Cómo se formaría '+sujeto+'?':'¿Y si '+sujeto+' fuera una sola provincia?',
      (nombres.length<=76?nombres:gruposOrigen)+' · '+total]
  }
  if(!antes.length){
    const origen=origenes.length===1?' '+de361(sujeto361(origenes[0].group.name)):' de '+gruposOrigen
    return [ctx.c?'¿Cómo se formaría '+sujeto+'?':'¿Y si '+sujeto+' fuera una provincia?',
      territorios361(ahora)+origen+' · '+total]
  }
  if(!entran.length&&!salen.length){
    if(a.groups[k].name!==b.groups[k].name)return [a.groups[k].name+' pasaría a llamarse '+b.groups[k].name,resumen]
    return [ctx.c?inicio361(sujeto)+' conservaría sus límites':'¿Cuánta gente vive en '+sujeto+'?',resumen]
  }
  if(!salen.length&&origenes.length===1&&!ctx.c&&!union){
    const [titulo]=traspaso361(entran,origenes[0].group.name,nombre)
    return [titulo,inicio361(sujeto)+' tendría '+total]
  }
  if(!entran.length&&destinos.length===1){
    const d=destinos[0]
    const zona=d.rows.length===1?d.rows[0][1]:
      !a.groups[d.key]&&units.filter(([id])=>b.by[id]===d.key).length===d.rows.length?sujeto361(d.group.name):''
    if(zona)return ['¿Cómo quedaría '+sujeto+' sin '+zona+'?',saldo]
  }
  if(!salen.length&&union)return ['¿Cómo quedaría '+sujeto+' tras la unión?',saldo]
  return ['¿Cómo cambiaría '+sujeto+'?',saldo]
}
function pais361(ctx,a,b){
  const antes=groupUnits(units,a),ahora=groupUnits(units,b)
  const cambios=units.filter(([id])=>a.by[id]!==b.by[id])
  const destinos=groupUnits(cambios,b),origenes=groupUnits(cambios,a)
  const iguales=particionIgual315(a,b)
  if(ctx.c&&pair.a!=='original'){
    const nombres=entry(pair.a).title+' → '+entry(pair.b).title
    return [iguales?'Dos mapas con los mismos límites':'¿Qué cambia entre estas dos propuestas?',nombres]
  }
  if(iguales){
    const cambioVisual=ahora.some(({key,group})=>group.name!==a.groups[key]?.name||group.color!==a.groups[key]?.color)
    if(ctx.c)return ['¿Qué cambia en el mapa de Argentina?',cambioVisual?'Los límites se mantienen. Cambian los nombres o colores.':'Los dos mapas coinciden.']
    return [cambioVisual?'Mi versión del mapa de Argentina':'¿Cómo se distribuye la población argentina?',ahora.length+' jurisdicciones · Censo 2022']
  }
  // Una única región reconocible tiene prioridad sobre la variación del total nacional.
  if(destinos.length===1){
    const d=destinos[0]
    if(!a.groups[d.key]||origenes.every(g=>!b.groups[g.key])){
      return provincia361(ctx,a,b,d.key,d.group.name)
    }
    if(origenes.length===1)return traspaso361(cambios,origenes[0].group.name,d.group.name)
  }
  if(origenes.length===1){
    const g=origenes[0]
    const zonas=ahora.filter(t=>t.rows.some(([id])=>a.by[id]===g.key))
    if(zonas.every(t=>t.rows.every(([id])=>a.by[id]===g.key))&&g.key!=='02'){
      const nombres=lista361(zonas.map(t=>t.group.name))
      const total=poblacion361(units.filter(([id])=>a.by[id]===g.key))
      return ['¿Y si '+g.group.name+' se dividiera en '+zonas.length+' provincias?',
        (nombres.length<=70?nombres+' · ':'')+total+' en total']
    }
    const nombres=lista361(destinos.map(d=>d.group.name).sort((x,y)=>x.localeCompare(y,'es')))
    const texto=territorios361(cambios)+' de '+g.group.name+' pasarían a '+nombres
    if(destinos.length<=3&&texto.length<=100)return [texto,poblacion361(cambios)+' cambiarían de provincia']
  }
  // Solo restar CABA cuando conserva su identidad y todas sus comunas.
  const ciudad=!!b.groups['02']&&mismaZona361(a,b,'02')&&b.groups['02'].name===a.groups['02'].name
  const n=ahora.length-Number(ciudad),previo=antes.length-Number(ciudad)
  const tipo=ciudad?(n===1?'provincia':'provincias'):(n===1?'jurisdicción':'jurisdicciones')
  if(n!==previo){
    const titulo=ctx.c?'¿Cómo cambiaría Argentina al pasar de '+previo+' a '+n+' '+tipo+'?':
      '¿Y si Argentina tuviera '+(n<previo?'solo ':'')+n+' '+tipo+'?'
    const lider=ahora.find(g=>!ciudad||g.key!=='02')
    const dato=lider?inicio361(sujeto361(lider.group.name))+' sería la más poblada con '+fmt(lider.people)+' habitantes.':''
    return [titulo,(ciudad?'CABA seguiría aparte. ':'')+dato]
  }
  return ['¿Y si redibujáramos las fronteras provinciales de Argentina?',
    'Se mantendrían las '+ahora.length+' jurisdicciones con nuevos límites.']
}
function electoral361(ctx,p,nombre){
  const {section,layer,chamber,original:base}=ctx.e.ui
  const pais=ctx.datos.alcance==='pais'
  const local=ctx.datos.alcance==='unidad'
  const k=ctx.provincia
  const lugar=pais?'Argentina':sujeto361(nombre)
  const mapa=ctx.objeto.map
  if(section==='pres'){
    if(p.cifras.length<2)return ['Resultados de 2023 en '+lugar]
    const simulado=!base&&!(ctx.e.doble&&ctx.e.ui.origen641==='a'&&!pais)&&!local&&(pais?!particionIgual315(original,mapa):mapa.groups[k]&&!mismaZona361(original,mapa,k))
    if(layer==='who'){
      const candidato=p.cifras[0][1]
      return ['¿Cómo le '+(simulado?'habría ido':'fue')+' a '+candidato+' en '+lugar+' en 2023?']
    }
    if(pais&&simulado)return ['¿Cómo habría quedado el mapa electoral de 2023?', 'Los votos nacionales se mantienen. '+p.bajada]
    return ['¿Quién '+(simulado?'habría ganado':'ganó')+' en '+lugar+' en 2023?']
  }
  if(!p.cifras.length)return [p.titulo]
  if(chamber==='districts'){
    if(pais)return ['¿Cuántas bancas tendría cada provincia?']
    const diputados=p.cifras.find(([,etiqueta])=>etiqueta==='Diputados')?.[0]
    if(!base&&mapa.groups[k]&&/^\d+$/.test(diputados))return [inicio361(lugar)+' tendría '+diputados+' diputados']
    return ['¿Cómo se repartirían las bancas '+de361(lugar)+'?']
  }
  const n=p.barras?.at(-1)?.n
  if(chamber==='sen'){
    const referencia=new Set(Object.values(original.by)).size*3
    return [n&&n!==referencia?'¿Y si el Senado argentino tuviera '+n+' bancas?':'¿Cómo quedaría el Senado argentino?']
  }
  return ['¿Cómo se repartirían las bancas de Diputados?']
}

function datosOriginales39(ctx){
  if(ctx.e)return ctx.e.pieza
  const {unidad,alcance,zona}=ctx.datos
  const a=ctx.c?entry(pair.a):null,b=ctx.c?entry(pair.b):ctx.objeto
  const escenarios=a?[a,b]:[b]
  const pendientes=escenarios.map(i=>Object.values(i.map.by).filter(k=>k==='pending').length)
  const marca=pendientes.some(Boolean)?'Borrador · '+pendientes.join(' / ')+' sin asignar':''
  const base={marca,fuente:'INDEC · Censo 2022  /  IGN vía Georef',tablas:[],cifras:[],
    tipo:ctx.c?'Comparar':ctx.modo==='editar'?'Rediseñar':'Explorar',titulo:nombre4(b.title)}
  if(ctx.c)return compararVista(base,a,b,unidad,zona)
  const m=b.map,k=b.focus,pais=alcance==='pais',grupo=m.groups[k]
  const filas=filasVista(m,alcance,k,unidad)
  const mapa=mapaVista(m,filas,pais?'':nombre4(b.title))
  const pieza={...base,mapas:[mapa],cifras:cifrasTerritorio(filas)}
  if(pais){
    const grupos=groupUnits(units,m).filter(g=>g.key!=='pending')
    if(ascending)grupos.reverse()
    if(fullRanking||grupos.length<=6)pieza.orden362=grupos.map(g=>g.key)
    pieza.bajada=cantidad4(grupos.length,'jurisdicción','jurisdicciones')+' · '+unitCount(units)+' territoriales'
    pieza.tablas.push(tablaVista(['Jurisdicción','Habitantes'],grupos.slice(0,fullRanking?undefined:6)
      .map(g=>[g.group.name,fmt(g.people)])))
    if(pendientes[0]){
      const restantes=units.filter(u=>m.by[u[0]]==='pending')
      const faltan=stats(restantes).people
      pieza.bajada=cantidad4(grupos.length,'jurisdicción','jurisdicciones')+' · Las zonas grises siguen sin asignar'
      pieza.cifras=[[(units.length-restantes.length)+' / '+units.length,'Unidades asignadas'],
        [fmt(all-faltan),'Población asignada'],[fmt(faltan),'Habitantes sin asignar']]
    }
    return pieza
  }
  if(unidad){
    const origen=original.groups[original.by[unidad]].name
    pieza.titulo=unit[unidad][1]
    pieza.bajada=type(unidad)+' · '+grupo.name
    pieza.tablas.push(tablaVista(['Pertenencia','Jurisdicción'],[['Original',origen],['Actual',grupo.name]]))
    mapa.grupos=[]
  }else{
    pieza.titulo=grupo.name
    if(mapa.rotulo===pieza.titulo)mapa.rotulo=''
    pieza.bajada=unitCount(filas)+' · '+fmt(stats(filas).people*100/all,2)+' % de la población total'
    const origenes=groupUnits(filas,original)
    pieza.tablas.push(tablaVista(['Origen','Unidades','Habitantes'],
      origenes.map(o=>[tituloVista(o.group.name,o.count===1?o.rows[0][1]:''),
        fmt(o.count),fmt(o.people)])))
    if(ctx.modo==='editar'&&receipt?.destino===k)pieza.bajada=receipt.resultado
  }
  return pieza
}
function compararVista(base,a,b,unidad,zona){
  const titulo=nombres=>[...new Set(nombres.filter(Boolean))].join(' → ')
  const mapas=filas=>[a,b].map((i,n)=>mapaVista(i.map,filas,(n?'B · ':'A · ')+nombre4(i.title)))
  if(unidad){
    const filas=[unit[unidad]],par=mapas(filas)
    for(const mapa of par)mapa.grupos=[]
    return {...base,titulo:unit[unidad][1],tipo:'Comparación · '+type(unidad),
      bajada:titulo(par.map(m=>m.m.groups[m.m.by[unidad]].name)),mapas:par,cifras:cifrasTerritorio(filas),
      tablas:[tablaVista(['Mapa','Jurisdicción'],par.map(t=>[t.rotulo,t.m.groups[t.m.by[unidad]].name]))]}
  }
  if(zona){
    const t=territoryFor(pair[zona[0]],zona[1])
    const par=mapas(t.rows)
    for(const [n,mapa] of par.entries()){
      if(provinceLabels)mapa.grupos=t.labels[n?'b':'a']

      mapa.locales=false
      mapa.rotulo=(n?'B · ':'A · ')+nombre4(n?b.title:a.title)
    }
    const columnas=[t.source==='a'?'Destino':'Origen',unitLabel(t.ids),'Habitantes','% del total','Área (km²)']
    const tabla=tablaVista(columnas,t.parts.map(g=>[g.group.name,fmt(g.count),fmt(g.people),proporcion363(g,t),fmt(g.area,1)]))
    tabla.colores=t.parts.map(g=>g.group.color)
    const nombre=t.group.name
    const bajada=unitCount(t.rows)+' · '+poblacion361(t.rows)+' · '+fmt(t.total.area,1)+' km²'
    return {...base,titulo:nombre,titular363:titulo363(t),tipo:'Comparación provincial',bajada,mapas:par,tablas:[tabla]}
  }

  const r=comparison(a.map,b.map)
  const par=mapas(units)


  const tablas=[]
  const lista365=r.vigentes.map(f=>({
    nombre:f.name,color:f.color,detalle:detalle365(f,r.draft),
    valor:(f.x&&f.changed&&!r.draft?diferenciaVista(f.delta):fmt(f.to))+' hab.'
  }))
  const tituloMapa=titulo([nombre4(a.title),nombre4(b.title)])
  const titular365=r.change?'¿Cómo cambiaría Argentina al pasar de '+r.previo+' a '+cantidad4(r.total,'jurisdicción','jurisdicciones')+'?':
    r.moved.length?escala365(r):'Los límites coinciden'
  const bajada=r.draft?composicion365(r):r.moved.length?
    (r.caba?cantidad4(r.total-1,'provincia')+' y CABA · ':'')+territorios361(r.moved)+(r.moved.length===1?' cambiaría':' cambiarían')+' de jurisdicción':
    r.changedRows.length?'Solo cambian nombres o colores.':'Los mapas coinciden.'
  return {...base,titulo:tituloMapa,titular365,lista365,tipo:'Cambios por provincia',
    bajada,mapas:par,cifras:[[fmt(r.previo),'Jurisdicciones en A'],[fmt(r.total),'Jurisdicciones en B'],[fmt(r.people),'Hab. en esas zonas']],tablas}













}


// La miniatura, la vista ampliada y la descarga comparten el mismo lienzo.
function imagen4(p,titulo){
  let g=document.createElement('canvas').getContext('2d')
  const navy='#102e4a',azul='#135ec4',gris='#445f74',claro='#d3e5f8'
  function caja(x,y,w,h,color,r=0){
    g.beginPath();g.roundRect(x,y,w,h,r);g.fillStyle=color;g.fill()
  }
  function fuente(n,peso){g.font=peso+' '+n+'px "Segoe UI", system-ui, sans-serif'}
  function texto(s,x,y,n,color=navy,max=1440,align='left',peso=650){
    s=String(s)
    do fuente(n--,peso);while(n>25&&g.measureText(s).width>max)
    g.fillStyle=color;g.textAlign=align;g.fillText(s,x,y,max)
  }
  function titular(s){
    let n=90,lineas
    for(;n>=48;n-=3){
      fuente(n,750)
      lineas=lineasReferencia(s,1440)
      if(lineas.length<=2||n===48)break
    }
    return {lineas,n}
  }
  const todas=units.map(u=>u[0])
  function encuadre(t,w,h){
    const b=bounds(t.ids.length?t.ids:todas,true)
    return {camara:b,s:.94*Math.min(w/Math.max(1,b.w),h/Math.max(1,b.h))}
  }
  function mapa(t,x,y,w,h,detalle){
    const {camara:b,s}=detalle||encuadre(t,w,h)
    const {m,zona}=t
    const limite=zona
    g.save()
    caja(x,y,w,h,'#dceef7',26);g.clip()
    g.translate(x+w/2,y+h/2);g.scale(s,s);g.translate(-b.x,-b.y)
    g.fillStyle='#f6f6ef';g.fill(new Path2D(land),'evenodd')
    g.lineJoin='round'
    function borde(path,color,ancho,guiones=[]){
      g.strokeStyle=color;g.lineWidth=ancho/s
      g.setLineDash(guiones.map(v=>v/s));g.stroke(path)
    }
    for(const [id,,,,d] of units){
      const path=new Path2D(d)
      g.fillStyle=t.color?t.color(id):m.groups[m.by[id]].color
      g.globalAlpha=zona&&!zona.has(id) ? .19 : 1
      g.fill(path,'evenodd');borde(path,g.fillStyle,1.2)
    }
    g.globalAlpha=1
    let originales='',contorno='',internas=''
    for(const [i,j,d] of front){
      const dentro=!zona||zona.has(i)||zona.has(j)
      if(limite&&limite.has(i)!==limite.has(j))contorno+=d
      const interno=m.by[i]===m.by[j]
      if(!interno&&m.by[j]){
        if(zona&&zona.has(i)&&zona.has(j))internas+=d
        else borde(new Path2D(d),zona?'#25425e32':'#25425eae',2)
      }else if(interno&&t.divisiones&&dentro)borde(new Path2D(d),'#ffffff',t.ids.length?1.6:.65)
      if(t.original&&original.by[i]!==original.by[j]&&original.by[j])originales+=d
    }
    for(const d of [internas,contorno])if(d){
      const path=new Path2D(d)
      borde(path,'white',9);borde(path,navy,5)
    }





    if(originales)borde(new Path2D(originales),'#263852',3,[9,7])
    // Recorte exterior igual al de Comparar. Incluye también costas e islas.
    function cambio(ids,color,dash){
      if(!ids?.size)return
      const union=[...ids].map(id=>unit[id][4]).join(' ')
      const path=new Path2D(union)
      g.save()
      g.clip(new Path2D('M-50000 -50000H50000V50000H-50000Z '+union),'evenodd')
      borde(path,'white',12);borde(path,color,8,dash)
      g.restore()
    }
    cambio(t.perdido,'#bf3046',[12,7])
    cambio(t.ganado,'#007b57',[])







    if(t.ids.length===1)borde(new Path2D(unit[t.ids[0]][4]),navy,4)
    g.restore()
  }
  // Las posiciones se calculan en píxeles del PNG, con la geometría del escenario.
  // La máscara local permite comprobar también entrantes, enclaves e islas.
  // Segunda y tercera oportunidad, después de la prueba de contención completa.
  // La máscara distingue la provincia, sus vecinas y el fondo libre del mapa.
  function flexibilizar362(t,partes,w,h,proyectar,s){
    if(!partes.some(p=>!p.puesto))return
    const unico=partes.length===1&&t.ids.length>0
    const canvas=document.createElement('canvas')
    canvas.width=w;canvas.height=h
    const c=canvas.getContext('2d',{willReadFrequently:true})
    const cero=proyectar([0,0])
    c.setTransform(s,0,0,s,cero.x,cero.y)
    c.lineWidth=1.3/s
    c.lineJoin='round'
    const dueno=new Map()
    partes.forEach((p,i)=>{
      p.codigo=i+1
      for(const u of p.rows)dueno.set(u[0],p.codigo)
    })
    for(const [id,,,,d] of units){
      const k=dueno.get(id)||65535
      c.fillStyle=c.strokeStyle='rgb('+(k>>8)+','+(k&255)+',0)'
      const path=new Path2D(d)
      c.fill(path,'evenodd');c.stroke(path)
    }
    const pix=c.getImageData(0,0,w,h).data
    function leer(x,y){
      const i=(Math.floor(y)*w+Math.floor(x))*4
      return pix[i+3]<96?0:pix[i]*256+pix[i+1]
    }
    const ocupados=partes.filter(p=>p.puesto).map(p=>p.puesto)
    const choca=(p,x,y,rx,ry)=>ocupados.some(r=>Math.abs(x-r.x)<rx+r.rx+7&&Math.abs(y-r.y)<ry+r.ry+7)||
      partes.some(q=>q!==p&&Math.abs(x-q.centro.x)<rx+24&&Math.abs(y-q.centro.y)<ry+24)
    const libre=(p,x,y,rx,ry)=>x-rx>=10&&y-ry>=10&&x+rx<=w-10&&y+ry<=h-10&&!choca(p,x,y,rx,ry)
    fuente(35,700)
    const faltan=partes.filter(p=>!p.puesto)
    for(const p of faltan){
      p.opciones=[[p.nombre],splitName(p.nombre)].filter(Boolean).map(lineas=>{
        const radios=lineas.map(l=>Math.ceil(g.measureText(l).width/2)+5)
        return {lineas,radios,rx:Math.max(...radios),ry:20*lineas.length+3}
      }).filter(o=>o.rx*2<w-20)
      // Medir cada renglón en vez de penalizar el aire alrededor de las letras.
      let mejor=null,puntaje=-Infinity
      for(const o of p.opciones)for(const [i,ancla] of p.puntos.entries()){
        const {x,y}=ancla
        if(!libre(p,x,y,o.rx,o.ry)||leer(x,y)!==p.codigo)continue
        let cobertura=0,vecina=0
        for(const [j,rx] of o.radios.entries()){
          const cy=y+40*(j-(o.radios.length-1)/2)
          let propios=0,otros=0,n=0
          for(let dy=-15;dy<=15;dy+=5)for(let dx=-rx;dx<=rx;dx+=4){
            const id=leer(x+dx,cy+dy)
            if(id===p.codigo)propios++
            else if(id)otros++
            n++
          }
          cobertura+=propios/n
          vecina=Math.max(vecina,otros/n)
        }
        cobertura/=o.radios.length
        if(cobertura<(unico?.41:.64)||vecina>(unico&&!t.color?.24:.055))continue
        const puntos=cobertura-vecina-i*.005-o.lineas.length*.018
        if(puntos>puntaje){mejor={...o,x,y};puntaje=puntos}
      }
      if(mejor){p.puesto=mejor;ocupados.push(mejor)}
    }
    // Líneas cortas desde el interior hasta una zona sin territorios.
    for(const p of faltan){
      if(p.puesto)continue
      let mejor=null,costo=Infinity
      // Una provincia alargada puede tener más espacio cerca de sus extremos.
      const puntos=p.puntos.slice(0,12)
      const centro=proyectar([p.box.x,p.box.y])
      const top=Math.max(6,centro.y-p.box.h*s/2),bottom=Math.min(h-6,centro.y+p.box.h*s/2)
      for(let y=top+5;y<bottom;y+=Math.max(11,(bottom-top)/32)){
        let largo=0,mejor=0,x
        for(let col=Math.max(0,centro.x-p.box.w*s/2);col<Math.min(w,centro.x+p.box.w*s/2);col+=3){
          largo=leer(col,y)===p.codigo?largo+3:0
          if(largo>mejor){mejor=largo;x=col-(largo-3)/2}
        }
        if(mejor>=20)puntos.push({x,y})
      }
      function colocar(vertical){
        const pendientes=vertical?[0,.55,-.55]:[0,.45,-.45,.9,-.9]
        for(const o of p.opciones)for(const ancla of puntos){
          for(const dir of [1,-1])for(const pendiente of pendientes){
            const dx=vertical?pendiente:dir,dy=vertical?dir:pendiente
            const guia=[]
            for(let d=0;d<=160&&d<costo;d+=4){
              const px=ancla.x+dx*d,py=ancla.y+dy*d
              if(px<8||px>w-8||py<8||py>h-8||choca(p,px,py,4,4))break
              const k=leer(px,py)
              if(k&&k!==p.codigo&&leer(px+dx*3,py+dy*3))break
              guia.push({x:px,y:py,rx:4,ry:4})
              if(k||d<28||d%8)continue
              const x=vertical?Math.min(w-o.rx-10,Math.max(o.rx+10,px)):px+dir*(o.rx+5)
              const y=vertical?py+dir*(o.ry+4):py
              if(vertical&&Math.abs(x-px)>o.rx-10)continue
              const valor=vertical?d+Math.abs(px-x)*.2+Math.abs(pendiente)*16:
                d*Math.hypot(1,pendiente)+Math.abs(pendiente)*18+o.lineas.length*14+Math.hypot(px-p.centro.x,py-p.centro.y)*.18
              if(valor>=costo||!libre(p,x,y,o.rx,o.ry))continue
              let vacio=true
              for(let j=y-o.ry;j<=y+o.ry&&vacio;j+=3)for(let i=x-o.rx;i<=x+o.rx;i+=3)
                if(leer(i,j)){vacio=false;break}
              if(!vacio)continue
              mejor={...o,x,y,guia:guia.slice()}
              costo=valor
              break
            }
          }
        }
      }
      colocar(false)
      if(!mejor&&p.box.w*s>12&&p.box.h*s>12)colocar(true)
      if(mejor){p.puesto=mejor;ocupados.push(mejor,...mejor.guia)}
      else if(unico&&simple)p.omitir=true
    }
  }
  function guias362(plan){
    for(const n of plan.nombres){
      if(!n.guia)continue
      const a=n.guia[0],b=n.guia.at(-1)
      g.save()
      g.lineCap='round'
      g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y)
      for(const [color,ancho] of [['white',7],[navy,3]]){
        g.strokeStyle=color;g.lineWidth=ancho;g.stroke()
      }
      g.beginPath();g.arc(a.x,a.y,6,0,2*Math.PI)
      g.fillStyle=navy;g.fill();g.strokeStyle='white';g.lineWidth=2;g.stroke()
      g.restore()
    }
  }

  function candidatos(t,w,h){
    const {camara:b,s}=encuadre(t,w,h)
    const proyectar=([px,py])=>({x:w/2+(px-b.x)*s,y:h/2+(py-b.y)*s})
    const mascara=document.createElement('canvas')
    const ctx=mascara.getContext('2d',{willReadFrequently:true})
    const partes=t.grupos.map(({key:id,rows,nombreLocal})=>{
      const forma=labelShape(rows), nombre=nombreLocal||t.m.groups[id].name
      let anchors=forma.anchors
      if(!anchors.length)anchors=labelShape([rows[0]]).anchors
      if(!anchors.length){
        const vertice=rows[0][4].match(/M\s*(-?[\d.]+)[,\s]+(-?[\d.]+)/i)
        anchors=vertice?[[Number(vertice[1]),Number(vertice[2])]]:[[forma.box.x,forma.box.y]]
      }
      const puntos=anchors.map(proyectar)
      return {id,nombre,rows,puntos,box:forma.box,centro:puntos[0]}
    })
    fuente(35,700)
    for(const parte of partes){
      const {box,nombre,rows,puntos}=parte
      const lx=Math.max(0,Math.floor(w/2+(box.x-box.w/2-b.x)*s)-2)
      const ly=Math.max(0,Math.floor(h/2+(box.y-box.h/2-b.y)*s)-2)
      const ancho=Math.max(1,Math.min(w-lx,Math.ceil(box.w*s)+6))
      const alto=Math.max(1,Math.min(h-ly,Math.ceil(box.h*s)+6))
      const opciones=[[nombre],splitName(nombre)].filter(Boolean).map(lineas=>({
        lineas,rx:Math.ceil(Math.max(...lineas.map(l=>g.measureText(l).width))/2)+5,ry:lineas.length*20+3
      })).filter(o=>o.rx*2<=ancho&&o.ry*2<=alto)
      let puesto
      if(opciones.length){
        mascara.width=ancho;mascara.height=alto
        ctx.setTransform(s,0,0,s,w/2-b.x*s-lx,h/2-b.y*s-ly)
        ctx.lineWidth=1.4/s;ctx.lineJoin='round'
        for(const u of rows){const ruta=new Path2D(u[4]);ctx.fill(ruta,'evenodd');ctx.stroke(ruta)}
        const pixels=ctx.getImageData(0,0,ancho,alto).data
        for(const o of opciones){
          const punto=puntos.find(({x,y})=>{
            const left=Math.floor(x-lx-o.rx),right=Math.ceil(x-lx+o.rx)
            const top=Math.floor(y-ly-o.ry),bottom=Math.ceil(y-ly+o.ry)
            if(left<0||top<0||right>=ancho||bottom>=alto)return false
            if(partes.some(q=>q!==parte&&Math.abs(x-q.centro.x)<o.rx+22&&Math.abs(y-q.centro.y)<o.ry+22))return false
            for(let py=top;py<=bottom;py++)for(let px=left;px<=right;px++)
              if(pixels[(py*ancho+px)*4+3]<180)return false
            return true
          })
          if(punto){puesto={...o,...punto};break}
        }
      }
      parte.puesto=puesto
    }
    flexibilizar362(t,partes,w,h,proyectar,s)
    return partes.sort((a,b)=>a.centro.y-b.centro.y||a.centro.x-b.centro.x)
  }
  // Un ID reutilizado con otro nombre no implica continuidad territorial.
  // Primero se enumera A de norte a sur y después se agregan las altas de B.
  function numerar(lados){
    const pares=new Map(),lista=[]
    lados.forEach((partes,i)=>{
      for(const parte of partes){
        const clave=JSON.stringify([parte.id,parte.nombre])
        if(!pares.has(clave))pares.set(clave,[])
        pares.get(clave)[i]=parte

      }
    })
    for(const par of pares.values()){
      if(par.every(r=>r.puesto||r.omitir))continue
      const [a,b]=par
      let nombre=(a||b).nombre
      if(doble&&(!a||!b))nombre+=' · '+(a?'A':'B')

      const numero=lista.length+1
      lista.push({nombre,numero})
      par.forEach(r=>r.numero=numero)
    }
    return lista
  }
  function prepararRotulos(t,partes,w,h,lado){
    const {camara:b,s}=encuadre(t,w,h)
    const proyectar=([px,py])=>({x:w/2+(px-b.x)*s,y:h/2+(py-b.y)*s})
    const nombres=partes.filter(r=>!r.numero&&r.puesto).map(r=>r.puesto)
    const guias=nombres.flatMap(n=>n.guia||[])
    const refs=partes.filter(r=>r.numero)
    const distancia=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y)
    let marcas=[]
    for(const ref of refs){
      const punto=ref.puntos.find(p=>marcas.every(m=>distancia(p,m)>=46)&&guias.every(g=>distancia(p,g)>=26)&&
        nombres.every(n=>Math.abs(p.x-n.x)>=n.rx+22||Math.abs(p.y-n.y)>=n.ry+22))
      if(punto)marcas.push({...punto,refs:[ref]})
      else{
        const vecina=marcas.reduce((a,m)=>distancia(m,ref.centro)<distancia(a,ref.centro)?m:a)
        vecina.refs.push(ref)
      }
    }
    // Si hay muchas ampliaciones contiguas, reunirlas en detalles regionales.
    // Reutilizar una posición ya despejada evita superponer la letra con un nombre.
    if(marcas.filter(m=>m.refs.length>1).length>9){
      const regiones=new Map()
      for(const m of marcas){
        const celda=Math.floor(m.x/140)+','+Math.floor(m.y/140)
        if(!regiones.has(celda))regiones.set(celda,[])
        regiones.get(celda).push(m)
      }
      marcas=[...regiones.values()].map(region=>{
        const refs=region.flatMap(m=>m.refs)
        const centro={x:refs.reduce((v,r)=>v+r.centro.x,0)/refs.length,y:refs.reduce((v,r)=>v+r.centro.y,0)/refs.length}
        const cerca=region.reduce((a,m)=>distancia(m,centro)<distancia(a,centro)?m:a)
        return {x:cerca.x,y:cerca.y,refs}
      })
    }
    // Sólo se agregan nombres locales que caben sin tocar las referencias.
    fuente(30,500)
    if(t.locales&&t.ids.length>1){
      for(const id of t.ids){
        if(t.zona&&!t.zona.has(id))continue
        const nombre=unit[id][1],r=frameBox(id),rx=g.measureText(nombre).width/2+8
        if(r.width*s<rx*2||r.height*s<46)continue
        const punto=labelShape([unit[id]]).anchors.find(a=>a[2]*s>rx*2)
        if(!punto)continue
        const {x,y}=proyectar(punto)
        if(x<rx||x>w-rx||y<20||y>h-20)continue
        if([...nombres,...guias].some(n=>Math.abs(x-n.x)<rx+n.rx&&Math.abs(y-n.y)<20+n.ry))continue
        if(marcas.some(m=>Math.abs(x-m.x)<rx+24&&Math.abs(y-m.y)<44))continue
        nombres.push({lineas:[nombre],x,y,rx,ry:20,local:true})
      }
    }
    const plan={nombres,marcas,detalles:[]}
    if(!refs.length)return plan
    const puedeIrDentro=!doble||lados.some(l=>!l.some(r=>r.numero))
    const buscar=puedeIrDentro||marcas.some(m=>m.refs.length>1)?espacios(plan,b,s,w,h):null
    // Cada detalle usa el mismo mapa y encuadre que su marcador.
    function detalle(lista,ancho,alto){
      const xs=lista.map(r=>r.centro.x),ys=lista.map(r=>r.centro.y)
      const dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys)
      const centro={x:(Math.min(...xs)+Math.max(...xs))/2,y:(Math.min(...ys)+Math.max(...ys))/2}
      const escala=lista.length===1?Math.max(4,Math.min(500,150/Math.max(.01,lista[0].box.w*s,lista[0].box.h*s))):
        Math.min((ancho-72)/Math.max(dx,.01),(alto-72)/Math.max(dy,.01),1000)
      if(lista.some((r,i)=>lista.slice(i+1).some(q=>distancia(r.centro,q.centro)*escala<46)))return null
      return {lista,centro,escala,camara:{x:b.x+(centro.x-w/2)/s,y:b.y+(centro.y-h/2)/s},s:s*escala}
    }
    // Si ni siquiera ampliando se distinguen todos los puntos, separar el grupo.
    function externo(lista,codigo){
      const panel=detalle(lista,458,236)
      if(panel){plan.detalles.push({...panel,codigo,t});return}
      function extension(e){const v=lista.map(r=>r.centro[e]);return Math.max(...v)-Math.min(...v)}
      const eje=extension('x')>extension('y')?'x':'y'
      const orden=[...lista].sort((a,b)=>a.centro[eje]-b.centro[eje])
      const mitad=Math.floor(lista.length/2)
      externo(orden.slice(0,mitad),codigo)
      externo(orden.slice(mitad),codigo)
    }
    for(const marca of marcas){
      const lista=marca.refs
      if(lista.length===1){marca.texto=lista[0].numero;continue}
      for(const [ancho,alto] of [[280,210],[220,166]]){
        const panel=detalle(lista,ancho,alto)
        if(!panel)continue
        const caja=buscar(ancho,alto,marca)
        if(!caja)continue
        marca.detalle={...panel,caja,t}
        break
      }
      if(!marca.detalle){
        marca.texto=lado+(plan.detalles.length+1)
        externo(lista,marca.texto)
      }
    }
    if(!plan.detalles.length&&puedeIrDentro){
      fuente(41,600)
      const ancho=Math.ceil(Math.max(130,...lista.map(r=>g.measureText(r.nombre).width)))+88
      plan.interior=buscar(ancho,90+66*lista.length)
    }
    return plan
  }
  // Máscara a escala 1:4. Nunca cubrir territorio, ni siquiera si está atenuado.
  function espacios(plan,b,s,w,h){
    const paso=4,margen=16
    const cols=Math.ceil(w/paso),filas=Math.ceil(h/paso)
    const canvas=document.createElement('canvas')
    canvas.width=cols;canvas.height=filas
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    ctx.setTransform(s/paso,0,0,s/paso,(w/2-b.x*s)/paso,(h/2-b.y*s)/paso)
    ctx.lineWidth=2/s;ctx.lineJoin='round'
    for(const u of units){
      const ruta=new Path2D(u[4])
      ctx.fill(ruta,'evenodd')
      ctx.stroke(ruta)
    }
    ctx.setTransform(1/paso,0,0,1/paso,0,0)
    const obstaculos=[]
    function reservar(x,y,rx,ry,marca){
      obstaculos.push({x,y,rx,ry,marca})
      ctx.fillRect(x-rx,y-ry,2*rx,2*ry)
    }
    for(const n of plan.nombres){reservar(n.x,n.y,n.rx,n.ry);for(const p of n.guia||[])reservar(p.x,p.y,5,5)}
    for(const m of plan.marcas)reservar(m.x,m.y,22,22,m)
    return function buscar(ancho,alto,origen){
      if(ancho+2*margen>w||alto+2*margen>h)return null
      const pixeles=ctx.getImageData(0,0,cols,filas).data
      const libres=new Uint16Array(cols)
      let mejor=null,distancia=480
      for(let y=filas-1;y>=0;y--){
        let tramo=0
        for(let x=cols-1;x>=0;x--){
          libres[x]=pixeles[4*(y*cols+x)+3]?0:libres[x]+1
          tramo=libres[x]*paso>=alto+2*margen?tramo+paso:0
          if(tramo<ancho+2*margen)continue
          const caja={x:x*paso+margen,y:y*paso+margen,w:ancho,h:alto}
          if(!origen)return caja
          const dx=caja.x+ancho/2-origen.x,dy=caja.y+alto/2-origen.y
          const d=Math.hypot(dx,dy)
          if(d>=distancia)continue
          const fin=1-1/Math.max(Math.abs(dx)*2/ancho,Math.abs(dy)*2/alto)
          let libre=true
          for(let k=0;k<fin&&libre;k+=6/d){
            const px=origen.x+k*dx,py=origen.y+k*dy
            libre=!obstaculos.some(o=>o.marca!==origen&&Math.abs(px-o.x)<o.rx+6&&Math.abs(py-o.y)<o.ry+6)
          }
          if(libre){mejor=caja;distancia=d}
        }
      }
      if(mejor){
        const x=mejor.x+ancho/2,y=mejor.y+alto/2
        reservar(x,y,ancho/2,alto/2)
        ctx.lineWidth=8;ctx.beginPath();ctx.moveTo(origen.x,origen.y);ctx.lineTo(x,y);ctx.stroke()
      }
      return mejor
    }
  }
  function numero(t,x,y){
    g.beginPath();g.arc(x,y,21,0,2*Math.PI);g.fillStyle=navy;g.fill()
    g.lineWidth=3;g.strokeStyle='white';g.stroke()
    texto(t,x,y+9,27,'white',37,'center',700)
  }
  function dibujarDetalle(panel,{x,y,w,h}){
    const {t,lista,centro,escala}=panel
    mapa(t,x,y,w,h,panel)
    for(const ref of lista)numero(ref.numero,x+w/2+(ref.centro.x-centro.x)*escala,
      y+h/2+(ref.centro.y-centro.y)*escala)
  }
  function dibujarRotulos(plan,x,y){
    g.save();g.translate(x,y);g.lineJoin='round'
    for(const m of plan.marcas){
      if(!m.detalle)continue
      const b=m.detalle.caja
      g.beginPath();g.moveTo(m.x,m.y);g.lineTo(b.x+b.w/2,b.y+b.h/2)
      for(const [color,grosor] of [['white',8],[navy,3]]){
        g.strokeStyle=color;g.lineWidth=grosor;g.stroke()
      }
      g.beginPath();g.arc(m.x,m.y,10,0,2*Math.PI)
      g.fillStyle=navy;g.fill();g.lineWidth=4;g.strokeStyle='white';g.stroke()
      caja(b.x-6,b.y-6,b.w+12,b.h+12,'white',31)
      g.strokeStyle=navy;g.lineWidth=2;g.stroke()
      dibujarDetalle(m.detalle,b)
    }
    guias362(plan)
    fuente(29,650);g.textAlign='center';g.textBaseline='middle'
    for(const n of plan.nombres)n.lineas.forEach((l,i)=>{
      fuente(n.local?30:35,n.local?500:700)
      const yy=n.y+(i-(n.lineas.length-1)/2)*40
      g.lineWidth=3;g.strokeStyle='#fffffff0';g.strokeText(l,n.x,yy)
      g.fillStyle=navy;g.fillText(l,n.x,yy)
    })
    g.textBaseline='alphabetic'
    for(const m of plan.marcas)if(!m.detalle)numero(m.texto,m.x,m.y)
    if(plan.interior)referencias(plan.interior)
    g.restore()
  }
  // Si un nombre excede el ancho de la columna, se conserva el tamaño de letra.
  function lineasReferencia(nombre,ancho){
    const lineas=[]
    while(g.measureText(nombre).width>ancho){
      let fin=1
      while(g.measureText(nombre.slice(0,fin+1)).width<=ancho)fin++
      const corte=nombre.lastIndexOf(' ',fin)
      if(corte>0)fin=corte
      lineas.push(nombre.slice(0,fin))
      nombre=nombre.slice(fin).trimStart()
    }
    lineas.push(nombre)
    return lineas
  }
  function referencias({x,y,w,h}){
    caja(x,y,w,h,'white',22)
    texto(doble&&!interior?'Referencias · A y B':'Referencias',x+20,y+53,42,navy,w-40)
    y+=75
    for(const [i,panel] of detalles.entries()){
      const iz=x+(i%3+.5)*w/3-229,top=y+Math.floor(i/3)*308
      texto('Detalle '+panel.codigo,iz,top+34,39)
      dibujarDetalle(panel,{x:iz,y:top+49,w:458,h:236})
    }
    y+=altoDetalles
    const paso=w/columnas
    for(const [i,ref] of entradas.entries()){
      const iz=x+(i%columnas)*paso+36,centro=y+29+ref.fila
      numero(ref.numero,iz,centro)
      ref.lineas.forEach((l,j)=>texto(l,iz+34,centro+14+j*49,41,navy,paso-86,'left',600))
    }
  }
  const encabezado=titular(titulo)
  const simple=p.mapas.length===1,doble=p.mapas.length===2
  const nacional=simple&&!p.mapas[0].ids.length
  const ancho=nacional?850:doble?738:1504
  const alto=nacional?1400:doble&&!p.mapas[0].ids.length?1310:770




  const lados=p.mapas.map(t=>candidatos(t,ancho,alto))
  const lista=numerar(lados)
  const planes=p.mapas.map((t,i)=>prepararRotulos(t,lados[i],ancho,alto,doble?'AB'[i]:'D'))
  const interior=planes.find(plan=>plan.interior)?.interior
  const detalles=planes.flatMap(plan=>plan.detalles)
  const integrar362=nacional&&lista.length&&!detalles.length&&!interior&&p.orden362?.length===p.tablas[0]?.filas.length&&p.orden362
  const indice362=new Map(lados[0]?.map(r=>[r.id,r.numero]))
  const altoDetalles=Math.ceil(detalles.length/3)*308
  // Usar la distribución más baja, favoreciendo las filas de una sola línea.
  function distribuir(columnas){
    const espacio=(interior?.w||1504)/columnas-86
    const entradas=lista.map(r=>({numero:r.numero,lineas:lineasReferencia(r.nombre,espacio)}))
    let altoLista=0
    for(let i=0;i<entradas.length;i+=columnas){
      const fila=entradas.slice(i,i+columnas)
      for(const ref of fila)ref.fila=altoLista
      altoLista+=66+49*(Math.max(...fila.map(r=>r.lineas.length))-1)
    }
    return {columnas,entradas,altoLista}
  }
  fuente(41,600)
  const opciones=interior||lista.length<2?[1]:[2,3].filter(n=>n<=lista.length)
  const {columnas,entradas,altoLista}=opciones.map(distribuir).sort((a,b)=>a.altoLista-b.altoLista)[0]
  const bloques=[]
  let y=254+(encabezado.lineas.length-1)*94
  function bloque(h,dibujar){
    bloques.push({y,dibujar})
    y+=h
  }
  // Medir antes de dibujar. Las filas crecen para conservar nombres y cifras.
  const tablas=p.tablas.filter(t=>t.filas.length)
  function medirTabla(t,w,lateral=false){
    const {columnas,filas}=t
    const espacio=w-32, columnasN=columnas.length
    const tam=lateral?39:columnasN>=5?42:47
    const cab=lateral?35:42
    const altoLinea=tam+9
    const anchos=columnas.map((nombre,j)=>{
      fuente(cab,700)
      let ideal=g.measureText(nombre).width
      fuente(tam,650)
      for(const fila of filas)ideal=Math.max(ideal,g.measureText(fila[j]).width)
      return Math.ceil(ideal)+32
    })
    const resto=anchos.slice(1).reduce((a,b)=>a+b,0)
    const primero=lateral?espacio*.51:Math.min(espacio*.64,Math.max(espacio*(columnasN>=5?.21:.30),espacio-resto))
    const medidas=anchos.map((a,j)=>j?a*(espacio-primero)/resto:primero)
    let alto=0
    const rows=[columnas,...filas].map((fila,i)=>{
      const peso=i===0||i-1===t.destacada?700:550,n=i?tam:cab
      fuente(n,peso)
      let x=16
      const celdas=fila.map((dato,j)=>{
        const color=i&&j===0&&t.colores?.[i-1]
        const numero362=integrar362&&i&&j===0&&t===p.tablas[0]?indice362.get(p.orden362[i-1]):null
        const dx=numero362?56:color?46:0,ancho=medidas[j]-30-dx
        const contenido=String(dato)
        const lineas=g.measureText(contenido).width<=ancho?[contenido]:
          contenido.includes(' · ')&&j?contenido.split(' · '):
          /^[+−–-]?[\d.,]+(?: %)?$/.test(contenido)?[contenido]:lineasReferencia(contenido,ancho)
        const iz=x+15
        x+=medidas[j]
        return {lineas,color,numero362,iz,pos:j?x-15:iz+dx,ancho}
      })
      const h=Math.max(...celdas.map(c=>c.lineas.length))*altoLinea+(lateral?30:filas.length>24?26:44)
      alto+=h
      return {h,n,peso,celdas}
    })
    return {alto,dibujar(x,y){
      caja(x,y,w,alto,'white',24)
      rows.forEach(({h,n,peso,celdas},i)=>{
        const centro=y+h/2, activa=i>0&&i-1===t.destacada
        if(!i||activa)caja(x+4,y+4,w-8,h-8,activa?'#e4f0ff':'#dae9f7',16)
        else if(i>1)caja(x+28,y,w-56,2,'#d9e5ef')
        celdas.forEach(({lineas,color,numero362,iz,pos,ancho},j)=>{
          if(numero362)numero(numero362,x+iz+21,centro)
          if(color)caja(x+iz,centro-16,32,32,color,8)
          lineas.forEach((l,k)=>texto(l,x+pos,centro+n*.34+(k-(lineas.length-1)/2)*altoLinea,n,
            activa?azul:i?navy:gris,ancho,j?'right':'left',peso))
        })
        y+=h
      })
    }}
  }
  let lateral
  if(nacional&&tablas[0]?.columnas.length===2&&tablas[0].filas.length<=7){
    const corta=medirTabla(tablas[0],622,true)
    if(corta.alto<=alto-650){lateral=corta;tablas.shift()}
  }
  function cifras(x,top,w,vertical=false){
    const paso=vertical?w:(w+18)/p.cifras.length
    const h=vertical?(lateral?(alto-lateral.alto)/p.cifras.length-20:246):192
    if(vertical&&!lateral)top+=(alto-p.cifras.length*(h+20))/2
    p.cifras.forEach(([valor,nombre],i)=>{
      const iz=x+(vertical?0:i*paso),arr=top+(vertical?i*(h+20):0)
      const ancho=vertical?w:paso-18
      caja(iz,arr,ancho,h,'white',24)
      texto(valor,iz+24,arr+h/2-3,66,azul,ancho-48,'left',720)
      texto(nombre,iz+24,arr+h/2+59,44,gris,ancho-48,'left',550)
    })
  }
  fuente(53,650)
  const bajada=lineasReferencia(p.bajada,1488)
  bloque(56+bajada.length*66,top=>bajada.forEach((l,i)=>texto(l,56,top+78+i*66,53,navy,1488)))
  if(p.leyenda)bloque(90,top=>{
    texto(p.leyenda,56,top+47,42,gris,1100)
    p.escala.forEach((color,i)=>caja(1190+70*i,top+14,68,40,color,5))
  })

  if(p.mapas.length){
    const t=p.mapas[0]
    const claves=[]
    if(t.perdido?.size)claves.push(['Territorio perdido','#bf3046',[12,7]])
    if(t.ganado?.size)claves.push(['Territorio incorporado','#007b57',[]])
    if(t.original)claves.push(['Límites originales',navy,[9,7]])



    if(claves.length)bloque(72,top=>claves.forEach(([nombre,color,trazo],i)=>{
      const x=56+Math.min(550,1490/claves.length)*i
      g.save();g.beginPath();g.moveTo(x,top+24);g.lineTo(x+60,top+24)
      g.lineWidth=5;g.setLineDash(trazo);g.strokeStyle=color;g.stroke();g.restore()
      texto(nombre,x+76,top+35,41,gris,1490/claves.length-90)
    }))
    const rotulo=p.mapas.some(t=>t.rotulo)?70:0
    bloque(alto+rotulo+28,top=>{
      p.mapas.forEach((t,i)=>{
        const x=48+i*(ancho+28)
        if(t.rotulo){
          const prefijo=doble&&!t.rotulo.startsWith('AB'[i]+' · ')?'AB'[i]+' · ':''
          texto(prefijo+t.rotulo,x+6,top+42,44,navy,ancho-12)
        }
        mapa(t,x,top+rotulo,ancho,alto)
        dibujarRotulos(planes[i],x,top+rotulo)
      })
      if(nacional){
        cifras(930,top+rotulo,622,true)
        if(lateral)lateral.dibujar(930,top+rotulo+alto-lateral.alto)
      }
    })
    if(lista.length&&!interior&&!integrar362){
      const h=90+altoDetalles+altoLista
      bloque(h+28,top=>referencias({x:48,y:top,w:1504,h}))
    }
  }
  if(p.barras)for(const barra of p.barras)bloque(222,top=>{
    caja(48,top,1504,196,'white',24)
    texto(barra.label,82,top+64,39)
    texto(fmt(barra.n)+' bancas',1514,top+64,37,gris,650,'right')
    let x=82
    for(const [valor,color] of barra.datos){
      const w=1432*valor/barra.n
      if(!w)continue
      caja(x,top+90,w,76,color)
      if(w>90){
        caja(x+w/2-42,top+100,84,56,'#ffffffeb',12)
        texto(valor,x+w/2,top+142,40,navy,78,'center')
      }
      x+=w
    }
  })
  if(!nacional&&p.cifras.length)bloque(218,top=>cifras(48,top,1504))
  for(const f of p.lista365||[]){
    fuente(48,750)
    const nombres=lineasReferencia(f.nombre,890)
    fuente(41,550)
    const detalles=lineasReferencia(f.detalle,1380)
    const h=38+55*nombres.length+49*detalles.length
    bloque(h+10,top=>{
      caja(48,top,1504,h,'white',20)
      caja(78,top+32,34,34,f.color,9)
      nombres.forEach((s,i)=>texto(s,132,top+65+i*55,48,navy,890,'left',750))
      texto(f.valor,1520,top+65,46,navy,475,'right',700)
      detalles.forEach((s,i)=>texto(s,132,top+60+nombres.length*55+i*49,41,gris,1380,'left',550))
    })
  }
  for(const t of tablas){
    const tabla=medirTabla(t,1504)
    bloque(tabla.alto+30,top=>tabla.dibujar(48,top))
  }
  const altura=Math.max(1120,y+162)
  // Mantener un solo archivo dentro de los límites del navegador para escenarios extremos.
  const escala=Math.min(1,30000/altura,Math.sqrt(32000000/(1600*altura)))
  const c=document.createElement('canvas')
  c.width=Math.ceil(1600*escala);c.height=Math.ceil(altura*escala)
  g=c.getContext('2d',{willReadFrequently:true})
  g.scale(escala,escala)
  caja(0,0,1600,altura,'#f1f6fa')
  caja(0,0,1600,bloques[0].y,navy)
  // Dibujar el mismo vector de la cabecera sin rasterizar antes de escalar el PNG.
  g.save()
  const marca = $('.brand svg')
  const escalaLogo = 64 / marca.viewBox.baseVal.width
  g.translate(60,36)
  g.scale(escalaLogo,escalaLogo)
  for(const parte of marca.children){
    const forma = new Path2D(parte.getAttribute('d') || '')
    if(parte.localName==='circle')
      forma.arc(parte.cx.baseVal.value,parte.cy.baseVal.value,parte.r.baseVal.value,0,2*Math.PI)
    g.fillStyle = parte.getAttribute('fill')
    g.fill(forma)
    if(parte.hasAttribute('stroke')){
      g.strokeStyle = parte.getAttribute('stroke')
      g.lineWidth = Number(parte.getAttribute('stroke-width'))
      g.stroke(forma)
    }
  }
  g.restore()
  // Sobre la franja azul se usa la versión de la cabecera para fondo oscuro.
  g.save()
  g.font = '750 44px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif'
  g.letterSpacing = '-1.98px'
  g.textAlign = 'left'
  g.fillStyle = '#98caff'
  g.fillText('Re',140,84)
  g.fillStyle = '#f2f6fc'
  g.fillText('Argentina',140+g.measureText('Re').width,84)
  g.restore()

  texto([p.tipo,p.marca].filter(Boolean).join(' · ').toLocaleUpperCase('es-AR'),1536,84,34,p.marca?'#ffdb88':'#a6d7ff',1010,'right')
  encabezado.lineas.forEach((l,i)=>texto(l,60,201+i*94,encabezado.n,'white',1480,'left',750))
  for(const b of bloques)b.dibujar(b.y)
  caja(0,altura-162,1600,162,navy)
  texto(p.pie||'Simulación territorial · Censo 2022',62,altura-98,43,'white',1476)
  texto(p.fuente,62,altura-42,39,claro,725)
  texto(new URL(sitioPublico).hostname,1538,altura-42,37,'#a8daff',722,'right')
  return c
}


// Dos escenarios como máximo. Sólo viajan las copias elegidas y el contexto visible.
function camara4(){return [+cx.toFixed(1),+cy.toFixed(1),+z.toFixed(4)]}
function comparacion4(){
  const principal=pair.b==='original'?'a':'b', resto=principal==='b'?'a':'b'
  return {principal,otro:entry(pair[resto]),objeto:entry(pair[principal]),
    zona:territory?[territory.scenario===pair.a?'a':'b',territory.id]:null,
    unidad:inspect, lado:side}
}
function contexto4(){
  remember()
  const e=elecciones.abierta?elecciones.datos4():null
  const c=!e&&comparing?comparacion4():null
  const objeto=c?c.objeto:e?.ui.original?baseline:readonly?{...active,focus:current}:active
  const modo=e?'elecciones':c?'comparar':edit?'editar':'explorar'
  const datos={modo,modelo:e?.ui.model||modeloDe4(objeto)}
  if(c?.otro&&c.otro!==baseline)datos.otroModelo=modeloDe4(c.otro)
  if(!e){
    datos.camara=camara4()
    datos.capas=[showOriginal,borders,provinceLabels,unitLabels]
    datos.ciudades=verCiudades393
    if(destacada393&&!c)datos.ciudad=destacada393.id
    if(c)Object.assign(datos,{principal:c.principal,zona:c.zona,unidad:c.unidad,lado:c.lado})
    else if(detail && !edit)datos.unidad=detail
  }else if(!e.ui.fit&&(e.ui.zoom>1||e.ui.x!==0||e.ui.y!==0))datos.camara=[e.ui.x,e.ui.y,e.ui.zoom].map(v=>+v.toFixed(4))
  const opciones=[]
  let provincia
  if(e){
    const u=e.ui
    provincia=u.section==='pres'?u.group:u.chamber==='districts'?u.row:''
    if(u.section==='pres'&&u.local)opciones.push(['unidad',unit[u.local][1]])
  }else if(c){
    provincia=c.zona?.[1]
    if(c.unidad)opciones.push(['unidad',unit[c.unidad][1]])
  }else{
    // El destino del editor se conserva incluso al volver a la vista nacional.
    if(edit&&draftDestination)provincia=draftDestination
    else if(alcanceMapa4!=='pais'||datos.unidad)provincia=objeto.focus
    if(datos.unidad)opciones.push(['unidad',unit[datos.unidad][1]])
  }
  const m=e?.doble&&e.ui.section==='pres'&&e.ui.origen641==='a'?original:c&&c.zona?entry(pair[c.zona[0]]).map:objeto.map
  const grupo=m.groups[provincia]||original.groups[provincia]
  if(provincia&&provincia!=='pending'&&grupo&&(c||e||Object.values(m.by).includes(provincia))){
    opciones.push(['provincia',grupo.name])
  }
  opciones.push(['pais','País completo'])
  datos.alcance=opciones[0][0]
  return {modo,datos,e,c,objeto,otro:c?.otro,opciones,provincia}
}
// Cambiar el alcance en el diálogo no modifica la selección del editor.
function conAlcance4(origen,alcance){
  if(alcance===origen.datos.alcance)return origen
  const datos={...origen.datos,alcance}
  delete datos.ciudad
  if(alcance!=='unidad')delete datos.unidad
  if(alcance==='pais')delete datos.zona
  if(origen.e){
    delete datos.camara
    return {...origen,datos,e:elecciones.datos4(alcance)}
  }
  if(alcance==='pais')datos.camara=[0,0,1]
  else delete datos.camara
  return {...origen,datos}
}
async function prefijo4(ctx){
  const [url,otro]=await Promise.all([encodedLink(ctx.objeto),ctx.otro&&ctx.otro!==baseline?encodedLink(ctx.otro):''])
  return url+(ctx.e?'&'+ctx.e.params:'')+(otro?'&otra='+otro.split('#ver=')[1]:'')
}
function formarEnlace4(pref,datos,titulo){
  return pref+'&v4='+encodeURIComponent(JSON.stringify({...datos,titulo}))
}
async function leerEnlace4(params,shared){
  const p=new URLSearchParams(params.join('&'))
  if(!p.has('v4'))return {electoral:params.length?leerVistaElectoral(params,datosEleccion,shared.map,original):null}
  const check=ok=>{if(!ok)throw Error('Vista no válida')}
  check(p.getAll('v4').length===1&&p.getAll('otra').length<=1&&p.get('v4').length<=1200)
  const d=JSON.parse(p.get('v4'))
  const cmp=d.modo==='comparar',el=d.modo==='elecciones'
  check(['explorar','editar','comparar','elecciones'].includes(d.modo))
  check(d.alcance===undefined||['pais','unidad','provincia','traslado'].includes(d.alcance))
  check(typeof d.titulo==='string'&&d.titulo.length<=100)
  check(cmp||!p.has('otra'))
  const otro=cmp?(p.has('otra')?await decodeLink(p.get('otra')):baseline):null
  p.delete('v4');p.delete('otra')
  check(el||!p.size)
  const electoral=el?leerVistaElectoral(p.toString().split('&'),datosEleccion,shared.map,original):null
  for(const m of [d.modelo,d.otroModelo])check(m===undefined||typeof m==='string'&&Object.hasOwn(nombresModelo4,m))
  if(electoral?.model&&d.modelo)check(electoral.model===d.modelo)
  shared.modelo=electoral?.model||modeloDe4(d)
  if(otro&&otro!==baseline)otro.modelo=d.otroModelo||'fixed'
  if(d.ciudades!==undefined)check(typeof d.ciudades==='boolean')
  if(d.ciudad!==undefined)check(porId393.has(d.ciudad)&&!cmp&&!el&&(!d.unidad||porId393.get(d.ciudad).unidad===d.unidad))
  if(d.capas)check(Array.isArray(d.capas)&&d.capas.length===4&&d.capas.every(v=>typeof v==='boolean'))
  if(d.camara){
    check(Array.isArray(d.camara)&&d.camara.length===3&&d.camara.every(Number.isFinite))
    const [x,y,zoom]=d.camara
    check(Math.abs(x)<=50000&&Math.abs(y)<=50000&&zoom>=1&&zoom<=430)
    if(el)Object.assign(electoral,{x,y,zoom,manual4:true})
  }
  if(d.unidad!=null)check(typeof d.unidad==='string'&&Object.hasOwn(unit,d.unidad)&&(cmp||shared.map.by[d.unidad]===shared.focus))
  if(cmp){
    check(['a','b'].includes(d.principal)&&['a','b'].includes(d.lado))
    if(d.zona){
      check(Array.isArray(d.zona)&&d.zona.length===2&&['a','b'].includes(d.zona[0]))
      const m=(d.zona[0]===d.principal?shared:otro).map
      check(typeof d.zona[1]==='string'&&Object.values(m.by).includes(d.zona[1]))
    }
  }
  return {datos:d,otro,electoral}
}
function aplicarVista4(d,ref,copia=false){
  verCiudades393=d.ciudades===true
  destacada393=d.modo==='comparar'?null:porId393.get(d.ciudad)||null
  if(d.capas)[showOriginal,borders,provinceLabels,unitLabels]=d.capas
  if(d.modo==='comparar'){
    if(!comparing)enterComparison()
    pair=d.principal==='a'?{a:active.id,b:ref.id}:{a:ref.id,b:active.id}
    side=d.lado

    territory=d.zona?{scenario:pair[d.zona[0]],id:d.zona[1]}:null
    inspect=null
    draw()
    if(d.unidad)inspectUnit(d.unidad)
  }else{
    alcanceMapa4=d.alcance||((d.camara?.[2]||1)>1||current!=='06'?'provincia':'pais')
    edit=copia&&d.modo==='editar'
    detail=edit?null:d.unidad||null
    if(edit)limpiarOperacion314()
    draw()
  }
  compareFrame=null
  const provincial = !comparing && !copia && !detail && alcanceMapa4==='provincia'
  const ids = provincial ? data(current).map(u=>u[0]) : []
  marco51 = ids.length ? {id:current,box:bounds(ids)} : null
  if(marco51)return view()
  if(d.camara)[cx,cy,z]=d.camara
  else if(d.alcance==='provincia')focus(territory?[...territory.ids]:data(current).map(u=>u[0]))
  view()
}
function recibir4(info){
  if(info.electoral){
    if(info.electoral.model)active.modelo=info.electoral.model
    elecciones.abrir(info.electoral)
  }
  else if(info.datos)aplicarVista4(info.datos,info.otro)
  if(info.datos)ficha4(info.datos)
}


let publicacion4=null
const local4=location.protocol==='file:'
function accesoCompartir4(){
  return sq('compartir4','share','Compartir esta vista','title="Compartir esta vista"')
}
function compartir4(){
  const abrir=()=>{
    cerrarInicio()
    const origen=contexto4()
    const ctx=origen
    const p=fichaDatos4(ctx)
    const titulo=sugerencia316(ctx,p)
    const doble=ctx.otro&&ctx.otro!==baseline
    const vista=ctx.e?(ctx.e.ui.section==='pres'?'Presidenciales 2023':p.regla?'Congreso · '+p.regla:'Congreso')+(ctx.e.doble?' · Comparación':''):
      ctx.c?'Comparar':edit?'Rediseñar · Último mapa confirmado':ctx.opciones.length===1?'Explorar · País completo':'Explorar'
    const item=ctx.objeto
    const nativo=typeof navigator.share==='function'
    const mensaje=doble?'Incluye ambos mapas · A '+entry(pair.a).title+' y B '+entry(pair.b).title:
      ctx.c?'Incluye '+item.title+' y el mapa original':item.title
    const alerta=[ctx.otro,item].filter(Boolean).map(t=>draftHint(t,doble)).join('')
    const pieza=publicacion4={turno:0,origen,ctx,p,titulo,base:p.titulo.slice(0,100).toWellFormed(),canvas:null,nativo,titulos:new Map()}
    const selector=ctx.opciones.length>1?'<div role="group" aria-label="Territorio para compartir" class="alcance4">'+
      ctx.opciones.map(([k,n])=>btn('alcance4:'+k,'',esc(n),'',pressed(ctx.datos.alcance===k)+' title="'+esc(n)+'"')).join('')+'</div>':''
    const tituloHtml='<div class="titulo4"><b></b>'+btn('editar4','pen','Editar título','link')+'</div>'
    const previa='<section class="arte4">'+btn('ampliar4','','<span class="lienzo4"></span><small>'+ic('plus')+
      ' Ampliar</small>','mini4','aria-label="Ampliar imagen"')+'</section>'
    const imagenes='<div class="imagenes367">'+
      (nativo?btn('nativaImagen4','share','Compartir imagen','outline nativaImagen4','hidden'):'')+
      btn('png4','save','Descargar imagen','outline')+'</div>'
    const opciones='<details class="mas367"><summary>Más opciones'+ic('down')+'</summary>'+
      '<div class="ver4"><a target="_blank" rel="noopener noreferrer" hidden>'+ic('compass')+'Abrir como visitante ↗</a>'+
      '<details hidden><summary>Ver enlace</summary><input class="urlField namebox" aria-label="Enlace de la propuesta" readonly></details></div>'+
      btn('json4','save','<span>Descargar archivo editable<small>JSON para importar en Mis mapas</small></span>','archivo367')+
      '<div class="archivos367" aria-live="polite"></div></details>'
    dialog('compartir4','Compartir',
      '<div class="resumen4"><span>'+esc(vista)+'</span><strong>'+esc(mensaje)+'</strong></div>'+alerta+selector+
      '<div class="cuerpo4">'+tituloHtml+previa+
      '<section class="envio4"><div class="grupo4">'+
      '<div class="linkResult" aria-live="polite">Preparando enlace…</div>'+imagenes+
      '<div class="mencion53" role="status" aria-atomic="true"></div>'+
      '<p>El enlace conserva esta versión.</p>'+
      (local4?'<div class="local4">El enlace local requiere este archivo. Para otro dispositivo, usá la imagen o el JSON.</div>':'')+
      '</div>'+opciones+'<div class="estado4" role="status"></div></section></div>')















    const caja=$('.dialog')
    pieza.caja=caja
    caja.querySelector('h2').insertAdjacentHTML('afterend','<div class="barra391">'+btn('ampliar4','left','Volver','link')+btn('zoom391','plus','Acercar','outline')+'</div>')
    caja.querySelector('.urlField').onclick=e=>e.target.select()
    caja.querySelector('.ver4 a').onclick=e=>visitar61(pieza,e)
    const mas=caja.querySelector('.mas367')
    mas.ontoggle=()=>{
      if(mas.open&&caja.isConnected)mas.scrollIntoView({block:'nearest'})
      if(!mas.open)caja.querySelector('.archivos367').replaceChildren()
    }
    caja.querySelector('.ver4 details').ontoggle=e=>{
      if(e.target.open&&caja.isConnected){
        e.target.scrollIntoView({block:'nearest'})
        if(pieza.pref&&necesita61(pieza))publicar61(pieza).catch(()=>{})
      }
    }
    preparar4(pieza)
  }
  if(pendiente316()&&!(elecciones.abierta&&elecciones.contexto().original))compartirPendiente316(abrir)
  else abrir()
}
function preparar4(q){
  iniciarEnvio53(q)
  const solicitud=Symbol()
  q.solicitud=solicitud
  q.pref=q.url=q.largo61=q.pedido61=null
  q.fallo61=false
  $('.ver4 details').open=false
  $('.ver4 a').hidden=true
  $('.ver4 a').removeAttribute('href')
  $('.ver4 details').hidden=true
  $('.urlField').value=''
  $('.estado4').textContent=''
  $('.archivos367').replaceChildren();error('')
  $('.linkResult').textContent='Preparando enlace…'
  actualizarArte4(q)
  prefijo4(q.ctx).then(pref=>{
    if(!q.caja.isConnected||q.solicitud!==solicitud)return
    q.pref=pref
    actualizarUrl4(q)
  }).catch(()=>{
    if(q.caja.isConnected&&q.solicitud===solicitud)$('.linkResult').textContent='No se pudo crear el enlace. En Más opciones podés descargar el archivo editable.'
  })
}
function cambiarAlcance4(q,alcance){
  if(alcance===q.ctx.datos.alcance||!q.origen.opciones.some(([k])=>k===alcance))return
  clearTimeout(q.timer);q.timer=null
  q.titulos.set(q.ctx.datos.alcance,q.titulo)
  q.ctx=conAlcance4(q.origen,alcance)
  q.p=fichaDatos4(q.ctx)
  q.base=q.p.titulo.slice(0,100).toWellFormed()
  q.titulo=q.titulos.get(alcance)||sugerencia316(q.ctx,q.p)
  for(const b of q.caja.querySelectorAll('.alcance4 button'))b.setAttribute('aria-pressed',String(b.dataset.do==='alcance4:'+alcance))
  if($('.titulo4 textarea'))$('.titulo4').innerHTML='<b></b>'+btn('editar4','pen','Editar título','link')
  preparar4(q)
}
function actualizarUrl4(q){
  if(!q.pref)return
  iniciarEnvio53(q)
  const largo=formarEnlace4(q.pref,q.ctx.datos,q.titulo)
  if(q.largo61!==largo || !q.url){
    q.pedido61=null
    q.fallo61=false
    q.largo61=q.url=largo
    $('.ver4 details').open=false
  }else if(q.pedido61)return
  botones61(q)
}
function hayImagen75(canvas){
  const ctx=canvas.getContext('2d')
  if(!ctx||ctx.isContextLost?.())return false
  const altoPie=Math.round(170*canvas.width/1600)
  const arriba=ctx.getImageData(5,5,1,1).data
  const abajo=ctx.getImageData(5,canvas.height-altoPie,1,1).data
  return arriba[3]>200&&abajo[3]>200&&abajo[0]-arriba[0]>100
}
function actualizarArte4(q,reintento=false){
  if($('.titulo4 b'))$('.titulo4 b').textContent=q.titulo
  const cont=$('.lienzo4')
  q.archivo=null
  q.canvas=null
  if(q.nativo)$('.nativaImagen4').disabled=true
  try{
    const canvas=q.canvas=imagen4(q.p,q.titulo)
    if(!hayImagen75(canvas)){
      if(!reintento)return actualizarArte4(q,true)
      throw new Error('No se pudo dibujar la imagen')
    }
    canvas.addEventListener('contextlost',()=>{
      if(q.canvas===canvas&&q.caja.isConnected&&!q.timer&&!reintento)actualizarArte4(q,true)
    },{once:true})
    $('.mini4').disabled=$('[data-do=png4]').disabled=false
    $('[data-do=png4]').title='PNG · '+canvas.width+' × '+canvas.height+' px'
    canvas.setAttribute('aria-label',q.titulo+(/[?!.]$/.test(q.titulo)?' ':'. ')+q.p.bajada)
    cont.replaceChildren(canvas)

    if(q.nativo)canvas.toBlob(blob=>{
      if(q.timer||q.canvas!==canvas||!q.caja.isConnected)return
      const file=blob&&new File([blob],fileName(q.titulo,'png'),{type:'image/png'})
      const listo=file&&admiteImagen367(file)
      const enviar=$('.nativaImagen4')
      enviar.hidden=enviar.disabled=!listo
      if(listo)q.archivo=file





    })
  }catch(err){
    console.error(err)
    q.canvas=null
    if(q.nativo)$('.nativaImagen4').hidden=true
    cont.textContent='Imagen no disponible'
    $('.mini4').disabled=$('[data-do=png4]').disabled=true
  }
}
function admiteImagen367(file){
  try{return !!navigator.canShare?.({files:[file]})}catch{return false}
}
function json4(item,modelo=modeloDe4(item)){
  const data=JSON.parse(model.write(item.map,item.focus))
  downloadFile(new Blob([JSON.stringify({...data,title:item.title,modelo})],{type:'application/json'}),'json',item.title)
  $('.estado4').textContent='Descarga iniciada · '+item.title
  $('.archivos367').replaceChildren()
}
function ajustar391(q,zoom){
  q.caja.classList.toggle('zoom391',zoom)
  const boton=$('[data-do=zoom391]')
  boton.innerHTML=zoom?ic('minus')+'Ajustar':ic('plus')+'Acercar'
  $('.lienzo4').scrollTo(0,0)
}
function zoomArte4(q,ampliado){
  q.caja.classList.toggle('ampliada4',ampliado)
  ajustar391(q,false)
  $('.mini4').setAttribute('aria-label',ampliado?'Volver a las opciones':'Ampliar imagen')
  q.caja.scrollTop=0
  $(ampliado?'[data-do=zoom391]':'.mini4').focus({preventScroll:true})
}
function accionCompartir4(a){
  if(a==='reintentar61'){location.replace(location.href.split('#')[0]+solicitado61);location.reload();return true}
  if(a==='compartir4'||a==='share'){compartir4();return true}
  if(['edit','explore','elections','compare','backPreview','fit','back','movement','place'].includes(a.split(':')[0])&&readonly)cerrarFicha4()
  if(a==='ocultar4'){cerrarFicha4(true);return true}
  if(a==='impacto4'){
    const vista=contexto4()
    const k=vista.datos.alcance==='pais'?'':vista.provincia
    cerrarFicha4()
    if(comparing)exitComparison(false)
    const fila=k&&k!=='pending'&&data(k).length?k:''
    abrirCongreso313(fila)
    window.scrollTo(0,0)
    return true
  }
  const q=publicacion4
  if(!q?.caja.isConnected)return false
  if(a.startsWith('alcance4:')){cambiarAlcance4(q,a.split(':')[1]);return true}
  if(a==='copyUrl'){copiar61(q);return true}
  if(a==='zoom391'){ajustar391(q,!q.caja.classList.contains('zoom391'));return true}
  if(a==='ampliar4'){zoomArte4(q,!q.caja.classList.contains('ampliada4'));return true}
  if(a==='editar4'){
    iniciarEnvio53(q)
    const caja=$('.titulo4')
    caja.innerHTML='<label>Título de la publicación<textarea class="namebox" rows="3" maxlength="100"></textarea></label>'+
      '<small>El nombre de tu mapa se conserva.</small>'+
      '<div class="accionesTitulo4">'+btn('listo4','ok','Listo','primary')+
      btn('restablecer4','','Restablecer','outline','aria-label="Restablecer título"')+'</div>'
    const campo=caja.querySelector('textarea')
    campo.value=q.titulo;campo.focus();campo.select()
    campo.oninput=()=>{
      q.titulo=campo.value.trim().replace(/\s+/g,' ').toWellFormed()||q.base
      actualizarUrl4(q)
      q.archivo=null
      if(q.nativo)$('.nativaImagen4').disabled=true
      clearTimeout(q.timer)
      q.timer=setTimeout(()=>{q.timer=null;if(q.caja.isConnected)actualizarArte4(q)},150)
    }
    campo.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();accionCompartir4('listo4')}}
    return true
  }
  if(a==='listo4'||a==='restablecer4'){
    if(a==='restablecer4')q.titulo=q.base
    recordarTitulo316(q,a==='restablecer4')
    $('.titulo4').innerHTML='<b></b>'+btn('editar4','pen','Editar título','link')
    clearTimeout(q.timer);q.timer=null;actualizarArte4(q);actualizarUrl4(q)
    $('[data-do=editar4]').focus()
    return true
  }
  if(a==='png4'){
    const vigente=iniciarEnvio53(q)
    if(q.timer){clearTimeout(q.timer);q.timer=null;actualizarArte4(q)}
    if(q.canvas&&!hayImagen75(q.canvas))actualizarArte4(q)
    if(!q.canvas)return true
    const title=q.titulo
    q.canvas.toBlob(blob=>{
      if(blob) { downloadFile(blob,'png',title); medir42('compartir','png') }
      if(vigente())$('.estado4').textContent=blob?'Descarga iniciada · Imagen PNG':'No se pudo generar la imagen.'
    })
    return true
  }
  if(a==='json4'||a==='archivo4a'||a==='archivo4b')iniciarEnvio53(q)
  if(a==='json4'){
    if(!q.ctx.otro||q.ctx.otro===baseline)json4(q.ctx.objeto,q.ctx.datos.modelo)
    else{
      const cont=$('.archivos367')
      cont.innerHTML='<p>Elegí el mapa para descargar</p>'+['a','b'].map(k=>btn('archivo4'+k,'save',k.toUpperCase()+' · '+esc(entry(pair[k]).title),'wide outline elegir367')).join('')
      cont.scrollIntoView({block:'nearest'})
    }
    return true
  }
  if(a==='archivo4a'||a==='archivo4b'){json4(entry(pair[a.at(-1)]));return true}
  if(a==='nativa4'||a==='nativaImagen4'){
    if(a==='nativaImagen4')compartirNativo53(q,true)
    else nativo61(q)
    return true
  }
  return false
}
function cerrarFicha4(conservarEncuadre=false){
  if(!conservarEncuadre)marco51=null
  const panel=$('.recibido4')
  panel.hidden=true;panel.replaceChildren()
}
function ficha4(d) {
  const ctx = contexto4(), p = fichaDatos4(ctx)
  llegada4.base = p.titulo
  llegada4.clave361=claveTitulo316(ctx)
  const doble = ctx.otro && ctx.otro!==baseline
  const panel = $('.recibido4')
  const nota = doble ? 'Al editar una copia se guardan los dos mapas.' : ''
  const accion = ctx.c && !doble && !p.marca && ctx.provincia && ctx.provincia!=='pending'
    && data(ctx.provincia).length ? btn('impacto4','house','Ver Congreso','outline') : ''
  const aviso = ctx.e ? '' : nota
  panel.innerHTML = '<div>'+(aviso?'<small>'+aviso+'</small>':'')+
    '<strong>'+esc(d.titulo||p.titulo)+'</strong></div>'+accion+
    sq('ocultar4','x','Cerrar presentación')
  panel.hidden=false
}

// Una entrada por pantalla. Los mapas y los borradores continúan en el editor.
// Las posiciones se conservan en memoria. En el historial del navegador solo viajan identificadores.
const pasos316=new Map()
const sesion316=randomKey()
let indice316=0,habilitado316=false,ocupado316=false,recuperar316=null,permitido316=null
const navegador316=window.history
function vista316(){
  const e=elecciones.abierta?elecciones.contexto():null
  const modo=e?e.section+(e.section==='congress'?'-'+e.chamber:''):
    comparing?inspect?'unidadComparada':territory?'provinciaComparada':'comparar':
    edit?'editar':detail?'unidad':destacada393?'ciudad':pais4()?'pais':'provincia'
  return {clave:active.id+'/'+modo+(region723()?'/'+active.region723:''),region723:active.region723,id:active.id,lectura:readonly?active:null,llegada:llegada4,otro:otro4,
    bienvenida,edit,paint,current,detail,nivel:alcanceMapa4,cx,cy,z,ciudad:destacada393,ciudades:verCiudades393,
    capas:[showOriginal,borders,provinceLabels,unitLabels],comparing,pair:{...pair},side,panelHidden,
    territory:territory&&comparing?{scenario:territory.scenario,id:territory.id}:null,
    editor364,inspect,previous:previous&&{...previous},marco:compareFrame,marco51,antesInspeccion:beforeInspection,
    e,recibido:!$('.recibido4').hidden,desplazamiento:window.scrollY,panel:rail.scrollTop,
    electoral:$('.e-panel')?.scrollTop||0,abiertos:[...host.querySelectorAll('.rail details,.elec details')].map(d=>d.open)}
}






function paso316(fn){
  if(!habilitado316||ocupado316)return fn()
  ocupado316=true
  const origen=vista316()
  try{
    const valor=fn()
    const destino=vista316()
    if(origen.clave!==destino.clave){
      pasos316.set(indice316,origen)
      const url=destino.llegada?location.href:location.href.split('#')[0]
      try{
        navegador316.pushState({ra316:sesion316,paso:indice316+1},'',url)
        indice316++
        for(const i of pasos316.keys())if(i>indice316)pasos316.delete(i)
        pasos316.set(indice316,destino)
      }catch{
        habilitado316=false
        if(!destino.llegada&&enlace61(location.hash))historyReplace()
      }
    }

    return valor
  }finally{ocupado316=false}
}
function restaurar316(v){
  ocupado316=true
  try{
    const cambia=active.id!==v.id
    if(elecciones.abierta)elecciones.salir()
    close()
    cerrarFicha4()
    const item=v.lectura||(v.id==='inicio'?argentinaActual():library.find(i=>i.id===v.id))
    // Si ya se eliminó el mapa, jamás reinsertarlo desde el historial.
    if(!item){volverAlInicio();showLibrary();return}
    if(cambia){
      prior=[];later=[]
      resetSelection()
    }
    active=item
    if(v.region723 && enInicio())active.region723=v.region723
    state=item.map
    readonly=!!v.lectura
    llegada4=v.llegada
    otro4=v.otro
    bienvenida=v.bienvenida
    editor364=v.editor364||null
    edit=v.edit
    paint=v.paint
    current=Object.hasOwn(state.groups,v.current)?v.current:item.focus
    if(edit&&draftDestination&&state.groups[draftDestination])current=draftDestination
    detail=v.detail
    if(detail)current=state.by[detail]
    alcanceMapa4=v.nivel
    destacada393=v.ciudad
    verCiudades393=v.ciudades
    ;[showOriginal,borders,provinceLabels,unitLabels]=v.capas
    comparing=v.comparing
    pair={...v.pair}
    const parValido=entry(pair.a)&&entry(pair.b)
    if(!parValido)pair=initialPair()
    side=v.side

    previous=v.previous&&{...v.previous}
    if(previous&&!state.groups[previous.current])previous.current=current
    panelHidden=comparing&&v.panelHidden
    host.classList.toggle('mapsOnly',panelHidden)
    territory=parValido&&v.territory?{...v.territory}:null
    inspect=parValido?v.inspect:null
    beforeInspection=v.antesInspeccion
    compareFrame=null
    marco51=v.marco51
    ;[cx,cy,z]=[v.cx,v.cy,v.z]
    draw()
    view()
    if(comparing)compareFrame=v.marco
    if(v.e)elecciones.abrir({...v.e,manual4:true})
    if(v.recibido&&llegada4?.datos)ficha4(llegada4.datos)
    host.querySelectorAll('.rail details,.elec details').forEach((d,i)=>{d.open=!!v.abiertos[i]})

    if(cambia&&!readonly){
      if(enInicio()){if(library.length)guardarBiblioteca()}
      else save()
    }
    rail.scrollTop=v.panel
    if($('.e-panel'))$('.e-panel').scrollTop=v.electoral
    window.scrollTo(0,v.desplazamiento)
  }finally{ocupado316=false}
}
function retroceso316(event){
  if(!habilitado316||event.state?.ra316!==sesion316)return
  const meta=event.state.paso
  if(recuperar316&&meta===indice316){
    const continuar=recuperar316
    recuperar316=null
    continuar()
    return
  }
  const destino=pasos316.get(meta)
  if(!destino||meta===indice316)return
  const distancia=meta-indice316
  const salir=destino.id!==active.id
  if(permitido316!==meta&&(modal||salir&&pendiente316())){
    // Volver primero al paso vigente para que cancelar mantenga Atrás y Adelante.
    recuperar316=()=>{
      if(modal){close();return}
      guard(()=>{
        permitido316=meta
        navegador316.go(distancia)
      },true)
    }
    navegador316.go(-distancia)
    return
  }
  permitido316=null
  pasos316.set(indice316,vista316())
  indice316=meta
  restaurar316(destino)
}
function activarHistorial316(){
  if(embedded)return
  try{
    navegador316.replaceState({ra316:sesion316,paso:0},'',location.href)
    navegador316.scrollRestoration='manual'
    pasos316.set(0,vista316())
    habilitado316=true
  }catch{return}
  window.addEventListener('popstate',retroceso316)
  window.addEventListener('beforeunload',event=>{
    if(!pendiente316())return
    event.preventDefault()
    event.returnValue=true
  })
}

  wireMap(svg)
  wireMap(twin)
  header()
  view()
  draw()
  if(!readonly&&!pais4())focus(data(current).map(u=>u[0]))
  // Medir las filas reales, también cuando cambia el número de líneas del título.
  const cabecera51 = new ResizeObserver(()=>{
    const alto = $('.top').getBoundingClientRect().height + $('.recibido4').getBoundingClientRect().height
    host.style.setProperty('--cabecera51',alto+'px')
  })
  cabecera51.observe($('.top'))
  cabecera51.observe($('.recibido4'))
  const mapSize = new ResizeObserver(view)
  mapSize.observe(svg)
  mapSize.observe(host)
  if(readonly && llegada4) { recibir4(llegada4); medir42('abrir_enlace') }
  if (saveProblem) notice(saveProblem)
  if (invalidLink) {
    try {
      historyReplace()
    } catch {}
    dialog(
      'invalidLink',
      'No pudimos abrir el enlace',
      (fallo61==='temporal'?'<p>El servicio de enlaces cortos no responde. Podés reintentar o volver a tu mapa.</p>'+btn('reintentar61','','Reintentar','outline wide'):
      fallo61==='no_encontrado'?'<p>El código no existe. Pedí que te reenvíen el enlace o el archivo editable.</p>':
      '<p>Puede estar incompleto o usar otra versión del mapa. Pedí que te lo reenvíen completo o que te pasen el archivo editable.</p>')+'<p>Tus mapas siguen intactos.</p>' +
        btn('close', '', 'Volver a mi mapa', 'primary wide'),
    )
  }
  activarHistorial316()
  const estilo723=document.createElement('style')
  estilo723.textContent='#ra-atlas.regionActual723 .unit.fuera723{opacity:.29}'
  host.append(estilo723)

  const rutas721 = {"cuyo":"cuyo","mesopotamia":"mesopotamia","conurbano":"conurbano","patagonia":"patagonia","noa":"noa","nea":"nea","region-pampeana":"region-pampeana","litoral":"litoral","region-centro":"region-centro","ejemplo=buenos-aires":"buenos-aires","caba":"caba","catamarca":"catamarca","chaco":"chaco","chubut":"chubut","cordoba":"cordoba","corrientes":"corrientes","entre-rios":"entre-rios","formosa":"formosa","jujuy":"jujuy","la-pampa":"la-pampa","la-rioja":"la-rioja","mendoza":"mendoza","misiones":"misiones","neuquen":"neuquen","rio-negro":"rio-negro","salta":"salta","san-juan":"san-juan","san-luis":"san-luis","santa-cruz":"santa-cruz","santa-fe":"santa-fe","santiago-del-estero":"santiago-del-estero","tierra-del-fuego":"tierra-del-fuego","tucuman":"tucuman","amba":"amba","ejemplo=gran-cordoba":"gran-cordoba","ejemplo=gran-mendoza":"gran-mendoza","ejemplo=gran-rosario":"gran-rosario"}
  function abrirEjemplo721(){
    const clave = location.hash.slice(1)
    const actuales = {"region=cuyo":"50","region=mesopotamia":"30","region=conurbano":"06","region=patagonia":"58","region=noa":"38","region=nea":"34","region=region-pampeana":"06","region=litoral":"34","region=region-centro":"14","provincia=06":"06","provincia=02":"02","provincia=10":"10","provincia=22":"22","provincia=26":"26","provincia=14":"14","provincia=18":"18","provincia=30":"30","provincia=34":"34","provincia=38":"38","provincia=42":"42","provincia=46":"46","provincia=50":"50","provincia=54":"54","provincia=58":"58","provincia=62":"62","provincia=66":"66","provincia=70":"70","provincia=74":"74","provincia=78":"78","provincia=82":"82","provincia=86":"86","provincia=94":"94","provincia=90":"90","region=amba":"06","region=gran-cordoba":"14","region=gran-mendoza":"50","region=gran-rosario":"82"}
    if (Object.hasOwn(actuales,clave)) {
      navegador316.replaceState(navegador316.state, '', location.href.split('#')[0])
      paso316(()=>guard(()=>{
        remember()
        limpiarVisita()
        cerrarInicio()
        openItem(argentinaActual(),false)
        const regiones = {"region=cuyo":"cuyo","region=mesopotamia":"mesopotamia","region=conurbano":"conurbano","region=patagonia":"patagonia","region=noa":"noa","region=nea":"nea","region=region-pampeana":"region-pampeana","region=litoral":"litoral","region=region-centro":"region-centro","region=amba":"amba","region=gran-cordoba":"gran-cordoba","region=gran-mendoza":"gran-mendoza","region=gran-rosario":"gran-rosario"}
        if(Object.hasOwn(regiones,clave)){
          active.region723=regiones[clave]
          draw()
          focus(muestras38[active.region723].ids)
        }else selectGroup(actuales[clave],true)
      },true))
      return
    }
    if (!Object.hasOwn(rutas721,clave)) return
    navegador316.replaceState(navegador316.state, '', location.href.split('#')[0])
    paso316(() => probarEjemplo(muestras38[rutas721[clave]]))
  }
  abrirEjemplo721()
  window.addEventListener('hashchange',abrirEjemplo721)
}