<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import type { User } from '@supabase/supabase-js';
  import LogoTD from './LogoTD.svelte';
  import { ShieldCheck, Phone, User as UserIcon, LogOut, Check, ShoppingBag, UserRound } from 'lucide-svelte';
  import { supabase } from '$lib/services/supabase';
  import { nombreVisible, registrarCliente, validarTelefono } from '$lib/services/sesion';

  interface Props {
    pendingUser: User | null;
    oauthError: string | null;
    onProfileCompleted: () => Promise<void> | void;
    onSignedOut: () => void;
  }

  let { pendingUser, oauthError, onProfileCompleted, onSignedOut }: Props = $props();

  let loadingGoogle = $state(false);
  let statusMsg = $state<string | null>(null);
  let isError = $state(false);

  let nombre = $state('');
  let telefono = $state('');
  let guardandoPerfil = $state(false);

  $effect(() => {
    if (oauthError) {
      statusMsg = `Google no completó el inicio de sesión: ${oauthError}`;
      isError = true;
    }
  });

  $effect(() => {
    if (pendingUser) {
      if (!nombre) nombre = nombreVisible(pendingUser);
      if (!telefono && pendingUser.phone) telefono = pendingUser.phone;
    }
  });

  async function handleGoogleLogin() {
    loadingGoogle = true;
    isError = false;
    statusMsg = 'Conectando con Google...';

    const redirectUrl =
      typeof window !== 'undefined'
        ? window.location.href.split('#')[0].split('?')[0]
        : undefined;

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl
      }
    });

    if (error) {
      console.error('Error iniciando OAuth con Google:', error);
      loadingGoogle = false;
      isError = true;
      statusMsg = 'No se pudo abrir el inicio de sesión con Google.';
    }
  }

  async function handleSaveProfile(e: SubmitEvent) {
    e.preventDefault();
    if (!pendingUser || guardandoPerfil) return;

    const limpioNombre = nombre.trim();
    const limpioTel = validarTelefono(telefono);

    if (!limpioNombre) {
      isError = true;
      statusMsg = 'Ingresá tu nombre completo.';
      return;
    }
    if (!limpioTel) {
      isError = true;
      statusMsg = 'Ingresá un teléfono válido (entre 8 y 15 dígitos, sin 0 ni 15).';
      return;
    }

    guardandoPerfil = true;
    isError = false;
    statusMsg = null;

    try {
      await registrarCliente(pendingUser, { nombre: limpioNombre, telefono: limpioTel });
      await onProfileCompleted();
    } catch (err) {
      console.error('Error al registrar cliente:', err);
      isError = true;
      statusMsg = 'No pudimos guardar tus datos. Intentá de nuevo.';
    } finally {
      guardandoPerfil = false;
    }
  }

  async function handleSwitchAccount() {
    await supabase.auth.signOut();
    nombre = '';
    telefono = '';
    statusMsg = null;
    isError = false;
    onSignedOut();
  }
</script>

