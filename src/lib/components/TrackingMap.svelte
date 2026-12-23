<script lang="ts">
  import { onMount } from 'svelte';
  import maplibregl from 'maplibre-gl';
  import type { EstadoPedido, PedidoRow } from '$lib/services/supabase';
  import { COLOR_RUTA, cargarEstiloMapa, crearPin, ponerRuta, rutaOSRM } from '$lib/services/mapaTd';
  import {
    cambiarVehiculoPuck,
    crearPuckVehiculo,
    modoPuck,
    rumboPuck
  } from '$lib/services/vehiculoMapa';
  import {
    ESPERA_MAPA_MS,
    crearResumenViaje,
    esperarMapaListo,
    type CalidadSenal
  } from '$lib/services/resumenViaje';

  interface Props {
    pedido: PedidoRow;
    cadetePos?: { lat: number; lng: number; heading?: number | null; t?: number } | null;
    cadeteDatos?: {
      nombre: string;
      vehiculo?: string | null;
      patente?: string | null;
      telefono?: string | null;
      foto?: string;
    } | null;
    direccionOrg?: string;
    direccionDest?: string;
    senal?: CalidadSenal;
    ultimaActualizacion?: number;
    heightClass?: string;
  }

  let {
    pedido,
    cadetePos = null,
    cadeteDatos = null,
    direccionOrg = '',
    direccionDest = '',
    senal = 'buena',
    ultimaActualizacion = Date.now(),
    heightClass = 'h-[320px] sm:h-[370px]'
  }: Props = $props();

  const PREFS = 'td_mapa_prefs_cliente';
  const PITCH_VISTA = 50;
  const PITCH_SEGUIR = 55;
  const ZOOM_SEGUIR = 16.5;
  const DURACION_DESLIZ_MS = 1000;

  const ICONO_SEGUIR =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>';
  const ICONO_YO =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="currentColor"></circle><circle cx="12" cy="12" r="7.5"></circle><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"></path></svg>';
  const ICONO_RECORRIDO =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"></path></svg>';

  const coord = (lat: number | null | undefined, lng: number | null | undefined): [number, number] | null => {
    const la = Number(lat);
    const ln = Number(lng);
    return Number.isFinite(la) && Number.isFinite(ln) && la && ln ? [ln, la] : null;
  };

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
    const dy = (lat2 - lat1) * 111320;
    return Math.hypot(dx, dy);
  };

  let marcoEl = $state<HTMLElement | null>(null);

  let ctrlApi: {
    moverCadete: (lat: number, lng: number, rumbo?: number | null) => void;
    setEstado: (nuevo: EstadoPedido) => void;
    setVehiculo: (texto?: string | null) => void;
    actualizarResumen: () => void;
  } | null = null;

  function armarDatosResumen(mapaFallo: boolean) {
    const punto = (lat?: number | null, lng?: number | null) =>
      Number(lat) && Number(lng) ? { lat: Number(lat), lng: Number(lng) } : null;
    const conCadete = Boolean(
      pedido.id_cadete &&
        ['asignado', 'en_camino_entrega', 'entregado', 'rendido'].includes(pedido.estado_pedido)
    );
    const hacia =
      pedido.estado_pedido === 'asignado' && punto(pedido.latitud_org, pedido.longitud_org)
        ? 'retiro'
        : 'entrega';
    const detalle = [
      cadeteDatos?.vehiculo,
      cadeteDatos?.patente ? String(cadeteDatos.patente).toUpperCase() : ''
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      senal,
      motivo: mapaFallo ? 'mapa' : 'manual',
      actualizado: Math.max(ultimaActualizacion, cadetePos?.t || 0),
      retiro: punto(pedido.latitud_org, pedido.longitud_org),
      entrega: punto(pedido.latitud_dest, pedido.longitud_dest),
      cadete:
        conCadete && cadetePos && !['entregado', 'rendido', 'cancelado'].includes(pedido.estado_pedido)
          ? { lat: cadetePos.lat, lng: cadetePos.lng }
          : null,
      objetivo: hacia,
      tituloObjetivo: hacia === 'retiro' ? 'El cadete va a retirar en' : 'Entrega en',
      direccionObjetivo: hacia === 'retiro' ? direccionOrg : direccionDest,
      persona:
        conCadete && cadeteDatos?.nombre
          ? {
              rol: 'Tu cadete',
              nombre: cadeteDatos.nombre,
              detalle,
              telefono: cadeteDatos.telefono || '',
              foto: cadeteDatos.foto || ''
            }
          : null
    };
  }

  $effect(() => {
    const _est = pedido.estado_pedido;
    const _veh = cadeteDatos?.vehiculo;
    const _pos = cadetePos;
    const _org = direccionOrg;
    const _dest = direccionDest;
    const _sen = senal;
    const _act = ultimaActualizacion;

    if (!ctrlApi) return;
    ctrlApi.setEstado(_est);
    if (_veh) ctrlApi.setVehiculo(_veh);
    if (_pos && !['entregado', 'rendido', 'cancelado'].includes(_est)) {
      ctrlApi.moverCadete(_pos.lat, _pos.lng, _pos.heading ?? null);
    }
    ctrlApi.actualizarResumen();
  });

  onMount(() => {
    if (!marcoEl) return;
    let disposed = false;
    let map: maplibregl.Map | null = null;
    let mapaListo = false;
    let mapaFallo = false;
    let preferenciaVista: 'auto' | 'resumen' | 'mapa' = 'auto';

    const resumen = crearResumenViaje(marcoEl, {
      tema: 'claro',
      alAlternar: (verResumen) => {
        preferenciaVista = verResumen ? 'resumen' : 'mapa';
        sincronizarVista();
      },
      frase: (distancia, _rumbo, datos) =>
        `El cadete está a ${distancia} en línea recta ${
          datos.objetivo === 'retiro' ? 'del local' : 'de la entrega'
        }`
    });

    function sincronizarVista() {
      const senalMala = senal === 'lenta' || senal === 'sin_red';
      let verResumen: boolean;
      if (preferenciaVista !== 'auto') verResumen = preferenciaVista === 'resumen';
      else verResumen = mapaFallo || senal === 'sin_red' || (!mapaListo && senalMala);
      resumen.actualizar(armarDatosResumen(mapaFallo));
      if (verResumen !== resumen.visible()) resumen.mostrar(verResumen);
    }

    const org = coord(pedido.latitud_org, pedido.longitud_org);
    const dest = coord(pedido.latitud_dest, pedido.longitud_dest);

    let yoWatch: number | null = null;
    const anim = {
      desde: null as [number, number] | null,
      hasta: null as [number, number] | null,
      t0: 0,
      pos: null as [number, number] | null,
      rumbo: null as number | null,
      frame: 0
    };

    (async () => {
      if (!dest || !marcoEl) {
        mapaFallo = true;
        sincronizarVista();
        return;
      }

      let prefs: { inclinado?: boolean } = {};
      try {
        prefs = JSON.parse(localStorage.getItem(PREFS) || '{}') || {};
      } catch {
        // sin almacenamiento
      }
      const cam = { modo: 'vista' as 'vista' | 'seguir' | 'libre', inclinado: prefs.inclinado !== false, transicion: 0 };

      const lienzo = document.createElement('div');
      lienzo.className = 'td-mapa absolute inset-0';
      marcoEl.prepend(lienzo);

      try {
        const estilo = await cargarEstiloMapa();
        if (disposed) {
          lienzo.remove();
          return;
        }
        map = new maplibregl.Map({
          container: lienzo,
          style: estilo,
          center: dest,
          zoom: 14,
          pitch: cam.inclinado ? PITCH_VISTA : 0,
          maxPitch: 65,
          interactive: true,
          attributionControl: false,
          fadeDuration: 150
        });
      } catch (e) {
        console.warn('[Mapa Seguimiento] No se pudo crear:', e);
        lienzo.remove();
        mapaFallo = true;
        sincronizarVista();
        return;
      }

      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
      map.once('idle', () => {
        lienzo
          .querySelector('.maplibregl-compact-show')
          ?.classList.remove('maplibregl-compact-show');
      });

      const pinLocal = org ? crearPin('local', '🏪', 'Retiro') : null;
      const pinCliente = crearPin('cliente', '🏠', 'Entrega');
      if (pinLocal && org) {
        new maplibregl.Marker({ element: pinLocal.raiz, anchor: 'bottom' }).setLngLat(org).addTo(map);
      }
      new maplibregl.Marker({ element: pinCliente.raiz, anchor: 'bottom' }).setLngLat(dest).addTo(map);

      let rutaCoords: [number, number][] = org ? [org, dest] : [];

      let puckMarker: maplibregl.Marker | null = null;
      let puckEl: HTMLElement | null = null;
      let vehiculoTexto = cadeteDatos?.vehiculo || '';
      let yoMarker: maplibregl.Marker | null = null;
      let yoPos: [number, number] | null = null;

      const cajaControles = document.createElement('div');
      cajaControles.className = 'td-mapa-controles';
      cajaControles.innerHTML = `
        <button type="button" data-tilt class="td-tilt" title="Vista del mapa: 2D o 3D">
          <i class="td-tilt__marca" aria-hidden="true"></i>
          <span class="td-tilt__op" data-op="3d">3D</span>
          <span class="td-tilt__op" data-op="2d">2D</span>
        </button>
        <button type="button" data-yo class="td-map-btn" title="Mi ubicación" aria-label="Mostrar mi ubicación">${ICONO_YO}</button>
        <button type="button" data-seguir class="td-map-btn" title="Seguir al cadete" aria-label="Seguir al cadete">${ICONO_SEGUIR}</button>`;
      marcoEl.append(cajaControles);

      const btnTilt = cajaControles.querySelector('[data-tilt]') as HTMLButtonElement;
      const btnYo = cajaControles.querySelector('[data-yo]') as HTMLButtonElement;
      const btnSeguir = cajaControles.querySelector('[data-seguir]') as HTMLButtonElement;
      if (!('geolocation' in navigator)) btnYo.classList.add('hidden');

      function nuevaTransicion() {
        if (!map) return;
        const token = ++cam.transicion;
        map.once('moveend', () => {
          if (cam.transicion === token) cam.transicion = 0;
        });
      }

      function encuadrar(animado = true) {
        if (!map || !dest) return;
        const caja = new maplibregl.LngLatBounds(dest, dest);
        rutaCoords.forEach((c) => caja.extend(c));
        if (anim.pos) caja.extend(anim.pos);
        if (yoPos) caja.extend(yoPos);
        map.resize();
        const camara = map.cameraForBounds(caja, {
          padding: { top: 56, bottom: 36, left: 40, right: 70 },
          bearing: 0
        });
        const pitch = cam.inclinado ? PITCH_VISTA : 0;
        const destino = {
          center: camara?.center ?? caja.getCenter(),
          zoom: Math.min(16, (camara?.zoom ?? 14) - (cam.inclinado ? 0.6 : 0)),
          pitch,
          bearing: 0
        };
        nuevaTransicion();
        if (animado) map.easeTo({ ...destino, duration: 900, essential: true });
        else map.jumpTo(destino);
      }

      function seguir() {
        if (!map || !anim.pos) return;
        cam.modo = 'seguir';
        nuevaTransicion();
        map.easeTo({
          center: anim.pos,
          zoom: ZOOM_SEGUIR,
          pitch: cam.inclinado ? PITCH_SEGUIR : 0,
          bearing: 0,
          duration: 1000,
          essential: true
        });
        actualizarBotones();
      }

      function actualizarBotones() {
        btnTilt.classList.toggle('plano', !cam.inclinado);
        btnTilt.setAttribute('aria-pressed', String(cam.inclinado));
        btnYo.classList.toggle('activo', yoWatch !== null);
        const hayCadete = Boolean(anim.pos);
        const siguiendo = cam.modo === 'seguir';
        btnSeguir.innerHTML = hayCadete && !siguiendo ? ICONO_SEGUIR : ICONO_RECORRIDO;
        btnSeguir.classList.toggle('activo', siguiendo);
      }

      btnTilt.addEventListener('click', () => {
        navigator.vibrate?.(20);
        cam.inclinado = !cam.inclinado;
        try {
          localStorage.setItem(PREFS, JSON.stringify({ inclinado: cam.inclinado }));
        } catch {
          // sin almacenamiento
        }
        if (cam.modo === 'vista') encuadrar();
        else if (map) {
          nuevaTransicion();
          map.easeTo({
            pitch: cam.inclinado ? (cam.modo === 'seguir' ? PITCH_SEGUIR : PITCH_VISTA) : 0,
            duration: 700
          });
        }
        actualizarBotones();
      });

      btnYo.addEventListener('click', () => {
        navigator.vibrate?.(20);
        if (yoWatch !== null) {
          navigator.geolocation.clearWatch(yoWatch);
          yoWatch = null;
          yoMarker?.remove();
          yoMarker = null;
          yoPos = null;
          actualizarBotones();
          if (cam.modo === 'vista') encuadrar();
          return;
        }
        if (!('geolocation' in navigator) || !map) return;
        let primera = true;
        yoWatch = navigator.geolocation.watchPosition(
          (p) => {
            if (!map) return;
            yoPos = [p.coords.longitude, p.coords.latitude];
            if (!yoMarker) {
              const el = document.createElement('div');
              el.className = 'td-yo';
              el.setAttribute('aria-label', 'Tu ubicación');
              yoMarker = new maplibregl.Marker({ element: el }).setLngLat(yoPos).addTo(map);
            } else {
              yoMarker.setLngLat(yoPos);
            }
            if (primera) {
              primera = false;
              cam.modo = 'vista';
              encuadrar();
            }
          },
          () => {
            if (yoWatch !== null) navigator.geolocation.clearWatch(yoWatch);
            yoWatch = null;
            actualizarBotones();
          },
          { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
        );
        actualizarBotones();
      });

      btnSeguir.addEventListener('click', () => {
        navigator.vibrate?.(30);
        if (cam.modo === 'seguir' || !anim.pos) {
          cam.modo = 'vista';
          encuadrar();
          actualizarBotones();
        } else {
          seguir();
        }
      });

      actualizarBotones();

      map.on('pitch', () => modoPuck(puckEl, map));
      (['dragstart', 'rotatestart', 'pitchstart', 'zoomstart'] as const).forEach((ev) =>
        map!.on(ev, (e: any) => {
          if (!e.originalEvent || cam.modo === 'libre') return;
          cam.modo = 'libre';
          cam.transicion = 0;
          actualizarBotones();
        })
      );
      map.on('pitchend', (e: any) => {
        if (!e.originalEvent || !map) return;
        const incl = map.getPitch() > 15;
        if (incl === cam.inclinado) return;
        cam.inclinado = incl;
        try {
          localStorage.setItem(PREFS, JSON.stringify({ inclinado: incl }));
        } catch {
          // sin almacenamiento
        }
        actualizarBotones();
      });

      function paso(ahora: number) {
        if (!anim.desde || !anim.hasta) return;
        const t = Math.min(1, (ahora - anim.t0) / DURACION_DESLIZ_MS);
        const s = 1 - Math.pow(1 - t, 3);
        anim.pos = [
          anim.desde[0] + (anim.hasta[0] - anim.desde[0]) * s,
          anim.desde[1] + (anim.hasta[1] - anim.desde[1]) * s
        ];
        puckMarker?.setLngLat(anim.pos);
        if (cam.modo === 'seguir' && !cam.transicion) map?.jumpTo({ center: anim.pos });
        anim.frame = t < 1 ? requestAnimationFrame(paso) : 0;
      }

      function moverCadete(lat: number, lng: number, rumboGps: number | null = null) {
        if (!map) return;
        const nueva = coord(lat, lng);
        if (!nueva) return;
        if (!puckMarker) {
          const { raiz, puck } = crearPuckVehiculo(vehiculoTexto);
          puckEl = puck;
          modoPuck(puckEl, map);
          puckMarker = new maplibregl.Marker({
            element: raiz,
            rotationAlignment: 'map',
            pitchAlignment: 'map'
          })
            .setLngLat(nueva)
            .addTo(map);
          anim.pos = nueva;
          actualizarBotones();
          if (cam.modo === 'vista') encuadrar();
          else if (cam.modo === 'seguir') seguir();
          return;
        }
        const actual = anim.pos || nueva;
        const rumbo =
          Number.isFinite(Number(rumboGps)) && rumboGps !== null && Number(rumboGps) >= 0
            ? Number(rumboGps)
            : metrosEntre(actual, nueva) > 4
              ? rumboEntre(actual, nueva)
              : anim.rumbo;
        if (rumbo != null) {
          anim.rumbo = rumbo;
          puckMarker.setRotation(rumbo);
          rumboPuck(puckEl, rumbo);
          puckEl?.classList.remove('sin-rumbo');
        }
        anim.desde = actual;
        anim.hasta = nueva;
        anim.t0 = performance.now();
        if (!anim.frame) anim.frame = requestAnimationFrame(paso);
      }

      function setEstado(nuevo: EstadoPedido) {
        pinLocal?.pin.classList.toggle(
          'apagado',
          nuevo === 'en_camino_entrega' || nuevo === 'entregado' || nuevo === 'rendido'
        );
        pinCliente.pin.classList.toggle('apagado', nuevo === 'asignado');
        marcoEl?.style.setProperty(
          '--etapa-rgb',
          nuevo === 'en_camino_entrega' ? '230, 149, 0' : '0, 168, 107'
        );
        if (['entregado', 'rendido', 'cancelado'].includes(nuevo) && puckMarker) {
          cancelAnimationFrame(anim.frame);
          anim.frame = 0;
          puckMarker.remove();
          puckMarker = null;
          puckEl = null;
          anim.pos = null;
          if (cam.modo === 'seguir') cam.modo = 'vista';
          actualizarBotones();
        }
      }

      function setVehiculo(texto?: string | null) {
        vehiculoTexto = texto || '';
        cambiarVehiculoPuck(puckEl, vehiculoTexto);
      }

      const listo = map.loaded() ? Promise.resolve() : new Promise((r) => map!.once('load', r));
      void listo.then(() => {
        if (!map || disposed) return;
        ponerRuta(map, rutaCoords, COLOR_RUTA);
        encuadrar(false);
      });

      if (org) {
        void rutaOSRM({ lng: org[0], lat: org[1] }, { lng: dest[0], lat: dest[1] }).then(
          async (ruta) => {
            if (!ruta || disposed || !map) return;
            rutaCoords = ruta.coordinates;
            await listo;
            if (map?.getStyle()) ponerRuta(map, rutaCoords, COLOR_RUTA);
            if (cam.modo === 'vista') encuadrar();
          }
        );
      }

      setEstado(pedido.estado_pedido);
      if (cadetePos && !['entregado', 'rendido', 'cancelado'].includes(pedido.estado_pedido)) {
        moverCadete(cadetePos.lat, cadetePos.lng, cadetePos.heading ?? null);
      }

      ctrlApi = {
        moverCadete,
        setEstado,
        setVehiculo,
        actualizarResumen: sincronizarVista
      };

      const dibujoATiempo = await esperarMapaListo(map, ESPERA_MAPA_MS);
      if (disposed) return;
      mapaListo = dibujoATiempo;
      mapaFallo = !dibujoATiempo;
      sincronizarVista();
    })();

    return () => {
      disposed = true;
      ctrlApi = null;
      cancelAnimationFrame(anim.frame);
      if (yoWatch !== null) navigator.geolocation.clearWatch(yoWatch);
      resumen.destruir();
      try {
        map?.remove();
      } catch {
        // ya removido
      }
      map = null;
    };
  });
</script>

<div
  bind:this={marcoEl}
  aria-label="Mapa del recorrido"
  class={`relative isolate w-full ${heightClass} rounded-[24px] overflow-hidden border border-[#DED8D0] bg-[#F2F4F7]`}
></div>
