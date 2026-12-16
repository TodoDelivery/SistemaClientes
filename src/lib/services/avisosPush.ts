// =========================================================================
// AVISOS PUSH + BANDEJA DE NOTIFICACIONES (INDEXEDDB + BROADCASTCHANNEL)
// =========================================================================
import { supabase } from './supabase';

const CLAVE_AHORA_NO = 'td_push_ahora_no';
const DIAS_SIN_VOLVER_A_PREGUNTAR = 7;

export const PUSH_DB_NAME = 'td_notificaciones_db';
export const PUSH_STORE_NAME = 'notificaciones';
export const PUSH_CHANNEL_NAME = 'td_push_inbox';

export interface PushInboxItem {
  id: string;
  tag: string;
  title: string;
  body: string;
  url: string;
  createdAt: number;
  unread: boolean;
  idCliente?: string | null;
}

export function avisosDisponibles(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function permisoAvisos(): NotificationPermission | 'no-disponible' {
  return avisosDisponibles() ? Notification.permission : 'no-disponible';
}

export function dijoAhoraNo(): boolean {
  try {
    const fecha = Number(localStorage.getItem(CLAVE_AHORA_NO));
    return (
      Number.isFinite(fecha) &&
      fecha > 0 &&
      Date.now() - fecha < DIAS_SIN_VOLVER_A_PREGUNTAR * 86400000
    );
  } catch {
    return false;
  }
}

export function recordarAhoraNo() {
  try {
    localStorage.setItem(CLAVE_AHORA_NO, String(Date.now()));
  } catch {
    // sin almacenamiento
  }
}

function base64UrlABytes(texto: string): Uint8Array {
  const base64 = (texto + '='.repeat((4 - (texto.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

// El cliente apagó los avisos en este dispositivo: no se re-suscribe solo al iniciar sesión
const CLAVE_DESACTIVADO = 'td_push_desactivado';

function marcarDesactivado(valor: boolean) {
  try {
    if (valor) localStorage.setItem(CLAVE_DESACTIVADO, '1');
    else localStorage.removeItem(CLAVE_DESACTIVADO);
  } catch {
    // sin almacenamiento
  }
}

function estaDesactivadoPorElCliente(): boolean {
  try {
    return localStorage.getItem(CLAVE_DESACTIVADO) === '1';
  } catch {
    return false;
  }
}

function conLimite<T>(promesa: Promise<T>, ms: number, mensaje: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(mensaje)), ms);
    promesa.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

async function registroServiceWorker(): Promise<ServiceWorkerRegistration> {
  // navigator.serviceWorker.ready no termina nunca si /sw.js no se pudo registrar
  const existente = await navigator.serviceWorker.getRegistration();
  if (!existente) await navigator.serviceWorker.register('/sw.js');
  return conLimite(navigator.serviceWorker.ready, 8000, 'El service worker no respondió');
}

async function llamarSuscribirPush(cuerpo: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('suscribir-push', { body: cuerpo });
  if (error) throw error;
  return data;
}

export type EstadoAvisos = 'activo' | 'inactivo' | 'bloqueado' | 'no-disponible';

/** Estado real en este dispositivo: permiso del navegador + suscripción push + elección del cliente */
export async function estadoAvisos(): Promise<EstadoAvisos> {
  if (!avisosDisponibles()) return 'no-disponible';
  if (Notification.permission === 'denied') return 'bloqueado';
  if (Notification.permission !== 'granted' || estaDesactivadoPorElCliente()) return 'inactivo';
  try {
    const registro = await navigator.serviceWorker.getRegistration();
    const suscripcion = await registro?.pushManager.getSubscription();
    return suscripcion ? 'activo' : 'inactivo';
  } catch {
    return 'inactivo';
  }
}

/** Pide permiso, suscribe el dispositivo y lo da de alta en el servidor. Devuelve false si no hay permiso. */
export async function activarAvisos(): Promise<boolean> {
  if (!avisosDisponibles()) return false;
  if ((await Notification.requestPermission()) !== 'granted') return false;

  const registro = await registroServiceWorker();
  let suscripcion = await registro.pushManager.getSubscription();
  if (!suscripcion) {
    const { clave } = await llamarSuscribirPush({ accion: 'clave' });
    suscripcion = await registro.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlABytes(clave) as BufferSource
    });
  }
  await llamarSuscribirPush({ accion: 'alta', suscripcion: suscripcion.toJSON() });
  marcarDesactivado(false);
  return true;
}

/** Al iniciar sesión: renueva la suscripción solo si el cliente no apagó los avisos */
export async function sincronizarAvisos() {
  if (permisoAvisos() !== 'granted' || estaDesactivadoPorElCliente()) return;
  try {
    await activarAvisos();
  } catch (err) {
    console.warn('[Avisos] No se pudo sincronizar la suscripción push:', err);
  }
}

/**
 * Apaga los avisos en este dispositivo. La baja local se hace siempre (aunque falle el servidor,
 * el navegador deja de recibirlos) y queda recordado para no reactivarlos solos.
 */
export async function desactivarAvisos(): Promise<void> {
  marcarDesactivado(true);
  if (!avisosDisponibles()) return;
  const registro = await navigator.serviceWorker.getRegistration();
  const suscripcion = await registro?.pushManager.getSubscription();
  if (!suscripcion) return;
  try {
    await llamarSuscribirPush({ accion: 'baja', suscripcion: { endpoint: suscripcion.endpoint } });
  } catch (err) {
    console.warn('[Avisos] El servidor no confirmó la baja (se da de baja igual en el dispositivo):', err);
  }
  await suscripcion.unsubscribe();
}

/** Al cerrar sesión: da de baja el dispositivo sin cambiar la preferencia del cliente */
export async function bajaAlCerrarSesion(): Promise<void> {
  if (!avisosDisponibles()) return;
  try {
    const registro = await navigator.serviceWorker.getRegistration();
    const suscripcion = await registro?.pushManager.getSubscription();
    if (!suscripcion) return;
    await llamarSuscribirPush({ accion: 'baja', suscripcion: { endpoint: suscripcion.endpoint } }).catch(() => {});
    await suscripcion.unsubscribe();
  } catch (err) {
    console.warn('[Avisos] No se pudo dar de baja el dispositivo:', err);
  }
}

// -------------------------------------------------------------------------
// INDEXEDDB COMPARTIDA CON EL SERVICE WORKER (static/sw.js)
// -------------------------------------------------------------------------
function abrirPushDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const req = indexedDB.open(PUSH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PUSH_STORE_NAME)) {
        const store = db.createObjectStore(PUSH_STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listarNotificacionesDB(idCliente?: string | null): Promise<PushInboxItem[]> {
  try {
    const db = await abrirPushDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE_NAME, 'readonly');
      const store = tx.objectStore(PUSH_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = ((req.result as PushInboxItem[]) || [])
          .filter((n) => !n.idCliente || !idCliente || n.idCliente === idCliente)
          .sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function guardarNotificacionDB(item: PushInboxItem): Promise<void> {
  try {
    const db = await abrirPushDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE_NAME, 'readwrite');
      tx.objectStore(PUSH_STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[Notificaciones] No se pudo guardar en IndexedDB:', err);
  }
}

export async function marcarLeidasDB(idCliente?: string | null, soloId?: string): Promise<void> {
  try {
    const actuales = await listarNotificacionesDB(idCliente);
    const db = await abrirPushDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PUSH_STORE_NAME);
      for (const n of actuales) {
        if (soloId && n.id !== soloId) continue;
        if (n.unread) {
          store.put({ ...n, unread: false });
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[Notificaciones] No se pudieron marcar como leídas:', err);
  }
}

export async function eliminarNotificacionDB(id: string): Promise<void> {
  try {
    const db = await abrirPushDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE_NAME, 'readwrite');
      tx.objectStore(PUSH_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[Notificaciones] No se pudo eliminar la notificación:', err);
  }
}

export async function limpiarNotificacionesDB(idCliente?: string | null): Promise<void> {
  try {
    const actuales = await listarNotificacionesDB(idCliente);
    const db = await abrirPushDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PUSH_STORE_NAME);
      for (const n of actuales) {
        store.delete(n.id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[Notificaciones] No se pudieron limpiar las notificaciones:', err);
  }
}
