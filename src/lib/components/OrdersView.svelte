<script lang="ts">
  import {
    ArrowRight,
    Check,
    ChevronRight,
    ClipboardList,
    Clock,
    Flag,
    Map as MapIcon,
    MessageSquare,
    Package,
    RefreshCw,
    Search,
    Truck,
    XCircle
  } from 'lucide-svelte';
  import { supabase, urlFotoCadete, type CadeteInfo, type PedidoRow } from '$lib/services/supabase';
  import { ESTADOS_BUSQUEDA } from '$lib/services/busqueda';
  import {
    emojiPaquete,
    esPedidoEnCurso,
    estadoUI,
    formatearFechaPedido,
    formatearPesos,
    textoPaquete
  } from '$lib/services/sesion';
  import { claveCoords, direccionDeCoords, direccionEnCache } from '$lib/services/direcciones';
  import { cantidadMensajesChat } from '$lib/services/chatPedido';
  import FotoPerfil from './FotoPerfil.svelte';
  import QuickReclamoModal from './QuickReclamoModal.svelte';

  interface Props {
    orders: PedidoRow[];
    loading?: boolean;
    mobilePreview?: boolean;
    onRefresh: () => Promise<void> | void;
    onOpenOrderDetail: (pedido: PedidoRow) => void;
    onGoNewOrder: () => void;
    onOpenReclamoEnPerfil: (idReclamo: number) => void;
    onToast: (msg: string) => void;
  }

  let {
    orders,
    loading = false,
    mobilePreview = false,
    onRefresh,
    onOpenOrderDetail,
    onGoNewOrder,
    onOpenReclamoEnPerfil,
    onToast
  }: Props = $props();

  type FiltroHistorial = 'todos' | 'en_curso' | 'entregado' | 'cancelado';

  let statusFilter = $state<FiltroHistorial>('todos');
  let expandedOrderId = $state<number | null>(null);
  let listSectionEl = $state<HTMLElement | null>(null);
  let busqueda = $state('');
  let reclamoTarget = $state<PedidoRow | null>(null);

  // Caché reactiva de direcciones "lat,lng" -> título legible y cadetes id_cad -> info
  let direccionesResueltas = $state<Record<string, string>>({});
  let cadetesMap = $state<Record<number, CadeteInfo>>({});

  const pedidosEnCurso = $derived(orders.filter(esPedidoEnCurso));
  const latestNine = $derived(orders.slice(0, 9));
  const emptySlots = $derived(Math.max(0, 9 - latestNine.length));

  const resumen = $derived.by(() => {
    let enCurso = 0, entregados = 0, cancelados = 0;
    for (const o of orders) {
      const c = estadoUI(o).categoriaFiltro;
      if (c === 'entregado') entregados++;
      else if (c === 'cancelado') cancelados++;
      else enCurso++;
    }
    return { enCurso, entregados, cancelados };
  });

  const filteredOrders = $derived.by(() => {
    const base =
      statusFilter === 'todos'
        ? orders
        : orders.filter((o) => estadoUI(o).categoriaFiltro === statusFilter);
    const q = busqueda.trim().toLowerCase().replace(/^#/, '');
    if (!q) return base;
    return base.filter((o) => {
      const texto = [
        String(o.id_pedido),
        o.inform_pedido || '',
        textoPuntoPedido(o.latitud_org, o.longitud_org),
        textoPuntoPedido(o.latitud_dest, o.longitud_dest)
      ]
        .join(' ')
        .toLowerCase();
      return texto.includes(q);
    });
  });

  // Historial agrupado por día (Hoy, Ayer, 12 de diciembre…)
  const grupos = $derived.by(() => {
    const salida: { clave: string; titulo: string; pedidos: PedidoRow[]; total: number }[] = [];
    const hoy = new Date();
    const inicio = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    for (const o of filteredOrders) {
      const f = new Date(o.fecha_pedido);
      const valida = !Number.isNaN(f.getTime());
      const clave = valida ? String(inicio(f)) : 'sin-fecha';
      let g = salida.find((x) => x.clave === clave);
      if (!g) {
        let titulo = 'Sin fecha';
        if (valida) {
          const dias = Math.round((inicio(hoy) - inicio(f)) / 86400000);
          titulo =
            dias === 0
              ? 'Hoy'
              : dias === 1
                ? 'Ayer'
                : f.toLocaleDateString('es-AR', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    ...(f.getFullYear() !== hoy.getFullYear() ? { year: 'numeric' } : {})
                  });
        }
        g = { clave, titulo, pedidos: [], total: 0 };
        salida.push(g);
      }
      g.pedidos.push(o);
      if (estadoUI(o).categoriaFiltro === 'entregado') g.total += Number(o.coste_pedido) || 0;
    }
    return salida;
  });

  const gastoDelMes = $derived.by(() => {
    const ahora = new Date();
    const desde = new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime();
    return orders
      .filter(
        (o) =>
          estadoUI(o).categoriaFiltro === 'entregado' &&
          new Date(o.fecha_pedido).getTime() >= desde
      )
      .reduce((acc, o) => acc + (Number(o.coste_pedido) || 0), 0);
  });

  function horaPedido(iso: string | null | undefined): string {
    if (!iso) return '';
    const f = new Date(iso);
    return Number.isNaN(f.getTime())
      ? ''
      : f.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }

  // Resolver nombres de cadetes para todos los pedidos que tienen id_cadete
  $effect(() => {
    const ids = [
      ...new Set(
        orders
          .map((o) => (o.id_cadete ? Number(o.id_cadete) : null))
          .filter((id): id is number => id !== null && !cadetesMap[id])
      )
    ];
    if (ids.length === 0) return;

    void supabase
      .from('Cadetes')
      .select('id_cad, nombre_cad, alias_cad, vehiculo_cad, patente, telef_cad, foto_cad')
      .in('id_cad', ids)
      .then(({ data }) => {
        if (!data?.length) return;
        const next = { ...cadetesMap };
        for (const c of data as CadeteInfo[]) {
          next[Number(c.id_cad)] = c;
        }
        cadetesMap = next;
      });
  });

  // Resolver progresivamente las direcciones de origen y destino (usa caché local primero, Nominatim en cola después)
  $effect(() => {
    let cancelado = false;
    const puntos: { lat: number; lng: number; clave: string }[] = [];

    for (const p of orders) {
      for (const par of [
        { lat: Number(p.latitud_org), lng: Number(p.longitud_org) },
        { lat: Number(p.latitud_dest), lng: Number(p.longitud_dest) }
      ]) {
        if (!Number.isFinite(par.lat) || !Number.isFinite(par.lng) || !par.lat || !par.lng) {
          continue;
        }
        const clave = claveCoords(par);
        if (direccionesResueltas[clave]) continue;
        const mem = direccionEnCache(par);
        if (mem) {
          direccionesResueltas[clave] = mem.titulo;
          continue;
        }
        if (!puntos.some((x) => x.clave === clave)) {
          puntos.push({ ...par, clave });
        }
      }
    }

    if (puntos.length > 0) {
      (async () => {
        for (const pt of puntos) {
          if (cancelado) return;
          try {
            const d = await direccionDeCoords({ lat: pt.lat, lng: pt.lng });
            if (cancelado) return;
            direccionesResueltas = {
              ...direccionesResueltas,
              [pt.clave]: d?.titulo || 'Punto en el mapa'
            };
          } catch {
            if (cancelado) return;
            direccionesResueltas = {
              ...direccionesResueltas,
              [pt.clave]: 'Punto en el mapa'
            };
          }
        }
      })();
    }

    return () => {
      cancelado = true;
    };
  });

  function textoPuntoPedido(lat: number | null, lng: number | null): string {
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln) || !la || !ln) return 'Sin ubicación';
    return direccionesResueltas[claveCoords({ lat: la, lng: ln })] || 'Buscando dirección…';
  }

  function textoModalidad(pref?: string | null): string {
    if (pref === 'auto') return 'Auto';
    if (pref === 'moto') return 'Moto';
    if (pref === 'bicicleta') return 'Bicicleta';
    return 'Más cercano';
  }

  function textoCadeteDe(p: PedidoRow): string {
    if (!p.id_cadete) {
      return ESTADOS_BUSQUEDA.includes(p.estado_pedido) ? 'Buscando cadete' : 'Sin cadete asignado';
    }
    const c = cadetesMap[Number(p.id_cadete)];
    if (!c) return `Cadete #${p.id_cadete}`;
    const nom = c.nombre_cad || c.alias_cad || `Cadete #${c.id_cad}`;
    const pat = c.patente ? ` (${c.patente.trim().toUpperCase()})` : '';
    return `${nom}${pat}`;
  }

  function toggleRow(idPedido: number) {
    expandedOrderId = expandedOrderId === idPedido ? null : idPedido;
  }

  function scrollToAllOrders() {
    listSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function inspectOrderFromTruck(idPedido: number) {
    statusFilter = 'todos';
    busqueda = '';
    expandedOrderId = idPedido;
    requestAnimationFrame(() => {
      const el = document.getElementById(`order-row-${idPedido}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        scrollToAllOrders();
      }
    });
  }
</script>

<div class={mobilePreview ? 'w-full' : 'max-w-[920px] mx-auto'}>
  <div class="rounded-[32px] overflow-hidden border border-[#D8D1C8] bg-[#111317]">
    <!-- =====================================================================
         1. DARK HERO HEADER + MINIMALIST STYLIZED TRUCK (Pure SVG + CSS)
         ===================================================================== -->
    <section class="relative bg-[#111317] text-white px-5 sm:px-8 pt-7 pb-12 overflow-hidden">
      <!-- Lightweight geometric orange ribbon accent (no blur filters) -->
      <svg
        aria-hidden="true"
        viewBox="0 0 320 140"
        class="pointer-events-none absolute top-0 right-0 w-[220px] sm:w-[300px] h-auto opacity-95"
      >
        <path d="M120 0 L320 0 L320 118 C255 68 195 28 120 0 Z" fill="#CC4F1C" fill-opacity="0.2" />
        <path d="M175 0 L320 0 L320 72 C275 40 230 18 175 0 Z" fill="#CC4F1C" />
      </svg>

      <!-- Header Title Row -->
      <div class="relative z-10 flex flex-wrap items-center justify-between gap-4 mb-6">
        <div class="flex items-center gap-3.5 min-w-0">
          <div class="w-11 h-11 rounded-[15px] bg-[#1C2027] border border-[#F5925B]/35 flex items-center justify-center shrink-0">
            <ClipboardList class="w-5 h-5 text-[#F5925B]" />
          </div>
          <div class="min-w-0">
            <h1 class="text-[24px] sm:text-[28px] font-extrabold tracking-tight leading-none">
              Mis <span class="text-[#F5925B]">Pedidos</span>
            </h1>
            <p class="text-[12.5px] font-medium text-white/75 mt-1">
              {orders.length === 1 ? '1 envío registrado' : `${orders.length} envíos registrados`} · Pico Truncado
            </p>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onclick={() => void onRefresh()}
            title="Actualizar pedidos"
            aria-label="Actualizar pedidos"
            class="w-10 h-10 rounded-full bg-[#1C2027] border border-white/15 hover:border-[#F5925B] text-white flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw class={`w-4 h-4 ${loading ? 'animate-spin text-[#F5925B]' : ''}`} />
          </button>
          <button
            type="button"
            onclick={onGoNewOrder}
            class="inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[13px] font-bold transition-colors cursor-pointer shadow-[0_8px_20px_rgba(204,79,28,0.25)]"
          >
            + Pedir envío
          </button>
        </div>
      </div>

      <!-- STYLIZED MINIMALIST TRUCK SILHOUETTE -->
      <div class="relative z-10">
        <div class="flex items-end gap-1.5 sm:gap-2.5">
          <!-- Truck Cab -->
          <div class={`${mobilePreview ? 'w-[74px]' : 'w-[78px] sm:w-[138px]'} shrink-0 flex flex-col justify-end`}>
            <svg
              viewBox="0 0 140 138"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              class="w-full h-auto block"
              aria-hidden="true"
            >
              <path
                d="M134 18 H68 C48 18 35 28 28 45 L14 78 C11 84 10 90 10 97 V112 C10 116 13 119 17 119 H134 V18 Z"
                fill="#1D2129"
                stroke="#323845"
                stroke-width="2"
              />
              <path
                d="M66 28 H94 V61 H33 L42 42 C46 33 55 28 66 28 Z"
                fill="#0D1014"
                stroke="#3C4454"
                stroke-width="1.5"
              />
              <path
                d="M10 80 L48 68 H134 V100 H10 V80 Z"
                fill="#FFFFFF"
                fill-opacity="0.96"
              />
              <path
                d="M42 96 C62 84 86 78 134 78 V88 C94 88 68 94 48 106 L42 96 Z"
                fill="#CC4F1C"
              />
              <rect x="11" y="96" width="14" height="6" rx="3" fill="#F5925B" />
              <rect x="8" y="106" width="126" height="12" rx="4" fill="#15181F" stroke="#2D3340" stroke-width="1.5" />
              <text
                x="92"
                y="75"
                fill="#111317"
                font-size="11"
                font-weight="800"
                font-family="Plus Jakarta Sans, sans-serif"
              >
                TD
              </text>
              <circle cx="72" cy="118" r="19" fill="#0C0E12" stroke="#2D3340" stroke-width="2.5" />
              <circle cx="72" cy="118" r="10" fill="#232833" stroke="#525B6B" stroke-width="1.5" />
              <circle cx="72" cy="118" r="3.5" fill="#F5925B" />
            </svg>
          </div>

          <!-- Truck Cargo Box (Clean White Container with 3x3 Grid of Last 9 Orders) -->
          <div class="flex-1 min-w-0 flex flex-col">
            <div class="bg-white text-[#111317] rounded-[22px] border-2 border-[#2A2F3A] p-3.5 sm:p-4">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-6 h-6 rounded-lg bg-[#FDF2EA] border border-[#EBB897] flex items-center justify-center shrink-0">
                    <Package class="w-3.5 h-3.5 text-[#B33F11]" />
                  </span>
                  <span class="text-[13px] sm:text-[14px] font-extrabold tracking-tight text-[#111317] truncate">
                    Tus últimos 9 pedidos
                  </span>
                </div>

                <button
                  type="button"
                  onclick={scrollToAllOrders}
                  class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[11px] font-bold transition-colors cursor-pointer shrink-0"
                >
                  <span>Ver todos</span>
                  <ArrowRight class="w-3 h-3" />
                </button>
              </div>

              <!-- 3x3 Grid of Last 9 Orders + Empty Dashed Placeholders -->
              <div class="grid grid-cols-3 gap-2">
                {#each latestNine as item (item.id_pedido)}
                  {@const meta = estadoUI(item)}
                  {@const isSelected = expandedOrderId === item.id_pedido}
                  {@const dirDest = textoPuntoPedido(item.latitud_dest, item.longitud_dest)}
                  <button
                    type="button"
                    onclick={() => inspectOrderFromTruck(item.id_pedido)}
                    title={`#${item.id_pedido} · ${meta.texto} · ${dirDest}`}
                    class={`relative rounded-[14px] px-2 py-2.5 border text-center transition-colors cursor-pointer flex flex-col items-center justify-center gap-1 ${
                      isSelected
                        ? 'bg-[#FDF2EA] border-[#CC4F1C]'
                        : 'bg-[#F7F4F0] border-[#E4DDD4] hover:border-[#CC4F1C]/70 hover:bg-[#FDF8F4]'
                    }`}
                  >
                    <div class="relative w-8 h-8 rounded-xl bg-white border border-[#E4DDD4] flex items-center justify-center">
                      <Package class="w-4 h-4 text-[#B33F11]" />
                      <span
                        class={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center text-white ${meta.dotClass}`}
                      >
                        {#if meta.categoriaFiltro === 'entregado'}
                          <Check class="w-2.5 h-2.5 stroke-[3]" />
                        {:else if meta.categoriaFiltro === 'cancelado'}
                          <XCircle class="w-2.5 h-2.5 stroke-[2.5]" />
                        {:else if item.estado_pedido === 'en_camino_entrega'}
                          <Truck class="w-2.5 h-2.5 stroke-[2.5]" />
                        {:else}
                          <Clock class="w-2.5 h-2.5 stroke-[2.8]" />
                        {/if}
                      </span>
                    </div>

                    <span class="text-[10.5px] font-extrabold text-[#111317] tabular-nums leading-none tracking-tight">
                      #{item.id_pedido}
                    </span>
                    <span
                      class={`${
                        mobilePreview ? 'hidden' : 'hidden sm:inline-block'
                      } text-[9.5px] font-bold text-[#554F49] leading-none truncate max-w-full`}
                    >
                      {meta.texto}
                    </span>
                  </button>
                {/each}

                {#each Array.from({ length: emptySlots }) as _, idx (idx)}
                  <div
                    aria-hidden="true"
                    class="rounded-[14px] px-2 py-2.5 border border-dashed border-[#D8D1C8] bg-[#FAF8F5] flex flex-col items-center justify-center gap-1 select-none"
                  >
                    <div class="w-8 h-8 rounded-xl border border-dashed border-[#D8D1C8] bg-white/60 flex items-center justify-center">
                      <Package class="w-3.5 h-3.5 text-[#C5BDB3]" />
                    </div>
                    <span class="text-[10px] font-bold text-[#ABA298] leading-none">
                      Disponible
                    </span>
                    <span
                      class={`${
                        mobilePreview ? 'hidden' : 'hidden sm:inline-block'
                      } text-[9px] font-semibold text-[#BDB5AB] leading-none`}
                    >
                      Sin pedido
                    </span>
                  </div>
                {/each}
              </div>
            </div>

            <!-- Truck Chassis Rail + Rear Dual Wheels -->
            <div class="flex items-center justify-between px-4 sm:px-8 h-7 relative">
              <div class="absolute left-0 right-2 top-1 h-2 bg-[#232833] rounded-full"></div>
              <div class="w-10 h-1.5 bg-[#2F3645] rounded-full relative z-10 mt-1"></div>
              <div class="flex items-center gap-2 relative z-10 mt-1">
                <span class="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#0C0E12] border-2 border-[#343B4A] flex items-center justify-center">
                  <span class="w-3 h-3 rounded-full bg-[#232833] border border-[#F5925B]"></span>
                </span>
                <span class="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#0C0E12] border-2 border-[#343B4A] flex items-center justify-center">
                  <span class="w-3 h-3 rounded-full bg-[#232833] border border-[#F5925B]"></span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div class="mt-2 h-[2px] w-full bg-gradient-to-r from-transparent via-[#CC4F1C] to-transparent opacity-80"></div>
      </div>
    </section>

    <!-- =====================================================================
         2. LOWER LIGHT SHEET WITH ROUNDED TOP CORNERS (FULL ORDERS LIST)
         ===================================================================== -->
    <section
      bind:this={listSectionEl}
      class="-mt-5 relative z-20 rounded-t-[30px] bg-[#FAF8F5] px-4 sm:px-7 pt-6 pb-7 space-y-5"
    >

  <!-- PEDIDOS EN CURSO -->
  {#if pedidosEnCurso.length > 0}
    <section class="space-y-2.5">
      <h2 class="px-1 flex items-center gap-2 text-[11.5px] font-extrabold uppercase tracking-[0.14em] text-[#9A330B]">
        <span class="w-2 h-2 rounded-full bg-[#CC4F1C] animate-pulse"></span>
        En curso ({pedidosEnCurso.length})
      </h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {#each pedidosEnCurso as p (p.id_pedido)}
          {@const buscando = ESTADOS_BUSQUEDA.includes(p.estado_pedido)}
          {@const est = estadoUI(p)}
          <button
            type="button"
            onclick={() => onOpenOrderDetail(p)}
            class="group w-full text-left rounded-[22px] bg-white border border-[#DED8D0] hover:border-[#CC4F1C] shadow-[0_8px_24px_rgba(17,19,23,0.05)] transition-colors cursor-pointer overflow-hidden"
          >
            <div class={`h-1 ${buscando ? 'bg-[#F59E0B]' : 'bg-[#CC4F1C]'}`}></div>
            <div class="p-4">
              <div class="flex items-center justify-between gap-2">
                <span class={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${est.pillClass}`}>
                  <span class={`w-1.5 h-1.5 rounded-full ${est.dotClass}`}></span>
                  {est.texto}
                </span>
                <span class="text-[15px] font-extrabold text-[#111317] tabular-nums">{formatearPesos(p.coste_pedido)}</span>
              </div>
              <p class="mt-2 text-[14px] font-extrabold text-[#111317] truncate">
                {p.inform_pedido || `Envío #${p.id_pedido}`}
              </p>
              <p class="mt-0.5 text-[12px] font-medium text-[#4B4640] truncate">
                {textoPuntoPedido(p.latitud_org, p.longitud_org)} → {textoPuntoPedido(p.latitud_dest, p.longitud_dest)}
              </p>
              <div class="mt-3 pt-2.5 border-t border-[#EFEAE4] flex items-center justify-between text-[12px] font-bold">
                <span class="text-[#5E5851] tabular-nums">#{p.id_pedido} · {formatearFechaPedido(p.fecha_pedido)}</span>
                <span class={`inline-flex items-center gap-1 ${buscando ? 'text-[#B45309]' : 'text-[#CC4F1C]'}`}>
                  {buscando ? 'Ver búsqueda' : 'Seguir en vivo'}
                  <ArrowRight class="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                </span>
              </div>
            </div>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  <!-- HISTORIAL -->
  <div class="space-y-4">
    <div class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-[16px] font-extrabold text-[#111317] tracking-tight">Todos tus envíos</h2>
          <p class="text-[12px] font-medium text-[#554F49]">
            Mostrando {filteredOrders.length} de {orders.length} pedidos registrados
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          {#each [
            { id: 'todos', label: 'Todos' },
            { id: 'en_curso', label: 'En curso' },
            { id: 'entregado', label: 'Entregados' },
            { id: 'cancelado', label: 'Cancelados' }
          ] as filter (filter.id)}
            {@const active = statusFilter === filter.id}
            <button
              type="button"
              onclick={() => (statusFilter = filter.id as FiltroHistorial)}
              aria-pressed={active}
              class={`px-3 py-1.5 rounded-full text-[11.5px] font-bold border transition-colors cursor-pointer ${
                active
                  ? 'bg-[#111317] text-white border-[#111317]'
                  : 'bg-white text-[#4B4640] border-[#DCD5CC] hover:border-[#CC4F1C]'
              }`}
            >
              {filter.label}
            </button>
          {/each}
        </div>
      </div>

      <div class="flex items-center gap-2 h-10 px-3.5 rounded-full bg-white border border-[#DCD5CC] focus-within:border-[#CC4F1C] transition-colors">
        <Search class="w-4 h-4 text-[#5E5851] shrink-0" />
        <label for="buscar-pedido" class="sr-only">Buscar pedido</label>
        <input
          id="buscar-pedido"
          type="search"
          bind:value={busqueda}
          placeholder="Buscar por número, descripción o dirección"
          class="flex-1 min-w-0 h-full bg-transparent text-[13px] font-medium text-[#111317] placeholder:text-[#666058] focus:outline-none"
        />
      </div>
    </div>

    {#if loading && orders.length === 0}
      <ul class="divide-y divide-[#EFEAE4]">
        {#each [1, 2, 3] as sk (sk)}
          <li class="px-4 sm:px-5 py-4 animate-pulse flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-[#EFEAE4] shrink-0"></div>
            <div class="flex-1 space-y-2">
              <div class="h-3.5 w-2/3 bg-[#EFEAE4] rounded"></div>
              <div class="h-3 w-1/2 bg-[#EFEAE4] rounded"></div>
            </div>
            <div class="h-4 w-16 bg-[#EFEAE4] rounded"></div>
          </li>
        {/each}
      </ul>
    {:else if filteredOrders.length === 0}
      <div class="px-6 py-12 text-center space-y-2">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] flex items-center justify-center">
          <Package class="w-5 h-5 text-[#9A330B]" />
        </div>
        <p class="text-[15px] font-extrabold text-[#111317]">
          {orders.length === 0 ? 'Todavía no hiciste pedidos' : 'No hay pedidos que coincidan'}
        </p>
        <p class="text-[12.5px] font-medium text-[#5E5851]">
          {orders.length === 0
            ? 'Cuando pidas un envío vas a ver su recorrido, chat y comprobante acá.'
            : 'Probá con otro filtro o borrá la búsqueda.'}
        </p>
      </div>
    {:else}
      {#each grupos as grupo (grupo.clave)}
        <div class="px-4 sm:px-5 py-2 bg-[#FAF8F5] border-b border-[#EFEAE4] flex items-center justify-between">
          <span class="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#5E5851] first-letter:uppercase">{grupo.titulo}</span>
          {#if grupo.total > 0}
            <span class="text-[11px] font-bold text-[#5E5851] tabular-nums">{formatearPesos(grupo.total)}</span>
          {/if}
        </div>
        <ul class="divide-y divide-[#EFEAE4] border-b border-[#EFEAE4] last:border-b-0">
          {#each grupo.pedidos as order (order.id_pedido)}
            {@const meta = estadoUI(order)}
            {@const expanded = expandedOrderId === order.id_pedido}
            {@const cantChat = cantidadMensajesChat(order.Chat_pedido)}
            {@const dirOrg = textoPuntoPedido(order.latitud_org, order.longitud_org)}
            {@const dirDest = textoPuntoPedido(order.latitud_dest, order.longitud_dest)}
            {@const paqTexto = textoPaquete(order.tipo_paquete)}
            <li id={`order-row-${order.id_pedido}`} class={expanded ? 'bg-[#FFFCFA]' : ''}>
              <button
                type="button"
                onclick={() => toggleRow(order.id_pedido)}
                aria-expanded={expanded}
                class="w-full px-4 sm:px-5 py-3.5 text-left hover:bg-[#FAF8F5] transition-colors cursor-pointer flex items-center gap-3"
              >
                <span class="relative w-10 h-10 rounded-xl bg-[#F7F4F0] border border-[#E4DDD4] flex items-center justify-center shrink-0">
                  {#if meta.categoriaFiltro === 'entregado'}
                    <Check class="w-4 h-4 text-[#16A34A] stroke-[2.6]" />
                  {:else if meta.categoriaFiltro === 'cancelado'}
                    <XCircle class="w-4 h-4 text-[#DC2626]" />
                  {:else}
                    <Clock class="w-4 h-4 text-[#CC4F1C]" />
                  {/if}
                </span>

                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline justify-between gap-3">
                    <span class="text-[14px] font-extrabold text-[#111317] truncate">
                      {order.inform_pedido || `Envío #${order.id_pedido}`}
                    </span>
                    <span class="text-[14.5px] font-extrabold text-[#111317] tabular-nums shrink-0">
                      {formatearPesos(order.coste_pedido)}
                    </span>
                  </span>
                  <span class="mt-0.5 block text-[12px] font-medium text-[#4B4640] truncate">
                    {dirOrg} → {dirDest}
                  </span>
                  <span class="mt-1.5 flex items-center gap-2 text-[11.5px] font-semibold text-[#5E5851]">
                    <span class={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${meta.pillClass}`}>
                      {meta.texto}
                    </span>
                    <span class="tabular-nums">#{order.id_pedido} · {horaPedido(order.fecha_pedido)}</span>
                    {#if cantChat > 0}
                      <span class="inline-flex items-center gap-1 text-[#9A330B]" title="Mensajes en el chat del pedido">
                        <MessageSquare class="w-3 h-3" />{cantChat}
                      </span>
                    {/if}
                  </span>
                </span>

                <ChevronRight
                  class={`w-4 h-4 text-[#8A847C] shrink-0 transition-transform duration-150 ${expanded ? 'rotate-90 text-[#B33F11]' : ''}`}
                />
              </button>

                {#if expanded}
                  <div class="px-4 pb-4 pt-3 border-t border-[#EFEAE4] bg-[#FCF9F6] space-y-3 text-[12.5px]">
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <span class="block text-[10px] font-bold uppercase tracking-wider text-[#5E5851]">
                          Retiro → Entrega
                        </span>
                        <p class="font-bold text-[#111317] mt-0.5 break-words">
                          {dirOrg} → {dirDest}
                        </p>
                      </div>

                      <div>
                        <span class="block text-[10px] font-bold uppercase tracking-wider text-[#5E5851]">
                          Paquete, modalidad y cadete
                        </span>
                        <p class="font-bold text-[#111317] mt-0.5">
                          {paqTexto || 'Paquete'} · {textoModalidad(order.preferencia_vehiculo)} · {textoCadeteDe(order)}
                          {#if order.id_cadete && cadetesMap[Number(order.id_cadete)]?.foto_cad}
                            <span class="relative inline-block w-6 h-6 rounded-full align-middle ml-1">
                              <FotoPerfil src={urlFotoCadete(cadetesMap[Number(order.id_cadete)].foto_cad)} />
                            </span>
                          {/if}
                        </p>
                      </div>

                      <div class="sm:text-right">
                        <span class="block text-[10px] font-bold uppercase tracking-wider text-[#5E5851]">
                          Monto total del envío
                        </span>
                        <p class="text-[16px] font-extrabold text-[#111317] tabular-nums mt-0.5">
                          {formatearPesos(order.coste_pedido)}
                        </p>
                        {#if Number(order.recargo_vehiculo) > 0}
                          <p class="text-[11px] font-semibold text-[#5E5851] mt-0.5">
                            Incluye +{formatearPesos(Number(order.recargo_vehiculo))} por {order.vehiculo_asignado || 'vehículo'}
                          </p>
                        {/if}
                      </div>
                    </div>

                    {#if order.inform_pedido}
                      <div class="pt-2 border-t border-[#EAE4DC] text-[12px] font-medium text-[#4B4640]">
                        <span class="font-bold text-[#9A330B]">Detalle / Indicaciones:</span> {order.inform_pedido}
                      </div>
                    {/if}

                    {#if order.estado_pedido === 'cancelado' && order.motivo_cancelacion}
                      <div class="rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 text-[12px] font-semibold text-[#B91C1C]">
                        Motivo de cancelación: {order.motivo_cancelacion}
                      </div>
                    {/if}

                    <!-- Botones directos al detalle completo con mapa + chat y reclamo (igual que abrir pedido_activo.html) -->
                    <div class="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#EAE4DC]">
                      <button
                        type="button"
                        onclick={() => (reclamoTarget = order)}
                        class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white border border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2] text-[12px] font-bold transition-colors cursor-pointer"
                      >
                        <Flag class="w-3.5 h-3.5" />
                        Tuve un problema
                      </button>

                      <button
                        type="button"
                        onclick={() => onOpenOrderDetail(order)}
                        class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#111317] hover:bg-[#CC4F1C] text-white text-[12px] font-bold transition-colors cursor-pointer"
                      >
                        <MapIcon class="w-3.5 h-3.5 text-[#F5925B]" />
                        <span>
                          {esPedidoEnCurso(order)
                            ? 'Abrir seguimiento en vivo'
                            : cantChat > 0
                              ? `Ver mapa y chat (${cantChat})`
                              : 'Ver detalle y mapa del recorrido'}
                        </span>
                        <ArrowRight class="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                {/if}
            </li>
          {/each}
        </ul>
      {/each}
    {/if}
    </div>

    <!-- Minimalist Dark Footer Banner -->
    <div class="mt-6 rounded-[22px] bg-[#111317] text-white px-5 py-4 flex items-center justify-between gap-4 relative overflow-hidden">
      <div class="flex items-center gap-3.5 relative z-10">
        <div class="w-10 h-10 rounded-[13px] bg-[#1C2027] border border-[#F5925B]/35 flex items-center justify-center shrink-0">
          <Package class="w-5 h-5 text-[#F5925B]" />
        </div>
        <p class="text-[15px] sm:text-[16px] font-extrabold tracking-tight leading-snug">
          Seguimos llevando lo que <span class="text-[#F5925B]">necesitás</span>
        </p>
      </div>

      <button
        type="button"
        onclick={onGoNewOrder}
        class="relative z-10 shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[12px] font-bold transition-colors cursor-pointer"
      >
        <span>Pedir envío</span>
        <ArrowRight class="w-3.5 h-3.5" />
      </button>
    </div>
  </section>
  </div>
</div>

<!-- Modal para reclamo directo desde cualquier pedido del historial -->
<QuickReclamoModal
  open={Boolean(reclamoTarget)}
  pedido={reclamoTarget}
  onClose={() => (reclamoTarget = null)}
  onToast={onToast}
  onCreated={(idReclamo) => {
    reclamoTarget = null;
    onOpenReclamoEnPerfil(idReclamo);
  }}
/>
