// =========================================================================
// SESIÓN DEL CLIENTE, FORMATOS Y CONSULTAS COMUNES
// =========================================================================
import type { User } from '@supabase/supabase-js';
import {
  supabase,
  type ClienteSesion,
  type EstadoPedido,
  type PedidoRow,
  type TipoFavorita,
  type UbicacionFavorita
} from './supabase';
import { ESTADOS_BUSQUEDA, esBusquedaVencida } from './busqueda';
import { bajaAlCerrarSesion } from './avisosPush';

export const ESTADOS_EN_CURSO: EstadoPedido[] = [
  'asignado',
  'en_camino_entrega',
  ...ESTADOS_BUSQUEDA
];

export const ESTADOS_FINALES: EstadoPedido[] = ['entregado', 'rendido', 'cancelado'];

const TELEFONOS_DE_PRUEBA = ['549264123456', '549264000000'];

export const MAX_FAVORITAS = 10;
export const TIPOS_FAVORITA_VALIDOS: TipoFavorita[] = ['casa', 'trabajo', 'otro'];

export const TIPOS_FAVORITA: Record<
  TipoFavorita,
  { emoji: string; texto: string; nombrePorDefecto: string }
> = {
  casa: { emoji: '🏠', texto: 'Casa', nombrePorDefecto: 'Casa' },
  trabajo: { emoji: '💼', texto: 'Trabajo', nombrePorDefecto: 'Trabajo' },
  otro: { emoji: '📍', texto: 'Otro', nombrePorDefecto: '' }
};

export function emojiFavorita(tipo: string): string {
  return TIPOS_FAVORITA[tipo as TipoFavorita]?.emoji || '📍';
}

export class ErrorUsuario extends Error {
  paraUsuario = true;
  constructor(mensaje: string) {
    super(mensaje);
  }
}

export function nombreVisible(user: User | null | undefined): string {
  const meta = user?.user_metadata || {};
  return meta.full_name || meta.name || user?.email?.split('@')[0] || 'Cliente';
}

export function fotoDeUsuario(user: User | null | undefined): string {
  const meta = user?.user_metadata || {};
  return meta.avatar_url || meta.picture || '';
}

/** Foto que se copia en Clientes.foto_cliente: la base solo acepta las de Google (clientes_foto_valida) */
function fotoGuardable(user: User): string | null {
  const foto = fotoDeUsuario(user);
  return /^https:\/\/lh\d+\.googleusercontent\.com\/[A-Za-z0-9_./=-]+$/.test(foto) ? foto : null;
}

/** Si cambió la foto de Google, actualiza la copia que ven el cadete y la central */
export async function sincronizarFotoCliente(user: User, guardada: string | null | undefined) {
  const foto = fotoGuardable(user);
  if (!foto || foto === guardada) return;
  const { error } = await supabase.from('Clientes').update({ foto_cliente: foto }).eq('id_cliente', user.id);
  if (error) console.warn('[Sesión] No se pudo actualizar la foto:', error);
}

export async function obtenerFilaCliente(idCliente: string) {
  const { data, error } = await supabase
    .from('Clientes')
    .select('id_cliente, nombre_cliente, telefono_cliente, f_loggueo_cliente, ubicaciones_favs, foto_cliente')
    .eq('id_cliente', idCliente)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export function validarTelefono(texto: string | number | null | undefined): string | null {
  const telefono = String(texto || '').replace(/\D/g, '');
  return telefono.length >= 8 && telefono.length <= 15 ? telefono : null;
}

export function telefonoPendiente(telefono: string | number | null | undefined): boolean {
  return !validarTelefono(telefono) || TELEFONOS_DE_PRUEBA.includes(String(telefono));
}

export async function actualizarDatosCliente(
  idCliente: string,
  { nombre, telefono }: { nombre: string; telefono: string }
) {
  const { data, error } = await supabase
    .from('Clientes')
    .update({ nombre_cliente: nombre, telefono_cliente: telefono })
    .eq('id_cliente', idCliente)
    .select('id_cliente, nombre_cliente, telefono_cliente')
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    throw new Error('No se actualizó la fila de Clientes (revisar la política RLS de UPDATE)');
  }
  return data;
}

export async function registrarCliente(
  user: User,
  { nombre, telefono }: { nombre: string; telefono: string }
) {
  const { error } = await supabase.from('Clientes').insert({
    id_cliente: user.id,
    nombre_cliente: nombre,
    telefono_cliente: telefono,
    f_loggueo_cliente: new Date().toISOString(),
    foto_cliente: fotoGuardable(user)
  });

  if (error && error.code !== '23505') throw error;
}

