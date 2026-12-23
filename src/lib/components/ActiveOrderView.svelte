<script lang="ts">
  import { untrack } from 'svelte';
  import { fade, fly, scale } from 'svelte/transition';
  import {
    ArrowLeft,
    Banknote,
    Bell,
    Bike,
    Car,
    CheckCircle2,
    Clock,
    Flag,
    MapPin,
    MessageSquareText,
    Package,
    Phone,
    Search,
    Send,
    ShieldCheck,
    Sparkles,
    XCircle
  } from 'lucide-svelte';
  import {
    SUPABASE_ANON_KEY,
    SUPABASE_URL,
    supabase,
    urlFotoCadete,
    type CadeteInfo,
    type ClienteSesion,
    type EstadoPedido,
    type MensajeChat,
    type PedidoRow,
    type PreferenciaVehiculo
  } from '$lib/services/supabase';
  import {
    ESTADOS_BUSQUEDA,
    ESTADOS_OFERTA,
    cancelarBusquedaPorCliente,
    textoBusqueda
  } from '$lib/services/busqueda';
  import {
    ESTADOS_FINALES,
    estadoUI,
    formatearFechaPedido,
    formatearPesos,
    iniciales,
    textoPaquete
  } from '$lib/services/sesion';
  import { calcularDistanciaKm, direccionDeCoords } from '$lib/services/direcciones';
  import { crearHistorialChat } from '$lib/services/chatPedido';
  import { vigilarConexion, type CalidadSenal } from '$lib/services/resumenViaje';
  import {
    activarAvisos,
    dijoAhoraNo,
    permisoAvisos,
    recordarAhoraNo,
    sincronizarAvisos
  } from '$lib/services/avisosPush';
  import FotoPerfil from './FotoPerfil.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import TrackingMap from './TrackingMap.svelte';
  import QuickReclamoModal from './QuickReclamoModal.svelte';

  interface Props {
    cliente: ClienteSesion;
    initialOrder: PedidoRow;
    activeOrders: PedidoRow[];
    autoFocusChat?: boolean;
    onSelectOrder: (pedido: PedidoRow) => void;
    onOrderUpdated: (pedido: PedidoRow) => void;
    onBack: () => void;
    onGoNewOrder: () => void;
    onGoOrdersList: () => void;
    onOpenReclamoEnPerfil: (idReclamo: number) => void;
    onToast: (msg: string) => void;
  }

  let {
    cliente,
    initialOrder,
    activeOrders,
    autoFocusChat = false,
    onSelectOrder,
    onOrderUpdated,
    onBack,
    onGoNewOrder,
    onGoOrdersList,
    onOpenReclamoEnPerfil,
    onToast
  }: Props = $props();

  const ESTADOS_CON_CADETE: EstadoPedido[] = [
    'asignado',
    'en_camino_entrega',
    'entregado',
    'rendido'
  ];
  const ESTADOS_CHAT: EstadoPedido[] = ['asignado', 'en_camino_entrega'];
  const ESTADOS_CANCELABLES_CON_CADETE: EstadoPedido[] = ['asignado'];
  const ETAPA_ESTADO: Record<string, number> = {
    pendiente: 0,
    libre: 0,
    en_confirmacion: 0,
    en_cola: 0,
    asignado: 1,
    en_camino_entrega: 2,
    entregado: 3,
    rendido: 4,
    cancelado: 5
  };
  const PASOS = ['Buscando', 'Asignado', 'En camino', 'Entregado'];
  const RESPUESTAS_RAPIDAS = [
    'Ya salgo',
    'Estoy esperando afuera',
    '¿Cuánto falta?',
    'Tocá el timbre'
  ];
  const CLAVE_COPIA = 'td_seguimiento_ultimo';

  let pedido = $state<PedidoRow>(untrack(() => ({ ...initialOrder })));
  let direccionOrg = $state('Buscando la dirección…');
  let direccionDest = $state('Buscando la dirección…');

  let cadeteDatos = $state<{
    id: number;
    nombre: string;
    vehiculo: string;
    patente: string;
    telefono: string;
    foto: string;
  } | null>(null);
  let nombreOfertado = $state('');
  const cacheNombresOfertados = new Map<number, string>();

  let cadetePos = $state<{ lat: number; lng: number; heading: number | null; t: number } | null>(
    null
  );
  let gpsSpeedKmh = $state<number | null>(null);
  let gpsSecondsAgo = $state<number | null>(null);

  let busquedaTick = $state(0);
  let senalRed = $state<CalidadSenal>('buena');
  let ultimaActualizacion = $state(Date.now());
  let channelStatus = $state<'CONNECTING' | 'SUBSCRIBED' | 'ERROR'>('CONNECTING');

  // Chat
  let chatMensajes = $state<MensajeChat[]>([]);
  let chatInput = $state('');
  let chatSectionEl = $state<HTMLElement | null>(null);
  let chatListEl = $state<HTMLDivElement | null>(null);
  let chatInputEl = $state<HTMLInputElement | null>(null);
  let chatVistoHasta = $state('');
  let chatHelperRef: ReturnType<typeof crearHistorialChat> | null = null;
  let channelRef: ReturnType<typeof supabase.channel> | null = null;

  // Cobro en proceso
  let cobroActivo = $state<{ monto: number; ultimo: number; venceMs: number } | null>(null);
  let showModalCobro = $state(false);

  // Modales
  let showCancelConfirm = $state(false);
  let cancelando = $state(false);
  let showReclamoModal = $state(false);
  let showPushPrompt = $state(false);
  let ultimoInicialAplicado: PedidoRow | null = untrack(() => initialOrder);

  // Sincronizar cuando el padre cambia a otro pedido (ej: tocó otro chip de pedido activo)
  // Solo depende de initialOrder: leer `pedido` acá sin untrack hacía un bucle infinito
  // (el efecto escribía el mismo estado que leía → effect_update_depth_exceeded)
  $effect(() => {
    const incoming = initialOrder;
    untrack(() => {
      if (incoming === ultimoInicialAplicado) return;
      ultimoInicialAplicado = incoming;
      if (incoming.id_pedido !== pedido.id_pedido) {
        pedido = { ...incoming };
      } else {
        const etapaIn = ETAPA_ESTADO[incoming.estado_pedido] ?? 0;
        const etapaCur = ETAPA_ESTADO[pedido.estado_pedido] ?? 0;
        if (etapaIn >= etapaCur) {
          pedido = { ...pedido, ...incoming };
        }
      }
    });
  });

  const estado = $derived(pedido.estado_pedido);
  const enBusqueda = $derived(ESTADOS_BUSQUEDA.includes(estado));
  const finalizado = $derived(ESTADOS_FINALES.includes(estado));
  const conCadete = $derived(Boolean(pedido.id_cadete) && ESTADOS_CON_CADETE.includes(estado));
  const cancelable = $derived(
    enBusqueda || (conCadete && ESTADOS_CANCELABLES_CON_CADETE.includes(estado))
  );
  const chatAbierto = $derived(ESTADOS_CHAT.includes(estado) && Boolean(pedido.id_cadete));
  const chatSoloLectura = $derived(conCadete && finalizado);

  const prefVehiculo = $derived<PreferenciaVehiculo>(
    (pedido.preferencia_vehiculo as PreferenciaVehiculo) || 'cercano'
  );
  const labelModalidad = $derived(
    prefVehiculo === 'auto'
      ? 'Auto'
      : prefVehiculo === 'moto'
        ? 'Moto'
        : prefVehiculo === 'bicicleta'
          ? 'Bicicleta'
          : 'Más cercano'
  );

  const distKm = $derived.by(() => {
    if (!pedido.latitud_org || !pedido.longitud_org || !pedido.latitud_dest || !pedido.longitud_dest) {
      return 0;
    }
    return calcularDistanciaKm(
      Number(pedido.latitud_org),
      Number(pedido.longitud_org),
      Number(pedido.latitud_dest),
      Number(pedido.longitud_dest)
    );
  });

  const infoEstado = $derived.by(() => {
    // Dependencia reactiva al reloj de 1s durante búsqueda
    const _tick = busquedaTick;
    void _tick;

    if (estado === 'cancelado') {
      return {
        tipoIcono: 'cancelado' as const,
        titulo: 'Pedido cancelado',
        detalle: pedido.motivo_cancelacion || 'Podés volver a pedir el envío cuando quieras.'
      };
    }
    if (estado === 'entregado' || estado === 'rendido') {
      return {
        tipoIcono: 'entregado' as const,
        titulo: '¡Pedido entregado!',
        detalle: pedido.tiempo_pedido
          ? `Viaje de ${pedido.tiempo_pedido} min · ¡Gracias por usar Todo Delivery!`
          : '¡Gracias por usar Todo Delivery!'
      };
    }
    if (enBusqueda || !pedido.id_cadete) {
      const txt = textoBusqueda(pedido, nombreOfertado);
      return {
        tipoIcono: 'buscando' as const,
        titulo: txt.titulo,
        detalle: txt.detalle
      };
    }
    if (estado === 'asignado') {
      return {
        tipoIcono: 'asignado' as const,
        titulo: 'Tu cadete va a retirar el pedido',
        detalle: 'Te avisamos apenas retire y salga hacia la entrega.'
      };
    }
    if (estado === 'en_camino_entrega') {
      return {
        tipoIcono: 'en_camino' as const,
        titulo: 'Tu pedido va en camino',
        detalle: 'Seguí a tu cadete en vivo en el mapa.'
      };
    }
    return {
      tipoIcono: 'en_camino' as const,
      titulo: estado,
      detalle: ''
    };
  });

  const etapaActual = $derived(Math.min(ETAPA_ESTADO[estado] ?? 0, 3));

  const unreadChatCount = $derived(
    chatMensajes.filter((m) => m.remitente === 'cadete' && m.timestamp > chatVistoHasta).length
  );

  function marcarChatVisto() {
    const delCadete = chatMensajes.filter((m) => m.remitente === 'cadete');
    const ultimo = delCadete.at(-1)?.timestamp || '';
    if (ultimo && ultimo > chatVistoHasta) {
      chatVistoHasta = ultimo;
      try {
        localStorage.setItem(`td_chat_visto_${pedido.id_pedido}`, ultimo);
      } catch {
        // sin almacenamiento
      }
    }
  }

  function irAlChat() {
    marcarChatVisto();
    chatSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => chatInputEl?.focus({ preventScroll: true }), 350);
  }

  function aplicarActualizacionFila(fila: Partial<PedidoRow>) {
    if (!fila || (fila.id_pedido != null && Number(fila.id_pedido) !== Number(pedido.id_pedido))) {
      return;
    }
    ultimaActualizacion = Date.now();
    const prevEstado = pedido.estado_pedido;
    const nuevaEtapa = fila.estado_pedido ? ETAPA_ESTADO[fila.estado_pedido] : undefined;
    const actualEtapa = ETAPA_ESTADO[prevEstado];
    if (nuevaEtapa !== undefined && actualEtapa !== undefined && nuevaEtapa < actualEtapa) {
      return;
    }

    const fusionado: PedidoRow = { ...pedido, ...fila };
    pedido = fusionado;
    onOrderUpdated(fusionado);

    if (fila.estado_pedido && fila.estado_pedido !== prevEstado) {
      if (fila.estado_pedido === 'asignado') {
        onToast('¡Un cadete aceptó tu pedido!');
        navigator.vibrate?.(200);
        void notificationsStore.pushLocal({
          tag: `pedido-${fusionado.id_pedido}`,
          title: '¡Ya tenés cadete!',
          body: `Pedido #${fusionado.id_pedido} asignado. Va camino al retiro.`,
          url: `/?id_pedido=${fusionado.id_pedido}`
        });
      } else if (fila.estado_pedido === 'en_camino_entrega') {
        onToast('Tu pedido ya va en camino.');
        void notificationsStore.pushLocal({
          tag: `pedido-${fusionado.id_pedido}`,
          title: 'Tu pedido va en camino',
          body: `Ya retiraron tu pedido #${fusionado.id_pedido} y van a la entrega.`,
          url: `/?id_pedido=${fusionado.id_pedido}`
        });
      } else if (fila.estado_pedido === 'entregado' || fila.estado_pedido === 'rendido') {
        onToast('¡Pedido entregado!');
        cobroActivo = null;
        showModalCobro = false;
        void notificationsStore.pushLocal({
          tag: `pedido-${fusionado.id_pedido}`,
          title: `¡Pedido #${fusionado.id_pedido} entregado!`,
          body: 'Tu envío fue entregado. Gracias por usar Todo Delivery.',
          url: `/?id_pedido=${fusionado.id_pedido}`
        });
      } else if (fila.estado_pedido === 'cancelado') {
        onToast(fusionado.motivo_cancelacion || 'El pedido fue cancelado.');
        cobroActivo = null;
        showModalCobro = false;
      }
    }
  }

  // Cargar nombre de cadete ofertado durante búsqueda
  $effect(() => {
    const idCad = pedido.id_cadete ? Number(pedido.id_cadete) : null;
    const est = pedido.estado_pedido;
    if (!idCad || !(ESTADOS_OFERTA.includes(est) || est === 'en_cola')) {
      nombreOfertado = '';
      return;
    }
    if (cacheNombresOfertados.has(idCad)) {
      nombreOfertado = cacheNombresOfertados.get(idCad) || '';
      return;
    }
    cacheNombresOfertados.set(idCad, '');
    void supabase
      .from('Cadetes')
      .select('nombre_cad, alias_cad')
      .eq('id_cad', idCad)
      .maybeSingle()
      .then(({ data }) => {
        const nom = data?.nombre_cad || data?.alias_cad || '';
        if (nom) {
          cacheNombresOfertados.set(idCad, nom);
          if (Number(pedido.id_cadete) === idCad) nombreOfertado = nom;
        }
      });
  });

  // Cargar datos completos del cadete asignado
  $effect(() => {
    const idCad = pedido.id_cadete ? Number(pedido.id_cadete) : null;
    const est = pedido.estado_pedido;
    if (!idCad || !ESTADOS_CON_CADETE.includes(est)) {
      cadeteDatos = null;
      return;
    }
    if (cadeteDatos?.id === idCad) return;

    void supabase
      .from('Cadetes')
      .select('id_cad, nombre_cad, alias_cad, telef_cad, vehiculo_cad, patente, foto_cad')
      .eq('id_cad', idCad)
      .maybeSingle()
      .then(({ data }) => {
        if (!data || Number(pedido.id_cadete) !== idCad) return;
        const c = data as CadeteInfo;
        cadeteDatos = {
          id: idCad,
          nombre: c.nombre_cad || c.alias_cad || `Cadete #${c.id_cad}`,
          vehiculo: c.vehiculo_cad || '',
          patente: c.patente || '',
          telefono: c.telef_cad || '',
          foto: urlFotoCadete(c.foto_cad)
        };
      });
  });

  // Resolver direcciones de origen y destino cuando cambia el pedido
  $effect(() => {
    const idActual = pedido.id_pedido;
    const orgLat = Number(pedido.latitud_org);
    const orgLng = Number(pedido.longitud_org);
    const destLat = Number(pedido.latitud_dest);
    const destLng = Number(pedido.longitud_dest);

    if (!orgLat || !orgLng) {
      direccionOrg = 'Sin ubicación guardada';
    } else {
      direccionOrg = 'Buscando la dirección…';
      void direccionDeCoords({ lat: orgLat, lng: orgLng })
        .then((d) => {
          if (pedido.id_pedido !== idActual) return;
          direccionOrg = d ? [d.titulo, d.zona].filter(Boolean).join(' · ') : 'Marcado en el mapa';
        })
        .catch(() => {
          if (pedido.id_pedido === idActual) direccionOrg = 'Marcado en el mapa';
        });
    }

    if (!destLat || !destLng) {
      direccionDest = 'Sin ubicación guardada';
    } else {
      direccionDest = 'Buscando la dirección…';
      void direccionDeCoords({ lat: destLat, lng: destLng })
        .then((d) => {
          if (pedido.id_pedido !== idActual) return;
          direccionDest = d
            ? [d.titulo, d.zona].filter(Boolean).join(' · ')
            : 'Marcado en el mapa';
        })
        .catch(() => {
          if (pedido.id_pedido === idActual) direccionDest = 'Marcado en el mapa';
        });
    }
  });

  // Suscripción Realtime, Chat, Reloj GPS, Reloj Búsqueda y Sondeo de Red por cada id_pedido
  // Se rearma solo cuando cambia el número de pedido: el resto se lee sin seguimiento
  const idPedidoActual = $derived(pedido.id_pedido);
  $effect(() => {
    const idPedido = idPedidoActual;
    return untrack(() => iniciarSeguimiento(idPedido));
  });

  function iniciarSeguimiento(idPedido: number) {
    cadetePos = null;
    gpsSpeedKmh = null;
    gpsSecondsAgo = null;
    cobroActivo = null;
    showModalCobro = false;

    try {
      chatVistoHasta = localStorage.getItem(`td_chat_visto_${idPedido}`) || '';
    } catch {
      chatVistoHasta = '';
    }

    const chat = crearHistorialChat({
      idPedido,
      remitente: 'cliente',
      idEmisor: cliente.id_cliente,
      filtro: { id_cliente: cliente.id_cliente },
      inicial: pedido.Chat_pedido,
      alCambiar: (lista) => {
        chatMensajes = lista;
        requestAnimationFrame(() => {
          if (chatListEl) chatListEl.scrollTop = chatListEl.scrollHeight;
        });
      },
      alRecibir: (nuevos) => {
        const ultimo = nuevos.at(-1);
        if (!ultimo) return;
        const nom = cadeteDatos?.nombre || 'Tu cadete';
        onToast(`${nom}: ${ultimo.texto.slice(0, 70)}`);
        void notificationsStore.pushLocal({
          tag: `chat-${idPedido}`,
          title: `Mensaje de ${nom} · Pedido #${idPedido}`,
          body: ultimo.texto.slice(0, 120),
          url: `/?id_pedido=${idPedido}&chat=1`
        });
      }
    });
    chatHelperRef = chat;
    chatMensajes = chat.lista();

    const topic = `pedido-en-curso-${idPedido}`;
    channelStatus = 'CONNECTING';
    const ch = supabase.channel(topic, { config: { broadcast: { ack: true } } });
    channelRef = ch;

    ch.on('broadcast', { event: 'ubicacion_cadete' }, ({ payload }) => {
      if (!pedido.id_cadete || !ESTADOS_CON_CADETE.includes(pedido.estado_pedido)) return;
      if (payload?.coords) {
        const lat = Number(payload.coords.lat);
        const lng = Number(payload.coords.lng);
        const speed = Number(payload.coords.speed) || 0;
        const heading = payload.coords.heading == null ? null : Number(payload.coords.heading);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          cadetePos = { lat, lng, heading, t: Date.now() };
          gpsSpeedKmh = speed ? Math.round(speed * 3.6) : null;
          gpsSecondsAgo = 0;
        }
      }
      if (payload?.patente && cadeteDatos) {
        cadeteDatos = { ...cadeteDatos, patente: String(payload.patente) };
      }
      if (payload?.vehiculo && cadeteDatos && !cadeteDatos.vehiculo) {
        cadeteDatos = { ...cadeteDatos, vehiculo: String(payload.vehiculo) };
      }
    })
      .on('broadcast', { event: 'cadete_conectado' }, ({ payload }) => {
        if (!cadeteDatos) return;
        cadeteDatos = {
          ...cadeteDatos,
          patente: payload?.patente ? String(payload.patente) : cadeteDatos.patente,
          vehiculo: payload?.vehiculo ? String(payload.vehiculo) : cadeteDatos.vehiculo
        };
      })
      .on('broadcast', { event: 'mensaje_chat' }, ({ payload }) => {
        chat.registrar(payload);
      })
      .on('broadcast', { event: 'cambio_estado_pedido' }, ({ payload }) => {
        if (!payload?.estado_pedido) return;
        aplicarActualizacionFila({
          id_pedido: idPedido,
          estado_pedido: payload.estado_pedido,
          ...(payload.id_cadete != null ? { id_cadete: payload.id_cadete } : {})
        });
      })
      .on('broadcast', { event: 'cobro_en_proceso' }, ({ payload }) => {
        if (!pedido.id_cadete || ESTADOS_FINALES.includes(pedido.estado_pedido)) return;
        const monto = Number(payload?.monto) || Number(pedido.coste_pedido) || 0;
        const repetirMs = Number(payload?.repetir_ms) || 5000;
        const eraNuevo = !cobroActivo;
        cobroActivo = {
          monto,
          ultimo: Date.now(),
          venceMs: Math.max(15000, repetirMs * 3)
        };
        if (eraNuevo) {
          navigator.vibrate?.([120, 60, 120]);
          showModalCobro = true;
        }
      })
      .on('broadcast', { event: 'cobro_cancelado' }, () => {
        cobroActivo = null;
        showModalCobro = false;
      })
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'Pedidos',
          filter: `id_pedido=eq.${idPedido}`
        },
        (payload) => {
          if (!payload.new) return;
          const nueva = payload.new as PedidoRow;
          aplicarActualizacionFila(nueva);
          chat.fusionar(nueva.Chat_pedido);
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          channelStatus = 'SUBSCRIBED';
          void chat.sincronizar();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          channelStatus = 'ERROR';
        } else {
          channelStatus = 'CONNECTING';
        }
      });

    // Reloj de 1s para cuenta regresiva de búsqueda, GPS "hace Xs", vencimiento de cobro y relectura de respaldo cada 5s
    let ultimaRelectura = Date.now();
    const timer = setInterval(async () => {
      if (ESTADOS_BUSQUEDA.includes(pedido.estado_pedido)) {
        busquedaTick += 1;
        if (Date.now() - ultimaRelectura >= 5000) {
          ultimaRelectura = Date.now();
          const { data } = await supabase
            .from('Pedidos')
            .select('*')
            .eq('id_pedido', idPedido)
            .eq('id_cliente', cliente.id_cliente)
            .maybeSingle();
          if (data) aplicarActualizacionFila(data as PedidoRow);
        }
      }

      if (cadetePos?.t && !ESTADOS_FINALES.includes(pedido.estado_pedido)) {
        gpsSecondsAgo = Math.max(0, Math.round((Date.now() - cadetePos.t) / 1000));
        if (gpsSecondsAgo >= 30) gpsSpeedKmh = null;
      }

      if (cobroActivo && Date.now() - cobroActivo.ultimo > cobroActivo.venceMs) {
        cobroActivo = null;
        showModalCobro = false;
      }
    }, 1000);

    const monitorRed = vigilarConexion({
      url: `${SUPABASE_URL}/auth/v1/health`,
      cabeceras: { apikey: SUPABASE_ANON_KEY },
      alCambiar: (nueva, anterior) => {
        senalRed = nueva;
        if (nueva !== 'sin_red' && anterior === 'sin_red') {
          onToast('Volvió la conexión. Sincronizando pedido…');
          void supabase
            .from('Pedidos')
            .select('*')
            .eq('id_pedido', idPedido)
            .maybeSingle()
            .then(({ data }) => {
              if (data) {
                aplicarActualizacionFila(data as PedidoRow);
                chat.fusionar((data as PedidoRow).Chat_pedido);
              }
            });
          void chat.sincronizar();
        }
      }
    });

    // Copia local para apertura sin señal
    if (!ESTADOS_FINALES.includes(pedido.estado_pedido)) {
      try {
        localStorage.setItem(
          CLAVE_COPIA,
          JSON.stringify({
            uid: cliente.id_cliente,
            pedido,
            guardado: Date.now()
          })
        );
      } catch {
        // sin almacenamiento
      }
    }

    if (autoFocusChat) {
      setTimeout(() => irAlChat(), 450);
    }

    // Ofrecer avisos push si corresponde
    const perm = permisoAvisos();
    if (perm === 'granted') {
      void sincronizarAvisos();
    } else if (perm === 'default' && !dijoAhoraNo() && !ESTADOS_FINALES.includes(pedido.estado_pedido)) {
      setTimeout(() => {
        if (!ESTADOS_FINALES.includes(pedido.estado_pedido)) showPushPrompt = true;
      }, 1600);
    }

    return () => {
      clearInterval(timer);
      monitorRed.detener();
      chat.cerrar();
      chatHelperRef = null;
      channelRef = null;
      void supabase.removeChannel(ch);
    };
  }

  async function enviarMensajeChat(textoRaw?: string) {
    const texto = (textoRaw ?? chatInput).trim();
    if (!texto || !chatHelperRef || !pedido.id_cadete || !chatAbierto) return;
    if (!textoRaw) chatInput = '';

    const mensaje = chatHelperRef.crearMensaje(texto, pedido.id_cadete);
    marcarChatVisto();

    try {
      await channelRef?.send({
        type: 'broadcast',
        event: 'mensaje_chat',
        payload: mensaje
      });
    } catch (err) {
      console.warn('[Chat] Error enviando en vivo:', err);
    }
    await chatHelperRef.sincronizar();
  }

  async function confirmarCancelacion() {
    if (cancelando) return;
    cancelando = true;
    const idActual = pedido.id_pedido;
    try {
      const ok = await cancelarBusquedaPorCliente(idActual);
      if (!ok) {
        onToast(
          ESTADOS_CANCELABLES_CON_CADETE.includes(pedido.estado_pedido)
            ? 'Ya no se puede cancelar: el cadete retiró el pedido y va en camino.'
            : 'El pedido cambió de estado mientras tanto.'
        );
      }
      const { data } = await supabase
        .from('Pedidos')
        .select('*')
        .eq('id_pedido', idActual)
        .maybeSingle();
      if (data) aplicarActualizacionFila(data as PedidoRow);
      showCancelConfirm = false;
    } catch (err) {
      console.error('Error al cancelar pedido:', err);
      onToast('No pudimos cancelar el pedido. Probá de nuevo.');
    } finally {
      cancelando = false;
    }
  }

  const gpsTexto = $derived.by(() => {
    if (gpsSecondsAgo === null) return 'Esperando señal GPS';
    const vivo = gpsSecondsAgo < 30;
    const hace =
      gpsSecondsAgo < 5
        ? 'ahora'
        : gpsSecondsAgo < 60
          ? `hace ${gpsSecondsAgo} s`
          : `hace ${Math.floor(gpsSecondsAgo / 60)} min`;
    return `${vivo ? 'GPS en vivo' : 'Última señal'} · ${hace}`;
  });

  const datosMetadata = $derived.by(() => {
    const items: [string, string][] = [];
    const f = new Date(pedido.fecha_pedido);
    if (!Number.isNaN(f.getTime())) {
      items.push([
        'Pedido',
        f.toLocaleString('es-AR', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'
        })
      ]);
    }
    items.push(['Modalidad', labelModalidad]);
    if (pedido.tiempo_pedido) items.push(['Duración del viaje', `${pedido.tiempo_pedido} min`]);
    if (cadeteDatos?.nombre) items.push(['Cadete', cadeteDatos.nombre]);
    if (estado === 'cancelado') items.push(['Motivo', pedido.motivo_cancelacion || 'Cancelado']);
    items.push(['Número', `#${pedido.id_pedido}`]);
    return items;
  });
