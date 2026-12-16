// =========================================================================
// MAPA DE TODO DELIVERY (MapLibre), VERSIÓN CLARA PARA LA APP DE CLIENTES
// =========================================================================
import type { GeoJSONSource, Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';

const ESTILO_VECTORIAL = 'https://tiles.openfreemap.org/styles/positron';

export const COLOR_RUTA = '#FF5A1F';

const ESTILO_RASTER: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tileSize: 256,
      maxzoom: 19,
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'
    }
  },
  layers: [
    { id: 'fondo', type: 'background', paint: { 'background-color': '#F2F4F7' } },
    { id: 'osm', type: 'raster', source: 'osm' }
  ]
};

function adaptarEstilo(estilo: any): StyleSpecification {
  const colores: Record<string, Record<string, string>> = {
    background: { 'background-color': '#F2F4F7' },
    water: { 'fill-color': '#CFE3F5' },
    landcover_wood: { 'fill-color': '#E3EFE3' },
    park: { 'fill-color': '#E3EFE3' },
    building: { 'fill-color': '#E4E7EC', 'fill-outline-color': '#D5DAE1' },
    highway_minor: { 'line-color': '#FFFFFF' },
    highway_major_casing: { 'line-color': '#D5DAE1' },
    highway_major_inner: { 'line-color': '#FFFFFF' }
  };
  const nombre = ['coalesce', ['get', 'name:es'], ['get', 'name'], ['get', 'name_en']];
  for (const capa of estilo.layers || []) {
    if (colores[capa.id]) capa.paint = { ...capa.paint, ...colores[capa.id] };
    if (capa.type !== 'symbol' || !capa.layout?.['text-field']) continue;
    if (/^(label_|highway-name|water_name|waterway_line)/.test(capa.id)) {
      capa.layout['text-field'] = nombre;
    }
    if (String(capa.id).startsWith('highway-name')) {
      capa.paint = {
        ...capa.paint,
        'text-color': '#4B5563',
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 1.4
      };
      if (capa.id === 'highway-name-minor') {
        capa.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 14, 10, 18, 13];
      }
    }
  }
  return estilo as StyleSpecification;
}

let estiloPromesa: Promise<StyleSpecification> | null = null;

export async function cargarEstiloMapa(): Promise<StyleSpecification> {
  if (!estiloPromesa) {
    estiloPromesa = (async () => {
      try {
        const ctrl = new AbortController();
        const corte = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(ESTILO_VECTORIAL, { signal: ctrl.signal });
        clearTimeout(corte);
        if (res.ok) return adaptarEstilo(await res.json());
      } catch (e) {
        console.warn('[Mapa] Estilo vectorial no disponible, uso OSM raster:', e);
      }
      estiloPromesa = null;
      return ESTILO_RASTER;
    })();
  }
  return structuredClone(await estiloPromesa);
}

export function crearPin(
  tipo: 'local' | 'cliente',
  emoji: string,
  texto: string
): { raiz: HTMLDivElement; pin: HTMLElement } {
  const raiz = document.createElement('div');
  raiz.innerHTML = `
    <div class="td-pin td-pin--${tipo}">
      <span class="td-pin__etiqueta"></span>
      <div class="td-pin__cabeza"><span>${emoji}</span></div>
      <i class="td-pin__onda"></i>
    </div>`;
  const pin = raiz.firstElementChild as HTMLElement;
  const etq = pin.querySelector('.td-pin__etiqueta');
  if (etq) etq.textContent = texto;
  return { raiz, pin };
}

export async function rutaOSRM(
  origen: { lat: number; lng: number },
  destino: { lat: number; lng: number }
): Promise<{ coordinates: [number, number][]; distance: number; duration: number } | null> {
  const url = `https://router.project-osrm.org/route/v1/driving/${origen.lng},${origen.lat};${destino.lng},${destino.lat}?overview=full&geometries=geojson`;
  try {
    const ctrl = new AbortController();
    const corte = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(corte);
    if (!res.ok) return null;
    const data = await res.json();
    const ruta = data?.routes?.[0];
    return ruta
      ? {
          coordinates: ruta.geometry.coordinates,
          distance: ruta.distance,
          duration: ruta.duration
        }
      : null;
  } catch {
    return null;
  }
}

function capaAntesDeEtiquetas(map: MapLibreMap): string | undefined {
  const capas = map.getStyle()?.layers || [];
  let ultimaCalle = -1;
  for (let i = capas.length - 1; i >= 0; i--) {
    const l: any = capas[i];
    if (l.type !== 'symbol' && /transportation|building/.test(l['source-layer'] || '')) {
      ultimaCalle = i;
      break;
    }
  }
  return capas.slice(ultimaCalle + 1).find((l) => l.type === 'symbol')?.id;
}

export function ponerRuta(
  map: MapLibreMap,
  coordenadas: [number, number][],
  color = COLOR_RUTA,
  id = 'ruta'
) {
  const datos = {
    type: 'Feature' as const,
    properties: {},
    geometry: {
      type: 'LineString' as const,
      coordinates: coordenadas || []
    }
  };
  const src = map.getSource(id) as GeoJSONSource | undefined;
  if (src) {
    src.setData(datos);
  } else {
    const antes = capaAntesDeEtiquetas(map);
    const ancho = (a: number, b: number): any => [
      'interpolate',
      ['linear'],
      ['zoom'],
      12,
      a,
      18,
      b
    ];
    const layout: any = { 'line-join': 'round', 'line-cap': 'round' };
    map.addSource(id, { type: 'geojson', data: datos });
    map.addLayer(
      {
        id: `${id}-brillo`,
        type: 'line',
        source: id,
        layout,
        paint: {
          'line-color': color,
          'line-width': ancho(12, 26),
          'line-blur': 10,
          'line-opacity': 0.18
        }
      },
      antes
    );
    map.addLayer(
      {
        id: `${id}-borde`,
        type: 'line',
        source: id,
        layout,
        paint: {
          'line-color': '#FFFFFF',
          'line-width': ancho(7, 15),
          'line-opacity': 0.95
        }
      },
      antes
    );
    map.addLayer(
      {
        id: `${id}-linea`,
        type: 'line',
        source: id,
        layout,
        paint: { 'line-color': color, 'line-width': ancho(4, 9) }
      },
      antes
    );
  }
  [`${id}-linea`, `${id}-brillo`].forEach((capa) => {
    if (map.getLayer(capa)) map.setPaintProperty(capa, 'line-color', color);
  });
}