export function armarClienteSesion(user: User, fila: Record<string, any>): ClienteSesion {
  return {
    id_cliente: fila.id_cliente,
    nombre_cliente: fila.nombre_cliente || nombreVisible(user),
    telefono_cliente: fila.telefono_cliente,
    email: user.email || '',
    foto: fotoDeUsuario(user),
    cliente_desde: fila.f_loggueo_cliente || null,
    favoritas: normalizarFavoritas(fila.ubicaciones_favs)
  };
}

export async function cerrarSesionCliente() {
  await bajaAlCerrarSesion();
  try {
    await supabase.auth.signOut();
  } catch (err) {
    console.warn('[Sesión] Error al cerrar sesión en Supabase:', err);
  }
}

// -------------------------------------------------------------------------
// UBICACIONES FAVORITAS (Clientes.ubicaciones_favs, jsonb)
// -------------------------------------------------------------------------
export function normalizarFavoritas(valor: unknown): UbicacionFavorita[] {
  const lista = Array.isArray(valor) ? valor : [];
  const res: UbicacionFavorita[] = [];
  for (const f of lista) {
    const lat = Number(f?.lat);
    const lng = Number(f?.lng);
    if (f?.lat == null || f?.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      continue;
    }
    res.push({
      id: String(f.id || `${lat.toFixed(5)},${lng.toFixed(5)}`),
      tipo: TIPOS_FAVORITA_VALIDOS.includes(f.tipo) ? f.tipo : 'otro',
      nombre: String(f.nombre || '').trim().slice(0, 40) || 'Ubicación',
      direccion: String(f.direccion || '').slice(0, 120),
      zona: String(f.zona || '').slice(0, 120),
      lat,
      lng
    });
    if (res.length >= MAX_FAVORITAS) break;
  }
  return res;
}

export function nuevaFavorita({
  tipo,
  nombre,
  direccion = '',
  zona = '',
  lat,
  lng
}: {
  tipo: TipoFavorita;
  nombre: string;
  direccion?: string;
  zona?: string;
  lat: number;
  lng: number;
}): UbicacionFavorita {
  const id =
    globalThis.crypto?.randomUUID?.() ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return { id, tipo, nombre, direccion, zona, lat, lng };
}

export async function modificarFavoritas(
  idCliente: string,
  cambio: (actuales: UbicacionFavorita[]) => UbicacionFavorita[]
): Promise<UbicacionFavorita[]> {
  const { data: fila, error } = await supabase
    .from('Clientes')
    .select('ubicaciones_favs')
    .eq('id_cliente', idCliente)
    .maybeSingle();

  if (error) throw error;
  if (!fila) throw new Error('No se encontró la fila del cliente');

  const nuevaLista = cambio(normalizarFavoritas(fila.ubicaciones_favs));
  if (nuevaLista.length > MAX_FAVORITAS) {
    throw new ErrorUsuario(`Podés guardar hasta ${MAX_FAVORITAS} ubicaciones favoritas`);
  }

  const { data, error: errorGuardar } = await supabase
    .from('Clientes')
    .update({ ubicaciones_favs: normalizarFavoritas(nuevaLista) })
    .eq('id_cliente', idCliente)
    .select('ubicaciones_favs')
    .maybeSingle();

  if (errorGuardar) throw errorGuardar;
  if (!data) {
    throw new Error('No se actualizó la fila de Clientes (revisar la política RLS de UPDATE)');
  }
  return normalizarFavoritas(data.ubicaciones_favs);
}

// -------------------------------------------------------------------------
// PEDIDOS Y FORMATOS UI
// -------------------------------------------------------------------------
export function esPedidoEnCurso(pedido: Partial<PedidoRow> | null | undefined): boolean {
  return Boolean(
    pedido &&
      pedido.estado_pedido &&
      ESTADOS_EN_CURSO.includes(pedido.estado_pedido) &&
      !esBusquedaVencida(pedido)
  );
}

/** Devuelve TODOS los pedidos en curso del cliente (soporta múltiples pedidos simultáneos sin límite) */
export async function buscarPedidosEnCurso(idCliente: string): Promise<PedidoRow[]> {
  const { data, error } = await supabase
    .from('Pedidos')
    .select('*')
    .eq('id_cliente', idCliente)
    .in('estado_pedido', ESTADOS_EN_CURSO)
    .order('fecha_pedido', { ascending: false });

  if (error) throw error;
  return ((data as PedidoRow[]) || []).filter(esPedidoEnCurso);
}

