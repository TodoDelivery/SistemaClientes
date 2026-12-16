// =========================================================================
// COTIZACIÓN EN TIEMPO REAL (Datos_cotiz + TARIFA NOCTURNA + Recargos_vehiculos)
// =========================================================================
import { supabase, type DatosCotiz, type PreferenciaVehiculo } from './supabase';
import { calcularDistanciaKm } from './direcciones';

export const COTIZ_POR_DEFECTO: DatosCotiz = {
  bajada_band: 1200,
  tarifa_km: 1000,
  porc_tarif_dinamica: 30,
  recargo_auto: 0,
  recargo_moto: 0,
  recargo_bicicleta: 0,
  whatsapp_central: ''
};

function numeroOPorDefecto(valor: unknown, porDefecto: number): number {
  if (valor === null || valor === undefined || valor === '') return porDefecto;
  const n = Number(valor);
  return Number.isFinite(n) ? n : porDefecto;
}

export async function obtenerDatosCotizacion(): Promise<DatosCotiz> {
  // Tarifas globales (Datos_cotiz) y recargos por vehículo (Recargos_vehiculos) en paralelo
  const [cotiz, recargos] = await Promise.all([leerDatosCotiz(), obtenerRecargosVehiculos()]);
  return { ...cotiz, ...recargos };
}

export async function obtenerRecargosVehiculos(): Promise<
  Pick<DatosCotiz, 'recargo_auto' | 'recargo_moto' | 'recargo_bicicleta'>
> {
  const recargos = { recargo_auto: 0, recargo_moto: 0, recargo_bicicleta: 0 };
  try {
    const { data, error } = await supabase
      .from('Recargos_vehiculos')
      .select('tipo_vehiculo, recargo');
    if (error) {
      console.warn('[Cotización] Error leyendo Recargos_vehiculos:', error.message);
      return recargos;
    }
    for (const fila of data ?? []) {
      const monto = numeroOPorDefecto(fila.recargo, 0);
      if (fila.tipo_vehiculo === 'auto') recargos.recargo_auto = monto;
      else if (fila.tipo_vehiculo === 'moto') recargos.recargo_moto = monto;
      else if (fila.tipo_vehiculo === 'bicicleta') recargos.recargo_bicicleta = monto;
    }
  } catch (e) {
    console.warn('[Cotización] Excepción leyendo Recargos_vehiculos:', e);
  }
  return recargos;
}

async function leerDatosCotiz(): Promise<
  Omit<DatosCotiz, 'recargo_auto' | 'recargo_moto' | 'recargo_bicicleta'>
> {
  const porDefecto = {
    bajada_band: COTIZ_POR_DEFECTO.bajada_band,
    tarifa_km: COTIZ_POR_DEFECTO.tarifa_km,
    porc_tarif_dinamica: COTIZ_POR_DEFECTO.porc_tarif_dinamica,
    whatsapp_central: COTIZ_POR_DEFECTO.whatsapp_central
  };
  try {
    const { data, error } = await supabase
      .from('Datos_cotiz')
      .select('bajada_band, tarifa_km, porc_tarif_dinamica, whatsapp_central')
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!error && data) {
      return {
        bajada_band: numeroOPorDefecto(data.bajada_band, COTIZ_POR_DEFECTO.bajada_band),
        tarifa_km: numeroOPorDefecto(data.tarifa_km, COTIZ_POR_DEFECTO.tarifa_km),
        porc_tarif_dinamica: numeroOPorDefecto(
          data.porc_tarif_dinamica,
          COTIZ_POR_DEFECTO.porc_tarif_dinamica
        ),
        whatsapp_central: String(data.whatsapp_central || '')
      };
    }
    if (error) console.warn('[Cotización] Error leyendo Datos_cotiz:', error.message);
  } catch (e) {
    console.warn('[Cotización] Excepción leyendo Datos_cotiz, usando valores por defecto:', e);
  }
  return porDefecto;
}

export function esSimulacionNocturna(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('simular_nocturno') === '1';
}

export function esHorarioNocturno(): boolean {
  const hora = new Date().getHours();
  return esSimulacionNocturna() || (hora >= 0 && hora < 6);
}

export function porcentajeNocturno(cotiz: DatosCotiz): number {
  const p = cotiz.porc_tarif_dinamica;
  return p > 1 ? p : Math.round(p * 100);
}

export function recargoDeVehiculo(cotiz: DatosCotiz, tipo: PreferenciaVehiculo): number {
  if (tipo === 'auto') return cotiz.recargo_auto || 0;
  if (tipo === 'moto') return cotiz.recargo_moto || 0;
  if (tipo === 'bicicleta') return cotiz.recargo_bicicleta || 0;
  return 0;
}

export interface ResultadoCotizacion {
  distKm: number;
  bajada: number;
  costoKm: number;
  esNocturno: boolean;
  recargoNocturno: number;
  recargoVehiculo: number;
  recargoDependeDeAsignacion: boolean;
  rangoRecargoCercano: { min: number; max: number };
  total: number;
  etaMinutos: number;
}

export function calcularCotizacionEnvio(
  origen: { lat: number; lng: number } | null,
  destino: { lat: number; lng: number } | null,
  cotiz: DatosCotiz,
  vehiculo: PreferenciaVehiculo
): ResultadoCotizacion | null {
  if (!origen || !destino) return null;

  const distKm = calcularDistanciaKm(origen.lat, origen.lng, destino.lat, destino.lng);
  const bajada = cotiz.bajada_band;
  const costoKm = Math.round(distKm * cotiz.tarifa_km);
  const subtotal = bajada + costoKm;

  const esNocturno = esHorarioNocturno();
  const factor =
    cotiz.porc_tarif_dinamica > 1
      ? cotiz.porc_tarif_dinamica / 100
      : cotiz.porc_tarif_dinamica;
  const recargoNocturno = esNocturno ? Math.round(subtotal * factor) : 0;

  const recargosTodos = [
    cotiz.recargo_auto || 0,
    cotiz.recargo_moto || 0,
    cotiz.recargo_bicicleta || 0
  ];
  const minRec = Math.min(...recargosTodos);
  const maxRec = Math.max(...recargosTodos);

  const recargoVehiculo = recargoDeVehiculo(cotiz, vehiculo);
  const recargoDependeDeAsignacion = vehiculo === 'cercano' && maxRec > 0;

  const factorTiempo =
    vehiculo === 'bicicleta' ? 4.2 : vehiculo === 'auto' ? 2.6 : 2.2;
  const etaMinutos = Math.max(3, Math.round(distKm * factorTiempo + 2));

  return {
    distKm,
    bajada,
    costoKm,
    esNocturno,
    recargoNocturno,
    recargoVehiculo,
    recargoDependeDeAsignacion,
    rangoRecargoCercano: { min: minRec, max: maxRec },
    total: subtotal + recargoNocturno + recargoVehiculo,
    etaMinutos
  };
}
