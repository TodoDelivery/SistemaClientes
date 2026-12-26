<script lang="ts">
  import { slide } from "svelte/transition";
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
    XCircle,
  } from "lucide-svelte";
  import {
    supabase,
    urlFotoCadete,
    type CadeteInfo,
    type PedidoRow,
  } from "$lib/services/supabase";
  import { ESTADOS_BUSQUEDA } from "$lib/services/busqueda";
  import {
    emojiPaquete,
    esPedidoEnCurso,
    estadoUI,
    formatearFechaPedido,
    formatearPesos,
    textoPaquete,
  } from "$lib/services/sesion";
  import {
    claveCoords,
    direccionDeCoords,
    direccionEnCache,
  } from "$lib/services/direcciones";
  import { cantidadMensajesChat } from "$lib/services/chatPedido";
  import LogoTD from "./LogoTD.svelte";
  import FotoPerfil from "./FotoPerfil.svelte";
  import QuickReclamoModal from "./QuickReclamoModal.svelte";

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
    onToast,
  }: Props = $props();

  type FiltroHistorial = "todos" | "en_curso" | "entregado" | "cancelado";

  let statusFilter = $state<FiltroHistorial>("todos");
  let expandedOrderId = $state<number | null>(null);
  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let listSectionEl = $state<HTMLElement | null>(null);
  let busqueda = $state("");
  let reclamoTarget = $state<PedidoRow | null>(null);

  // Caché reactiva de direcciones "lat,lng" -> título legible y cadetes id_cad -> info
  let direccionesResueltas = $state<Record<string, string>>({});
  let cadetesMap = $state<Record<number, CadeteInfo>>({});

  const pedidosEnCurso = $derived(orders.filter(esPedidoEnCurso));
  const latestNine = $derived(orders.slice(0, 9));
  const emptySlots = $derived(Math.max(0, 9 - latestNine.length));

  const resumen = $derived.by(() => {
    let enCurso = 0,
      entregados = 0,
      cancelados = 0;
    for (const o of orders) {
      const c = estadoUI(o).categoriaFiltro;
      if (c === "entregado") entregados++;
      else if (c === "cancelado") cancelados++;
      else enCurso++;
    }
    return { enCurso, entregados, cancelados };
  });

  const filteredOrders = $derived.by(() => {
    const base =
      statusFilter === "todos"
        ? orders
        : orders.filter((o) => estadoUI(o).categoriaFiltro === statusFilter);
    const q = busqueda.trim().toLowerCase().replace(/^#/, "");
    if (!q) return base;
    return base.filter((o) => {
      const texto = [
        String(o.id_pedido),
        o.inform_pedido || "",
        textoPuntoPedido(o.latitud_org, o.longitud_org),
        textoPuntoPedido(o.latitud_dest, o.longitud_dest),
      ]
        .join(" ")
        .toLowerCase();
      return texto.includes(q);
    });
  });

  // Historial agrupado por día (Hoy, Ayer, 12 de diciembre…)
  const grupos = $derived.by(() => {
    const salida: {
      clave: string;
      titulo: string;
      pedidos: PedidoRow[];
      total: number;
    }[] = [];
    const hoy = new Date();
    const inicio = (d: Date) =>
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    for (const o of filteredOrders) {
      const f = new Date(o.fecha_pedido);
      const valida = !Number.isNaN(f.getTime());
      const clave = valida ? String(inicio(f)) : "sin-fecha";
      let g = salida.find((x) => x.clave === clave);
      if (!g) {
        let titulo = "Sin fecha";
        if (valida) {
          const dias = Math.round((inicio(hoy) - inicio(f)) / 86400000);
          titulo =
            dias === 0
              ? "Hoy"
              : dias === 1
                ? "Ayer"
                : f.toLocaleDateString("es-AR", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                    ...(f.getFullYear() !== hoy.getFullYear()
                      ? { year: "numeric" }
                      : {}),
                  });
        }
        g = { clave, titulo, pedidos: [], total: 0 };
        salida.push(g);
      }
      g.pedidos.push(o);
      if (estadoUI(o).categoriaFiltro === "entregado")
        g.total += Number(o.coste_pedido) || 0;
    }
    return salida;
  });

  const gastoDelMes = $derived.by(() => {
    const ahora = new Date();
    const desde = new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime();
    return orders
      .filter(
        (o) =>
          estadoUI(o).categoriaFiltro === "entregado" &&
          new Date(o.fecha_pedido).getTime() >= desde,
      )
      .reduce((acc, o) => acc + (Number(o.coste_pedido) || 0), 0);
  });

  function horaPedido(iso: string | null | undefined): string {
    if (!iso) return "";
    const f = new Date(iso);
    return Number.isNaN(f.getTime())
      ? ""
      : f.toLocaleTimeString("es-AR", {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
  }

  // Resolver nombres de cadetes para todos los pedidos que tienen id_cadete
  $effect(() => {
    const ids = [
      ...new Set(
        orders
          .map((o) => (o.id_cadete ? Number(o.id_cadete) : null))
          .filter((id): id is number => id !== null && !cadetesMap[id]),
      ),
    ];
    if (ids.length === 0) return;

    void supabase
      .from("Cadetes")
      .select(
        "id_cad, nombre_cad, alias_cad, vehiculo_cad, patente, telef_cad, foto_cad",
      )
      .in("id_cad", ids)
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
        { lat: Number(p.latitud_dest), lng: Number(p.longitud_dest) },
      ]) {
        if (
          !Number.isFinite(par.lat) ||
          !Number.isFinite(par.lng) ||
          !par.lat ||
          !par.lng
        ) {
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
              [pt.clave]: d?.titulo || "Punto en el mapa",
            };
          } catch {
            if (cancelado) return;
            direccionesResueltas = {
              ...direccionesResueltas,
              [pt.clave]: "Punto en el mapa",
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
    if (!Number.isFinite(la) || !Number.isFinite(ln) || !la || !ln)
      return "Sin ubicación";
    return (
      direccionesResueltas[claveCoords({ lat: la, lng: ln })] ||
      "Buscando dirección…"
    );
  }

  function textoModalidad(pref?: string | null): string {
    if (pref === "auto") return "Auto";
    if (pref === "moto") return "Moto";
    if (pref === "bicicleta") return "Bicicleta";
    return "Más cercano";
  }

  function textoCadeteDe(p: PedidoRow): string {
    if (!p.id_cadete) {
      return ESTADOS_BUSQUEDA.includes(p.estado_pedido)
        ? "Buscando cadete"
        : "Sin cadete asignado";
    }
    const c = cadetesMap[Number(p.id_cadete)];
    if (!c) return `Cadete #${p.id_cadete}`;
    const nom = c.nombre_cad || c.alias_cad || `Cadete #${c.id_cad}`;
    const pat = c.patente ? ` (${c.patente.trim().toUpperCase()})` : "";
    return `${nom}${pat}`;
  }

  function toggleRow(idPedido: number) {
    expandedOrderId = expandedOrderId === idPedido ? null : idPedido;
  }

  function scrollToAllOrders() {
    listSectionEl?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function inspectOrderFromTruck(idPedido: number) {
    statusFilter = "todos";
    busqueda = "";
    expandedOrderId = idPedido;
    requestAnimationFrame(() => {
      const el = document.getElementById(`order-row-${idPedido}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        scrollToAllOrders();
      }
    });
  }
</script>

<div class={mobilePreview ? "w-full" : "max-w-[920px] mx-auto"}>
  <div
    class="rounded-[32px] overflow-hidden border border-[#D8D1C8] bg-[#111317]"
  >
    <!-- =====================================================================
         1. DARK HERO HEADER + MINIMALIST STYLIZED TRUCK (Pure SVG + CSS)
         ===================================================================== -->
    <section
      class="relative bg-[#111317] text-white px-5 sm:px-8 pt-7 pb-12 overflow-hidden"
    >
      <!-- Lightweight geometric orange ribbon accent (no blur filters) -->
      <svg
        aria-hidden="true"
        viewBox="0 0 320 140"
        class="pointer-events-none absolute top-0 right-0 w-[220px] sm:w-[300px] h-auto opacity-95"
      >
        <path
          d="M120 0 L320 0 L320 118 C255 68 195 28 120 0 Z"
          fill="#CC4F1C"
          fill-opacity="0.2"
        />
        <path d="M175 0 L320 0 L320 72 C275 40 230 18 175 0 Z" fill="#CC4F1C" />
      </svg>

      <!-- Header Title Row -->
      <div
        class="relative z-10 flex flex-wrap items-center justify-between gap-4 mb-6"
      >
        <div class="flex items-center gap-3.5 min-w-0">
          <div
            class="w-11 h-11 rounded-[15px] bg-[#1C2027] border border-[#F5925B]/35 flex items-center justify-center shrink-0"
          >
            <ClipboardList class="w-5 h-5 text-[#F5925B]" />
          </div>
          <div class="min-w-0">
            <h1
              class="text-[24px] sm:text-[28px] font-extrabold tracking-tight leading-none"
            >
              Mis <span class="text-[#F5925B]">Pedidos</span>
            </h1>
            <p class="text-[12.5px] font-medium text-white/75 mt-1">
              {orders.length === 1
                ? "1 envío registrado"
                : `${orders.length} envíos registrados`} · Pico Truncado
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
            <RefreshCw
              class={`w-4 h-4 ${loading ? "animate-spin text-[#F5925B]" : ""}`}
            />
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

      <!-- STYLIZED MINIMALIST TRUCK SILHOUETTE (Unified coordinate-aligned cab, robust chassis & 3 wheels) -->
      <div class="relative z-10">
        <div class="flex items-end gap-0">
          <!-- Cab + Front Chassis + Front Wheel (single SVG) -->
          <div
            class={`${mobilePreview ? "w-[82px]" : "w-[86px] sm:w-[158px]"} shrink-0 relative -mr-[2px] z-10`}
          >
            <div class="relative w-full">
              <svg
                viewBox="0 0 160 194"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                class="w-full h-auto block"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    id="tdCabStripe"
                    x1="14"
                    y1="116"
                    x2="158"
                    y2="108"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stop-color="#CC4F1C" />
                    <stop offset="100%" stop-color="#F5925B" />
                  </linearGradient>
                  <linearGradient
                    id="tdGlass"
                    x1="30"
                    y1="26"
                    x2="96"
                    y2="74"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stop-color="#1E232D" />
                    <stop offset="100%" stop-color="#0C0F14" />
                  </linearGradient>
                </defs>

                <!-- Main Ivory Cab Body (base at y=138, sitting directly on chassis) -->
                <path
                  d="M158 22 H78 C54 22 39 34 30 56 L14 92 C11 99 10 106 10 114 V138 H158 V22 Z"
                  fill="#FAF8F5"
                  stroke="#DED8D0"
                  stroke-width="2"
                />

                <!-- Windshield & Side Window -->
                <path
                  d="M74 32 H102 C105 32 107 34 107 37 V68 C107 71 105 73 102 73 H34 L45 48 C50 37 61 32 74 32 Z"
                  fill="url(#tdGlass)"
                  stroke="#2C3340"
                  stroke-width="1.5"
                />
                <path
                  d="M54 36 L68 36 L52 70 L39 70 Z"
                  fill="#FFFFFF"
                  fill-opacity="0.12"
                />

                <!-- Side Mirror -->
                <rect
                  x="30"
                  y="64"
                  width="7"
                  height="16"
                  rx="3"
                  fill="#262C38"
                  stroke="#3E4758"
                  stroke-width="1.2"
                />

                <!-- Door Seam & Handle -->
                <path d="M112 32 V132" stroke="#DED8D0" stroke-width="1.5" />
                <rect
                  x="122"
                  y="84"
                  width="11"
                  height="3.5"
                  rx="1.75"
                  fill="#4B4640"
                />

                <!-- Lower Orange Brand Stripe (clear of door logo) -->
                <path
                  d="M14 114 C46 114 78 108 158 108 V117 C82 117 48 122 14 122 Z"
                  fill="url(#tdCabStripe)"
                />

                <!-- Headlight + Soft Glow -->
                <rect
                  x="10"
                  y="104"
                  width="14"
                  height="7"
                  rx="3.5"
                  fill="#F5925B"
                />
                <rect
                  x="12"
                  y="105.5"
                  width="8"
                  height="4"
                  rx="2"
                  fill="#FFF3EB"
                />

                <!-- Robust Continuous Graphite Chassis (y=138..164) + Front Bumper -->
                <path
                  d="M6 130 H160 V162 H6 C4 162 3 160 3 158 V133 C3 131 4 130 6 130 Z"
                  fill="#262C38"
                  stroke="#3E4758"
                  stroke-width="1.5"
                />
                <!-- Chassis Side Rail Highlight -->
                <line
                  x1="8"
                  y1="138"
                  x2="160"
                  y2="138"
                  stroke="#4A5468"
                  stroke-width="1.5"
                />

                <!-- Boarding Step under Door -->
                <rect
                  x="120"
                  y="142"
                  width="22"
                  height="7"
                  rx="2"
                  fill="#1B2029"
                  stroke="#4A5468"
                  stroke-width="1.2"
                />

                <!-- Front Mudguard Arch -->
                <path
                  d="M44 162 C44 134 62 120 82 120 C102 120 120 134 120 162 Z"
                  fill="#141820"
                  stroke="#3E4758"
                  stroke-width="1.5"
                />

                <!-- Front Wheel (centered inside mudguard arch, diameter ~45% of cab height) -->
                <circle
                  cx="82"
                  cy="162"
                  r="27"
                  fill="#161A22"
                  stroke="#3E4758"
                  stroke-width="2"
                />
                <circle cx="82" cy="162" r="21" fill="#0E1117" />
                <circle
                  cx="82"
                  cy="162"
                  r="14"
                  fill="#2B3240"
                  stroke="#647087"
                  stroke-width="2"
                />
                <circle
                  cx="82"
                  cy="162"
                  r="6"
                  fill="#1B2029"
                  stroke="#F5925B"
                  stroke-width="2"
                />
                <circle cx="82" cy="162" r="2.2" fill="#F5925B" />
              </svg>

              <!-- Real LogoTD centered below the cab window, clear of the orange stripe -->
              <div
                class="pointer-events-none absolute left-[43%] top-[39%] w-[16%] aspect-square flex items-center justify-center"
              >
                <LogoTD sinFondo class="w-full h-full" />
              </div>
            </div>
          </div>

          <!-- Truck Cargo Box (Clean White Container with 3x3 Grid of Last 9 Orders) -->
          <div class="flex-1 min-w-0 flex flex-col">
            <div
              class="bg-white text-[#111317] rounded-[22px] border-2 border-[#2A2F3A] p-3.5 sm:p-4"
            >
              <div
                class="flex flex-wrap items-center justify-between gap-2 mb-3"
              >
                <div class="flex items-center gap-2 min-w-0">
                  <span
                    class="w-6 h-6 rounded-lg bg-[#FDF2EA] border border-[#EBB897] flex items-center justify-center shrink-0"
                  >
                    <Package class="w-3.5 h-3.5 text-[#B33F11]" />
                  </span>
                  <span
                    class="text-[13px] sm:text-[14px] font-extrabold tracking-tight text-[#111317] truncate"
                  >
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
                  {@const dirDest = textoPuntoPedido(
                    item.latitud_dest,
                    item.longitud_dest,
                  )}
                  <button
                    type="button"
                    onclick={() => inspectOrderFromTruck(item.id_pedido)}
                    title={`#${item.id_pedido} · ${meta.texto} · ${dirDest}`}
                    class={`relative rounded-[14px] px-2 py-2.5 border text-center transition-colors cursor-pointer flex flex-col items-center justify-center gap-1 ${
                      isSelected
                        ? "bg-[#FDF2EA] border-[#CC4F1C]"
                        : "bg-[#F7F4F0] border-[#E4DDD4] hover:border-[#CC4F1C]/70 hover:bg-[#FDF8F4]"
                    }`}
                  >
                    <div
                      class="relative w-8 h-8 rounded-xl bg-white border border-[#E4DDD4] flex items-center justify-center"
                    >
                      <Package class="w-4 h-4 text-[#B33F11]" />
                      <span
                        class={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center text-white ${meta.dotClass}`}
                      >
                        {#if meta.categoriaFiltro === "entregado"}
                          <Check class="w-2.5 h-2.5 stroke-[3]" />
                        {:else if meta.categoriaFiltro === "cancelado"}
                          <XCircle class="w-2.5 h-2.5 stroke-[2.5]" />
                        {:else if item.estado_pedido === "en_camino_entrega"}
                          <Truck class="w-2.5 h-2.5 stroke-[2.5]" />
                        {:else}
                          <Clock class="w-2.5 h-2.5 stroke-[2.8]" />
                        {/if}
                      </span>
                    </div>

                    <span
                      class="text-[10.5px] font-extrabold text-[#111317] tabular-nums leading-none tracking-tight"
                    >
                      #{item.id_pedido}
                    </span>
                    <span
                      class={`${
                        mobilePreview ? "hidden" : "hidden sm:inline-block"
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
                    <div
                      class="w-8 h-8 rounded-xl border border-dashed border-[#D8D1C8] bg-white/60 flex items-center justify-center"
                    >
                      <Package class="w-3.5 h-3.5 text-[#C5BDB3]" />
                    </div>
                    <span
                      class="text-[10px] font-bold text-[#ABA298] leading-none"
                    >
                      Disponible
                    </span>
                    <span
                      class={`${
                        mobilePreview ? "hidden" : "hidden sm:inline-block"
                      } text-[9px] font-semibold text-[#BDB5AB] leading-none`}
                    >
                      Sin pedido
                    </span>
                  </div>
                {/each}
              </div>
            </div>

            <!-- Continuous Robust Graphite Chassis + Fuel Tank + Side Guard + Rear Mudguard & Dual Wheels -->
            <div class="w-full -mt-[2px]">
              <svg
                viewBox="0 0 440 56"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                class="w-full h-auto block"
                aria-hidden="true"
              >
                <!-- Main Continuous Chassis Beam -->
                <rect
                  x="0"
                  y="0"
                  width="434"
                  height="24"
                  rx="3"
                  fill="#262C38"
                  stroke="#3E4758"
                  stroke-width="1.5"
                />
                <line
                  x1="0"
                  y1="6"
                  x2="434"
                  y2="6"
                  stroke="#4A5468"
                  stroke-width="1.5"
                />

                <!-- Fuel Tank -->
                <rect
                  x="24"
                  y="6"
                  width="66"
                  height="22"
                  rx="5"
                  fill="#1E242E"
                  stroke="#4A5468"
                  stroke-width="1.5"
                />
                <line
                  x1="38"
                  y1="6"
                  x2="38"
                  y2="28"
                  stroke="#3E4758"
                  stroke-width="2"
                />
                <line
                  x1="76"
                  y1="6"
                  x2="76"
                  y2="28"
                  stroke="#3E4758"
                  stroke-width="2"
                />

                <!-- Side Underrun Guard -->
                <rect
                  x="104"
                  y="10"
                  width="128"
                  height="10"
                  rx="3"
                  fill="#2E3544"
                  stroke="#4A5468"
                  stroke-width="1.2"
                />

                <!-- Rear Taillight & Mudflap -->
                <rect
                  x="424"
                  y="4"
                  width="10"
                  height="12"
                  rx="2"
                  fill="#CC4F1C"
                />
                <rect
                  x="414"
                  y="18"
                  width="8"
                  height="24"
                  rx="2"
                  fill="#181C24"
                  stroke="#3E4758"
                  stroke-width="1.2"
                />

                <!-- Rear Dual Mudguard Arch -->
                <path
                  d="M250 24 C250 4 266 0 282 0 H376 C392 0 408 4 408 24 Z"
                  fill="#141820"
                  stroke="#3E4758"
                  stroke-width="1.5"
                />

                <!-- Rear Wheel 1 -->
                <circle
                  cx="294"
                  cy="27"
                  r="27"
                  fill="#161A22"
                  stroke="#3E4758"
                  stroke-width="2"
                />
                <circle cx="294" cy="27" r="21" fill="#0E1117" />
                <circle
                  cx="294"
                  cy="27"
                  r="14"
                  fill="#2B3240"
                  stroke="#647087"
                  stroke-width="2"
                />
                <circle
                  cx="294"
                  cy="27"
                  r="6"
                  fill="#1B2029"
                  stroke="#F5925B"
                  stroke-width="2"
                />
                <circle cx="294" cy="27" r="2.2" fill="#F5925B" />

                <!-- Rear Wheel 2 (close together) -->
                <circle
                  cx="362"
                  cy="27"
                  r="27"
                  fill="#161A22"
                  stroke="#3E4758"
                  stroke-width="2"
                />
                <circle cx="362" cy="27" r="21" fill="#0E1117" />
                <circle
                  cx="362"
                  cy="27"
                  r="14"
                  fill="#2B3240"
                  stroke="#647087"
                  stroke-width="2"
                />
                <circle
                  cx="362"
                  cy="27"
                  r="6"
                  fill="#1B2029"
                  stroke="#F5925B"
                  stroke-width="2"
                />
                <circle cx="362" cy="27" r="2.2" fill="#F5925B" />
              </svg>
            </div>
          </div>
        </div>

        <!-- Soft Floor Shadow + Burnt-Mandarin Road Horizon Line -->
        <div class="mt-2 h-2 mx-4 rounded-full bg-black/45 blur-[2px]"></div>
        <div
          class="mt-1 h-[2px] w-full bg-gradient-to-r from-transparent via-[#CC4F1C] to-transparent opacity-80"
        ></div>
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
          <h2
            class="px-1 flex items-center gap-2 text-[11.5px] font-extrabold uppercase tracking-[0.14em] text-[#9A330B]"
          >
            <span class="w-2 h-2 rounded-full bg-[#CC4F1C] animate-pulse"
            ></span>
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
                <div
                  class={`h-1 ${buscando ? "bg-[#F59E0B]" : "bg-[#CC4F1C]"}`}
                ></div>
                <div class="p-4">
                  <div class="flex items-center justify-between gap-2">
                    <span
                      class={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${est.pillClass}`}
                    >
                      <span class={`w-1.5 h-1.5 rounded-full ${est.dotClass}`}
                      ></span>
                      {est.texto}
                    </span>
                    <span
                      class="text-[15px] font-extrabold text-[#111317] tabular-nums"
                    >
                      {formatearPesos(p.coste_pedido)}
                    </span>
                  </div>
                  <p
                    class="mt-2 text-[14px] font-extrabold text-[#111317] truncate"
                  >
                    {p.inform_pedido || `Envío #${p.id_pedido}`}
                  </p>
                  <p
                    class="mt-0.5 text-[12px] font-medium text-[#4B4640] truncate"
                  >
                    {textoPuntoPedido(p.latitud_org, p.longitud_org)} → {textoPuntoPedido(
                      p.latitud_dest,
                      p.longitud_dest,
                    )}
                  </p>
                  <div
                    class="mt-3 pt-2.5 border-t border-[#EFEAE4] flex items-center justify-between text-[12px] font-bold"
                  >
                    <span class="text-[#5E5851] tabular-nums">
                      #{p.id_pedido} · {formatearFechaPedido(p.fecha_pedido)}
                    </span>
                    <span
                      class={`inline-flex items-center gap-1 ${buscando ? "text-[#B45309]" : "text-[#CC4F1C]"}`}
                    >
                      {buscando ? "Ver búsqueda" : "Seguir en vivo"}
                      <ArrowRight
                        class="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform"
                      />
                    </span>
                  </div>
                </div>
              </button>
            {/each}
          </div>
        </section>
      {/if}

      <!-- HISTORIAL -->
      <div class="space-y-3.5">
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h2
                class="text-[17px] font-extrabold text-[#111317] tracking-tight"
              >
                Todos tus envíos
              </h2>
              <p class="text-[12.5px] font-semibold text-[#3D3833]">
                Mostrando {filteredOrders.length} de {orders.length} pedidos registrados
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
              {#each [{ id: "todos", label: "Todos", count: orders.length }, { id: "en_curso", label: "En curso", count: resumen.enCurso }, { id: "entregado", label: "Entregados", count: resumen.entregados }, { id: "cancelado", label: "Cancelados", count: resumen.cancelados }] as filter (filter.id)}
                {@const active = statusFilter === filter.id}
                <button
                  type="button"
                  onclick={() => (statusFilter = filter.id as FiltroHistorial)}
                  aria-pressed={active}
                  class={`px-3 py-1.5 rounded-full text-[12px] font-bold border-2 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                    active
                      ? "bg-[#111317] text-white border-[#111317]"
                      : "bg-white text-[#111317] border-[#B8AEA2] hover:border-[#CC4F1C]"
                  }`}
                >
                  <span>{filter.label}</span>
                  <span
                    class={`px-1.5 py-0.2 rounded-full text-[11px] font-extrabold tabular-nums ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[#EFE9E1] text-[#3D3833]"
                    }`}
                  >
                    {filter.count}
                  </span>
                </button>
              {/each}
            </div>
          </div>

          <div
            class="flex items-center gap-2 h-11 px-3.5 rounded-full bg-white border-2 border-[#B8AEA2] focus-within:border-[#CC4F1C] transition-colors"
          >
            <Search class="w-4 h-4 text-[#3D3833] shrink-0" />
            <label for="buscar-pedido" class="sr-only">Buscar pedido</label>
            <input
              id="buscar-pedido"
              type="search"
              bind:value={busqueda}
              placeholder="Buscar por número, descripción o dirección"
              class="flex-1 min-w-0 h-full bg-transparent text-[13.5px] font-semibold text-[#111317] placeholder:text-[#4B4640] focus:outline-none"
            />
          </div>
        </div>

        {#if loading && orders.length === 0}
          <div class="rounded-[22px] bg-[#EFE9E1] border border-[#D8CFC3] p-2 sm:p-4">
            <ul class="space-y-2.5">
              {#each [1, 2, 3] as sk (sk)}
                <li
                  class="rounded-2xl bg-white border border-[#CFC5B8] px-3.5 py-4 animate-pulse flex items-center gap-3"
                >
                  <div class="w-10 h-10 rounded-xl bg-[#EFEAE4] shrink-0"></div>
                  <div class="flex-1 space-y-2">
                    <div class="h-3.5 w-2/3 bg-[#EFEAE4] rounded"></div>
                    <div class="h-3 w-1/2 bg-[#EFEAE4] rounded"></div>
                  </div>
                  <div class="h-4 w-16 bg-[#EFEAE4] rounded"></div>
                </li>
              {/each}
            </ul>
          </div>
        {:else if filteredOrders.length === 0}
          <div class="rounded-[22px] bg-[#EFE9E1] border border-[#D8CFC3] px-4 py-10 text-center space-y-2">
            <div
              class="w-12 h-12 mx-auto rounded-2xl bg-white border border-[#CFC5B8] flex items-center justify-center"
            >
              <Package class="w-5 h-5 text-[#9A330B]" />
            </div>
            <p class="text-[15px] font-extrabold text-[#111317]">
              {orders.length === 0
                ? "Todavía no hiciste pedidos"
                : "No hay pedidos que coincidan"}
            </p>
            <p class="text-[13px] font-medium text-[#3D3833]">
              {orders.length === 0
                ? "Cuando pidas un envío vas a ver su recorrido, chat y comprobante acá."
                : "Probá con otro filtro o borrá la búsqueda."}
            </p>
          </div>
        {:else}
          <div class="rounded-[22px] bg-[#EFE9E1] border border-[#D8CFC3] p-2 sm:p-4 space-y-4">
            {#each grupos as grupo (grupo.clave)}
              <div class="space-y-2.5">
                <div
                  class="px-3.5 py-2.5 rounded-2xl bg-[#E3DBD0] border-2 border-[#2A2F3A] flex items-center justify-between gap-2"
                >
                  <span
                    class="text-[12.5px] font-extrabold uppercase tracking-[0.06em] text-[#111317] first-letter:uppercase"
                  >
                    {grupo.titulo}
                  </span>
                  <span class="text-[12.5px] font-extrabold text-[#111317] tabular-nums">
                    {grupo.pedidos.length} {grupo.pedidos.length === 1 ? "envío" : "envíos"}{#if grupo.total > 0} · {formatearPesos(grupo.total)}{/if}
                  </span>
                </div>
                <ul class="space-y-3">
                  {#each grupo.pedidos as order (order.id_pedido)}
                    {@const meta = estadoUI(order)}
                    {@const expanded = expandedOrderId === order.id_pedido}
                    {@const cantChat = cantidadMensajesChat(order.Chat_pedido)}
                    {@const dirOrg = textoPuntoPedido(
                      order.latitud_org,
                      order.longitud_org,
                    )}
                    {@const dirDest = textoPuntoPedido(
                      order.latitud_dest,
                      order.longitud_dest,
                    )}
                    {@const paqTexto = textoPaquete(order.tipo_paquete)}
                    {@const esCancelado = meta.categoriaFiltro === "cancelado"}
                    {@const esEntregado = meta.categoriaFiltro === "entregado"}
                    {@const talonClass = esEntregado
                      ? "bg-[#15803D] text-white"
                      : esCancelado
                        ? "bg-[#B91C1C] text-white"
                        : "bg-[#C2410C] text-white"}
                    {@const selloClass = esEntregado
                      ? "border-[#15803D] text-[#15803D] bg-[#DCFCE7]/80"
                      : esCancelado
                        ? "border-[#B91C1C] text-[#B91C1C] bg-[#FEE2E2]/80"
                        : "border-[#C2410C] text-[#C2410C] bg-[#FFEDD5]/80"}
                    {@const selloTexto = esEntregado
                      ? "ENTREGADO"
                      : esCancelado
                        ? "CANCELADO"
                        : "EN CURSO"}
                    <li
                      id={`order-row-${order.id_pedido}`}
                      class="drop-shadow-[0_4px_10px_rgba(17,19,23,0.12)]"
                    >
                      <div class="ticket-recorte rounded-[20px] bg-white overflow-hidden">
                      <button
                        type="button"
                        onclick={() => toggleRow(order.id_pedido)}
                        aria-expanded={expanded}
                        class="w-full text-left hover:bg-[#FAF8F5] transition-colors cursor-pointer flex items-stretch focus-visible:outline-2 focus-visible:outline-[#CC4F1C] focus-visible:-outline-offset-2"
                      >
                        <!-- Talón lateral con color de estado, número grande y línea troquelada -->
                        <div
                          class={`relative w-[78px] sm:w-[92px] shrink-0 px-2 py-3 flex flex-col items-center justify-center text-center border-r-2 border-dashed border-white/50 ${talonClass}`}
                        >
                          <span class="text-[11px] font-bold uppercase tracking-wider text-white/90">
                            Guía
                          </span>
                          <span class="text-[18px] sm:text-[20px] font-black tabular-nums leading-tight mt-0.5">
                            #{order.id_pedido}
                          </span>
                        </div>

                        <!-- Cuerpo del ticket -->
                        <div class="min-w-0 flex-1 p-3 sm:p-4 flex flex-col justify-between gap-2">
                          <div class="flex items-baseline justify-between gap-2">
                            <div class="flex items-baseline gap-2 flex-wrap">
                              <span
                                class={`text-[18px] sm:text-[20px] font-extrabold tabular-nums leading-none ${
                                  esCancelado ? "text-[#554F49]" : "text-[#111317]"
                                }`}
                              >
                                {formatearPesos(order.coste_pedido)}
                              </span>
                              {#if esCancelado && Number(order.coste_pedido) === 0}
                                <span class="text-[12px] font-bold text-[#554F49]">
                                  No se cobró
                                </span>
                              {/if}
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                              <span class="text-[12.5px] font-bold text-[#3D3833] tabular-nums">
                                {horaPedido(order.fecha_pedido)}
                              </span>
                              <ChevronRight
                                class={`w-4 h-4 text-[#111317] transition-transform duration-150 ${expanded ? "rotate-90 text-[#CC4F1C]" : ""}`}
                              />
                            </div>
                          </div>

                          <!-- Origen y destino unidos por tramo de ruta vertical -->
                          <div class="flex items-center gap-2 min-w-0">
                            <span class="flex flex-col items-center gap-0.5 shrink-0" aria-hidden="true">
                              <span class="w-2.5 h-2.5 rounded-full bg-[#111317]"></span>
                              <span class="w-0.5 h-3.5 bg-gradient-to-b from-[#111317]/70 to-[#CC4F1C] rounded-full"></span>
                              <span class="w-2.5 h-2.5 rounded-full border-2 border-[#CC4F1C] bg-white"></span>
                            </span>
                            <div class="min-w-0 flex-1 space-y-0.5">
                              <p class="text-[13.5px] font-bold text-[#111317] truncate">
                                {dirOrg}
                              </p>
                              <p class="text-[13.5px] font-bold text-[#3D3833] truncate">
                                {dirDest}
                              </p>
                            </div>
                          </div>

                          <!-- Sello estampado + chat -->
                          <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <span
                              class={`inline-block px-2.5 py-0.5 rounded-md border-2 uppercase tracking-[0.08em] text-[11.5px] font-black -rotate-2 ${selloClass}`}
                            >
                              {selloTexto}
                            </span>
                            {#if cantChat > 0}
                              <span
                                class="inline-flex items-center gap-1 text-[12px] font-bold text-[#9A330B]"
                                title="Mensajes en el chat del pedido"
                              >
                                <MessageSquare class="w-3.5 h-3.5" />{cantChat}
                              </span>
                            {/if}
                          </div>
                        </div>
                      </button>

                      {#if expanded}
                        <div
                          transition:slide={{ duration: reduceMotion ? 0 : 220 }}
                          class="bg-[#111317] text-white p-3.5 sm:p-5 space-y-3.5 text-[13px]"
                        >
                          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div>
                              <span class="block text-[11.5px] font-bold uppercase tracking-wider text-[#D6CFC7]">
                                Retiro → Entrega
                              </span>
                              <p class="font-bold text-white mt-0.5 break-words">
                                {dirOrg} → {dirDest}
                              </p>
                            </div>

                            <div>
                              <span class="block text-[11.5px] font-bold uppercase tracking-wider text-[#D6CFC7]">
                                Paquete, modalidad y cadete
                              </span>
                              <p class="font-bold text-white mt-0.5">
                                {paqTexto || "Paquete"} · {textoModalidad(
                                  order.preferencia_vehiculo,
                                )} · {textoCadeteDe(order)}
                                {#if order.id_cadete && cadetesMap[Number(order.id_cadete)]?.foto_cad}
                                  <span
                                    class="relative inline-block w-6 h-6 rounded-full align-middle ml-1"
                                  >
                                    <FotoPerfil
                                      src={urlFotoCadete(
                                        cadetesMap[Number(order.id_cadete)]
                                          .foto_cad,
                                      )}
                                    />
                                  </span>
                                {/if}
                              </p>
                            </div>
                          </div>

                          {#if order.inform_pedido}
                            <div class="pt-2.5 border-t border-white/15 text-[13px] font-medium text-white">
                              <span class="font-bold text-[#F5925B]">
                                Detalle / Indicaciones:
                              </span>
                              {order.inform_pedido}
                            </div>
                          {/if}

                          {#if order.estado_pedido === "cancelado" && order.motivo_cancelacion}
                            <div
                              class="rounded-xl bg-[#7F1D1D] border border-[#F87171]/60 px-3.5 py-2.5 text-[13px] font-semibold text-white"
                            >
                              Motivo de cancelación: {order.motivo_cancelacion}
                            </div>
                          {/if}

                          <div
                            class="pt-3 border-t border-dashed border-white/25 flex items-baseline justify-between gap-2"
                          >
                            <div>
                              <span class="text-[12px] font-bold uppercase tracking-wider text-[#D6CFC7]">
                                Total del envío
                              </span>
                              {#if Number(order.recargo_vehiculo) > 0}
                                <p class="text-[12px] font-semibold text-[#D6CFC7] mt-0.5">
                                  Incluye +{formatearPesos(Number(order.recargo_vehiculo))} por {order.vehiculo_asignado || "vehículo"}
                                </p>
                              {/if}
                              {#if esCancelado && Number(order.coste_pedido) === 0}
                                <p class="text-[12px] font-semibold text-[#D6CFC7] mt-0.5">
                                  No se cobró
                                </p>
                              {/if}
                            </div>
                            <p
                              class={`text-[24px] sm:text-[26px] font-extrabold tabular-nums ${
                                esCancelado ? "text-[#D6CFC7]" : "text-white"
                              }`}
                            >
                              {formatearPesos(order.coste_pedido)}
                            </p>
                          </div>

                          <!-- Botones visibles sobre fondo oscuro -->
                          <div
                            class="pt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/15"
                          >
                            <button
                              type="button"
                              onclick={() => (reclamoTarget = order)}
                              class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#1C2027] border border-[#F87171]/70 text-[#FECACA] hover:bg-[#7F1D1D] hover:text-white text-[12.5px] font-bold transition-colors cursor-pointer"
                            >
                              <Flag class="w-3.5 h-3.5" />
                              Tuve un problema
                            </button>

                            <button
                              type="button"
                              onclick={() => onOpenOrderDetail(order)}
                              class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#CC4F1C] hover:bg-[#E05A24] text-white text-[12.5px] font-bold transition-colors cursor-pointer"
                            >
                              <MapIcon class="w-3.5 h-3.5" />
                              <span>
                                {esPedidoEnCurso(order)
                                  ? "Abrir seguimiento en vivo"
                                  : cantChat > 0
                                    ? `Ver mapa y chat (${cantChat})`
                                    : "Ver detalle y mapa del recorrido"}
                              </span>
                              <ArrowRight class="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      {/if}
                      </div>
                    </li>
                  {/each}
                </ul>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Minimalist Dark Footer Banner -->
      <div
        class="mt-6 rounded-[22px] bg-[#111317] text-white px-5 py-4 flex items-center justify-between gap-4 relative overflow-hidden"
      >
        <div class="flex items-center gap-3.5 relative z-10">
          <div
            class="w-10 h-10 rounded-[13px] bg-[#1C2027] border border-[#F5925B]/35 flex items-center justify-center shrink-0"
          >
            <Package class="w-5 h-5 text-[#F5925B]" />
          </div>
          <p
            class="text-[15px] sm:text-[16px] font-extrabold tracking-tight leading-snug"
          >
            Seguimos llevando lo que <span class="text-[#F5925B]">
              necesitás
            </span>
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
  {onToast}
  onCreated={(idReclamo) => {
    reclamoTarget = null;
    onOpenReclamoEnPerfil(idReclamo);
  }}
/>

<style>
  .ticket-recorte {
    --talon-x: 78px;
    -webkit-mask-image:
      radial-gradient(circle 8px at var(--talon-x) 0, transparent 7.5px, #000 8px),
      radial-gradient(circle 8px at var(--talon-x) 100%, transparent 7.5px, #000 8px);
    -webkit-mask-composite: source-in;
    mask-image:
      radial-gradient(circle 8px at var(--talon-x) 0, transparent 7.5px, #000 8px),
      radial-gradient(circle 8px at var(--talon-x) 100%, transparent 7.5px, #000 8px);
    mask-composite: intersect;
  }

  @media (min-width: 640px) {
    .ticket-recorte {
      --talon-x: 92px;
    }
  }
</style>