</script>

<div in:fly={{ y: 12, duration: 240 }} class="space-y-6">
  <!-- Top Bar + Multi-Order Switcher -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex items-center gap-3">
      <button
        type="button"
        onclick={onBack}
        class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white border border-[#D8D1C8] text-[13px] font-bold text-[#111317] hover:border-[#CC4F1C] hover:text-[#9A330B] transition-colors shadow-2xs cursor-pointer"
      >
        <ArrowLeft class="w-4 h-4" />
        Volver
      </button>

      <div>
        <span class="block text-[10.5px] font-bold uppercase tracking-[0.15em] text-[#9A330B]">
          {finalizado ? 'DETALLE DEL ENVÍO' : 'SEGUIMIENTO EN VIVO'} · PEDIDO #{pedido.id_pedido}
        </span>
        <h1 class="text-[22px] sm:text-[26px] font-extrabold tracking-tight text-[#111317] leading-tight">
          {finalizado ? 'Resumen del Pedido' : 'Pedido Activo'}
        </h1>
      </div>
    </div>

    <div
      class={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-[12.5px] font-bold border shadow-2xs ${
        enBusqueda
          ? 'bg-[#FDF2EA] border-[#EBB897] text-[#9A330B]'
          : estado === 'cancelado'
            ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
            : finalizado
              ? 'bg-[#ECFDF3] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#111317] border-white/15 text-white'
      }`}
    >
      {#if enBusqueda}
        <span class="w-3.5 h-3.5 rounded-full border-2 border-[#CC4F1C]/30 border-t-[#CC4F1C] animate-spin"></span>
      {:else if estado === 'cancelado'}
        <XCircle class="w-3.5 h-3.5" />
      {:else if finalizado}
        <CheckCircle2 class="w-3.5 h-3.5" />
      {:else}
        <span class="w-2 h-2 rounded-full bg-[#F5925B] animate-pulse"></span>
      {/if}
      <span>{estadoUI(pedido).texto}</span>
    </div>
  </div>

  <!-- Selector rápido entre múltiples pedidos en curso -->
  {#if activeOrders.length > 1}
    <div class="flex items-center gap-2 overflow-x-auto sin-scrollbar pb-1">
      <span class="text-[11px] font-extrabold uppercase tracking-wider text-[#554F49] shrink-0 mr-1">
        En curso ({activeOrders.length}):
      </span>
      {#each activeOrders as act (act.id_pedido)}
        {@const selected = act.id_pedido === pedido.id_pedido}
        <button
          type="button"
          onclick={() => onSelectOrder(act)}
          class={`shrink-0 px-3.5 py-1.5 rounded-full text-[12px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
            selected
              ? 'bg-[#111317] text-white border-[#111317] shadow-xs'
              : 'bg-white text-[#3D3833] border-[#D8D1C8] hover:border-[#CC4F1C]'
          }`}
        >
          <span class="tabular-nums font-extrabold">#{act.id_pedido}</span>
          <span class={selected ? 'text-[#F5925B]' : 'text-[#5E5851]'}>· {estadoUI(act).texto}</span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- Layout de 2 columnas -->
  <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
    <!-- Columna Izquierda: Mapa MapLibre real + Estado y Pasos + Chat -->
    <div class="lg:col-span-7 space-y-5">
      <!-- Mapa de seguimiento MapLibre con Resumen de poca señal -->
      <div class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.07)] p-4 space-y-3">
        <div class="flex items-center justify-between px-2">
          <div class="flex items-center gap-2">
            <span class={`w-2 h-2 rounded-full ${finalizado ? 'bg-[#5E5851]' : 'bg-[#CC4F1C] animate-pulse'}`}></span>
            <span class="text-[11.5px] font-bold uppercase tracking-[0.12em] text-[#9A330B]">
              {finalizado ? 'Recorrido del envío' : 'Recorrido en tiempo real'}
            </span>
          </div>
          {#if distKm > 0}
            <span class="text-[12.5px] font-bold text-[#3D3833] tabular-nums">
              {distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km
            </span>
          {/if}
        </div>

        {#key pedido.id_pedido}
          <TrackingMap
            {pedido}
            {cadetePos}
            {cadeteDatos}
            {direccionOrg}
            {direccionDest}
            senal={senalRed}
            {ultimaActualizacion}
          />
        {/key}
      </div>

      <!-- Tarjeta de Estado + Pasos + Franja Pago + Acciones -->
      <div class="bg-white rounded-[30px] border border-[#DED8D0] shadow-[0_10px_30px_rgba(17,19,23,0.05)] p-6 space-y-4">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-start gap-3.5 min-w-0">
            <div class="w-11 h-11 rounded-2xl bg-[#FDF2EA] border border-[#EBB897] text-[#CC4F1C] flex items-center justify-center shrink-0">
              {#if infoEstado.tipoIcono === 'cancelado'}
                <XCircle class="w-5 h-5 text-[#DC2626]" />
              {:else if infoEstado.tipoIcono === 'entregado'}
                <CheckCircle2 class="w-5 h-5 text-[#16A34A]" />
              {:else if infoEstado.tipoIcono === 'buscando'}
                <Search class="w-5 h-5" />
              {:else if infoEstado.tipoIcono === 'asignado'}
                <Bike class="w-5 h-5" />
              {:else}
                <Package class="w-5 h-5" />
              {/if}
            </div>
            <div class="min-w-0 flex-1">
              <p class="text-[11px] font-bold uppercase tracking-wider text-[#554F49]">
                Estado del pedido · #{pedido.id_pedido}
              </p>
              <h2 class="text-[18px] font-extrabold text-[#111317] leading-snug" aria-live="polite">
                {infoEstado.titulo}
              </h2>
              <p class="text-[13px] font-medium text-[#4B4640] mt-0.5">
                {infoEstado.detalle}
              </p>
            </div>
          </div>

          {#if estado !== 'cancelado'}
            <span class="text-[12px] font-bold text-[#9A330B] shrink-0 tabular-nums">
              Paso {etapaActual + 1} de {PASOS.length}
            </span>
          {/if}
        </div>

        {#if estado !== 'cancelado'}
          {@const progresoPct = etapaActual === 3 ? 'w-full' : etapaActual === 2 ? 'w-3/4' : etapaActual === 1 ? 'w-1/2' : 'w-1/4'}
          <div class="w-full h-2 bg-[#ECE6DF] rounded-full overflow-hidden">
            <div class={`h-full bg-gradient-to-r from-[#CC4F1C] to-[#F5925B] rounded-full transition-all duration-700 ${progresoPct}`}></div>
          </div>

          <ol class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1" aria-label="Progreso del pedido">
            {#each PASOS as paso, i (paso)}
              {@const entregado = etapaActual === 3}
              {@const hecho = i < etapaActual || (entregado && i === etapaActual)}
              {@const actual = i === etapaActual && !entregado}
              <li
                class={`rounded-[18px] border p-3 transition-colors ${
                  actual
                    ? 'bg-[#FDF2EA] border-[#CC4F1C]'
                    : hecho
                      ? 'bg-[#FDF2EA] border-[#EBB897]'
                      : 'bg-[#F7F4F0] border-[#DCD5CC]'
                }`}
              >
                <p
                  class={`text-[10.5px] font-bold uppercase tracking-wider ${
                    hecho || actual ? 'text-[#9A330B]' : 'text-[#554F49]'
                  }`}
                >
                  {i + 1}. {paso}
                </p>
                <p
                  class={`text-[12.5px] font-bold mt-0.5 truncate ${
                    hecho || actual ? 'text-[#111317]' : 'text-[#4B4640]'
                  }`}
                >
                  {hecho ? 'Confirmado' : actual ? 'En curso' : 'Pendiente'}
                </p>
              </li>
            {/each}
          </ol>
        {/if}

        <!-- Franja Pago en proceso -->
        {#if cobroActivo && !showModalCobro}
          <button
            type="button"
            onclick={() => (showModalCobro = true)}
            class="w-full rounded-2xl bg-[#ECFDF3] border border-[#86EFAC] p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="w-9 h-9 rounded-xl bg-[#16A34A] text-white flex items-center justify-center shrink-0">
                <Banknote class="w-4 h-4" />
              </span>
              <div class="min-w-0">
                <p class="text-[13.5px] font-extrabold text-[#111317]">
                  Pago en proceso · {formatearPesos(cobroActivo.monto)}
                </p>
                <p class="text-[12px] font-medium text-[#166534] truncate">
                  Tu cadete llegó y te espera. Tocá para ver el detalle.
                </p>
              </div>
            </div>
          </button>
        {/if}

        {#if enBusqueda}
          <div class="rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-3.5 py-2.5 flex items-center gap-2 text-[12.5px] font-semibold text-[#92400E]">
            <Clock class="w-4 h-4 shrink-0 text-[#D97706]" />
            <span>Podés cambiar de pestaña o cerrar la app: el servidor sigue buscando y te avisamos.</span>
          </div>
        {/if}

        {#if cancelable}
          <button
            type="button"
            onclick={() => (showCancelConfirm = true)}
            class="w-full py-3 px-5 rounded-full bg-[#F7F4F0] border border-[#D4CCC2] text-[#3D3833] hover:bg-[#111317] hover:text-white hover:border-[#111317] text-[13px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <XCircle class="w-4 h-4" />
            Cancelar pedido
          </button>
        {/if}

        {#if finalizado}
          <div class="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onclick={onGoNewOrder}
              class="h-11 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] text-white font-bold text-[13px] cursor-pointer shadow-xs"
            >
              Pedir otro envío
            </button>
            <button
              type="button"
              onclick={onGoOrdersList}
              class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#111317] font-bold text-[13px] hover:border-[#CC4F1C] cursor-pointer"
            >
              Mis pedidos
            </button>
            <button
              type="button"
              onclick={() => (showReclamoModal = true)}
              class="col-span-2 h-10 rounded-full text-[#B91C1C] hover:bg-[#FEF2F2] font-bold text-[12.5px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Flag class="w-3.5 h-3.5" />
              Tuve un problema con este pedido
            </button>
          </div>
        {/if}
      </div>

      <!-- CHAT EN VIVO O CHAT DE SOLO LECTURA (Historial) -->
      {#if chatAbierto || chatSoloLectura}
        <section
          bind:this={chatSectionEl}
          aria-label="Chat del pedido"
          onmouseenter={marcarChatVisto}
          onfocusin={marcarChatVisto}
          class="bg-white rounded-[30px] border border-[#DED8D0] shadow-[0_10px_30px_rgba(17,19,23,0.05)] overflow-hidden"
        >
          <div class="px-5 py-3.5 border-b border-[#EAE4DC] flex items-center justify-between gap-2">
            <h3 class="text-[15px] font-extrabold text-[#111317]">
              {chatSoloLectura ? 'Chat del pedido' : 'Chat con tu cadete'}
            </h3>
            {#if chatAbierto}
              <span
                class={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                  channelStatus === 'SUBSCRIBED'
                    ? 'bg-[#ECFDF3] text-[#166534]'
                    : channelStatus === 'ERROR'
                      ? 'bg-[#FEF2F2] text-[#B91C1C]'
                      : 'bg-[#F7F4F0] text-[#5E5851]'
                }`}
              >
                {channelStatus === 'SUBSCRIBED'
                  ? '● En línea'
                  : channelStatus === 'ERROR'
                    ? 'Sin conexión'
                    : 'Conectando…'}
              </span>
            {:else}
              <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F7F4F0] text-[#5E5851]">
                Historial guardado
              </span>
            {/if}
          </div>

          <div
            bind:this={chatListEl}
            class="h-64 overflow-y-auto p-4 space-y-2.5 bg-[#FAF8F5]"
            role="log"
            aria-live="polite"
          >
            {#if chatMensajes.length === 0}
              <p class="text-center text-[13px] font-medium text-[#5E5851] py-10">
                {chatSoloLectura
                  ? 'No hubo mensajes de chat en este pedido.'
                  : 'Escribile si necesitás darle una indicación. Los mensajes quedan guardados en el pedido.'}
              </p>
            {:else}
              {#each chatMensajes as msg (msg.id_mensaje)}
                {@const esMio = msg.remitente === 'cliente'}
                <div class={`flex flex-col ${esMio ? 'items-end' : 'items-start'}`}>
                  <div
                    class={`max-w-[82%] rounded-2xl px-4 py-2.5 text-[13.5px] break-words whitespace-pre-wrap ${
                      esMio
                        ? 'bg-[#CC4F1C] text-white font-semibold rounded-br-md shadow-2xs'
                        : 'bg-white border border-[#DCD5CC] text-[#111317] font-medium rounded-bl-md'
                    }`}
                  >
                    {msg.texto}
                  </div>
                  <span class="mt-1 px-1 text-[10.5px] font-semibold text-[#5E5851]">
                    {msg.hora}
                  </span>
                </div>
              {/each}
            {/if}
          </div>

          {#if chatAbierto}
            <div class="flex gap-2 overflow-x-auto sin-scrollbar px-3.5 pt-3 bg-white border-t border-[#EFEAE4]">
              {#each RESPUESTAS_RAPIDAS as rap (rap)}
                <button
                  type="button"
                  onclick={() => void enviarMensajeChat(rap)}
                  class="shrink-0 h-8 px-3 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] hover:border-[#CC4F1C] text-[12px] font-bold text-[#3D3833] hover:text-[#111317] transition-colors cursor-pointer"
                >
                  {rap}
                </button>
              {/each}
            </div>

            <form
              onsubmit={(e) => {
                e.preventDefault();
                void enviarMensajeChat();
              }}
              class="p-3.5 bg-white flex gap-2"
            >
              <input
                bind:this={chatInputEl}
                type="text"
                maxlength="500"
                autocomplete="off"
                bind:value={chatInput}
                placeholder="Escribí un mensaje para el cadete..."
                class="flex-1 min-w-0 h-11 px-4 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] text-[#111317] placeholder:text-[#5E5851] focus:outline-none focus:border-[#CC4F1C] focus:bg-white"
              />
              <button
                type="submit"
                disabled={!chatInput.trim()}
                aria-label="Enviar mensaje"
                class="w-11 h-11 rounded-xl bg-[#CC4F1C] hover:bg-[#B33F11] text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-45"
              >
                <Send class="w-4 h-4" />
              </button>
            </form>
          {/if}
        </section>
      {/if}
    </div>

    <!-- Columna Derecha: Tarjeta Obsidian del Cadete + Detalle Completo del Pedido -->
    <div class="lg:col-span-5 space-y-5">
      <!-- Tarjeta Obsidian: Unidad / Cadete -->
      <div class="rounded-[32px] bg-[#111317] text-white p-6 border border-white/12 shadow-[0_18px_44px_rgba(17,19,23,0.22)] relative overflow-hidden space-y-5">
        <div class="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-[#CC4F1C]/22 blur-2xl pointer-events-none"></div>

        <div class="flex items-center justify-between gap-3 relative z-10">
          <div class="flex items-center gap-2.5">
            <div class="w-11 h-11 rounded-2xl bg-[#CC4F1C] text-white flex items-center justify-center shadow-sm">
              {#if prefVehiculo === 'cercano'}
                <Sparkles class="w-5 h-5" />
              {:else if prefVehiculo === 'auto'}
                <Car class="w-5 h-5" />
              {:else if prefVehiculo === 'moto'}
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="w-5 h-5"
                >
                  <circle cx="5.5" cy="17.5" r="3" />
                  <circle cx="18.5" cy="17.5" r="3" />
                  <path d="M15 6h3l2 5-3 3h-5l-2-4H6" />
                  <path d="M12 14l2-4" />
                </svg>
              {:else}
                <Bike class="w-5 h-5" />
              {/if}
            </div>
            <div>
              <span class="block text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#F5925B]">
                MODALIDAD SOLICITADA
              </span>
              <p class="text-[18px] font-extrabold text-white leading-tight">{labelModalidad}</p>
            </div>
          </div>

          {#if pedido.tiempo_pedido}
            <span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/12 text-white text-[12px] font-bold tabular-nums">
              <Clock class="w-3.5 h-3.5 text-[#F5925B]" />
              {pedido.tiempo_pedido} min
            </span>
          {/if}
        </div>

        {#if conCadete}
          <div
            in:fade={{ duration: 200 }}
            class="rounded-[22px] bg-white/[0.08] border border-white/12 p-4 space-y-3.5 relative z-10"
          >
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="relative w-11 h-11 rounded-full bg-white text-[#111317] flex items-center justify-center text-sm font-extrabold shrink-0">
                  {iniciales(cadeteDatos?.nombre)}
                  <FotoPerfil src={cadeteDatos?.foto} />
                </div>
                <div class="min-w-0">
                  <p class="text-[10.5px] font-bold uppercase tracking-wider text-white/60">
                    Tu cadete
                  </p>
                  <p class="text-[15px] font-extrabold text-white truncate">
                    {cadeteDatos?.nombre || 'Cargando cadete…'}
                  </p>
                  <p class="text-[12px] text-white/75 truncate">
                    {cadeteDatos?.vehiculo || 'Vehículo asignado'}
                  </p>
                </div>
              </div>

              <!-- Chapa patente estilo Argentina -->
              {#if cadeteDatos?.patente}
                <div class="flex flex-col items-center justify-center px-2.5 py-1 bg-black border-2 border-white/80 rounded-lg shadow-md shrink-0">
                  <span class="text-[7px] font-black text-sky-400 tracking-widest leading-none uppercase">
                    Argentina
                  </span>
                  <span class="text-xs font-black font-mono text-white tracking-widest leading-tight">
                    {cadeteDatos.patente.trim().toUpperCase()}
                  </span>
                </div>
              {/if}
            </div>

            {#if !finalizado}
              <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/30 border border-white/10 text-[12px]">
                <span class="flex items-center gap-2 text-white/80 truncate">
                  <span
                    class={`w-2 h-2 rounded-full shrink-0 ${
                      gpsSecondsAgo !== null && gpsSecondsAgo < 30
                        ? 'bg-[#00E58F] animate-pulse'
                        : 'bg-white/40'
                    }`}
                  ></span>
                  <span class="truncate">{gpsTexto}</span>
                </span>
                {#if gpsSpeedKmh}
                  <span class="font-extrabold text-[#F5925B] shrink-0 tabular-nums">
                    {gpsSpeedKmh} km/h
                  </span>
                {/if}
              </div>

              <div class="grid grid-cols-3 gap-2">
                {#if cadeteDatos?.telefono}
                  <a
                    href={`tel:${cadeteDatos.telefono.replace(/[^\d+]/g, '')}`}
                    class="h-10 rounded-xl bg-white/12 hover:bg-white/20 text-white text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Phone class="w-3.5 h-3.5 text-[#F5925B]" />
                    Llamar
                  </a>
                {/if}

                <button
                  type="button"
                  onclick={irAlChat}
                  class={`${
                    cadeteDatos?.telefono ? '' : 'col-span-2'
                  } h-10 rounded-xl bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer`}
                >
                  <MessageSquareText class="w-3.5 h-3.5" />
                  <span>Chat</span>
                  {#if unreadChatCount > 0}
                    <span class="min-w-5 h-5 px-1 rounded-full bg-white text-[#111317] text-[11px] font-black flex items-center justify-center">
                      {unreadChatCount > 9 ? '9+' : unreadChatCount}
                    </span>
                  {/if}
                </button>

                <button
                  type="button"
                  onclick={() => (showReclamoModal = true)}
                  class="h-10 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 text-red-200 text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Flag class="w-3.5 h-3.5" />
                  Reclamo
                </button>
              </div>
            {/if}
          </div>
        {:else if enBusqueda}
          <div class="rounded-[22px] bg-white/[0.07] border border-white/10 p-4 flex items-center gap-3.5 relative z-10">
            <div class="w-10 h-10 rounded-full border-2 border-white/25 border-t-[#F5925B] animate-spin shrink-0"></div>
            <div>
              <p class="text-[14px] font-bold text-white">{infoEstado.titulo}</p>
              <p class="text-[12px] text-white/75 mt-0.5">{infoEstado.detalle}</p>
            </div>
          </div>
        {:else}
          <div class="rounded-[22px] bg-white/[0.06] border border-white/10 p-4 text-[13px] font-medium text-white/75 relative z-10">
            Este pedido finalizó sin cadete asignado.
          </div>
        {/if}

        <div class="flex items-center justify-between text-[12px] text-white/78 pt-1 relative z-10">
          <span class="inline-flex items-center gap-1.5 font-semibold">
            <ShieldCheck class="w-4 h-4 text-[#F5925B]" />
            Viaje monitoreado 24/7
          </span>
          <span class="font-bold text-white">TodoDelivery</span>
        </div>
      </div>

      <!-- Detalle Completo del Pedido (Paquete, Direcciones, Metadata, Tarifa) -->
      <div class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.06)] p-6 space-y-5">
        <div class="space-y-3">
          <h3 class="text-[15px] font-extrabold text-[#111317]">Detalle del recorrido</h3>

          <!-- Recorrido Origen → Destino -->
          <div class="rounded-[20px] bg-[#F7F4F0] border border-[#DCD5CC] p-4 flex items-center gap-3.5">
            <div class="flex flex-col items-center gap-1 shrink-0" aria-hidden="true">
              <span class="w-2.5 h-2.5 rounded-full bg-[#111317]"></span>
              <span class="w-0.5 h-7 bg-gradient-to-b from-[#111317]/45 to-[#CC4F1C] rounded-full"></span>
              <span class="w-2.5 h-2.5 rounded-full border-2 border-[#CC4F1C] bg-white"></span>
            </div>
            <div class="space-y-2.5 min-w-0 flex-1">
              <div>
                <p class="text-[10.5px] font-bold uppercase tracking-wider text-[#554F49]">Origen</p>
                <p class="text-[13.5px] font-bold text-[#111317] break-words">{direccionOrg}</p>
              </div>
              <div class="h-px bg-[#DDD6CD]"></div>
              <div>
                <p class="text-[10.5px] font-bold uppercase tracking-wider text-[#554F49]">Destino</p>
                <p class="text-[13.5px] font-bold text-[#111317] break-words">{direccionDest}</p>
              </div>
            </div>
          </div>

          <!-- Descripción y paquete -->
          <div class="rounded-[18px] bg-[#FDF5F0] border border-[#E5CEBF] p-3.5 flex items-start gap-2.5">
            <Package class="w-4 h-4 text-[#B33F11] shrink-0 mt-0.5" />
            <div class="min-w-0 flex-1">
              <p class="text-[11px] font-bold uppercase tracking-wider text-[#9A330B]">
                {[textoPaquete(pedido.tipo_paquete), formatearFechaPedido(pedido.fecha_pedido)]
                  .filter(Boolean)
                  .join(' · ') || 'Detalle del envío'}
              </p>
              <p class="text-[13px] font-medium text-[#3D332D] mt-0.5 break-words">
                {pedido.inform_pedido || 'Envío estándar'}
              </p>
            </div>
          </div>
        </div>

        <!-- Fichas de datos del pedido -->
        <dl class="grid grid-cols-2 gap-2">
          {#each datosMetadata as [titulo, valor], idx (titulo)}
            <div
              class={`min-w-0 px-3.5 py-2.5 rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] ${
                datosMetadata.length % 2 === 1 && idx === datosMetadata.length - 1
                  ? 'col-span-2'
                  : ''
              }`}
            >
              <dt class="text-[10.5px] font-bold uppercase tracking-wider text-[#5E5851]">
                {titulo}
              </dt>
              <dd class="text-[13px] font-extrabold text-[#111317] truncate mt-0.5">
                {valor}
              </dd>
            </div>
          {/each}
        </dl>

        <!-- Pie de Tarifa acordada -->
        <div class="pt-4 border-t border-[#EAE4DC] flex items-center justify-between gap-3">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wider text-[#554F49]">
              Tarifa acordada
            </p>
            <p class="text-[26px] font-extrabold text-[#111317] tabular-nums leading-tight">
              {formatearPesos(pedido.coste_pedido)}
            </p>
            {#if Number(pedido.recargo_vehiculo) > 0}
              <p class="text-[11px] font-semibold text-[#5E5851]">
                Incluye +{formatearPesos(Number(pedido.recargo_vehiculo))} {pedido.vehiculo_asignado || 'vehículo'}
              </p>
            {/if}
          </div>
          {#if distKm > 0}
            <span class="text-[12px] font-bold text-[#4B4640] bg-[#F7F4F0] border border-[#DCD5CC] px-3 py-1.5 rounded-full tabular-nums">
              {distKm.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km
            </span>
          {/if}
        </div>
      </div>
    </div>
  </div>
</div>

<!-- MODAL DE CONFIRMACIÓN DE CANCELACIÓN -->
{#if showCancelConfirm}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => (showCancelConfirm = false)}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.95, duration: 170 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[420px] bg-white rounded-[30px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <h3 class="text-[19px] font-extrabold text-[#111317]">¿Cancelar el pedido #{pedido.id_pedido}?</h3>
      <p class="text-[13.5px] font-medium text-[#4B4640] leading-relaxed">
        {#if ESTADOS_CANCELABLES_CON_CADETE.includes(estado)}
          {cadeteDatos?.nombre || 'El cadete'} ya va camino a retirarlo. Le avisamos que lo cancelaste y queda libre para otro viaje. No tiene cargo.
        {:else}
          Dejamos de buscar cadete (o lo sacamos de su cola) y el pedido queda cancelado.
        {/if}
      </p>
      <div class="grid gap-2 pt-2">
        <button
          type="button"
          disabled={cancelando}
          onclick={() => void confirmarCancelacion()}
          class="h-12 rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white font-extrabold text-[14px] cursor-pointer disabled:opacity-50"
        >
          {cancelando ? 'Cancelando...' : 'Sí, cancelar pedido'}
        </button>
        <button
          type="button"
          onclick={() => (showCancelConfirm = false)}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#111317] font-bold text-[13px] cursor-pointer"
        >
          No, seguir con el pedido
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL DE COBRO EN PROCESO -->
{#if showModalCobro && cobroActivo}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 160 }}
    onclick={() => (showModalCobro = false)}
    class="fixed inset-0 z-50 bg-[#111317]/65 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.94, duration: 180 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[420px] bg-white rounded-[32px] overflow-hidden border border-[#D8D1C8] shadow-2xl"
    >
      <div class="bg-[#111317] text-white p-6 space-y-2">
        <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#16A34A]/25 border border-[#4ADE80]/40 text-[#86EFAC] text-[11px] font-extrabold uppercase tracking-wider">
          Pago en proceso
        </span>
        <p class="text-[12px] font-semibold text-white/70 pt-1">Monto a pagar</p>
        <p class="text-[34px] font-black text-white tabular-nums leading-none">
          {formatearPesos(cobroActivo.monto)}
        </p>
        <p class="text-[12.5px] font-medium text-[#FBB086]">
          Tu cadete llegó y te está esperando
        </p>
      </div>

      <div class="p-6 space-y-4">
        <div class="flex items-center justify-between text-[13px]">
          <span class="text-[#5E5851] font-semibold">Cadete</span>
          <span class="font-extrabold text-[#111317]">{cadeteDatos?.nombre || 'Tu cadete'}</span>
        </div>
        <div class="flex items-center justify-between text-[13px]">
          <span class="text-[#5E5851] font-semibold">Pedido</span>
          <span class="font-extrabold text-[#111317]">#{pedido.id_pedido}</span>
        </div>

        <div class="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onclick={() => {
              showModalCobro = false;
              irAlChat();
            }}
            class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#111317] font-bold text-[13px] inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <MessageSquareText class="w-4 h-4 text-[#CC4F1C]" />
            Chat
          </button>
          <button
            type="button"
            onclick={() => (showModalCobro = false)}
            class="h-11 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white font-bold text-[13px] cursor-pointer"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL DE SUSCRIPCIÓN PUSH -->
{#if showPushPrompt}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => {
      recordarAhoraNo();
      showPushPrompt = false;
    }}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.95, duration: 170 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[410px] bg-white rounded-[30px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <div class="w-11 h-11 rounded-2xl bg-[#FDF2EA] border border-[#EBB897] text-[#CC4F1C] flex items-center justify-center">
        <Bell class="w-5 h-5" />
      </div>
      <h3 class="text-[19px] font-extrabold text-[#111317]">
        ¿Te avisamos cómo va tu pedido?
      </h3>
      <p class="text-[13.5px] font-medium text-[#4B4640] leading-relaxed">
        Te enviamos una notificación cuando un cadete lo tome, cuando vaya en camino y si te escribe por chat, aunque cierres la app.
      </p>
      <div class="grid gap-2 pt-1">
        <button
          type="button"
          onclick={async () => {
            showPushPrompt = false;
            try {
              const ok = await activarAvisos();
              onToast(
                ok
                  ? 'Notificaciones activadas para tus pedidos.'
                  : 'Podés activar las notificaciones cuando quieras desde Perfil.'
              );
            } catch {
              onToast('No pudimos activar los avisos en este momento.');
            }
          }}
          class="h-12 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] text-white font-extrabold text-[14px] cursor-pointer"
        >
          Sí, avisame
        </button>
        <button
          type="button"
          onclick={() => {
            recordarAhoraNo();
            showPushPrompt = false;
          }}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#3D3833] font-bold text-[13px] cursor-pointer"
        >
          Ahora no
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL DE RECLAMO DEL PEDIDO -->
<QuickReclamoModal
  open={showReclamoModal}
  {pedido}
  onClose={() => (showReclamoModal = false)}
  onToast={onToast}
  onCreated={(idReclamo) => {
    showReclamoModal = false;
    onOpenReclamoEnPerfil(idReclamo);
  }}
/>
