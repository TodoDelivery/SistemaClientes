// =========================================================================
// PEDIR UN ENVÍO (versión reducida del Inicio)
// =========================================================================
// Antes era la página crear_pedido.html (que ahora redirige al Inicio). Pasos:
//   1. Reducido: buscador, favoritas, retiro y entrega (con "usar mi ubicación"), sin mapa.
//   2. El mapa del pedido aparece si se toca "Marcar en el mapa" o al confirmar las ubicaciones.
//   3. Confirmadas: qué enviamos, tarifa y "Realizar pedido". El pedido nace sin cadete y lo asigna el servidor.
import { supabase } from './conexion_supabase.js';
import { ESTADOS_BUSQUEDA, cancelarBusquedaPorCliente } from './busqueda_pedido.js';
import { PAGINAS, obtenerFilaCliente, modificarFavoritas, nuevaFavorita, MAX_FAVORITAS } from './sesion_cliente.js';
import { mostrarToast, confirmar, hojaDatosFavorita, formatearPesos, icono, emojiFavorita } from './ui_cliente.js';
import {
  CENTRO_MAPA, buscarDirecciones, buscarEnMapa, sugerirDirecciones, precargarIndice,
  direccionDeCoords, direccionEnCache, recordarDireccion, claveCoords, distanciaMetros, rutaPorCalles
} from './direcciones.js';
import { cargarEstiloMapa, crearPin, ponerRuta, COLOR_RUTA } from './mapa_td.js';

// Valores por defecto si Datos_cotiz no responde o no tiene filas
const COTIZ_POR_DEFECTO = { bajada_band: 1200, tarifa_km: 1000, porc_tarif_dinamica: 30 };
// Solo pruebas: abrir con ?simular_nocturno=1 fuerza la tarifa nocturna
const SIMULAR_NOCTURNO = new URLSearchParams(window.location.search).get('simular_nocturno') === '1';
// Un punto a menos de esta distancia de una favorita se considera la misma ubicación
const RADIO_FAVORITA_M = 40;

const PUNTOS = {
  origen: {
    letra: 'A', nombre: 'retiro', conArticulo: 'el retiro', pregunta: '¿Dónde retiramos?',
    clasesActiva: ['bg-brand-surfaceLight', 'ring-1', 'ring-amber-400/70']
  },
  destino: {
    letra: 'B', nombre: 'entrega', conArticulo: 'la entrega', pregunta: '¿Dónde entregamos?',
    clasesActiva: ['bg-brand-surfaceLight', 'ring-1', 'ring-emerald-500/60']
  }
};

let clienteActual = null;
let datosCotiz = { ...COTIZ_POR_DEFECTO };
let creandoPedido = false;

let pickerMap = null;
let modoSeleccion = 'origen'; // punto que se mueve al tocar el mapa
const coords = { origen: null, destino: null };
const marcadores = { origen: null, destino: null };
const direcciones = { origen: null, destino: null }; // { titulo, zona } | 'cargando' | null
const temporizadoresDireccion = {};
let resultadosBusqueda = [];
let numeroBusqueda = 0; // la respuesta de una búsqueda vieja no pisa la lista de una más nueva
let temporizadorSugerencias = null;
let favoritas = [];

const $ = (id) => document.getElementById(id);

let mapaAbierto = false;   // el mapa del pedido aparece recién al tocar "Marcar en el mapa" o al confirmar
let confirmado = false;    // ubicaciones confirmadas: se muestran qué enviamos, la tarifa y el botón de pedir

/**
 * Arma el pedido reducido del Inicio: busca direcciones, favoritas, retiro y entrega, y abre su propio mapa
 * solo cuando hace falta. La página tiene que tener el HTML del pedido (ver templates/home.html).
 * @param {Object} cliente - resultado de requerirCliente()
 */
export async function iniciarPedirEnvio(cliente) {
  clienteActual = cliente;
  const cargaCotiz = cargarDatosCotizacion();
  $('labelSimulacionNocturna').classList.toggle('hidden', !SIMULAR_NOCTURNO);
  document.querySelectorAll('[data-gps]').forEach(btn => { btn.innerHTML = icono('gps', 'w-6 h-6'); });
  favoritas = clienteActual.favoritas;
  renderChipsFavoritas();
  iniciarSelectorEmoji();
  setBotonCrear(false);

  setModoSeleccion('origen');
  recalcularCotizacionUI();
  registrarEventos();
  actualizarPaso();

  await cargaCotiz;
  recalcularCotizacionUI();
  // Con la página abierta: entrar o salir de la franja nocturna, y tarifas que el admin cambia en Ajustes
  // (por Realtime; de respaldo se releen cada minuto y al volver a la pestaña)
  const refrescarTarifas = async () => { await cargarDatosCotizacion(); recalcularCotizacionUI(); };
  setInterval(refrescarTarifas, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refrescarTarifas();
  });
  supabase
    .channel('tarifas-datos-cotiz')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'Datos_cotiz' }, refrescarTarifas)
    .subscribe();
}

