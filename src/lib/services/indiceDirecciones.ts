// =========================================================================
// ÍNDICE LOCAL DE DIRECCIONES (/datos/pico_truncado.json)
// =========================================================================

const ABREVIATURAS: Record<string, string> = {
  av: 'avenida',
  avda: 'avenida',
  avd: 'avenida',
  pje: 'pasaje',
  psje: 'pasaje',
  dr: 'doctor',
  gral: 'general',
  ing: 'ingeniero',
  rdo: 'reverendo',
  pte: 'presidente',
  cnel: 'coronel',
  tte: 'teniente',
  o: 'oeste'
};

const PALABRAS_DE_TIPO = new Set(['avenida', 'calle', 'pasaje']);
const PALABRAS_VACIAS = new Set([
  'de',
  'del',
  'la',
  'las',
  'los',
  'el',
  'al',
  'barrio',
  'b',
  'bo',
  'n',
  'nro',
  'numero',
  'altura'
]);
const SEPARADOR_ESQUINA = /\s+(?:y|esq\.?|esquina)\s+|\s*[&/]\s*/i;

const RADIO_BARRIO_M = 600;
const MARGEN_NUMERO_CERCANO = 30;

export interface DireccionTexto {
  titulo: string;
  zona: string;
}

export interface ResultadoDireccion {
  lat: number;
  lng: number;
  direccion: DireccionTexto;
  precision?: 'exacta' | 'aproximada' | 'calle';
  detalle?: string;
  fuente: 'indice' | 'mapa';
}

export function normalizar(texto: string): string[] {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => ABREVIATURAS[p] || p);
}

const significativas = (tokens: string[]) =>
  tokens.filter((t) => !PALABRAS_VACIAS.has(t) && !PALABRAS_DE_TIPO.has(t));

interface NombrePreparado {
  tokens: string[];
  cantidad: number;
  compacto: string;
}

function prepararNombre(nombre: string): NombrePreparado {
  const tokens = normalizar(nombre);
  const sig = significativas(tokens);
  return { tokens, cantidad: sig.length, compacto: sig.join('') };
}

function puntaje(
  consulta: { tokens: string[]; compacto: string },
  nombre: NombrePreparado
): number {
  if (!consulta.tokens.length) return 0;
  let completas = 0;
  let coincide = true;
  for (const q of consulta.tokens) {
    const esNumero = /^\d+$/.test(q);
    let mejor = 0;
    for (const t of nombre.tokens) {
      if (t === q) {
        mejor = 2;
        break;
      }
      if (!esNumero && t.startsWith(q)) mejor = 1;
    }
    if (!mejor) {
      coincide = false;
      break;
    }
    if (mejor === 2) completas++;
  }

  if (!coincide) {
    return consulta.compacto.length >= 4 && nombre.compacto.includes(consulta.compacto) ? 40 : 0;
  }
  let p = 50 + (30 * completas) / consulta.tokens.length;
  if (completas === consulta.tokens.length && consulta.tokens.length >= nombre.cantidad) p += 20;
  return p - Math.min(10, nombre.tokens.length);
}

function consultaDe(tokens: string[]) {
  const utiles = significativas(tokens);
  return { tokens: utiles, compacto: utiles.join('') };
}

