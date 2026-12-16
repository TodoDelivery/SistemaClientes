// =========================================================================
// BÚSQUEDA DE CADETE (APP CLIENTES): SOLO LECTURA + CANCELACIÓN
// =========================================================================
import { supabase, type EstadoPedido, type PedidoRow } from './supabase';

export const ESTADOS_BUSQUEDA: EstadoPedido[] = ['pendiente', 'libre', 'en_confirmacion', 'en_cola'];
export const ESTADOS_OFERTA: EstadoPedido[] = ['libre', 'en_confirmacion'];

const TIMEOUT_OFERTA_S = 20;
const ESPERA_MAX_OCUPADOS_S = 15 * 60;
const VENCIMIENTO_BUSQUEDA_MS = 30 * 60 * 1000;

export function esBusquedaVencida(pedido: Partial<PedidoRow> | null | undefined): boolean {
  if (!pedido || !pedido.estado_pedido) return false;
  if (!ESTADOS_BUSQUEDA.includes(pedido.estado_pedido) || pedido.estado_pedido === 'en_cola') {
    return false;
  }
  const fechaRef = pedido.creado_en || pedido.fecha_pedido;
  if (!fechaRef) return false;
  const creado = new Date(fechaRef).getTime();
  return Number.isFinite(creado) && Date.now() - creado > VENCIMIENTO_BUSQUEDA_MS;
}

export async function cancelarBusquedaPorCliente(idPedido: number): Promise<boolean> {
  const { data, error } = await supabase.rpc('cancelar_pedido_cliente', {
    p_id_pedido: Number(idPedido)
  });
  if (error) throw error;
  return Boolean(data);
}

function segundosHasta(fechaIso: string | null | undefined, maximo: number): number {
  const hasta = fechaIso ? new Date(fechaIso).getTime() : NaN;
  if (!Number.isFinite(hasta)) return 0;
  return Math.max(0, Math.min(maximo, Math.ceil((hasta - Date.now()) / 1000)));
}

export function textoBusqueda(
  pedido: Partial<PedidoRow> | null | undefined,
  nombreCadete = ''
): { titulo: string; detalle: string } {
  if (pedido?.estado_pedido === 'en_cola') {
    return {
      titulo: `${nombreCadete || 'Tu cadete'} está terminando otra entrega`,
      detalle: 'Sos el siguiente: va a retirar tu pedido apenas termine'
    };
  }

  if (pedido?.estado_pedido && ESTADOS_OFERTA.includes(pedido.estado_pedido) && pedido.id_cadete != null) {
    const accion = pedido.estado_pedido === 'en_confirmacion' ? 'Viendo la oferta' : 'Enviando oferta';
    const restante = segundosHasta(pedido.oferta_vence_en, TIMEOUT_OFERTA_S);
    return {
      titulo: `Ofreciendo a ${nombreCadete || 'un cadete'}`,
      detalle: restante > 0 ? `${accion} • ${restante}s` : accion
    };
  }

  if (pedido?.espera_desde) {
    const desde = new Date(pedido.espera_desde).getTime();
    const hasta = Number.isFinite(desde)
      ? new Date(desde + ESPERA_MAX_OCUPADOS_S * 1000).toISOString()
      : null;
    const restante = segundosHasta(hasta, ESPERA_MAX_OCUPADOS_S);
    const minutos = Math.ceil(restante / 60);
    return {
      titulo: 'Todos los cadetes están ocupados',
      detalle:
        restante > 0
          ? `Te asignamos uno apenas se libere • esperamos hasta ${minutos} min más`
          : 'Te asignamos uno apenas se libere'
    };
  }

  return {
    titulo: 'Buscando cadete',
    detalle: 'Estamos ofreciendo tu pedido a los cadetes disponibles'
  };
}
