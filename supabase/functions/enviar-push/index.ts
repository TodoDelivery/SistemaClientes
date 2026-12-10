// =========================================================================
// ENVIAR-PUSH: arma y manda las notificaciones push de un pedido
// =========================================================================
// La llama el disparador push_pedidos (tabla Pedidos) con la fila de antes y la de después, cada vez
// que cambia el estado, el cadete o el chat. También push_reclamos (Reclamos_mensajes) cuando la central
// responde o cambia el estado de un reclamo: { reclamo_mensaje }. Decide qué aviso corresponde, busca los celulares del
// destinatario en Push_suscripciones y les manda el aviso. Si un celular ya no existe (404/410), lo borra.
//
// Seguridad: solo acepta llamadas con el header x-push-secreto (lo manda el disparador). Las claves VAPID
// y el secreto están en Vault y se leen con push_config(), que solo puede ejecutar la service_role.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

const URL_CADETES = '/Templates/';
const URL_CLIENTES = '/templates/';
const SEGUNDOS_OFERTA = 20;            // lo que dura una oferta antes de que el asignador la retire
const UNA_HORA = 3600;
const ESTADOS_BUSQUEDA = ['pendiente', 'libre', 'en_confirmacion', 'en_cola'];
const ESTADOS_VIAJE = ['asignado', 'en_camino_entrega'];
const ESTADOS_CHAT = ['asignado', 'en_camino_entrega'];

type Fila = Record<string, any>;
type Aviso = {
  destino: { id_cad?: number; id_cliente?: string };
  titulo: string;
  texto: string;
  url: string;   // relativa a la raíz del sitio de esa app
  tag: string;   // un aviso con la misma etiqueta reemplaza al anterior
  ttl: number;   // segundos: si no llega antes, Google lo descarta
  // Con la app visible el celular no muestra el aviso si esa pantalla ya está abierta; con true, ninguna
  // pantalla de la app abierta lo muestra (ej: la cancelación que hizo el propio cliente desde otra pantalla)
  ocultarSiAbierta?: boolean;
  // Se muestra aunque la pantalla del aviso esté abierta (ej: la entrega, que el cliente quiere ver siempre)
  mostrarSiempre?: boolean;
};

let config: Record<string, string> | null = null;

async function leerConfig() {
  if (config) return config;
  const { data, error } = await supabase.rpc('push_config');
  if (error || !data) throw new Error(`No se pudo leer push_config: ${error?.message}`);
  config = data as Record<string, string>;
  webpush.setVapidDetails(Deno.env.get('SUPABASE_URL')!, config.push_vapid_publica, config.push_vapid_privada);
  return config;
}

function pesos(n: number) {
  return '$' + Math.round(n).toLocaleString('es-AR');
}