// -------------------------------------------------------------------------
// PASOS: reducido → mapa (al marcar o al confirmar) → qué enviamos, tarifa y pedir
// -------------------------------------------------------------------------
function abrirMapaPedido({ desplazar = true } = {}) {
  if (!mapaAbierto) {
    mapaAbierto = true;
    $('seccionMapaPedido').classList.remove('hidden');
    if (!pickerMap) inicializarMapaPicker();
    else pickerMap.resize();
  }
  actualizarPaso();
  if (desplazar) requestAnimationFrame(() => $('seccionMapaPedido').scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

function cerrarMapaPedido() {
  if (confirmado || !mapaAbierto) return;
  mapaAbierto = false;
  $('seccionMapaPedido').classList.add('hidden');
  actualizarPaso();
}

function confirmarUbicaciones() {
  if (!coords.origen || !coords.destino) {
    const falta = !coords.origen ? 'origen' : 'destino';
    setModoSeleccion(falta);
    $('inpBuscarDireccion').focus();
    mostrarToast(`Falta ${PUNTOS[falta].conArticulo}: buscá la dirección o marcala en el mapa`, { tipo: 'aviso', icono: falta === 'origen' ? '🏪' : '🏠' });
    return;
  }
  confirmado = true;
  $('pasoConfirmar').classList.remove('hidden');
  const yaEstaba = mapaAbierto && pickerMap;
  abrirMapaPedido();
  if (yaEstaba) encuadrarMapa(modoSeleccion);
}

function actualizarPaso() {
  const ambos = Boolean(coords.origen && coords.destino);
  const btnConfirmar = $('btnConfirmarUbicaciones');
  btnConfirmar.classList.toggle('hidden', confirmado);
  btnConfirmar.classList.toggle('opacity-50', !ambos);
  btnConfirmar.setAttribute('aria-disabled', String(!ambos));
  const btnMapa = $('btnMarcarEnMapa');
  btnMapa.classList.toggle('hidden', confirmado);
  btnMapa.querySelector('[data-texto]').textContent = mapaAbierto ? 'Ocultar mapa' : 'Marcar en el mapa';
  btnMapa.setAttribute('aria-expanded', String(mapaAbierto));
}

function registrarEventos() {
  $('formCrearPedido').addEventListener('submit', handleCrearPedido);
  $('btnMarcarEnMapa').addEventListener('click', () => (mapaAbierto ? cerrarMapaPedido() : abrirMapaPedido()));
  $('btnConfirmarUbicaciones').addEventListener('click', confirmarUbicaciones);

  document.querySelectorAll('[data-seleccionar]').forEach(btn => {
    btn.addEventListener('click', () => {
      const punto = btn.dataset.seleccionar;
      setModoSeleccion(punto);
      if (coords[punto]) pickerMap?.easeTo({ center: [coords[punto].lng, coords[punto].lat], duration: 600 });
    });
  });
  document.querySelectorAll('[data-gps]').forEach(btn => {
    btn.addEventListener('click', () => usarMiUbicacion(btn.dataset.gps));
  });
  document.querySelectorAll('[data-favorita]').forEach(btn => {
    btn.addEventListener('click', () => guardarPuntoEnFavoritas(btn.dataset.favorita));
  });

  const inputBusqueda = $('inpBuscarDireccion');
  $('btnBuscarDireccion').addEventListener('click', () => buscarDireccion());
  inputBusqueda.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // el buscador está dentro del formulario del pedido
      buscarDireccion();
    } else if (e.key === 'Escape') {
      ocultarResultados();
    }
  });
  // Sugerencias del índice local mientras se escribe (Nominatim solo con el botón)
  precargarIndice();
  inputBusqueda.addEventListener('input', () => {
    clearTimeout(temporizadorSugerencias);
    if (!inputBusqueda.value.trim()) {
      numeroBusqueda++;
      ocultarResultados();
      return;
    }
    temporizadorSugerencias = setTimeout(sugerirDireccion, 150);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#zonaBusqueda')) ocultarResultados();
  });

}

// -------------------------------------------------------------------------
// MAPA Y PUNTOS
// -------------------------------------------------------------------------
// Mismo mapa que el seguimiento (scripts/mapa_td.js), en modo claro como todos los de clientes: pines del local
// y del cliente (se arrastran) y ruta por calles. Se crea recién la primera vez que se abre (abrirMapaPedido).
// Para marcar arranca plano (2D); el 3D se recuerda.
const PREFS_MAPA_PEDIR = 'td_mapa_prefs_pedir';
const PITCH_3D = 50;
let mapaListo = false;
let inclinado = (() => {
  try { return JSON.parse(localStorage.getItem(PREFS_MAPA_PEDIR))?.inclinado === true; } catch { return false; }
})();

