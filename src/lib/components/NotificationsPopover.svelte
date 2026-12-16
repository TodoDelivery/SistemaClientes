<script lang="ts">
  import { fly } from 'svelte/transition';
  import { Bell, BellRing, CheckCheck, Trash2, X } from 'lucide-svelte';
  import {
    activarAvisos,
    avisosDisponibles,
    estadoAvisos,
    type EstadoAvisos,
    type PushInboxItem
  } from '$lib/services/avisosPush';
  import {
    formatearHoraNotificacion,
    notificationsStore
  } from '$lib/stores/notifications.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
    onNavigateUrl: (url: string) => void;
    onToast: (msg: string) => void;
  }

  let { open, onClose, onNavigateUrl, onToast }: Props = $props();

  let pushEstado = $state<EstadoAvisos>('inactivo');
  let activandoPush = $state(false);

  $effect(() => {
    if (open) {
      void estadoAvisos().then((e) => (pushEstado = e));
      void notificationsStore.reload();
    }
  });

  // Con el panel abierto, la página de atrás no se desplaza (se libera al cerrarlo).
  // Se bloquean la rueda, el arrastre táctil y las teclas de scroll fuera del panel, sin tocar
  // el overflow del documento (eso rompía el encabezado sticky).
  let panelEl = $state<HTMLDivElement | null>(null);
  $effect(() => {
    if (!open) return;
    const dentro = (e: Event) => !!panelEl && e.target instanceof Node && panelEl.contains(e.target);
    const frenar = (e: Event) => {
      if (!dentro(e)) e.preventDefault();
    };
    const TECLAS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    const teclas = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (TECLAS.has(e.key) && !dentro(e)) e.preventDefault();
    };
    const op = { passive: false, capture: true } as const;
    window.addEventListener('wheel', frenar, op);
    window.addEventListener('touchmove', frenar, op);
    window.addEventListener('keydown', teclas, true);
    return () => {
      window.removeEventListener('wheel', frenar, op);
      window.removeEventListener('touchmove', frenar, op);
      window.removeEventListener('keydown', teclas, true);
    };
  });

  async function handleEnablePush() {
    if (activandoPush) return;
    activandoPush = true;
    try {
      const ok = await activarAvisos();
      pushEstado = await estadoAvisos();
      onToast(
        ok
          ? 'Notificaciones push activadas en este dispositivo.'
          : 'No se otorgó permiso de notificaciones en el navegador.'
      );
    } catch {
      onToast('No pudimos activar las notificaciones push.');
    } finally {
      activandoPush = false;
    }
  }

  async function handleClickItem(item: PushInboxItem) {
    if (item.unread) {
      await notificationsStore.markRead(item.id);
    }
    onClose();
    if (item.url) {
      onNavigateUrl(item.url);
    }
  }
</script>

