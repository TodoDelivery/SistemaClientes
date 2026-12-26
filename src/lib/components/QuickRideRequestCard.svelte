<script lang="ts">
  import { fade, scale, slide } from 'svelte/transition';
  import {
    ArrowRight,
    ArrowUpDown,
    Bike,
    Briefcase,
    Car,
    Home,
    LocateFixed,
    Map as MapIcon,
    MessageSquareText,
    RotateCcw,
    Search,
    Sparkles,
    Star,
    AlertTriangle,
    Clock,
    MapPin,
    Plus,
    X
  } from 'lucide-svelte';
  import {
    supabase,
    type ClienteSesion,
    type DatosCotiz,
    type PedidoRow,
    type PreferenciaVehiculo,
    type TipoFavorita,
    type UbicacionFavorita
  } from '$lib/services/supabase';
  import {
    MAX_FAVORITAS,
    TIPOS_FAVORITA,
    estadoUI,
    formatearPesos,
    modificarFavoritas,
    nuevaFavorita
  } from '$lib/services/sesion';
  import {
    buscarDirecciones,
    buscarEnMapa,
    claveCoords,
    direccionDeCoords,
    direccionEnCache,
    distanciaMetros,
    precargarIndice,
    recordarDireccion,
    sugerirDirecciones,
    type DireccionTexto,
    type ResultadoDireccion
  } from '$lib/services/direcciones';
  import {
    calcularCotizacionEnvio,
    esSimulacionNocturna,
    recargoDeVehiculo
  } from '$lib/services/cotizacion';
  import RoutePickerMap from './RoutePickerMap.svelte';
  import LogoTD from './LogoTD.svelte';
  import { cadetesEnVivo, type ResumenFlotaViva } from '$lib/services/cadetesEnVivo.svelte';

  export type RideVehicleType = PreferenciaVehiculo;

  export interface PuntoElegido {
    lat: number;
    lng: number;
    direccion: DireccionTexto | 'cargando' | null;
  }

  interface Props {
    cliente: ClienteSesion;
    datosCotiz: DatosCotiz;
    fleet: ResumenFlotaViva;
    activeOrders: PedidoRow[];
    /** Todos los pedidos del cliente (también los terminados): el resumen sigue al pedido aunque se cancele */
    orders: PedidoRow[];
    origin: PuntoElegido | null;
    destination: PuntoElegido | null;
    vehicleType: PreferenciaVehiculo;
    onChangeOrigin: (p: PuntoElegido | null) => void;
    onChangeDestination: (p: PuntoElegido | null) => void;
    onChangeVehicleType: (v: PreferenciaVehiculo) => void;
    onFavoritasUpdated: (favs: UbicacionFavorita[]) => void;
    onOrderCreated: (pedido: PedidoRow, launchCoords: { x: number; y: number }) => void;
    onOpenActiveOrder: (idPedido: number) => void;
    onToast: (msg: string) => void;
  }

  let {
    cliente,
    datosCotiz,
    fleet,
    activeOrders,
    orders,
    origin,
    destination,
    vehicleType,
    onChangeOrigin,
    onChangeDestination,
    onChangeVehicleType,
    onFavoritasUpdated,
    onOrderCreated,
    onOpenActiveOrder,
    onToast
  }: Props = $props();

  const RADIO_FAVORITA_M = 40;

  // Como el demo: al pedir, el formulario se vacía y se pliega en un resumen del pedido recién hecho
  let pedidoCreado = $state<{ pedido: PedidoRow; recorrido: string; distKm: number; etaMin: number } | null>(null);
  const pedidoCreadoVivo = $derived(
    pedidoCreado
      ? (orders.find((o) => o.id_pedido === pedidoCreado!.pedido.id_pedido) ??
        activeOrders.find((o) => o.id_pedido === pedidoCreado!.pedido.id_pedido) ??
        pedidoCreado.pedido)
      : null
  );
  const pedidosEnCursoLista = $derived(
    pedidoCreado ? activeOrders.filter((o) => o.id_pedido !== pedidoCreado!.pedido.id_pedido) : activeOrders
  );

  function activeVehicleLabelDe(v: string | null | undefined): string {
    return v === 'auto' ? 'Auto' : v === 'moto' ? 'Moto' : v === 'bicicleta' ? 'Bicicleta' : 'Más cercano';
  }

  function nombrePunto(p: PuntoElegido | null): string {
    const d = p?.direccion;
    return d && d !== 'cargando' ? d.titulo : 'Punto en el mapa';
  }

  let activePoint = $state<'origen' | 'destino'>('origen');
  let originText = $state('');
  let destText = $state('');
  const activeSearchText = $derived(activePoint === 'origen' ? originText : destText);
  let searching = $state(false);
  let searchResults = $state<ResultadoDireccion[]>([]);
  let searchEmptyMsg = $state('');
  let showResults = $state(false);
  let searchToken = 0;
  let suggestTimer: ReturnType<typeof setTimeout> | null = null;
  let origenBoxEl = $state<HTMLDivElement | null>(null);
  let destinoBoxEl = $state<HTMLDivElement | null>(null);

  function handleWindowPointerDown(e: PointerEvent) {
    if (!showResults) return;
    const target = e.target as Node | null;
    if (!target) return;
    const activeBox = activePoint === 'origen' ? origenBoxEl : destinoBoxEl;
    if (activeBox && !activeBox.contains(target)) {
      showResults = false;
    }
  }

  // Tarjeta dinámica (como el demo): el mapa aparece al tocar "Marcar en el mapa" o solo al tener los dos
  // puntos; si el cliente lo oculta con los dos puntos marcados, queda oculto hasta que cambie el recorrido.
  let mapOpen = $state(false);
  let mapOcultadoManual = $state(false);
  let pickerRef = $state<ReturnType<typeof RoutePickerMap> | null>(null);
  let gpsLoading = $state<'origen' | 'destino' | null>(null);

  let informPedido = $state('');
  let creandoPedido = $state(false);

  // Save-to-favorites inline modal
  let favModalTarget = $state<'origen' | 'destino' | null>(null);
  let favModalTipo = $state<TipoFavorita>('casa');
  let favModalNombre = $state('');
  let favModalSaving = $state(false);
  let favModalError = $state('');

  const timersDir: Record<'origen' | 'destino', ReturnType<typeof setTimeout> | null> = {
    origen: null,
    destino: null
  };

  $effect(() => {
    precargarIndice();
  });

  const bothSelected = $derived(
    Boolean(
      origin &&
        destination &&
        distanciaMetros(origin, destination) > 15
    )
  );

  const chipCadetes = $derived.by(() => {
    if (!cadetesEnVivo.sincronizado) return 'Buscando cadetes…';
    const n = cadetesEnVivo.cadetes.length;
    if (n === 0) return 'Sin cadetes activos';
    return n === 1 ? '1 cadete activo' : `${n} cadetes activos`;
  });

  const mapVisible = $derived(mapOpen || (bothSelected && !mapOcultadoManual));

  // Al completarse el recorrido, el mapa vuelve a aparecer solo
  let tuvoAmbos = false;
  $effect(() => {
    const ambos = bothSelected;
    if (ambos && !tuvoAmbos) mapOcultadoManual = false;
    tuvoAmbos = ambos;
  });

  function alternarMapa() {
    if (mapVisible) {
      mapOpen = false;
      mapOcultadoManual = true;
    } else {
      mapOpen = true;
      mapOcultadoManual = false;
    }
  }

  const sameLocationWarning = $derived(
    Boolean(origin && destination && distanciaMetros(origin, destination) <= 15)
  );

  const cotizacion = $derived(
    calcularCotizacionEnvio(origin, destination, datosCotiz, vehicleType)
  );

  const simularNocturno = $derived(esSimulacionNocturna());

  function vehiculoDisponible(id: PreferenciaVehiculo): boolean {
    if (id === 'cercano') return fleet.total > 0;
    return fleet[id] > 0;
  }

  // Si se desconecta el último cadete del tipo elegido, volver a 'cercano' automáticamente
  $effect(() => {
    if (vehicleType !== 'cercano' && !vehiculoDisponible(vehicleType)) {
      onChangeVehicleType('cercano');
    }
  });

  const VEHICLE_OPTIONS = $derived([
    {
      id: 'cercano' as const,
      label: 'Más cercano',
      subtitle: 'Asignación rápida',
      disponibles: fleet.total,
      recargo: 0,
      variable:
        (datosCotiz.recargo_auto || 0) > 0 ||
        (datosCotiz.recargo_moto || 0) > 0 ||
        (datosCotiz.recargo_bicicleta || 0) > 0
    },
    {
      id: 'auto' as const,
      label: 'Auto',
      subtitle: 'Paquetes grandes · Clima',
      disponibles: fleet.auto,
      recargo: recargoDeVehiculo(datosCotiz, 'auto'),
      variable: false
    },
    {
      id: 'moto' as const,
      label: 'Moto',
      subtitle: 'Ágil · Envíos rápidos',
      disponibles: fleet.moto,
      recargo: recargoDeVehiculo(datosCotiz, 'moto'),
      variable: false
    },
    {
      id: 'bicicleta' as const,
      label: 'Bicicleta',
      subtitle: 'Eco · Tramo urbano',
      disponibles: fleet.bicicleta,
      recargo: recargoDeVehiculo(datosCotiz, 'bicicleta'),
      variable: false
    }
  ]);

  const activeVehicleLabel = $derived(
    VEHICLE_OPTIONS.find((o) => o.id === vehicleType)?.label ?? 'Más cercano'
  );

  function textoDePunto(p: PuntoElegido | null, pregunta: string) {
    if (!p) {
      return { titulo: pregunta, zona: 'Buscá la dirección, usá una favorita o marcala en el mapa' };
    }
    const coordsTxt = `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
    if (p.direccion === 'cargando') return { titulo: 'Buscando la dirección…', zona: coordsTxt };
    if (p.direccion) return { titulo: p.direccion.titulo, zona: p.direccion.zona || coordsTxt };
    return { titulo: 'Punto marcado en el mapa', zona: coordsTxt };
  }

  function favoritaCercana(p: { lat: number; lng: number } | null): UbicacionFavorita | null {
    if (!p) return null;
    return cliente.favoritas.find((f) => distanciaMetros(p, f) <= RADIO_FAVORITA_M) || null;
  }

  function fijarPunto(
    objetivo: 'origen' | 'destino',
    coords: { lat: number; lng: number },
    {
      via,
      direccionConocida = null
    }: { via: 'mapa' | 'arrastre' | 'busqueda' | 'gps'; direccionConocida?: DireccionTexto | null }
  ) {
    const lat = Number(coords.lat);
    const lng = Number(coords.lng);
    if (direccionConocida) recordarDireccion({ lat, lng }, direccionConocida);
    const enCache = direccionConocida ?? direccionEnCache({ lat, lng });

    const nuevo: PuntoElegido = {
      lat,
      lng,
      direccion: enCache !== undefined ? enCache : 'cargando'
    };

    if (objetivo === 'origen') {
      onChangeOrigin(nuevo);
      originText = enCache ? enCache.titulo : 'Buscando la dirección…';
    } else {
      onChangeDestination(nuevo);
      destText = enCache ? enCache.titulo : 'Buscando la dirección…';
    }

    if (timersDir[objetivo]) clearTimeout(timersDir[objetivo]!);

    if (enCache === undefined) {
      const clave = claveCoords({ lat, lng });
      timersDir[objetivo] = setTimeout(async () => {
        let encontrada: DireccionTexto | null = null;
        try {
          encontrada = await direccionDeCoords({ lat, lng });
        } catch {
          // queda como marcado en mapa
        }
        const actual = objetivo === 'origen' ? origin : destination;
        if (actual && claveCoords(actual) === clave) {
          const actualizado: PuntoElegido = { lat, lng, direccion: encontrada };
          if (objetivo === 'origen') {
            onChangeOrigin(actualizado);
            originText = encontrada?.titulo || 'Punto marcado en el mapa';
          } else {
            onChangeDestination(actualizado);
            destText = encontrada?.titulo || 'Punto marcado en el mapa';
          }
        }
      }, 500);
    }

    if (objetivo === 'origen' && via !== 'arrastre' && !destination) {
      activePoint = 'destino';
    }

    if (via === 'busqueda' || via === 'gps') {
      setTimeout(() => pickerRef?.encuadrar(), 80);
    }
  }

  function handlePointInput(punto: 'origen' | 'destino', val: string) {
    activePoint = punto;
    if (punto === 'origen') originText = val;
    else destText = val;

    if (suggestTimer) clearTimeout(suggestTimer);
    if (!val.trim()) {
      searchToken++;
      showResults = false;
      searchResults = [];
      return;
    }
    suggestTimer = setTimeout(async () => {
      const q = val.trim();
      if (q.length < 2) return;
      const token = ++searchToken;
      const sugs = await sugerirDirecciones(q);
      if (token !== searchToken || activePoint !== punto) return;
      searchResults = sugs;
      if (sugs.length > 0) {
        searchEmptyMsg = '';
        showResults = true;
      } else if (q.length >= 3) {
        searchEmptyMsg = 'Buscando coincidencias…';
        showResults = true;
        try {
          const limites = pickerRef?.obtenerLimitesBusqueda() ?? null;
          const res = await buscarDirecciones(q, limites);
          if (token !== searchToken || activePoint !== punto) return;
          searchResults = res;
          searchEmptyMsg = res.length
            ? ''
            : 'No encontramos esa dirección. Probá con calle y número, o marcala en el mapa.';
        } catch {
          if (token === searchToken) {
            searchEmptyMsg = 'No pudimos buscar la dirección. Probá de nuevo o tocá el mapa.';
          }
        }
      }
    }, 150);
  }

  async function handleFullSearch(enTodoElMapa = false) {
    if (suggestTimer) clearTimeout(suggestTimer);
    const q = activeSearchText.trim();
    if (q.length < 3) {
      onToast('Escribí la calle y el número, o el nombre del lugar.');
      return;
    }
    const punto = activePoint;
    const token = ++searchToken;
    searching = true;
    searchResults = [];
    searchEmptyMsg = 'Buscando dirección...';
    showResults = true;

    try {
      const limites = pickerRef?.obtenerLimitesBusqueda() ?? null;
      const res = enTodoElMapa
        ? await buscarEnMapa(q, limites)
        : await buscarDirecciones(q, limites);
      if (token !== searchToken || activePoint !== punto) return;
      searchResults = res;
      searchEmptyMsg = res.length
        ? ''
        : 'No encontramos esa dirección. Probá con calle y número, o marcala en el mapa.';
    } catch {
      if (token === searchToken) {
        searchEmptyMsg = 'No pudimos buscar la dirección. Probá de nuevo o tocá el mapa.';
      }
    } finally {
      searching = false;
    }
  }

  function selectResult(r: ResultadoDireccion) {
    showResults = false;
    fijarPunto(activePoint, { lat: r.lat, lng: r.lng }, { via: 'busqueda', direccionConocida: r.direccion });
    if (r.precision === 'aproximada' || r.precision === 'calle') {
      onToast('Ubicación aproximada: revisá el pin en el mapa y arrastralo si hace falta.');
    }
  }

  function usarFavorita(fav: UbicacionFavorita) {
    showResults = false;
    const zona = [fav.direccion, fav.zona].filter(Boolean).join(', ');
    fijarPunto(
      activePoint,
      { lat: fav.lat, lng: fav.lng },
      { via: 'busqueda', direccionConocida: { titulo: fav.nombre, zona } }
    );
  }

  function usarMiUbicacion(punto: 'origen' | 'destino') {
    if (!('geolocation' in navigator)) {
      onToast('Tu navegador no permite obtener la ubicación GPS.');
      return;
    }
    gpsLoading = punto;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gpsLoading = null;
        fijarPunto(
          punto,
          { lat: pos.coords.latitude, lng: pos.coords.longitude },
          { via: 'gps' }
        );
      },
      (err) => {
        gpsLoading = null;
        onToast(
          err.code === 1
            ? 'Permití el acceso a tu ubicación en el navegador para usar GPS.'
            : 'No pudimos obtener tu ubicación. Tocá "Marcar en el mapa".'
        );
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  }

  function swapLocations() {
    const prevOrg = origin;
    const prevOrgTxt = originText;
    onChangeOrigin(destination);
    onChangeDestination(prevOrg);
    originText = destText;
    destText = prevOrgTxt;
    setTimeout(() => pickerRef?.encuadrar(), 60);
  }

  function clearAll() {
    onChangeOrigin(null);
    onChangeDestination(null);
    originText = '';
    destText = '';
    showResults = false;
    informPedido = '';
    activePoint = 'origen';
    mapOpen = false;
    mapOcultadoManual = false;
  }

  function abrirGuardarFavorita(punto: 'origen' | 'destino') {
    const p = punto === 'origen' ? origin : destination;
    if (!p) return;
    const existente = favoritaCercana(p);
    if (existente) {
      onToast(`Ya está en tus favoritas como "${existente.nombre}"`);
      return;
    }
    if (cliente.favoritas.length >= MAX_FAVORITAS) {
      onToast(`Podés guardar hasta ${MAX_FAVORITAS} favoritas. Administralas desde Perfil.`);
      return;
    }
    const sugerido =
      (['casa', 'trabajo'] as TipoFavorita[]).find(
        (t) => !cliente.favoritas.some((f) => f.tipo === t)
      ) || 'otro';
    favModalTarget = punto;
    favModalTipo = sugerido;
    favModalNombre = TIPOS_FAVORITA[sugerido].nombrePorDefecto;
    favModalError = '';
  }

  async function confirmarGuardarFavorita() {
    if (!favModalTarget || favModalSaving) return;
    const p = favModalTarget === 'origen' ? origin : destination;
    if (!p) return;
    const limpio = favModalNombre.trim();
    if (!limpio) {
      favModalError = 'Poné un nombre para reconocerla.';
      return;
    }
    favModalSaving = true;
    favModalError = '';
    try {
      const dir = p.direccion && p.direccion !== 'cargando' ? p.direccion : null;
      const nueva = nuevaFavorita({
        tipo: favModalTipo,
        nombre: limpio,
        direccion: dir?.titulo || '',
        zona: dir?.zona || '',
        lat: p.lat,
        lng: p.lng
      });
      const lista = await modificarFavoritas(cliente.id_cliente, (prev) => [...prev, nueva]);
      onFavoritasUpdated(lista);
      favModalTarget = null;
      onToast('Ubicación guardada en tus favoritas.');
    } catch (err: any) {
      favModalError = err?.paraUsuario ? err.message : 'No pudimos guardar la ubicación.';
    } finally {
      favModalSaving = false;
    }
  }

  async function handleSubmitOrder(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const launchCoords = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };

    if (creandoPedido) return;
    if (!origin || !destination) {
      activePoint = !origin ? 'origen' : 'destino';
      onToast(`Falta ubicar ${!origin ? 'el retiro' : 'la entrega'}.`);
      return;
    }
    if (sameLocationWarning) {
      onToast('El punto de retiro y el de entrega deben ser distintos.');
      return;
    }
    if (vehicleType !== 'cercano' && !vehiculoDisponible(vehicleType)) {
      onToast(`Ya no hay cadetes conectados con ${activeVehicleLabel}. Elegí otra opción.`);
      onChangeVehicleType('cercano');
      return;
    }

    creandoPedido = true;
    try {
      const {
        data: { session }
      } = await supabase.auth.getSession();
      if (!session?.user) {
        onToast('Tu sesión venció. Volvé a ingresar.');
        return;
      }

      const cot = calcularCotizacionEnvio(origin, destination, datosCotiz, vehicleType);
      if (!cot) return;

      const informFinal = informPedido.trim();

      const payloadBase = {
        id_cliente: cliente.id_cliente,
        coste_pedido: cot.total,
        inform_pedido: informFinal,
        // La UI nueva solo pide una descripción; tipo_paquete va fijo porque lo leen el dashboard,
        // la app de cadetes y los avisos push
        tipo_paquete: 'Paquete',
        estado_pedido: 'pendiente' as const,
        id_cadete: null,
        latitud_org: origin.lat,
        longitud_org: origin.lng,
        latitud_dest: destination.lat,
        longitud_dest: destination.lng,
        fecha_pedido: new Date().toISOString()
      };

      // El servidor recalcula coste_base, recargo_vehiculo y coste_pedido (trigger pedidos_validar_y_cotizar_alta)
      // y rechaza el alta si ya no queda ningún cadete conectado con el vehículo elegido
      const insertRes = await supabase
        .from('Pedidos')
        .insert({
          ...payloadBase,
          preferencia_vehiculo: vehicleType
        })
        .select()
        .single();

      if (insertRes.error) throw insertRes.error;

      const creado = insertRes.data as PedidoRow;

      // Plegar el formulario en el resumen y dejarlo vacío para el próximo pedido
      pedidoCreado = {
        pedido: creado,
        recorrido: `${nombrePunto(origin)} → ${nombrePunto(destination)}`,
        distKm: cot.distKm,
        etaMin: cot.etaMinutos
      };
      clearAll();

      onOrderCreated(creado, launchCoords);
    } catch (err: any) {
      console.error('Error al crear pedido:', err);
      onToast(`No pudimos crear el pedido: ${err?.message || 'error de conexión'}`);
    } finally {
      creandoPedido = false;
    }
  }

  const textoOrigen = $derived(textoDePunto(origin, '¿Dónde retiramos?'));
  const textoDestino = $derived(textoDePunto(destination, '¿Dónde entregamos?'));
  const hintMapa = $derived(
    activePoint === 'origen'
      ? origin
        ? 'Tocá el mapa o arrastrá el pin amarillo para mover el retiro'
        : 'Tocá el mapa para ubicar el retiro'
      : destination
        ? 'Tocá el mapa o arrastrá el pin verde para mover la entrega'
        : 'Tocá el mapa para ubicar la entrega'
  );
</script>

<svelte:window onpointerdown={handleWindowPointerDown} />

{#snippet listaSugerencias()}
  <ul
    ontouchstart={(e) => e.stopPropagation()}
    ontouchmove={(e) => e.stopPropagation()}
    class="absolute z-50 left-0 right-0 top-full mt-1.5 max-h-[min(15rem,38dvh)] overflow-y-auto overscroll-contain rounded-2xl bg-white border border-[#D8D1C8] shadow-[0_18px_40px_rgba(17,19,23,0.16)] divide-y divide-[#EFEAE4]"
  >
    {#if searchResults.length === 0}
      <li class="px-4 py-3 text-[13px] font-medium text-[#5E5851]">
        {searchEmptyMsg}
      </li>
    {:else}
      {#each searchResults as r, idx (idx)}
        <li>
          <button
            type="button"
            onclick={() => selectResult(r)}
            class="w-full text-left px-4 py-3 hover:bg-[#FDF5F0] transition-colors cursor-pointer"
          >
            <span class="block text-[13.5px] font-bold text-[#111317] truncate">
              {r.direccion.titulo}
            </span>
            <span class="block text-[11.5px] font-medium text-[#5E5851] truncate">
              {[r.detalle, r.direccion.zona].filter(Boolean).join(' · ')}
            </span>
          </button>
        </li>
      {/each}
      {#if activeSearchText.trim().length >= 3 && searchResults[0]?.fuente === 'indice'}
        <li>
          <button
            type="button"
            onclick={() => void handleFullSearch(true)}
            class="w-full text-left px-4 py-2.5 text-[12px] font-bold text-[#9A330B] hover:bg-[#FDF2EA] transition-colors cursor-pointer"
          >
            ¿No es ninguna? Buscar "{activeSearchText.trim()}" en todo el mapa
          </button>
        </li>
      {/if}
    {/if}
  </ul>
{/snippet}

<div class="space-y-4">
  <!-- BANNER DE PEDIDOS EN CURSO (soporta 1 o múltiples pedidos activos sin bloquear pedir otro) -->
  {#if pedidosEnCursoLista.length > 0}
    <div
      transition:slide={{ duration: 240 }}
      class="rounded-[28px] bg-[#111317] text-white p-4 sm:p-5 border border-white/12 shadow-[0_16px_42px_rgba(17,19,23,0.22)] space-y-3"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="inline-flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#F5925B]">
          <span class="w-2 h-2 rounded-full bg-[#CC4F1C] animate-ping"></span>
          {pedidosEnCursoLista.length === 1
            ? '1 pedido en curso'
            : `${pedidosEnCursoLista.length} pedidos en curso simultáneos`}
        </span>
        <span class="text-[11.5px] font-medium text-white/65">
          Podés pedir otro envío abajo
        </span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {#each pedidosEnCursoLista as ord (ord.id_pedido)}
          {@const est = estadoUI(ord)}
          <button
            type="button"
            onclick={() => onOpenActiveOrder(ord.id_pedido)}
            class="w-full rounded-[20px] bg-white/[0.07] hover:bg-white/[0.12] border border-white/12 p-3.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer group"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-[13px] font-extrabold text-white tabular-nums">
                  #{ord.id_pedido}
                </span>
                <span class="text-[11px] font-bold text-[#FBB086] truncate">
                  {est.texto}
                </span>
              </div>
              <p class="text-[12.5px] font-medium text-white/80 truncate mt-0.5">
                {ord.inform_pedido || 'Envío en curso'} · {formatearPesos(ord.coste_pedido)}
              </p>
            </div>
            <span class="w-8 h-8 rounded-full bg-[#CC4F1C] group-hover:translate-x-0.5 text-white flex items-center justify-center shrink-0 transition-transform">
              <ArrowRight class="w-4 h-4" />
            </span>
          </button>
        {/each}
      </div>
    </div>
  {/if}

  <!-- TARJETA PRINCIPAL DE SOLICITUD DE ENVÍO -->
  <section
    class={`rounded-[34px] transition-colors duration-300 ${
      pedidoCreadoVivo
        ? 'overflow-hidden bg-[#111317] text-white border border-white/12 shadow-[0_20px_50px_rgba(17,19,23,0.26)]'
        : 'bg-white text-[#111317] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.07)]'
    }`}
  >
  {#if pedidoCreado && pedidoCreadoVivo}
    {@const est = estadoUI(pedidoCreadoVivo)}
    {@const terminado = est.categoriaFiltro !== 'en_curso'}
    {@const cancelado = est.categoriaFiltro === 'cancelado'}
    {@const buscando = !terminado && !pedidoCreadoVivo.id_cadete}
    <!-- RESUMEN COMPACTO DEL PEDIDO RECIÉN HECHO (como el demo) -->
    <div data-pedido-creado transition:slide={{ duration: 340 }} class="relative p-6 sm:p-7 overflow-hidden">
      <div class="absolute -right-14 -top-14 w-56 h-56 rounded-full bg-[#CC4F1C]/22 blur-3xl pointer-events-none"></div>

      <div class="relative z-10 space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div
            class={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-[11.5px] font-bold ${
              cancelado
                ? 'bg-[#DC2626]/18 border-[#F87171]/40 text-[#FECACA]'
                : terminado
                  ? 'bg-[#16A34A]/20 border-[#4ADE80]/40 text-[#BBF7D0]'
                  : 'bg-[#CC4F1C]/22 border-[#F5925B]/35 text-[#FFD2B8]'
            }`}
          >
            {#if cancelado}
              <X class="w-3.5 h-3.5" />
              <span>{est.texto === 'Sin cadete' ? 'Sin cadete disponible' : 'Pedido cancelado'}</span>
            {:else if terminado}
              <span class="w-2 h-2 rounded-full bg-[#4ADE80]"></span>
              <span>Pedido entregado</span>
            {:else if buscando}
              <span class="w-3 h-3 rounded-full border-2 border-[#F5925B]/35 border-t-[#F5925B] animate-spin"></span>
              <span>Buscando cadete cercano…</span>
            {:else}
              <span class="w-2 h-2 rounded-full bg-[#F5925B] animate-pulse"></span>
              <span>{est.texto}</span>
            {/if}
          </div>
          {#if !terminado}
            <span class="inline-flex items-center gap-1.5 text-[12px] font-bold text-white/85 bg-white/10 px-3 py-1.5 rounded-full tabular-nums">
              <Clock class="w-3.5 h-3.5 text-[#F5925B]" />
              ~{pedidoCreado.etaMin} min de viaje
            </span>
          {/if}
        </div>

        {#if cancelado && pedidoCreadoVivo.motivo_cancelacion}
          <p class="-mt-2 text-[12.5px] font-medium text-white/70">{pedidoCreadoVivo.motivo_cancelacion}</p>
        {/if}

        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div class="space-y-2 min-w-0">
            <p class="text-[11px] font-bold uppercase tracking-[0.14em] text-white/65">
              Pedido #{pedidoCreadoVivo.id_pedido} · {activeVehicleLabelDe(pedidoCreadoVivo.preferencia_vehiculo)}
            </p>
            <h2 class="text-[19px] sm:text-[22px] font-extrabold tracking-tight text-white leading-snug truncate">
              {pedidoCreado.recorrido}
            </h2>
            <div class="flex flex-wrap items-center gap-3 text-[12.5px] font-semibold text-white/80 tabular-nums">
              <span class="inline-flex items-center gap-1.5">
                <MapPin class="w-3.5 h-3.5 text-[#F5925B]" />
                {pedidoCreado.distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km
              </span>
              <span class="text-white/35">·</span>
              <span class="text-white font-extrabold">{formatearPesos(pedidoCreadoVivo.coste_pedido)}</span>
            </div>
          </div>

          <button
            type="button"
            onclick={() => onOpenActiveOrder(pedidoCreadoVivo.id_pedido)}
            class="inline-flex items-center justify-center gap-3 pl-5 pr-3.5 py-3 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] hover:from-[#B33F11] hover:to-[#9A330B] text-white text-[14px] font-bold shadow-[0_10px_26px_rgba(204,79,28,0.38)] hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer shrink-0 group"
          >
            <span>{terminado ? 'Ver detalle' : 'Seguimiento'}</span>
            <span class="w-8 h-8 rounded-full bg-white/18 group-hover:translate-x-0.5 transition-transform flex items-center justify-center">
              <ArrowRight class="w-4 h-4" />
            </span>
          </button>
        </div>

        {#if !terminado}
          <div class="w-full h-1.5 bg-white/14 rounded-full overflow-hidden">
            <div
              class={`h-full bg-gradient-to-r from-[#CC4F1C] to-[#F5925B] rounded-full transition-all duration-700 ${
                buscando ? 'w-1/3 animate-pulse' : 'animate-ride-progress'
              }`}
            ></div>
          </div>
        {/if}

        <button
          type="button"
          onclick={() => (pedidoCreado = null)}
          class="w-full inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 text-[13px] font-bold text-white transition-colors cursor-pointer"
        >
          <Plus class="w-4 h-4 text-[#F5925B]" />
          Pedir otro envío
        </button>
      </div>
    </div>
  {:else}
  <div transition:slide={{ duration: 320 }}>
    <!-- Top Header Strip -->
    <div class="px-6 pt-6 pb-4 flex items-center justify-between gap-3 border-b border-[#ECE6DF]">
      <div class="flex items-center gap-3">
        <LogoTD class="w-10 h-10 rounded-[14px]" />
        <div>
          <span class="block text-[10.5px] font-bold uppercase tracking-[0.15em] text-[#9A330B]">
            PEDIDO RÁPIDO · PICO TRUNCADO
          </span>
          <h2 class="text-[20px] sm:text-[22px] font-extrabold tracking-tight text-[#111317] leading-tight">
            ¿A dónde vamos hoy?
          </h2>
        </div>
      </div>

      {#if origin || destination || informPedido}
        <button
          type="button"
          onclick={clearAll}
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[12px] font-semibold text-[#3D3833] hover:text-[#111317] hover:border-[#CC4F1C] transition-colors cursor-pointer"
        >
          <RotateCcw class="w-3.5 h-3.5" />
          Limpiar
        </button>
      {/if}
    </div>

    <div class="p-6 space-y-5">
      <!-- CHIPS DE UBICACIONES FAVORITAS -->
      {#if cliente.favoritas.length > 0}
        <div class="space-y-1.5">
          <p class="text-[11px] font-bold uppercase tracking-wider text-[#554F49]">
            Usar favorita para {activePoint === 'origen' ? 'el retiro' : 'la entrega'}
          </p>
          <div class="flex gap-2 overflow-x-auto sin-scrollbar pb-1">
            {#each cliente.favoritas as fav (fav.id)}
              <button
                type="button"
                onclick={() => usarFavorita(fav)}
                class="shrink-0 max-w-[190px] h-9 px-3.5 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] hover:border-[#CC4F1C] hover:bg-[#FDF2EA] text-[12.5px] font-bold text-[#111317] flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {#if fav.tipo === 'casa'}
                  <Home class="w-3.5 h-3.5 text-[#CC4F1C] shrink-0" />
                {:else if fav.tipo === 'trabajo'}
                  <Briefcase class="w-3.5 h-3.5 text-[#CC4F1C] shrink-0" />
                {:else}
                  <MapPin class="w-3.5 h-3.5 text-[#CC4F1C] shrink-0" />
                {/if}
                <span class="truncate">{fav.nombre}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- 2. SELECTORES DE RETIRO Y ENTREGA EDITABLES CON INDICADOR VERTICAL, GPS Y FAVORITA -->
      <div class="relative">
        <div class="bg-[#F7F4F0] rounded-[24px] p-4 border border-[#DCD5CC]">
          <div class="flex items-center gap-3.5">
            <div class="flex flex-col items-center gap-1 py-1 shrink-0" aria-hidden="true">
              <span class="w-2.5 h-2.5 rounded-full bg-[#111317]"></span>
              <span class="w-0.5 h-10 bg-gradient-to-b from-[#111317]/45 to-[#CC4F1C] rounded-full"></span>
              <span class="w-2.5 h-2.5 rounded-full border-2 border-[#CC4F1C] bg-white"></span>
            </div>

            <div class="flex-1 min-w-0 space-y-3">
              <!-- Fila Retiro (Input editable) -->
              <div class="flex items-center gap-1.5">
                <div
                  bind:this={origenBoxEl}
                  class={`relative flex-1 min-w-0 px-3 py-2 rounded-2xl border transition-all ${
                    activePoint === 'origen'
                      ? 'bg-white border-[#CC4F1C] ring-2 ring-[#CC4F1C]/20 shadow-2xs'
                      : 'bg-white/60 border-transparent hover:bg-white'
                  }`}
                >
                  <label
                    for="input-origen"
                    class="block text-[10.5px] font-bold uppercase tracking-wider text-[#554F49]"
                  >
                    Punto de retiro
                  </label>
                  <input
                    id="input-origen"
                    type="text"
                    autocomplete="off"
                    value={originText}
                    onfocus={() => {
                      if (activePoint !== 'origen') {
                        showResults = false;
                        searchResults = [];
                        searchToken++;
                      }
                      activePoint = 'origen';
                      if (!originText.trim()) showResults = false;
                    }}
                    oninput={(e) => handlePointInput('origen', e.currentTarget.value)}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleFullSearch(false);
                      } else if (e.key === 'Escape') {
                        showResults = false;
                      }
                    }}
                    placeholder="¿Dónde retiramos?"
                    class="w-full bg-transparent text-[14.5px] font-semibold text-[#111317] placeholder:text-[#5E5851] focus:outline-none mt-0.5"
                  />
                  {#if showResults && activePoint === 'origen'}
                    {@render listaSugerencias()}
                  {/if}
                </div>

                {#if origin}
                  {@const favOrg = favoritaCercana(origin)}
                  <button
                    type="button"
                    onclick={() => abrirGuardarFavorita('origen')}
                    title={favOrg ? `En favoritas: ${favOrg.nombre}` : 'Guardar retiro en favoritas'}
                    class="w-9 h-9 rounded-xl bg-white border border-[#DCD5CC] flex items-center justify-center shrink-0 hover:border-[#CC4F1C] cursor-pointer"
                  >
                    <Star class={`w-4 h-4 ${favOrg ? 'text-[#F59E0B] fill-[#F59E0B]' : 'text-[#5E5851]'}`} />
                  </button>
                {/if}

                <button
                  type="button"
                  disabled={gpsLoading === 'origen'}
                  onclick={() => usarMiUbicacion('origen')}
                  title="Usar mi ubicación actual para retiro"
                  class="w-9 h-9 rounded-xl bg-white border border-[#DCD5CC] text-[#CC4F1C] flex items-center justify-center shrink-0 hover:bg-[#FDF2EA] hover:border-[#CC4F1C] cursor-pointer disabled:opacity-50"
                >
                  <LocateFixed class={`w-4 h-4 ${gpsLoading === 'origen' ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div class="h-px bg-[#DDD6CD]"></div>

              <!-- Fila Entrega (Input editable) -->
              <div class="flex items-center gap-1.5">
                <div
                  bind:this={destinoBoxEl}
                  class={`relative flex-1 min-w-0 px-3 py-2 rounded-2xl border transition-all ${
                    activePoint === 'destino'
                      ? 'bg-white border-[#CC4F1C] ring-2 ring-[#CC4F1C]/20 shadow-2xs'
                      : 'bg-white/60 border-transparent hover:bg-white'
                  }`}
                >
                  <label
                    for="input-destino"
                    class="block text-[10.5px] font-bold uppercase tracking-wider text-[#554F49]"
                  >
                    Destino de entrega
                  </label>
                  <input
                    id="input-destino"
                    type="text"
                    autocomplete="off"
                    value={destText}
                    onfocus={() => {
                      if (activePoint !== 'destino') {
                        showResults = false;
                        searchResults = [];
                        searchToken++;
                      }
                      activePoint = 'destino';
                      if (!destText.trim()) showResults = false;
                    }}
                    oninput={(e) => handlePointInput('destino', e.currentTarget.value)}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleFullSearch(false);
                      } else if (e.key === 'Escape') {
                        showResults = false;
                      }
                    }}
                    placeholder="¿Dónde entregamos?"
                    class="w-full bg-transparent text-[14.5px] font-semibold text-[#111317] placeholder:text-[#5E5851] focus:outline-none mt-0.5"
                  />
                  {#if showResults && activePoint === 'destino'}
                    {@render listaSugerencias()}
                  {/if}
                </div>

                {#if destination}
                  {@const favDest = favoritaCercana(destination)}
                  <button
                    type="button"
                    onclick={() => abrirGuardarFavorita('destino')}
                    title={favDest ? `En favoritas: ${favDest.nombre}` : 'Guardar entrega en favoritas'}
                    class="w-9 h-9 rounded-xl bg-white border border-[#DCD5CC] flex items-center justify-center shrink-0 hover:border-[#CC4F1C] cursor-pointer"
                  >
                    <Star class={`w-4 h-4 ${favDest ? 'text-[#F59E0B] fill-[#F59E0B]' : 'text-[#5E5851]'}`} />
                  </button>
                {/if}

                <button
                  type="button"
                  disabled={gpsLoading === 'destino'}
                  onclick={() => usarMiUbicacion('destino')}
                  title="Usar mi ubicación actual para entrega"
                  class="w-9 h-9 rounded-xl bg-white border border-[#DCD5CC] text-[#CC4F1C] flex items-center justify-center shrink-0 hover:bg-[#FDF2EA] hover:border-[#CC4F1C] cursor-pointer disabled:opacity-50"
                >
                  <LocateFixed class={`w-4 h-4 ${gpsLoading === 'destino' ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={!origin && !destination}
              onclick={swapLocations}
              title="Invertir retiro y entrega"
              class="w-9 h-9 rounded-full bg-white border border-[#D4CCC2] flex items-center justify-center text-[#111317] hover:bg-[#CC4F1C] hover:border-[#CC4F1C] hover:text-white transition-colors shrink-0 disabled:opacity-45 cursor-pointer shadow-2xs"
            >
              <ArrowUpDown class="w-4 h-4" />
            </button>
          </div>

          <div class="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onclick={alternarMapa}
              aria-expanded={mapVisible}
              class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#DCD5CC] hover:border-[#CC4F1C] text-[12px] font-bold text-[#111317] transition-colors cursor-pointer"
            >
              <MapIcon class="w-3.5 h-3.5 text-[#CC4F1C]" />
              <span>{mapVisible ? 'Ocultar mapa' : bothSelected ? 'Ver el recorrido' : 'Marcar en el mapa'}</span>
            </button>
            {#if !mapVisible && cotizacion}
              <span class="text-[12px] font-extrabold text-[#3D3833] tabular-nums">
                {cotizacion.distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km · ~{cotizacion.etaMinutos} min
              </span>
            {/if}
          </div>
        </div>
      </div>

      <!-- MAPA (aparece al tocar "Marcar en el mapa" o al tener los dos puntos, como el demo) -->
      {#if mapVisible}
        <div transition:slide={{ duration: 360 }} class="space-y-2.5">
          <div class="flex items-center justify-between gap-2 px-1">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-2 h-2 rounded-full bg-[#CC4F1C] animate-pulse shrink-0"></span>
              <span class="text-[11px] font-bold uppercase tracking-[0.12em] text-[#9A330B] truncate">
                {bothSelected ? 'Vista previa del recorrido' : 'Marcá en el mapa'}
              </span>
            </div>
            {#if cotizacion}
              <span class="text-[12px] font-bold text-[#3D3833] tabular-nums shrink-0">
                {cotizacion.distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km
                <span class="text-[#B8AEA3]">·</span> ~{cotizacion.etaMinutos} min
              </span>
            {/if}
          </div>
          <RoutePickerMap
            bind:this={pickerRef}
            mode="route"
            {activePoint}
            origin={origin ? { lat: origin.lat, lng: origin.lng } : null}
            destination={destination ? { lat: destination.lat, lng: destination.lng } : null}
            hintText={hintMapa}
            cadetes={cadetesEnVivo.cadetes}
            {chipCadetes}
            heightClass="h-[250px] sm:h-[290px]"
            onPickPoint={(punto, coords, via) => {
              if (punto === 'origen' || punto === 'destino') {
                fijarPunto(punto, coords, { via });
              }
            }}
          />
        </div>
      {/if}


      {#if sameLocationWarning}
        <p
          transition:slide={{ duration: 180 }}
          class="text-[12.5px] font-semibold text-[#9A330B] bg-[#FDF2EA] border border-[#EBB897] rounded-2xl px-4 py-2.5"
        >
          El retiro y la entrega están en el mismo punto. Elegí dos ubicaciones distintas.
        </p>
      {/if}

      <!-- Vehículo, descripción y tarifa: recién con los dos puntos marcados (como el demo) -->
      {#if bothSelected}
        <div transition:slide={{ duration: 320 }} class="space-y-5">
      <!-- 3. SELECTOR DE TIPO DE VEHÍCULO (con disponibilidad en vivo y recargos del Motor 2.0) -->
      <div>
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-[14.5px] font-bold text-[#111317]">Elegí el tipo de vehículo</h3>
          <span class="text-[12px] font-bold text-[#9A330B] bg-[#FDF2EA] border border-[#F2CBB2] px-2.5 py-0.5 rounded-full">
            {activeVehicleLabel}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {#each VEHICLE_OPTIONS as option (option.id)}
            {@const active = vehicleType === option.id}
            {@const disabled = option.id !== 'cercano' && option.disponibles === 0}
            <button
              type="button"
              {disabled}
              onclick={() => !disabled && onChangeVehicleType(option.id)}
              class={`group relative rounded-[20px] p-3.5 text-left transition-all border flex flex-col justify-between min-h-[114px] ${
                disabled
                  ? 'bg-[#F4F1EC] border-[#E5DFD7] opacity-55 cursor-not-allowed'
                  : active
                    ? 'bg-[#FDF2EA] border-[#CC4F1C] ring-2 ring-[#CC4F1C]/15 shadow-xs cursor-pointer'
                    : 'bg-white border-[#DDD6CD] hover:border-[#CC4F1C]/60 hover:bg-[#FCF9F6] cursor-pointer'
              }`}
            >
              <div class="flex items-center justify-between gap-2 mb-2.5">
                <div
                  class={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                    active && !disabled
                      ? 'bg-[#111317] text-[#F5925B]'
                      : disabled
                        ? 'bg-[#F4F0EB] text-[#111317]'
                        : 'bg-[#F4F0EB] text-[#111317] group-hover:bg-[#FDF2EA] group-hover:text-[#9A330B]'
                  }`}
                >
                  {#if option.id === 'cercano'}
                    <Sparkles class="w-4 h-4" />
                  {:else if option.id === 'auto'}
                    <Car class="w-4 h-4" />
                  {:else if option.id === 'moto'}
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="w-4 h-4"
                    >
                      <circle cx="5.5" cy="17.5" r="3" />
                      <circle cx="18.5" cy="17.5" r="3" />
                      <path d="M15 6h3l2 5-3 3h-5l-2-4H6" />
                      <path d="M12 14l2-4" />
                    </svg>
                  {:else}
                    <Bike class="w-4 h-4" />
                  {/if}
                </div>

                <span
                  class={`text-[10.5px] font-bold px-2 py-0.5 rounded-full tabular-nums ${
                    disabled
                      ? 'bg-[#E5DFD7] text-[#5E5851]'
                      : active
                        ? 'bg-[#CC4F1C]/15 text-[#9A330B]'
                        : 'bg-[#F2EDE7] text-[#4B4640]'
                  }`}
                >
                  {#if disabled}
                    Sin unidades
                  {:else if option.variable}
                    Según unidad
                  {:else if option.recargo > 0}
                    +{formatearPesos(option.recargo)}
                  {:else}
                    Base
                  {/if}
                </span>
              </div>

              <div>
                <p class="text-[13.5px] font-bold text-[#111317] leading-snug">
                  {option.label}
                </p>
                <p class="text-[11px] font-medium text-[#554F49] leading-tight mt-0.5">
                  {disabled ? 'No hay conectados ahora' : option.subtitle}
                </p>
              </div>
            </button>
          {/each}
        </div>

        {#if vehicleType === 'cercano' && ((datosCotiz.recargo_auto || 0) > 0 || (datosCotiz.recargo_moto || 0) > 0 || (datosCotiz.recargo_bicicleta || 0) > 0)}
          <div class="mt-2.5 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-3.5 py-2.5 flex items-start gap-2 text-[12px] font-semibold text-[#92400E]">
            <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" />
            <span>
              Con <strong>Más cercano</strong>, el recargo por vehículo se suma según la unidad que te asigne el sistema y verás el total final apenas se asigne tu cadete.
            </span>
          </div>
        {/if}
      </div>

      <!-- 4. DESCRIPCIÓN DEL PEDIDO (lo único que se pide: va a inform_pedido) -->
      <div>
        <div class="flex items-center justify-between mb-2">
          <label
            for="delivery-notes"
            class="inline-flex items-center gap-1.5 text-[14px] font-bold text-[#111317]"
          >
            <MessageSquareText class="w-4 h-4 text-[#B33F11]" />
            Indicaciones para el conductor / delivery
          </label>
          <span class="text-[11px] font-semibold uppercase tracking-wider text-[#5E5851]">
            Opcional
          </span>
        </div>
        <textarea
          id="delivery-notes"
          rows="2"
          maxlength="300"
          bind:value={informPedido}
          placeholder="Qué llevamos y cualquier indicación. Ej: Pedido #42 de Rotisería El Sur · Casa portón negro, tocar timbre"
          class="w-full rounded-[20px] bg-[#F7F4F0] border border-[#DCD5CC] px-4 py-3 text-[13.5px] font-medium text-[#111317] placeholder:text-[#666058] focus:outline-none focus:border-[#CC4F1C] focus:bg-white focus:ring-2 focus:ring-[#CC4F1C]/15 transition-all resize-none"
        ></textarea>
      </div>

      <!-- 5. MONTO FINAL Y BOTÓN REALIZAR PEDIDO -->
      <div class="pt-4 border-t border-[#EAE4DC] space-y-3">
        {#if simularNocturno}
          <p class="text-xs font-mono font-bold text-[#B45309]">DEV: tarifa nocturna simulada (?simular_nocturno=1)</p>
        {/if}

        <div class="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wider text-[#554F49]">
              Tarifa {cotizacion?.recargoDependeDeAsignacion ? 'base' : 'estimada'} · {activeVehicleLabel}
            </p>
            {#if cotizacion && bothSelected}
              <div class="flex items-baseline gap-1.5 mt-0.5">
                <span class="text-[28px] font-extrabold tracking-tight text-[#111317] tabular-nums">
                  {formatearPesos(cotizacion.total)}
                </span>
                <span class="text-xs font-semibold text-[#554F49]">
                  {cotizacion.recargoDependeDeAsignacion ? '+ recargo unidad' : '· Monto final'}
                </span>
              </div>
            {:else}
              <div class="flex items-baseline gap-1.5 mt-0.5">
                <span class="text-[22px] font-extrabold tracking-tight text-[#111317] tabular-nums">
                  Desde {formatearPesos(datosCotiz.bajada_band)}
                </span>
                <span class="text-xs font-semibold text-[#554F49]">· elegí retiro y entrega</span>
              </div>
            {/if}
          </div>

          <button
            type="button"
            disabled={!bothSelected || creandoPedido}
            onclick={(e) => void handleSubmitOrder(e)}
            class="px-8 py-3.5 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] text-white text-[14.5px] font-bold shadow-[0_10px_24px_rgba(179,63,17,0.28)] hover:from-[#B33F11] hover:to-[#9A330B] hover:scale-[1.02] active:scale-[0.97] transition-all cursor-pointer disabled:bg-none disabled:bg-[#E4DFD8] disabled:text-[#5E5851] disabled:shadow-none disabled:hover:scale-100 disabled:cursor-not-allowed"
          >
            {creandoPedido ? 'Creando pedido...' : 'Pedir Ahora'}
          </button>
        </div>
      </div>
        </div>
      {/if}
    </div>
  </div>
  {/if}
  </section>
</div>

<!-- MODAL RÁPIDO PARA GUARDAR PUNTO EN FAVORITAS -->
{#if favModalTarget}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => (favModalTarget = null)}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.95, duration: 170 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[400px] bg-white rounded-[30px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <div class="flex items-center justify-between">
        <h3 class="text-[18px] font-extrabold text-[#111317]">Guardar en favoritas</h3>
        <button
          type="button"
          onclick={() => (favModalTarget = null)}
          class="w-8 h-8 rounded-full bg-[#F7F4F0] flex items-center justify-center text-[#111317] cursor-pointer"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="grid grid-cols-3 gap-2">
        {#each Object.entries(TIPOS_FAVORITA) as [clave, t] (clave)}
          {@const act = favModalTipo === clave}
          <button
            type="button"
            onclick={() => {
              const prevDefault = TIPOS_FAVORITA[favModalTipo].nombrePorDefecto;
              favModalTipo = clave as TipoFavorita;
              if (!favModalNombre.trim() || favModalNombre === prevDefault) {
                favModalNombre = t.nombrePorDefecto;
              }
            }}
            class={`h-10 rounded-xl border text-[12.5px] font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
              act
                ? 'bg-[#FDF2EA] border-[#CC4F1C] text-[#9A330B]'
                : 'bg-[#F7F4F0] border-[#DCD5CC] text-[#4B4640]'
            }`}
          >
            {#if clave === 'casa'}
              <Home class="w-3.5 h-3.5 shrink-0" />
            {:else if clave === 'trabajo'}
              <Briefcase class="w-3.5 h-3.5 shrink-0" />
            {:else}
              <MapPin class="w-3.5 h-3.5 shrink-0" />
            {/if}
            <span>{t.texto}</span>
          </button>
        {/each}
      </div>

      <div>
        <label for="fav-modal-name" class="block text-[12.5px] font-bold text-[#111317] mb-1">
          Nombre de la ubicación
        </label>
        <input
          id="fav-modal-name"
          type="text"
          maxlength="40"
          bind:value={favModalNombre}
          placeholder="Ej: Casa, Trabajo, Lo de mamá"
          class="w-full h-11 px-3.5 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] font-semibold text-[#111317] focus:outline-none focus:border-[#CC4F1C] focus:bg-white"
        />
      </div>

      {#if favModalError}
        <p class="text-xs font-bold text-[#B91C1C]">{favModalError}</p>
      {/if}

      <div class="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          onclick={() => (favModalTarget = null)}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[13px] font-bold text-[#3D3833] cursor-pointer"
        >
          Cancelar
        </button>
        <button
          type="button"
          disabled={favModalSaving}
          onclick={() => void confirmarGuardarFavorita()}
          class="h-11 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50"
        >
          {favModalSaving ? 'Guardando...' : 'Guardar'}
        </button>
      </div>
    </div>
  </div>
{/if}
