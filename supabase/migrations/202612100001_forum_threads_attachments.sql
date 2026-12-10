-- PLANNE forum upgrade. Run once, after inspecting audit/forum_read_only.sql.
-- Preserves every existing post. Does not touch evaluations or certificates.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='forum_posts' and column_name='id' and data_type='bigint')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='forum_posts' and column_name='user_id' and data_type='uuid') then
    raise exception 'Expected existing forum_posts with bigint id and UUID user_id. Inspect forum_read_only.sql before adapting this migration.';
  end if;
end $$;

alter table public.forum_posts
  add column parent_id bigint references public.forum_posts(id),
  add column rich_content jsonb,
  add column client_token uuid;
-- Replaces the existing 2000-character check confirmed in the schema review.
alter table public.forum_posts drop constraint forum_posts_content_check,
  add constraint forum_posts_content_check check(char_length(content) between 1 and 10000);
create unique index forum_posts_request_unique on public.forum_posts(user_id,client_token);
create index forum_posts_owner_root on public.forum_posts(user_id) where parent_id is null;
create index forum_posts_thread_page on public.forum_posts(parent_id,created_at,id);

create table public.forum_attachments (
  id uuid primary key default gen_random_uuid(),
  post_id bigint not null references public.forum_posts(id),
  storage_path text not null unique,
  file_name text not null check(char_length(file_name) between 1 and 180 and file_name !~ '[[:cntrl:]/\\]'),
  mime_type text not null check(mime_type in ('image/jpeg','image/png','image/webp','application/pdf','text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation')),
  size_bytes bigint not null check(size_bytes between 1 and 10485760),
  constraint forum_attachment_extension check(case mime_type
    when 'image/jpeg' then file_name ~* '[.](jpg|jpeg)$'
    when 'image/png' then file_name ~* '[.]png$'
    when 'image/webp' then file_name ~* '[.]webp$'
    when 'application/pdf' then file_name ~* '[.]pdf$'
    when 'text/plain' then file_name ~* '[.]txt$'
    when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then file_name ~* '[.]docx$'
    when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then file_name ~* '[.]xlsx$'
    when 'application/vnd.openxmlformats-officedocument.presentationml.presentation' then file_name ~* '[.]pptx$'
    else false end)
);
create index forum_attachments_post on public.forum_attachments(post_id);

create function public.forum_is_demo()
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles where id=auth.uid() and lower(btrim(username))='demo')
    or exists(select 1 from public.certificate_demo_accounts where user_id=auth.uid());
$$;
create function public.forum_has_contributed()
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and not public.forum_is_demo() and exists(
    select 1 from public.forum_posts where user_id=auth.uid() and parent_id is null and length(btrim(content))>0
  );
$$;

