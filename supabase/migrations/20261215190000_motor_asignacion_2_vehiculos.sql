-- =========================================================================
-- MOTOR DE ASIGNACIÓN 2.0: ELECCIÓN DE VEHÍCULO Y RECARGOS POR VEHÍCULO
-- =========================================================================
-- Reglas:
--   1. Cadetes.tipo_vehiculo normalizado ('auto' | 'moto' | 'bicicleta'), sincronizado con vehiculo_cad.
--   2. Tabla public."Recargos_vehiculos": un recargo fijo en ARS por tipo de vehículo. Todos la leen
--      (clientes, cadetes y dashboard) y solo la central (es_admin()) la edita. Está en supabase_realtime
--      para que un cambio del Dashboard-Admin llegue al instante a las 3 apps.
--   3. Pedidos: preferencia_vehiculo ('cercano' por defecto | 'auto' | 'moto' | 'bicicleta'),
--      vehiculo_asignado, coste_base (sin recargo de vehículo) y recargo_vehiculo.
--      coste_pedido = coste_base + recargo_vehiculo (es lo que paga el cliente y sobre lo que gana el cadete).
--   4. Al crear un pedido (BEFORE INSERT) el servidor calcula coste_base (bajada + km Haversine + nocturno,
--      igual que la app de clientes) y, si eligió un vehículo, congela su recargo. Si eligió un vehículo y no
--      hay ningún cadete conectado con ese vehículo, rechaza el alta.
--   5. "El más cercano": el recargo se fija al OFRECER el pedido (vehículo del cadete al que se le ofrece),
--      así la oferta, el push "Ganás $..." y el viaje muestran el monto real. Si la oferta vence o se rechaza
--      y el pedido vuelve a 'pendiente', se vuelve a coste_base.
--   6. Un cambio de recargo en el dashboard aplica a pedidos NUEVOS (y ofertas nuevas de "El más cercano");
--      no cambia el precio de pedidos que el cliente ya confirmó con otro recargo.
--   7. Si pidió un vehículo y se desconecta el último cadete con ese vehículo, se cancela con motivo claro.

