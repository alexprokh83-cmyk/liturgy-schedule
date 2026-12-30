import {createClient} from '@supabase/supabase-js';
import {loadEnvironment} from './env.mjs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const env=loadEnvironment(root);
const url=String(env.VITE_SUPABASE_URL||'').trim().replace(/\/+$/,'');
const key=String(env.VITE_SUPABASE_ANON_KEY||env.VITE_SUPABASE_PUBLISHABLE_KEY||'').trim();
const email=String(env.SUPABASE_TEST_EMAIL||'').trim();
const password=String(env.SUPABASE_TEST_PASSWORD||'');

if(!url||!key){console.error('Нет VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (.env).');process.exit(1);}
if(!email||!password){console.error('Для проверки задайте SUPABASE_TEST_EMAIL и SUPABASE_TEST_PASSWORD в .env (не коммитить).');process.exit(1);}

const supabase=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const auth=await supabase.auth.signInWithPassword({email,password});
if(auth.error){
  console.error('ОШИБКА signInWithPassword:',auth.error.message);
  process.exitCode=1;
  process.exit();
}
console.log('OK  signInWithPassword: сессия получена, пользователь '+auth.data.user?.email);

// Non-fatal schema check: quota/state/wine fields are enabled by 2026_annual_quota.sql.
const quotaCheck=await supabase.from('churches').select('annual_quota,default_wine,state').limit(1);
if(quotaCheck.error?.code==='42703')console.log('INFO annual_quota/default_wine/state: колонок ещё нет — выполните 2026_annual_quota.sql');
else if(quotaCheck.error)console.log('INFO annual_quota/default_wine/state: '+quotaCheck.error.message);
else console.log('OK  annual_quota/default_wine/state: колонки доступны');

const auditCheck=await supabase.from('audit_log').select('id').limit(1);
if(auditCheck.error?.code==='PGRST205'||/audit_log/i.test(auditCheck.error?.message||''))console.log('INFO audit_log: таблицы ещё нет — выполните 2026_audit_log.sql');
else if(auditCheck.error)console.log('INFO audit_log: '+auditCheck.error.message);
else console.log('OK  audit_log: таблица доступна');

const calendarCheck=await supabase.from('calendar_reference').select('id').limit(1);
if(calendarCheck.error?.code==='PGRST205'||/calendar_reference/i.test(calendarCheck.error?.message||''))console.log('INFO calendar_reference: таблицы ещё нет — выполните 2026_calendar_reference.sql');
else if(calendarCheck.error)console.log('INFO calendar_reference: '+calendarCheck.error.message);
else console.log('OK  calendar_reference: таблица доступна');

const colorRequiredCheck=await supabase.from('service_catalog').select('color_required').limit(1);
if(colorRequiredCheck.error?.code==='42703')console.log('INFO service_catalog.color_required: колонки ещё нет — выполните 2026_blessing_validation.sql');
else if(colorRequiredCheck.error?.code==='PGRST205'||/service_catalog/i.test(colorRequiredCheck.error?.message||''))console.log('INFO service_catalog: таблицы ещё нет — выполните 2026_service_catalog.sql');
else if(colorRequiredCheck.error)console.log('INFO service_catalog.color_required: '+colorRequiredCheck.error.message);
else console.log('OK  service_catalog.color_required: колонка доступна');

const quickAddCheck=await supabase.from('service_catalog').select('quick_add').limit(1);
if(quickAddCheck.error?.code==='42703')console.log('INFO service_catalog.quick_add: колонки ещё нет — выполните 2026_quick_add_types.sql');
else if(quickAddCheck.error?.code==='PGRST205'||/service_catalog/i.test(quickAddCheck.error?.message||''))console.log('INFO service_catalog: таблицы ещё нет — выполните 2026_service_catalog.sql');
else if(quickAddCheck.error)console.log('INFO service_catalog.quick_add: '+quickAddCheck.error.message);
else console.log('OK  service_catalog.quick_add: колонка доступна');

const quotaCategoryCheck=await supabase.from('churches').select('quota_category').limit(1);
if(quotaCategoryCheck.error?.code==='42703')console.log('INFO quota_category: колонки ещё нет — выполните 2026_quota_categories.sql');
else if(quotaCategoryCheck.error)console.log('INFO quota_category: '+quotaCategoryCheck.error.message);
else console.log('OK  quota_category: колонка доступна');

const quotaCatalogCheck=await supabase.from('quota_category_catalog').select('category,quota').order('category');
if(quotaCatalogCheck.error?.code==='PGRST205'||/quota_category_catalog/i.test(quotaCatalogCheck.error?.message||''))console.log('INFO quota_category_catalog: таблицы ещё нет — выполните 2026_quota_categories.sql');
else if(quotaCatalogCheck.error)console.log('INFO quota_category_catalog: '+quotaCatalogCheck.error.message);
else console.log('OK  quota_category_catalog: строк '+quotaCatalogCheck.data.length);

const quotaSnapshotsCheck=await supabase.from('quota_snapshots').select('id').limit(1);
if(quotaSnapshotsCheck.error?.code==='PGRST205'||/quota_snapshots/i.test(quotaSnapshotsCheck.error?.message||''))console.log('INFO quota_snapshots: таблицы ещё нет — выполните 2026_quota_categories.sql');
else if(quotaSnapshotsCheck.error)console.log('INFO quota_snapshots: '+quotaSnapshotsCheck.error.message);
else console.log('OK  quota_snapshots: таблица доступна');

const checks=[
  ['GET /rest/v1/churches (JWT)',()=>supabase.from('churches').select('id,name').order('id').limit(3)],
  ['GET /rest/v1/rules (JWT)',()=>supabase.from('rules').select('id,feast').order('id').limit(3)],
  ['GET /rest/v1/schedule_entries (JWT)',()=>supabase.from('schedule_entries').select('id,date,status').order('id').limit(3)],
  ['GET /rest/v1/church_service_days (JWT)',()=>supabase.from('church_service_days').select('*').limit(3)],
  ['RPC church_stats(2027, today) (JWT)',()=>supabase.rpc('church_stats',{p_year:2027,p_as_of:new Date().toISOString().slice(0,10)})]
];
let failed=false;
for(const [label,run] of checks){
  try{
    const result=await run();
    if(result.error){
      failed=true;
      console.error('FAIL '+label+' -> HTTP '+(result.status??'?')+': '+result.error.message);
    }else{
      console.log('OK   '+label+' -> HTTP '+(result.status??'200')+' ('+(Array.isArray(result.data)?result.data.length:0)+' строк)');
    }
  }catch(err){
    failed=true;console.error('FAIL '+label+': '+(err?.message||err));
  }
}
if(failed){
  console.error('\nЕсли GET вернул 401/403: выполните supabase_access.sql в SQL Editor (RLS-политики + GRANT для authenticated, отзыв доступа у anon).');
  process.exitCode=1;
}else{
  console.log('\nВсе проверки пройдены: после signInWithPassword запросы возвращают 200, не 401.');
}
await supabase.auth.signOut();
