# Reglas de este repo

App de clientes en **SvelteKit 2 + Svelte 5 + Tailwind 4** (sitio estático compilado; ver `README.md`).

- **Tailwind se compila al hacer el build** (`@tailwindcss/vite`): no hay CSS generado para commitear. Escribir las
  clases completas (nunca `'bg-' + color`), porque la compilación solo ve las clases escritas enteras.
- **Antes de cada commit:** `npm run verificar` (svelte-check + build).
- **Servidor local:** `npm run dev` (en el sistema se usa el puerto 5540, entrada `clientes-svelte` de `.claude/launch.json`).
- **Publicar:** Netlify compila con `npm run build` y publica `build/`. La publicación automática está bloqueada:
  después del push hay que publicar el deploy a mano.
- `supabase/` tiene las migraciones de la base **de las tres apps** y las Edge Functions; no es parte del sitio.

Más reglas del sistema en `../CLAUDE.md`.
