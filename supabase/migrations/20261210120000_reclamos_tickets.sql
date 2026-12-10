-- =========================================================================
-- RECLAMOS CON TICKETS (10/12/2026)
-- =========================================================================
-- Clientes y cadetes abren reclamos (con o sin pedido) y conversan con la central. La central los ve,
-- responde y los marca en revisión o resueltos desde el dashboard. Cada mensaje de la central le llega
-- al cliente o al cadete como push (enviar-push) y todos los cambios se avisan en vivo por Realtime.
--
-- Seguridad: las tablas están cerradas a la clave pública; todo pasa por funciones del servidor.
--   - Cliente: se identifica con su sesión de Google (auth.uid()).
--   - Cadete: con su id_cad, igual que las demás funciones cadete_* (los cadetes todavía no usan
--     Supabase Auth: queda para la etapa de seguridad).
--   - Central: sesión de Supabase Auth con app_metadata.rol = 'admin' (ver es_admin()).

-- ---------- Tablas ----------
create table public."Reclamos" (
  id_reclamo        bigint generated always as identity primary key,
  origen            text not null check (origen in ('cliente', 'cadete')),
  id_cliente        uuid   references public."Clientes"(id_cliente) on delete cascade,
  id_cad            bigint references public."Cadetes"(id_cad) on delete cascade,
  id_pedido         bigint references public."Pedidos"(id_pedido) on delete set null,
  motivo            text not null check (char_length(motivo) between 1 and 120),
  estado            text not null default 'abierto' check (estado in ('abierto', 'en_revision', 'resuelto')),
  creado_en         timestamptz not null default now(),
  actualizado_en    timestamptz not null default now(),  -- último mensaje o cambio de estado
  resuelto_en       timestamptz,
  visto_central_en  timestamptz,                         -- hasta cuándo leyó la central
  visto_usuario_en  timestamptz not null default now(),  -- hasta cuándo leyó quien lo abrió
  check ((origen = 'cliente') = (id_cliente is not null)),
  check ((origen = 'cadete') = (id_cad is not null))
);
create index on public."Reclamos" (id_cliente, actualizado_en desc) where id_cliente is not null;
create index on public."Reclamos" (id_cad, actualizado_en desc) where id_cad is not null;
create index on public."Reclamos" (estado, actualizado_en desc);
create index on public."Reclamos" (id_pedido) where id_pedido is not null;

create table public."Reclamos_mensajes" (
  id_mensaje  bigint generated always as identity primary key,
  id_reclamo  bigint not null references public."Reclamos"(id_reclamo) on delete cascade,
  autor       text not null check (autor in ('cliente', 'cadete', 'central', 'sistema')),
  texto       text not null check (char_length(texto) between 1 and 1000),
  creado_en   timestamptz not null default now()
);
create index on public."Reclamos_mensajes" (id_reclamo, creado_en);

alter table public."Reclamos" enable row level security;
alter table public."Reclamos_mensajes" enable row level security;
revoke all on public."Reclamos", public."Reclamos_mensajes" from anon, authenticated;

-- ---------- Quién es la central ----------
-- El rol lo pone el servidor en app_metadata (el usuario no puede cambiarlo). Se asigna una sola vez:
--   update auth.users set raw_app_meta_data = raw_app_meta_data || '{"rol":"admin"}' where email = '...';
create or replace function public.es_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'rol') = 'admin', false);
$$;
grant execute on function public.es_admin() to anon, authenticated;

-- ---------- Funciones internas ----------
create schema if not exists reclamos;
revoke all on schema reclamos from public, anon, authenticated;

-- Quién llama: un cadete (si manda su id) o el cliente de la sesión
create function reclamos.quien(p_id_cad bigint, out origen text, out id_cliente uuid, out id_cad bigint)
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_id_cad is not null then
    if not exists (select 1 from public."Cadetes" c where c.id_cad = p_id_cad) then
      raise exception 'Cadete inexistente' using errcode = '42501';
    end if;
    origen := 'cadete';
    id_cad := p_id_cad;
    return;
  end if;
  id_cliente := auth.uid();
  if id_cliente is null or not exists (select 1 from public."Clientes" c where c.id_cliente = auth.uid()) then
    raise exception 'Tenés que iniciar sesión' using errcode = '42501';
  end if;
  origen := 'cliente';
end;
$$;