async function inicializarMapaPicker() {
  const contenedor = $('routePickerMap');
  if (typeof maplibregl === 'undefined') {
    console.error('MapLibre no está disponible.');
    return;
  }
  try {
    pickerMap = new maplibregl.Map({
      container: contenedor,
      style: await cargarEstiloMapa(),
      center: [CENTRO_MAPA.lng, CENTRO_MAPA.lat],
      zoom: 14,
      pitch: inclinado ? PITCH_3D : 0,
      maxPitch: 65,
      attributionControl: false,
      fadeDuration: 150
    });
  } catch (err) {
    console.error('[Mapa] No se pudo crear (¿sin WebGL?):', err);
    pickerMap = null;
    return;
  }
  pickerMap.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  pickerMap.once('idle', () => contenedor.querySelector('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show'));

  pickerMap.on('click', (e) => {
    ocultarResultados();
    establecerPunto(modoSeleccion, e.lngLat, { via: 'mapa' });
  });
  // Si inclina el mapa con dos dedos, el selector 2D/3D acompaña lo que se ve
  pickerMap.on('pitchend', (e) => {
    if (!e.originalEvent) return;
    const ahora = pickerMap.getPitch() > 15;
    if (ahora !== inclinado) guardarInclinacion(ahora);
  });
  pickerMap.on('load', () => {
    mapaListo = true;
    actualizarRuta();
  });

  $('btnTiltPedir').addEventListener('click', () => {
    navigator.vibrate?.(20);
    guardarInclinacion(!inclinado);
    pickerMap.easeTo({ pitch: inclinado ? PITCH_3D : 0, duration: 600 });
  });
  $('btnVerRecorrido').addEventListener('click', () => {
    navigator.vibrate?.(20);
    encuadrarMapa(modoSeleccion);
  });
  actualizarBotonesMapa();

  // Puntos que se eligieron mientras cargaba el mapa (ej: una favorita)
  ['origen', 'destino'].forEach(punto => { if (coords[punto]) ponerMarcador(punto); });
  if (coords.origen || coords.destino) encuadrarMapa(coords.destino ? 'destino' : 'origen');
}

function guardarInclinacion(valor) {
  inclinado = valor;
  try { localStorage.setItem(PREFS_MAPA_PEDIR, JSON.stringify({ inclinado })); } catch { /* sin almacenamiento */ }
  actualizarBotonesMapa();
}

function actualizarBotonesMapa() {
  const tilt = $('btnTiltPedir');
  tilt.classList.toggle('plano', !inclinado);
  tilt.setAttribute('aria-pressed', String(inclinado));
  tilt.setAttribute('aria-label', inclinado ? 'Vista del mapa en 3D. Tocá para 2D' : 'Vista del mapa en 2D. Tocá para 3D');
  $('btnVerRecorrido').classList.toggle('hidden', !(coords.origen || coords.destino));
}

// Pin del punto (se crea una vez y después solo se mueve). Retiro = local, entrega = cliente, como en cadetes
function ponerMarcador(punto) {
  if (!pickerMap || !coords[punto]) return;
  const lngLat = [coords[punto].lng, coords[punto].lat];
  if (marcadores[punto]) {
    marcadores[punto].marker.setLngLat(lngLat);
    return;
  }
  const { raiz, pin } = punto === 'origen' ? crearPin('local', '🏪', 'Retiro') : crearPin('cliente', '🏠', 'Entrega');
  raiz.style.cursor = 'grab';
  const marker = new maplibregl.Marker({ element: raiz, anchor: 'bottom', draggable: true })
    .setLngLat(lngLat)
    .addTo(pickerMap)
    .on('dragend', (e) => establecerPunto(punto, e.target.getLngLat(), { via: 'arrastre' }));
  marcadores[punto] = { marker, pin };
  marcarPinActivo();
}

// Con los dos puntos puestos, el que NO se mueve al tocar el mapa queda apagado
function marcarPinActivo() {
  const ambos = Boolean(coords.origen && coords.destino);
  for (const punto of ['origen', 'destino']) {
    marcadores[punto]?.pin.classList.toggle('apagado', ambos && modoSeleccion !== punto);
  }
}

/**
 * @param {'origen'|'destino'} punto
 * @param {{lat, lng}} latlng
 * @param {{ via: 'mapa'|'arrastre'|'busqueda'|'gps', direccion?: {titulo, zona} }} opciones
 */
function establecerPunto(punto, latlng, { via, direccion = null }) {
  const nuevo = { lat: Number(latlng.lat), lng: Number(latlng.lng) };
  coords[punto] = nuevo;
  ponerMarcador(punto);

  if (direccion) recordarDireccion(nuevo, direccion);
  resolverDireccion(punto);
  actualizarRuta();
  recalcularCotizacionUI();

  // Recorrido guiado: después de ubicar el retiro se pasa a la entrega si todavía no está
  if (punto === 'origen' && via !== 'arrastre' && !coords.destino) {
    setModoSeleccion('destino');
  } else {
    renderPuntos();
  }
  actualizarBotonesMapa();

  actualizarPaso();
  if (via === 'busqueda' || via === 'gps') encuadrarMapa(punto);
}

let pedidoRuta = 0; // descarta respuestas de rutas viejas si el usuario movió un punto mientras se calculaba

