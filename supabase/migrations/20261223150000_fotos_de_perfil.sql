-- =========================================================================
-- FOTOS DE PERFIL DE CADETES Y CLIENTES
-- =========================================================================
-- Cadete: al entrar sin foto, la app le pide una selfie. Se sube al bucket público "fotos-cadetes" como
--   <id_cad>/<uuid>.jpg y cadete_guardar_foto() anota esa ruta en "Cadetes".foto_cad.
-- Cliente: su foto es la de Google. La app de clientes la copia en "Clientes".foto_cliente para que la vean
--   el cadete del viaje y la central.
-- Aplicarla ANTES de publicar las apps: las nuevas piden estas columnas.
--
-- Los cadetes no tienen login de Supabase, así que la base no puede comprobar quién sube la foto. Lo que sí
-- limita: solo se sube para un cadete que existe y no tiene foto, y una foto guardada no se puede pisar.

alter table public."Cadetes" add column foto_cad text
  constraint cadetes_foto_valida check (foto_cad ~ '^[0-9]+/[0-9a-f-]{36}\.jpg$');

alter table public."Clientes" add column foto_cliente text
  constraint clientes_foto_valida check (foto_cliente ~ '^https://lh[0-9]+\.googleusercontent\.com/[A-Za-z0-9_./=-]+$');

-- Clientes que ya estaban registrados
update public."Clientes" c
set foto_cliente = f.foto
from (select id, coalesce(raw_user_meta_data ->> 'avatar_url', raw_user_meta_data ->> 'picture') as foto from auth.users) f
where f.id = c.id_cliente
  and f.foto ~ '^https://lh[0-9]+\.googleusercontent\.com/[A-Za-z0-9_./=-]+$';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos-cadetes', 'fotos-cadetes', true, 1048576, array['image/jpeg']);

-- Solo alta: sin políticas de lectura (el bucket es público), cambio ni borrado
create policy fotos_cadetes_subir on storage.objects for insert to anon
  with check (
    bucket_id = 'fotos-cadetes'
    and objects.name ~ '^[0-9]+/[0-9a-f-]{36}\.jpg$'
    and exists (select 1 from public."Cadetes" c
                where c.id_cad::text = split_part(objects.name, '/', 1) and c.foto_cad is null)
  );

-- Anota la foto recién subida. Devuelve la ruta que quedó (la anterior si el cadete ya tenía).
create function public.cadete_guardar_foto(p_id_cad bigint, p_ruta text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_foto text;
begin
  update public."Cadetes" c
  set foto_cad = p_ruta
  where c.id_cad = p_id_cad
    and c.foto_cad is null
    and split_part(p_ruta, '/', 1) = p_id_cad::text
    and exists (select 1 from storage.objects o where o.bucket_id = 'fotos-cadetes' and o.name = p_ruta);

  select c.foto_cad into v_foto from public."Cadetes" c where c.id_cad = p_id_cad;
  if v_foto is null then
    raise exception 'No se pudo guardar la foto del cadete' using errcode = 'P0001';
  end if;
  return v_foto;
end;
$$;
revoke all on function public.cadete_guardar_foto(bigint, text) from public;
grant execute on function public.cadete_guardar_foto(bigint, text) to anon;

-- VUELTA ATRÁS (antes, volver a publicar las apps anteriores; el bucket se vacía y se borra desde el panel):
--   drop function public.cadete_guardar_foto(bigint, text);
--   drop policy fotos_cadetes_subir on storage.objects;
--   alter table public."Cadetes" drop column foto_cad;
--   alter table public."Clientes" drop column foto_cliente;
