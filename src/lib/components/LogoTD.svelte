<script lang="ts">
  // Logo real de Todo Delivery (static/images/Logo_svg.svg) dentro de una baldosa blanca
  interface Props {
    /** Clases de tamaño y forma de la baldosa (ej. "w-10 h-10 rounded-[14px]") */
    class?: string;
    /** Sin baldosa: solo el logo */
    sinFondo?: boolean;
  }

  let { class: clase = 'w-10 h-10 rounded-[14px]', sinFondo = false }: Props = $props();
</script>

{#if sinFondo}
  <img src="/images/Logo_svg.svg" alt="Todo Delivery" class={`object-contain ${clase}`} draggable="false" />
{:else}
  <span
    class={`bg-white flex items-center justify-center shrink-0 border border-[#E4DDD4] shadow-[0_6px_18px_rgba(17,19,23,0.14)] overflow-hidden ${clase}`}
  >
    <img src="/images/Logo_svg.svg" alt="Todo Delivery" class="w-[78%] h-[78%] object-contain" draggable="false" />
  </span>
{/if}
