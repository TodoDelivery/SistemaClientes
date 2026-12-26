<script lang="ts">
  import { onMount } from 'svelte';
  import { fade, fly, scale } from 'svelte/transition';
  import type { User } from '@supabase/supabase-js';
  import {
    ArrowRight,
    Bell,
    Briefcase,
    CheckCircle2,
    ClipboardList,
    Home,
    LayoutGrid,
    MapPin,
    Phone,
    ShieldCheck,
    Sparkles,
    Star,
    User as UserIcon,
    Wind,
    X
  } from 'lucide-svelte';
  import {
    supabase,
    type ClienteSesion,
    type DatosCotiz,
    type PedidoRow,
    type PreferenciaVehiculo,
    type UbicacionFavorita
  } from '$lib/services/supabase';
  import {
    armarClienteSesion,
    esPedidoEnCurso,
    formatearPesos,
    obtenerFilaCliente,
    sincronizarFotoCliente,
    primerNombre,
    telefonoPendiente
  } from '$lib/services/sesion';
  import { COTIZ_POR_DEFECTO, obtenerDatosCotizacion } from '$lib/services/cotizacion';
  import { sincronizarAvisos } from '$lib/services/avisosPush';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import AuthGate from '$lib/components/AuthGate.svelte';
  import LogoTD from '$lib/components/LogoTD.svelte';
  import SplashCortina from '$lib/components/SplashCortina.svelte';
  import { cadetesEnVivo, type ResumenFlotaViva } from '$lib/services/cadetesEnVivo.svelte';
  import QuickRideRequestCard, {
    type PuntoElegido
  } from '$lib/components/QuickRideRequestCard.svelte';
  import ActiveOrderView from '$lib/components/ActiveOrderView.svelte';
  import ActiveOrderFloatingButton, {
    type LaunchPoint
  } from '$lib/components/ActiveOrderFloatingButton.svelte';
  import OrdersView from '$lib/components/OrdersView.svelte';
  import WalletHistoryView from '$lib/components/WalletHistoryView.svelte';
  import NotificationsPopover from '$lib/components/NotificationsPopover.svelte';

  type TopNavTab = 'inicio' | 'pedidos' | 'perfil';
  type ViewKey = TopNavTab | 'pedido_activo';

  const MESES = [
    'Enero',
    'Febrero',
    'Marzo',
    'Abril',
    'Mayo',
    'Junio',
    'Julio',
    'Agosto',
    'Septiembre',
    'Octubre',
    'Noviembre',
    'Diciembre'
  ];

  // Auth & Session state
  let authChecking = $state(true);
  let splashVisible = $state(true);
  let splashLevantar = $state(false);
  let pendingUser = $state<User | null>(null);
  let oauthError = $state<string | null>(null);
  let cliente = $state<ClienteSesion | null>(null);

  // Navigation & UI state
  let activeTab = $state<ViewKey>('inicio');
  let lastStandardTab = $state<TopNavTab>('inicio');
  let mobilePreview = $state(false);
  let showNotifPanel = $state(false);
  let toastMessage = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Deep-link targets
  let focusReclamoId = $state<number | null>(null);
  let focusPhoneInProfile = $state(false);
  let autoFocusChatInOrder = $state(false);

  // Request form state
  let origin = $state<PuntoElegido | null>(null);
  let destination = $state<PuntoElegido | null>(null);
  let vehicleType = $state<PreferenciaVehiculo>('cercano');

  // Live Fleet, Tariffs & Orders
  let datosCotiz = $state<DatosCotiz>({ ...COTIZ_POR_DEFECTO });
  const presenceFleet = $derived<ResumenFlotaViva>(cadetesEnVivo.resumen);
  let serverFleet = $state<ResumenFlotaViva | null>(null);
  let orders = $state<PedidoRow[]>([]);
  let loadingOrders = $state(false);
  let selectedOrder = $state<PedidoRow | null>(null);

  let floatingLaunchPoint = $state<LaunchPoint | null>(null);
  let launchNonce = 0;

  // Flota efectiva: toma el máximo entre Presence en vivo y el conteo del servidor (si la RPC del Motor 2.0 está disponible)
  const effectiveFleet = $derived<ResumenFlotaViva>(
    serverFleet
      ? {
          auto: Math.max(presenceFleet.auto, serverFleet.auto),
          moto: Math.max(presenceFleet.moto, serverFleet.moto),
          bicicleta: Math.max(presenceFleet.bicicleta, serverFleet.bicicleta),
          total: Math.max(presenceFleet.total, serverFleet.total)
        }
      : presenceFleet
  );

  const activeOrders = $derived(orders.filter(esPedidoEnCurso));
  // Mientras sube la página y se pliega la tarjeta, el botón flotante espera: después aparece "volando"
  let lanzamientoPendiente = $state(false);
  const showFloatingOrderBtn = $derived(
    activeOrders.length > 0 && activeTab !== 'pedido_activo' && !lanzamientoPendiente
  );

  // Resumen mensual para la tarjeta del Inicio
  const resumenMes = $derived.by(() => {
    const hoy = new Date();
    const inicioMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1).getTime();
    const delMes = orders.filter((p) => new Date(p.fecha_pedido).getTime() >= inicioMes);
    const gasto = delMes
      .filter((p) => p.estado_pedido === 'entregado' || p.estado_pedido === 'rendido')
      .reduce((acc, p) => acc + (Number(p.coste_pedido) || 0), 0);
    return {
      nombreMes: MESES[hoy.getMonth()],
      cantidad: delMes.length,
      gasto
    };
  });

  const navItems: { id: TopNavTab; label: string }[] = [
    { id: 'inicio', label: 'Inicio' },
    { id: 'pedidos', label: 'Pedidos' },
    { id: 'perfil', label: 'Perfil' }
  ];

  const TAB_ORDER: TopNavTab[] = ['inicio', 'pedidos', 'perfil'];
  let tabScrollY = $state<Record<TopNavTab, number>>({ inicio: 0, pedidos: 0, perfil: 0 });
  let swipeContainerEl = $state<HTMLDivElement | null>(null);
  let swipeDragging = $state(false);
  let swipeAnimating = $state(false);
  let swipeOffsetPx = $state(0);
  let swipeDirection: 'none' | 'horizontal' | 'vertical' = 'none';
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let swipeSnapTimer: ReturnType<typeof setTimeout> | null = null;

  const isSwipingOrAnimating = $derived(
    activeTab !== 'pedido_activo' && (swipeDragging || swipeAnimating)
  );
  const activeTabIndex = $derived(
    activeTab === 'pedido_activo' ? 0 : Math.max(0, TAB_ORDER.indexOf(activeTab))
  );
  const trackTransformStyle = $derived.by(() => {
    if (!isSwipingOrAnimating) return '';
    const w = swipeContainerEl?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 375);
    const x = -activeTabIndex * w + swipeOffsetPx;
    return `transform: translate3d(${x}px, 0, 0);`;
  });

  function showToast(msg: string) {
    toastMessage = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage = null;
    }, 4200);
  }

  function navigateToTopTab(tab: TopNavTab) {
    if (typeof window !== 'undefined' && activeTab !== 'pedido_activo') {
      tabScrollY[activeTab] = window.scrollY;
    }
    lastStandardTab = tab;
    activeTab = tab;
    if (tab !== 'perfil') {
      focusReclamoId = null;
      focusPhoneInProfile = false;
    }
    autoFocusChatInOrder = false;
    if (typeof window !== 'undefined') {
      const targetY = tabScrollY[tab] || 0;
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      });
    }
  }

  function shouldIgnoreSwipe(target: EventTarget | null, clientX: number): boolean {
    if (activeTab === 'pedido_activo' || showNotifPanel || !cliente) return true;
    if (typeof window === 'undefined' || window.innerWidth >= 768) return true;
    if (clientX < 24 || clientX > window.innerWidth - 24) return true;
    if (target instanceof Element) {
      if (
        target.closest(
          '.maplibregl-map, .td-mapa, input, textarea, select, [contenteditable="true"], .sin-scrollbar, .overflow-x-auto, [role="dialog"], [aria-modal="true"]'
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function handleTouchStart(e: TouchEvent) {
    if (e.touches.length !== 1) {
      swipeDirection = 'vertical';
      return;
    }
    const t = e.touches[0];
    if (shouldIgnoreSwipe(e.target, t.clientX)) {
      swipeDirection = 'vertical';
      return;
    }
    if (swipeSnapTimer) {
      clearTimeout(swipeSnapTimer);
      swipeSnapTimer = null;
    }
    swipeAnimating = false;
    swipeDragging = false;
    swipeOffsetPx = 0;
    swipeDirection = 'none';
    touchStartX = t.clientX;
    touchStartY = t.clientY;
    touchStartTime = performance.now();
  }

  function handleTouchMove(e: TouchEvent) {
    if (e.touches.length !== 1 || swipeDirection === 'vertical') return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;

    if (swipeDirection === 'none') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        swipeDirection = 'vertical';
        return;
      }
      swipeDirection = 'horizontal';
      swipeDragging = true;
    }

    if (swipeDirection === 'horizontal') {
      e.preventDefault();
      const idx = activeTabIndex;
      const atLeftEdge = idx === 0 && dx > 0;
      const atRightEdge = idx === TAB_ORDER.length - 1 && dx < 0;
      swipeOffsetPx = atLeftEdge || atRightEdge ? dx * 0.22 : dx;
    }
  }

  function handleTouchEnd() {
    if (swipeDirection !== 'horizontal' || !swipeDragging) {
      swipeDirection = 'none';
      return;
    }
    swipeDragging = false;
    swipeDirection = 'none';

    const w = swipeContainerEl?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 375);
    const elapsed = Math.max(1, performance.now() - touchStartTime);
    const velocity = Math.abs(swipeOffsetPx) / elapsed;
    const idx = activeTabIndex;
    let targetIdx = idx;

    if ((swipeOffsetPx < -w * 0.3 || (swipeOffsetPx < -35 && velocity > 0.45)) && idx < TAB_ORDER.length - 1) {
      targetIdx = idx + 1;
    } else if ((swipeOffsetPx > w * 0.3 || (swipeOffsetPx > 35 && velocity > 0.45)) && idx > 0) {
      targetIdx = idx - 1;
    }

    swipeAnimating = true;
    swipeOffsetPx = 0;
    if (targetIdx !== idx) {
      navigateToTopTab(TAB_ORDER[targetIdx]);
    }

    if (swipeSnapTimer) clearTimeout(swipeSnapTimer);
    swipeSnapTimer = setTimeout(() => {
      swipeAnimating = false;
      swipeSnapTimer = null;
    }, 290);
  }

  async function openOrderById(idPedido: number, irAlChat = false) {
    let target = orders.find((o) => Number(o.id_pedido) === Number(idPedido)) || null;
    if (!target && cliente) {
      const { data } = await supabase
        .from('Pedidos')
        .select('*')
        .eq('id_pedido', idPedido)
        .eq('id_cliente', cliente.id_cliente)
        .maybeSingle();
      if (data) {
        target = data as PedidoRow;
        orders = [target, ...orders.filter((o) => o.id_pedido !== target!.id_pedido)];
      }
    }
    if (!target) {
      showToast(`No encontramos el pedido #${idPedido}.`);
      return;
    }
    if (activeTab !== 'pedido_activo') {
      lastStandardTab = activeTab;
    }
    selectedOrder = target;
    autoFocusChatInOrder = irAlChat;
    activeTab = 'pedido_activo';
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function openOrderView(pedido: PedidoRow) {
    if (activeTab !== 'pedido_activo') {
      lastStandardTab = activeTab;
    }
    selectedOrder = pedido;
    autoFocusChatInOrder = false;
    activeTab = 'pedido_activo';
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function handleDeepLinkUrl(rawUrl: string) {
    try {
      const u = new URL(rawUrl, window.location.origin);
      const idPed = Number(u.searchParams.get('id_pedido'));
      const chat = u.searchParams.get('chat') === '1';
      const idRec = Number(u.searchParams.get('reclamo'));

      if (idPed) {
        void openOrderById(idPed, chat);
        return;
      }
      if (idRec) {
        focusReclamoId = idRec;
        navigateToTopTab('perfil');
        return;
      }
      if (u.hash === '#telefono') {
        focusPhoneInProfile = true;
        navigateToTopTab('perfil');
      }
    } catch {
      // url inválida
    }
  }

  async function cargarPedidosCliente(idCliente: string, silencioso = false) {
    if (!silencioso) loadingOrders = true;
    try {
      const { data, error } = await supabase
        .from('Pedidos')
        .select('*')
        .eq('id_cliente', idCliente)
        .order('fecha_pedido', { ascending: false })
        .limit(50);

      if (error) throw error;
      const lista = (data as PedidoRow[]) || [];
      orders = lista;

      if (selectedOrder) {
        const actualizado = lista.find((o) => o.id_pedido === selectedOrder!.id_pedido);
        if (actualizado) selectedOrder = actualizado;
      }
    } catch (err) {
      console.error('Error cargando pedidos del cliente:', err);
      if (!silencioso) showToast('No pudimos cargar tus pedidos.');
    } finally {
      loadingOrders = false;
    }
  }

  async function consultarFlotaServidor() {
    try {
      const { data, error } = await supabase.rpc('cadetes_conectados_por_vehiculo');
      if (!error && data && typeof data === 'object') {
        const d = data as Record<string, any>;
        serverFleet = {
          auto: Number(d.auto) || 0,
          moto: Number(d.moto) || 0,
          bicicleta: Number(d.bicicleta) || 0,
          total: Number(d.total) || 0
        };
      }
    } catch {
      // Si la migración Motor 2.0 todavía no se aplicó, usa Presence normalmente
    }
  }

  function upsertOrderInList(fila: PedidoRow) {
    const idx = orders.findIndex((o) => Number(o.id_pedido) === Number(fila.id_pedido));
    if (idx === -1) {
      orders = [fila, ...orders];
    } else {
      const prev = orders[idx];
      const merged = { ...prev, ...fila };
      orders = orders.map((o, i) => (i === idx ? merged : o));

      // Si cambió de estado un pedido que NO está abierto en ActiveOrderView, avisar igual
      if (
        prev.estado_pedido !== merged.estado_pedido &&
        (activeTab !== 'pedido_activo' || selectedOrder?.id_pedido !== merged.id_pedido)
      ) {
        if (merged.estado_pedido === 'asignado') {
          showToast(`¡Pedido #${merged.id_pedido} tiene cadete asignado!`);
          void notificationsStore.pushLocal({
            tag: `pedido-${merged.id_pedido}`,
            title: `¡Ya tenés cadete! · Pedido #${merged.id_pedido}`,
            body: 'Tu cadete va camino a retirar el envío.',
            url: `/?id_pedido=${merged.id_pedido}`
          });
        } else if (merged.estado_pedido === 'en_camino_entrega') {
          showToast(`Pedido #${merged.id_pedido} ya va en camino.`);
          void notificationsStore.pushLocal({
            tag: `pedido-${merged.id_pedido}`,
            title: `Pedido #${merged.id_pedido} en camino`,
            body: 'Tu cadete retiró el paquete y va hacia la entrega.',
            url: `/?id_pedido=${merged.id_pedido}`
          });
        } else if (merged.estado_pedido === 'entregado') {
          showToast(`¡Pedido #${merged.id_pedido} entregado!`);
          void notificationsStore.pushLocal({
            tag: `pedido-${merged.id_pedido}`,
            title: `¡Pedido #${merged.id_pedido} entregado!`,
            body: 'Tu envío fue entregado con éxito.',
            url: `/?id_pedido=${merged.id_pedido}`
          });
        } else if (merged.estado_pedido === 'cancelado') {
          showToast(
            `Pedido #${merged.id_pedido} cancelado: ${merged.motivo_cancelacion || 'sin disponibilidad'}`
          );
          void notificationsStore.pushLocal({
            tag: `pedido-${merged.id_pedido}`,
            title: `Pedido #${merged.id_pedido} cancelado`,
            body: merged.motivo_cancelacion || 'El pedido fue cancelado.',
            url: `/?id_pedido=${merged.id_pedido}`
          });
        }
      }
    }

    if (selectedOrder && Number(selectedOrder.id_pedido) === Number(fila.id_pedido)) {
      selectedOrder = { ...selectedOrder, ...fila };
    }
  }

  async function resolverUsuarioAutenticado(user: User) {
    try {
      const fila = await obtenerFilaCliente(user.id);
      if (!fila) {
        cliente = null;
        pendingUser = user;
        return;
      }
      pendingUser = null;
      const sesion = armarClienteSesion(user, fila);
      cliente = sesion;

      void sincronizarFotoCliente(user, fila.foto_cliente);
      void notificationsStore.init(sesion.id_cliente);
      void sincronizarAvisos();
      datosCotiz = await obtenerDatosCotizacion();
      void consultarFlotaServidor();
      await cargarPedidosCliente(sesion.id_cliente);

      // Procesar query params iniciales (?id_pedido=..., ?reclamo=..., #telefono)
      if (typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
        const params = new URLSearchParams(window.location.search);
        if (
          params.has('id_pedido') ||
          params.has('reclamo') ||
          window.location.hash === '#telefono'
        ) {
          handleDeepLinkUrl(window.location.href);
        }
      }
    } catch (err) {
      console.error('Error al cargar perfil de Clientes:', err);
      showToast('Error de conexión al verificar tu perfil.');
    }
  }

  // Suscripciones globales de tiempo real cuando hay cliente en sesión
  $effect(() => {
    const idCli = cliente?.id_cliente;
    if (!idCli) return;

    // Cadetes conectados (Presence): pines en el mapa de pedir y conteo por vehículo
    cadetesEnVivo.iniciar(idCli);

    const canalPedidos = supabase
      .channel(`pedidos-globales-${idCli}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'Pedidos',
          filter: `id_cliente=eq.${idCli}`
        },
        (payload) => {
          if (payload.new && typeof payload.new === 'object' && 'id_pedido' in payload.new) {
            upsertOrderInList(payload.new as PedidoRow);
          }
        }
      )
      .subscribe();

    const canalTarifas = supabase
      .channel('tarifas-datos-cotiz')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'Datos_cotiz' },
        async () => {
          datosCotiz = await obtenerDatosCotizacion();
        }
      )
      // Recargos por vehículo que la central edita en Dashboard-Admin → Zonas y Tarifas
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'Recargos_vehiculos' },
        async () => {
          datosCotiz = await obtenerDatosCotizacion();
        }
      )
      .subscribe();

    const intervalo = setInterval(() => {
      void obtenerDatosCotizacion().then((c) => (datosCotiz = c));
      void consultarFlotaServidor();
    }, 45000);

    const alVolver = () => {
      if (document.visibilityState === 'visible') {
        void cargarPedidosCliente(idCli, true);
        void obtenerDatosCotizacion().then((c) => (datosCotiz = c));
        void consultarFlotaServidor();
      }
    };
    document.addEventListener('visibilitychange', alVolver);

    return () => {
      clearInterval(intervalo);
      document.removeEventListener('visibilitychange', alVolver);
      void supabase.removeChannel(canalPedidos);
      void supabase.removeChannel(canalTarifas);
      cadetesEnVivo.detener();
    };
  });

  onMount(() => {
    // Registrar Service Worker para PWA y notificaciones Web Push
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('[PWA] No se pudo registrar /sw.js:', err);
      });
    }

    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const queryParams = new URLSearchParams(window.location.search);
    const errDesc = hashParams.get('error_description') || queryParams.get('error_description');
    if (errDesc) {
      oauthError = errDesc;
    }

    // La cortina del molino queda al menos 2,1 s (como en la UI vieja) y se levanta cuando ya se sabe la sesión
    const tiempoSplash = new Promise((r) => setTimeout(r, 2100));
    (async () => {
      try {
        const {
          data: { session }
        } = await supabase.auth.getSession();
        if (session?.user) {
          await resolverUsuarioAutenticado(session.user);
        }
      } finally {
        authChecking = false;
        await tiempoSplash;
        splashLevantar = true;
      }
    })();

    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((evento, session) => {
      if (evento === 'SIGNED_IN' && session?.user) {
        if (!cliente || cliente.id_cliente !== session.user.id) {
          void resolverUsuarioAutenticado(session.user);
        }
      } else if (evento === 'SIGNED_OUT') {
        cliente = null;
        pendingUser = null;
        orders = [];
        selectedOrder = null;
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  });

  function esperarArriba(maxMs = 1100): Promise<void> {
    return new Promise((resolve) => {
      const inicio = performance.now();
      const mirar = () => {
        if (window.scrollY <= 2 || performance.now() - inicio > maxMs) resolve();
        else requestAnimationFrame(mirar);
      };
      requestAnimationFrame(mirar);
    });
  }

  async function lanzarDesdeArriba(launchCoords: { x: number; y: number }) {
    lanzamientoPendiente = true;
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reducido ? 'auto' : 'smooth' });
    await esperarArriba();
    // Que termine de plegarse el formulario en el resumen (slide de 340 ms)
    await new Promise((r) => setTimeout(r, reducido ? 0 : 380));

    const tarjeta = document.querySelector<HTMLElement>('[data-pedido-creado]');
    const r = tarjeta?.getBoundingClientRect();
    const punto =
      r && r.bottom > 0 && r.top < window.innerHeight
        ? { x: r.left + r.width / 2, y: Math.max(r.top + 40, Math.min(r.top + r.height / 2, window.innerHeight - 140)) }
        : launchCoords;

    launchNonce += 1;
    floatingLaunchPoint = { x: punto.x, y: punto.y, nonce: launchNonce };
    lanzamientoPendiente = false;
  }

  function handleOrderCreated(creado: PedidoRow, launchCoords: { x: number; y: number }) {
    upsertOrderInList(creado);
    void lanzarDesdeArriba(launchCoords);
    // Como el demo: se queda en Inicio y el pedido "vuela" desde el botón hasta el botón flotante
    // (la animación solo corre si el flotante está visible, o sea fuera de la vista del pedido)
    selectedOrder = creado;
    showToast(`Pedido #${creado.id_pedido} creado. Buscando cadete disponible…`);
  }

  function usarFavoritaRapidaDesdeInicio(fav: UbicacionFavorita) {
    const zona = [fav.direccion, fav.zona].filter(Boolean).join(', ');
    const pt: PuntoElegido = {
      lat: fav.lat,
      lng: fav.lng,
      direccion: { titulo: fav.nombre, zona }
    };
    if (!origin) {
      origin = pt;
      showToast(`"${fav.nombre}" elegida como punto de retiro.`);
    } else {
      destination = pt;
      showToast(`"${fav.nombre}" elegida como destino de entrega.`);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
</script>

{#if splashVisible}
  <SplashCortina levantar={splashLevantar} onLevantada={() => (splashVisible = false)} />
{/if}

{#if authChecking}
  <div class="min-h-screen bg-[#EFECE7]"></div>
{:else if !cliente}
  <AuthGate
    {pendingUser}
    {oauthError}
    onProfileCompleted={async () => {
      if (pendingUser) await resolverUsuarioAutenticado(pendingUser);
    }}
    onSignedOut={() => {
      pendingUser = null;
      cliente = null;
    }}
  />
{:else}
  <div class="min-h-screen bg-[#EFECE7] text-[#111317] pb-24">
    <!-- Top High-Contrast Minimal Luxury Navigation Bar (3 Sections: Inicio, Pedidos, Perfil) -->
    <header class="sticky top-0 z-40 bg-[#EFECE7]/92 backdrop-blur-xl border-b border-[#DDD6CC]">
      <div class="max-w-[1280px] mx-auto px-4 sm:px-6 h-[74px] flex items-center justify-between gap-4">
        <!-- Brand Identity -->
        <div class="flex items-center gap-3">
          <button
            type="button"
            onclick={() => navigateToTopTab('inicio')}
            class="flex items-center gap-2.5 cursor-pointer group"
          >
            <LogoTD class="w-10 h-10 rounded-[14px] group-hover:scale-105 transition-transform" />
            <div class="text-left">
              <span class="block text-[16.5px] font-extrabold tracking-tight text-[#111317] leading-none">
                Todo<span class="text-[#B33F11]">Delivery</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#4B4640] mt-1">
                <span class="w-1.5 h-1.5 rounded-full bg-[#CC4F1C]"></span>
                Pico Truncado · SC
              </span>
            </div>
          </button>
        </div>

        <!-- Center Navigation Pills -->
        <nav class="hidden md:flex items-center bg-white p-1.5 rounded-full border border-[#D8D1C8] shadow-[0_4px_16px_rgba(17,19,23,0.06)]">
          {#each navItems as item (item.id)}
            {@const active = activeTab === item.id}
            <button
              type="button"
              onclick={() => navigateToTopTab(item.id)}
              class={`relative px-5 py-2 rounded-full text-[13px] font-bold transition-all duration-200 flex items-center gap-2 cursor-pointer ${
                active ? 'bg-[#111317] text-white shadow-xs' : 'text-[#3D3833] hover:text-[#111317]'
              }`}
            >
              <span class="relative z-10 flex items-center gap-2">
                <span class={active ? 'text-[#F5925B]' : 'text-[#554F49]'}>
                  {#if item.id === 'inicio'}
                    <LayoutGrid class="w-4 h-4" />
                  {:else if item.id === 'pedidos'}
                    <ClipboardList class="w-4 h-4" />
                  {:else}
                    <UserIcon class="w-4 h-4" />
                  {/if}
                </span>
                {item.label}
                {#if item.id === 'pedidos' && activeOrders.length > 0}
                  <span class="min-w-5 h-5 px-1.5 rounded-full bg-[#CC4F1C] text-white text-[10.5px] font-extrabold flex items-center justify-center tabular-nums">
                    {activeOrders.length}
                  </span>
                {/if}
              </span>
            </button>
          {/each}
        </nav>

        <!-- Right Pill Controls -->
        <div class="flex items-center gap-2 relative">
          <button
            type="button"
            onclick={() => (showNotifPanel = !showNotifPanel)}
            class="relative inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-white border border-[#D8D1C8] text-[12.5px] font-bold text-[#111317] hover:border-[#CC4F1C] transition-colors shadow-2xs cursor-pointer"
          >
            <Bell class="w-3.5 h-3.5 text-[#111317]" />
            <span class="hidden sm:inline">Notificaciones</span>
            {#if notificationsStore.unreadCount > 0}
              <span class="min-w-5 h-5 px-1 rounded-full bg-[#CC4F1C] text-white text-[10.5px] font-black flex items-center justify-center ring-2 ring-white tabular-nums">
                {notificationsStore.unreadCount > 9 ? '9+' : notificationsStore.unreadCount}
              </span>
            {/if}
          </button>

          <!-- Bandeja de Notificaciones Push recibidas (con eliminar / limpiar todas) -->
          <NotificationsPopover
            open={showNotifPanel}
            onClose={() => (showNotifPanel = false)}
            onNavigateUrl={handleDeepLinkUrl}
            onToast={showToast}
          />
        </div>
      </div>

      <!-- Mobile subnav -->
      <div class="flex md:hidden items-center justify-around px-3 py-2 bg-white border-t border-[#DDD6CC]">
        {#each navItems as item (item.id)}
          {@const active = activeTab === item.id}
          <button
            type="button"
            onclick={() => navigateToTopTab(item.id)}
            class={`px-4 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 ${
              active ? 'bg-[#111317] text-white' : 'text-[#3D3833]'
            }`}
          >
            <span class={active ? 'text-[#F5925B]' : ''}>
              {#if item.id === 'inicio'}
                <LayoutGrid class="w-4 h-4" />
              {:else if item.id === 'pedidos'}
                <ClipboardList class="w-4 h-4" />
              {:else}
                <UserIcon class="w-4 h-4" />
              {/if}
            </span>
            {item.label}
            {#if item.id === 'pedidos' && activeOrders.length > 0}
              <span class="min-w-4 h-4 px-1 rounded-full bg-[#CC4F1C] text-white text-[10px] font-extrabold flex items-center justify-center">
                {activeOrders.length}
              </span>
            {/if}
          </button>
        {/each}
      </div>
    </header>

    <!-- Main Content Container -->
    <main
      class={`mx-auto px-4 sm:px-6 pt-6 transition-all duration-300 ${
        mobilePreview
          ? 'max-w-[430px] my-6 bg-[#EFECE7] rounded-[44px] border-[8px] border-[#111317] shadow-[0_30px_80px_rgba(17,19,23,0.28)] py-6 overflow-hidden'
          : 'max-w-[1280px]'
      }`}
    >
      {#if activeTab === 'inicio' || activeTab === 'perfil'}
        <div class="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 class="text-[24px] sm:text-[28px] font-extrabold tracking-tight text-[#111317] leading-tight">
              {#if activeTab === 'inicio'}
                Hola{primerNombre(cliente.nombre_cliente) ? `, ${primerNombre(cliente.nombre_cliente)}` : ''}
              {:else}
                Mi Perfil y Cuenta
              {/if}
            </h1>
            <p class="text-[13.5px] font-medium text-[#4B4640] mt-1">
              {#if activeTab === 'inicio'}
                {activeOrders.length > 0
                  ? `Tenés ${activeOrders.length === 1 ? '1 envío activo' : `${activeOrders.length} envíos activos`}. Podés seguirlos en vivo o pedir otro.`
                  : 'Cotizá tu envío al instante en Pico Truncado y seguilo en vivo por GPS.'}
              {:else}
                Gestioná tus datos, ubicaciones favoritas, notificaciones push y reclamos.
              {/if}
            </p>
          </div>

          {#if activeTab === 'inicio'}
          <div class="flex items-center gap-2">
            <span class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white border border-[#D8D1C8] text-[12px] font-bold text-[#111317] tabular-nums shadow-2xs">
              <span
                class={`w-2 h-2 rounded-full ${
                  effectiveFleet.total > 0 ? 'bg-[#16A34A] animate-pulse' : 'bg-[#6B7280]'
                }`}
              ></span>
              {effectiveFleet.total === 1
                ? '1 cadete conectado'
                : `${effectiveFleet.total} cadetes conectados`}
            </span>
          </div>
          {/if}
        </div>
      {/if}

      <!-- Aviso si falta cargar teléfono real -->
      {#if activeTab === 'inicio' && telefonoPendiente(cliente.telefono_cliente)}
        <button
          type="button"
          onclick={() => {
            focusPhoneInProfile = true;
            navigateToTopTab('perfil');
          }}
          class="mb-5 w-full max-w-[820px] mx-auto flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-left cursor-pointer shadow-2xs"
        >
          <span class="flex items-center gap-2.5 text-[13px] font-bold">
            <Phone class="w-4 h-4 text-[#D97706] shrink-0" />
            <span>Cargá tu teléfono para que el cadete pueda llamarte al llegar</span>
          </span>
          <span class="text-[12px] font-extrabold text-[#B45309] shrink-0">Completar →</span>
        </button>
      {/if}

      <!-- Active View Content -->
      {#if activeTab === 'pedido_activo' && selectedOrder}
        <ActiveOrderView
          {cliente}
          initialOrder={selectedOrder}
          {activeOrders}
          autoFocusChat={autoFocusChatInOrder}
          onSelectOrder={(ord) => (selectedOrder = ord)}
          onOrderUpdated={upsertOrderInList}
          onBack={() => (activeTab = lastStandardTab)}
          onGoNewOrder={() => navigateToTopTab('inicio')}
          onGoOrdersList={() => navigateToTopTab('pedidos')}
          onOpenReclamoEnPerfil={(idRec) => {
            focusReclamoId = idRec;
            navigateToTopTab('perfil');
          }}
          onToast={showToast}
        />
      {:else}
        <div
          bind:this={swipeContainerEl}
          ontouchstart={handleTouchStart}
          ontouchmove={handleTouchMove}
          ontouchend={handleTouchEnd}
          ontouchcancel={handleTouchEnd}
          class={isSwipingOrAnimating ? 'overflow-hidden' : ''}
        >
          <div
            style={trackTransformStyle}
            class={isSwipingOrAnimating
              ? `flex items-start ${swipeAnimating && !swipeDragging ? 'transition-transform duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)]' : ''}`
              : ''}
          >
            <!-- PANEL 1: INICIO -->
            <div
              inert={activeTab !== 'inicio'}
              class={isSwipingOrAnimating
                ? 'w-full shrink-0'
                : activeTab === 'inicio'
                  ? 'block'
                  : 'hidden'}
            >
              <div class="space-y-6">
          <!-- FORMULARIO DE PEDIDO + BANNER DE PEDIDOS EN CURSO -->
          <div class={mobilePreview ? 'w-full' : 'max-w-[820px] mx-auto'}>
            <QuickRideRequestCard
              {cliente}
              {datosCotiz}
              fleet={effectiveFleet}
              {activeOrders}
              {orders}
              {origin}
              {destination}
              {vehicleType}
              onChangeOrigin={(p) => (origin = p)}
              onChangeDestination={(p) => (destination = p)}
              onChangeVehicleType={(t) => (vehicleType = t)}
              onFavoritasUpdated={(favs) => (cliente = cliente ? { ...cliente, favoritas: favs } : null)}
              onOrderCreated={handleOrderCreated}
              onOpenActiveOrder={(id) => void openOrderById(id)}
              onToast={showToast}
            />
          </div>

          <!-- SECCIÓN INFERIOR: FAVORITAS EN 1 CLIC + RESUMEN MENSUAL + TARJETAS INFORMATIVAS -->
          <div
            class={`grid gap-5 items-stretch ${
              mobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
            }`}
          >
            <!-- Carbon Obsidian Card — Ubicaciones Favoritas + Resumen del Mes -->
            <div
              class={`${
                mobilePreview ? 'col-span-1' : 'lg:col-span-5'
              } rounded-[30px] bg-[#111317] text-white p-5 sm:p-6 border border-white/10 shadow-[0_14px_38px_rgba(17,19,23,0.16)] relative overflow-hidden flex flex-col gap-4`}
            >
              <div class="absolute -right-12 -bottom-12 w-44 h-44 rounded-full bg-[#CC4F1C]/16 blur-2xl pointer-events-none"></div>

              <div class="space-y-3 relative z-10">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-bold uppercase tracking-[0.15em] text-[#F5925B]">
                    TUS FAVORITAS · 1 CLIC
                  </span>
                  <button
                    type="button"
                    onclick={() => navigateToTopTab('perfil')}
                    class="text-[11.5px] font-bold text-white/75 hover:text-[#FBB086] cursor-pointer"
                  >
                    Administrar →
                  </button>
                </div>

                {#if cliente.favoritas.length === 0}
                  <div class="rounded-2xl bg-white/[0.06] border border-white/10 p-4 text-[12.5px] text-white/75">
                    Guardá tu casa, trabajo o comercios frecuentes desde tu <strong>Perfil</strong> o con la estrella <Star class="w-3.5 h-3.5 inline text-[#F5925B]" /> al elegir una dirección.
                  </div>
                {:else}
                  <div class="divide-y divide-white/12">
                    {#each cliente.favoritas.slice(0, 4) as fav (fav.id)}
                      <button
                        type="button"
                        onclick={() => usarFavoritaRapidaDesdeInicio(fav)}
                        class="w-full py-3.5 first:pt-1 last:pb-1 flex items-center justify-between gap-4 text-left group cursor-pointer"
                      >
                        <div class="flex items-center gap-3 min-w-0">
                          <span class="w-9 h-9 rounded-xl bg-white/10 text-[#F5925B] flex items-center justify-center shrink-0">
                            {#if fav.tipo === 'casa'}
                              <Home class="w-4 h-4" />
                            {:else if fav.tipo === 'trabajo'}
                              <Briefcase class="w-4 h-4" />
                            {:else}
                              <MapPin class="w-4 h-4" />
                            {/if}
                          </span>
                          <div class="min-w-0">
                            <p class="text-[15px] font-bold text-white group-hover:text-[#FBB086] transition-colors truncate">
                              {fav.nombre}
                            </p>
                            <p class="text-[11.5px] font-medium text-white/65 truncate">
                              {[fav.direccion, fav.zona].filter(Boolean).join(', ') || 'Pico Truncado'}
                            </p>
                          </div>
                        </div>
                        <span class="w-9 h-9 rounded-full bg-white/14 group-hover:bg-[#CC4F1C] text-white flex items-center justify-center shrink-0 transition-all">
                          <ArrowRight class="w-4 h-4" />
                        </span>
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>

              <!-- Resumen mensual integrado (igual que home.html) -->
              <button
                type="button"
                onclick={() => navigateToTopTab('pedidos')}
                class="relative z-10 mt-2 rounded-2xl bg-white/[0.08] hover:bg-white/[0.13] border border-white/12 px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
              >
                <div>
                  <span class="block text-[10.5px] font-bold uppercase tracking-wider text-[#F5925B]">
                    Resumen de {resumenMes.nombreMes}
                  </span>
                  <span class="text-[13px] font-semibold text-white/85">
                    <strong class="font-extrabold text-white">{resumenMes.cantidad}</strong> pedidos este mes
                  </span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-[16px] font-extrabold text-white tabular-nums">
                    {formatearPesos(resumenMes.gasto)}
                  </span>
                  <ArrowRight class="w-4 h-4 text-[#F5925B]" />
                </div>
              </button>
            </div>

            <!-- Marketing Read-Only Card 1 -->
            <article
              class={`${
                mobilePreview ? 'col-span-1' : 'lg:col-span-4'
              } rounded-[30px] bg-[#FDF5F0] p-5 sm:p-6 border border-[#E5CEBF] shadow-[0_10px_30px_rgba(17,19,23,0.05)] flex flex-col justify-between gap-4 select-none`}
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-bold uppercase tracking-[0.15em] text-[#9A330B]">
                  TODO DELIVERY · PICO TRUNCADO
                </span>
                <span class="inline-flex items-center gap-1 text-[11px] font-bold text-[#111317] bg-white border border-[#E5D5CA] px-2.5 py-1 rounded-full shadow-2xs">
                  <Sparkles class="w-3 h-3 text-[#B33F11]" />
                  En vivo
                </span>
              </div>

              <div class="overflow-hidden rounded-[20px] ring-1 ring-[#111317]/12 shadow-sm bg-[#111317]/5">
                <img
                  src="/cars/imageflota.jpg"
                  alt="Flota local en Pico Truncado"
                  class="w-full h-[155px] object-cover object-center select-none"
                />
              </div>

              <div class="space-y-2.5">
                <h2 class="text-[19px] font-extrabold tracking-tight text-[#111317] leading-snug">
                  Tus envíos, al instante
                </h2>
                <p class="text-[13px] font-medium text-[#433A34] leading-relaxed">
                  Pedí todos los envíos simultáneos que necesites y seguí a cada cadete en el mapa en tiempo real con chat integrado.
                </p>
                <div class="flex flex-wrap items-center gap-1.5 pt-1">
                  <span class="text-[11px] font-bold text-[#9A330B] bg-white border border-[#E7C7B2] px-2.5 py-1 rounded-full">
                    Tarifa clara antes de pedir
                  </span>
                  <span class="text-[11px] font-bold text-[#3D3833] bg-white/90 border border-[#E5D9CF] px-2.5 py-1 rounded-full">
                    Cadetes locales
                  </span>
                </div>
              </div>
            </article>

            <!-- Marketing Read-Only Card 2 -->
            <article
              class={`${
                mobilePreview ? 'col-span-1' : 'lg:col-span-3'
              } rounded-[30px] bg-white p-5 sm:p-6 border border-[#DED8D0] shadow-[0_10px_30px_rgba(17,19,23,0.05)] flex flex-col justify-between gap-4 select-none`}
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-bold uppercase tracking-[0.15em] text-[#4B4640]">
                  FLOTA MULTIVEHÍCULO
                </span>
                <span class="text-[10.5px] font-bold uppercase tracking-wider text-[#9A330B] bg-[#FDF2EA] border border-[#EBB897] px-2.5 py-0.5 rounded-full">
                  Express
                </span>
              </div>

              <div class="overflow-hidden rounded-[20px] ring-1 ring-[#111317]/12 shadow-sm bg-[#111317]/5">
                <img
                  src="/cars/image_b9dac5fe.jpg"
                  alt="Servicio de delivery express"
                  class="w-full h-[155px] object-cover object-[center_32%] select-none"
                />
              </div>

              <div class="space-y-2">
                <h2 class="text-[19px] font-extrabold tracking-tight text-[#111317] leading-snug">
                  Auto, moto o bici
                </h2>
                <p class="text-[13px] font-medium text-[#433E39] leading-relaxed">
                  Elegí el vehículo ideal para tu envío o pedí el cadete más cercano disponible. Ves el monto final antes de confirmar.
                </p>
              </div>
            </article>
                </div>
              </div>
            </div>

            <!-- PANEL 2: PEDIDOS -->
            <div
              inert={activeTab !== 'pedidos'}
              class={isSwipingOrAnimating
                ? 'w-full shrink-0'
                : activeTab === 'pedidos'
                  ? 'block'
                  : 'hidden'}
            >
              <OrdersView
                {orders}
                loading={loadingOrders}
                {mobilePreview}
                onRefresh={() => {
                  if (cliente) return cargarPedidosCliente(cliente.id_cliente);
                }}
                onOpenOrderDetail={openOrderView}
                onGoNewOrder={() => navigateToTopTab('inicio')}
                onOpenReclamoEnPerfil={(idRec) => {
                  focusReclamoId = idRec;
                  navigateToTopTab('perfil');
                }}
                onToast={showToast}
              />
            </div>

            <!-- PANEL 3: PERFIL -->
            <div
              inert={activeTab !== 'perfil'}
              class={isSwipingOrAnimating
                ? 'w-full shrink-0'
                : activeTab === 'perfil'
                  ? 'block'
                  : 'hidden'}
            >
              <WalletHistoryView
                {cliente}
                {orders}
                initialReclamoId={focusReclamoId}
                focusPhoneField={focusPhoneInProfile}
                onClienteUpdated={(nuevo) => (cliente = nuevo)}
                onOpenOrderById={(idPed) => void openOrderById(idPed)}
                onSignedOut={() => {
                  cliente = null;
                  orders = [];
                  selectedOrder = null;
                }}
                onToast={showToast}
              />
            </div>
          </div>
        </div>
      {/if}
    </main>

    <!-- GLOBAL FLOATING ACTIVE ORDER BUTTON -->
    <ActiveOrderFloatingButton
      visible={showFloatingOrderBtn}
      launchPoint={floatingLaunchPoint}
      {activeOrders}
      onOpen={(idPed) => {
        if (idPed) void openOrderById(idPed);
        else if (activeOrders[0]) openOrderView(activeOrders[0]);
      }}
    />

    <!-- Toast Global -->
    {#if toastMessage}
      <div
        transition:fly={{ y: 20, duration: 220 }}
        role="status"
        class="fixed bottom-6 left-6 z-50 max-w-[360px] rounded-[20px] bg-[#111317] text-white px-4 py-3 border border-white/15 shadow-[0_16px_38px_rgba(17,19,23,0.32)] flex items-center gap-2.5"
      >
        <CheckCircle2 class="w-4 h-4 text-[#F5925B] shrink-0" />
        <p class="text-[12.5px] font-semibold text-white/95 leading-snug">{toastMessage}</p>
      </div>
    {/if}

  </div>
{/if}
