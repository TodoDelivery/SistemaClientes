-- =========================================================================
-- EL CADETE PUEDE CAMBIAR SU FOTO
-- =========================================================================
-- 20261223150000_fotos_de_perfil.sql solo dejaba subir la primera. Ahora la foto nueva reemplaza a la anterior.
-- Aplicarla ANTES de publicar la app de cadetes con "Cambiar foto". La app anterior sigue funcionando igual.
-- El archivo anterior queda en el bucket sin usarse (menos de 100 KB cada uno).

drop policy fotos_cadetes_subir on storage.objects;
create policy fotos_cadetes_subir on storage.objects for insert to anon
  with check (
    bucket_id = 'fotos-cadetes'
    and objects.name ~ '^[0-9]+/[0-9a-f-]{36}\.jpg$'
    and exists (select 1 from public."Cadetes" c where c.id_cad::text = split_part(objects.name, '/', 1))
  );

-- Anota la foto recién subida, en lugar de la anterior si había
create or replace function public.cadete_guardar_foto(p_id_cad bigint, p_ruta text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public."Cadetes" c
  set foto_cad = p_ruta
  where c.id_cad = p_id_cad
    and split_part(p_ruta, '/', 1) = p_id_cad::text
    and exists (select 1 from storage.objects o where o.bucket_id = 'fotos-cadetes' and o.name = p_ruta);

  if not found then
    raise exception 'No se pudo guardar la foto del cadete' using errcode = 'P0001';
  end if;
  return p_ruta;
end;
$$;

-- VUELTA ATRÁS: volver a crear la política y la función como están en 20261223150000_fotos_de_perfil.sql
