// =========================================================================
// CADETES CONECTADOS EN VIVO (Supabase Presence, canal "cadetes-disponibles")
// Una sola suscripción para toda la app: la usa el mapa de pedir (pines de vehículos) y el conteo por vehículo
// que habilita o deshabilita las opciones Auto / Moto / Bicicleta.
// =========================================================================
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { clasificarVehiculo } from './vehiculoMapa';

export interface CadeteVivo {
  id_cad: string;
  vehiculo_cad: string | null;
  tipo_vehiculo?: string | null;
  coords: { lat: number; lng: number } | null;
}

export interface ResumenFlotaViva {
  total: number;
  auto: number;
  moto: number;
  bicicleta: number;
}

const CANAL_PRESENCIA = 'cadetes-disponibles';

const conectado = (p: any) => {
  const estado = String(p?.estado_cad || '').toLowerCase();
  return Boolean(p) && estado !== 'offline' && estado !== 'desconectado';
};

const elegirPresencia = (lista: any[]) =>
  lista.filter(conectado).sort((a, b) => (b.coords_ts || 0) - (a.coords_ts || 0))[0] || null;

class CadetesEnVivo {
  cadetes = $state<CadeteVivo[]>([]);
  sincronizado = $state(false);

  resumen = $derived.by<ResumenFlotaViva>(() => {
    const r: ResumenFlotaViva = { total: this.cadetes.length, auto: 0, moto: 0, bicicleta: 0 };
    for (const c of this.cadetes) r[clasificarVehiculo(c.vehiculo_cad, c.tipo_vehiculo)]++;
    return r;
  });

  private canal: RealtimeChannel | null = null;
  private idCliente: string | null = null;

  iniciar(idCliente: string) {
    if (this.canal && this.idCliente === idCliente) return;
    this.detener();
    this.idCliente = idCliente;

    const canal = supabase.channel(CANAL_PRESENCIA, {
      config: { presence: { key: `cli_${idCliente}` } }
    });
    const leer = () => this.leerPresencia(canal);
    canal
      .on('presence', { event: 'sync' }, leer)
      .on('presence', { event: 'join' }, leer)
      .on('presence', { event: 'leave' }, leer)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') leer();
      });
    this.canal = canal;
  }

  detener() {
    if (this.canal) void supabase.removeChannel(this.canal);
    this.canal = null;
    this.idCliente = null;
    this.cadetes = [];
    this.sincronizado = false;
  }

  private leerPresencia(canal: RealtimeChannel) {
    const estado = canal.presenceState() as Record<string, any[]>;
    const lista: CadeteVivo[] = [];
    for (const clave in estado) {
      if (!clave.startsWith('cad_')) continue;
      const p = elegirPresencia(estado[clave] || []);
      if (!p) continue;
      const lat = Number(p?.coords?.lat);
      const lng = Number(p?.coords?.lng);
      const tieneGps = Boolean(
        p.coords_ts && Number.isFinite(lat) && Number.isFinite(lng) && lat && lng
      );
      lista.push({
        id_cad: String(p.id_cad ?? clave.replace(/^cad_/, '')),
        vehiculo_cad: p.vehiculo_cad ?? null,
        tipo_vehiculo: p.tipo_vehiculo ?? null,
        coords: tieneGps ? { lat, lng } : null
      });
    }
    this.cadetes = lista;
    this.sincronizado = true;
  }
}

export const cadetesEnVivo = new CadetesEnVivo();