{#if open}
  <!-- Backdrop invisible para cerrar al tocar afuera -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div onclick={onClose} class="fixed inset-0 z-40"></div>

  <div
    bind:this={panelEl}
    transition:fly={{ y: 8, duration: 180 }}
    class="fixed sm:absolute right-3 sm:right-0 left-3 sm:left-auto top-[78px] sm:top-[54px] sm:w-[385px] max-h-[78dvh] flex flex-col bg-white rounded-[28px] border border-[#D8D1C8] shadow-[0_24px_58px_rgba(17,19,23,0.22)] z-50 overflow-hidden"
  >
    <!-- Header -->
    <div class="px-4 pt-4 pb-3 border-b border-[#EAE4DC] flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <Bell class="w-4 h-4 text-[#CC4F1C] shrink-0" />
        <span class="text-[14px] font-extrabold text-[#111317] truncate">
          Notificaciones recibidas
        </span>
        {#if notificationsStore.items.length > 0}
          <span class="px-2 py-0.5 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[11px] font-extrabold text-[#3D3833] tabular-nums">
            {notificationsStore.items.length}
          </span>
        {/if}
      </div>

      <button
        type="button"
        onclick={onClose}
        aria-label="Cerrar notificaciones"
        class="w-7 h-7 rounded-full bg-[#F7F4F0] hover:bg-[#111317] text-[#3D3833] hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
      >
        <X class="w-3.5 h-3.5" />
      </button>
    </div>

    <!-- Banner de estado de permisos Push -->
    {#if avisosDisponibles() && pushEstado === 'inactivo'}
      <div class="mx-4 mt-3 p-3 rounded-2xl bg-[#FDF2EA] border border-[#EBB897] flex items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="text-[12px] font-extrabold text-[#111317]">Activar avisos Push</p>
          <p class="text-[11px] font-medium text-[#4B4640] leading-tight mt-0.5">
            Recibí alertas con la pantalla apagada.
          </p>
        </div>
        <button
          type="button"
          disabled={activandoPush}
          onclick={() => void handleEnablePush()}
          class="px-3 py-1.5 rounded-full bg-[#CC4F1C] hover:bg-[#B33F11] text-white text-[11.5px] font-bold shrink-0 cursor-pointer disabled:opacity-50"
        >
          {activandoPush ? '...' : 'Activar'}
        </button>
      </div>
    {:else if pushEstado === 'bloqueado'}
      <div class="mx-4 mt-3 px-3 py-2 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[11.5px] font-semibold text-[#B91C1C]">
        Notificaciones bloqueadas en el navegador. Habilitalas en los permisos del sitio.
      </div>
    {/if}

    <!-- Barra de acciones: Marcar leídas y Limpiar todo -->
    {#if notificationsStore.items.length > 0}
      <div class="px-4 py-2 bg-[#FAF8F5] border-b border-[#EFEAE4] flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={notificationsStore.unreadCount === 0}
          onclick={() => void notificationsStore.markAllRead()}
          class="inline-flex items-center gap-1 text-[11.5px] font-bold text-[#9A330B] hover:text-[#111317] disabled:opacity-40 cursor-pointer disabled:cursor-default"
        >
          <CheckCheck class="w-3.5 h-3.5" />
          Marcar leídas
        </button>

        <button
          type="button"
          onclick={() => {
            void notificationsStore.clearAll();
            onToast('Notificaciones eliminadas.');
          }}
          class="inline-flex items-center gap-1 text-[11.5px] font-bold text-[#B91C1C] hover:text-[#7F1D1D] cursor-pointer"
        >
          <Trash2 class="w-3.5 h-3.5" />
          Limpiar todas
        </button>
      </div>
    {/if}

    <!-- Lista de notificaciones -->
    <div class="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#EFEAE4] px-2">
      {#if notificationsStore.items.length === 0}
        <div class="py-10 px-6 text-center space-y-2">
          <div class="w-11 h-11 rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] text-[#5E5851] flex items-center justify-center mx-auto">
            <BellRing class="w-5 h-5" />
          </div>
          <p class="text-[13.5px] font-extrabold text-[#111317]">No tenés notificaciones</p>
          <p class="text-[12px] font-medium text-[#5E5851] leading-relaxed">
            Acá vas a ver los avisos push de tus envíos, mensajes del cadete y respuestas de la central.
          </p>
        </div>
      {:else}
        {#each notificationsStore.items as n (n.id)}
          <div class="py-2.5 px-2 flex items-start gap-2.5 hover:bg-[#FAF8F5] rounded-2xl transition-colors group">
            <button
              type="button"
              onclick={() => void handleClickItem(n)}
              class="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer"
            >
              <span
                class={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                  n.unread ? 'bg-[#CC4F1C]' : 'bg-[#CBC3BA]'
                }`}
              ></span>
              <div class="min-w-0 flex-1">
                <p class="text-[13px] font-extrabold text-[#111317] leading-snug break-words">
                  {n.title}
                </p>
                {#if n.body}
                  <p class="text-[12px] font-medium text-[#4B4640] mt-0.5 leading-snug break-words">
                    {n.body}
                  </p>
                {/if}
                <p class="text-[10.5px] font-semibold text-[#5E5851] mt-1">
                  {formatearHoraNotificacion(n.createdAt)}
                </p>
              </div>
            </button>

            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                void notificationsStore.remove(n.id);
              }}
              title="Eliminar notificación"
              aria-label="Eliminar notificación"
              class="w-7 h-7 rounded-xl text-[#5E5851] hover:text-[#B91C1C] hover:bg-[#FEF2F2] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        {/each}
      {/if}
    </div>
  </div>
{/if}
