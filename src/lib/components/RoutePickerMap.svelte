<script lang="ts">
  import { onMount } from 'svelte';
  import maplibregl from 'maplibre-gl';
  import { COLOR_RUTA, cargarEstiloMapa, crearPin, ponerRuta } from '$lib/services/mapaTd';
  import { CENTRO_MAPA, rutaPorCallesLngLat } from '$lib/services/direcciones';
  import { cambiarVehiculoPuck, crearPuckVehiculo, modoPuck, rumboPuck } from '$lib/services/vehiculoMapa';
  import type { CadeteVivo } from '$lib/services/cadetesEnVivo.svelte';

  export type ModoPuntoPicker = 'origen' | 'destino' | 'favorita';

  interface Props {
    mode?: 'route' | 'single';
    activePoint?: 'origen' | 'destino';
    origin?: { lat: number; lng: number } | null;
    destination?: { lat: number; lng: number } | null;
    singlePoint?: { lat: number; lng: number } | null;
    onPickPoint?: (
      punto: 'origen' | 'destino' | 'favorita',
      coords: { lat: number; lng: number },
      via: 'mapa' | 'arrastre'
    ) => void;
    hintText?: string;
    heightClass?: string;
    /** Cadetes conectados en vivo (Presence) para mostrar sus vehículos en el mapa */
    cadetes?: CadeteVivo[] | null;
    /** Texto del chip de cadetes (ej. "3 cadetes activos"); vacío = sin chip */
    chipCadetes?: string;
  }

  let {
    mode = 'route',
    activePoint = 'origen',
    origin = null,
    destination = null,
    singlePoint = null,
    onPickPoint,
    hintText = '',
    heightClass = 'h-[260px] sm:h-[300px]',
    cadetes = null,
    chipCadetes = ''
  }: Props = $props();

  const PREFS_MAPA_PEDIR = 'td_mapa_prefs_pedir';
  const PITCH_3D = 50;

  let containerEl = $state<HTMLDivElement | null>(null);
  let mapRef: maplibregl.Map | null = null;
  let mapLoaded = $state(false);
  let inclinado = $state(false);

  const marcadores: Record<
    'origen' | 'destino' | 'favorita',
    { marker: maplibregl.Marker; pin: HTMLElement } | null
  > = {
    origen: null,
    destino: null,
    favorita: null
  };

  let pedidoRuta = 0;

  // ---- Vehículos de los cadetes conectados ----
  const MOVIMIENTO_MINIMO_M = 4;
  const vehiculos = new Map<string, { marker: maplibregl.Marker; puck: HTMLElement; pos: [number, number] }>();

  const rumboEntre = ([lng1, lat1]: [number, number], [lng2, lat2]: [number, number]) => {
    const r = Math.PI / 180;
    const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
    const x =
      Math.cos(lat1 * r) * Math.sin(lat2 * r) -
      Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  };
  const metrosEntre = ([lng1, lat1]: [number, number], [lng2, lat2]: [number, number]) => {
    const dx = (lng2 - lng1) * 111320 * Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180);
    const dy = (lat2 - lat1) * 110540;
    return Math.hypot(dx, dy);
  };

  function dibujarCadetes(lista: CadeteVivo[] | null) {
    const map = mapRef;
    if (!map) return;
    const vistos = new Set<string>();
    for (const c of lista || []) {
      if (!c.coords) continue;
      const id = String(c.id_cad);
      const pos: [number, number] = [Number(c.coords.lng), Number(c.coords.lat)];
      vistos.add(id);
      const item = vehiculos.get(id);
      if (item) {
        if (metrosEntre(item.pos, pos) > MOVIMIENTO_MINIMO_M) {
          const rumbo = rumboEntre(item.pos, pos);
          item.pos = pos;
          item.marker.setLngLat(pos).setRotation(rumbo);
          rumboPuck(item.puck, rumbo);
          item.puck.classList.remove('sin-rumbo');
        }
        cambiarVehiculoPuck(item.puck, c.vehiculo_cad);
        continue;
      }
      const { raiz, puck } = crearPuckVehiculo(c.vehiculo_cad);
      raiz.setAttribute('aria-hidden', 'true');
      raiz.style.pointerEvents = 'none';
      const marker = new maplibregl.Marker({ element: raiz, rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(pos)
        .addTo(map);
      modoPuck(puck, map);
      vehiculos.set(id, { marker, puck, pos });
    }
    vehiculos.forEach((item, id) => {
      if (vistos.has(id)) return;
      item.marker.remove();
      vehiculos.delete(id);
    });
  }

  /** Sin puntos elegidos: encuadra a los cadetes conectados (una vez) para que se vean al entrar */
  let cadetesEncuadrados = false;
  function encuadrarCadetes() {
    if (!mapRef || cadetesEncuadrados || usuarioMovio || origin || destination || singlePoint) return;
    const conGps = (cadetes || []).filter((c) => c.coords);
    if (!conGps.length) return;
    cadetesEncuadrados = true;
    const caja = new maplibregl.LngLatBounds();
    conGps.forEach((c) => caja.extend([Number(c.coords!.lng), Number(c.coords!.lat)]));
    const camara = mapRef.cameraForBounds(caja, { padding: 70, maxZoom: 15 });
    if (camara) {
      mapRef.easeTo({
        center: camara.center,
        zoom: Math.max(13, (camara.zoom ?? 14) - 0.4),
        duration: reduceMovimiento ? 0 : 1100
      });
    }
  }
  let animRuta = 0;
  // El usuario movió el mapa a mano: no se lo re-encuadra solo hasta que cambien los puntos
  let usuarioMovio = false;
  let ultimaClavePuntos = '';
  let timerEncuadre: ReturnType<typeof setTimeout> | null = null;
  let observador: ResizeObserver | null = null;
  const reduceMovimiento =
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clavePuntos(): string {
    const c = (p: { lat: number; lng: number } | null) => (p ? `${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : '-');
    return mode === 'single' ? c(singlePoint) : `${c(origin)}|${c(destination)}`;
  }

  function encuadrarPronto(espera = 120) {
    if (timerEncuadre) clearTimeout(timerEncuadre);
    timerEncuadre = setTimeout(() => {
      timerEncuadre = null;
      if (!usuarioMovio) encuadrar();
    }, espera);
  }

  function leerInclinacionInicial(): boolean {
    if (typeof localStorage === 'undefined') return false;
    try {
      return JSON.parse(localStorage.getItem(PREFS_MAPA_PEDIR) || '{}')?.inclinado === true;
    } catch {
      return false;
    }
  }

  function guardarInclinacion(val: boolean) {
    inclinado = val;
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(PREFS_MAPA_PEDIR, JSON.stringify({ inclinado: val }));
      } catch {
        // sin almacenamiento
      }
    }
  }

  export function encuadrar(duracion = 750) {
    if (!mapRef) return;
    usuarioMovio = false;
    mapRef.resize();
    const pitch = inclinado ? PITCH_3D : 0;
    if (reduceMovimiento) duracion = 0;

    if (mode === 'single') {
      if (singlePoint) {
        mapRef.easeTo({
          center: [singlePoint.lng, singlePoint.lat],
          zoom: 16,
          pitch,
          duration: duracion
        });
      }
      return;
    }

    if (origin && destination) {
      const caja = new maplibregl.LngLatBounds(
        [origin.lng, origin.lat],
        [origin.lng, origin.lat]
      ).extend([destination.lng, destination.lat]);
      const camara = mapRef.cameraForBounds(caja, {
        padding: { top: 80, bottom: 56, left: 48, right: 68 },
        bearing: 0
      });
      mapRef.easeTo({
        center: camara?.center ?? caja.getCenter(),
        zoom: Math.min(16, (camara?.zoom ?? 15) - (inclinado ? 0.5 : 0)),
        pitch,
        bearing: 0,
        duration: duracion
      });
    } else {
      const p = origin || destination;
      if (p) {
        mapRef.easeTo({ center: [p.lng, p.lat], zoom: 16, pitch, duration: duracion });
      }
    }
  }

  export function obtenerLimitesBusqueda() {
    if (!mapRef) return null;
    const b = mapRef.getBounds();
    const dLng = (b.getEast() - b.getWest()) * 2;
    const dLat = (b.getNorth() - b.getSouth()) * 2;
    return new maplibregl.LngLatBounds(
      [b.getWest() - dLng, b.getSouth() - dLat],
      [b.getEast() + dLng, b.getNorth() + dLat]
    );
  }

  function actualizarPin(
    clave: 'origen' | 'destino' | 'favorita',
    punto: { lat: number; lng: number } | null
  ) {
    if (!mapRef) return;
    if (!punto) {
      if (marcadores[clave]) {
        marcadores[clave]!.marker.remove();
        marcadores[clave] = null;
      }
      return;
    }
    const lngLat: [number, number] = [punto.lng, punto.lat];
    if (marcadores[clave]) {
      marcadores[clave]!.marker.setLngLat(lngLat);
      return;
    }

    const { raiz, pin } =
      clave === 'origen'
        ? crearPin('local', '🏪', 'Retiro')
        : clave === 'destino'
          ? crearPin('cliente', '🏠', 'Entrega')
          : crearPin('local', '⭐', 'Favorita');

    raiz.style.cursor = 'grab';
    const marker = new maplibregl.Marker({ element: raiz, anchor: 'bottom', draggable: true })
      .setLngLat(lngLat)
      .addTo(mapRef)
      .on('dragend', () => {
        const pos = marker.getLngLat();
        onPickPoint?.(clave, { lat: pos.lat, lng: pos.lng }, 'arrastre');
      });

    marcadores[clave] = { marker, pin };
  }

  function actualizarEstadoPines() {
    if (mode !== 'route') return;
    const ambos = Boolean(origin && destination);
    marcadores.origen?.pin.classList.toggle('apagado', ambos && activePoint !== 'origen');
    marcadores.destino?.pin.classList.toggle('apagado', ambos && activePoint !== 'destino');
  }

  async function actualizarRuta() {
    if (!mapRef || !mapLoaded || mode !== 'route') return;
    if (!origin || !destination) {
      ponerRuta(mapRef, [], COLOR_RUTA);
      return;
    }
    const org = { ...origin };
    const dest = { ...destination };
    const turno = ++pedidoRuta;

    ponerRuta(mapRef, [], COLOR_RUTA);
    const coords = (await rutaPorCallesLngLat(org, dest)) || [
      [org.lng, org.lat],
      [dest.lng, dest.lat]
    ];
    if (turno !== pedidoRuta || !mapRef?.getStyle()) return;
    dibujarRutaAnimada(coords as [number, number][]);
  }

  /** Dibuja la ruta de a poco, desde el retiro hasta la entrega (como el trazo del demo) */
  function dibujarRutaAnimada(coords: [number, number][]) {
    const map = mapRef;
    if (!map) return;
    const turno = ++animRuta;
    if (reduceMovimiento || coords.length < 2) {
      ponerRuta(map, coords, COLOR_RUTA);
      return;
    }
    // Largo acumulado de cada tramo, para avanzar a velocidad pareja
    const acumulado = [0];
    for (let i = 1; i < coords.length; i++) {
      const [x1, y1] = coords[i - 1];
      const [x2, y2] = coords[i];
      acumulado.push(acumulado[i - 1] + Math.hypot(x2 - x1, y2 - y1));
    }
    const total = acumulado[acumulado.length - 1] || 1;
    const DURACION = 900;
    const inicio = performance.now();

    const paso = (ahora: number) => {
      if (turno !== animRuta || !mapRef?.getStyle()) return;
      const t = Math.min(1, (ahora - inicio) / DURACION);
      const avance = (1 - Math.pow(1 - t, 3)) * total; // ease-out
      let i = 1;
      while (i < coords.length - 1 && acumulado[i] < avance) i++;
      const [x1, y1] = coords[i - 1];
      const [x2, y2] = coords[i];
      const tramo = acumulado[i] - acumulado[i - 1] || 1;
      const f = Math.min(1, Math.max(0, (avance - acumulado[i - 1]) / tramo));
      const parcial = coords.slice(0, i);
      parcial.push([x1 + (x2 - x1) * f, y1 + (y2 - y1) * f]);
      ponerRuta(mapRef, t >= 1 ? coords : parcial, COLOR_RUTA);
      if (t < 1) requestAnimationFrame(paso);
    };
    requestAnimationFrame(paso);
  }

  function toggleTilt() {
    navigator.vibrate?.(20);
    guardarInclinacion(!inclinado);
    mapRef?.easeTo({ pitch: inclinado ? PITCH_3D : 0, duration: 600 });
  }

  $effect(() => {
    const _loaded = mapLoaded;
    const _org = origin;
    const _dest = destination;
    const _single = singlePoint;
    const _active = activePoint;

    if (!mapRef) return;

    if (mode === 'single') {
      actualizarPin('favorita', _single);
    } else {
      actualizarPin('origen', _org);
      actualizarPin('destino', _dest);
      actualizarEstadoPines();
    }

    // Cambiaron los puntos: redibujar la ruta y volver a encuadrar (aunque el usuario hubiera movido el mapa)
    const clave = clavePuntos();
    if (_loaded && clave !== ultimaClavePuntos) {
      ultimaClavePuntos = clave;
      if (mode === 'route') void actualizarRuta();
      if (_org || _dest || _single) {
        usuarioMovio = false;
        encuadrarPronto(60);
      }
    }
  });

  $effect(() => {
    const lista = cadetes;
    if (!mapLoaded) return;
    dibujarCadetes(lista);
    encuadrarCadetes();
  });

  onMount(() => {
    inclinado = leerInclinacionInicial();
    let disposed = false;

    (async () => {
      if (!containerEl) return;
      try {
        const estilo = await cargarEstiloMapa();
        if (disposed || !containerEl) return;
        const hayPuntos = Boolean(origin || destination || singlePoint);
        const map = new maplibregl.Map({
          container: containerEl,
          style: estilo,
          center: [CENTRO_MAPA.lng, CENTRO_MAPA.lat],
          // Arranca más lejos y "vuela" hasta el recorrido al cargar (animación de aparición)
          zoom: hayPuntos && !reduceMovimiento ? 12.3 : 14,
          pitch: inclinado ? PITCH_3D : 0,
          maxPitch: 65,
          attributionControl: false,
          fadeDuration: 150
        });
        mapRef = map;

        map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
        map.once('idle', () => {
          containerEl
            ?.querySelector('.maplibregl-compact-show')
            ?.classList.remove('maplibregl-compact-show');
        });

        map.on('click', (e) => {
          const target = mode === 'single' ? 'favorita' : activePoint;
          onPickPoint?.(target, { lat: e.lngLat.lat, lng: e.lngLat.lng }, 'mapa');
        });

        map.on('pitch', () => vehiculos.forEach((v) => modoPuck(v.puck, map)));

        map.on('pitchend', (e) => {
          if (!e.originalEvent) return;
          const ahora = map.getPitch() > 15;
          if (ahora !== inclinado) guardarInclinacion(ahora);
        });

        // Si el usuario arrastra o hace zoom, se respeta su vista
        map.on('dragstart', () => (usuarioMovio = true));
        map.on('zoomstart', (e: any) => {
          if (e.originalEvent) usuarioMovio = true;
        });

        // El contenedor se abre con una animación (slide): re-encuadrar cuando cambia de tamaño
        observador = new ResizeObserver(() => {
          mapRef?.resize();
          if (mapLoaded && (origin || destination || singlePoint)) encuadrarPronto(140);
        });
        observador.observe(containerEl);

        map.on('load', () => {
          mapLoaded = true;
          ultimaClavePuntos = clavePuntos();
          if (mode === 'single') {
            actualizarPin('favorita', singlePoint);
          } else {
            actualizarPin('origen', origin);
            actualizarPin('destino', destination);
            actualizarEstadoPines();
            void actualizarRuta();
          }
          if (origin || destination || singlePoint) {
            encuadrar(1300);
          }
        });
      } catch (err) {
        console.error('[Mapa Picker] No se pudo iniciar MapLibre:', err);
      }
    })();

    return () => {
      disposed = true;
      animRuta++;
      if (timerEncuadre) clearTimeout(timerEncuadre);
      observador?.disconnect();
      Object.values(marcadores).forEach((m) => m?.marker.remove());
      vehiculos.forEach((v) => v.marker.remove());
      vehiculos.clear();
      try {
        mapRef?.remove();
      } catch {
        // ya removido
      }
      mapRef = null;
    };
  });

  const hasAnyPoint = $derived(
    mode === 'single' ? Boolean(singlePoint) : Boolean(origin || destination)
  );
</script>

<div class={`relative isolate w-full ${heightClass} rounded-[24px] overflow-hidden border border-[#DED8D0] bg-[#F2F4F7]`}>
  <div bind:this={containerEl} class="td-mapa absolute inset-0"></div>

  {#if chipCadetes}
    <p class="td-mapa-chip flex items-center gap-2 pointer-events-none" role="status" aria-live="polite">
      <span
        class={`w-2 h-2 rounded-full ${(cadetes?.length ?? 0) > 0 ? 'bg-[#16A34A] animate-pulse' : 'bg-[#6B7280]'}`}
        aria-hidden="true"
      ></span>
      <span>{chipCadetes}</span>
    </p>
  {/if}

  <div class="td-mapa-controles !top-3 !bottom-auto">
    <button
      type="button"
      onclick={toggleTilt}
      class={`td-tilt ${inclinado ? '' : 'plano'}`}
      title="Vista del mapa: 2D o 3D"
      aria-pressed={inclinado}
    >
      <i class="td-tilt__marca" aria-hidden="true"></i>
      <span class="td-tilt__op" data-op="3d">3D</span>
      <span class="td-tilt__op" data-op="2d">2D</span>
    </button>

    {#if hasAnyPoint}
      <button
        type="button"
        onclick={() => {
          navigator.vibrate?.(20);
          encuadrar();
        }}
        class="td-map-btn"
        title="Ver el recorrido"
        aria-label="Ver el recorrido"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"></path>
        </svg>
      </button>
    {/if}
  </div>

  {#if hintText}
    <p class="absolute bottom-3 left-3 right-14 z-[5] w-fit max-w-full px-3 py-2 rounded-xl bg-white/95 border border-[#DED8D0] text-xs font-bold text-[#111317] shadow-md pointer-events-none">
      {hintText}
    </p>
  {/if}
</div>