async function actualizarRuta() {
  if (!pickerMap || !mapaListo) return;
  if (!coords.origen || !coords.destino) {
    ponerRuta(pickerMap, [], COLOR_RUTA);
    return;
  }
  const origen = coords.origen;
  const destino = coords.destino;
  const turno = ++pedidoRuta;

  // Línea recta mientras se calcula el trazado por calles
  ponerRuta(pickerMap, [[origen.lng, origen.lat], [destino.lng, destino.lat]], COLOR_RUTA);
  const porCalles = await rutaPorCalles(origen, destino); // [[lat, lng], ...]
  if (turno !== pedidoRuta || !porCalles || !pickerMap.getStyle()) return;
  ponerRuta(pickerMap, porCalles.map(([lat, lng]) => [lng, lat]), COLOR_RUTA);
}

function encuadrarMapa(punto) {
  if (!pickerMap) return;
  const pitch = inclinado ? PITCH_3D : 0;
  if (coords.origen && coords.destino) {
    const caja = new maplibregl.LngLatBounds([coords.origen.lng, coords.origen.lat], [coords.origen.lng, coords.origen.lat])
      .extend([coords.destino.lng, coords.destino.lat]);
    const camara = pickerMap.cameraForBounds(caja, { padding: { top: 90, bottom: 60, left: 50, right: 70 }, bearing: 0 });
    pickerMap.easeTo({
      center: camara?.center ?? caja.getCenter(),
      zoom: Math.min(16, (camara?.zoom ?? 15) - (inclinado ? 0.5 : 0)),
      pitch, bearing: 0, duration: 800
    });
  } else if (coords[punto]) {
    pickerMap.easeTo({ center: [coords[punto].lng, coords[punto].lat], zoom: 16, pitch, duration: 800 });
  }
}

// Zona visible agrandada (dos veces su tamaño a cada lado) para priorizar resultados cercanos en la búsqueda
function limitesBusqueda() {
  if (!pickerMap) return null;
  const b = pickerMap.getBounds();
  const dLng = (b.getEast() - b.getWest()) * 2;
  const dLat = (b.getNorth() - b.getSouth()) * 2;
  return new maplibregl.LngLatBounds([b.getWest() - dLng, b.getSouth() - dLat], [b.getEast() + dLng, b.getNorth() + dLat]);
}

function setModoSeleccion(punto) {
  modoSeleccion = punto;
  $('inpBuscarDireccion').placeholder = `Dirección de ${PUNTOS[punto].nombre}`;
  renderPuntos();
  marcarPinActivo();
}

function renderPuntos() {
  for (const punto of ['origen', 'destino']) {
    const fila = document.querySelector(`[data-fila="${punto}"]`);
    const boton = fila.querySelector('[data-seleccionar]');
    const activo = modoSeleccion === punto;

    boton.setAttribute('aria-checked', String(activo));
    PUNTOS[punto].clasesActiva.forEach(c => boton.classList.toggle(c, activo));

    const { titulo, zona } = textoPunto(punto);
    const tituloEl = fila.querySelector('[data-titulo]');
    tituloEl.textContent = titulo;
    tituloEl.classList.toggle('text-brand-textMuted', !coords[punto]);
    fila.querySelector('[data-zona]').textContent = zona;

    // Estrella: guardar el punto en favoritas (llena si ya es una)
    const btnFavorita = fila.querySelector('[data-favorita]');
    btnFavorita.classList.toggle('hidden', !coords[punto]);
    if (coords[punto]) {
      const existente = favoritaCercana(coords[punto]);
      btnFavorita.innerHTML = icono('estrella', `w-6 h-6 ${existente ? 'text-brand-warning fill-current' : 'text-brand-textMuted'}`);
      btnFavorita.setAttribute('aria-label', existente
        ? `Ya está en favoritas como ${existente.nombre}`
        : `Guardar ${PUNTOS[punto].conArticulo} en favoritas`);
      btnFavorita.title = existente ? 'En favoritas' : 'Guardar en favoritas';
    }
  }

  const { conArticulo } = PUNTOS[modoSeleccion];
  $('textoFavoritas').textContent = `Usar una favorita para ${conArticulo}`;
  $('pistaMapa').textContent = coords[modoSeleccion]
    ? `Tocá el mapa o arrastrá el pin para mover ${conArticulo}`
    : `Tocá el mapa para ubicar ${conArticulo}`;
}

function textoPunto(punto) {
  const c = coords[punto];
  if (!c) return { titulo: PUNTOS[punto].pregunta, zona: 'Buscá la dirección o marcala en el mapa' };

  const coordsTexto = `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`;
  const dir = direcciones[punto];
  if (dir === 'cargando') return { titulo: 'Buscando la dirección...', zona: coordsTexto };
  if (dir) return { titulo: dir.titulo, zona: dir.zona || coordsTexto };
  return { titulo: 'Punto marcado en el mapa', zona: coordsTexto };
}

