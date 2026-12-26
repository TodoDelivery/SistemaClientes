// =========================================================================
// RECLAMOS DEL CLIENTE (TICKETS CON LA CENTRAL)
// =========================================================================
import { supabase, type ReclamoDetalle, type ReclamoResumen } from './supabase';

export interface MotivoReclamo {
  id: string;
  icono: string;
  texto: string;
  conPedido?: boolean;
  sinPedido?: boolean;
}

export const MOTIVOS_RECLAMO: MotivoReclamo[] = [
  { id: 'no_llego', icono: '📭', texto: 'El pedido no llegó', conPedido: true },
  { id: 'incompleto', icono: '📦', texto: 'Llegó incompleto o en mal estado', conPedido: true },
  { id: 'demora', icono: '⏱️', texto: 'Demora excesiva', conPedido: true },
  { id: 'cadete', icono: '🛵', texto: 'Problema con el cadete', conPedido: true },
  { id: 'cobro', icono: '💵', texto: 'Problema con el cobro' },
  { id: 'cuenta', icono: '📱', texto: 'Problema con la app o mi cuenta', sinPedido: true },
  { id: 'otro', icono: '✏️', texto: 'Otro tema' }
];

export const LARGO_MAX_RECLAMO = 1000;

export const ESTADOS_RECLAMO: Record<
  'abierto' | 'en_revision' | 'resuelto',
  { texto: string; clases: string }
> = {
  abierto: {
    texto: 'Enviado',
    clases: 'bg-[#FDF2EA] text-[#9A330B] border-[#EBB897]'
  },
  en_revision: {
    texto: 'En revisión',
    clases: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
  },
  resuelto: {
    texto: 'Resuelto',
    clases: 'bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]'
  }
};

let whatsappCentralCache: string | null = null;

export async function leerWhatsappCentral(): Promise<string> {
  if (whatsappCentralCache !== null) return whatsappCentralCache;
  try {
    const { data } = await supabase
      .from('Datos_cotiz')
      .select('whatsapp_central')
      .limit(1)
      .maybeSingle();
    whatsappCentralCache = String(data?.whatsapp_central || '').replace(/\D/g, '');
  } catch (err) {
    console.warn('[Reclamos] No se pudo leer el WhatsApp de la central:', err);
    whatsappCentralCache = '';
  }
  return whatsappCentralCache;
}

export async function enlaceWhatsappCentral(texto: string): Promise<string | null> {
  const numero = await leerWhatsappCentral();
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(texto)}` : null;
}

export function textoWhatsapp({
  id_reclamo,
  id_pedido,
  motivo
}: {
  id_reclamo?: number | null;
  id_pedido?: number | null;
  motivo?: string | null;
} = {}): string {
  const partes = ['Hola, les escribo desde la app de clientes de Todo Delivery'];
  if (id_reclamo) partes.push(`por mi reclamo #${id_reclamo}`);
  if (id_pedido) partes.push(`${id_reclamo ? 'del' : 'por el'} pedido #${id_pedido}`);
  return `${partes.join(' ')}${motivo ? `: "${motivo}"` : ''}.`;
}

async function llamarRpc<T>(funcion: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(funcion, args);
  if (error) throw error;
  return data as T;
}

export const crearReclamo = ({
  motivo,
  detalle,
  idPedido = null
}: {
  motivo: string;
  detalle?: string;
  idPedido?: number | null;
}) =>
  llamarRpc<{ id_reclamo: number }>('reclamo_crear', {
    p_motivo: motivo,
    p_texto: detalle || null,
    p_id_pedido: idPedido
  });

export const misReclamos = () => llamarRpc<ReclamoResumen[]>('reclamos_mios', {});

export const verReclamo = (idReclamo: number) =>
  llamarRpc<ReclamoDetalle>('reclamo_ver', { p_id_reclamo: idReclamo });

export const escribirEnReclamo = (idReclamo: number, texto: string) =>
  llamarRpc<ReclamoDetalle>('reclamo_escribir', {
    p_id_reclamo: idReclamo,
    p_texto: texto
  });

export function escucharReclamos(
  idCliente: string,
  alCambiar: (payload: { id_reclamo?: number }) => void
): () => void {
  const canal = supabase
    .channel(`reclamos-cliente-${idCliente}`)
    .on('broadcast', { event: 'reclamo' }, ({ payload }) => alCambiar(payload || {}))
    .subscribe();
  return () => {
    void supabase.removeChannel(canal);
  };
}

export function errorReclamo(err: unknown): string {
  const msj = String((err as Error)?.message || '');
  if (/muchos reclamos|vacío|motivo|no es tuyo|iniciar sesión|ya está resuelto/i.test(msj)) return msj;
  return 'No se pudo enviar. Revisá tu conexión e intentá de nuevo.';
}
