-- =========================================================================
-- RECLAMOS: SOLO LA CENTRAL LOS REABRE (23/12/2026)
-- =========================================================================
-- Antes, si el cliente o el cadete escribía en un reclamo resuelto, se volvía a abrir solo. Ahora
-- reclamo_escribir rechaza el mensaje: para seguir, la central lo reabre desde el dashboard
-- (admin_reclamo_estado, que exige es_admin()) o la persona hace un reclamo nuevo.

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
  if v_estado = 'resuelto' then
    raise exception 'Este reclamo ya está resuelto. Solo la central puede volver a abrirlo.' using errcode = '22023';
  end if;

  insert into public."Reclamos_mensajes" (id_reclamo, autor, texto) values (p_id_reclamo, q.origen, v_texto);
  update public."Reclamos"
  set actualizado_en = now(), visto_usuario_en = now()
  where id_reclamo = p_id_reclamo;

  perform reclamos.avisar(p_id_reclamo);
  return jsonb_build_object('reclamo', reclamos.resumen(p_id_reclamo, false), 'mensajes', reclamos.mensajes(p_id_reclamo));
end;
$$;