function usarMiUbicacion(punto) {
  if (!('geolocation' in navigator)) {
    mostrarToast('Tu navegador no permite obtener la ubicación', { tipo: 'error' });
    return;
  }

  const btn = document.querySelector(`[data-gps="${punto}"]`);
  btn.disabled = true;
  btn.classList.add('animate-pulse');
  const terminar = () => {
    btn.disabled = false;
    btn.classList.remove('animate-pulse');
  };

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      terminar();
      establecerPunto(punto, { lat: pos.coords.latitude, lng: pos.coords.longitude }, { via: 'gps' });
    },
    (err) => {
      terminar();
      mostrarToast(
        err.code === 1
          ? 'Permití el acceso a tu ubicación en el navegador para usar esta opción'
          : 'No pudimos obtener tu ubicación. Probá de nuevo o tocá el mapa.',
        { tipo: 'error' }
      );
    },
    { enableHighAccuracy: true, timeout: 6000 }
  );
}

// -------------------------------------------------------------------------
// DIRECCIONES (direcciones.js)
// -------------------------------------------------------------------------
function resolverDireccion(punto) {
  const c = coords[punto];
  const clave = claveCoords(c);
  clearTimeout(temporizadoresDireccion[punto]);

  const conocida = direccionEnCache(c);
  if (conocida !== undefined) {
    direcciones[punto] = conocida;
    return;
  }

  direcciones[punto] = 'cargando';
  // Se espera a que el usuario deje de mover el punto antes de consultar
  temporizadoresDireccion[punto] = setTimeout(async () => {
    let direccion = null;
    try {
      direccion = await direccionDeCoords(c);
    } catch (err) {
      console.warn('[Direcciones] No se pudo obtener la dirección:', err);
    }
    if (coords[punto] && claveCoords(coords[punto]) === clave) {
      direcciones[punto] = direccion;
      renderPuntos();
    }
  }, 600);
}

async function sugerirDireccion() {
  const texto = $('inpBuscarDireccion').value.trim();
  if (texto.length < 2) return;
  const numero = ++numeroBusqueda;
  const sugerencias = await sugerirDirecciones(texto);
  if (numero !== numeroBusqueda) return;
  resultadosBusqueda = sugerencias;
  if (sugerencias.length) renderResultados(sugerencias, '', texto);
  else if (texto.length >= 3) renderResultados([], 'No está entre las calles y lugares de Pico Truncado. Tocá Buscar para buscar en todo el mapa.');
}

async function buscarDireccion({ enTodoElMapa = false } = {}) {
  clearTimeout(temporizadorSugerencias);
  const texto = $('inpBuscarDireccion').value.trim();
  if (texto.length < 3) {
    mostrarToast('Escribí la calle y el número, o el nombre del lugar', { tipo: 'aviso' });
    return;
  }

  const numero = ++numeroBusqueda;
  const btn = $('btnBuscarDireccion');
  btn.disabled = true;
  renderResultados([], 'Buscando...');

  try {
    // Prioriza resultados cerca de lo que se ve en el mapa
    const limites = limitesBusqueda();
    const resultados = enTodoElMapa ? await buscarEnMapa(texto, limites) : await buscarDirecciones(texto, limites);
    if (numero !== numeroBusqueda) return;
    resultadosBusqueda = resultados;
    renderResultados(resultadosBusqueda, 'No encontramos esa dirección. Probá con calle y número, o tocá el mapa.', texto);
  } catch (err) {
    console.warn('[Direcciones] Error en la búsqueda:', err);
    if (numero === numeroBusqueda) renderResultados([], 'No pudimos buscar la dirección. Probá de nuevo o tocá el mapa.');
  } finally {
    btn.disabled = false;
  }
}

// `textoBuscado`: si los resultados son del índice local, al final se ofrece buscarlo en todo el mapa
function renderResultados(lista, mensajeVacio, textoBuscado = '') {
  const ul = $('resultadosBusqueda');
  ul.textContent = '';
  ul.classList.remove('hidden');

  if (lista.length === 0) {
    const li = document.createElement('li');
    li.className = 'px-4 py-3 text-sm text-brand-textMuted';
    li.textContent = mensajeVacio;
    ul.append(li);
    return;
  }

  lista.forEach((r, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'w-full text-left px-4 py-3 hover:bg-brand-surfaceLight focus:bg-brand-surfaceLight focus:outline-none';
    const titulo = document.createElement('span');
    titulo.className = 'block text-sm font-semibold truncate';
    titulo.textContent = r.direccion.titulo;
    const zona = document.createElement('span');
    zona.className = 'block text-xs text-brand-textMuted truncate';
    zona.textContent = [r.detalle, r.direccion.zona].filter(Boolean).join(' · ');
    btn.append(titulo, zona);
    btn.addEventListener('click', () => elegirResultado(i));
    li.append(btn);
    ul.append(li);
  });

  if (textoBuscado && lista[0].fuente === 'indice') {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'w-full text-left px-4 py-2.5 text-xs font-bold text-brand-accent hover:bg-brand-surfaceLight focus:bg-brand-surfaceLight focus:outline-none';
    btn.textContent = `¿No es ninguna? Buscar "${textoBuscado}" en todo el mapa`;
    btn.addEventListener('click', () => buscarDireccion({ enTodoElMapa: true }));
    li.append(btn);
    ul.append(li);
  }
}