-- -------------------------------------------------------------------------
-- 1. NORMALIZACIÓN DE VEHÍCULO EN "Cadetes"
-- -------------------------------------------------------------------------
create or replace function asignador.normalizar_vehiculo(p_texto text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(p_texto, '') ~* '(auto|camioneta|utilitario|furg|pick ?up)' then 'auto'
    when coalesce(p_texto, '') ~* '(bici|bicicleta)' then 'bicicleta'
    else 'moto'
  end;
$$;

alter table public."Cadetes"
  add column if not exists tipo_vehiculo text;

update public."Cadetes"
set tipo_vehiculo = asignador.normalizar_vehiculo(vehiculo_cad)
where tipo_vehiculo is null or tipo_vehiculo not in ('auto', 'moto', 'bicicleta');

alter table public."Cadetes"
  alter column tipo_vehiculo set default 'moto',
  alter column tipo_vehiculo set not null;

alter table public."Cadetes"
  drop constraint if exists cadetes_tipo_vehiculo_check,
  add constraint cadetes_tipo_vehiculo_check
    check (tipo_vehiculo in ('auto', 'moto', 'bicicleta'));

create index if not exists cadetes_tipo_vehiculo_estado_idx
  on public."Cadetes" (tipo_vehiculo, estado_cad);

-- Mantiene tipo_vehiculo sincronizado cuando Dashboard-Admin edita vehiculo_cad
create or replace function public.cadetes_sincronizar_tipo_vehiculo()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.tipo_vehiculo is null or (new.vehiculo_cad is not null and new.tipo_vehiculo = 'moto') then
      new.tipo_vehiculo := asignador.normalizar_vehiculo(new.vehiculo_cad);
    end if;
  elsif new.vehiculo_cad is distinct from old.vehiculo_cad
        and new.tipo_vehiculo is not distinct from old.tipo_vehiculo then
    new.tipo_vehiculo := asignador.normalizar_vehiculo(new.vehiculo_cad);
  end if;
  return new;
end;
$$;
revoke all on function public.cadetes_sincronizar_tipo_vehiculo() from public, anon, authenticated;

drop trigger if exists cadetes_sincronizar_tipo_vehiculo on public."Cadetes";
create trigger cadetes_sincronizar_tipo_vehiculo
before insert or update of vehiculo_cad, tipo_vehiculo on public."Cadetes"
for each row execute function public.cadetes_sincronizar_tipo_vehiculo();

-- -------------------------------------------------------------------------
-- 2. TABLA "Recargos_vehiculos"
-- -------------------------------------------------------------------------
create table if not exists public."Recargos_vehiculos" (
  tipo_vehiculo  text primary key
                 constraint recargos_vehiculos_tipo_check check (tipo_vehiculo in ('auto', 'moto', 'bicicleta')),
  nombre_visible text not null,
  recargo        numeric(12, 2) not null default 0
                 constraint recargos_vehiculos_recargo_check check (recargo >= 0),
  actualizado_en timestamptz not null default now()
);

comment on table public."Recargos_vehiculos" is
  'Recargo fijo en ARS que se suma al envío según el vehículo que lo hace. Lo edita la central desde Dashboard-Admin.';

insert into public."Recargos_vehiculos" (tipo_vehiculo, nombre_visible, recargo)
values ('auto', 'Auto', 0), ('moto', 'Moto', 0), ('bicicleta', 'Bicicleta', 0)
on conflict (tipo_vehiculo) do nothing;

alter table public."Recargos_vehiculos" enable row level security;

revoke all on table public."Recargos_vehiculos" from anon, authenticated;
grant select on table public."Recargos_vehiculos" to anon, authenticated;
grant update on table public."Recargos_vehiculos" to authenticated;

drop policy if exists "Recargos visibles para todos" on public."Recargos_vehiculos";
create policy "Recargos visibles para todos"
on public."Recargos_vehiculos"
for select
to anon, authenticated
using (true);

drop policy if exists "Solo la central edita recargos" on public."Recargos_vehiculos";
create policy "Solo la central edita recargos"
on public."Recargos_vehiculos"
for update
to authenticated
using ((select public.es_admin()))
with check ((select public.es_admin()));

create or replace function public.recargos_vehiculos_marcar_actualizado()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.actualizado_en := now();
  return new;
end;
$$;
revoke all on function public.recargos_vehiculos_marcar_actualizado() from public, anon, authenticated;

drop trigger if exists recargos_vehiculos_marcar_actualizado on public."Recargos_vehiculos";
create trigger recargos_vehiculos_marcar_actualizado
before update on public."Recargos_vehiculos"
for each row execute function public.recargos_vehiculos_marcar_actualizado();

-- Realtime: el dashboard, la app de clientes y la de cadetes escuchan los cambios
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'Recargos_vehiculos'
  ) then
    alter publication supabase_realtime add table public."Recargos_vehiculos";
  end if;
end;
$$;

-- Helper interno de recargo según tipo de vehículo
create or replace function asignador.recargo_vehiculo(p_tipo text)
returns double precision
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select r.recargo::double precision from public."Recargos_vehiculos" r where r.tipo_vehiculo = p_tipo),
    0
  );
$$;

-- -------------------------------------------------------------------------
-- 3. PREFERENCIA DE VEHÍCULO, COSTE BASE Y RECARGO EN "Pedidos"
-- -------------------------------------------------------------------------
alter table public."Pedidos"
  add column if not exists preferencia_vehiculo text not null default 'cercano',
  add column if not exists vehiculo_asignado    text,
  add column if not exists coste_base           double precision,
  add column if not exists recargo_vehiculo     double precision not null default 0;

