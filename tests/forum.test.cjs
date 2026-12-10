const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../forum-content.js');
const content=globalThis.PLANNEForumContent;
test('rich document accepts supported formatting and requires matching nonempty plain text',()=>{
  assert.equal(content.validDocument({ops:[{insert:'Hola',attributes:{bold:true,link:'https://planne.dev'}},{insert:'\n'}]},'Hola'),true);
  for(const document of [{ops:[{insert:{image:'https://external.test'}}]}, {ops:[{insert:'Hola',attributes:{link:'javascript:alert(1)'}}]},
    {ops:[{insert:'Hola',attributes:{link:'https://user:pass@host.test'}}]}, {ops:[{insert:'Hola',attributes:{onclick:'alert(1)'}}]},
    {ops:[{insert:'Hola',attributes:null}]}, {ops:[{insert:'Hola',retain:4}]}, {ops:[{insert:' '}]}, {ops:[{insert:'x'.repeat(10001)}]}]){
    assert.equal(content.validDocument(document,'Hola'),false);
  }
  assert.equal(content.validDocument({ops:[{insert:'otro\n'}]},'Hola'),false);
  assert.equal(content.validDocument({ops:[{insert:'\n'}]},''),false);
});
test('file validation has explicit size/type limits and safe display names',()=>{
  const file=content.fileInfo({name:'../../foto.png',type:'image/png',size:512});
  assert.equal(file.extension,'png');assert.ok(!/[\\/]/.test(file.file_name));
  for(const sample of [{name:'x.svg',type:'image/svg+xml',size:5},{name:'x.exe',type:'application/x-msdownload',size:5},
    {name:'x.pdf',type:'application/pdf',size:10485761},{name:'x.txt',type:'text/plain',size:0},
    {name:'malware.exe',type:'image/png',size:5}])assert.throws(()=>content.fileInfo(sample));
  assert.equal(content.fileInfo({name:'documento.DOCX',type:'',size:32}).extension,'docx');
  assert.equal(content.safeUrl('data:text/html,<script>alert(1)</script>'),null);
});