-- Un reclamo como lo ven las apps. Con p_admin suma nombre y teléfono de quien lo abrió.
create function reclamos.resumen(p_id_reclamo bigint, p_admin boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id_reclamo', r.id_reclamo,
    'origen', r.origen,
    'id_pedido', r.id_pedido,
    'motivo', r.motivo,
    'estado', r.estado,
    'creado_en', r.creado_en,
    'actualizado_en', r.actualizado_en,
    'resuelto_en', r.resuelto_en,
    'ultimo_texto', u.texto,
    'ultimo_autor', u.autor,
    'no_leidos', case when p_admin
      then (select count(*) from public."Reclamos_mensajes" m
            where m.id_reclamo = r.id_reclamo and m.autor in ('cliente', 'cadete')
              and (r.visto_central_en is null or m.creado_en > r.visto_central_en))
      else (select count(*) from public."Reclamos_mensajes" m
            where m.id_reclamo = r.id_reclamo and m.autor in ('central', 'sistema')
              and m.creado_en > r.visto_usuario_en)
      end
  ) || case when p_admin then jsonb_build_object(
    'id_cliente', r.id_cliente,
    'id_cad', r.id_cad,
    'nombre', coalesce(cl.nombre_cliente, ca.nombre_cad, ca.alias_cad),
    'telefono', coalesce(cl.telefono_cliente, ca.telef_cad)
  ) else '{}'::jsonb end
  from public."Reclamos" r
  left join public."Clientes" cl on cl.id_cliente = r.id_cliente
  left join public."Cadetes" ca on ca.id_cad = r.id_cad
  left join lateral (
    select m.texto, m.autor from public."Reclamos_mensajes" m
    where m.id_reclamo = r.id_reclamo order by m.creado_en desc, m.id_mensaje desc limit 1
  ) u on true
  where r.id_reclamo = p_id_reclamo;
$$;

create function reclamos.mensajes(p_id_reclamo bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id_mensaje', m.id_mensaje, 'autor', m.autor, 'texto', m.texto, 'creado_en', m.creado_en
  ) order by m.creado_en, m.id_mensaje), '[]'::jsonb)
  from public."Reclamos_mensajes" m
  where m.id_reclamo = p_id_reclamo;
$$;

