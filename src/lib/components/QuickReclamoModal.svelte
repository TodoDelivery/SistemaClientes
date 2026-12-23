<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import {
    Banknote,
    Bike,
    Flag,
    MessageCircle,
    MessageSquareText,
    Package,
    PackageX,
    Smartphone,
    X
  } from 'lucide-svelte';
  import type { PedidoRow } from '$lib/services/supabase';
  import {
    LARGO_MAX_RECLAMO,
    MOTIVOS_RECLAMO,
    crearReclamo,
    enlaceWhatsappCentral,
    errorReclamo,
    textoWhatsapp,
    type MotivoReclamo
  } from '$lib/services/reclamos';

  interface Props {
    open: boolean;
    pedido?: PedidoRow | null;
    onClose: () => void;
    onCreated: (idReclamo: number) => void;
    onToast?: (msg: string) => void;
  }

  let { open, pedido = null, onClose, onCreated, onToast }: Props = $props();

  let elegido = $state<MotivoReclamo | null>(null);
  let detalle = $state('');
  let enviando = $state(false);
  let errorMsg = $state<string | null>(null);
  let whatsappHref = $state<string | null>(null);

  const motivosFiltrados = $derived(
    MOTIVOS_RECLAMO.filter((m) => (pedido ? !m.sinPedido : !m.conPedido))
  );

  const puedeEnviar = $derived(
    Boolean(elegido) && (elegido?.id !== 'otro' || detalle.trim().length > 0) && !enviando
  );

  $effect(() => {
    if (open) {
      elegido = null;
      detalle = '';
      errorMsg = null;
      whatsappHref = null;
      void enlaceWhatsappCentral(textoWhatsapp({ id_pedido: pedido?.id_pedido ?? null })).then(
        (href) => {
          whatsappHref = href;
        }
      );
    }
  });

  async function handleSubmit() {
    if (!elegido || !puedeEnviar) return;
    enviando = true;
    errorMsg = null;

    try {
      const res = await crearReclamo({
        motivo: elegido.texto,
        detalle: detalle.trim().slice(0, LARGO_MAX_RECLAMO),
        idPedido: pedido?.id_pedido ?? null
      });
      navigator.vibrate?.([100, 50, 100]);
      onToast?.('Reclamo enviado. La central te responderá en tu Perfil.');
      onCreated(res.id_reclamo);
    } catch (err) {
      errorMsg = errorReclamo(err);
    } finally {
      enviando = false;
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    transition:fade={{ duration: 150 }}
    onclick={onClose}
    class="fixed inset-0 z-50 bg-[#111317]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
  >
    <div
      transition:scale={{ start: 0.96, duration: 180 }}
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-labelledby="reclamo-modal-title"
      class="w-full sm:max-w-[480px] max-h-[90dvh] overflow-y-auto bg-white rounded-t-[32px] sm:rounded-[32px] p-6 border border-[#D8D1C8] shadow-2xl space-y-4"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-start gap-3">
          <span class="w-11 h-11 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] flex items-center justify-center shrink-0">
            <Flag class="w-5 h-5" />
          </span>
          <div>
            <h2 id="reclamo-modal-title" class="text-[19px] font-extrabold text-[#111317] leading-tight">
              {pedido ? '¿Qué pasó con tu pedido?' : 'Nuevo reclamo'}
            </h2>
            <p class="text-[12.5px] font-medium text-[#4B4640] mt-0.5">
              {pedido
                ? `Pedido #${pedido.id_pedido} · Elegí el motivo del reclamo`
                : 'Elegí el tema. Si es sobre un envío puntual, reclamá desde ese pedido.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onclick={onClose}
          class="w-8 h-8 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] flex items-center justify-center text-[#111317] hover:bg-[#111317] hover:text-white transition-colors cursor-pointer shrink-0"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="grid gap-2" role="radiogroup" aria-labelledby="reclamo-modal-title">
        {#each motivosFiltrados as motivo (motivo.id)}
          {@const activo = elegido?.id === motivo.id}
          <button
            type="button"
            role="radio"
            aria-checked={activo}
            onclick={() => (elegido = motivo)}
            class={`w-full p-3.5 rounded-2xl border text-left text-[13.5px] font-bold flex items-center gap-3 transition-colors cursor-pointer ${
              activo
                ? 'bg-[#FEF2F2] border-[#DC2626] text-[#111317]'
                : 'bg-[#F7F4F0] border-[#DCD5CC] text-[#111317] hover:border-[#CC4F1C]/60'
            }`}
          >
            <span class="w-9 h-9 rounded-xl bg-white border border-[#E4DDD4] text-[#CC4F1C] flex items-center justify-center shrink-0" aria-hidden="true">
              {#if motivo.id === 'no_llego'}
                <PackageX class="w-4 h-4" />
              {:else if motivo.id === 'incompleto'}
                <Package class="w-4 h-4" />
              {:else if motivo.id === 'cadete'}
                <Bike class="w-4 h-4" />
              {:else if motivo.id === 'cobro'}
                <Banknote class="w-4 h-4" />
              {:else if motivo.id === 'cuenta'}
                <Smartphone class="w-4 h-4" />
              {:else}
                <MessageSquareText class="w-4 h-4" />
              {/if}
            </span>
            <span class="flex-1">{motivo.texto}</span>
          </button>
        {/each}
      </div>

      {#if elegido}
        <div>
          <label for="detalle-reclamo" class="block text-[13px] font-bold text-[#111317] mb-1.5">
            Contanos qué pasó {elegido.id === 'otro' ? '(obligatorio)' : '(opcional)'}
          </label>
          <textarea
            id="detalle-reclamo"
            rows="3"
            maxlength={LARGO_MAX_RECLAMO}
            bind:value={detalle}
            placeholder={elegido.id === 'otro' ? 'Escribí qué pasó...' : 'Si querés, sumá un detalle...'}
            class="w-full px-4 py-3 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14px] text-[#111317] placeholder:text-[#5E5851]/75 focus:outline-none focus:border-[#CC4F1C] focus:bg-white transition-colors resize-none"
          ></textarea>
        </div>
      {/if}

      {#if errorMsg}
        <p role="alert" class="text-[12.5px] font-bold text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-3.5 py-2.5">
          {errorMsg}
        </p>
      {/if}

      <div class="grid gap-2 pt-1">
        <button
          type="button"
          disabled={!puedeEnviar}
          onclick={handleSubmit}
          class="h-12 rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white font-extrabold text-[14px] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          {enviando ? 'Enviando...' : 'Enviar reclamo'}
        </button>

        {#if whatsappHref}
          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener"
            class="h-11 rounded-full bg-white border border-[#DCD5CC] hover:border-[#16A34A] text-[#111317] font-bold text-[13px] flex items-center justify-center gap-2 transition-colors"
          >
            <MessageCircle class="w-4 h-4 text-[#16A34A]" />
            Prefiero hablar por WhatsApp con la central
          </a>
        {/if}

        <button
          type="button"
          onclick={onClose}
          class="h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#3D3833] font-bold text-[13px] hover:text-[#111317] transition-colors cursor-pointer"
        >
          Volver
        </button>
      </div>

      <p class="text-[11.5px] font-medium text-[#5E5851] text-center">
        La central te responde en tu Perfil y te avisamos con una notificación.
      </p>
    </div>
  </div>
{/if}
