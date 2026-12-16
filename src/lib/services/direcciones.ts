// =========================================================================
// DIRECCIONES: BÚSQUEDA LOCAL + NOMINATIM Y RUTA POR CALLES (OSRM)
// =========================================================================
import {
  crearBuscador,
  type DireccionTexto,
  type ResultadoDireccion
} from './indiceDirecciones';

export type { DireccionTexto, ResultadoDireccion };

export const CENTRO_MAPA = { lat: -46.7992, lng: -67.9577 };

let buscadorLocal: Promise<ReturnType<typeof crearBuscador> | null> | null = null;

function cargarIndice() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  buscadorLocal ??= fetch('/datos/pico_truncado.json')
    .then((res) => {
      if (!res.ok) throw new Error(`el índice respondió ${res.status}`);
      return res.json();
    })
    .then(crearBuscador)
    .catch((err) => {
      console.warn('[Direcciones] No se pudo cargar el índice local:', err?.message);
      buscadorLocal = null;
      return null;
    });
  return buscadorLocal;
}

export function precargarIndice() {
  void cargarIndice();
}

export async function sugerirDirecciones(texto: string): Promise<ResultadoDireccion[]> {
  const buscador = await cargarIndice();
  return buscador ? buscador.buscar(texto) : [];
}

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const cache = new Map<string, DireccionTexto | null>();
let proximaConsulta = 0;

async function consultarNominatim(ruta: string, params: Record<string, string | number>) {
  const ahora = Date.now();
  const turno = Math.max(ahora, proximaConsulta);
  proximaConsulta = turno + 1100;
  if (turno > ahora) await new Promise((r) => setTimeout(r, turno - ahora));

  const query = new URLSearchParams({
    format: 'jsonv2',
    'accept-language': 'es',
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]))
  });
  const respuesta = await fetch(`${NOMINATIM_URL}/${ruta}?${query}`, {
    headers: { Accept: 'application/json' }
  });
  if (!respuesta.ok) throw new Error(`Nominatim respondió ${respuesta.status}`);
  return respuesta.json();
}

export function claveCoords({ lat, lng }: { lat: number; lng: number }): string {
  return `${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`;
}

export function resumirDireccion(r: any): DireccionTexto | null {
  const a = r?.address || {};
  const calle = [a.road || a.pedestrian || a.footway || a.path, a.house_number]
    .filter(Boolean)
    .join(' ');
  const nombreLugar = r?.name && r.name !== a.road ? r.name : '';
  const titulo = nombreLugar || calle || String(r?.display_name || '').split(',')[0].trim();
  const zona = [
    nombreLugar ? calle : '',
    a.suburb || a.neighbourhood || a.city_district,
    a.city || a.town || a.village
  ]
    .filter(Boolean)
    .filter((valor, i, lista) => lista.indexOf(valor) === i)
    .join(', ');
  return titulo ? { titulo, zona } : null;
}

export function direccionEnCache(coords: { lat: number; lng: number }) {
  return cache.get(claveCoords(coords));
}

export function recordarDireccion(
  coords: { lat: number; lng: number },
  direccion: DireccionTexto | null
) {
  cache.set(claveCoords(coords), direccion);
  if (direccion) guardarDireccion(claveCoords(coords), direccion);
}

const CLAVE_GUARDADAS = 'td_direcciones_puntos';
const MAX_GUARDADAS = 300;

function leerGuardadas(): Record<string, DireccionTexto> {
  if (typeof localStorage === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(CLAVE_GUARDADAS) || '{}') || {};
  } catch {
    return {};
  }
}

function guardarDireccion(clave: string, direccion: DireccionTexto) {
  if (typeof localStorage === 'undefined') return;
  try {
    const todas = leerGuardadas();
    delete todas[clave];
    todas[clave] = direccion;
    const claves = Object.keys(todas);
    claves.slice(0, Math.max(0, claves.length - MAX_GUARDADAS)).forEach((k) => delete todas[k]);
    localStorage.setItem(CLAVE_GUARDADAS, JSON.stringify(todas));
  } catch {
    // sin almacenamiento
  }
}

const enVuelo = new Map<string, Promise<DireccionTexto | null>>();

