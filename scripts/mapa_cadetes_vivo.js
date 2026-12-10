// =========================================================================
// MAPA DE CADETES EN VIVO DEL INICIO (solo lectura, como el radar del panel pero para el cliente)
// =========================================================================
// Muestra a los cadetes conectados con su moto o su auto en 3D (scripts/vehiculo_mapa.js), girando hacia
// donde avanzan, y cuenta cuántos hay. Lee el canal de presencia 'cadetes-disponibles' que publica la app
// de cadetes (el mismo que usa el radar del panel): se une sin publicar nada, así el cliente no aparece ahí.
// Solo lectura: se puede mover y acercar el mapa, pero los vehículos no se tocan ni muestran datos.
// Si no hay MapLibre o WebGL, igual cuenta los cadetes (alCambiar) y devuelve map: null.
import { supabase } from './conexion_supabase.js';
import { cargarEstiloMapa } from './mapa_td.js';
import { CENTRO_MAPA } from './direcciones.js';
import { crearPuckVehiculo, cambiarVehiculoPuck, rumboPuck, modoPuck, tipoVehiculo } from './vehiculo_mapa.js';

const CANAL_PRESENCIA = 'cadetes-disponibles';
const PITCH = 50;
const MOVIMIENTO_MINIMO_M = 4; // el GPS quieto tiembla: por debajo de esto el vehículo no se mueve ni gira

const rumboEntre = ([lng1, lat1], [lng2, lat2]) => {
  const r = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
};
const metrosEntre = ([lng1, lat1], [lng2, lat2]) => {
  const dx = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const dy = (lat2 - lat1) * 110540;
  return Math.hypot(dx, dy);
};

const conectado = (p) => {
  const estado = String(p?.estado_cad || '').toLowerCase();
  return Boolean(p) && estado !== 'offline' && estado !== 'desconectado';
};

// De las conexiones de un mismo cadete (varias pestañas o una reconexión) vale la del GPS más reciente
const elegirPresencia = (lista) => lista.filter(conectado).sort((a, b) => (b.coords_ts || 0) - (a.coords_ts || 0))[0] || null;

/**
 * @param {HTMLElement} contenedor - donde va el mapa
 * @param {{ idCliente?: number|string, alCambiar?: (resumen: { total, autos, motos }) => void }} opciones
 * @returns {Promise<{ map: maplibregl.Map|null, destruir: () => void }>}
 */
export async function crearMapaCadetes(contenedor, { idCliente = '', alCambiar = () => {} } = {}) {
  const marcadores = new Map(); // id del cadete → { marker, puck, pos }
  let map = null;
  if (typeof maplibregl !== 'undefined' && contenedor) {
    try {
      map = new maplibregl.Map({
        container: contenedor,
        style: await cargarEstiloMapa(),
        center: [CENTRO_MAPA.lng, CENTRO_MAPA.lat],
        zoom: 14,
        pitch: PITCH,
        maxPitch: 65,
        dragRotate: false,      // solo lectura: se mueve y se acerca, pero no se gira ni se inclina
        pitchWithRotate: false,
        touchPitch: false,
        attributionControl: false,
        fadeDuration: 150
      });
      map.touchZoomRotate.disableRotation();
      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
      map.once('idle', () => contenedor.querySelector('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show'));
      map.on('pitch', () => marcadores.forEach(m => modoPuck(m.puck, map)));
    } catch (err) {
      console.warn('[Cadetes en vivo] No se pudo crear el mapa (¿sin WebGL?):', err);
      map = null;
    }
  }

  let encuadrado = false;

  function mover(item, nueva) {
    if (metrosEntre(item.pos, nueva) <= MOVIMIENTO_MINIMO_M) return;
    const rumbo = rumboEntre(item.pos, nueva);
    item.pos = nueva;
    item.marker.setLngLat(nueva).setRotation(rumbo);
    rumboPuck(item.puck, rumbo);
    item.puck.classList.remove('sin-rumbo');
  }

  function dibujar(cadetes) {
    const resumen = { total: cadetes.length, autos: 0, motos: 0 };
    cadetes.forEach(c => { resumen[tipoVehiculo(c.vehiculo_cad) === 'auto' ? 'autos' : 'motos']++; });
    alCambiar(resumen);
    if (!map) return;

    const vistos = new Set();
    for (const c of cadetes) {
      const id = String(c.id_cad);
      const pos = [Number(c.coords.lng), Number(c.coords.lat)];
      vistos.add(id);
      const item = marcadores.get(id);
      if (item) {
        mover(item, pos);
        cambiarVehiculoPuck(item.puck, c.vehiculo_cad);
        continue;
      }
      const { raiz, puck } = crearPuckVehiculo(c.vehiculo_cad);
      raiz.setAttribute('aria-hidden', 'true');
      const marker = new maplibregl.Marker({ element: raiz, rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(pos)
        .addTo(map);
      modoPuck(puck, map);
      marcadores.set(id, { marker, puck, pos });
    }
    marcadores.forEach((item, id) => {
      if (vistos.has(id)) return;
      item.marker.remove();
      marcadores.delete(id);
    });

    // La primera vez que hay cadetes, el mapa los encuadra (sin alejarse de la ciudad)
    if (!encuadrado && cadetes.length) {
      encuadrado = true;
      const caja = new maplibregl.LngLatBounds();
      cadetes.forEach(c => caja.extend([Number(c.coords.lng), Number(c.coords.lat)]));
      const camara = map.cameraForBounds(caja, { padding: 60, maxZoom: 15 });
      if (camara) map.easeTo({ center: camara.center, zoom: Math.max(13, camara.zoom - 0.5), pitch: PITCH, duration: 900 });
    }
  }

  // Solo los que tienen un GPS real (coords_ts): sin eso el cadete transmite una ubicación por defecto
  function leerPresencia() {
    const estado = canal.presenceState();
    const cadetes = [];
    for (const clave in estado) {
      if (!clave.startsWith('cad_')) continue;
      const p = elegirPresencia(estado[clave] || []);
      const lat = Number(p?.coords?.lat);
      const lng = Number(p?.coords?.lng);
      if (!p || !p.coords_ts || !Number.isFinite(lat) || !Number.isFinite(lng) || !lat || !lng) continue;
      cadetes.push({ id_cad: p.id_cad ?? clave.replace(/^cad_/, ''), vehiculo_cad: p.vehiculo_cad, coords: { lat, lng } });
    }
    dibujar(cadetes);
  }

  const canal = supabase.channel(CANAL_PRESENCIA, { config: { presence: { key: `cli_${idCliente}` } } });
  canal
    .on('presence', { event: 'sync' }, leerPresencia)
    .on('presence', { event: 'join' }, leerPresencia)
    .on('presence', { event: 'leave' }, leerPresencia)
    .subscribe((status) => { if (status === 'SUBSCRIBED') leerPresencia(); });

  function destruir() {
    supabase.removeChannel(canal).catch(() => {});
    marcadores.forEach(item => item.marker.remove());
    marcadores.clear();
    try { map?.remove(); } catch { /* ya removido */ }
    map = null;
  }

  return { map, destruir };
}
