import {createClient} from '@supabase/supabase-js';
import {loadEnvironment} from './env.mjs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,join} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const env=loadEnvironment(root);
const url=String(env.VITE_SUPABASE_URL||'').trim().replace(/\/+$/,'');
const key=String(env.VITE_SUPABASE_ANON_KEY||env.VITE_SUPABASE_PUBLISHABLE_KEY||'').trim();
const email=String(env.SUPABASE_TEST_EMAIL||'').trim();
const password=String(env.SUPABASE_TEST_PASSWORD||'');
if(!url||!key){console.error('Нет VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (.env).');process.exit(1);}
if(!email||!password){console.error('Для резервной копии задайте SUPABASE_TEST_EMAIL и SUPABASE_TEST_PASSWORD в .env (не коммитить).');process.exit(1);}

const specs=[
  ['churches','id'],
  ['rules','id'],
  ['schedule_entries','id'],
  ['service_catalog','id'],
  ['color_catalog','code'],
  ['district_catalog','name'],
  ['church_kind_catalog','name'],
  ['quota_category_catalog','category'],
  ['quota_snapshots','id'],
  ['schedule_blessings','year,month'],
  ['calendar_reference','ref_date,calendar_style'],
  ['audit_log','id']
];
const supabase=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const auth=await supabase.auth.signInWithPassword({email,password});
if(auth.error){console.error('Ошибка входа:',auth.error.message);process.exit(1);}

async function allRows(table,order){
  const rows=[];
  for(let from=0;;from+=1000){
    let query=supabase.from(table).select('*');
    for(const col of order.split(','))query=query.order(col.trim(),{ascending:true});
    const {data,error}=await query.range(from,from+999);
    if(error)throw error;
    rows.push(...data);
    if(data.length<1000)return rows;
  }
}
const tables={};
for(const [table,order] of specs){
  try{tables[table]=await allRows(table,order);}
  catch(e){tables[table]={error:e?.message||String(e)};}
}
const counts={};for(const [table,rows] of Object.entries(tables))counts[table]=Array.isArray(rows)?rows.length:null;
const now=new Date();
const stamp=now.toISOString().slice(0,10)+'-'+String(now.getHours()).padStart(2,'0')+String(now.getMinutes()).padStart(2,'0');
const payload={format:'liturgy-backup',version:1,exported_at:now.toISOString(),source:'supabase',project:url,note:'Application data only. Supabase Auth users, schema and secrets are not included.',counts,data:tables};
const dir=join(root,'backups');mkdirSync(dir,{recursive:true});
const file=join(dir,'liturgy-backup-'+stamp+'.json');
writeFileSync(file,JSON.stringify(payload,null,2),'utf8');
console.log('Резервная копия: '+file);
console.log('Таблицы: '+JSON.stringify(counts));
await supabase.auth.signOut();
