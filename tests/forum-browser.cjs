// Actual app + local Quill + real RLS/RPC in an ephemeral PostgreSQL (PGlite).
// No requests to Supabase or other external services.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {createDB,as,publish,users,legacyId}=require('./forum-fixture.cjs');
const root=path.join(__dirname,'..'),artifacts=path.join(os.tmpdir(),'planne-forum-browser');fs.mkdirSync(artifacts,{recursive:true});
const mock=`
window.forumCalls=[];window.forumUploads=[];window.forumDownloads=[];
const person=window.TEST_USER||'alice',userId=${JSON.stringify(users)}[person];
async function request(kind,args){const r=await fetch('/__'+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:person,...args})});return r.json()}
window.supabase={createClient(){return {
auth:{async getSession(){return {data:{session:{user:{id:userId,email:person+'@usuarios.example.com'}}},error:null}},async signOut(){return {error:null}}},
async rpc(name,args){forumCalls.push({name,args});if(window.failForum&&name==='forum_has_contributed')return {error:{message:'offline'}};
 const response=await request('rpc',{name,args});
 if(name==='forum_publish'&&window.loseForumResponse){window.loseForumResponse=false;return {error:{message:'lost reply'}}}
 if(name==='forum_publish'&&window.delayForumResponse)await new Promise(r=>setTimeout(r,window.delayForumResponse));
 return response;},
storage:{from(){return {
 async upload(name,file,options){forumUploads.push(name);if(window.failForumUpload){window.failForumUpload=false;return {error:{message:'offline'}}}
 const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file)});
 return request('upload',{path:name,mime:options.contentType,base64});},
 async download(name){forumDownloads.push(name);const response=await request('download',{path:name});return response.error?response:{data:new Blob([Uint8Array.from(atob(response.data.base64),c=>c.charCodeAt(0))],{type:response.data.mime}),error:null};},
 async remove(paths){return request('remove',{paths});}
}}},
functions:{async invoke(){return {data:null,error:null}}},
from(table){const q={select(){return this},eq(){return this},order(){return this},limit(){return this},upsert(){return this},insert(){return this},
 then(ok,bad){return this.resolve(false).then(ok,bad)},maybeSingle(){return this.resolve(true)},single(){return this.resolve(true)},
 async resolve(single){let rows=[];if(table==='profiles')rows=[{id:userId,username:person}];if(table==='progress')rows=[{user_id:userId,diagnostic_completed:false,current_stage:'A',completed_stages:[]}];return {data:single?(rows[0]||null):rows,error:null};}};return q;}
}}};`;
let db,browser,queue=Promise.resolve();const blobs=new Map(),errors=[],externals=[];
function database(person,fn){const task=queue.then(async()=>{await as(db,users[person]);try{return await fn()}finally{await db.exec('reset role')}});queue=task.catch(()=>{});return task;}
async function rpc(person,name,args={}){return database(person,async()=>{
 if(name==='forum_has_contributed')return (await db.query('select public.forum_has_contributed() data')).rows[0].data;
 if(name==='forum_list')return (await db.query('select public.forum_list($1,$2,$3) data',[args.p_parent_id,args.p_offset,args.p_limit])).rows[0].data;
 if(name==='forum_publish')return publish(db,args.p_content,{parent:args.p_parent_id,uploads:args.p_uploads,token:args.p_client_token,document:args.p_rich_content});
 throw Error('Unknown test RPC');
});}
const server=http.createServer(async(req,res)=>{
 try{
  if(req.url.startsWith('/__')){
   let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);let data;
   if(req.url==='/__rpc')data=await rpc(body.user,body.name,body.args);
   if(req.url==='/__upload')data=await database(body.user,async()=>{
    const bytes=Buffer.from(body.base64,'base64');await db.query("insert into storage.objects(bucket_id,name,metadata) values('forum-attachments',$1,$2)",[body.path,{size:bytes.length,mimetype:body.mime}]);
    blobs.set(body.path,{base64:body.base64,mime:body.mime});return {path:body.path};
   });
   if(req.url==='/__download')data=await database(body.user,async()=>{
    if(!(await db.query("select id from storage.objects where bucket_id='forum-attachments' and name=$1",[body.path])).rows.length)throw Error('Forbidden download');
    return blobs.get(body.path);
   });
   if(req.url==='/__remove')data=await database(body.user,async()=>{for(const file of body.paths){await db.query("delete from storage.objects where bucket_id='forum-attachments' and name=$1",[file]);}return [];});
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data,error:null}));return;
  }
  const name=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'')||'index.html';
  if(name==='mock.js'){res.setHeader('Content-Type','application/javascript');res.end(mock);return;}
  const resolved=path.resolve(root,name);if(!resolved.startsWith(root+path.sep)){res.statusCode=403;res.end();return;}
  let bytes=fs.readFileSync(resolved);if(name==='index.html')bytes=bytes.toString().replace('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2','mock.js');
  res.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':name.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream');res.end(bytes);
 }catch(error){if(req.url.startsWith('/__')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:{message:error.message,code:error.code}}));}else{res.statusCode=404;res.end();}}
});
async function run(){
 db=await createDB();await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({executablePath:process.env.PLANNE_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
 async function open(person){const context=await browser.newContext();await context.route('**/*',route=>{const url=route.request().url();if(!url.startsWith(origin)&&!url.startsWith('blob:')&&!url.startsWith('data:')){externals.push(url);route.abort()}else route.continue()});
  await context.addInitScript(value=>{window.TEST_USER=value;localStorage.setItem('planne:usage-guide-seen','true')},person);
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin);
  await page.waitForFunction(()=>!document.body.classList.contains('auth-pending')&&!document.querySelector('#forumSubmitButton').disabled);return {context,page};}
 async function fill(page,text){await page.locator('#forumEditor .ql-editor').fill(text);}
 async function submit(page){await page.locator('#forumSubmitButton').click();await page.waitForFunction(()=>document.querySelector('#forumStatus').textContent.includes('publicado')||document.querySelector('#forumStatus').textContent.includes('simulado'));}
 const {page:alice}=await open('alice');
 assert.equal(await alice.locator('#forumFeed').isVisible(),false);assert.equal(await alice.locator('.comment-card').count(),0);
 await alice.locator('#forumSubmitButton').click();assert.ok((await alice.locator('#forumStatus').innerText()).includes('1 a 10 000'));
 await fill(alice,'Aporte propio con formato e imagen');
 await alice.locator('#forumEditor .ql-editor').press('Control+a');await alice.locator('.ql-bold').click();
 const chooserPromise=alice.waitForEvent('filechooser');await alice.locator('#forumFiles').click();
 await (await chooserPromise).setFiles([{name:'foto.png',mimeType:'image/png',buffer:fs.readFileSync(path.join(root,'assets/cerebro.png'))},{name:'notas.txt',mimeType:'text/plain',buffer:Buffer.from('Documento compartido de prueba')}]);
 assert.equal(await alice.locator('#forumSelectedFiles li').count(),2);
 await alice.locator('#forumForm').evaluate(form=>{form.requestSubmit();form.requestSubmit()});
 await alice.waitForFunction(()=>document.querySelector('#forumStatus').textContent.includes('fue publicado'));
 assert.equal(await alice.evaluate(()=>forumCalls.filter(c=>c.name==='forum_publish').length),1);
 assert.equal(await alice.locator('#forumFeed').isVisible(),true);
 const first=(await database('alice',async()=>db.query('select public.forum_list() data'))).rows[0].data[0];
 assert.equal(first.forum_attachments.length,2);assert.ok(BigInt(first.id)>9007199254740991n);
 const own=alice.locator('[data-post-id="'+first.id+'"]');assert.equal(await own.locator('.forum-message strong').innerText(),'Aporte propio con formato e imagen');
 await own.getByRole('button',{name:'Ver imagen',exact:true}).click();
 await alice.waitForFunction(()=>document.querySelector('.forum-image')?.naturalWidth>0);
 const downloadPromise=alice.waitForEvent('download');await own.getByRole('button',{name:/notas[.]txt/}).click();const download=await downloadPromise;
 assert.equal(download.suggestedFilename(),'notas.txt');assert.equal(fs.readFileSync(await download.path(),'utf8'),'Documento compartido de prueba');
 await alice.reload();await alice.waitForSelector('[data-post-id="'+first.id+'"]');assert.equal(await alice.locator('#forumGate').isVisible(),false);
 const {page:bob}=await open('bob');assert.equal(await bob.locator('.comment-card').count(),0);
 await fill(bob,'Mi primer aporte independiente');await submit(bob);
 const bobRoot=bob.locator('[data-post-id="'+first.id+'"]');await bobRoot.locator(':scope > .forum-actions').getByRole('button',{name:'Responder',exact:true}).click();
 await fill(bob,'Respuesta de Bob');await submit(bob);
 const reply=bobRoot.locator('.comment-card').first();const replyId=await reply.getAttribute('data-post-id');
 await reply.locator(':scope > .forum-actions').getByRole('button',{name:'Responder',exact:true}).click();
 await fill(bob,'Respuesta a la respuesta');await submit(bob);
 assert.ok((await bobRoot.innerText()).includes('Respuesta a la respuesta'));
 await bobRoot.locator(':scope > .forum-actions').getByRole('button',{name:'Responder',exact:true}).click();
 await fill(bob,'Otra respuesta a la publicación');await submit(bob);
 await bob.locator('[data-post-id="'+replyId+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
 await bob.getByText('Respuesta a la respuesta',{exact:true}).waitFor();
 await alice.locator('#forumRefresh').click();await alice.locator('[data-post-id="'+first.id+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
 await alice.locator('[data-post-id="'+replyId+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
 await alice.getByText('Respuesta a la respuesta',{exact:true}).waitFor();
 // A lost response after COMMIT recovers the same post and attachments on retry.
 await fill(alice,'Solicitud con respuesta perdida');await alice.evaluate(()=>window.loseForumResponse=true);await alice.locator('#forumSubmitButton').click();
 await alice.waitForFunction(()=>document.querySelector('#forumDraftNotice').hidden===false);
 assert.equal(await alice.locator('#forumEditor .ql-editor').getAttribute('contenteditable'),'false');
 const lostToken=await alice.evaluate(()=>forumCalls.filter(c=>c.name==='forum_publish').at(-1).args.p_client_token);
 await submit(alice);
 assert.equal(await alice.evaluate(()=>forumCalls.filter(c=>c.name==='forum_publish').at(-1).args.p_client_token),lostToken);
 assert.equal((await database('alice',()=>db.query('select count(*)::int n from public.forum_posts where client_token=$1',[lostToken]))).rows[0].n,1);
 // Unsupported attachments do not clear the draft.
 await fill(alice,'Texto conservado');await alice.locator('#forumFiles').setInputFiles({name:'x.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});
 assert.ok((await alice.locator('#forumStatus').innerText()).includes('Use imágenes'));
 assert.equal(await alice.locator('#forumEditor .ql-editor').innerText(),'Texto conservado');
 await alice.locator('#forumFiles').setInputFiles({name:'reintento.txt',mimeType:'text/plain',buffer:Buffer.from('reintento')});
 await alice.evaluate(()=>window.failForumUpload=true);await alice.locator('#forumSubmitButton').click();
 await alice.waitForFunction(()=>document.querySelector('#forumStatus').textContent.includes('No se pudo subir'));
 assert.equal(await alice.locator('#forumEditor .ql-editor').innerText(),'Texto conservado');await submit(alice);
 // Backend pagination, old authors and malicious literal text.
 const injected='<img src=x onerror="window.forumInjected=true">';
 await database('legacy',async()=>{await publish(db,injected);for(let i=0;i<12;i++)await publish(db,'Publicación de paginación '+i);for(let i=0;i<23;i++)await publish(db,'Respuesta de paginación '+i,{parent:first.id});});
 await bob.locator('#forumRefresh').click();await bob.waitForFunction(()=>document.querySelectorAll('#commentList > .comment-card').length===10);
 await bob.locator('#forumLoadMore').click();await bob.waitForFunction(()=>document.querySelectorAll('#commentList > .comment-card').length>10);
 assert.equal(await bob.evaluate(()=>window.forumInjected),undefined);assert.equal(await bob.locator('.forum-message img').count(),0);
 await bob.locator('[data-post-id="'+first.id+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
 await bob.locator('[data-post-id="'+first.id+'"] > .forum-replies > .forum-more-replies').click();
 await bob.waitForFunction(id=>document.querySelectorAll('[data-post-id="'+id+'"] > .forum-replies > .comment-card').length>20,first.id);
 const nestedRows=(await database('bob',()=>db.query('select public.forum_list($1,0,21) data',[replyId]))).rows[0].data;
 const deep=[nestedRows[0].id];await database('legacy',async()=>{for(let i=0;i<7;i++)deep.push(await publish(db,'Respuesta profunda '+i,{parent:deep.at(-1)}));});
 await bob.locator('[data-post-id="'+replyId+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
 for(let i=0;i<deep.length-1;i++){
  await bob.locator('[data-post-id="'+deep[i]+'"] > .forum-actions').getByRole('button',{name:'Ver respuestas',exact:true}).click();
  await bob.locator('[data-post-id="'+deep[i+1]+'"]').waitFor();
 }
 for(const width of [390,1280]){await bob.setViewportSize({width,height:900});assert.ok(await bob.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await bob.locator('#foro').screenshot({path:path.join(artifacts,'forum-'+width+'.png')});await bob.locator('#forumForm').screenshot({path:path.join(artifacts,'forum-editor-'+width+'.png')});}
 const before=(await database('legacy',()=>db.query('select count(*)::int n from public.forum_posts'))).rows[0].n;
 const {page:demo}=await open('demo');await fill(demo,'Aporte simulado');await demo.locator('#forumFiles').setInputFiles({name:'demo.txt',mimeType:'text/plain',buffer:Buffer.from('demo')});await submit(demo);
 await demo.locator('.comment-card > .forum-actions').getByRole('button',{name:'Responder',exact:true}).click();await fill(demo,'Respuesta simulada');await submit(demo);
 assert.equal(await demo.evaluate(()=>forumCalls.length+forumUploads.length+forumDownloads.length),0);
 assert.equal((await database('legacy',()=>db.query('select count(*)::int n from public.forum_posts'))).rows[0].n,before);
 await demo.reload();await demo.waitForFunction(()=>!document.body.classList.contains('auth-pending'));assert.equal(await demo.locator('.comment-card').count(),0);
 const {page:offline}=await open('legacy');await offline.evaluate(id=>{window.PLANNEForum.reset();window.failForum=true;window.PLANNEForum.setSession({user:{id},username:'legacy',demo:false})},users.legacy);
 await offline.waitForFunction(()=>document.querySelector('#forumStatus').textContent.includes('no está disponible'));
 assert.equal(await offline.locator('#accessScreen').isVisible(),false);
 await alice.evaluate(()=>window.delayForumResponse=250);await fill(alice,'Publicación durante salida');await alice.locator('#forumSubmitButton').click();await alice.locator('#logoutButton').click();
 await alice.waitForTimeout(350);assert.equal(await alice.locator('.comment-card').count(),0);assert.equal(await alice.locator('#forumEditor .ql-editor').innerText(),'');
 assert.deepEqual(errors,[]);assert.deepEqual(externals,[]);
 console.log('PASS forum: real SQL/RLS + Quill, bigint IDs, first-post gate, reply trees, formatting, private upload/download, retries, pagination, mobile/desktop, demo and logout isolation.');
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{if(browser)await browser.close();server.close();if(db)await db.close()});
