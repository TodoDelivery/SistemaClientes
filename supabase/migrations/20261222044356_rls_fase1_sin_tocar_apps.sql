-- Recuperada de la base el 23/12/2026 (supabase_migrations.schema_migrations): ya está aplicada desde el 22/12/2026.
-- Activa la RLS en las 6 tablas que usan las apps, sin tocar las apps.

revoke truncate, trigger, references on
  public."Cadetes", public."Clientes", public."Pedidos",
  public."Rendiciones", public."Cierres_jornada", public."Datos_cotiz"
  from anon, authenticated;

drop policy if exists "Enable insert for authenticated users only" on public."Cadetes";
drop policy if exists "Enable read access for all users"           on public."Cadetes";
drop policy if exists "Enable insert for authenticated users only" on public."Clientes";
drop policy if exists "Enable read access for all users"           on public."Clientes";
drop policy if exists "Enable insert for authenticated users only" on public."Pedidos";
drop policy if exists "Enable read access for all users"           on public."Pedidos";

revoke all on public."Rendiciones", public."Cierres_jornada" from anon;
alter table public."Rendiciones"     enable row level security;
alter table public."Cierres_jornada" enable row level security;
create policy rendiciones_central on public."Rendiciones" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
create policy cierres_central on public."Cierres_jornada" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

revoke insert, update, delete on public."Datos_cotiz" from anon;
alter table public."Datos_cotiz" enable row level security;
create policy datos_cotiz_lectura on public."Datos_cotiz" for select to anon, authenticated using (true);
create policy datos_cotiz_central on public."Datos_cotiz" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

revoke insert, update, delete on public."Clientes" from anon;
alter table public."Clientes" enable row level security;
create policy clientes_central on public."Clientes" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
create policy clientes_propio_leer on public."Clientes" for select to authenticated
  using (id_cliente = (select auth.uid()));
create policy clientes_propio_alta on public."Clientes" for insert to authenticated
  with check (id_cliente = (select auth.uid()));
create policy clientes_propio_editar on public."Clientes" for update to authenticated
  using (id_cliente = (select auth.uid())) with check (id_cliente = (select auth.uid()));
create policy clientes_viaje_en_curso on public."Clientes" for select to anon
  using (exists (select 1 from public."Pedidos" p
                 where p.id_cliente = "Clientes".id_cliente
                   and p.id_cadete is not null
                   and p.estado_pedido in ('asignado','en_camino_retiro','en_camino_entrega')));

revoke insert, delete on public."Cadetes" from anon;
alter table public."Cadetes" enable row level security;
create policy cadetes_central on public."Cadetes" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
create policy cadetes_lectura on public."Cadetes" for select to anon, authenticated using (true);
create policy cadetes_estado_app on public."Cadetes" for update to anon using (true) with check (true);

create or replace function public.cadetes_proteger_columnas() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('anon', 'authenticated') or public.es_admin() then
    return new;
  end if;
  if (to_jsonb(new) - 'estado_cad') is distinct from (to_jsonb(old) - 'estado_cad') then
    raise exception 'Desde la app solo se puede cambiar el estado del cadete' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger aa_cadetes_proteger_columnas before update on public."Cadetes"
  for each row execute function public.cadetes_proteger_columnas();

revoke insert, delete on public."Pedidos" from anon;
alter table public."Pedidos" enable row level security;
create policy pedidos_central on public."Pedidos" for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
create policy pedidos_cliente_leer on public."Pedidos" for select to authenticated
  using (id_cliente = (select auth.uid()));
create policy pedidos_cliente_alta on public."Pedidos" for insert to authenticated
  with check (id_cliente = (select auth.uid()) and estado_pedido = 'pendiente' and id_cadete is null);
create policy pedidos_cliente_chat on public."Pedidos" for update to authenticated
  using (id_cliente = (select auth.uid())) with check (id_cliente = (select auth.uid()));
create policy pedidos_app_cadetes_leer on public."Pedidos" for select to anon
  using (id_cadete is not null);
create policy pedidos_app_cadetes_avanzar on public."Pedidos" for update to anon
  using (id_cadete is not null) with check (id_cadete is not null);

create or replace function public.pedidos_proteger_columnas() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_libres text[];
begin
  if current_user not in ('anon', 'authenticated')
     or coalesce(current_setting('asignador.interno', true), '') = '1'
     or public.es_admin() then
    return new;
  end if;

  if current_user = 'authenticated' and old.id_cliente = auth.uid() then
    v_libres := array['Chat_pedido'];
  else
    v_libres := array['Chat_pedido', 'estado_pedido', 'tiempo_pedido'];
    if new.estado_pedido is distinct from old.estado_pedido
       and new.estado_pedido not in ('en_camino_retiro', 'en_camino_entrega', 'entregado') then
      raise exception 'Estado no permitido desde la app' using errcode = '42501';
    end if;
  end if;

  if (to_jsonb(new) - v_libres) is distinct from (to_jsonb(old) - v_libres) then
    raise exception 'Esa columna del pedido no se puede cambiar desde la app' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger aa_pedidos_proteger_columnas before update on public."Pedidos"
  for each row execute function public.pedidos_proteger_columnas();

revoke execute on function public.rendir_caja(bigint, bigint[], text, text) from public, anon;
revoke execute on function public.anular_rendicion(bigint)                  from public, anon;
revoke execute on function public.cancelar_pedido_cliente(bigint)           from public, anon;
grant  execute on function public.rendir_caja(bigint, bigint[], text, text) to authenticated;
grant  execute on function public.anular_rendicion(bigint)                  to authenticated;
grant  execute on function public.cancelar_pedido_cliente(bigint)           to authenticated;