-- Aviso en vivo (Realtime broadcast): solo el id y el estado; las apps vuelven a pedir los datos con
-- las funciones de abajo, así nada privado viaja por un canal público.
create function reclamos.avisar(p_id_reclamo bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  r public."Reclamos";
  datos jsonb;
begin
  select * into r from public."Reclamos" where id_reclamo = p_id_reclamo;
  if not found then return; end if;
  datos := jsonb_build_object('id_reclamo', r.id_reclamo, 'estado', r.estado);
  perform realtime.send(datos, 'reclamo', 'reclamos-central', false);
  if r.id_cliente is not null then
    perform realtime.send(datos, 'reclamo', 'reclamos-cliente-' || r.id_cliente, false);
  else
    perform realtime.send(datos, 'reclamo', 'reclamos-cadete-' || r.id_cad, false);
  end if;
exception when others then
  raise warning 'reclamos.avisar(%): %', p_id_reclamo, sqlerrm;
end;
$$;

create function reclamos.texto_limpio(p_texto text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(left(btrim(coalesce(p_texto, '')), 1000), '');
$$;

-- ---------- Clientes y cadetes ----------

-- Abre un reclamo. Si ya hay uno sin resolver del mismo pedido, suma el mensaje a ese en vez de duplicarlo.
create or replace function public.reclamo_crear(
  p_motivo text, p_texto text default null, p_id_pedido bigint default null, p_id_cad bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q record;
  v_id bigint;
  v_motivo text := nullif(left(btrim(coalesce(p_motivo, '')), 120), '');
  v_texto text := reclamos.texto_limpio(p_texto);
begin
  select * into q from reclamos.quien(p_id_cad);
  if v_motivo is null then
    raise exception 'Falta el motivo' using errcode = '22023';
  end if;

  if p_id_pedido is not null and not exists (
    select 1 from public."Pedidos" p
    where p.id_pedido = p_id_pedido
      and ((q.origen = 'cliente' and p.id_cliente = q.id_cliente)
        or (q.origen = 'cadete' and p.id_cadete = q.id_cad))
  ) then
    raise exception 'Ese pedido no es tuyo' using errcode = '42501';
  end if;

  -- Freno contra envíos repetidos: hasta 10 reclamos sin resolver por persona
  if (select count(*) from public."Reclamos" r
      where r.estado <> 'resuelto'
        and (r.id_cliente = q.id_cliente or r.id_cad = q.id_cad)) >= 10 then
    raise exception 'Tenés muchos reclamos abiertos. Esperá la respuesta de la central.' using errcode = '22023';
  end if;

  if p_id_pedido is not null then
    select r.id_reclamo into v_id from public."Reclamos" r
    where r.id_pedido = p_id_pedido and r.estado <> 'resuelto'
      and (r.id_cliente = q.id_cliente or r.id_cad = q.id_cad)
    order by r.creado_en desc limit 1;
  end if;

  if v_id is null then
    insert into public."Reclamos" (origen, id_cliente, id_cad, id_pedido, motivo)
    values (q.origen, q.id_cliente, q.id_cad, p_id_pedido, v_motivo)
    returning id_reclamo into v_id;
  end if;

  insert into public."Reclamos_mensajes" (id_reclamo, autor, texto)
  values (v_id, q.origen, coalesce(v_texto, v_motivo));
  update public."Reclamos" set actualizado_en = now(), visto_usuario_en = now() where id_reclamo = v_id;

  perform reclamos.avisar(v_id);
  return reclamos.resumen(v_id, false);
end;
$$;

-- Lista de mis reclamos (los sin resolver primero)
create or replace function public.reclamos_mios(p_id_cad bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q record;
begin
  select * into q from reclamos.quien(p_id_cad);
  return coalesce((
    select jsonb_agg(reclamos.resumen(r.id_reclamo, false)
                     order by (r.estado = 'resuelto'), r.actualizado_en desc)
    from (select * from public."Reclamos" r
          where (q.origen = 'cliente' and r.id_cliente = q.id_cliente)
             or (q.origen = 'cadete' and r.id_cad = q.id_cad)
          order by r.actualizado_en desc limit 100) r
  ), '[]'::jsonb);
end;
$$;

-- Un reclamo con su conversación; lo marca como leído
create or replace function public.reclamo_ver(p_id_reclamo bigint, p_id_cad bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q record;
begin
  select * into q from reclamos.quien(p_id_cad);
  update public."Reclamos" r set visto_usuario_en = now()
  where r.id_reclamo = p_id_reclamo
    and ((q.origen = 'cliente' and r.id_cliente = q.id_cliente) or (q.origen = 'cadete' and r.id_cad = q.id_cad));
  if not found then
    raise exception 'Reclamo inexistente' using errcode = '42501';
  end if;
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, false), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;

-- Escribir en un reclamo propio. Si estaba resuelto, se vuelve a abrir.
create or replace function public.reclamo_escribir(p_id_reclamo bigint, p_texto text, p_id_cad bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q record;
  v_texto text := reclamos.texto_limpio(p_texto);
  v_estado text;
begin
  select * into q from reclamos.quien(p_id_cad);
  if v_texto is null then
    raise exception 'El mensaje está vacío' using errcode = '22023';
  end if;
  select r.estado into v_estado from public."Reclamos" r
  where r.id_reclamo = p_id_reclamo
    and ((q.origen = 'cliente' and r.id_cliente = q.id_cliente) or (q.origen = 'cadete' and r.id_cad = q.id_cad))
  for update;
  if not found then
    raise exception 'Reclamo inexistente' using errcode = '42501';
  end if;

  -- (sin mensaje de sistema: dispararía una push a quien acaba de escribir)
  insert into public."Reclamos_mensajes" (id_reclamo, autor, texto) values (p_id_reclamo, q.origen, v_texto);
  update public."Reclamos"
  set actualizado_en = now(), visto_usuario_en = now(),
      estado = case when estado = 'resuelto' then 'abierto' else estado end,
      resuelto_en = case when estado = 'resuelto' then null else resuelto_en end
  where id_reclamo = p_id_reclamo;

  perform reclamos.avisar(p_id_reclamo);
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, false), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;

revoke all on function public.reclamo_crear(text, text, bigint, bigint) from public;
revoke all on function public.reclamos_mios(bigint) from public;
revoke all on function public.reclamo_ver(bigint, bigint) from public;
revoke all on function public.reclamo_escribir(bigint, text, bigint) from public;
grant execute on function public.reclamo_crear(text, text, bigint, bigint) to anon, authenticated;
grant execute on function public.reclamos_mios(bigint) to anon, authenticated;
grant execute on function public.reclamo_ver(bigint, bigint) to anon, authenticated;
grant execute on function public.reclamo_escribir(bigint, text, bigint) to anon, authenticated;

-- ---------- Central (dashboard) ----------

create function reclamos.exigir_admin()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.es_admin() then
    raise exception 'Solo la central' using errcode = '42501';
  end if;
end;
$$;

-- Bandeja: p_filtro = 'pendientes' (abiertos y en revisión), 'resueltos' o 'todos'
create or replace function public.admin_reclamos(p_filtro text default 'pendientes')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reclamos.exigir_admin();
  return coalesce((
    select jsonb_agg(reclamos.resumen(r.id_reclamo, true)
                     order by (r.estado = 'resuelto'), r.actualizado_en desc)
    from (select * from public."Reclamos" r
          where case coalesce(p_filtro, 'pendientes')
                  when 'resueltos' then r.estado = 'resuelto'
                  when 'todos' then true
                  else r.estado <> 'resuelto' end
          order by r.actualizado_en desc limit 200) r
  ), '[]'::jsonb);
end;
$$;

create or replace function public.admin_reclamo_ver(p_id_reclamo bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reclamos.exigir_admin();
  update public."Reclamos" set visto_central_en = now() where id_reclamo = p_id_reclamo;
  if not found then
    raise exception 'Reclamo inexistente' using errcode = 'P0002';
  end if;
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, true), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;

-- Respuesta de la central. Un reclamo abierto pasa a "en revisión" con la primera respuesta.
create or replace function public.admin_reclamo_escribir(p_id_reclamo bigint, p_texto text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_texto text := reclamos.texto_limpio(p_texto);
begin
  perform reclamos.exigir_admin();
  if v_texto is null then
    raise exception 'El mensaje está vacío' using errcode = '22023';
  end if;
  update public."Reclamos"
  set actualizado_en = now(), visto_central_en = now(),
      estado = case when estado = 'abierto' then 'en_revision' else estado end
  where id_reclamo = p_id_reclamo;
  if not found then
    raise exception 'Reclamo inexistente' using errcode = 'P0002';
  end if;
  insert into public."Reclamos_mensajes" (id_reclamo, autor, texto) values (p_id_reclamo, 'central', v_texto);
  perform reclamos.avisar(p_id_reclamo);
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, true), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;

-- Cambiar el estado (en revisión / resuelto / reabrir). Deja constancia en la conversación.
create or replace function public.admin_reclamo_estado(p_id_reclamo bigint, p_estado text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_antes text;
begin
  perform reclamos.exigir_admin();
  if p_estado not in ('abierto', 'en_revision', 'resuelto') then
    raise exception 'Estado inválido' using errcode = '22023';
  end if;
  select estado into v_antes from public."Reclamos" where id_reclamo = p_id_reclamo for update;
  if not found then
    raise exception 'Reclamo inexistente' using errcode = 'P0002';
  end if;
  if v_antes is distinct from p_estado then
    update public."Reclamos"
    set estado = p_estado, actualizado_en = now(), visto_central_en = now(),
        resuelto_en = case when p_estado = 'resuelto' then now() else null end
    where id_reclamo = p_id_reclamo;
    insert into public."Reclamos_mensajes" (id_reclamo, autor, texto)
    values (p_id_reclamo, 'sistema', case p_estado
      when 'resuelto' then 'La central dio el reclamo por resuelto.'
      when 'en_revision' then 'La central está revisando tu reclamo.'
      else 'El reclamo se volvió a abrir.' end);
    perform reclamos.avisar(p_id_reclamo);
  end if;
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, true), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;

revoke all on function public.admin_reclamos(text) from public, anon;
revoke all on function public.admin_reclamo_ver(bigint) from public, anon;
revoke all on function public.admin_reclamo_escribir(bigint, text) from public, anon;
revoke all on function public.admin_reclamo_estado(bigint, text) from public, anon;
grant execute on function public.admin_reclamos(text) to authenticated;
grant execute on function public.admin_reclamo_ver(bigint) to authenticated;
grant execute on function public.admin_reclamo_escribir(bigint, text) to authenticated;
grant execute on function public.admin_reclamo_estado(bigint, text) to authenticated;

-- ---------- Push al cliente o cadete cuando escribe la central ----------
-- Mismo camino que push_pedidos: pg_net llama a enviar-push con el secreto del Vault.
create or replace function public.notificar_push_reclamo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  secreto text;
begin
  select decrypted_secret into secreto from vault.decrypted_secrets where name = 'push_secreto_disparador';
  if secreto is null then
    return new;
  end if;
  perform net.http_post(
    url := 'https://zngfzdcipqbddmyuqaht.supabase.co/functions/v1/enviar-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secreto', secreto),
    body := jsonb_build_object('reclamo_mensaje', to_jsonb(new))
  );
  return new;
exception when others then
  raise warning 'notificar_push_reclamo: %', sqlerrm;
  return new;
end;
$$;
revoke all on function public.notificar_push_reclamo() from public, anon, authenticated;

create trigger push_reclamos
  after insert on public."Reclamos_mensajes"
  for each row
  when (new.autor in ('central', 'sistema'))
  execute function public.notificar_push_reclamo();
