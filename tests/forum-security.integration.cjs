const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createDB,as,publish,users,legacyId}=require('./forum-fixture.cjs');

test('forum migration preserves bigint legacy posts, gates first contribution and validates server identity/documents',async()=>{
  const db=await createDB();
  try{
    const verification=(await db.query(require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/audit/forum_verify.sql'),'utf8'))).rows[0].verificacion_foro;
    assert.equal(verification.bucket.publico,false);assert.equal(verification.bucket.limite_bytes,10485760);
    assert.equal(verification.tabla_adjuntos,true);assert.equal(verification.funciones.length,3);
    await as(db,null,'anon');assert.equal((await db.query('select count(*)::int n from public.forum_posts')).rows[0].n,0);
    await assert.rejects(()=>publish(db,'Sin sesión'),/permission denied/);
    await as(db,users.alice);
    assert.equal((await db.query('select public.forum_has_contributed() value')).rows[0].value,false);
    assert.deepEqual((await db.query('select public.forum_list() data')).rows[0].data,[]);
    await assert.rejects(()=>publish(db,'Intento anticipado',{parent:legacyId}),/before replying/);
    await assert.rejects(()=>db.query('insert into public.forum_posts(user_id,display_name,content) values($1,$2,$3)',[users.bob,'falso','Suplantación']),/participant required/i);
    await assert.rejects(()=>publish(db,'   '),/Invalid publication/);
    await assert.rejects(()=>publish(db,'Hola',{document:{ops:[{insert:'Hola',attributes:{link:'javascript:alert(1)'}}]}}),/Invalid publication/);
    await assert.rejects(()=>publish(db,'Hola',{document:{ops:[{insert:'Hola',attributes:{onclick:'alert(1)'}}]}}),/Invalid publication/);
    const text='Un aporte formativo de más de dos mil caracteres. '.repeat(55).trim(),token=randomUUID();
    const first=await publish(db,text,{token});
    assert.equal(typeof first,'string');assert.ok(BigInt(first)>9007199254740991n);
    assert.equal(await publish(db,text,{token}),first);
    assert.equal((await db.query('select public.forum_has_contributed() value')).rows[0].value,true);
    const rows=(await db.query('select public.forum_list() data')).rows[0].data;
    assert.equal(rows.length,2);assert.equal(rows[0].id,first);assert.equal(rows[0].display_name,'alice');
    assert.equal(rows[1].id,legacyId);assert.equal(rows[1].content,'Aporte anterior conservado');
    assert.equal(new Date(rows[1].created_at).toISOString(),'2026-11-25T12:00:00.000Z');
    assert.equal((await db.query("update public.forum_posts set content='Alterado' where user_id=$1 returning id",[users.alice])).rows.length,0);
    assert.equal((await db.query('delete from public.forum_posts where user_id=$1 returning id',[users.alice])).rows.length,0);
    await as(db,users.bob);assert.deepEqual((await db.query('select public.forum_list() data')).rows[0].data,[]);
    await publish(db,'Primer aporte de Bob');
    const reply=await publish(db,'Respuesta de Bob',{parent:first});
    const nested=await publish(db,'Respuesta a la respuesta',{parent:reply});
    assert.equal((await db.query('select public.forum_list($1,0,21) data',[first])).rows[0].data[0].id,reply);
    assert.equal((await db.query('select public.forum_list($1,0,21) data',[reply])).rows[0].data[0].id,nested);
    await assert.rejects(()=>db.query('select public.forum_list(null,-1,21)'),/Invalid page/);
    await as(db,users.legacy);assert.equal((await db.query('select public.forum_has_contributed() value')).rows[0].value,true);
    await as(db,users.demo);assert.deepEqual((await db.query('select public.forum_list() data')).rows[0].data,[]);
    await assert.rejects(()=>publish(db,'Demo real'),/Participant required/);
    await db.exec('reset role');await db.query("update public.profiles set username='renamed' where id=$1",[users.demo]);
    await as(db,users.demo);await assert.rejects(()=>publish(db,'Demo renombrado'),/Participant required/);
  }finally{await db.close()}
});

test('attachments publish atomically, stay private before contribution, cannot be swapped and preserve other buckets',async()=>{
  const db=await createDB();
  try{
    const token=randomUUID(),path=users.alice+'/'+token+'/'+randomUUID()+'.png';
    const upload={storage_path:path,file_name:'foto.png',mime_type:'image/png',size_bytes:123};
    await as(db,users.alice);
    await assert.rejects(()=>publish(db,'Sin archivo subido',{token,uploads:[upload]}),/not complete/);
    assert.equal((await db.query('select public.forum_has_contributed() value')).rows[0].value,false);
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('forum-attachments',$1,$2)",[path,{size:123,mimetype:'image/png'}]);
    await as(db,users.legacy);
    assert.equal((await db.query('select name from storage.objects where name=$1',[path])).rows.length,0);
    await assert.rejects(()=>publish(db,'Archivo ajeno',{uploads:[upload]}),/Invalid attachment/);
    await as(db,users.alice);
    await assert.rejects(()=>publish(db,'Tamaño falso',{token,uploads:[{...upload,size_bytes:4}]}),/not complete/);
    await assert.rejects(()=>publish(db,'Extensión falsa',{token,uploads:[{...upload,file_name:'malware.exe'}]}),/forum_attachment_extension/);
    await assert.rejects(()=>publish(db,'Demasiados archivos',{token,uploads:Array(6).fill(upload)}),/five attachments/);
    const id=await publish(db,'Mi imagen',{token,uploads:[upload]});
    assert.equal(await publish(db,'Mi imagen',{token,uploads:[upload]}),id);
    assert.equal((await db.query('select public.forum_list() data')).rows[0].data[0].forum_attachments.length,1);
    assert.equal((await db.query("update storage.objects set metadata='{}' where name=$1 returning id",[path])).rows.length,0);
    assert.equal((await db.query('delete from storage.objects where name=$1 returning id',[path])).rows.length,0);
    await assert.rejects(()=>db.query('insert into public.forum_attachments(post_id,storage_path,file_name,mime_type,size_bytes) values($1,$2,$3,$4,$5)',[id,path+'x','x.txt','text/plain',1]),/permission denied/);
    await as(db,users.bob);
    assert.equal((await db.query('select name from storage.objects where name=$1',[path])).rows.length,0);
    assert.equal((await db.query('select * from public.forum_attachments')).rows.length,0);
    await assert.rejects(()=>db.query("insert into storage.objects(bucket_id,name,metadata) values('forum-attachments',$1,'{}')",[path+'x']),/row-level security/);
    await publish(db,'Aporte propio para desbloquear');
    assert.equal((await db.query('select name from storage.objects where name=$1',[path])).rows.length,1);
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('another-bucket','old-behavior','{}')");
    assert.equal((await db.query("update storage.objects set metadata='{}' where bucket_id='another-bucket' returning id")).rows.length,1);
    await as(db,null,'anon');assert.equal((await db.query('select name from storage.objects where name=$1',[path])).rows.length,0);
    await as(db,users.demo);await assert.rejects(()=>db.query("insert into storage.objects(bucket_id,name,metadata) values('forum-attachments',$1,'{}')",[users.demo+'/'+token+'/'+randomUUID()+'.txt']),/row-level security/);
  }finally{await db.close()}
});
