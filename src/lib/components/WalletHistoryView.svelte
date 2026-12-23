<script lang="ts">
  import { fade, scale, slide } from 'svelte/transition';
  import {
    ArrowLeft,
    Bell,
    Briefcase,
    Check,
    CheckCircle2,
    Copy,
    Edit3,
    Flag,
    Home,
    LocateFixed,
    LogOut,
    MapPin,
    MessageCircle,
    Phone,
    Plus,
    Search,
    Send,
    ShieldCheck,
    Star,
    Trash2,
    X
  } from 'lucide-svelte';
  import type {
    ClienteSesion,
    PedidoRow,
    ReclamoDetalle,
    ReclamoResumen,
    TipoFavorita,
    UbicacionFavorita
  } from '$lib/services/supabase';
  import {
    MAX_FAVORITAS,
    TIPOS_FAVORITA,
    actualizarDatosCliente,
    cerrarSesionCliente,
    formatearPesos,
    iniciales,
    modificarFavoritas,
    nuevaFavorita,
    telefonoPendiente,
    validarTelefono
  } from '$lib/services/sesion';
  import {
    ESTADOS_RECLAMO,
    LARGO_MAX_RECLAMO,
    enlaceWhatsappCentral,
    errorReclamo,
    escribirEnReclamo,
    escucharReclamos,
    misReclamos,
    textoWhatsapp,
    verReclamo
  } from '$lib/services/reclamos';
  import {
    buscarDirecciones,
    buscarEnMapa,
    direccionDeCoords,
    precargarIndice,
    sugerirDirecciones,
    type DireccionTexto,
    type ResultadoDireccion
  } from '$lib/services/direcciones';
  import {
    activarAvisos,
    avisosDisponibles,
    desactivarAvisos,
    estadoAvisos,
    type EstadoAvisos
  } from '$lib/services/avisosPush';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import RoutePickerMap from './RoutePickerMap.svelte';
  import QuickReclamoModal from './QuickReclamoModal.svelte';

  interface Props {
    cliente: ClienteSesion;
    orders: PedidoRow[];
    initialReclamoId?: number | null;
    focusPhoneField?: boolean;
    onClienteUpdated: (nuevo: ClienteSesion) => void;
    onOpenOrderById: (idPedido: number) => void;
    onSignedOut: () => void;
    onToast: (msg: string) => void;
  }

  let {
    cliente,
    orders,
    initialReclamoId = null,
    focusPhoneField = false,
    onClienteUpdated,
    onOpenOrderById,
    onSignedOut,
    onToast
  }: Props = $props();

  // ---------------- Mis datos ----------------
  let nombreInput = $state('');
  let telefonoInput = $state('');
  let errorNombre = $state('');
  let errorTelefono = $state('');
  let guardandoDatos = $state(false);
  let phoneEl = $state<HTMLInputElement | null>(null);
  let avatarError = $state(false);

  $effect(() => {
    nombreInput = cliente.nombre_cliente || '';
    telefonoInput = telefonoPendiente(cliente.telefono_cliente)
      ? ''
      : String(cliente.telefono_cliente || '');
  });

  $effect(() => {
    if (focusPhoneField && phoneEl) {
      phoneEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => phoneEl?.focus(), 250);
    }
  });

  const telGuardadoLimpio = $derived(
    telefonoPendiente(cliente.telefono_cliente) ? '' : String(cliente.telefono_cliente || '')
  );
  const datosCambiaron = $derived(
    nombreInput.trim() !== (cliente.nombre_cliente || '') ||
      telefonoInput.replace(/\D/g, '') !== telGuardadoLimpio
  );

  async function guardarDatosPerfil(e: SubmitEvent) {
    e.preventDefault();
    if (guardandoDatos) return;
    const nom = nombreInput.trim();
    const tel = validarTelefono(telefonoInput);
    errorNombre = nom ? '' : 'Ingresá tu nombre';
    errorTelefono = tel ? '' : 'Ingresá un teléfono válido (entre 8 y 15 dígitos, sin 0 ni 15)';
    if (!nom || !tel) return;

    guardandoDatos = true;
    try {
      const fila = await actualizarDatosCliente(cliente.id_cliente, {
        nombre: nom,
        telefono: tel
      });
      onClienteUpdated({
        ...cliente,
        nombre_cliente: fila.nombre_cliente,
        telefono_cliente: fila.telefono_cliente
      });
      onToast('Tus datos fueron actualizados.');
    } catch (err) {
      console.error('Error guardando datos del cliente:', err);
      onToast('No pudimos guardar tus datos. Probá de nuevo.');
    } finally {
      guardandoDatos = false;
    }
  }

  // ---------------- Notificaciones Push ----------------
  let pushState = $state<EstadoAvisos>('inactivo');
  let pushWorking = $state(false);

  async function refrescarEstadoPush() {
    pushState = await estadoAvisos();
  }

  $effect(() => {
    void refrescarEstadoPush();
    // Si el cliente cambia el permiso desde el navegador y vuelve a la app
    const alVolver = () => {
      if (document.visibilityState === 'visible') void refrescarEstadoPush();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  });

  async function togglePush() {
    if (pushWorking) return;
    pushWorking = true;
    try {
      if (pushState === 'activo') {
        await desactivarAvisos();
        onToast('Listo: no vas a recibir más notificaciones en este dispositivo.');
      } else {
        const ok = await activarAvisos();
        onToast(
          ok
            ? 'Notificaciones push activadas.'
            : 'El navegador no dio permiso para mostrar notificaciones.'
        );
      }
    } catch (err) {
      console.warn('[Avisos] Error al cambiar el estado:', err);
      onToast('No pudimos cambiar las notificaciones. Probá de nuevo.');
    } finally {
      await refrescarEstadoPush();
      pushWorking = false;
    }
  }

  // ---------------- Estadísticas reales del cliente ----------------
  const enviosEntregados = $derived(
    orders.filter((p) => p.estado_pedido === 'entregado' || p.estado_pedido === 'rendido')
  );

  const gastoMesActual = $derived.by(() => {
    const ahora = new Date();
    const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime();
    return enviosEntregados
      .filter((p) => new Date(p.fecha_pedido).getTime() >= inicioMes)
      .reduce((acc, p) => acc + (Number(p.coste_pedido) || 0), 0);
  });

  const textoClienteDesde = $derived.by(() => {
    if (!cliente.cliente_desde) return 'Pico Truncado, Santa Cruz';
    const d = new Date(cliente.cliente_desde);
    if (Number.isNaN(d.getTime())) return 'Pico Truncado, Santa Cruz';
    return `Cliente desde ${d.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })}`;
  });

  // ---------------- Ubicaciones Favoritas (con Mapa MapLibre unificado) ----------------
  let editFavTarget = $state<UbicacionFavorita | null>(null);
  let deleteFavTarget = $state<UbicacionFavorita | null>(null);
  let showAddFavModal = $state(false);

  let favTipo = $state<TipoFavorita>('casa');
  let favNombre = $state('');
  let favCoords = $state<{ lat: number; lng: number } | null>(null);
  let favDireccion = $state<DireccionTexto | null>(null);
  let favDirCargando = $state(false);
  let favError = $state('');
  let favWorking = $state(false);

  // Buscador dentro del modal de nueva favorita
  let favSearchText = $state('');
  let favSearchResults = $state<ResultadoDireccion[]>([]);
  let favSearchEmpty = $state('');
  let favShowResults = $state(false);
  let favSearching = $state(false);
  let favGpsLoading = $state(false);
  let favMapRef = $state<ReturnType<typeof RoutePickerMap> | null>(null);
  let favSearchToken = 0;
  let favSuggestTimer: ReturnType<typeof setTimeout> | null = null;
  let favReverseToken = 0;

  function abrirModalNuevaFavorita() {
    if (cliente.favoritas.length >= MAX_FAVORITAS) return;
    precargarIndice();
    const sugerido =
      (['casa', 'trabajo'] as TipoFavorita[]).find(
        (t) => !cliente.favoritas.some((f) => f.tipo === t)
      ) || 'otro';
    favTipo = sugerido;
    favNombre = TIPOS_FAVORITA[sugerido].nombrePorDefecto;
    favCoords = null;
    favDireccion = null;
    favError = '';
    favSearchText = '';
    favShowResults = false;
    showAddFavModal = true;
  }

  function fijarPuntoNuevaFav(
    coords: { lat: number; lng: number },
    direccionConocida: DireccionTexto | null = null,
    centrar = false
  ) {
    favCoords = { lat: Number(coords.lat), lng: Number(coords.lng) };
    favError = '';
    if (centrar) setTimeout(() => favMapRef?.encuadrar(), 60);

    const token = ++favReverseToken;
    if (direccionConocida) {
      favDireccion = direccionConocida;
      favDirCargando = false;
      return;
    }
    favDireccion = null;
    favDirCargando = true;
    void direccionDeCoords(favCoords)
      .then((enc) => {
        if (token === favReverseToken) favDireccion = enc;
      })
      .finally(() => {
        if (token === favReverseToken) favDirCargando = false;
      });
  }

  function handleFavSearchInput() {
    if (favSuggestTimer) clearTimeout(favSuggestTimer);
    if (!favSearchText.trim()) {
      favSearchToken++;
      favShowResults = false;
      return;
    }
    favSuggestTimer = setTimeout(async () => {
      const q = favSearchText.trim();
      if (q.length < 2) return;
      const token = ++favSearchToken;
      const sugs = await sugerirDirecciones(q);
      if (token !== favSearchToken) return;
      favSearchResults = sugs;
      if (sugs.length > 0) {
        favSearchEmpty = '';
        favShowResults = true;
      } else if (q.length >= 3) {
        favSearchEmpty = 'No está en el índice local. Tocá "Buscar" para buscar en todo el mapa.';
        favShowResults = true;
      }
    }, 150);
  }

  async function handleFavFullSearch(enTodoElMapa = false) {
    if (favSuggestTimer) clearTimeout(favSuggestTimer);
    const q = favSearchText.trim();
    if (q.length < 3) {
      favSearchEmpty = 'Escribí calle y número o lugar.';
      favShowResults = true;
      return;
    }
    const token = ++favSearchToken;
    favSearching = true;
    favSearchResults = [];
    favSearchEmpty = 'Buscando...';
    favShowResults = true;
    try {
      const limites = favMapRef?.obtenerLimitesBusqueda() ?? null;
      const res = enTodoElMapa
        ? await buscarEnMapa(q, limites)
        : await buscarDirecciones(q, limites);
      if (token !== favSearchToken) return;
      favSearchResults = res;
      favSearchEmpty = res.length
        ? ''
        : 'No encontramos esa dirección. Tocá el mapa para marcarla.';
    } catch {
      if (token === favSearchToken) {
        favSearchEmpty = 'No pudimos buscar la dirección. Tocá el mapa.';
      }
    } finally {
      favSearching = false;
    }
  }

  function usarGpsFavorita() {
    if (!('geolocation' in navigator)) {
      favError = 'Tu navegador no permite obtener la ubicación GPS.';
      return;
    }
    favGpsLoading = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        favGpsLoading = false;
        fijarPuntoNuevaFav({ lat: pos.coords.latitude, lng: pos.coords.longitude }, null, true);
      },
      (err) => {
        favGpsLoading = false;
        favError =
          err.code === 1
            ? 'Permití el acceso a tu ubicación en el navegador.'
            : 'No pudimos obtener tu ubicación. Tocá el mapa.';
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  }

  async function guardarNuevaFavorita() {
    if (favWorking) return;
    const nom = favNombre.trim();
    if (!nom) {
      favError = 'Poné un nombre para reconocerla.';
      return;
    }
    if (!favCoords) {
      favError = 'Marcá la ubicación en el mapa o buscala arriba.';
      return;
    }
    favWorking = true;
    favError = '';
    try {
      const item = nuevaFavorita({
        tipo: favTipo,
        nombre: nom,
        direccion: favDireccion?.titulo || '',
        zona: favDireccion?.zona || '',
        lat: favCoords.lat,
        lng: favCoords.lng
      });
      const actualizadas = await modificarFavoritas(cliente.id_cliente, (l) => [...l, item]);
      onClienteUpdated({ ...cliente, favoritas: actualizadas });
      showAddFavModal = false;
      onToast('Ubicación guardada en tus favoritas.');
    } catch (err: any) {
      favError = err?.paraUsuario ? err.message : 'No pudimos guardar la ubicación.';
    } finally {
      favWorking = false;
    }
  }

  function abrirEditarFavorita(fav: UbicacionFavorita) {
    editFavTarget = fav;
    favTipo = fav.tipo;
    favNombre = fav.nombre;
    favError = '';
  }

  async function guardarEdicionFavorita() {
    if (!editFavTarget || favWorking) return;
    const nom = favNombre.trim();
    if (!nom) {
      favError = 'Poné un nombre para reconocerla.';
      return;
    }
    favWorking = true;
    try {
      const idObj = editFavTarget.id;
      const actualizadas = await modificarFavoritas(cliente.id_cliente, (l) =>
        l.map((f) => (f.id === idObj ? { ...f, tipo: favTipo, nombre: nom } : f))
      );
      onClienteUpdated({ ...cliente, favoritas: actualizadas });
      editFavTarget = null;
      onToast('Ubicación actualizada.');
    } catch (err: any) {
      favError = err?.paraUsuario ? err.message : 'No pudimos actualizar la ubicación.';
    } finally {
      favWorking = false;
    }
  }

  async function confirmarEliminarFavorita() {
    if (!deleteFavTarget || favWorking) return;
    favWorking = true;
    try {
      const idObj = deleteFavTarget.id;
      const actualizadas = await modificarFavoritas(cliente.id_cliente, (l) =>
        l.filter((f) => f.id !== idObj)
      );
      onClienteUpdated({ ...cliente, favoritas: actualizadas });
      deleteFavTarget = null;
      onToast('Ubicación eliminada.');
    } catch {
      onToast('No pudimos eliminar la ubicación.');
    } finally {
      favWorking = false;
    }
  }

  // ---------------- Mis Reclamos (en Perfil, con conversación en vivo) ----------------
  let reclamosList = $state<ReclamoResumen[]>([]);
  let cargandoReclamos = $state(true);
  let reclamoAbierto = $state<ReclamoDetalle | null>(null);
  let mensajeReclamoInput = $state('');
  let enviandoMensajeReclamo = $state(false);
  let whatsappReclamoHref = $state<string | null>(null);
  let showNuevoReclamoModal = $state(false);

  const reclamosSinLeer = $derived(
    reclamosList.reduce((acc, r) => acc + (r.no_leidos || 0), 0)
  );

  async function cargarListaReclamos() {
    cargandoReclamos = true;
    try {
      reclamosList = (await misReclamos()) || [];
    } catch (err) {
      console.warn('[Perfil] No se pudieron cargar los reclamos:', err);
    } finally {
      cargandoReclamos = false;
    }
  }

  async function abrirDetalleReclamo(idReclamo: number) {
    try {
      const det = await verReclamo(idReclamo);
      reclamoAbierto = det;
      whatsappReclamoHref = await enlaceWhatsappCentral(textoWhatsapp(det.reclamo));
      await cargarListaReclamos();
    } catch (err) {
      console.error('[Reclamos] No se pudo abrir:', err);
      onToast('No se pudo abrir el reclamo.');
    }
  }

  async function enviarRespuestaReclamo(e: SubmitEvent) {
    e.preventDefault();
    if (!reclamoAbierto || enviandoMensajeReclamo) return;
    const txt = mensajeReclamoInput.trim();
    if (!txt) return;

    enviandoMensajeReclamo = true;
    try {
      const actualizado = await escribirEnReclamo(reclamoAbierto.reclamo.id_reclamo, txt);
      reclamoAbierto = actualizado;
      mensajeReclamoInput = '';
      void cargarListaReclamos();
    } catch (err) {
      onToast(errorReclamo(err));
    } finally {
      enviandoMensajeReclamo = false;
    }
  }

  $effect(() => {
    const idCli = cliente.id_cliente;
    void cargarListaReclamos();

    const cortar = escucharReclamos(idCli, ({ id_reclamo }) => {
      if (reclamoAbierto && reclamoAbierto.reclamo.id_reclamo === id_reclamo && id_reclamo) {
        void abrirDetalleReclamo(id_reclamo);
      } else {
        void cargarListaReclamos();
      }
      if (id_reclamo) {
        void notificationsStore.pushLocal({
          tag: `reclamo-${id_reclamo}`,
          title: `Respuesta de la central · Reclamo #${id_reclamo}`,
          body: 'Tenés una actualización en Mis reclamos.',
          url: `/?reclamo=${id_reclamo}`
        });
      }
    });

    return () => cortar();
  });

  $effect(() => {
    if (initialReclamoId) {
      void abrirDetalleReclamo(initialReclamoId);
    }
  });

  function haceTexto(iso: string): string {
    const d = new Date(iso);
    const seg = (Date.now() - d.getTime()) / 1000;
    if (seg < 60) return 'recién';
    if (seg < 3600) return `hace ${Math.floor(seg / 60)} min`;
    if (seg < 86400) return `hace ${Math.floor(seg / 3600)} h`;
    return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
  }

  function horaMensajeReclamo(iso: string): string {
    const d = new Date(iso);
    const hoy = d.toDateString() === new Date().toDateString();
    return d.toLocaleString(
      'es-AR',
      hoy
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    );
  }

  // ---------------- Cuenta y Logout ----------------
  let cerrandoSesion = $state(false);
  let idCopiado = $state(false);

  async function copiarIdCliente() {
    try {
      await navigator.clipboard.writeText(cliente.id_cliente);
      idCopiado = true;
      onToast('ID de cliente copiado.');
      setTimeout(() => (idCopiado = false), 2000);
    } catch {
      onToast('No se pudo copiar el ID.');
    }
  }

  async function handleCerrarSesion() {
    if (cerrandoSesion) return;
    cerrandoSesion = true;
    await cerrarSesionCliente();
    onSignedOut();
  }
</script>

<div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
  <!-- =====================================================================
       COLUMNA IZQUIERDA: PERFIL, MIS DATOS, AVISOS PUSH Y CUENTA
       ===================================================================== -->
  <div class="lg:col-span-5 space-y-5">
    <!-- Tarjeta Principal de Perfil y Datos -->
    <div class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.06)] p-6 space-y-6">
      <div class="flex flex-col items-center text-center pt-1">
        <div class="w-20 h-20 rounded-full overflow-hidden bg-[#FDF5F0] border-4 border-white shadow-md ring-1 ring-[#EBB897] flex items-center justify-center text-2xl font-extrabold text-[#111317] mb-3">
          {#if cliente.foto && !avatarError}
            <img
              src={cliente.foto}
              alt=""
              referrerpolicy="no-referrer"
              onerror={() => (avatarError = true)}
              class="w-full h-full object-cover"
            />
          {:else}
            {iniciales(cliente.nombre_cliente)}
          {/if}
        </div>
        <h2 class="text-[22px] font-extrabold tracking-tight text-[#111317]">
          {cliente.nombre_cliente}
        </h2>
        <p class="text-[12.5px] font-medium text-[#5E5851] truncate max-w-full">
          {cliente.email}
        </p>
        <p class="inline-flex items-center gap-1 text-xs font-semibold text-[#4B4640] mt-1">
          <MapPin class="w-3.5 h-3.5 text-[#B33F11]" />
          {textoClienteDesde}
        </p>
      </div>

      {#if telefonoPendiente(cliente.telefono_cliente)}
        <div class="rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-4 py-3 flex items-center gap-2.5 text-[12.5px] font-semibold text-[#92400E]">
          <Phone class="w-4 h-4 text-[#D97706] shrink-0" />
          <span>Cargá tu teléfono abajo para que el cadete pueda llamarte si lo necesita al entregar.</span>
        </div>
      {/if}

      <form onsubmit={guardarDatosPerfil} novalidate class="space-y-4">
        <h3 class="text-[15px] font-extrabold text-[#111317]">Mis datos</h3>

        <div>
          <label for="perfil-nombre" class="block text-[12.5px] font-bold text-[#111317] mb-1">
            Nombre completo
          </label>
          <input
            id="perfil-nombre"
            type="text"
            maxlength="80"
            bind:value={nombreInput}
            oninput={() => (errorNombre = '')}
            class="w-full h-11 px-4 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] font-semibold text-[#111317] focus:outline-none focus:border-[#CC4F1C] focus:bg-white transition-colors"
          />
          {#if errorNombre}
            <p class="text-xs font-bold text-[#B91C1C] mt-1">{errorNombre}</p>
          {/if}
        </div>

        <div>
          <label for="perfil-telefono" class="block text-[12.5px] font-bold text-[#111317] mb-1">
            Teléfono de contacto
          </label>
          <input
            bind:this={phoneEl}
            id="perfil-telefono"
            type="tel"
            inputmode="tel"
            bind:value={telefonoInput}
            oninput={() => (errorTelefono = '')}
            placeholder="Ej: 2974123456"
            class="w-full h-11 px-4 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] font-semibold font-mono text-[#111317] focus:outline-none focus:border-[#CC4F1C] focus:bg-white transition-colors"
          />
          <p class="text-[11px] font-medium text-[#5E5851] mt-1">
            Con característica, sin 0 ni 15.
          </p>
          {#if errorTelefono}
            <p class="text-xs font-bold text-[#B91C1C] mt-1">{errorTelefono}</p>
          {/if}
        </div>

        <div>
          <span class="block text-[12.5px] font-bold text-[#111317] mb-1">Email (Google)</span>
          <div class="h-11 px-4 rounded-2xl bg-[#F4F1EC] border border-[#E4DDD4] text-[13.5px] font-medium text-[#5E5851] flex items-center truncate select-all">
            {cliente.email || '—'}
          </div>
        </div>

        <button
          type="submit"
          disabled={!datosCambiaron || guardandoDatos}
          class="w-full h-11 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] text-white text-[13.5px] font-bold shadow-xs transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {guardandoDatos ? 'Guardando...' : 'Guardar cambios'}
        </button>
      </form>
    </div>

    <!-- Tarjeta de Avisos Push y Cuenta -->
    <div class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.05)] p-6 space-y-5">
      {#if avisosDisponibles()}
        <div class="flex items-center justify-between gap-3 pb-4 border-b border-[#EAE4DC]">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-2xl bg-[#FDF2EA] border border-[#EBB897] text-[#CC4F1C] flex items-center justify-center shrink-0">
              <Bell class="w-4 h-4" />
            </div>
            <div class="min-w-0">
              <p class="text-[14px] font-extrabold text-[#111317]">Notificaciones Push</p>
              <p class="text-[11.5px] font-medium text-[#5E5851] truncate">
                {pushState === 'activo'
                  ? 'Activas en este dispositivo'
                  : pushState === 'bloqueado'
                    ? 'Bloqueadas: habilitalas en los permisos del sitio del navegador'
                    : 'Apagadas · recibí alertas con la app cerrada'}
              </p>
            </div>
          </div>

          {#if avisosDisponibles()}
            <!-- Interruptor: refleja si este dispositivo está suscripto de verdad -->
            <button
              type="button"
              role="switch"
              aria-checked={pushState === 'activo'}
              aria-label="Notificaciones push"
              disabled={pushWorking || pushState === 'bloqueado'}
              title={pushState === 'bloqueado' ? 'El navegador bloqueó las notificaciones de este sitio' : ''}
              onclick={() => void togglePush()}
              class={`relative w-[52px] h-[30px] rounded-full border transition-colors cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed ${
                pushState === 'activo'
                  ? 'bg-[#CC4F1C] border-[#B33F11]'
                  : 'bg-[#E4DFD8] border-[#D4CCC2]'
              }`}
            >
              <span
                class={`absolute top-[3px] left-[3px] w-[22px] h-[22px] rounded-full bg-white shadow transition-transform duration-200 flex items-center justify-center ${
                  pushState === 'activo' ? 'translate-x-[22px]' : ''
                }`}
              >
                {#if pushWorking}
                  <span class="w-3 h-3 rounded-full border-2 border-[#CC4F1C] border-t-transparent animate-spin"></span>
                {/if}
              </span>
            </button>
          {/if}
        </div>
      {/if}

      <div class="space-y-3">
        <h3 class="text-[15px] font-extrabold text-[#111317]">Cuenta</h3>

        <div class="rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[10.5px] font-bold uppercase tracking-wider text-[#5E5851]">
              ID de cliente
            </p>
            <p class="font-mono text-[11.5px] font-semibold text-[#3D3833] truncate">
              {cliente.id_cliente}
            </p>
          </div>
          <button
            type="button"
            onclick={() => void copiarIdCliente()}
            title="Copiar ID de cliente"
            class="w-9 h-9 rounded-xl bg-white border border-[#DCD5CC] flex items-center justify-center text-[#111317] hover:border-[#CC4F1C] shrink-0 cursor-pointer"
          >
            {#if idCopiado}
              <Check class="w-4 h-4 text-[#16A34A]" />
            {:else}
              <Copy class="w-4 h-4" />
            {/if}
          </button>
        </div>

        <button
          type="button"
          disabled={cerrandoSesion}
          onclick={() => void handleCerrarSesion()}
          class="w-full h-11 rounded-full border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#DC2626] text-[#B91C1C] hover:text-white text-[13.5px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
        >
          <LogOut class="w-4 h-4" />
          {cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar sesión'}
        </button>
      </div>
    </div>
  </div>

  <!-- =====================================================================
       COLUMNA DERECHA: KPIS REALES, UBICACIONES FAVORITAS Y MIS RECLAMOS
       ===================================================================== -->
  <div class="lg:col-span-7 space-y-5">
    <!-- 3 Tarjetas KPI reales -->
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <div class="bg-white border border-[#DED8D0] rounded-[24px] p-5 shadow-2xs">
        <p class="text-[11px] font-bold uppercase tracking-wider text-[#554F49]">
          Envíos entregados
        </p>
        <p class="text-[28px] font-extrabold text-[#111317] mt-1 tabular-nums">
          {enviosEntregados.length}
        </p>
        <p class="text-[11.5px] font-medium text-[#4B4640] mt-0.5">En Pico Truncado</p>
      </div>

      <div class="bg-[#FDF5F0] border border-[#E5CEBF] rounded-[24px] p-5 shadow-2xs">
        <p class="text-[11px] font-bold uppercase tracking-wider text-[#9A330B]">
          Total del mes
        </p>
        <p class="text-[26px] font-extrabold text-[#111317] mt-1 tabular-nums">
          {formatearPesos(gastoMesActual)}
        </p>
        <p class="text-[11.5px] font-semibold text-[#9A330B] mt-0.5">
          Envíos finalizados
        </p>
      </div>

      <div class="bg-[#111317] text-white rounded-[24px] p-5 border border-white/12 relative overflow-hidden shadow-sm">
        <div class="absolute -right-6 -top-6 w-24 h-24 rounded-full bg-[#CC4F1C]/26 blur-xl pointer-events-none"></div>
        <p class="text-[11px] font-bold uppercase tracking-wider text-white/75">
          Favoritas guardadas
        </p>
        <p class="text-[26px] font-extrabold mt-1 text-white tabular-nums">
          {cliente.favoritas.length} / {MAX_FAVORITAS}
        </p>
        <p class="text-[11.5px] text-[#FBB086] mt-1 inline-flex items-center gap-1 font-bold">
          <ShieldCheck class="w-3.5 h-3.5" />
          Acceso en 1 toque
        </p>
      </div>
    </div>

    <!-- UBICACIONES FAVORITAS -->
    <section class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.05)] p-6 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-[18px] font-extrabold tracking-tight text-[#111317]">
            Ubicaciones favoritas
          </h3>
          <p class="text-xs font-medium text-[#4B4640]">
            Elegilas rápido como punto de retiro o entrega al pedir un envío
          </p>
        </div>

        <button
          type="button"
          disabled={cliente.favoritas.length >= MAX_FAVORITAS}
          onclick={abrirModalNuevaFavorita}
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#111317] hover:bg-[#CC4F1C] text-white text-[12px] font-bold transition-colors cursor-pointer disabled:opacity-40"
        >
          <Plus class="w-3.5 h-3.5" />
          Agregar ubicación
        </button>
      </div>

      {#if cliente.favoritas.length === 0}
        <div class="rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC] py-8 px-4 text-center space-y-1.5">
          <Star class="w-6 h-6 text-[#CC4F1C] mx-auto" />
          <p class="text-[14px] font-extrabold text-[#111317]">Todavía no guardaste ubicaciones</p>
          <p class="text-[12.5px] font-medium text-[#5E5851] inline-flex items-center justify-center gap-1 flex-wrap">
            <span>Agregá tu casa o tu trabajo acá, o guardalas con la estrella</span>
            <Star class="w-3.5 h-3.5 text-[#CC4F1C] inline" />
            <span>al pedir un envío.</span>
          </p>
        </div>
      {:else}
        <div class="divide-y divide-[#ECE6DF]">
          {#each cliente.favoritas as fav (fav.id)}
            <div class="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <span class="w-11 h-11 rounded-2xl bg-[#FDF5F0] border border-[#EBB897] text-[#B33F11] flex items-center justify-center shrink-0">
                  {#if fav.tipo === 'casa'}
                    <Home class="w-5 h-5" />
                  {:else if fav.tipo === 'trabajo'}
                    <Briefcase class="w-5 h-5" />
                  {:else}
                    <MapPin class="w-5 h-5" />
                  {/if}
                </span>
                <div class="min-w-0">
                  <p class="text-[14px] font-extrabold text-[#111317] truncate">{fav.nombre}</p>
                  <p class="text-[12px] font-medium text-[#5E5851] truncate">
                    {[fav.direccion, fav.zona].filter(Boolean).join(', ') ||
                      `${fav.lat.toFixed(4)}, ${fav.lng.toFixed(4)}`}
                  </p>
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onclick={() => abrirEditarFavorita(fav)}
                  title={`Editar ${fav.nombre}`}
                  class="w-9 h-9 rounded-xl text-[#4B4640] hover:text-[#111317] hover:bg-[#F7F4F0] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Edit3 class="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onclick={() => (deleteFavTarget = fav)}
                  title={`Eliminar ${fav.nombre}`}
                  class="w-9 h-9 rounded-xl text-[#B91C1C]/80 hover:text-[#B91C1C] hover:bg-[#FEF2F2] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Trash2 class="w-4 h-4" />
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <!-- MIS RECLAMOS E HISTORIAL CON LA CENTRAL (integrado en Perfil) -->
    <section class="bg-white rounded-[32px] border border-[#DED8D0] shadow-[0_14px_40px_rgba(17,19,23,0.05)] p-6 space-y-4">
      {#if !reclamoAbierto}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5">
            <span class="w-10 h-10 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] flex items-center justify-center shrink-0">
              <Flag class="w-4 h-4" />
            </span>
            <div>
              <div class="flex items-center gap-2">
                <h3 class="text-[18px] font-extrabold tracking-tight text-[#111317]">
                  Mis reclamos
                </h3>
                {#if reclamosSinLeer > 0}
                  <span class="px-2 py-0.5 rounded-full bg-[#CC4F1C] text-white text-[11px] font-black">
                    {reclamosSinLeer} sin leer
                  </span>
                {/if}
              </div>
              <p class="text-xs font-medium text-[#4B4640]">
                Historial de tickets y respuestas en vivo de la central
              </p>
            </div>
          </div>

          <button
            type="button"
            onclick={() => (showNuevoReclamoModal = true)}
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[12px] font-bold transition-colors cursor-pointer"
          >
            Nuevo reclamo
          </button>
        </div>

        <p class="text-[12px] font-medium text-[#5E5851]">
          Para reclamar por un envío puntual, también podés abrirlo en <strong>Pedidos</strong> y tocar "Tuve un problema".
        </p>

        {#if cargandoReclamos && reclamosList.length === 0}
          <p class="py-6 text-center text-[13px] font-semibold text-[#5E5851]">
            Cargando tus reclamos…
          </p>
        {:else if reclamosList.length === 0}
          <div class="rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC] py-8 px-4 text-center space-y-1.5">
            <div class="w-11 h-11 rounded-2xl bg-[#FDF2EA] border border-[#EBB897] text-[#CC4F1C] flex items-center justify-center mx-auto">
              <CheckCircle2 class="w-5 h-5" />
            </div>
            <p class="text-[14px] font-extrabold text-[#111317]">No tenés reclamos</p>
            <p class="text-[12.5px] font-medium text-[#5E5851]">
              Si algo sale mal con un envío o con tu cuenta, escribinos y la central te responde acá.
            </p>
          </div>
        {:else}
          <div class="space-y-2.5">
            {#each reclamosList as r (r.id_reclamo)}
              {@const est = ESTADOS_RECLAMO[r.estado] || ESTADOS_RECLAMO.abierto}
              <button
                type="button"
                onclick={() => void abrirDetalleReclamo(r.id_reclamo)}
                class="w-full text-left p-4 rounded-2xl bg-[#FAF8F5] hover:bg-[#FDF5F0] border border-[#E4DDD4] hover:border-[#CC4F1C]/60 transition-colors flex items-start justify-between gap-3 cursor-pointer"
              >
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${est.clases}`}>
                      {est.texto}
                    </span>
                    <span class="text-[11.5px] font-semibold text-[#5E5851] tabular-nums">
                      #{r.id_reclamo}{r.id_pedido ? ` · Pedido #${r.id_pedido}` : ''}
                    </span>
                  </div>
                  <p class="mt-1.5 text-[14px] font-extrabold text-[#111317] truncate">
                    {r.motivo}
                  </p>
                  {#if r.ultimo_texto}
                    <p class="text-[12.5px] font-medium text-[#4B4640] truncate mt-0.5">
                      {r.ultimo_autor === 'central' ? 'Central: ' : ''}{r.ultimo_texto}
                    </p>
                  {/if}
                </div>

                <div class="flex flex-col items-end gap-1.5 shrink-0">
                  <span class="text-[11px] font-semibold text-[#5E5851]">
                    {haceTexto(r.actualizado_en)}
                  </span>
                  {#if r.no_leidos > 0}
                    <span class="min-w-5 h-5 px-1.5 rounded-full bg-[#CC4F1C] text-white text-[11px] font-black flex items-center justify-center">
                      {r.no_leidos}
                    </span>
                  {/if}
                </div>
              </button>
            {/each}
          </div>
        {/if}
      {:else}
        <!-- CONVERSACIÓN DE UN RECLAMO ABIERTO -->
        {@const r = reclamoAbierto.reclamo}
        {@const est = ESTADOS_RECLAMO[r.estado] || ESTADOS_RECLAMO.abierto}
        <div in:slide={{ duration: 200 }} class="space-y-4">
          <button
            type="button"
            onclick={() => (reclamoAbierto = null)}
            class="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-[#4B4640] hover:text-[#111317] cursor-pointer"
          >
            <ArrowLeft class="w-4 h-4" />
            Volver a Mis reclamos
          </button>

          <div class="rounded-2xl bg-[#FAF8F5] border border-[#E4DDD4] p-4 space-y-2.5">
            <div class="flex items-center gap-2 flex-wrap">
              <span class={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${est.clases}`}>
                {est.texto}
              </span>
              <span class="text-[12px] font-semibold text-[#5E5851]">
                Reclamo #{r.id_reclamo}{r.id_pedido ? ` · Pedido #${r.id_pedido}` : ''}
              </span>
            </div>

            <h4 class="text-[17px] font-extrabold text-[#111317]">{r.motivo}</h4>

            <div class="flex flex-wrap gap-2 pt-1">
              {#if r.id_pedido}
                <button
                  type="button"
                  onclick={() => onOpenOrderById(r.id_pedido!)}
                  class="h-9 px-3.5 rounded-full bg-white border border-[#DCD5CC] hover:border-[#CC4F1C] text-[12px] font-bold text-[#111317] cursor-pointer"
                >
                  Ver pedido #{r.id_pedido}
                </button>
              {/if}

              {#if whatsappReclamoHref}
                <a
                  href={whatsappReclamoHref}
                  target="_blank"
                  rel="noopener"
                  class="h-9 px-3.5 rounded-full bg-white border border-[#DCD5CC] hover:border-[#16A34A] text-[12px] font-bold text-[#111317] inline-flex items-center gap-1.5"
                >
                  <MessageCircle class="w-3.5 h-3.5 text-[#16A34A]" />
                  Seguir por WhatsApp
                </a>
              {/if}
            </div>
          </div>

          <!-- Mensajes del ticket -->
          <div class="max-h-80 overflow-y-auto space-y-2.5 p-3 rounded-2xl bg-[#FAF8F5] border border-[#EFEAE4] flex flex-col">
            {#each reclamoAbierto.mensajes as m, idx (idx)}
              {#if m.autor === 'sistema'}
                <p class="self-center px-3 py-1 rounded-full bg-white border border-[#E4DDD4] text-[11px] font-semibold text-[#5E5851] text-center">
                  {m.texto} · {horaMensajeReclamo(m.creado_en)}
                </p>
              {:else}
                {@const mio = m.autor === 'cliente'}
                <div
                  class={`max-w-[85%] px-4 py-2.5 rounded-2xl ${
                    mio
                      ? 'self-end rounded-br-md bg-[#CC4F1C] text-white'
                      : 'self-start rounded-bl-md bg-white border border-[#DCD5CC] text-[#111317]'
                  }`}
                >
                  <p class="text-[13.5px] whitespace-pre-wrap break-words">{m.texto}</p>
                  <p
                    class={`mt-1 text-[10.5px] font-semibold ${
                      mio ? 'text-white/80 text-right' : 'text-[#5E5851]'
                    }`}
                  >
                    {mio ? 'Vos' : 'Central'} · {horaMensajeReclamo(m.creado_en)}
                  </p>
                </div>
              {/if}
            {/each}
          </div>

          {#if r.estado === 'resuelto'}
            <p class="px-3.5 py-2.5 rounded-xl bg-[#ECFDF3] border border-[#BBF7D0] text-[#166534] text-[12.5px] font-semibold flex items-center gap-2">
              <CheckCircle2 class="w-4 h-4 shrink-0 text-[#16A34A]" />
              <span>La central dio este reclamo por resuelto. Si el problema sigue, hacé un reclamo nuevo.</span>
            </p>
          {:else}
            <form onsubmit={enviarRespuestaReclamo} class="flex items-end gap-2">
              <textarea
                rows="2"
                maxlength={LARGO_MAX_RECLAMO}
                bind:value={mensajeReclamoInput}
                placeholder="Escribile a la central…"
                class="flex-1 px-4 py-2.5 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[13.5px] text-[#111317] focus:outline-none focus:border-[#CC4F1C] focus:bg-white resize-none"
              ></textarea>
              <button
                type="submit"
                disabled={!mensajeReclamoInput.trim() || enviandoMensajeReclamo}
                class="h-11 px-4 rounded-2xl bg-[#CC4F1C] hover:bg-[#B33F11] text-white font-bold text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Send class="w-3.5 h-3.5" />
                Enviar
              </button>
            </form>
          {/if}
        </div>
      {/if}
    </section>
  </div>
</div>

<!-- MODAL AGREGAR NUEVA FAVORITA (CON EL MISMO MAPA MAPLIBRE DE TODO DELIVERY) -->
{#if showAddFavModal}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => (showAddFavModal = false)}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
  >
    <div
      transition:scale={{ start: 0.96, duration: 180 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full sm:max-w-[520px] max-h-[92dvh] overflow-y-auto bg-white rounded-t-[32px] sm:rounded-[32px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <div class="flex items-center justify-between">
        <h3 class="text-[19px] font-extrabold text-[#111317]">Nueva ubicación favorita</h3>
        <button
          type="button"
          onclick={() => (showAddFavModal = false)}
          class="w-8 h-8 rounded-full bg-[#F7F4F0] flex items-center justify-center text-[#111317] cursor-pointer"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="grid grid-cols-3 gap-2">
        {#each Object.entries(TIPOS_FAVORITA) as [clave, t] (clave)}
          {@const act = favTipo === clave}
          <button
            type="button"
            onclick={() => {
              const prevDef = TIPOS_FAVORITA[favTipo].nombrePorDefecto;
              favTipo = clave as TipoFavorita;
              if (!favNombre.trim() || favNombre === prevDef) {
                favNombre = t.nombrePorDefecto;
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
        <label for="add-fav-name" class="block text-[12.5px] font-bold text-[#111317] mb-1">
          Nombre
        </label>
        <input
          id="add-fav-name"
          type="text"
          maxlength="40"
          bind:value={favNombre}
          placeholder="Ej: Casa, Trabajo, Gimnasio..."
          class="w-full h-11 px-4 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] font-semibold text-[#111317] focus:outline-none focus:border-[#CC4F1C] focus:bg-white"
        />
      </div>

      <!-- Buscador + GPS -->
      <div class="relative">
        <div class="flex items-center gap-2">
          <div class="flex-1 flex items-center gap-2 h-11 pl-3 pr-1.5 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] focus-within:border-[#CC4F1C] focus-within:bg-white">
            <Search class="w-4 h-4 text-[#5E5851] shrink-0" />
            <input
              type="search"
              autocomplete="off"
              bind:value={favSearchText}
              oninput={handleFavSearchInput}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleFavFullSearch(false);
                }
              }}
              placeholder="Buscar calle y número en Pico Truncado..."
              class="flex-1 min-w-0 h-full bg-transparent text-[13.5px] font-semibold text-[#111317] focus:outline-none"
            />
            <button
              type="button"
              disabled={favSearching}
              onclick={() => void handleFavFullSearch(false)}
              class="h-8 px-3 rounded-lg bg-[#CC4F1C] text-white text-xs font-bold cursor-pointer"
            >
              {favSearching ? '...' : 'Buscar'}
            </button>
          </div>

          <button
            type="button"
            disabled={favGpsLoading}
            onclick={usarGpsFavorita}
            title="Usar mi ubicación actual"
            class="w-11 h-11 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] text-[#CC4F1C] flex items-center justify-center shrink-0 hover:border-[#CC4F1C] cursor-pointer"
          >
            <LocateFixed class={`w-4 h-4 ${favGpsLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {#if favShowResults}
          <ul class="absolute z-40 inset-x-0 mt-1.5 max-h-44 overflow-y-auto rounded-2xl bg-white border border-[#D8D1C8] shadow-xl divide-y divide-[#EFEAE4]">
            {#if favSearchResults.length === 0}
              <li class="px-3.5 py-2.5 text-xs font-medium text-[#5E5851]">{favSearchEmpty}</li>
            {:else}
              {#each favSearchResults as r, idx (idx)}
                <li>
                  <button
                    type="button"
                    onclick={() => {
                      favShowResults = false;
                      favSearchText = '';
                      fijarPuntoNuevaFav({ lat: r.lat, lng: r.lng }, r.direccion, true);
                    }}
                    class="w-full text-left px-3.5 py-2.5 hover:bg-[#FDF5F0] cursor-pointer"
                  >
                    <span class="block text-[13px] font-bold text-[#111317] truncate">
                      {r.direccion.titulo}
                    </span>
                    <span class="block text-[11px] text-[#5E5851] truncate">
                      {[r.detalle, r.direccion.zona].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                </li>
              {/each}
              {#if favSearchText.trim().length >= 3 && favSearchResults[0]?.fuente === 'indice'}
                <li>
                  <button
                    type="button"
                    onclick={() => void handleFavFullSearch(true)}
                    class="w-full text-left px-3.5 py-2 text-xs font-bold text-[#9A330B] hover:bg-[#FDF2EA] cursor-pointer"
                  >
                    ¿No es ninguna? Buscar "{favSearchText.trim()}" en todo el mapa
                  </button>
                </li>
              {/if}
            {/if}
          </ul>
        {/if}
      </div>

      <!-- Mismo mapa MapLibre claro que el resto de la app -->
      <RoutePickerMap
        bind:this={favMapRef}
        mode="single"
        singlePoint={favCoords}
        heightClass="h-[230px]"
        hintText={favCoords
          ? 'Tocá otro punto o arrastrá el pin para ajustar'
          : 'Tocá el mapa para marcar la ubicación favorita'}
        onPickPoint={(_p, coords) => fijarPuntoNuevaFav(coords, null, false)}
      />

      <p class="text-[12.5px] font-semibold text-[#3D3833] flex items-center gap-1.5">
        {#if !favCoords}
          <span>Todavía no marcaste ningún punto.</span>
        {:else if favDirCargando}
          <span>Buscando la dirección…</span>
        {:else if favDireccion}
          <MapPin class="w-4 h-4 text-[#CC4F1C] shrink-0" />
          <span>{[favDireccion.titulo, favDireccion.zona].filter(Boolean).join(', ')}</span>
        {:else}
          <MapPin class="w-4 h-4 text-[#CC4F1C] shrink-0" />
          <span>Punto en el mapa ({favCoords.lat.toFixed(4)}, {favCoords.lng.toFixed(4)})</span>
        {/if}
      </p>

      {#if favError}
        <p class="text-xs font-bold text-[#B91C1C]">{favError}</p>
      {/if}

      <div class="grid grid-cols-2 gap-2.5 pt-1">
        <button
          type="button"
          onclick={() => (showAddFavModal = false)}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[13px] font-bold text-[#3D3833] cursor-pointer"
        >
          Cancelar
        </button>
        <button
          type="button"
          disabled={favWorking}
          onclick={() => void guardarNuevaFavorita()}
          class="h-11 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50"
        >
          {favWorking ? 'Guardando...' : 'Guardar ubicación'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL EDITAR FAVORITA -->
{#if editFavTarget}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => (editFavTarget = null)}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.95, duration: 170 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[400px] bg-white rounded-[30px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <h3 class="text-[18px] font-extrabold text-[#111317]">Editar ubicación</h3>
      <div class="grid grid-cols-3 gap-2">
        {#each Object.entries(TIPOS_FAVORITA) as [clave, t] (clave)}
          {@const act = favTipo === clave}
          <button
            type="button"
            onclick={() => (favTipo = clave as TipoFavorita)}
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

      <input
        type="text"
        maxlength="40"
        bind:value={favNombre}
        class="w-full h-11 px-4 rounded-xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] font-semibold text-[#111317] focus:outline-none focus:border-[#CC4F1C]"
      />

      {#if favError}
        <p class="text-xs font-bold text-[#B91C1C]">{favError}</p>
      {/if}

      <div class="grid grid-cols-2 gap-2">
        <button
          type="button"
          onclick={() => (editFavTarget = null)}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[13px] font-bold text-[#3D3833] cursor-pointer"
        >
          Cancelar
        </button>
        <button
          type="button"
          disabled={favWorking}
          onclick={() => void guardarEdicionFavorita()}
          class="h-11 rounded-full bg-[#CC4F1C] text-white text-[13px] font-bold cursor-pointer"
        >
          Guardar
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL ELIMINAR FAVORITA -->
{#if deleteFavTarget}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={() => (deleteFavTarget = null)}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-center justify-center p-4"
  >
    <div
      transition:scale={{ start: 0.95, duration: 170 }}
      onclick={(e) => e.stopPropagation()}
      class="w-full max-w-[400px] bg-white rounded-[30px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <h3 class="text-[18px] font-extrabold text-[#111317]">
        ¿Eliminar "{deleteFavTarget.nombre}"?
      </h3>
      <p class="text-[13px] font-medium text-[#4B4640]">
        {[deleteFavTarget.direccion, deleteFavTarget.zona].filter(Boolean).join(', ') ||
          'Se quitará de tus ubicaciones rápidas.'}
      </p>
      <div class="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          onclick={() => (deleteFavTarget = null)}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[13px] font-bold text-[#3D3833] cursor-pointer"
        >
          Volver
        </button>
        <button
          type="button"
          disabled={favWorking}
          onclick={() => void confirmarEliminarFavorita()}
          class="h-11 rounded-full bg-[#DC2626] text-white text-[13px] font-bold cursor-pointer"
        >
          Eliminar
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- MODAL NUEVO RECLAMO GENERAL -->
<QuickReclamoModal
  open={showNuevoReclamoModal}
  pedido={null}
  onClose={() => (showNuevoReclamoModal = false)}
  onToast={onToast}
  onCreated={(idReclamo) => {
    showNuevoReclamoModal = false;
    void abrirDetalleReclamo(idReclamo);
  }}
/>
