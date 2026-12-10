// =========================================================================
// RECLAMOS DEL CLIENTE (TICKETS CON LA CENTRAL)
// =========================================================================
// Hoja de reclamo (motivos + detalle + "hablar por WhatsApp con la central"), igual en forma a la de la
// app de cadetes (SistemaCadetes/Scripts/reclamos.js: cambiarlas juntas). El reclamo se guarda con las
// funciones del servidor reclamo_crear / reclamos_mios / reclamo_ver / reclamo_escribir, que identifican
// al cliente por su sesión. La central responde desde el dashboard; la respuesta llega como push y en vivo
// por el canal 'reclamos-cliente-<id_cliente>'. Historial y conversación: templates/reclamos.html.
import { supabase } from './conexion_supabase.js';
import { abrirHoja, mostrarToast } from './ui_cliente.js';

export const MOTIVOS_RECLAMO = [
  { id: 'no_llego', icono: '📭', texto: 'El pedido no llegó', conPedido: true },
  { id: 'incompleto', icono: '📦', texto: 'Llegó incompleto o en mal estado', conPedido: true },
  { id: 'demora', icono: '⏱️', texto: 'Demora excesiva', conPedido: true },
  { id: 'cadete', icono: '🛵', texto: 'Problema con el cadete', conPedido: true },
  { id: 'cobro', icono: '💵', texto: 'Problema con el cobro' },
  { id: 'cuenta', icono: '📱', texto: 'Problema con la app o mi cuenta', sinPedido: true },
  { id: 'otro', icono: '✏️', texto: 'Otro tema' }
];
export const LARGO_MAX_MENSAJE = 1000;

export const ESTADOS_RECLAMO = {
  abierto: { texto: 'Enviado', clases: 'bg-brand-accentLight text-brand-accent border-brand-accent/30' },
  en_revision: { texto: 'En revisión', clases: 'bg-brand-warningLight text-amber-700 border-amber-300' },
  resuelto: { texto: 'Resuelto', clases: 'bg-brand-successLight text-brand-success border-brand-success/30' }
};

// ---------- WhatsApp de la central (Datos_cotiz.whatsapp_central, lo carga la admin en Ajustes) ----------
let whatsappCentral = null;
export async function leerWhatsappCentral() {
  if (whatsappCentral !== null) return whatsappCentral;
  try {
    const { data } = await supabase.from('Datos_cotiz').select('whatsapp_central').limit(1).maybeSingle();
    whatsappCentral = String(data?.whatsapp_central || '').replace(/\D/g, '');
  } catch (err) {
    console.warn('[Reclamos] No se pudo leer el WhatsApp de la central:', err);
    whatsappCentral = '';
  }
  return whatsappCentral;
}

/** Enlace a wa.me con un texto armado; null si la central no cargó su número */
export async function enlaceWhatsappCentral(texto) {
  const numero = await leerWhatsappCentral();
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(texto)}` : null;
}

export function textoWhatsapp({ id_reclamo, id_pedido, motivo } = {}) {
  const partes = ['Hola, les escribo desde la app de clientes de Todo Delivery'];
  if (id_reclamo) partes.push(`por mi reclamo #${id_reclamo}`);
  if (id_pedido) partes.push(`${id_reclamo ? 'del' : 'por el'} pedido #${id_pedido}`);
  return `${partes.join(' ')}${motivo ? `: "${motivo}"` : ''}.`;
}

// ---------- Servidor ----------
async function llamar(funcion, args) {
  const { data, error } = await supabase.rpc(funcion, args);
  if (error) throw error;
  return data;
}

export const crearReclamo = ({ motivo, detalle, idPedido = null }) =>
  llamar('reclamo_crear', { p_motivo: motivo, p_texto: detalle || null, p_id_pedido: idPedido });
export const misReclamos = () => llamar('reclamos_mios', {});
export const verReclamo = (idReclamo) => llamar('reclamo_ver', { p_id_reclamo: idReclamo });
export const escribirEnReclamo = (idReclamo, texto) => llamar('reclamo_escribir', { p_id_reclamo: idReclamo, p_texto: texto });

/** Avisos en vivo de mis reclamos (solo traen el id: hay que volver a pedir los datos). Devuelve cómo cortarlo */
export function escucharReclamos(idCliente, alCambiar) {
  const canal = supabase.channel(`reclamos-cliente-${idCliente}`)
    .on('broadcast', { event: 'reclamo' }, ({ payload }) => alCambiar(payload || {}))
    .subscribe();
  return () => supabase.removeChannel(canal);
}

/** Mensaje legible para un error del servidor */
export function errorReclamo(err) {
  const msj = String(err?.message || '');
  if (/muchos reclamos|vacío|motivo|no es tuyo|iniciar sesión/i.test(msj)) return msj;
  return 'No se pudo enviar. Revisá tu conexión e intentá de nuevo.';
}

// ---------- Hoja de reclamo ----------

/**
 * Abre la hoja de reclamo. Devuelve { motivo, detalle } o null si la cerró sin enviar.
 * @param {{ id_pedido: number } | null} pedido - null para un reclamo general (desde el perfil)
 */