alter table public."Pedidos"
  drop constraint if exists pedidos_preferencia_vehiculo_check,
  add constraint pedidos_preferencia_vehiculo_check
    check (preferencia_vehiculo in ('cercano', 'auto', 'moto', 'bicicleta'));

alter table public."Pedidos"
  drop constraint if exists pedidos_vehiculo_asignado_check,
  add constraint pedidos_vehiculo_asignado_check
    check (vehiculo_asignado is null or vehiculo_asignado in ('auto', 'moto', 'bicicleta'));

alter table public."Pedidos"
  drop constraint if exists pedidos_recargo_vehiculo_check,
  add constraint pedidos_recargo_vehiculo_check check (recargo_vehiculo >= 0);

-- Pedidos anteriores: su coste ya era el coste base (no existían recargos por vehículo)
update public."Pedidos" set coste_base = coste_pedido where coste_base is null;

-- -------------------------------------------------------------------------
-- 4. RPC PARA LA UI: QUÉ VEHÍCULOS TIENEN CADETES CONECTADOS AHORA
-- -------------------------------------------------------------------------
create or replace function public.cadetes_conectados_por_vehiculo()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_auto int := 0;
  v_moto int := 0;
  v_bici int := 0;
begin
  if (select auth.uid()) is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  select
    count(*) filter (where c.tipo_vehiculo = 'auto'),
    count(*) filter (where c.tipo_vehiculo = 'moto'),
    count(*) filter (where c.tipo_vehiculo = 'bicicleta')
  into v_auto, v_moto, v_bici
  from public."Cadetes" c
  join public.cadetes_senal s on s.id_cad = c.id_cad
  where s.ultima_senal > now() - interval '75 seconds'
    and c.estado_cad in ('disponible', 'en_confirmacion', 'ocupado');

  return jsonb_build_object(
    'auto', coalesce(v_auto, 0),
    'moto', coalesce(v_moto, 0),
    'bicicleta', coalesce(v_bici, 0),
    'total', coalesce(v_auto, 0) + coalesce(v_moto, 0) + coalesce(v_bici, 0)
  );
end;
$$;
revoke all on function public.cadetes_conectados_por_vehiculo() from public, anon;
grant execute on function public.cadetes_conectados_por_vehiculo() to authenticated;

-- -------------------------------------------------------------------------
-- 5. VALIDACIÓN Y CÁLCULO DE TARIFA EN SERVIDOR AL CREAR EL PEDIDO
-- -------------------------------------------------------------------------
create or replace function public.pedidos_validar_y_cotizar_alta()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bajada    double precision := 1200;
  v_tarifa_km double precision := 1000;
  v_porc_noct double precision := 30;
  v_dist_km   double precision := 0.6;
  v_subtotal  double precision;
  v_hora_arg  int;
  v_factor    double precision;
  v_rec_noct  double precision := 0;
