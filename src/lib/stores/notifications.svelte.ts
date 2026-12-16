// =========================================================================
// STORE REACTIVO DE NOTIFICACIONES PUSH RECIBIDAS (Svelte 5 Runes)
// =========================================================================
import {
  PUSH_CHANNEL_NAME,
  eliminarNotificacionDB,
  guardarNotificacionDB,
  limpiarNotificacionesDB,
  listarNotificacionesDB,
  marcarLeidasDB,
  type PushInboxItem
} from '$lib/services/avisosPush';

class NotificationsStore {
  items = $state<PushInboxItem[]>([]);
  idClienteActual = $state<string | null>(null);
  private bc: BroadcastChannel | null = null;
  private initialized = false;
  private recentFingerprints = new Map<string, number>();

  get unreadCount(): number {
    return this.items.filter((n) => n.unread).length;
  }

  async init(idCliente: string | null) {
    this.idClienteActual = idCliente;
    this.items = await listarNotificacionesDB(idCliente);

    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    if ('BroadcastChannel' in window) {
      this.bc = new BroadcastChannel(PUSH_CHANNEL_NAME);
      this.bc.onmessage = (ev) => {
        if (ev.data?.type === 'PUSH_RECEIVED') {
          void this.reload();
        }
      };
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (ev) => {
        if (ev.data?.type === 'PUSH_RECEIVED') {
          void this.reload();
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void this.reload();
      }
    });
  }

  async reload() {
    this.items = await listarNotificacionesDB(this.idClienteActual);
  }

  /**
   * Registra un aviso recibido en vivo (Realtime) evitando duplicados si el Service Worker
   * ya guardó el mismo push (mismo tag + título + texto en los últimos 15 segundos).
   */
  async pushLocal({
    tag,
    title,
    body,
    url = '/'
  }: {
    tag: string;
    title: string;
    body: string;
    url?: string;
  }) {
    const now = Date.now();
    const fp = `${tag}|${title}|${body}`;
    const prev = this.recentFingerprints.get(fp);
    if (prev && now - prev < 15000) return;
    this.recentFingerprints.set(fp, now);

    // Recargar antes por si sw.js acaba de escribir el push real en IndexedDB
    const actuales = await listarNotificacionesDB(this.idClienteActual);
    const duplicadoSW = actuales.some(
      (n) => n.tag === tag && n.title === title && Math.abs(now - n.createdAt) < 15000
    );
    if (duplicadoSW) {
      this.items = actuales;
      return;
    }

    const nuevo: PushInboxItem = {
      id: `notif_${now}_${Math.random().toString(36).slice(2, 8)}`,
      tag,
      title,
      body,
      url,
      createdAt: now,
      unread: true,
      idCliente: this.idClienteActual
    };

    await guardarNotificacionDB(nuevo);
    this.items = [nuevo, ...actuales];
  }

  async markRead(id: string) {
    await marcarLeidasDB(this.idClienteActual, id);
    this.items = this.items.map((n) => (n.id === id ? { ...n, unread: false } : n));
  }

  async markAllRead() {
    await marcarLeidasDB(this.idClienteActual);
    this.items = this.items.map((n) => ({ ...n, unread: false }));
  }

  async remove(id: string) {
    await eliminarNotificacionDB(id);
    this.items = this.items.filter((n) => n.id !== id);
  }

  async clearAll() {
    await limpiarNotificacionesDB(this.idClienteActual);
    this.items = [];
  }
}

export const notificationsStore = new NotificationsStore();

export function formatearHoraNotificacion(ts: number): string {
  const diffS = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffS < 45) return 'Recién';
  if (diffS < 3600) return `Hace ${Math.floor(diffS / 60)} min`;
  if (diffS < 86400) return `Hace ${Math.floor(diffS / 3600)} h`;
  const d = new Date(ts);
  return d.toLocaleDateString('es-AR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}
