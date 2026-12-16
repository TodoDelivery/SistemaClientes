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
  import { supabase, type CadeteInfo, type PedidoRow } from '$lib/services/supabase';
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
      .select('id_cad, nombre_cad, alias_cad, vehiculo_cad, patente, telef_cad')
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
</script>

<div class={`${mobilePreview ? 'w-full' : 'max-w-[940px] mx-auto'} space-y-4`}>
  <!-- ENCABEZADO -->
  <header class="rounded-[28px] bg-white border border-[#DED8D0] shadow-[0_12px_34px_rgba(17,19,23,0.05)] p-5 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div class="flex items-center gap-3.5 min-w-0">
        <div class="w-11 h-11 rounded-[15px] bg-[#111317] flex items-center justify-center shrink-0">
          <ClipboardList class="w-5 h-5 text-[#F5925B]" />
        </div>
        <div class="min-w-0">
          <h1 class="text-[22px] sm:text-[24px] font-extrabold tracking-tight text-[#111317] leading-none">
            Mis pedidos
          </h1>
          <p class="text-[12.5px] font-medium text-[#5E5851] mt-1">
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
          class="w-10 h-10 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] hover:border-[#CC4F1C] text-[#111317] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw class={`w-4 h-4 ${loading ? 'animate-spin text-[#CC4F1C]' : ''}`} />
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

    <!-- Indicadores -->
    <dl class="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
      <div class="rounded-2xl bg-[#FDF2EA] border border-[#F2CBB2] px-3.5 py-3">
        <dt class="text-[10.5px] font-bold uppercase tracking-wider text-[#9A330B]">En curso</dt>
        <dd class="mt-1 text-[22px] font-extrabold text-[#111317] tabular-nums leading-none">{resumen.enCurso}</dd>
      </div>
      <div class="rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] px-3.5 py-3">
        <dt class="text-[10.5px] font-bold uppercase tracking-wider text-[#5E5851]">Entregados</dt>
        <dd class="mt-1 text-[22px] font-extrabold text-[#111317] tabular-nums leading-none">{resumen.entregados}</dd>
      </div>
      <div class="rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] px-3.5 py-3">
        <dt class="text-[10.5px] font-bold uppercase tracking-wider text-[#5E5851]">Cancelados</dt>
        <dd class="mt-1 text-[22px] font-extrabold text-[#111317] tabular-nums leading-none">{resumen.cancelados}</dd>
      </div>
      <div class="rounded-2xl bg-[#111317] px-3.5 py-3">
        <dt class="text-[10.5px] font-bold uppercase tracking-wider text-white/60">Gastado este mes</dt>
        <dd class="mt-1 text-[20px] font-extrabold text-white tabular-nums leading-none">{formatearPesos(gastoDelMes)}</dd>
      </div>
    </dl>
  </header>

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
  <section
    bind:this={listSectionEl}
    class="rounded-[28px] bg-white border border-[#DED8D0] shadow-[0_12px_34px_rgba(17,19,23,0.05)] overflow-hidden"
  >
    <div class="p-4 sm:p-5 border-b border-[#EFEAE4] space-y-3">
      <div class="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 class="text-[16px] font-extrabold text-[#111317] tracking-tight">Historial</h2>
          <p class="text-[12px] font-medium text-[#5E5851]">
            {filteredOrders.length === orders.length
              ? `${orders.length} pedidos`
              : `${filteredOrders.length} de ${orders.length} pedidos`}
          </p>
        </div>
      </div>

      <div class="flex flex-col sm:flex-row gap-2.5">
        <div class="flex-1 flex items-center gap-2 h-10 px-3.5 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] focus-within:border-[#CC4F1C] focus-within:bg-white transition-colors">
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

        <div class="inline-flex p-1 rounded-xl bg-[#F7F4F0] border border-[#E4DDD4] overflow-x-auto sin-scrollbar">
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
              class={`px-3 h-8 rounded-lg text-[12px] font-bold whitespace-nowrap transition-colors cursor-pointer ${
                active ? 'bg-white text-[#111317] shadow-[0_1px_4px_rgba(17,19,23,0.12)]' : 'text-[#5E5851] hover:text-[#111317]'
              }`}
            >
              {filter.label}
            </button>
          {/each}
        </div>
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
  </section>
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
