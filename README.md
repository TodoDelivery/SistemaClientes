# Todo Delivery · App de clientes

App web (mobile first, instalable como PWA) con la que los clientes piden un envío, eligen el vehículo, siguen el
pedido en vivo, chatean con el cadete y hacen reclamos.

Está hecha en **SvelteKit 2 + Svelte 5 + Tailwind 4**, compilada como sitio estático (`adapter-static`, una sola
página). Usa Supabase (Auth con Google, base de datos, Realtime y Edge Functions) y MapLibre GL para los mapas.

Comparte el proyecto de Supabase con la **app de cadetes** y el **panel de admin**, que viven en otros repos. Las
apps se coordinan a través de la tabla `Pedidos` y de canales Realtime. Ese acuerdo es el
[contrato con la app de cadetes](#contrato-con-la-app-de-cadetes) y **no se puede cambiar de un solo lado**.

> La UI anterior (HTML + JS sin compilar, páginas en `templates/`) quedó en el historial con la marca `ui-vieja`.

---

## Índice

1. [Estructura](#estructura)
2. [Correr en local](#correr-en-local)
3. [Configurar Supabase](#configurar-supabase)
4. [Publicar (Netlify)](#publicar-netlify)
5. [Contrato con la app de cadetes](#contrato-con-la-app-de-cadetes)
6. [Cómo no romperla](#cómo-no-romperla)
7. [Decisiones y limitaciones conocidas](#decisiones-y-limitaciones-conocidas)

---

## Estructura

```
├── src/
│   ├── app.html, app.css           Página base y estilos globales (tema de Tailwind 4 en app.css)
│   ├── routes/
│   │   ├── +layout.svelte / .ts    Sin SSR ni prerender: todo corre en el navegador
│   │   └── +page.svelte            La app: Inicio (pedir envío), Mis Pedidos, Perfil y el pedido activo
│   └── lib/
│       ├── components/             Pantallas y piezas (AuthGate = ingreso con Google, QuickRideRequestCard = pedir,
│       │                           ActiveOrderView = seguimiento, OrdersView = historial, WalletHistoryView = perfil…)
│       ├── services/               Supabase, cotización, búsqueda de cadete, chat, avisos push, direcciones, mapas
│       └── stores/                 Bandeja de notificaciones
├── static/                         Se publica tal cual: sw.js (PWA + push), manifest, íconos, índice de direcciones
├── supabase/                       Migraciones de la base (de las tres apps) y Edge Functions (avisos push)
├── herramientas/                   Generador del índice de direcciones (`npm run indice`)
└── docs/                           Contrato con la app de cadetes y asignación por cercanía
```

## Correr en local

```bash
npm install
npm run dev        # servidor de desarrollo (en la carpeta del sistema se usa el puerto 5540)
npm run build      # compila a build/, como en Netlify
npm run preview    # sirve build/ para probar la versión de producción
```

El login con Google necesita que la URL local esté en Supabase (ver abajo).

---

## Configurar Supabase

Los datos de conexión están en [`src/lib/services/supabase.ts`](src/lib/services/supabase.ts). La clave es la **publishable/anon**, pensada para el navegador. La seguridad la dan las políticas RLS, no esconder la clave. **Nunca** poner ahí la `service_role`.

### 1. Autenticación con Google

- *Authentication → Providers → Google*: habilitado.
- *Authentication → URL Configuration → Redirect URLs*: agregar **cada** dominio donde corra la app (el login
  vuelve a la raíz del sitio):
  - `http://localhost:5540/**` (servidor de desarrollo)
  - `https://clientestododelivery.netlify.app/**`
  - el dominio propio, si se usa uno

  Si falta la URL, Google no vuelve a la app después del login.

### 2. Tablas y columnas que usa la app

| Tabla | Lee | Escribe |
|---|---|---|
| `Clientes` | `id_cliente, nombre_cliente, telefono_cliente, f_loggueo_cliente, ubicaciones_favs` | INSERT de su fila; UPDATE de `nombre_cliente`, `telefono_cliente`, `ubicaciones_favs` |
| `Pedidos` | `*` de sus pedidos | INSERT; UPDATE de `Chat_pedido`. `estado_pedido` e `id_cadete` los mueve el servidor (cancelar: función `cancelar_pedido_cliente`) |
| `Cadetes` | `id_cad, nombre_cad, alias_cad, estado_cad, telef_cad, vehiculo_cad, patente` | — |
| `Datos_cotiz` | `bajada_band, tarifa_km, porc_tarif_dinamica` (primera fila; la columna `Porc_Comision` es de cadetes y admin) | — |

`ubicaciones_favs` es `jsonb` con este formato (máximo 10):

```json
[{ "id": "uuid", "tipo": "casa|trabajo|otro", "nombre": "Casa", "direccion": "Av. Libertador 1250", "zona": "Centro, San Juan", "lat": -31.53, "lng": -68.54 }]
```

La foto de perfil **no está en `Clientes`**: sale de `user_metadata.avatar_url` de Supabase Auth, que la carga desde la cuenta de Google.

### 3. Políticas RLS necesarias

Si falta un permiso de UPDATE, Supabase **no devuelve error**: simplemente no actualiza filas. La app lo detecta y muestra "No pudimos guardar"; en la consola aparece *revisar la política RLS de UPDATE*.

Referencia. Revisar primero cuáles ya existen, porque la app de cadetes también tiene las suyas sobre `Pedidos` y `Cadetes`:

```sql
-- Clientes: cada cliente ve, crea y edita solo su fila
create policy "clientes_select_propia" on public."Clientes" for select to authenticated using (id_cliente = auth.uid());
create policy "clientes_insert_propia" on public."Clientes" for insert to authenticated with check (id_cliente = auth.uid());
create policy "clientes_update_propia" on public."Clientes" for update to authenticated using (id_cliente = auth.uid()) with check (id_cliente = auth.uid());

-- Pedidos: cada cliente ve, crea y actualiza solo sus pedidos
create policy "pedidos_select_cliente" on public."Pedidos" for select to authenticated using (id_cliente = auth.uid());
create policy "pedidos_insert_cliente" on public."Pedidos" for insert to authenticated with check (id_cliente = auth.uid());
create policy "pedidos_update_cliente" on public."Pedidos" for update to authenticated using (id_cliente = auth.uid()) with check (id_cliente = auth.uid());

-- Lectura para clientes logueados
create policy "datos_cotiz_select" on public."Datos_cotiz" for select to authenticated using (true);
create policy "cadetes_select" on public."Cadetes" for select to authenticated using (true);
```

> RLS filtra **filas**, no columnas. La app solo pide las columnas de la tabla de arriba, pero con la política de `Cadetes` un cliente logueado podría leer todas. A futuro conviene exponer una vista con solo esas columnas.

### 4. Realtime

- *Database → Replication*: la tabla `Pedidos` tiene que estar publicada. El seguimiento escucha `postgres_changes` de tipo UPDATE (así llega todo lo que decide el asignador).
- Los canales de broadcast no necesitan configuración.

---

## Publicar (Netlify)

Sitio `clientestododelivery`. La configuración está en [`netlify.toml`](netlify.toml):

- **Build:** `npm run build`, publica `build/` (Node 22). Solo llega al sitio lo compilado.
- **Direcciones viejas:** `/templates/*` redirige a `/` conservando los parámetros (`?id_pedido=…&chat=1`,
  `?reclamo=…`). Las usan las apps instaladas con la UI anterior y los avisos push ya enviados.
- **Una sola página:** cualquier otra ruta la resuelve `index.html`.
- **Caché:** `_app/immutable/` (archivos con hash) se guarda un año; el resto y `sw.js` se revisan siempre.

La **publicación automática está bloqueada**: un push a `main` arma el deploy pero no lo publica. Se publica a mano
desde el panel de Netlify.

El service worker se llama `sw.js` en la raíz, igual que en la UI anterior: así los celulares que ya tenían la app
la actualizan solos y no pierden la suscripción a los avisos.

---

## Contrato con la app de cadetes

La especificación completa está en [`docs/contrato_app_cadetes.md`](docs/contrato_app_cadetes.md): secciones 2 (datos y estados), 7 (asignación en el servidor), 8 (seguimiento) y 9 (chat). Resumen de lo que **no se puede cambiar de un solo lado**:

**Estados de `Pedidos.estado_pedido`**

`pendiente` → `libre` (ofrecido a un cadete) → `en_confirmacion` (lo está viendo) → `asignado` → `en_camino_entrega` → `entregado` → `rendido`, o `cancelado`.

**Canales y eventos**

| Canal | Evento | Dirección | Payload |
|---|---|---|---|
| `pedidos-cadete-{id_cad}` | `nuevo_pedido` | Cliente → Cadete | fila completa de `Pedidos` |
| `pedidos-cadete-{id_cad}` | `pedido_retirado` | Cliente → Cadete | `{ id_pedido, id_cadete }` |
| `pedido-en-curso-{id}` | `pedido_rechazado` | Cadete → Cliente | `{ id_pedido, id_cadete_rechazo }` |
| `pedido-en-curso-{id}` | `cambio_estado_pedido` | Cadete → Cliente | `{ id_pedido, id_cadete, estado_pedido, patente, vehiculo, timestamp }` |
| `pedido-en-curso-{id}` | `cadete_conectado` | Cadete → Cliente | `{ id_pedido, id_cadete, patente, vehiculo, timestamp }` |
| `pedido-en-curso-{id}` | `ubicacion_cadete` | Cadete → Cliente | `{ id_pedido, id_cadete, patente, vehiculo, coords: { lat, lng, accuracy, heading, speed, timestamp } }` |
| `pedido-en-curso-{id}` | `mensaje_chat` | ambos | `{ id_mensaje, id_pedido, id_emisor, id_receptor, remitente, texto, hora: 'HH:MM', timestamp }` |
| `cadetes-disponibles` | Presence (`track`) | Cadete → panel de admin y esta app (cadetes en vivo en el mapa de pedir y conteo por vehículo) | `{ id_cad, nombre, coords: { lat, lng }, coords_ts, estado_cad, patente, vehiculo_cad }` |

**Chat guardado:** cada `mensaje_chat` queda además en `Pedidos.Chat_pedido` (texto con un array JSON de esos mensajes, sin `id_pedido`). Lo escriben las dos apps: en clientes con `src/lib/services/chatPedido.ts` y en cadetes con `Scripts/chat_pedido.js`. Se cambian juntos.

**Tiempos:** la oferta al cadete vence a los `TIMEOUT_OFERTA_MS = 20000` (20 s). Tiene que ser **mayor** que el timer del modal del cadete (15 s).

**Asignación por cercanía:** el servidor ofrece primero al cadete libre más cercano al punto de retiro (Haversine con la ubicación que cada cadete manda en su latido, `cadete_latido`; solo cuenta si tiene un fix GPS real). Después de 3 ofertas sin aceptar, sigue por `id_cad` sin tener en cuenta la distancia.

**Regla:** cualquier cambio en estas tablas va en **los dos repos a la vez**, y se actualiza `docs/contrato_app_cadetes.md`. 

---

## Cómo no romperla

### Antes de cada commit

```bash
npm run verificar
```

Corre `svelte-check` (tipos y errores de Svelte) y `vite build` (que compile igual que en Netlify).

### Reglas del código

- **Esta app no asigna cadetes.** No escribir `estado_pedido` ni `id_cadete` de un pedido en búsqueda (el trigger `asignador_guardia` lo rechaza): la UI se arma leyendo la fila del pedido. Para cancelar se usa la función `cancelar_pedido_cliente`.
- **El precio lo fija el servidor:** la app manda el pedido y la base calcula `coste_pedido`. Lo que muestra la app es una estimación con las mismas tarifas.
- **Texto de usuarios siempre como texto:** Svelte ya escapa `{texto}`. No usar `{@html}` con chat, direcciones, nombres ni `inform_pedido`.
- **Escrituras sobre `Pedidos` condicionales** (`.eq('id_pedido', X).in('estado_pedido', [...])`): si no devuelve filas, alguien cambió el pedido en el mismo instante; hay que releer, no pisar.
- **Efectos de Svelte 5:** un `$effect` que escribe estado que él mismo lee entra en un bucle infinito. Usar `untrack` para lo que no tiene que disparar el efecto (ver `ActiveOrderView.svelte`).

### Pruebas manuales antes de publicar un cambio grande

Con 2 o 3 sesiones de cadete abiertas en la app de cadetes:

1. Pedido nuevo: se ofrece a un cadete por vez, primero al más cercano al retiro; al aceptar se ve cadete, patente, GPS y chat.
   Si los 3 más cercanos rechazan, se sigue por `id_cad`.
   Chat: recargar el seguimiento y ver que los mensajes siguen ahí; escribir con la app del cadete cerrada y ver que le aparecen al abrir el viaje.
2. Todos rechazan → cancelado con "Todos los cadetes rechazaron el pedido".
3. Ningún cadete en turno → cancelado con "No hay cadetes conectados".
4. El cadete no responde → a los 20 s pasa al siguiente.
5. "Cancelar pedido" mientras busca → al cadete con la oferta abierta se le cierra.
   Cerrar la app mientras busca → la búsqueda sigue y llega el aviso push cuando un cadete acepta.
6. Perfil: cambiar teléfono, agregar, editar y borrar una favorita; usarla en "Pedir".
7. En el celular (o DevTools a 360 px): nada se sale de la pantalla y la barra inferior no tapa botones.

---

## Decisiones y limitaciones conocidas

La lista completa de pendientes (cola de pedidos, cálculos en el servidor y mejoras menores) está en la
[sección 14 del contrato](docs/contrato_app_cadetes.md#14-fuera-de-alcance--pendiente).

- **La asignación de cadetes la hace el servidor** (funciones de Postgres + pg_cron, `supabase/migrations/20261115100000_asignador_en_servidor.sql`; ver la [sección 7 del contrato](docs/contrato_app_cadetes.md)). Esta app crea el pedido y solo mira cómo avanza: el cliente puede cerrarla y la búsqueda sigue. `src/lib/services/busqueda.ts` arma el texto del panel a partir de la fila del pedido.
- **Durante la búsqueda la app no puede escribir `estado_pedido` ni `id_cadete`:** el trigger `asignador_guardia` rechaza esos `UPDATE`. Para cancelar se usa la función `cancelar_pedido_cliente`.
- **Búsquedas abandonadas:** un pedido que sigue sin cadete más de 30 minutos lo cancela el servidor.
- **Si el latido de pg_cron se detiene** (`select * from cron.job` no muestra `asignador-tick`), las ofertas dejan de vencer y los pedidos en espera no se retoman; la primera oferta y los rechazos siguen funcionando porque no dependen del latido.
- **El total lo calcula el servidor** (trigger `pedidos_validar_y_cotizar_alta`): la app muestra una estimación con las mismas tarifas, pero el monto que vale es el que guarda la base.
- **El chat se guarda en `Pedidos.Chat_pedido`** además de ir por broadcast. Cliente y cadete escriben la misma columna sin bloqueo, así que `chatPedido.ts` guarda siempre la unión de mensajes y la repara si una escritura pisó a la otra. Con backend conviene pasarlo a una función que agregue el mensaje de forma atómica.
- **Direcciones:** mientras se escribe, la app sugiere desde `static/datos/pico_truncado.json`, un índice de Pico Truncado armado con datos de OpenStreetMap (calles con número, esquinas, barrios y lugares). Los números que no están cargados en OSM se estiman con la numeración de la calle y la app avisa que la ubicación es aproximada. Lo que no está en el índice se busca con el botón en Nominatim, un servicio público con máximo 1 consulta por segundo y sin autocompletado. OSM tiene pocos comercios cargados: los que falten se pueden agregar en [openstreetmap.org](https://www.openstreetmap.org) y regenerar con `npm run indice`. Los datos son ODbL: el índice lleva la atribución.
- **Teléfonos de prueba:** `549264123456` y `549264000000` (los que cargaba el prototipo) se tratan como "sin teléfono" y la app pide completarlo.
