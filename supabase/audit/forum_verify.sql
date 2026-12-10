-- Read-only verification after the forum migration. No participant data.
select jsonb_build_object(
  'columnas', (select jsonb_agg(jsonb_build_object('nombre',column_name,'tipo',data_type) order by ordinal_position)
    from information_schema.columns where table_schema='public' and table_name='forum_posts'),
  'funciones', (select jsonb_agg(p.oid::regprocedure::text order by p.proname)
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('forum_has_contributed','forum_publish','forum_list')),
  'politicas_foro', (select jsonb_agg(policyname order by policyname) from pg_policies where schemaname='public' and tablename in ('forum_posts','forum_attachments')),
  'bucket', (select jsonb_build_object('id',id,'publico',public,'limite_bytes',file_size_limit,'tipos',allowed_mime_types)
    from storage.buckets where id='forum-attachments'),
  'tabla_adjuntos', to_regclass('public.forum_attachments') is not null
) as verificacion_foro;
