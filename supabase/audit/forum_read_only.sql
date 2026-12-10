-- Metadata only. No participant identities, messages, file names or credentials.
select jsonb_build_object(
  'columns', (select jsonb_agg(jsonb_build_object('schema',table_schema,'table',table_name,'column',column_name,'type',data_type,'nullable',is_nullable,'default',column_default) order by table_schema,table_name,ordinal_position)
    from information_schema.columns where (table_schema='public' and table_name in ('forum_posts','profiles')) or (table_schema='storage' and table_name in ('objects','buckets'))),
  'policies', (select jsonb_agg(to_jsonb(p)) from pg_policies p where (schemaname='public' and tablename='forum_posts') or (schemaname='storage' and tablename='objects')),
  'constraints', (select jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid))) from pg_constraint where conrelid='public.forum_posts'::regclass),
  'triggers', (select jsonb_agg(jsonb_build_object('name',tgname,'definition',pg_get_triggerdef(oid))) from pg_trigger where tgrelid='public.forum_posts'::regclass and not tgisinternal),
  'forum_count', (select count(*) from public.forum_posts),
  'forum_bucket_exists', exists(select 1 from storage.buckets where id='forum-attachments')
) as forum_schema;
