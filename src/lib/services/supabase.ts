// =========================================================================
// CONEXIÓN A SUPABASE Y TIPOS DE DATOS (APP CLIENTES · TD-UI-v2)
// =========================================================================
import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = 'https://zngfzdcipqbddmyuqaht.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_4fmNtN1o4x20cXTNuGGPow_ZG01UHIB';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  realtime: {
    params: {
      eventsPerSecond: 10
    }
  }
});

/** Foto de perfil del cadete a partir de Cadetes.foto_cad; vacío si no tiene */
export const urlFotoCadete = (ruta: string | null | undefined): string =>
  ruta ? `${SUPABASE_URL}/storage/v1/object/public/fotos-cadetes/${ruta}` : '';

export type PreferenciaVehiculo = 'cercano' | 'auto' | 'moto' | 'bicicleta';
export type TipoVehiculoNormalizado = 'auto' | 'moto' | 'bicicleta';

export type EstadoPedido =
  | 'pendiente'
  | 'libre'
  | 'en_confirmacion'
  | 'en_cola'
  | 'asignado'
  | 'en_camino_entrega'
  | 'entregado'
  | 'rendido'
  | 'cancelado';

export type TipoFavorita = 'casa' | 'trabajo' | 'otro';

export interface UbicacionFavorita {
  id: string;
  tipo: TipoFavorita;
  nombre: string;
  direccion: string;
  zona: string;
  lat: number;
  lng: number;
}

export interface ClienteSesion {
  id_cliente: string;
  nombre_cliente: string;
  telefono_cliente: string | number | null;
  email: string;
  foto: string;
  cliente_desde: string | null;
  favoritas: UbicacionFavorita[];
}

export interface PedidoRow {
  id_pedido: number;
  id_cliente: string;
  id_cadete: number | null;
  coste_pedido: number;
  inform_pedido: string | null;
  tipo_paquete: string | null;
  estado_pedido: EstadoPedido;
  latitud_org: number | null;
  longitud_org: number | null;
  latitud_dest: number | null;
  longitud_dest: number | null;
  fecha_pedido: string;
  creado_en?: string;
  tiempo_pedido?: number | string | null;
  Chat_pedido?: string | MensajeChat[] | null;
  motivo_cancelacion?: string | null;
  oferta_vence_en?: string | null;
  espera_desde?: string | null;
  preferencia_vehiculo?: PreferenciaVehiculo | null;
  vehiculo_asignado?: TipoVehiculoNormalizado | null;
  /** Coste sin el recargo del vehículo (lo calcula el servidor al crear el pedido) */
  coste_base?: number | null;
  /** Recargo del vehículo incluido en coste_pedido (tabla Recargos_vehiculos) */
  recargo_vehiculo?: number | null;
}

export interface CadeteInfo {
  id_cad: number;
  nombre_cad: string | null;
  alias_cad: string | null;
  estado_cad?: string | null;
  telef_cad: string | null;
  vehiculo_cad: string | null;
  patente: string | null;
  foto_cad?: string | null;
  tipo_vehiculo?: TipoVehiculoNormalizado | null;
}

export interface DatosCotiz {
  bajada_band: number;
  tarifa_km: number;
  porc_tarif_dinamica: number;
  recargo_auto: number;
  recargo_moto: number;
  recargo_bicicleta: number;
  whatsapp_central?: string;
}

export interface MensajeChat {
  id_mensaje: string;
  id_pedido?: number;
  id_emisor: string | number | null;
  id_receptor: string | number | null;
  remitente: 'cliente' | 'cadete';
  texto: string;
  hora: string;
  timestamp: string;
}

export interface ReclamoResumen {
  id_reclamo: number;
  id_pedido: number | null;
  motivo: string;
  estado: 'abierto' | 'en_revision' | 'resuelto';
  creado_en: string;
  actualizado_en: string;
  ultimo_texto: string | null;
  ultimo_autor: 'cliente' | 'central' | 'sistema' | null;
  no_leidos: number;
}

export interface MensajeReclamo {
  id_mensaje?: number;
  autor: 'cliente' | 'central' | 'sistema';
  texto: string;
  creado_en: string;
}

export interface ReclamoDetalle {
  reclamo: {
    id_reclamo: number;
    id_pedido: number | null;
    motivo: string;
    estado: 'abierto' | 'en_revision' | 'resuelto';
    creado_en?: string;
    actualizado_en?: string;
  };
  mensajes: MensajeReclamo[];
}

export default supabase;