export const TIPOS_PAQUETE = [
  { valor: 'Bolsa de Comida', emoji: '🍱', texto: 'Comida' },
  { valor: 'Caja de Pizza', emoji: '🍕', texto: 'Pizza / Empanadas' },
  { valor: 'Paquete Chico', emoji: '📦', texto: 'Paquete chico' },
  { valor: 'Bebidas', emoji: '🍾', texto: 'Bebidas' },
  { valor: 'Farmacia', emoji: '💊', texto: 'Farmacia' }
];

const RE_EMOJI_INICIAL = /^(\p{Extended_Pictographic}[\p{Extended_Pictographic}\uFE0F\u200D]*)\s*/u;

export function emojiPaquete(valor: string | null | undefined): string {
  const propio = RE_EMOJI_INICIAL.exec(String(valor || ''));
  if (propio) return propio[1];
  return TIPOS_PAQUETE.find((t) => t.valor === valor)?.emoji || '📦';
}

export function textoPaquete(valor: string | null | undefined): string {
  return String(valor || '').replace(RE_EMOJI_INICIAL, '').trim();
}

export interface EstadoVisual {
  texto: string;
  pillClass: string;
  dotClass: string;
  categoriaFiltro: 'en_curso' | 'entregado' | 'cancelado';
}

const ESTADOS_UI: Record<string, EstadoVisual> = {
  pendiente: {
    texto: 'Buscando cadete',
    pillClass: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dotClass: 'bg-[#F59E0B]',
    categoriaFiltro: 'en_curso'
  },
  libre: {
    texto: 'Buscando cadete',
    pillClass: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dotClass: 'bg-[#F59E0B]',
    categoriaFiltro: 'en_curso'
  },
  en_confirmacion: {
    texto: 'Confirmando cadete',
    pillClass: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dotClass: 'bg-[#F59E0B]',
    categoriaFiltro: 'en_curso'
  },
  en_cola: {
    texto: 'Sos el siguiente',
    pillClass: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dotClass: 'bg-[#F59E0B]',
    categoriaFiltro: 'en_curso'
  },
  asignado: {
    texto: 'Cadete asignado',
    pillClass: 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]',
    dotClass: 'bg-[#2563EB]',
    categoriaFiltro: 'en_curso'
  },
  en_camino_entrega: {
    texto: 'En camino',
    pillClass: 'bg-[#FDF2EA] text-[#9A330B] border-[#EBB897]',
    dotClass: 'bg-[#CC4F1C]',
    categoriaFiltro: 'en_curso'
  },
  entregado: {
    texto: 'Entregado',
    pillClass: 'bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]',
    dotClass: 'bg-[#16A34A]',
    categoriaFiltro: 'entregado'
  },
  rendido: {
    texto: 'Entregado',
    pillClass: 'bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]',
    dotClass: 'bg-[#16A34A]',
    categoriaFiltro: 'entregado'
  },
  cancelado: {
    texto: 'Cancelado',
    pillClass: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]',
    dotClass: 'bg-[#DC2626]',
    categoriaFiltro: 'cancelado'
  }
};

export function estadoUI(pedido: Partial<PedidoRow> | null | undefined): EstadoVisual {
  if (esBusquedaVencida(pedido)) {
    return {
      texto: 'Sin cadete',
      pillClass: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]',
      dotClass: 'bg-[#DC2626]',
      categoriaFiltro: 'cancelado'
    };
  }
  return (
    ESTADOS_UI[pedido?.estado_pedido || ''] || {
      texto: pedido?.estado_pedido || '—',
      pillClass: 'bg-[#F4F0EB] text-[#4B4640] border-[#DCD5CC]',
      dotClass: 'bg-[#5E5851]',
      categoriaFiltro: 'cancelado'
    }
  );
}

export function formatearPesos(valor: number | string | null | undefined): string {
  return `$${Math.round(Number(valor) || 0).toLocaleString('es-AR')}`;
}

export function formatearFechaPedido(iso: string | null | undefined): string {
  if (!iso) return '';
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return '';

  const hora = fecha.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const hoy = new Date();
  const inicioDelDia = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dias = Math.round((inicioDelDia(hoy) - inicioDelDia(fecha)) / 86400000);

  if (dias === 0) return `Hoy, ${hora}`;
  if (dias === 1) return `Ayer, ${hora}`;
  const opciones: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  if (fecha.getFullYear() !== hoy.getFullYear()) opciones.year = 'numeric';
  return `${fecha.toLocaleDateString('es-AR', opciones)}, ${hora}`;
}

export function iniciales(nombre: string | null | undefined): string {
  return (
    String(nombre || '')
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => p[0])
      .join('')
      .substring(0, 2)
      .toUpperCase() || 'TD'
  );
}

export function primerNombre(nombre: string | null | undefined): string {
  return String(nombre || '').trim().split(/\s+/)[0] || '';
}
