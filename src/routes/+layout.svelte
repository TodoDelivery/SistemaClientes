<script lang="ts">
  import '../app.css';
  import { onMount, type Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  onMount(() => {
    const bloquearPellizco = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && target.closest('.maplibregl-map, .leaflet-container')) {
        return;
      }
      e.preventDefault();
    };

    document.addEventListener('gesturestart', bloquearPellizco, { passive: false });
    document.addEventListener('gesturechange', bloquearPellizco, { passive: false });
    document.addEventListener('gestureend', bloquearPellizco, { passive: false });

    return () => {
      document.removeEventListener('gesturestart', bloquearPellizco);
      document.removeEventListener('gesturechange', bloquearPellizco);
      document.removeEventListener('gestureend', bloquearPellizco);
    };
  });
</script>

{@render children()}
