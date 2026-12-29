import {mkdir,copyFile,writeFile,rm,access,readFile,cp} from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
import {loadEnvironment} from './scripts/env.mjs';
import {buildVendor} from './scripts/build-vendor.mjs';

const root=dirname(fileURLToPath(import.meta.url)),out=join(root,'cloud-site');
const env=loadEnvironment(root);
const url=String(env.VITE_SUPABASE_URL||'').trim().replace(/\/+$/,'');
const anonKey=String(env.VITE_SUPABASE_ANON_KEY||env.VITE_SUPABASE_PUBLISHABLE_KEY||'').trim();
if(!/^https:\/\/[^/]+\.supabase\.co$/.test(url))throw Error('VITE_SUPABASE_URL должен иметь вид https://<project-ref>.supabase.co');
if(!anonKey)throw Error('Не задан VITE_SUPABASE_ANON_KEY (publishable/anon ключ). Скопируйте .env.example в .env и заполните.');
if(/^sb_secret_|service_role/i.test(anonKey))throw Error('В клиентскую сборку попал service_role/секретный ключ. Используйте только anon/publishable ключ.');

await buildVendor();

const files=['index.html','app.mjs','core.mjs','style.css',join('vendor','supabase-js.mjs'),join('vendor','html2canvas.mjs'),join('vendor','docx.mjs')];
for(const optional of ['_headers','robots.txt','favicon.svg']){
  try{await access(join(root,optional),constants.F_OK);files.push(optional);}catch{}
}

await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
for(const file of files){
  const destination=join(out,file);
  await mkdir(dirname(destination),{recursive:true});
  await copyFile(join(root,file),destination);
}
await cp(join(root,'assets'),join(out,'assets'),{recursive:true});
await writeFile(join(out,'config.mjs'),'export const config = '+JSON.stringify({
  url,anonKey,cloud:true
},null,2)+';\n','utf8');

// Safety net: the built client must never contain a service-role secret.
for(const file of files.filter(name=>/\.(mjs|js|html|json)$/.test(name))){
  const text=await readFile(join(out,file),'utf8');
  if(/sb_secret_[A-Za-z0-9_-]+/.test(text))throw Error('В сборке обнаружен секретный ключ: '+file);
}
console.log('Облачная сборка готова: '+out);
console.log('Supabase URL: '+url);
console.log('Ключ: publishable/anon (не service_role)');