begin
  new.preferencia_vehiculo := coalesce(new.preferencia_vehiculo, 'cercano');

  -- Si eligió un vehículo puntual, tiene que haber al menos un cadete conectado con ese vehículo
  if new.preferencia_vehiculo <> 'cercano' and not exists (
    select 1
    from public."Cadetes" c
    join public.cadetes_senal s on s.id_cad = c.id_cad
    where s.ultima_senal > now() - interval '75 seconds'
      and c.estado_cad in ('disponible', 'en_confirmacion', 'ocupado')
      and c.tipo_vehiculo = new.preferencia_vehiculo
  ) then
    raise exception 'Ya no hay cadetes conectados con % en este momento. Elegí otra opción.',
      new.preferencia_vehiculo
      using errcode = 'P0001';
  end if;

  -- Tarifas vigentes leídas en el servidor (nunca se confía en el coste que manda el navegador)
  select
    coalesce(d.bajada_band, 1200),
    coalesce(d.tarifa_km, 1000),
    coalesce(d.porc_tarif_dinamica, 30)
  into v_bajada, v_tarifa_km, v_porc_noct
  from public."Datos_cotiz" d
  order by d.id asc
  limit 1;

  if new.latitud_org is not null and new.longitud_org is not null
     and new.latitud_dest is not null and new.longitud_dest is not null then
    v_dist_km := greatest(
      0.6,
      round(asignador.distancia_km(new.latitud_org, new.longitud_org, new.latitud_dest, new.longitud_dest)::numeric, 1)::double precision
    );
  end if;

  v_subtotal := v_bajada + round(v_dist_km * v_tarifa_km);
  v_hora_arg := extract(hour from (now() at time zone 'America/Argentina/Buenos_Aires'))::int;
  if v_hora_arg >= 0 and v_hora_arg < 6 then
    v_factor := case when v_porc_noct > 1 then v_porc_noct / 100.0 else v_porc_noct end;
    v_rec_noct := round(v_subtotal * v_factor);
  end if;

  new.coste_base := v_subtotal + v_rec_noct;

  if new.preferencia_vehiculo = 'cercano' then
    -- El recargo se fija al ofrecérselo a un cadete (según su vehículo)
    new.vehiculo_asignado := null;
    new.recargo_vehiculo := 0;
  else
    new.vehiculo_asignado := new.preferencia_vehiculo;
    new.recargo_vehiculo := asignador.recargo_vehiculo(new.preferencia_vehiculo);
  end if;

  new.coste_pedido := new.coste_base + new.recargo_vehiculo;
  return new;
end;
$$;
revoke all on function public.pedidos_validar_y_cotizar_alta() from public, anon, authenticated;

drop trigger if exists pedidos_validar_y_cotizar_alta on public."Pedidos";
create trigger pedidos_validar_y_cotizar_alta
before insert on public."Pedidos"
for each row execute function public.pedidos_validar_y_cotizar_alta();

-- "El más cercano": si la oferta vence, se rechaza o se le retira la cola al cadete y el pedido vuelve a
-- la búsqueda, se saca el recargo del vehículo de ese cadete (cubre revisar, rechazar y aceptar con viaje en curso)
create or replace function public.pedidos_quitar_recargo_al_volver_a_busqueda()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.estado_pedido = 'pendiente'
     and old.estado_pedido is distinct from 'pendiente'
     and coalesce(new.preferencia_vehiculo, 'cercano') = 'cercano' then
    new.vehiculo_asignado := null;
    new.recargo_vehiculo := 0;
    new.coste_pedido := coalesce(new.coste_base, new.coste_pedido - coalesce(old.recargo_vehiculo, 0));
  end if;
  return new;
end;
$$;
revoke all on function public.pedidos_quitar_recargo_al_volver_a_busqueda() from public, anon, authenticated;

drop trigger if exists pedidos_quitar_recargo_al_volver_a_busqueda on public."Pedidos";
create trigger pedidos_quitar_recargo_al_volver_a_busqueda
before update of estado_pedido on public."Pedidos"
for each row execute function public.pedidos_quitar_recargo_al_volver_a_busqueda();