<!-- Mismo diseño que el ingreso de la app actual (panel de marca + tarjeta de Google), con la paleta nueva -->
<div in:fade={{ duration: 220 }} class="min-h-[100dvh] flex flex-col lg:flex-row bg-[#EFECE7] text-[#111317]">
  <!-- PANEL DE MARCA -->
  <section
    aria-label="Información de Todo Delivery"
    class="relative overflow-hidden text-white bg-gradient-to-br from-[#CC4F1C] via-[#B33F11] to-[#9A330B] px-6 pt-7 pb-9 sm:px-10 lg:w-[46%] lg:min-h-[100dvh] lg:px-14 lg:py-12 flex flex-col justify-between"
  >
    <!-- Formas decorativas -->
    <div aria-hidden="true" class="absolute -right-24 -top-24 w-[340px] h-[340px] rounded-full border border-white/15"></div>
    <div aria-hidden="true" class="absolute -right-10 -top-10 w-[220px] h-[220px] rounded-full bg-white/[0.07]"></div>
    <div aria-hidden="true" class="absolute -left-20 -bottom-24 w-[300px] h-[300px] rounded-full bg-[#111317]/20 blur-2xl"></div>
    <div
      aria-hidden="true"
      class="hidden lg:block absolute right-12 bottom-28 w-28 h-20 opacity-35"
      style="background-image: radial-gradient(rgba(255,255,255,0.9) 1.4px, transparent 1.4px); background-size: 14px 14px;"
    ></div>

    <header class="relative z-10 flex items-center gap-3">
      <LogoTD class="w-11 h-11 rounded-[14px] !border-white/20 shadow-[0_8px_20px_rgba(17,19,23,0.22)]" />
      <span class="text-[21px] font-extrabold tracking-tight leading-none">TodoDelivery</span>
    </header>

    <div class="relative z-10 mt-6 lg:mt-0 space-y-5 lg:max-w-[460px]">
      <span class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/14 border border-white/25 text-[11px] font-extrabold uppercase tracking-[0.12em]">
        <span class="w-2 h-2 rounded-full bg-[#FFD2B8] shadow-[0_0_0_3px_rgba(255,210,184,0.25)]"></span>
        Todo cerca · Todo fácil
      </span>

      <h1 class="text-[27px] sm:text-[34px] lg:text-[46px] font-extrabold tracking-tight leading-[1.08]">
        Pedí en segundos, <span class="text-[#111317] lg:block">sin contraseñas.</span>
      </h1>

      <p class="hidden lg:block text-[15px] font-medium text-white/88 leading-relaxed">
        Conectá directo con cadetes en auto, moto o bicicleta en Pico Truncado. Con tu cuenta de Google ingresás al instante desde cualquier teléfono.
      </p>

      <ul class="hidden lg:block space-y-3 pt-1 text-[14px] font-semibold" role="list">
        <li class="flex items-center gap-3">
          <span class="w-6 h-6 rounded-full bg-white/18 border border-white/30 flex items-center justify-center shrink-0" aria-hidden="true">
              <Check class="w-3.5 h-3.5 text-white stroke-[3]" />
            </span>
          <span>Inicio inmediato en 1 solo clic</span>
        </li>
        <li class="flex items-center gap-3">
          <span class="w-6 h-6 rounded-full bg-white/18 border border-white/30 flex items-center justify-center shrink-0" aria-hidden="true">
              <Check class="w-3.5 h-3.5 text-white stroke-[3]" />
            </span>
          <span>Seguridad respaldada por Google</span>
        </li>
        <li class="flex items-center gap-3">
          <span class="w-6 h-6 rounded-full bg-white/18 border border-white/30 flex items-center justify-center shrink-0" aria-hidden="true">
              <Check class="w-3.5 h-3.5 text-white stroke-[3]" />
            </span>
          <span>Seguimiento de pedidos en tiempo real</span>
        </li>
      </ul>
    </div>

    <footer class="hidden lg:block relative z-10 text-[12px] font-medium text-white/65">
      © {new Date().getFullYear()} TodoDelivery. Todos los derechos reservados.
    </footer>
  </section>

  <!-- PANEL DE INGRESO -->
  <section
    aria-label="Ingreso con Google"
    class="flex-1 flex items-start lg:items-center justify-center px-4 sm:px-6 -mt-5 lg:mt-0 pb-10 lg:py-12 relative z-10"
  >
    <div class="w-full max-w-[440px] bg-white rounded-[30px] border border-[#DED8D0] shadow-[0_24px_60px_rgba(17,19,23,0.12)] px-6 py-8 sm:px-9 sm:py-10">
      {#if pendingUser}
        <div in:scale={{ start: 0.97, duration: 180 }} class="space-y-6">
          <header class="text-center space-y-2">
            <div class="mx-auto w-14 h-14 rounded-[18px] bg-[#FDF2EA] border border-[#F2CBB2] flex items-center justify-center" aria-hidden="true">
              <UserRound class="w-6 h-6 text-[#CC4F1C]" />
            </div>
            <span class="block text-[11px] font-extrabold uppercase tracking-[0.15em] text-[#9A330B] pt-1">Primer ingreso</span>
            <h2 class="text-[24px] font-extrabold tracking-tight text-[#111317]">Completá tu perfil</h2>
            <p class="text-[13.5px] font-medium text-[#4B4640] leading-relaxed">
              El cadete va a usar tu teléfono únicamente si necesita ubicarte al llegar.
            </p>
          </header>

          {#if statusMsg}
            <div
              role={isError ? 'alert' : 'status'}
              aria-live="polite"
              class={`rounded-2xl px-4 py-3 text-[13px] font-semibold border ${
                isError
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                  : 'bg-[#FDF2EA] border-[#EBB897] text-[#9A330B]'
              }`}
            >
              {statusMsg}
            </div>
          {/if}

          <form onsubmit={handleSaveProfile} class="space-y-4">
            <div>
              <label for="auth-nombre" class="block text-[12.5px] font-bold text-[#111317] mb-1.5">Nombre completo</label>
              <div class="relative">
                <UserIcon class="w-4 h-4 text-[#5E5851] absolute left-4 top-1/2 -translate-y-1/2" />
                <input id="auth-nombre" type="text" required maxlength="80" autocomplete="name" bind:value={nombre} placeholder="Tu nombre y apellido" class="w-full h-12 pl-11 pr-4 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14.5px] font-semibold text-[#111317] placeholder:text-[#5E5851]/70 focus:outline-none focus:border-[#CC4F1C] focus:bg-white transition-colors" />
              </div>
            </div>

            <div>
              <label for="auth-telefono" class="block text-[12.5px] font-bold text-[#111317] mb-1.5">Teléfono de contacto</label>
              <div class="relative">
                <Phone class="w-4 h-4 text-[#5E5851] absolute left-4 top-1/2 -translate-y-1/2" />
                <input id="auth-telefono" type="tel" required inputmode="tel" autocomplete="tel" bind:value={telefono} placeholder="Ej: 2974123456" class="w-full h-12 pl-11 pr-4 rounded-2xl bg-[#F7F4F0] border border-[#DCD5CC] text-[14.5px] font-semibold text-[#111317] placeholder:text-[#5E5851]/70 focus:outline-none focus:border-[#CC4F1C] focus:bg-white transition-colors font-mono" />
              </div>
              <p class="text-[11.5px] font-medium text-[#5E5851] mt-1.5">Con característica, sin 0 ni 15.</p>
            </div>

            <div class="pt-2 space-y-2.5">
              <button
                type="submit"
                disabled={guardandoPerfil}
                class="w-full h-12 rounded-full bg-gradient-to-r from-[#CC4F1C] to-[#B33F11] hover:from-[#B33F11] hover:to-[#9A330B] text-white text-[14px] font-bold shadow-[0_10px_24px_rgba(179,63,17,0.28)] transition-all cursor-pointer disabled:opacity-60"
              >
                {guardandoPerfil ? 'Guardando...' : 'Guardar y continuar'}
              </button>
              <button
                type="button"
                onclick={handleSwitchAccount}
                class="w-full h-11 rounded-full bg-[#F7F4F0] border border-[#DCD5CC] text-[#3D3833] hover:text-[#111317] hover:border-[#111317] text-[13px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <LogOut class="w-4 h-4" />
                Usar otra cuenta de Google
              </button>
            </div>
          </form>
        </div>
      {:else}
        <div class="space-y-6">
          <header class="text-center space-y-2">
            <div class="mx-auto w-14 h-14 rounded-[18px] bg-[#FDF2EA] border border-[#F2CBB2] flex items-center justify-center" aria-hidden="true">
              <ShoppingBag class="w-6 h-6 text-[#CC4F1C]" />
            </div>
            <h2 class="text-[25px] font-extrabold tracking-tight text-[#111317] pt-1">Comenzar a pedir</h2>
            <p class="text-[13.5px] font-medium text-[#4B4640] leading-relaxed">
              Elegí tu cuenta de Google para iniciar sesión o registrarte automáticamente.
            </p>
          </header>

          {#if statusMsg}
            <div
              role={isError ? 'alert' : 'status'}
              aria-live="polite"
              class={`rounded-2xl px-4 py-3 text-[13px] font-semibold border ${
                isError
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                  : 'bg-[#FDF2EA] border-[#EBB897] text-[#9A330B]'
              }`}
            >
              {statusMsg}
            </div>
          {/if}

          <button
            type="button"
            onclick={handleGoogleLogin}
            disabled={loadingGoogle}
            aria-label="Continuar con Google"
            class="w-full h-[52px] px-5 rounded-2xl bg-white border-[1.5px] border-[#DCD5CC] hover:border-[#CC4F1C] hover:bg-[#FFFCFA] text-[#111317] text-[14.5px] font-bold shadow-[0_4px_14px_rgba(17,19,23,0.06)] flex items-center justify-center gap-3 transition-colors cursor-pointer disabled:opacity-65 disabled:cursor-wait"
          >
            {#if loadingGoogle}
              <span class="w-5 h-5 rounded-full border-2 border-[#CC4F1C]/25 border-t-[#CC4F1C] animate-spin" aria-hidden="true"></span>
            {:else}
              <svg class="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
            {/if}
            <span>{loadingGoogle ? 'Abriendo Google...' : 'Continuar con Google'}</span>
          </button>

          <div class="rounded-2xl bg-[#F7F4F0] border border-[#E4DDD4] p-4 flex items-start gap-3">
            <ShieldCheck class="w-5 h-5 text-[#16A34A] shrink-0 mt-0.5" />
            <p class="text-[12.5px] font-medium text-[#433A34] leading-relaxed">
              <strong class="font-bold text-[#111317]">Sin contraseñas.</strong> Tu cuenta se sincroniza automáticamente con tu correo y tus datos viajan cifrados.
            </p>
          </div>

          <p class="text-center text-[11.5px] font-medium text-[#5E5851] leading-relaxed">
            Al continuar, aceptás los <span class="font-bold text-[#B33F11]">Términos de servicio</span> y la
            <span class="font-bold text-[#B33F11]">Política de privacidad</span> de TodoDelivery.
          </p>
        </div>
      {/if}

      <!-- Barra de colores de la marca (como la de la app actual) -->
      <div class="mt-7 grid grid-cols-4 gap-2" aria-hidden="true">
        <span class="h-[3px] rounded-full bg-[#CC4F1C]"></span>
        <span class="h-[3px] rounded-full bg-[#F5925B]"></span>
        <span class="h-[3px] rounded-full bg-[#9A330B]"></span>
        <span class="h-[3px] rounded-full bg-[#111317]"></span>
      </div>
    </div>
  </section>
</div>