function kmDelViaje(p: Fila) {
  const { latitud_org: la1, longitud_org: lo1, latitud_dest: la2, longitud_dest: lo2 } = p;
  if ([la1, lo1, la2, lo2].some(v => typeof v !== 'number')) return null;
  const rad = (g: number) => g * Math.PI / 180;
  const a = Math.sin(rad(la2 - la1) / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
  return Math.max(0.6, Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10);
}

function leerChat(valor: unknown): Fila[] {
  try {
    const lista = typeof valor === 'string' ? JSON.parse(valor) : valor;
    return Array.isArray(lista) ? lista.filter(m => m && typeof m === 'object' && m.texto) : [];
  } catch {
    return [];
  }
}

function recortar(texto: string, largo = 120) {
  const limpio = String(texto).trim();
  return limpio.length > largo ? `${limpio.slice(0, largo)}…` : limpio;
}

async function nombreCadete(idCadete: number | null) {
  if (!idCadete) return 'Tu cadete';
  const { data } = await supabase.from('Cadetes').select('nombre_cad, alias_cad').eq('id_cad', idCadete).maybeSingle();
  return data?.nombre_cad || data?.alias_cad || 'Tu cadete';
}

/** true si el cadete tiene un viaje en curso: una oferta nueva es para su cola (la hace al terminar) */
async function cadeteEnViaje(idCadete: number, idPedidoOfrecido: number) {
  const { data } = await supabase.from('Pedidos').select('id_pedido')
    .eq('id_cadete', idCadete).in('estado_pedido', ESTADOS_VIAJE).neq('id_pedido', idPedidoOfrecido).limit(1);
  return Boolean(data && data.length);
}

async function gananciaCadete(p: Fila) {
  let porcentaje = Number(p.porc_comision);
  if (!Number.isFinite(porcentaje)) {
    const { data } = await supabase.from('Datos_cotiz').select('Porc_Comision').limit(1).maybeSingle();
    porcentaje = Number(data?.Porc_Comision);
  }
  if (!Number.isFinite(porcentaje)) porcentaje = 40;
  return Number(p.coste_pedido || 0) * (1 - porcentaje / 100);
}

/** Qué avisos corresponden a este cambio del pedido */
async function avisosDelCambio(viejo: Fila, nuevo: Fila): Promise<Aviso[]> {
  const avisos: Aviso[] = [];
  const id = nuevo.id_pedido;
  const cambioEstado = viejo.estado_pedido !== nuevo.estado_pedido;
  const idCadete = nuevo.id_cadete ? Number(nuevo.id_cadete) : null;
  const pantallaCadete = (pagina: string) => `${URL_CADETES}${pagina}?id_cad=${idCadete}`;
  const pantallaCliente = (extra = '') => `${URL_CLIENTES}pedido_activo.html?id_pedido=${id}${extra}`;

  // ---- Cadete: le ofrecen el pedido ----
  if (nuevo.estado_pedido === 'libre' && idCadete && (cambioEstado || viejo.id_cadete !== nuevo.id_cadete)) {
    const km = kmDelViaje(nuevo);
    const detalle = [nuevo.tipo_paquete, km ? `${String(km).replace('.', ',')} km de viaje` : null].filter(Boolean).join(' · ');
    // Con un viaje en curso la oferta es para la cola del cadete: lo hace apenas termine
    const paraCola = await cadeteEnViaje(idCadete, Number(id));
    avisos.push({
      destino: { id_cad: idCadete },
      titulo: `${paraCola ? 'Siguiente pedido' : 'Nuevo pedido'} · Ganás ${pesos(await gananciaCadete(nuevo))}`,
      texto: `${detalle ? `${detalle}. ` : ''}${paraCola ? 'Para cuando termines este viaje. ' : ''}Tocá para verlo, tenés ${SEGUNDOS_OFERTA} s`,
      url: pantallaCadete('dashboard.html'),
      tag: `oferta-${id}`,
      ttl: SEGUNDOS_OFERTA
    });
  }

  // ---- Cadete: el cliente canceló (la cancelación del cliente deja id_cadete puesto) ----
  if (cambioEstado && nuevo.estado_pedido === 'cancelado' && idCadete) {
    avisos.push({
      destino: { id_cad: idCadete },
      titulo: `Pedido #${id} cancelado`,
      texto: 'El cliente canceló el pedido. No tenés que hacer nada.',
      url: pantallaCadete('dashboard.html'),
      tag: `oferta-${id}`,
      ttl: UNA_HORA
    });
  }

  // ---- Cadete: terminó su viaje y el pedido que tenía en cola pasó a ser su viaje ----
  if (cambioEstado && viejo.estado_pedido === 'en_cola' && nuevo.estado_pedido === 'asignado' && idCadete) {
    avisos.push({
      destino: { id_cad: idCadete },
      titulo: `Tu siguiente pedido ya empezó · #${id}`,
      texto: 'Era el que tenías en cola. Tocá para ir a retirarlo.',
      url: pantallaCadete('dashboard.html'),
      tag: `oferta-${id}`,
      ttl: UNA_HORA
    });
  }

  // ---- Cliente: avances del pedido ----
  if (cambioEstado && nuevo.id_cliente) {
    const cliente = { id_cliente: String(nuevo.id_cliente) };
    const base = { destino: cliente, url: pantallaCliente(), tag: `pedido-${id}`, ttl: UNA_HORA };
    if (nuevo.estado_pedido === 'en_cola') {
      avisos.push({ ...base, titulo: '¡Ya tenés cadete!', texto: `${await nombreCadete(idCadete)} está terminando otra entrega y sigue con la tuya.` });
    } else if (nuevo.estado_pedido === 'asignado' && viejo.estado_pedido === 'en_cola') {
      avisos.push({ ...base, titulo: 'Tu cadete ya va a retirar tu pedido', texto: `${await nombreCadete(idCadete)} terminó la entrega anterior.` });
    } else if (nuevo.estado_pedido === 'asignado') {
      avisos.push({ ...base, titulo: '¡Ya tenés cadete!', texto: `${await nombreCadete(idCadete)} va a retirar tu pedido.` });
    } else if (nuevo.estado_pedido === 'en_camino_entrega') {
      avisos.push({ ...base, titulo: 'Tu pedido va en camino', texto: `${await nombreCadete(idCadete)} ya retiró el paquete y va a tu dirección.` });
    } else if (nuevo.estado_pedido === 'entregado') {
      avisos.push({
        ...base,
        titulo: `¡Pedido #${id} entregado!`,
        texto: `${await nombreCadete(idCadete)} entregó tu pedido. Gracias por usar Todo Delivery.`,
        mostrarSiempre: true
      });
    } else if (nuevo.estado_pedido === 'cancelado' && ESTADOS_BUSQUEDA.includes(viejo.estado_pedido)) {
      // Si lo canceló el propio cliente, tiene la app en pantalla y el celular no muestra el aviso
      avisos.push({ ...base, titulo: 'No encontramos cadete', texto: 'Esta vez no hubo cadetes disponibles. Podés volver a pedirlo.', ocultarSiAbierta: true });
    }
  }

  // ---- Chat: mensajes que no estaban antes ----
  if (viejo.Chat_pedido !== nuevo.Chat_pedido && ESTADOS_CHAT.includes(nuevo.estado_pedido)) {
    const conocidos = new Set(leerChat(viejo.Chat_pedido).map(m => m.id_mensaje));
    const nuevos = leerChat(nuevo.Chat_pedido).filter(m => !conocidos.has(m.id_mensaje));
    // Si llegan varios juntos, alcanza con avisar el último de cada lado (la etiqueta los agrupa igual)
    const ultimoDelCliente = nuevos.filter(m => m.remitente === 'cliente').at(-1);
    const ultimoDelCadete = nuevos.filter(m => m.remitente === 'cadete').at(-1);

    if (ultimoDelCliente && idCadete) {
      avisos.push({
        destino: { id_cad: idCadete },
        titulo: `Mensaje del cliente · Pedido #${id}`,
        texto: recortar(ultimoDelCliente.texto),
        url: `${pantallaCadete('pedido_activo.html')}&chat=1`,
        tag: `chat-${id}`,
        ttl: UNA_HORA
      });
    }
    if (ultimoDelCadete && nuevo.id_cliente) {
      avisos.push({
        destino: { id_cliente: String(nuevo.id_cliente) },
        titulo: `Mensaje de ${await nombreCadete(idCadete)}`,
        texto: recortar(ultimoDelCadete.texto),
        url: pantallaCliente('&chat=1'),
        tag: `chat-${id}`,
        ttl: UNA_HORA
      });
    }
  }

  return avisos;
}

/** Aviso de un mensaje de la central (o cambio de estado) en un reclamo. Lo manda el disparador push_reclamos */
async function avisosDeReclamo(mensaje: Fila): Promise<Aviso[]> {
  if (!mensaje?.id_reclamo || !['central', 'sistema'].includes(mensaje.autor)) return [];
  const { data: r } = await supabase.from('Reclamos')
    .select('id_reclamo, id_cliente, id_cad, id_pedido, estado').eq('id_reclamo', mensaje.id_reclamo).maybeSingle();
  if (!r) return [];
  const id = r.id_reclamo;
  const sobre = r.id_pedido ? ` · Pedido #${r.id_pedido}` : '';
  const titulo = mensaje.autor === 'central'
    ? `Respuesta de la central${sobre}`
    : r.estado === 'resuelto' ? `Reclamo resuelto${sobre}` : `Novedades de tu reclamo${sobre}`;
  const base = { titulo, texto: recortar(mensaje.texto), tag: `reclamo-${id}`, ttl: 24 * UNA_HORA };
  if (r.id_cliente) {
    return [{ ...base, destino: { id_cliente: String(r.id_cliente) }, url: `${URL_CLIENTES}reclamos.html?reclamo=${id}` }];
  }
  if (r.id_cad) {
    return [{ ...base, destino: { id_cad: Number(r.id_cad) }, url: `${URL_CADETES}reclamos.html?id_cad=${r.id_cad}&reclamo=${id}` }];
  }
  return [];
}

/** Manda un aviso a todos los celulares del destinatario. Devuelve cuántos lo aceptaron */
async function enviar(aviso: Aviso) {
  let consulta = supabase.from('Push_suscripciones').select('endpoint, claves');
  consulta = aviso.destino.id_cad
    ? consulta.eq('id_cad', aviso.destino.id_cad)
    : consulta.eq('id_cliente', aviso.destino.id_cliente!);
  const { data: celulares, error } = await consulta;
  if (error) throw error;

  const contenido = JSON.stringify({
    titulo: aviso.titulo, texto: aviso.texto, url: aviso.url, tag: aviso.tag, ocultarSiAbierta: Boolean(aviso.ocultarSiAbierta),
    mostrarSiempre: Boolean(aviso.mostrarSiempre)
  });
  let enviados = 0;
  await Promise.all((celulares || []).map(async (c) => {
    try {
      await webpush.sendNotification({ endpoint: c.endpoint, keys: c.claves }, contenido, { TTL: aviso.ttl, urgency: 'high' });
      enviados++;
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        // El celular ya no existe (desinstaló, borró datos o quitó el permiso): se limpia la tabla
        await supabase.from('Push_suscripciones').delete().eq('endpoint', c.endpoint);
      } else {
        console.warn('[enviar-push] Falló un envío:', err?.statusCode, err?.body || err?.message);
      }
    }
  }));
  return enviados;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 });

  try {
    const { push_secreto_disparador: secreto } = await leerConfig();
    if (!secreto || req.headers.get('x-push-secreto') !== secreto) {
      return new Response('No autorizado', { status: 401 });
    }

    const cuerpo = await req.json();
    let avisos: Aviso[];
    if (cuerpo.prueba) {
      // Aviso de prueba a un cadete o cliente: { prueba: { id_cad } } o { prueba: { id_cliente } }
      avisos = [{ destino: cuerpo.prueba, titulo: 'Prueba de Todo Delivery', texto: 'Si ves esto, los avisos funcionan.', url: '/', tag: 'prueba', ttl: 600 }];
    } else if (cuerpo.reclamo_mensaje) {
      avisos = await avisosDeReclamo(cuerpo.reclamo_mensaje);
    } else {
      avisos = await avisosDelCambio(cuerpo.old || {}, cuerpo.new || {});
    }

    const resultado = [];
    for (const aviso of avisos) {
      resultado.push({ tag: aviso.tag, enviados: await enviar(aviso) });
    }
    if (resultado.length) console.log('[enviar-push]', JSON.stringify(resultado));
    return Response.json({ avisos: resultado });
  } catch (err: any) {
    console.error('[enviar-push] Error:', err?.message || err);
    return Response.json({ error: String(err?.message || err) }, { status: 500 });
  }
});