create function public.forum_document_valid(document jsonb, plain_text text)
returns boolean language plpgsql immutable set search_path='' as $$
declare op jsonb; attrs jsonb; pair record; combined text := '';
begin
  if jsonb_typeof(document) is distinct from 'object' or document - 'ops' <> '{}'::jsonb
    or jsonb_typeof(document->'ops') is distinct from 'array' then return false; end if;
  if jsonb_array_length(document->'ops') not between 1 and 2000 or octet_length(document::text)>200000 then return false; end if;
  for op in select value from jsonb_array_elements(document->'ops') loop
    if jsonb_typeof(op) is distinct from 'object' or op - 'insert' - 'attributes' <> '{}'::jsonb
      or jsonb_typeof(op->'insert') is distinct from 'string' then return false; end if;
    combined := combined || (op->>'insert');
    attrs := coalesce(op->'attributes','{}'::jsonb);
    if jsonb_typeof(attrs) is distinct from 'object' then return false; end if;
    for pair in select * from jsonb_each(attrs) loop
      if pair.key in ('bold','italic','underline') then
        if jsonb_typeof(pair.value) <> 'boolean' then return false; end if;
      elsif pair.key='list' then
        if pair.value not in ('"ordered"'::jsonb,'"bullet"'::jsonb) then return false; end if;
      elsif pair.key='link' then
        if jsonb_typeof(pair.value) <> 'string' or char_length(pair.value #>> '{}')>2048
          or (pair.value #>> '{}') !~* '^https?://[^[:space:]@/]+([/:?#][^[:space:]]*)?$' then return false; end if;
      else return false;
      end if;
    end loop;
  end loop;
  return regexp_replace(combined,'^[[:space:]]+|[[:space:]]+$','','g')=plain_text
    and char_length(plain_text) between 1 and 10000;
end $$;

create function public.forum_before_insert()
returns trigger language plpgsql security definer set search_path='' as $$
declare author_name text;
begin
  if auth.uid() is null or new.user_id is distinct from auth.uid() or public.forum_is_demo() then
    raise exception 'Authenticated participant required' using errcode='42501';
  end if;
  select username into author_name from public.profiles where id=auth.uid();
  if author_name is null then raise exception 'Participant profile required' using errcode='42501'; end if;
  if char_length(regexp_replace(new.content,'^[[:space:]]+|[[:space:]]+$','','g')) not between 1 and 10000 or new.content is null then
    raise exception 'Write between 1 and 10000 characters' using errcode='22023';
  end if;
  if new.rich_content is not null and not public.forum_document_valid(new.rich_content,new.content) then
    raise exception 'Unsupported document format' using errcode='22023';
  end if;
  if new.parent_id is not null and (new.parent_id=new.id or not public.forum_has_contributed()
    or not exists(select 1 from public.forum_posts where id=new.parent_id)) then
    raise exception 'Publish your own contribution before replying' using errcode='42501';
  end if;
  new.display_name := author_name;
  new.created_at := now();
  return new;
end $$;
create trigger forum_validate_insert before insert on public.forum_posts
  for each row execute function public.forum_before_insert();

alter table public.forum_posts enable row level security;
-- Restrictive policies also constrain permissive policies installed previously.
create policy forum_read_boundary on public.forum_posts as restrictive for select to public
  using (auth.uid() is not null and public.forum_has_contributed());
create policy forum_participant_read on public.forum_posts for select to authenticated
  using (public.forum_has_contributed());
create policy forum_insert_boundary on public.forum_posts as restrictive for insert to public
  with check(user_id=auth.uid() and not public.forum_is_demo() and (parent_id is null or public.forum_has_contributed()));
create policy forum_participant_insert on public.forum_posts for insert to authenticated
  with check(user_id=auth.uid());
create policy forum_no_edit on public.forum_posts as restrictive for update to public using(false) with check(false);
create policy forum_no_delete on public.forum_posts as restrictive for delete to public using(false);
grant select,insert on public.forum_posts to authenticated;

alter table public.forum_attachments enable row level security;
revoke all on public.forum_attachments from public,anon,authenticated;
grant select on public.forum_attachments to authenticated;
create policy forum_attachments_read on public.forum_attachments for select to authenticated
  using(public.forum_has_contributed());

-- No public URLs: access is checked on every authenticated download.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('forum-attachments','forum-attachments',false,10485760,array[
  'image/jpeg','image/png','image/webp','application/pdf','text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]);

create function public.forum_upload_path_allowed(path text)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and not public.forum_is_demo()
    and split_part(path,'/',1)=auth.uid()::text
    and path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp|pdf|docx|xlsx|pptx|txt)$';
$$;
create function public.forum_file_readable(path text)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and not public.forum_is_demo() and (
    public.forum_upload_path_allowed(path) or (public.forum_has_contributed() and exists(
      select 1 from public.forum_attachments where storage_path=path))
  );
$$;
create function public.forum_file_unpublished(path text)
returns boolean language sql stable security definer set search_path='' as $$
  select public.forum_upload_path_allowed(path) and not exists(select 1 from public.forum_attachments where storage_path=path);
$$;
create policy forum_storage_read_boundary on storage.objects as restrictive for select to public
  using(bucket_id<>'forum-attachments' or public.forum_file_readable(name));
create policy forum_storage_read on storage.objects for select to authenticated
  using(bucket_id='forum-attachments' and public.forum_file_readable(name));
create policy forum_storage_insert_boundary on storage.objects as restrictive for insert to public
  with check(bucket_id<>'forum-attachments' or public.forum_upload_path_allowed(name));
create policy forum_storage_upload on storage.objects for insert to authenticated
  with check(bucket_id='forum-attachments' and public.forum_upload_path_allowed(name));
create policy forum_storage_update_boundary on storage.objects as restrictive for update to public
  using(bucket_id<>'forum-attachments') with check(bucket_id<>'forum-attachments');
create policy forum_storage_delete_boundary on storage.objects as restrictive for delete to public
  using(bucket_id<>'forum-attachments' or public.forum_file_unpublished(name));
create policy forum_storage_cleanup on storage.objects for delete to authenticated
  using(bucket_id='forum-attachments' and public.forum_file_unpublished(name));

create function public.forum_publish(p_content text,p_rich_content jsonb,p_parent_id bigint,p_uploads jsonb,p_client_token uuid)
returns text language plpgsql security definer set search_path='' as $$
declare post bigint; upload jsonb; stored_size bigint; stored_mime text;
begin
  if auth.uid() is null or public.forum_is_demo() then raise exception 'Participant required' using errcode='42501'; end if;
  if p_client_token is null or not public.forum_document_valid(p_rich_content,p_content)
    or jsonb_typeof(p_uploads) is distinct from 'array' then raise exception 'Invalid publication' using errcode='22023'; end if;
  if jsonb_array_length(p_uploads)>5 then raise exception 'At most five attachments' using errcode='22023'; end if;
  -- Same intent, including simultaneous requests or a lost response, creates one post.
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_client_token::text,0));
  select id into post from public.forum_posts where user_id=auth.uid() and client_token=p_client_token;
  if post is not null then return post::text; end if;
  for upload in select value from jsonb_array_elements(p_uploads) loop
    if jsonb_typeof(upload) is distinct from 'object' or not public.forum_upload_path_allowed(upload->>'storage_path')
      or split_part(upload->>'storage_path','/',2)<>p_client_token::text
      or coalesce(char_length(upload->>'file_name'),0) not between 1 and 180
      or (upload->>'file_name') ~ '[[:cntrl:]/\\]' then raise exception 'Invalid attachment' using errcode='22023'; end if;
    select (metadata->>'size')::bigint,metadata->>'mimetype' into stored_size,stored_mime
      from storage.objects where bucket_id='forum-attachments' and name=upload->>'storage_path';
    if stored_size is null or stored_size not between 1 and 10485760
      or stored_size is distinct from (upload->>'size_bytes')::bigint
      or stored_mime is distinct from (upload->>'mime_type') then raise exception 'Attachment upload is not complete' using errcode='22023'; end if;
  end loop;
  insert into public.forum_posts(user_id,display_name,content,rich_content,parent_id,client_token)
    values(auth.uid(),'',p_content,p_rich_content,p_parent_id,p_client_token) returning id into post;
  insert into public.forum_attachments(post_id,storage_path,file_name,mime_type,size_bytes)
    select post,value->>'storage_path',value->>'file_name',value->>'mime_type',(value->>'size_bytes')::bigint from jsonb_array_elements(p_uploads);
  return post::text;
end $$;

-- JSON IDs are strings so bigint values keep their exact value in JavaScript.
create function public.forum_list(p_parent_id bigint default null,p_offset integer default 0,p_limit integer default 11)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.forum_has_contributed() then return '[]'::jsonb; end if;
  if p_offset is null or p_offset<0 or p_offset>1000000 or p_limit is null or p_limit not between 1 and 21 then
    raise exception 'Invalid page' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(row_data),'[]'::jsonb) into result from (
    select jsonb_build_object('id',p.id::text,'display_name',p.display_name,'content',p.content,
      'rich_content',p.rich_content,'parent_id',p.parent_id::text,'created_at',p.created_at,
      'forum_attachments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'storage_path',a.storage_path,
        'file_name',a.file_name,'mime_type',a.mime_type,'size_bytes',a.size_bytes) order by a.id)
        from public.forum_attachments a where a.post_id=p.id),'[]'::jsonb)) as row_data
    from public.forum_posts p where p.parent_id is not distinct from p_parent_id
    order by case when p_parent_id is null then p.created_at end desc,
      case when p_parent_id is null then p.id end desc,p.created_at,p.id
    offset p_offset limit p_limit
  ) page;
  return result;
end $$;

revoke all on function public.forum_is_demo(), public.forum_has_contributed(), public.forum_document_valid(jsonb,text),
  public.forum_before_insert(), public.forum_upload_path_allowed(text), public.forum_file_readable(text),
  public.forum_file_unpublished(text), public.forum_publish(text,jsonb,bigint,jsonb,uuid), public.forum_list(bigint,integer,integer) from public;
grant execute on function public.forum_is_demo(), public.forum_has_contributed(), public.forum_upload_path_allowed(text),
  public.forum_file_readable(text), public.forum_file_unpublished(text) to anon,authenticated;
grant execute on function public.forum_publish(text,jsonb,bigint,jsonb,uuid), public.forum_list(bigint,integer,integer) to authenticated;

notify pgrst,'reload schema';
commit;
