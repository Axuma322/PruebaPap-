// Local-only schema matching the metadata supplied by the owner on 2026-12-10.
const fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const root=path.join(__dirname,'..');
const users={alice:'10000000-0000-0000-0000-000000000001',bob:'10000000-0000-0000-0000-000000000002',legacy:'10000000-0000-0000-0000-000000000003',demo:'10000000-0000-0000-0000-000000000004'};
const legacyId='9007199254740993';
async function createDB(){
  const db=new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key);
    create table public.profiles(id uuid primary key,username text);
    create table public.certificate_demo_accounts(user_id uuid primary key);
    create table public.forum_posts(id bigint generated always as identity primary key,user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
      display_name text not null,content text not null,created_at timestamptz not null default now(),
      constraint forum_posts_content_check check(char_length(content)>=1 and char_length(content)<=2000));
    alter table public.forum_posts enable row level security;
    create policy forum_select_all_authenticated on public.forum_posts for select to authenticated using(true);
    create policy forum_insert_own on public.forum_posts for insert to authenticated with check(auth.uid()=user_id);
    create policy forum_update_own on public.forum_posts for update to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);
    create policy forum_delete_own on public.forum_posts for delete to authenticated using(auth.uid()=user_id);
    create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text,metadata jsonb,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    -- The new bucket must remain protected even if broad old Storage policies exist.
    create policy previous_storage_policy on storage.objects for all to anon,authenticated using(true) with check(true);
    grant usage on schema auth,storage to anon,authenticated;
    grant all on public.forum_posts,storage.objects to authenticated;
    grant select on public.forum_posts,storage.objects to anon;
    grant usage,select on all sequences in schema public to authenticated;
    insert into auth.users values ${Object.values(users).map(id=>`('${id}')`).join(',')};
    insert into public.profiles values ${Object.entries(users).map(([name,id])=>`('${id}','${name}')`).join(',')};
    insert into public.certificate_demo_accounts values('${users.demo}');
    insert into public.forum_posts(id,user_id,display_name,content,created_at) overriding system value
      values(${legacyId},'${users.legacy}','legacy','Aporte anterior conservado','2026-11-25T12:00:00Z');
    alter sequence public.forum_posts_id_seq restart with 9007199254740994;
    insert into storage.buckets(id,name) values('another-bucket','another-bucket');`);
  await db.exec(fs.readFileSync(path.join(root,'supabase/migrations/202612100001_forum_threads_attachments.sql'),'utf8'));
  return db;
}
async function as(db,id,role='authenticated'){
  await db.exec(`reset role;set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);
}
async function publish(db,text,{parent=null,uploads=[],token=require('node:crypto').randomUUID(),document={ops:[{insert:text+'\n'}]}}={}){
  return (await db.query('select public.forum_publish($1,$2,$3,$4,$5) id',[text,document,parent,uploads,token])).rows[0].id;
}
module.exports={createDB,as,publish,users,legacyId};