function elegirResultado(indice) {
  const r = resultadosBusqueda[indice];
  if (!r) return;
  ocultarResultados();
  const input = $('inpBuscarDireccion');
  input.value = '';
  input.blur();
  establecerPunto(modoSeleccion, r, { via: 'busqueda', direccion: r.direccion });
  if (r.precision === 'aproximada' || r.precision === 'calle') {
    mostrarToast('La ubicación es aproximada: revisá el pin y movelo si hace falta', { tipo: 'aviso', icono: '📍' });
  }
}

function ocultarResultados() {
  $('resultadosBusqueda').classList.add('hidden');
}

// -------------------------------------------------------------------------
// UBICACIONES FAVORITAS
// -------------------------------------------------------------------------
function favoritaCercana(c) {
  return favoritas.find(f => distanciaMetros(c, f) <= RADIO_FAVORITA_M) || null;
}

// -------------------------------------------------------------------------
// EMOJI DEL PEDIDO
// -------------------------------------------------------------------------
const EMOJIS_PEDIDO = [
  '🍔', '🍕', '🌭', '🌮', '🍟', '🍗', '🥪', '🍝',
  '🥗', '🍣', '🍰', '🍦', '☕', '🍺', '🍾', '🥤',
  '💊', '🛒', '🥖', '🥩', '🍎', '🛍️', '🎁', '💐',
  '📦', '📄', '📚', '🔑', '👕', '📱', '🧴', '🐶'
];
let emojiElegido = '';

function iniciarSelectorEmoji() {
  const panel = $('panelEmojis');
  const boton = $('btnEmojiPedido');

  $('gridEmojis').innerHTML = EMOJIS_PEDIDO.map(e => `
    <button type="button" data-emoji="${e}" role="option" aria-label="${e}"
      class="h-10 rounded-xl text-2xl flex items-center justify-center hover:bg-brand-surfaceLight active:scale-90 transition-all">${e}</button>
  `).join('');

  const elegir = (emoji) => {
    emojiElegido = emoji;
    boton.textContent = emoji || '🙂';
    boton.classList.toggle('border-brand-accent', Boolean(emoji));
    togglePanel(false);
  };
  const togglePanel = (abrir) => {
    panel.classList.toggle('hidden', !abrir);
    boton.setAttribute('aria-expanded', String(abrir));
  };

  boton.addEventListener('click', () => togglePanel(panel.classList.contains('hidden')));
  $('btnQuitarEmoji').addEventListener('click', () => elegir(''));
  $('gridEmojis').addEventListener('click', (e) => {
    const opcion = e.target.closest('[data-emoji]');
    if (opcion) elegir(opcion.dataset.emoji);
  });
}

function renderChipsFavoritas() {
  $('filaFavoritas').classList.toggle('hidden', favoritas.length === 0);
  const contenedor = $('chipsFavoritas');
  contenedor.textContent = '';

  for (const favorita of favoritas) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'shrink-0 max-w-[12rem] h-10 px-3.5 rounded-full bg-brand-surfaceLight border border-brand-border text-sm font-bold flex items-center gap-1.5 hover:border-brand-accent/60 active:scale-95 transition';
    const emoji = document.createElement('span');
    emoji.setAttribute('aria-hidden', 'true');
    emoji.textContent = emojiFavorita(favorita.tipo);
    const nombre = document.createElement('span');
    nombre.className = 'truncate';
    nombre.textContent = favorita.nombre;
    chip.append(emoji, nombre);
    chip.addEventListener('click', () => usarFavorita(favorita));
    contenedor.append(chip);
  }
}

function usarFavorita(favorita) {
  ocultarResultados();
  const zona = [favorita.direccion, favorita.zona].filter(Boolean).join(', ');
  establecerPunto(modoSeleccion, favorita, { via: 'busqueda', direccion: { titulo: favorita.nombre, zona } });
}

async function guardarPuntoEnFavoritas(punto) {
  const c = coords[punto];
  if (!c) return;

  const existente = favoritaCercana(c);
  if (existente) {
    mostrarToast(`Ya está en tus favoritas como "${existente.nombre}"`, { icono: '⭐' });
    return;
  }
  if (favoritas.length >= MAX_FAVORITAS) {
    mostrarToast(`Podés guardar hasta ${MAX_FAVORITAS} favoritas. Administralas desde tu perfil.`, { tipo: 'aviso' });
    return;
  }

  const direccion = direcciones[punto] && typeof direcciones[punto] === 'object' ? direcciones[punto] : null;
  const tipo = ['casa', 'trabajo'].find(t => !favoritas.some(f => f.tipo === t)) || 'otro';

  const guardada = await hojaDatosFavorita({
    titulo: 'Guardar en favoritas',
    detalle: direccion ? [direccion.titulo, direccion.zona].filter(Boolean).join(', ') : `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`,
    tipo,
    alGuardar: async ({ tipo: tipoElegido, nombre }) => {
      const favorita = nuevaFavorita({
        tipo: tipoElegido,
        nombre,
        direccion: direccion?.titulo || '',
        zona: direccion?.zona || '',
        lat: c.lat,
        lng: c.lng
      });
      favoritas = await modificarFavoritas(clienteActual.id_cliente, (lista) => [...lista, favorita]);
    }
  });

  if (guardada) {
    renderChipsFavoritas();
    renderPuntos();
    mostrarToast('Guardada en tus favoritas', { tipo: 'exito', icono: '⭐' });
  }
}

