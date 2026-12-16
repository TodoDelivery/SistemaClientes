// =========================================================================
// HISTORIAL DEL CHAT DE UN PEDIDO (Pedidos.Chat_pedido)
// =========================================================================
import { supabase, type MensajeChat } from './supabase';

export const COLUMNA_CHAT = 'Chat_pedido';
export const LARGO_MAX_MENSAJE = 500;

const REINTENTO_MS = 5000;
const REINTENTOS_MAX = 6;
const VERIFICACION_MS = 4000;

function horaDe(fecha: Date): string {
  return fecha.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
}

function normalizarMensaje(m: any): MensajeChat | null {
  if (!m || typeof m !== 'object') return null;
  const texto = String(m.texto ?? '').trim().slice(0, LARGO_MAX_MENSAJE);
  if (!texto) return null;

  const remitente = m.remitente === 'cadete' ? 'cadete' : 'cliente';
  const ms = Date.parse(m.timestamp);
  const timestamp = Number.isNaN(ms) ? '' : new Date(ms).toISOString();
  const hora = String(m.hora || (timestamp ? horaDe(new Date(ms)) : ''));

  return {
    id_mensaje: String(m.id_mensaje || `${remitente}_${timestamp || `${hora}_${texto}`}`),
    id_pedido: m.id_pedido != null ? Number(m.id_pedido) : undefined,
    id_emisor: m.id_emisor ?? null,
    id_receptor: m.id_receptor ?? null,
    remitente,
    texto,
    hora,
    timestamp
  };
}

function ordenar(mensajes: Iterable<MensajeChat>): MensajeChat[] {
  return [...mensajes].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id_mensaje.localeCompare(b.id_mensaje)
  );
}

export function leerChat(valor: unknown): MensajeChat[] {
  let lista: unknown = valor;
  if (typeof valor === 'string') {
    try {
      lista = JSON.parse(valor);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(lista)) return [];

  const porId = new Map<string, MensajeChat>();
  for (const item of lista) {
    const norm = normalizarMensaje(item);
    if (norm) porId.set(norm.id_mensaje, norm);
  }
  return ordenar(porId.values());
}

export function cantidadMensajesChat(valor: unknown): number {
  return leerChat(valor).length;
}

export function crearHistorialChat({
  idPedido,
  remitente,
  idEmisor,
  filtro = {},
  inicial,
  alCambiar,
  alRecibir
}: {
  idPedido: number;
  remitente: 'cliente' | 'cadete';
  idEmisor: string | number;
  filtro?: Record<string, string | number>;
  inicial?: unknown;
  alCambiar?: (lista: MensajeChat[]) => void;
  alRecibir?: (nuevos: MensajeChat[]) => void;
}) {
  const mensajes = new Map<string, MensajeChat>();
  const enBD = new Set<string>();
  let cola = Promise.resolve(true);
  let temporizador: ReturnType<typeof setTimeout> | null = null;
  let reintentos = 0;
  let cerrado = false;

  const lista = () => ordenar(mensajes.values());
  const faltaGuardar = () => [...mensajes.keys()].some((id) => !enBD.has(id));
  const avisarCambio = () => {
    if (!cerrado) alCambiar?.(lista());
  };

  function avisarRecibidos(nuevos: MensajeChat[]) {
    const ajenos = nuevos.filter((m) => m.remitente !== remitente);
    if (ajenos.length && !cerrado) alRecibir?.(ajenos);
  }

  function aplicarBD(valor: unknown): MensajeChat[] {
    const guardados = leerChat(valor);
    const nuevos = guardados.filter((m) => !mensajes.has(m.id_mensaje));
    nuevos.forEach((m) => mensajes.set(m.id_mensaje, m));
    enBD.clear();
    guardados.forEach((m) => enBD.add(m.id_mensaje));
    return nuevos;
  }

  function programar(ms: number) {
    if (temporizador) clearTimeout(temporizador);
    temporizador = cerrado ? null : setTimeout(() => void sincronizar(), ms);
  }

  async function leerYGuardar() {
    const { data, error } = await supabase
      .from('Pedidos')
      .select(COLUMNA_CHAT)
      .eq('id_pedido', idPedido)
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error(`No se pudo leer el pedido #${idPedido}`);

    const nuevos = aplicarBD((data as Record<string, unknown>)[COLUMNA_CHAT]);
    if (nuevos.length) {
      avisarCambio();
      avisarRecibidos(nuevos);
    }
    if (!faltaGuardar()) return;

    const completa = lista();
    let consulta = supabase
      .from('Pedidos')
      .update({ [COLUMNA_CHAT]: JSON.stringify(completa) })
      .eq('id_pedido', idPedido);
    for (const [columna, valor] of Object.entries(filtro)) {
      consulta = consulta.eq(columna, valor);
    }

    const { data: fila, error: errorGuardar } = await consulta.select('id_pedido').maybeSingle();
    if (errorGuardar) throw errorGuardar;
    if (!fila) throw new Error('No se actualizó Pedidos.Chat_pedido (revisar la política RLS)');

    completa.forEach((m) => enBD.add(m.id_mensaje));
  }

  function sincronizar(): Promise<boolean> {
    if (temporizador) clearTimeout(temporizador);
    temporizador = null;

    cola = cola.then(async () => {
      if (cerrado) return false;
      try {
        await leerYGuardar();
        reintentos = 0;
        avisarCambio();
        return true;
      } catch (err) {
        console.warn('[Chat] No se pudo guardar el historial:', err);
        if (reintentos < REINTENTOS_MAX) {
          reintentos++;
          programar(REINTENTO_MS);
        }
        return false;
      }
    });
    return cola;
  }

  function crearMensaje(texto: string, idReceptor?: number | string | null): MensajeChat {
    const ahora = new Date();
    const ultimo = Math.max(
      0,
      ...[...mensajes.values()].map((m) => Date.parse(m.timestamp) || 0)
    );
    const fecha = new Date(Math.max(ahora.getTime(), ultimo + 1));

    const bruto = {
      id_mensaje: `msg_${fecha.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
      id_pedido: idPedido,
      id_emisor: idEmisor,
      id_receptor: idReceptor ?? null,
      remitente,
      texto: String(texto).trim().slice(0, LARGO_MAX_MENSAJE),
      hora: horaDe(ahora),
      timestamp: fecha.toISOString()
    };
    const mensaje = normalizarMensaje(bruto)!;
    mensajes.set(mensaje.id_mensaje, mensaje);
    avisarCambio();
    return mensaje;
  }

  function registrar(payload: unknown): MensajeChat | null {
    const mensaje = normalizarMensaje(payload);
    if (!mensaje || mensajes.has(mensaje.id_mensaje)) return null;

    mensajes.set(mensaje.id_mensaje, mensaje);
    avisarCambio();
    avisarRecibidos([mensaje]);
    programar(VERIFICACION_MS);
    return mensaje;
  }

  function fusionar(valor: unknown) {
    if (valor === undefined || cerrado) return;

    const nuevos = aplicarBD(valor);
    avisarCambio();
    avisarRecibidos(nuevos);
    if (faltaGuardar()) {
      void sincronizar();
    } else if (temporizador) {
      clearTimeout(temporizador);
      temporizador = null;
    }
  }

  const onOnline = () => {
    void sincronizar();
  };

  function cerrar() {
    cerrado = true;
    if (temporizador) clearTimeout(temporizador);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
    }
  }

  aplicarBD(inicial);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
  }

  return {
    lista,
    crearMensaje,
    registrar,
    fusionar,
    sincronizar,
    cerrar,
    estaGuardado: (idMensaje: string) => enBD.has(idMensaje)
  };
}
