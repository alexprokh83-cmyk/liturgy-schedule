import {readFileSync} from 'node:fs';
import {createClient} from '@supabase/supabase-js';
import {loadEnvironment} from './env.mjs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';

// One-off admin import of the 200-row 2026 archive (including the two
// 2026 -> 2027 transition rows) through the authenticated RLS role.
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const env=loadEnvironment(root);
const url=String(env.VITE_SUPABASE_URL||'').trim().replace(/\/+$/,'');
const key=String(env.VITE_SUPABASE_ANON_KEY||env.VITE_SUPABASE_PUBLISHABLE_KEY||'').trim();
const email=String(env.SUPABASE_TEST_EMAIL||'').trim();
const password=String(env.SUPABASE_TEST_PASSWORD||'');
if(!url||!key||!email||!password){console.error('Нужны VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_TEST_EMAIL и SUPABASE_TEST_PASSWORD в .env');process.exit(1);}

const seed=JSON.parse(readFileSync(resolve(root,'seed.json'),'utf8'));
const supabase=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const auth=await supabase.auth.signInWithPassword({email,password});
if(auth.error){console.error('Ошибка входа: '+auth.error.message);process.exit(1);}
console.log('Вход выполнен: '+(auth.data.user?.email||email));

const existing={
  ids:new Set(),
  occupied:new Set()
};
const slot=e=>[e.date,e.time,e.church_id||'',e.service_type].join('|');
for(let from=0;;from+=500){
  const {data,error}=await supabase.from('schedule_entries')
    .select('id,date,time,church_id,service_type,status').order('id').range(from,from+499);
  if(error){console.error('Не удалось прочитать schedule_entries: '+error.message);process.exit(1);}
  for(const row of data){
    existing.ids.add(row.id);
    if(row.status!=='cancelled'&&row.church_id)existing.occupied.add(slot(row));
  }
  if(data.length<500)break;
}
const fresh=[];
for(const row of seed.archive){
  if(existing.ids.has(row.id))continue;
  if(row.church_id&&existing.occupied.has(slot(row)))continue;
  fresh.push({...row,parent_id:null});
  if(row.church_id)existing.occupied.add(slot(row));
}
if(!fresh.length){console.log('Новых архивных строк нет.');await supabase.auth.signOut();process.exit(0);}
for(let from=0;from<fresh.length;from+=100){
  const {error}=await supabase.from('schedule_entries').upsert(fresh.slice(from,from+100),{onConflict:'id',ignoreDuplicates:false});
  if(error){console.error('Ошибка импорта: '+error.message);process.exit(1);}
}
const {count,error}=await supabase.from('schedule_entries').select('id',{count:'exact',head:true});
if(error){console.error('Импорт выполнен, но не удалось пересчитать строки: '+error.message);}
else console.log('Импортировано строк: '+fresh.length+'. Всего в schedule_entries: '+count);
await supabase.auth.signOut();
