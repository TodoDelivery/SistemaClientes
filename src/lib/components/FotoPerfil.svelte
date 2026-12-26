<script lang="ts">
  // Foto sobre las iniciales. El contenedor debe ser `relative`; sin foto, o si no carga, quedan las iniciales.
  let { src = '' }: { src?: string } = $props();
  let fallo = $state('');
</script>

{#if src && fallo !== src}
  <img
    {src}
    alt=""
    referrerpolicy="no-referrer"
    onerror={() => (fallo = src)}
    class="absolute inset-0 w-full h-full object-cover rounded-[inherit]"
  />
{/if}
