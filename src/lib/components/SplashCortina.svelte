<script lang="ts">
  // Cortina de carga de la UI vieja (molino eólico de Pico Truncado) con la paleta nueva.
  // Se muestra al abrir la app y se levanta hacia arriba cuando `levantar` pasa a true.
  interface Props {
    levantar: boolean;
    onLevantada?: () => void;
  }

  let { levantar, onLevantada }: Props = $props();
</script>

<div
  class="td-cortina"
  class:levantada={levantar}
  role="status"
  aria-live="polite"
  aria-label="Cargando Todo Delivery"
  ontransitionend={(e) => {
    if (e.target === e.currentTarget && levantar) onLevantada?.();
  }}
>
  <div class="td-cortina__marca">
    <svg class="td-cortina__escena" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- rachas de viento -->
      <g stroke="#F9DFCE" stroke-width="2.5" stroke-linecap="round" fill="none">
        <path class="racha" d="M18 40 L42 40" />
        <path class="racha racha2" d="M14 52 L36 52" />
      </g>

      <!-- estepa patagónica -->
      <path
        class="loma"
        d="M0 130 C 40 108, 80 122, 100 116 C 130 108, 160 122, 200 112 L200 150 L0 150 Z"
        fill="#FDF5F0"
      />

      <!-- molino: torre + buje -->
      <line x1="100" y1="116" x2="100" y2="46" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" />

      <g class="rotor">
        <g class="pala pala1"><path d="M100 46 L96 10 C 100 6, 104 6, 100 12 Z" fill="#FFFFFF" /></g>
        <g class="pala pala2"><path d="M100 46 L128 62 C 132 58, 130 54, 124 58 Z" fill="#FFFFFF" /></g>
        <g class="pala pala3"><path d="M100 46 L72 62 C 68 58, 70 54, 76 58 Z" fill="#FFFFFF" /></g>
        <circle cx="100" cy="46" r="5" fill="#111317" stroke="#FFFFFF" stroke-width="2.5" />
      </g>
    </svg>

    <div class="td-cortina__logo">
      <img src="/images/Logo_svg.svg" alt="" draggable="false" />
    </div>
    <div class="td-cortina__nombre">Todo<span>Delivery</span></div>
    <div class="td-cortina__lugar">Pico Truncado, Santa Cruz</div>
    <div class="td-cortina__lema">Hecha en la tierra donde el viento patagónico nunca se detiene.</div>
  </div>
</div>

<style>
  .td-cortina {
    position: fixed;
    inset: 0;
    z-index: 999;
    display: flex;
    align-items: center;
    justify-content: center;
    background:
      radial-gradient(120% 80% at 85% 0%, rgba(245, 146, 91, 0.35), transparent 60%),
      linear-gradient(160deg, #cc4f1c 0%, #b33f11 55%, #9a330b 100%);
    transform: translateY(0);
    transition: transform 0.65s cubic-bezier(0.65, 0, 0.35, 1);
    will-change: transform;
  }
  .td-cortina.levantada {
    transform: translateY(-100%);
    pointer-events: none;
  }

  .td-cortina__marca {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0 24px;
  }
  .td-cortina__escena {
    width: 180px;
    height: 150px;
    overflow: visible;
  }

  .loma {
    opacity: 0;
    animation: aparecer 0.5s ease-out 0.05s forwards;
  }
  .pala {
    opacity: 0;
  }
  .pala1 {
    transform: translate(0, -38px);
    animation: armar 0.45s cubic-bezier(0.2, 0.8, 0.2, 1) 0.35s forwards;
  }
  .pala2 {
    transform: translate(34px, 26px);
    animation: armar 0.45s cubic-bezier(0.2, 0.8, 0.2, 1) 0.45s forwards;
  }
  .pala3 {
    transform: translate(-34px, 26px);
    animation: armar 0.45s cubic-bezier(0.2, 0.8, 0.2, 1) 0.55s forwards;
  }
  .rotor {
    transform-origin: 100px 46px;
    animation: girar 2.2s linear 1s infinite;
  }
  .racha {
    opacity: 0;
    animation: rafaga 2.4s ease-in-out 0.9s infinite;
  }
  .racha2 {
    animation-delay: 1.4s;
  }

  .td-cortina__logo {
    margin-top: 10px;
    width: 52px;
    height: 52px;
    border-radius: 16px;
    background: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 10px 26px rgba(17, 19, 23, 0.28);
    opacity: 0;
    transform: translateY(8px) scale(0.9);
    animation: subir 0.45s cubic-bezier(0.2, 0.8, 0.2, 1) 0.85s forwards;
  }
  .td-cortina__logo img {
    width: 78%;
    height: 78%;
    object-fit: contain;
  }
  .td-cortina__nombre {
    margin-top: 12px;
    font-size: 26px;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #ffffff;
    opacity: 0;
    transform: translateY(8px);
    animation: subir 0.4s cubic-bezier(0.2, 0.8, 0.2, 1) 0.95s forwards;
  }
  .td-cortina__nombre span {
    color: #111317;
  }
  .td-cortina__lugar {
    margin-top: 6px;
    font-size: 14px;
    font-weight: 700;
    color: #ffffff;
    opacity: 0;
    transform: translateY(8px);
    animation: subir 0.4s cubic-bezier(0.2, 0.8, 0.2, 1) 1.08s forwards;
  }
  .td-cortina__lema {
    margin-top: 4px;
    max-width: 230px;
    text-align: center;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.4;
    color: #f9dfce;
    opacity: 0;
    transform: translateY(8px);
    animation: subir 0.4s cubic-bezier(0.2, 0.8, 0.2, 1) 1.2s forwards;
  }

  @keyframes aparecer {
    to {
      opacity: 1;
    }
  }
  @keyframes armar {
    to {
      opacity: 1;
      transform: translate(0, 0);
    }
  }
  @keyframes girar {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes rafaga {
    0%,
    100% {
      opacity: 0;
    }
    50% {
      opacity: 0.6;
    }
  }
  @keyframes subir {
    to {
      opacity: 1;
      transform: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .td-cortina {
      transition: none;
    }
    .loma,
    .pala,
    .td-cortina__logo,
    .td-cortina__nombre,
    .td-cortina__lugar,
    .td-cortina__lema {
      animation: none !important;
      opacity: 1 !important;
      transform: none !important;
    }
    .rotor,
    .racha {
      animation: none !important;
    }
  }
</style>
