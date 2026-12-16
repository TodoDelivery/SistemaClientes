// =========================================================================
// SERVICE WORKER DE LA NUEVA UI (TD-UI-v2 · PWA + WEB PUSH + BANDEJA INDEXEDDB)
// =========================================================================
const CACHE = 'td-clientes-v2';
const PUSH_DB_NAME = 'td_notificaciones_db';
const PUSH_STORE_NAME = 'notificaciones';
const PUSH_CHANNEL_NAME = 'td_push_inbox';

const ICONO_AVISO = 'images/icons/icon-192.png';
const BADGE_AVISO = 'images/icons/badge-96.png';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((nombres) =>
        Promise.all(nombres.filter((n) => n !== CACHE).map((n) => caches.delete(n)))
      )
      .then(() => self.registration.navigationPreload?.enable())
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  const pedirRed = async () =>
    (request.mode === 'navigate' && (await event.preloadResponse)) || fetch(request);

  event.respondWith(
    pedirRed()
      .then((respuesta) => {
        if (respuesta.ok) {
          const copia = respuesta.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copia));
        }
        return respuesta;
      })
      .catch(async () => {
        const guardada = await caches.match(request);
        if (guardada) return guardada;
        if (request.mode === 'navigate') {
          return (await caches.match('/')) || (await caches.match('/index.html')) || Response.error();
        }
        return Response.error();
      })
  );
});

// Convierte URLs viejas de templates/*.html a rutas SPA equivalentes (/?id_pedido=... o /?reclamo=...)
function normalizarUrlDestino(rawUrl) {
  try {
    const u = new URL(rawUrl || '/', self.location.origin);
    if (
      u.pathname.endsWith('/pedido_activo.html') ||
      u.pathname.endsWith('/reclamos.html') ||
      u.pathname.endsWith('/home.html') ||
      u.pathname.endsWith('/dashboard.html')
    ) {
      return `${self.location.origin}/${u.search}${u.hash}`;
    }
    return u.href;
  } catch {
    return self.location.origin + '/';
  }
}

function guardarPushEnIndexedDB(aviso, urlNormalizada) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(PUSH_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PUSH_STORE_NAME)) {
          const store = db.createObjectStore(PUSH_STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const now = Date.now();
        const item = {
          id: `push_${now}_${Math.random().toString(36).slice(2, 8)}`,
          tag: String(aviso.tag || ''),
          title: String(aviso.titulo || 'Todo Delivery'),
          body: String(aviso.texto || ''),
          url: urlNormalizada,
          createdAt: now,
          unread: true
        };
        const tx = db.transaction(PUSH_STORE_NAME, 'readwrite');
        tx.objectStore(PUSH_STORE_NAME).put(item);
        tx.oncomplete = () => resolve(item);
        tx.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function mismoDestino(urlVentana, destino) {
  try {
    const v = new URL(urlVentana);
    return [...destino.searchParams].every(
      ([clave, valor]) => clave === 'chat' || v.searchParams.get(clave) === valor
    );
  } catch {
    return false;
  }
}

self.addEventListener('push', (event) => {
  let aviso = {};
  try {
    aviso = event.data ? event.data.json() : {};
  } catch {
    aviso = { texto: event.data ? event.data.text() : '' };
  }

  event.waitUntil(
    (async () => {
      const destinoHref = normalizarUrlDestino(aviso.url);
      const destino = new URL(destinoHref);

      // 1. Guardar siempre en la bandeja IndexedDB para que aparezca en la pestaña Notificaciones de la app
      await guardarPushEnIndexedDB(aviso, destino.pathname + destino.search + destino.hash);

      // 2. Avisar en vivo a cualquier pestaña abierta
      try {
        if ('BroadcastChannel' in self) {
          const bc = new BroadcastChannel(PUSH_CHANNEL_NAME);
          bc.postMessage({ type: 'PUSH_RECEIVED' });
          bc.close();
        }
      } catch {
        // ignorar
      }

      const ventanas = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      for (const v of ventanas) {
        try {
          v.postMessage({ type: 'PUSH_RECEIVED' });
        } catch {
          // ignorar
        }
      }

      // 3. Mostrar notificación del sistema si corresponde
      const visibles = ventanas.filter((v) => v.visibilityState === 'visible');
      const yaEnPantalla = aviso.mostrarSiempre
        ? false
        : aviso.ocultarSiAbierta
          ? visibles.length > 0
          : visibles.length > 0 &&
            destino.searchParams.size > 0 &&
            visibles.some((v) => mismoDestino(v.url, destino));
      if (yaEnPantalla) return;

      await self.registration.showNotification(aviso.titulo || 'Todo Delivery', {
        body: aviso.texto || '',
        tag: aviso.tag || undefined,
        renotify: Boolean(aviso.tag),
        icon: new URL(ICONO_AVISO, self.registration.scope).href,
        badge: new URL(BADGE_AVISO, self.registration.scope).href,
        data: { url: destino.href }
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destino = new URL(
    normalizarUrlDestino(event.notification.data?.url || self.registration.scope)
  );

  event.waitUntil(
    (async () => {
      const ventanas = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      const abierta = ventanas[0];
      if (abierta) {
        if ('navigate' in abierta) {
          await abierta.navigate(destino.href);
        }
        return abierta.focus();
      }
      return self.clients.openWindow(destino.href);
    })()
  );
});