export function abrirHojaReclamo(pedido) {
  const motivos = MOTIVOS_RECLAMO.filter(m => (pedido ? !m.sinPedido : !m.conPedido));
  return abrirHoja((contenido, cerrar) => {
    contenido.innerHTML = `
      <div class="flex items-start gap-3">
        <span class="w-11 h-11 rounded-2xl bg-red-50 text-brand-danger flex items-center justify-center text-xl shrink-0" aria-hidden="true">🚩</span>
        <div class="min-w-0">
          <h2 id="tituloReclamo" class="text-lg font-extrabold text-brand-dark"></h2>
          <p data-subtitulo class="text-sm text-brand-textMuted"></p>
        </div>
      </div>
      <div data-motivos class="mt-4 grid gap-2" role="radiogroup" aria-labelledby="tituloReclamo"></div>
      <div data-caja-detalle class="hidden mt-3">
        <label for="detalleReclamo" class="block text-sm font-bold text-brand-dark">Contanos qué pasó</label>
        <textarea id="detalleReclamo" rows="3" maxlength="${LARGO_MAX_MENSAJE}"
          class="mt-1.5 w-full px-4 py-3 rounded-xl bg-brand-surfaceLight border border-brand-border text-base text-brand-dark placeholder:text-brand-textMuted/70 focus:outline-none focus:border-brand-accent focus:bg-white transition-colors resize-none"
          placeholder="Escribí el detalle"></textarea>
      </div>
      <div class="mt-5 grid gap-2">
        <button type="button" data-enviar disabled
          class="h-12 rounded-xl bg-brand-danger text-white font-extrabold text-sm hover:bg-red-600 transition-colors disabled:opacity-50">Enviar reclamo</button>
        <a data-whatsapp href="#" target="_blank" rel="noopener"
          class="hidden h-12 rounded-xl bg-white border border-brand-border text-brand-dark font-bold text-sm items-center justify-center gap-2 hover:border-brand-success/60 transition-colors">
          <span aria-hidden="true">💬</span> Prefiero hablar por WhatsApp con la central
        </a>
        <button type="button" data-cancelar data-autofoco
          class="h-12 rounded-xl bg-brand-surfaceLight border border-brand-border text-brand-dark font-bold text-sm hover:bg-brand-surfaceHover transition-colors">Volver</button>
      </div>
      <p class="mt-3 text-xs text-brand-textMuted text-center">La central te responde acá y te avisamos con una notificación.</p>`;

    contenido.querySelector('#tituloReclamo').textContent = pedido ? '¿Qué pasó con tu pedido?' : 'Nuevo reclamo';
    contenido.querySelector('[data-subtitulo]').textContent = pedido
      ? `Pedido #${pedido.id_pedido} · Elegí el motivo del reclamo`
      : 'Elegí el tema. Si es sobre un pedido, reclamá desde ese pedido.';
    const lista = contenido.querySelector('[data-motivos]');
    const cajaDetalle = contenido.querySelector('[data-caja-detalle]');
    const detalle = contenido.querySelector('#detalleReclamo');
    const enviar = contenido.querySelector('[data-enviar]');
    const whatsapp = contenido.querySelector('[data-whatsapp]');
    let elegido = null;

    enlaceWhatsappCentral(textoWhatsapp({ id_pedido: pedido?.id_pedido })).then(href => {
      if (!href) return;
      whatsapp.href = href;
      whatsapp.classList.remove('hidden');
      whatsapp.classList.add('flex');
    });

    const puedeEnviar = () => Boolean(elegido) && (elegido.id !== 'otro' || detalle.value.trim().length > 0);

    motivos.forEach(motivo => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.className = 'w-full p-3.5 rounded-xl bg-brand-surfaceLight border border-brand-border text-left text-sm font-bold text-brand-dark flex items-center gap-3 transition-colors hover:border-brand-danger/50 aria-checked:border-brand-danger aria-checked:bg-red-50';
      btn.innerHTML = '<span class="text-lg" aria-hidden="true"></span><span class="flex-1"></span>';
      btn.firstElementChild.textContent = motivo.icono;
      btn.lastElementChild.textContent = motivo.texto;
      btn.addEventListener('click', () => {
        elegido = motivo;
        lista.querySelectorAll('[role="radio"]').forEach(b => b.setAttribute('aria-checked', String(b === btn)));
        cajaDetalle.classList.remove('hidden');
        detalle.placeholder = motivo.id === 'otro' ? 'Escribí qué pasó' : 'Si querés, sumá un detalle';
        enviar.disabled = !puedeEnviar();
        if (motivo.id === 'otro') detalle.focus();
      });
      lista.append(btn);
    });

    detalle.addEventListener('input', () => { enviar.disabled = !puedeEnviar(); });
    enviar.addEventListener('click', () => {
      if (!puedeEnviar()) return;
      cerrar({ motivo: elegido.texto, detalle: detalle.value.trim().slice(0, LARGO_MAX_MENSAJE) });
    });
    contenido.querySelector('[data-cancelar]').addEventListener('click', () => cerrar(null));
  }, { etiquetadaPor: 'tituloReclamo' }).then(valor => valor || null);
}

/** Guarda el reclamo y avisa. Devuelve el reclamo creado o null si falló */
export async function enviarReclamo(pedido, { motivo, detalle }) {
  try {
    const reclamo = await crearReclamo({ motivo, detalle, idPedido: pedido?.id_pedido ?? null });
    mostrarToast('Reclamo enviado. La central te va a responder por acá. Tocá para verlo.', {
      tipo: 'exito', icono: '🚩', duracionMs: 6000,
      alTocar: () => { window.location.href = new URL(`reclamos.html?reclamo=${reclamo.id_reclamo}`, urlTemplates()).href; }
    });
    return reclamo;
  } catch (err) {
    console.error('[Reclamos] No se pudo enviar:', err);
    mostrarToast(errorReclamo(err), { tipo: 'error', duracionMs: 6000 });
    return null;
  }
}

function urlTemplates() {
  return new URL('../templates/', import.meta.url);
}

/** Hoja + envío en un solo paso, para los botones "Reclamo" */
export async function iniciarReclamo(pedido) {
  const datos = await abrirHojaReclamo(pedido);
  if (!datos) return null;
  navigator.vibrate?.([100, 50, 100]);
  return enviarReclamo(pedido, datos);
}