-- -------------------------------------------------------------------------
-- 6. MOTOR: FILTRO POR VEHÍCULO, RECARGO AL OFRECER Y CANCELACIÓN SI SE DESCONECTA EL ÚLTIMO
-- -------------------------------------------------------------------------
create or replace function asignador.ofrecer_siguiente(p_id_pedido bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_pedido       public."Pedidos";
  v_pref         text;
  v_intentos     integer;
  v_cercania     boolean;
  v_id_cadete    bigint;
  v_tipo_cadete  text;
  v_distancia    double precision;
  v_para_cola    boolean := false;
  v_hay_ocupados boolean;
  v_motivo       text;
begin
  select * into v_pedido from public."Pedidos" where id_pedido = p_id_pedido;
  v_pref := coalesce(v_pedido.preferencia_vehiculo, 'cercano');

  -- Pidió un vehículo puntual y ya no queda ningún cadete conectado con ese vehículo: cancelar ya
  if v_pref <> 'cercano' and not exists (
    select 1
    from public."Cadetes" c
    join public.cadetes_senal s on s.id_cad = c.id_cad
    where s.ultima_senal > now() - interval '75 seconds'
      and c.estado_cad in ('disponible', 'en_confirmacion', 'ocupado')
      and c.tipo_vehiculo = v_pref
  ) then
    update public."Pedidos"
    set id_cadete = null, estado_pedido = 'cancelado',
        motivo_cancelacion = 'Se desconectó el último cadete con ' || v_pref,
        oferta_vence_en = null, espera_desde = null
    where id_pedido = p_id_pedido;
    return;
  end if;

  select count(*) into v_intentos from public.ofertas_pedido where id_pedido = p_id_pedido;
  v_cercania := v_intentos < 3 and v_pedido.latitud_org is not null and v_pedido.longitud_org is not null;

  -- Cadetes en turno (señal en los últimos 75 s), filtrados por el vehículo pedido:
  --   libre     = 'disponible', sin ofertas, viaje ni cola, y este pedido todavía no se le ofreció para ya;
  --   encolable = en viaje, sin oferta abierta ni pedido en cola, y este pedido nunca se le ofreció;
  --   ocupado   = no está libre pero todavía podría recibir este pedido cuando se libere.
  with en_turno as (
    select c.id_cad, c.estado_cad, s.lat, s.lng, s.ubicacion_en,
           v.id_pedido as id_viaje, v.latitud_dest, v.longitud_dest,
           exists (select 1 from public."Pedidos" p
                   where p.id_cadete = c.id_cad and p.estado_pedido in ('libre', 'en_confirmacion', 'en_cola')) as con_oferta_o_cola,
           exists (select 1 from public.ofertas_pedido o
                   where o.id_pedido = p_id_pedido and o.id_cadete = c.id_cad and not o.para_cola) as ya_ofrecido,
           exists (select 1 from public.ofertas_pedido o
                   where o.id_pedido = p_id_pedido and o.id_cadete = c.id_cad) as ya_ofrecido_alguna_vez
    from public."Cadetes" c
    join public.cadetes_senal s on s.id_cad = c.id_cad
    left join lateral (
      select p.id_pedido, p.latitud_dest, p.longitud_dest
      from public."Pedidos" p
      where p.id_cadete = c.id_cad and p.estado_pedido in ('asignado', 'en_camino_entrega')
      order by p.creado_en limit 1
    ) v on true
    where s.ultima_senal > now() - interval '75 seconds'
      and c.estado_cad in ('disponible', 'en_confirmacion', 'ocupado')
      and (v_pref = 'cercano' or c.tipo_vehiculo = v_pref)
  ), clasificado as (
    select id_cad,
           (estado_cad = 'disponible' and id_viaje is null and not con_oferta_o_cola and not ya_ofrecido) as libre,
           (id_viaje is not null and not con_oferta_o_cola and not ya_ofrecido_alguna_vez) as encolable,
           not ya_ofrecido as pendiente_de_oferta,
           case when v_cercania and ubicacion_en is not null and lat is not null and lng is not null
                then asignador.distancia_km(lat, lng, v_pedido.latitud_org, v_pedido.longitud_org) end as distancia,
           case when v_cercania and latitud_dest is not null and longitud_dest is not null
                then asignador.distancia_km(latitud_dest, longitud_dest, v_pedido.latitud_org, v_pedido.longitud_org) end as distancia_cola
    from en_turno
  ), elegido as (
    select * from (
      (select id_cad, distancia, false as para_cola from clasificado where libre
       order by distancia nulls last, id_cad limit 1)
      union all
      (select id_cad, distancia_cola, true from clasificado where encolable
       order by distancia_cola nulls last, id_cad limit 1)
    ) x order by para_cola limit 1  -- un libre siempre va antes que encolar
  )
  select (select id_cad from elegido), (select distancia from elegido), coalesce((select para_cola from elegido), false),
         exists (select 1 from clasificado where not libre and pendiente_de_oferta)
    into v_id_cadete, v_distancia, v_para_cola, v_hay_ocupados;

  -- A) Hay a quién ofrecérselo. En "El más cercano" el recargo es el del vehículo de ese cadete
  if v_id_cadete is not null then
    select tipo_vehiculo into v_tipo_cadete from public."Cadetes" where id_cad = v_id_cadete;

    update public."Pedidos"
    set id_cadete = v_id_cadete, estado_pedido = 'libre',
        oferta_vence_en = now() + interval '20 seconds',
        espera_desde = case when v_para_cola then espera_desde else null end,
        vehiculo_asignado = case when v_pref = 'cercano' then v_tipo_cadete else vehiculo_asignado end,
        recargo_vehiculo = case when v_pref = 'cercano'
                                then asignador.recargo_vehiculo(v_tipo_cadete) else recargo_vehiculo end,
        coste_pedido = case when v_pref = 'cercano'
                            then coalesce(coste_base, coste_pedido - recargo_vehiculo) + asignador.recargo_vehiculo(v_tipo_cadete)
                            else coste_pedido end
    where id_pedido = p_id_pedido
    returning * into v_pedido;

    insert into public.ofertas_pedido (id_pedido, id_cadete, vence_en, distancia_km, por_cercania, para_cola)
    values (p_id_pedido, v_id_cadete, v_pedido.oferta_vence_en, v_distancia, v_cercania, v_para_cola);

    perform asignador.avisar('pedidos-cadete-' || v_id_cadete, 'nuevo_pedido',
      to_jsonb(v_pedido) || jsonb_build_object('para_cola', v_para_cola));
    return;
  end if;

  -- B) Nadie disponible ahora, pero hay cadetes ocupados que lo pueden tomar al liberarse: esperar hasta 15 min
  if v_hay_ocupados then
    if v_pedido.espera_desde is null then
      update public."Pedidos" set espera_desde = now() where id_pedido = p_id_pedido;
      return;
    end if;
    if now() - v_pedido.espera_desde < interval '15 minutes' then
      return;
    end if;
    v_motivo := case when v_pref = 'cercano' then 'Ningún cadete se liberó a tiempo'
                     else 'Ningún cadete en ' || v_pref || ' se liberó a tiempo' end;
  elsif v_intentos > 0 then
    v_motivo := case when v_pref = 'cercano' then 'Todos los cadetes rechazaron el pedido'
                     else 'Los cadetes en ' || v_pref || ' no pudieron tomar el pedido' end;
  else
    v_motivo := case when v_pref = 'cercano' then 'No hay cadetes conectados'
                     else 'No hay cadetes conectados en ' || v_pref end;
  end if;

  -- C) No queda nadie a quien ofrecerle el pedido
  update public."Pedidos"
  set id_cadete = null, estado_pedido = 'cancelado', motivo_cancelacion = v_motivo,
      oferta_vence_en = null, espera_desde = null
  where id_pedido = p_id_pedido;
end;
$$;

-- =========================================================================
-- VUELTA ATRÁS:
--   1. Restaurar asignador.ofrecer_siguiente de 20261116090000_cola_por_cadete.sql
--   2. drop trigger pedidos_validar_y_cotizar_alta, pedidos_quitar_recargo_al_volver_a_busqueda on public."Pedidos";
--   3. drop function public.pedidos_validar_y_cotizar_alta(), public.pedidos_quitar_recargo_al_volver_a_busqueda(),
--      public.cadetes_conectados_por_vehiculo(), asignador.recargo_vehiculo(text), asignador.normalizar_vehiculo(text);
--   4. drop trigger cadetes_sincronizar_tipo_vehiculo on public."Cadetes"; drop function public.cadetes_sincronizar_tipo_vehiculo();
--   5. alter publication supabase_realtime drop table public."Recargos_vehiculos"; drop table public."Recargos_vehiculos";
-- =========================================================================