export function crearBuscador(indice: any) {
  const ciudad: string = indice.ciudad;
  const latRef: number = indice.calles[0]?.c?.[0] ?? indice.barrios[0]?.[1] ?? 0;
  const M_LAT = 110540;
  const M_LNG = 111320 * Math.cos((latRef * Math.PI) / 180);
  const aPlano = (lat: number, lng: number): [number, number] => [lng * M_LNG, lat * M_LAT];
  const distancia = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

  const calles = (indice.calles as any[]).map((c, i) => ({
    i,
    nombre: c.n as string,
    nombres: [c.n, ...(c.a || [])].map(prepararNombre),
    centro: c.c as [number, number],
    tramos: (c.t as number[][]).map((t) => {
      const puntos: [number, number][] = [];
      for (let k = 0; k < t.length; k += 2) puntos.push(aPlano(t[k], t[k + 1]));
      return puntos;
    }),
    numeros: c.p as number[],
    recta: c.r || null
  }));

  const barrios = (indice.barrios as [string, number, number][]).map(([nombre, lat, lng]) => ({
    nombre,
    lat,
    lng,
    nombreBuscable: prepararNombre(nombre),
    plano: aPlano(lat, lng)
  }));

  const lugares = (indice.lugares as [string, string, number, number, string][]).map(
    ([nombre, tipo, lat, lng, direccion]) => ({
      nombre,
      tipo,
      lat,
      lng,
      direccion,
      nombreBuscable: prepararNombre(nombre),
      tipoBuscable: prepararNombre(tipo)
    })
  );

  const esquinas = indice.esquinas as [number, number, number, number][];

  function zonaDe(lat: number, lng: number, extra = '') {
    const p = aPlano(lat, lng);
    let barrio: string | null = null;
    let dMejor = RADIO_BARRIO_M;
    for (const b of barrios) {
      const d = distancia(p, b.plano);
      if (d < dMejor) {
        dMejor = d;
        barrio = b.nombre;
      }
    }
    return [extra, barrio, ciudad].filter(Boolean).join(', ');
  }

  function pegarACalle(calle: (typeof calles)[number], p: [number, number]) {
    let mejor = p;
    let dMejor = Infinity;
    for (const tramo of calle.tramos) {
      for (let k = 1; k < tramo.length; k++) {
        const a = tramo[k - 1];
        const b = tramo[k];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const largo2 = dx * dx + dy * dy;
        const t = largo2
          ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / largo2))
          : 0;
        const q: [number, number] = [a[0] + t * dx, a[1] + t * dy];
        const d = distancia(p, q);
        if (d < dMejor) {
          dMejor = d;
          mejor = q;
        }
      }
    }
    return { lat: mejor[1] / M_LAT, lng: mejor[0] / M_LNG };
  }

  function ubicarNumero(
    calle: (typeof calles)[number],
    numero: number
  ): { lat: number; lng: number; precision: 'exacta' | 'aproximada' | 'calle' } {
    const lista = calle.numeros;
    let cercano: { diferencia: number; lat: number; lng: number } | null = null;
    for (let k = 0; k < lista.length; k += 3) {
      if (lista[k] === numero) return { lat: lista[k + 1], lng: lista[k + 2], precision: 'exacta' };
      const diferencia = Math.abs(lista[k] - numero);
      if (!cercano || diferencia < cercano.diferencia) {
        cercano = { diferencia, lat: lista[k + 1], lng: lista[k + 2] };
      }
    }

    const r = calle.recta;
    if (r && numero >= r.min && numero <= r.max) {
      const t = r.a + r.b * numero;
      if (t >= r.tMin && t <= r.tMax) {
        const lat = r.origen[0] + r.dir[0] * t;
        const lng = r.origen[1] + r.dir[1] * t;
        return { ...pegarACalle(calle, aPlano(lat, lng)), precision: 'aproximada' };
      }
    }
    if (cercano && cercano.diferencia <= MARGEN_NUMERO_CERCANO) {
      return { lat: cercano.lat, lng: cercano.lng, precision: 'aproximada' };
    }
    return { lat: calle.centro[0], lng: calle.centro[1], precision: 'calle' };
  }

  const puntajeCalle = (
    consulta: { tokens: string[]; compacto: string },
    calle: (typeof calles)[number]
  ) => Math.max(...calle.nombres.map((n) => puntaje(consulta, n)));

  function callesQueCoinciden(consulta: { tokens: string[]; compacto: string }) {
    if (!consulta.tokens.length) return [];
    return calles.map((c) => ({ c, p: puntajeCalle(consulta, c) })).filter((x) => x.p > 0);
  }

  type ItemInterno = Omit<ResultadoDireccion, 'fuente'> & { puntaje: number };

  function buscarEsquina(textoA: string, textoB: string): ItemInterno[] {
    const callesA = callesQueCoinciden(consultaDe(normalizar(textoA)));
    const callesB = callesQueCoinciden(consultaDe(normalizar(textoB)));
    if (!callesA.length || !callesB.length) return [];
    const puntajeA = new Map(callesA.map((x) => [x.c.i, x.p]));
    const puntajeB = new Map(callesB.map((x) => [x.c.i, x.p]));

    const resultados: ItemInterno[] = [];
    for (const [i, j, lat, lng] of esquinas) {
      const directo = puntajeA.has(i) && puntajeB.has(j) ? puntajeA.get(i)! + puntajeB.get(j)! : 0;
      const cruzado = puntajeA.has(j) && puntajeB.has(i) ? puntajeA.get(j)! + puntajeB.get(i)! : 0;
      if (!directo && !cruzado) continue;
      const [primera, segunda] = directo >= cruzado ? [i, j] : [j, i];
      resultados.push({
        puntaje: Math.max(directo, cruzado) / 2,
        lat,
        lng,
        precision: 'exacta',
        detalle: 'Esquina',
        direccion: {
          titulo: `${calles[primera].nombre} y ${calles[segunda].nombre}`,
          zona: zonaDe(lat, lng)
        }
      });
    }
    return resultados;
  }

  function buscarNombres(consulta: { tokens: string[]; compacto: string }): ItemInterno[] {
    const resultados: ItemInterno[] = [];
    if (!consulta.tokens.length) return resultados;

    for (const { c, p } of callesQueCoinciden(consulta)) {
      const [lat, lng] = c.centro;
      resultados.push({
        puntaje: p,
        lat,
        lng,
        precision: 'calle',
        detalle: 'Calle',
        direccion: { titulo: c.nombre, zona: zonaDe(lat, lng) }
      });
    }
    for (const b of barrios) {
      const p = puntaje(consulta, b.nombreBuscable);
      if (p) {
        resultados.push({
          puntaje: p,
          lat: b.lat,
          lng: b.lng,
          precision: 'aproximada',
          detalle: 'Barrio',
          direccion: { titulo: `Barrio ${b.nombre}`, zona: ciudad }
        });
      }
    }
    for (const l of lugares) {
      const p = puntaje(consulta, l.nombreBuscable) || puntaje(consulta, l.tipoBuscable) * 0.8;
      if (p) {
        resultados.push({
          puntaje: p,
          lat: l.lat,
          lng: l.lng,
          precision: 'exacta',
          detalle: l.tipo,
          direccion: { titulo: l.nombre, zona: zonaDe(l.lat, l.lng, l.direccion) }
        });
      }
    }
    return resultados;
  }

  function buscarCalleConNumero(
    consulta: { tokens: string[]; compacto: string },
    numero: number
  ): ItemInterno[] {
    const mapaDetalle = {
      exacta: '',
      aproximada: 'Altura aproximada',
      calle: 'Sin numeración en el mapa: marcá el punto'
    };
    const resultados = callesQueCoinciden(consulta).map(({ c, p }) => {
      const punto = ubicarNumero(c, numero);
      return {
        puntaje: p + 15 - (punto.precision === 'calle' ? 10 : 0),
        lat: punto.lat,
        lng: punto.lng,
        precision: punto.precision,
        detalle: mapaDetalle[punto.precision],
        direccion: {
          titulo: `${c.nombre} ${numero}`,
          zona: zonaDe(punto.lat, punto.lng)
        }
      };
    });

    if (resultados.some((r) => r.precision !== 'calle')) {
      return resultados.filter((r) => r.precision !== 'calle');
    }
    return resultados.filter(
      (r, idx) => resultados.findIndex((o) => o.direccion.titulo === r.direccion.titulo) === idx
    );
  }

  function buscar(texto: string, limite = 6): ResultadoDireccion[] {
    const limpio = String(texto || '').trim();
    if (limpio.length < 2) return [];

    let resultados: ItemInterno[] = [];
    const partes = limpio.split(SEPARADOR_ESQUINA);
    if (partes.length === 2 && partes.every((p) => p.trim())) {
      resultados = buscarEsquina(partes[0], partes[1]);
    }

    if (!resultados.length) {
      const tokens = normalizar(limpio);
      resultados = buscarNombres(consultaDe(tokens));
      const ultimo = tokens[tokens.length - 1];
      if (tokens.length >= 2 && /^\d{1,5}$/.test(ultimo)) {
        resultados.push(...buscarCalleConNumero(consultaDe(tokens.slice(0, -1)), Number(ultimo)));
      }
    }

    resultados.sort((a, b) => b.puntaje - a.puntaje);
    const vistos = new Set<string>();
    return resultados
      .filter((r) => {
        const clave = `${r.direccion.titulo}|${r.lat.toFixed(3)},${r.lng.toFixed(3)}`;
        if (vistos.has(clave)) return false;
        vistos.add(clave);
        return true;
      })
      .slice(0, limite)
      .map(({ puntaje: _p, ...r }) => ({ ...r, fuente: 'indice' as const }));
  }

  return { buscar };
}