// -------------------------------------------------------------------------
// COTIZACIÓN (Datos_cotiz + TARIFA NOCTURNA)
// -------------------------------------------------------------------------
async function cargarDatosCotizacion() {
  try {
    const { data, error } = await supabase
      .from('Datos_cotiz')
      .select('bajada_band, tarifa_km, porc_tarif_dinamica')
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.warn('[Cotización] Error al leer tabla Datos_cotiz, se usan valores por defecto:', error.message);
    } else if (data) {
      datosCotiz = {
        bajada_band: numeroOPorDefecto(data.bajada_band, COTIZ_POR_DEFECTO.bajada_band),
        tarifa_km: numeroOPorDefecto(data.tarifa_km, COTIZ_POR_DEFECTO.tarifa_km),
        porc_tarif_dinamica: numeroOPorDefecto(data.porc_tarif_dinamica, COTIZ_POR_DEFECTO.porc_tarif_dinamica)
      };
    }
  } catch (e) {
    console.warn('[Cotización] Excepción cargando Datos_cotiz, se usan valores por defecto:', e);
  }
}

// A diferencia de `Number(x) || def`, respeta un 0 cargado a propósito (ej: sin recargo nocturno)
function numeroOPorDefecto(valor, porDefecto) {
  if (valor === null || valor === undefined || valor === '') return porDefecto;
  const n = Number(valor);
  return Number.isFinite(n) ? n : porDefecto;
}

function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // Radio de la Tierra en km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.max(0.6, Math.round(R * c * 10) / 10); // Mínimo 0.6 km
}

// Tarifa nocturna entre las 00:00 y las 05:59 (hora local)
function esHorarioNocturno() {
  const hora = new Date().getHours();
  return SIMULAR_NOCTURNO || (hora >= 0 && hora < 6);
}

function porcentajeNocturno() {
  const p = datosCotiz.porc_tarif_dinamica;
  return p > 1 ? p : Math.round(p * 100);
}

/** @returns {null | { distKm, bajada, costoKm, esNocturno, recargo, total }} null si falta algún punto */
function calcularCotizacion() {
  if (!coords.origen || !coords.destino) return null;

  const distKm = calcularDistanciaKm(coords.origen.lat, coords.origen.lng, coords.destino.lat, coords.destino.lng);
  const { bajada_band: bajada, tarifa_km: tarifaKm, porc_tarif_dinamica: porcNocturno } = datosCotiz;

  const costoKm = Math.round(distKm * tarifaKm);
  const subtotal = bajada + costoKm;
  const esNocturno = esHorarioNocturno();
  const factor = porcNocturno > 1 ? porcNocturno / 100 : porcNocturno;
  const recargo = esNocturno ? Math.round(subtotal * factor) : 0;

  return { distKm, bajada, costoKm, esNocturno, recargo, total: subtotal + recargo };
}

function recalcularCotizacionUI() {
  const cot = calcularCotizacion();
  const nocturno = esHorarioNocturno();
  const porc = porcentajeNocturno();

  const badge = $('badgeTarifa');
  badge.className = `px-2.5 py-1 rounded-full text-xs font-bold ${nocturno ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-brand-surfaceLight text-brand-textMuted border border-brand-border'}`;
  badge.textContent = nocturno ? `🌙 Nocturna +${porc}%` : 'Tarifa estándar';
  $('cotizBajadaBandera').textContent = formatearPesos(datosCotiz.bajada_band);
  $('cotizPorcNocturno').textContent = `(${porc}%)`;

  if (!cot) {
    $('cotizDistKm').textContent = '';
    $('cotizCostoDistancia').textContent = '—';
    $('cotizTarifaNocturna').textContent = '—';
    $('cotizTotal').textContent = '—';
    $('textoDistancia').textContent = '';
    $('accionDetalle').textContent = !coords.origen ? 'Falta ubicar el retiro' : 'Falta ubicar la entrega';
    return;
  }

  const km = cot.distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  $('cotizDistKm').textContent = `(${km} km)`;
  $('cotizCostoDistancia').textContent = `+${formatearPesos(cot.costoKm)}`;
  $('cotizTarifaNocturna').textContent = cot.esNocturno ? `+${formatearPesos(cot.recargo)}` : formatearPesos(0);
  $('cotizTotal').textContent = formatearPesos(cot.total);
  $('textoDistancia').textContent = `${km} km aprox.`;
  $('accionDetalle').textContent = `${cot.esNocturno ? '🌙 Tarifa nocturna' : 'Tarifa estándar'} · ${km} km · Efectivo`;
}

