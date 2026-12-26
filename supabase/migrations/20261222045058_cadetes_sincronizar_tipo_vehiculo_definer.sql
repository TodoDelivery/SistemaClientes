-- Recuperada de la base el 23/12/2026 (supabase_migrations.schema_migrations): ya está aplicada desde el 22/12/2026.

alter function public.cadetes_sincronizar_tipo_vehiculo() security definer;
revoke execute on function public.cadetes_sincronizar_tipo_vehiculo() from public, anon, authenticated;