export async function direccionDeCoords(coords: {
  lat: number;
  lng: number;
}): Promise<DireccionTexto | null> {
  const lat = Number(coords?.lat);
  const lng = Number(coords?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !lat || !lng) return null;

  const clave = claveCoords({ lat, lng });
  if (cache.has(clave)) return cache.get(clave) ?? null;

  const guardada = leerGuardadas()[clave];
  if (guardada) {
    cache.set(clave, guardada);
    return guardada;
  }

  if (enVuelo.has(clave)) return enVuelo.get(clave)!;

  const promesa = (async () => {
    try {
      const r = await consultarNominatim('reverse', {
        lat,
        lon: lng,
        zoom: 18,
        addressdetails: 1
      });
      const direccion = r && !r.error ? resumirDireccion(r) : null;
      cache.set(clave, direccion);
      if (direccion) guardarDireccion(clave, direccion);
      return direccion;
    } finally {
      enVuelo.delete(clave);
    }
  })();

  enVuelo.set(clave, promesa);
  return promesa;
}

export interface CajaLimites {
  getWest(): number;
  getNorth(): number;
  getEast(): number;
  getSouth(): number;
}

export async function buscarDirecciones(
  texto: string,
  limites: CajaLimites | null = null
): Promise<ResultadoDireccion[]> {
  const locales = await sugerirDirecciones(texto);
  return locales.length ? locales : buscarEnMapa(texto, limites);
}

export async function buscarEnMapa(
  texto: string,
  limites: CajaLimites | null = null
): Promise<ResultadoDireccion[]> {
  const params: Record<string, string | number> = {
    q: texto,
    countrycodes: 'ar',
    limit: 5,
    addressdetails: 1
  };
  if (limites) {
    params.viewbox = [
      limites.getWest(),
      limites.getNorth(),
      limites.getEast(),
      limites.getSouth()
    ]
      .map((n) => n.toFixed(4))
      .join(',');
  }

  const resultados = await consultarNominatim('search', params);
  return ((resultados as any[]) || [])
    .map((r) => ({
      lat: Number(r.lat),
      lng: Number(r.lon),
      direccion: resumirDireccion(r),
      fuente: 'mapa' as const
    }))
    .filter(
      (r): r is { lat: number; lng: number; direccion: DireccionTexto; fuente: 'mapa' } =>
        Number.isFinite(r.lat) && Number.isFinite(r.lng) && Boolean(r.direccion)
    )
    .map((r) => {
      recordarDireccion(r, r.direccion);
      return r;
    });
}

// -------------------------------------------------------------------------
// RUTA POR CALLES (OSRM) Y DISTANCIAS
// -------------------------------------------------------------------------
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
const cacheRutas = new Map<string, [number, number][] | null>();

/** Devuelve lista de [lng, lat] para MapLibre, o null si falla el servicio */
export async function rutaPorCallesLngLat(
  origen: { lat: number; lng: number },
  destino: { lat: number; lng: number }
): Promise<[number, number][] | null> {
  const clave = `${claveCoords(origen)}>${claveCoords(destino)}`;
  if (cacheRutas.has(clave)) return cacheRutas.get(clave) ?? null;

  try {
    const ctrl = new AbortController();
    const corte = setTimeout(() => ctrl.abort(), 6000);
    const tramo = `${origen.lng},${origen.lat};${destino.lng},${destino.lat}`;
    const respuesta = await fetch(`${OSRM_URL}/${tramo}?overview=full&geometries=geojson`, {
      signal: ctrl.signal
    });
    clearTimeout(corte);
    if (!respuesta.ok) throw new Error(`OSRM respondió ${respuesta.status}`);
    const datos = await respuesta.json();
    const puntos = datos?.routes?.[0]?.geometry?.coordinates;
    const ruta: [number, number][] | null =
      Array.isArray(puntos) && puntos.length >= 2 ? puntos : null;
    if (ruta) cacheRutas.set(clave, ruta);
    return ruta;
  } catch {
    return null;
  }
}

export function distanciaMetros(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const dx = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

export function calcularDistanciaKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.max(0.6, Math.round(R * c * 10) / 10);
}
