<script lang="ts">
  import { untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import { ArrowRight, Bike, Car, Sparkles } from 'lucide-svelte';
  import type { PedidoRow, PreferenciaVehiculo } from '$lib/services/supabase';
  import { ESTADOS_BUSQUEDA } from '$lib/services/busqueda';
  import { estadoUI } from '$lib/services/sesion';

  export interface LaunchPoint {
    x: number;
    y: number;
    nonce: number;
  }

  interface Props {
    visible: boolean;
    launchPoint: LaunchPoint | null;
    activeOrders: PedidoRow[];
    onOpen: (idPedido?: number) => void;
  }

  let { visible, launchPoint, activeOrders, onOpen }: Props = $props();

  let phase = $state<'idle' | 'flying' | 'morphing' | 'ready'>('idle');
  let dropletTransform = $state('translate3d(-100px, -100px, 0) scale(1)');
  let dropletOpacity = $state(0);
  let trailTransform = $state('translate3d(-100px, -100px, 0) scale(0.7)');
  let trailOpacity = $state(0);

  let lastAnimatedNonce: number | null = null;

  const primaryOrder = $derived(activeOrders[0] ?? null);
  const count = $derived(activeOrders.length);
  const primaryVehicle = $derived<PreferenciaVehiculo>(
    (primaryOrder?.preferencia_vehiculo as PreferenciaVehiculo) || 'cercano'
  );
  const subtitleText = $derived.by(() => {
    if (!primaryOrder) return '';
    if (count > 1) {
      const enBusqueda = activeOrders.filter((p) => ESTADOS_BUSQUEDA.includes(p.estado_pedido)).length;
      return enBusqueda > 0
        ? `${count} en curso · ${enBusqueda} buscando`
        : `${count} envíos en curso`;
    }
    return `#${primaryOrder.id_pedido} · ${estadoUI(primaryOrder).texto}`;
  });

  $effect(() => {
    const isVisible = visible;
    const lp = launchPoint;

    if (!isVisible) {
      phase = 'idle';
      dropletOpacity = 0;
      trailOpacity = 0;
      return;
    }

    if (lp && lp.nonce !== lastAnimatedNonce) {
      lastAnimatedNonce = lp.nonce;
      phase = 'flying';

      const startX = lp.x;
      const startY = lp.y;
      const targetX = window.innerWidth - 52;
      const targetY = window.innerHeight - 52;

      const controlX = startX + (targetX - startX) * 0.42;
      const controlY = Math.max(48, Math.min(startY, targetY) - 145);

      const duration = 1250;
      let startTime: number | null = null;
      let rafId = 0;
      let morphTimer: ReturnType<typeof setTimeout> | null = null;

      function sampleBezier(t: number) {
        const inv = 1 - t;
        const x = inv * inv * startX + 2 * inv * t * controlX + t * t * targetX;
        const y = inv * inv * startY + 2 * inv * t * controlY + t * t * targetY;
        const dx = 2 * inv * (controlX - startX) + 2 * t * (targetX - controlX);
        const dy = 2 * inv * (controlY - startY) + 2 * t * (targetY - controlY);
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        return { x, y, angle };
      }

      function step(now: number) {
        if (startTime === null) startTime = now;
        const rawT = Math.min(1, (now - startTime) / duration);
        const t = rawT < 0.5 ? 2 * rawT * rawT * 0.9 + rawT * 0.1 : 1 - Math.pow(1 - rawT, 2.15);

        const pos = sampleBezier(t);
        const speedStretch = Math.sin(rawT * Math.PI);
        const sx = 1 + speedStretch * 0.28;
        const sy = 1 - speedStretch * 0.16;

        dropletOpacity = rawT < 0.08 ? rawT / 0.08 : 1;
        dropletTransform = `translate3d(${pos.x - 14}px, ${pos.y - 14}px, 0) rotate(${pos.angle}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;

        const trailT = Math.max(0, t - 0.075);
        const trailPos = sampleBezier(trailT);
        trailOpacity = rawT > 0.05 && rawT < 0.96 ? 0.42 * (1 - rawT * 0.35) : 0;
        trailTransform = `translate3d(${trailPos.x - 10}px, ${trailPos.y - 10}px, 0) scale(${(0.75 + speedStretch * 0.15).toFixed(3)})`;

        if (rawT < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          dropletOpacity = 0;
          trailOpacity = 0;
          phase = 'morphing';
          morphTimer = setTimeout(() => {
            if (untrack(() => phase) === 'morphing') {
              phase = 'ready';
            }
          }, 1280);
        }
      }

      rafId = requestAnimationFrame(step);

      return () => {
        cancelAnimationFrame(rafId);
        if (morphTimer) clearTimeout(morphTimer);
      };
    }

    if (untrack(() => phase) === 'idle') {
      phase = 'ready';
    }
  });
</script>

{#if visible && phase === 'flying'}
  <div
    aria-hidden="true"
    style={`transform: ${trailTransform}; opacity: ${trailOpacity};`}
    class="fixed top-0 left-0 z-50 w-5 h-5 rounded-full bg-[#F5925B] blur-[3px] pointer-events-none will-change-transform"
  ></div>
  <div
    aria-hidden="true"
    style={`transform: ${dropletTransform}; opacity: ${dropletOpacity};`}
    class="fixed top-0 left-0 z-50 w-7 h-7 rounded-full bg-gradient-to-br from-[#F5925B] via-[#CC4F1C] to-[#9A330B] shadow-[0_6px_22px_rgba(204,79,28,0.58)] ring-2 ring-white/50 pointer-events-none will-change-transform"
  ></div>
{/if}

{#if visible && (phase === 'morphing' || phase === 'ready') && primaryOrder}
  <div class="fixed bottom-6 right-6 z-50 flex items-center justify-end pointer-events-none">
    {#if phase === 'morphing'}
      <span
        aria-hidden="true"
        class="absolute right-2 w-11 h-11 rounded-full bg-[#CC4F1C]/45 pointer-events-none animate-fab-ring"
      ></span>
    {/if}

    <button
      type="button"
      in:fly={{ y: phase === 'ready' ? 18 : 0, duration: phase === 'ready' ? 220 : 0 }}
      out:fly={{ y: 18, duration: 180 }}
      onclick={() => onOpen(primaryOrder.id_pedido)}
      class={`pointer-events-auto relative flex items-center gap-3 pl-2.5 pr-4 py-2.5 rounded-full bg-[#111317] text-white border border-[#F5925B]/45 shadow-[0_16px_38px_rgba(17,19,23,0.38)] hover:bg-[#1B1E24] hover:border-[#F5925B] hover:-translate-y-0.5 active:scale-[0.98] transition-colors cursor-pointer group overflow-hidden whitespace-nowrap ${
        phase === 'morphing' ? 'animate-fab-morph' : ''
      }`}
    >
      <span class="relative w-10 h-10 rounded-full bg-gradient-to-br from-[#CC4F1C] to-[#B33F11] text-white flex items-center justify-center shrink-0 shadow-sm">
        {#if primaryVehicle === 'cercano'}
          <Sparkles class="w-4 h-4" />
        {:else if primaryVehicle === 'auto'}
          <Car class="w-4 h-4" />
        {:else if primaryVehicle === 'moto'}
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="w-4 h-4"
          >
            <circle cx="5.5" cy="17.5" r="3" />
            <circle cx="18.5" cy="17.5" r="3" />
            <path d="M15 6h3l2 5-3 3h-5l-2-4H6" />
            <path d="M12 14l2-4" />
          </svg>
        {:else}
          <Bike class="w-4 h-4" />
        {/if}

        {#if count > 1}
          <span class="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-white text-[#111317] text-[10.5px] font-extrabold ring-2 ring-[#111317] flex items-center justify-center">
            {count}
          </span>
        {:else}
          <span class="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#F5925B] ring-2 ring-[#111317] animate-pulse"></span>
        {/if}
      </span>

      <span class={`text-left pr-1 ${phase === 'morphing' ? 'animate-fab-content' : ''}`}>
        <span class="block text-[13px] font-extrabold leading-tight text-white">
          {count > 1 ? 'Pedidos activos' : 'Ver pedido'}
        </span>
        <span class="block text-[11px] font-semibold text-[#FBB086] tabular-nums leading-tight mt-0.5">
          {subtitleText}
        </span>
      </span>

      <span
        class={`w-7 h-7 rounded-full bg-white/12 group-hover:bg-[#CC4F1C] group-hover:translate-x-0.5 transition-all flex items-center justify-center shrink-0 ${
          phase === 'morphing' ? 'animate-fab-content' : ''
        }`}
      >
        <ArrowRight class="w-3.5 h-3.5" />
      </span>
    </button>
  </div>
{/if}