// -------------------------------------------------------------------------
// CREACIÓN DEL PEDIDO
// -------------------------------------------------------------------------
async function handleCrearPedido(e) {
  e.preventDefault();
  if (creandoPedido) return;

  if (!coords.origen || !coords.destino) {
    const falta = !coords.origen ? 'origen' : 'destino';
    setModoSeleccion(falta);
    $('seccionPedir').scrollIntoView({ behavior: 'smooth', block: 'start' });
    mostrarToast(`Ubicá ${PUNTOS[falta].conArticulo}`, { tipo: 'aviso', icono: falta === 'origen' ? '🏪' : '🏠' });
    return;
  }

  // Ambos son opcionales: sin tipo se guarda "Paquete" y sin detalle queda vacío (la app muestra "Envío").
  // El emoji elegido va como prefijo del tipo ("🍕 Pizza")
  const inform = $('inpInformPedido').value.trim();
  const tipo = [emojiElegido, $('inpTipoPaquete').value.trim() || 'Paquete'].filter(Boolean).join(' ');

  creandoPedido = true;
  let redirigiendo = false;
  setBotonCrear(true, 'Verificando...');

  try {
    // 1. Validar sesión
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      redirigiendo = true;
      window.location.replace(PAGINAS.login);
      return;
    }

    // 2. ¿Otro pedido sigue buscando cadete? Se consulta la BD
    const { data: enBusqueda, error: errBusqueda } = await supabase
      .from('Pedidos')
      .select('id_pedido')
      .eq('id_cliente', clienteActual.id_cliente)
      .in('estado_pedido', ESTADOS_BUSQUEDA)
      .order('fecha_pedido', { ascending: false });

    if (errBusqueda) throw errBusqueda;

    if (enBusqueda.length > 0) {
      const ids = enBusqueda.map(p => `#${p.id_pedido}`).join(', ');
      const uno = enBusqueda.length === 1;
      const reemplazar = await confirmar({
        titulo: uno ? `El pedido ${ids} sigue buscando cadete` : `Los pedidos ${ids} siguen buscando cadete`,
        mensaje: uno ? 'Si pedís uno nuevo, lo cancelamos.' : 'Si pedís uno nuevo, los cancelamos.',
        textoConfirmar: 'Cancelar y pedir el nuevo',
        textoCancelar: 'Volver',
        peligro: true
      });
      if (!reemplazar) return;

      setBotonCrear(true, 'Cancelando...');
      for (const p of enBusqueda) {
        const cancelado = await cancelarBusquedaPorCliente(p.id_pedido);
        if (!cancelado) {
          mostrarToast(`El pedido #${p.id_pedido} cambió de estado mientras tanto. Revisalo en Mis pedidos antes de pedir otro.`, { tipo: 'aviso', duracionMs: 6000 });
          return;
        }
      }
    }

    // 3. Asegurar la fila en Clientes
    const fila = await obtenerFilaCliente(clienteActual.id_cliente);
    if (!fila) {
      redirigiendo = true;
      window.location.replace(PAGINAS.login);
      return;
    }

    // 4. Insertar: el pedido nace sin cadete; el asignador del servidor lo ofrece de a un cadete por vez
    setBotonCrear(true, 'Pidiendo...');
    const { total } = calcularCotizacion();
    const { data: pedidoInsertado, error } = await supabase
      .from('Pedidos')
      .insert({
        id_cliente: clienteActual.id_cliente,
        coste_pedido: total,
        inform_pedido: inform,
        tipo_paquete: tipo,
        estado_pedido: 'pendiente',
        id_cadete: null,
        latitud_org: coords.origen.lat,
        longitud_org: coords.origen.lng,
        latitud_dest: coords.destino.lat,
        longitud_dest: coords.destino.lng,
        fecha_pedido: new Date().toISOString()
      })
      .select()
      .single();

    if (error) throw error;

    // 5-6. El servidor ya está buscando cadete: pedido_activo.html muestra el seguimiento
    redirigiendo = true;
    window.location.href = `${PAGINAS.pedidoActivo}?id_pedido=${encodeURIComponent(pedidoInsertado.id_pedido)}`;
  } catch (err) {
    console.error('Error al crear pedido:', err);
    mostrarToast(`No pudimos crear el pedido: ${err.message || 'error de conexión'}`, { tipo: 'error', duracionMs: 6000 });
  } finally {
    if (!redirigiendo) {
      creandoPedido = false;
      setBotonCrear(false);
    }
  }
}

function setBotonCrear(cargando, texto = '') {
  const btn = $('btnCrearPedido');
  btn.disabled = cargando;
  if (!cargando) {
    btn.innerHTML = `<span>Realizar pedido</span>${icono('flecha', 'w-5 h-5')}`;
    return;
  }
  btn.innerHTML = `
    <svg class="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
      <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
    </svg>
    <span></span>
  `;
  btn.querySelector('span').textContent = texto;
}
