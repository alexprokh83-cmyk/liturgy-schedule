import {STATUSES,TYPES,LITURGY,iso,shortDate,stats,generate,syncChildren,quotaLimit,upcomingMandatoryService,BINDING_LABELS,OBLIGATION_LABELS,CHURCH_STATUSES} from './core.mjs';
import {config} from './config.mjs';
import {createClient} from './vendor/supabase-js.mjs';

const app=document.querySelector('#app'), modal=document.querySelector('#modal');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option=(v,label,selected,cls='')=>'<option value="'+esc(v)+'" '+(String(v)===String(selected)?'selected':'')+(cls?' class="'+esc(cls)+'"':'')+'>'+esc(label)+'</option>';
const today=iso(new Date());
let year=Math.max(2027,Number(today.slice(0,4))), month=1, page='schedule', mode='local', search='', stateFilter='all', data;
let cloudError='', accessMessage='', loginError='', loginEmail='';
let authSession=null, supabase=null, cloudState=config.cloud?'checking':'local', cloudLoaded=false, cloudLoadPromise=null;
let warningDays=45, churchExtrasPresent=true, editing=null, candidateIds=[], wineTouched=false;
let audit=[], auditAvailable=false, auditError='', auditSection='all', auditUser='all', auditSearch='';
try{const saved=Number(localStorage.getItem('liturgy-warning-days-v1'));if(Number.isFinite(saved)&&saved>=1&&saved<=365)warningDays=Math.round(saved);}catch{}
const authKey=()=>config.anonKey||config.publishableKey||'';
const emptyData=()=>({churches:[],rules:[],entries:[]});
let seed=config.cloud?{churches:[],rules:[],archive:[]}:await (await fetch('/seed.json')).json();
const storageKey='liturgy-workspace-v1';
try{data=config.cloud?emptyData():JSON.parse(localStorage.getItem(storageKey))||{churches:seed.churches,rules:seed.rules,entries:[]};}
catch{data=config.cloud?emptyData():{churches:seed.churches,rules:seed.rules,entries:[]};}
const church=id=>data.churches.find(c=>c.id===id);
const monthNames=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const week=['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота'];
const weekday=s=>week[new Date(s+'T12:00:00Z').getUTCDay()];
const uid=()=>crypto.randomUUID();
const monthPrefix=()=>year+'-'+String(month).padStart(2,'0');
const lastLabel=value=>value?shortDate(value):'нет данных';
const slotKey=e=>[e.date,e.time,e.church_id||'',e.service_type].join('|');
let toastTimer;
function toast(s){const el=document.querySelector('#toast');el.textContent=s;el.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('visible'),4200);}
function error(e){toast(e.message||String(e));}
function setWarningDays(value){const n=Math.max(1,Math.min(365,Math.round(Number(value)||45)));warningDays=n;try{localStorage.setItem('liturgy-warning-days-v1',String(n));}catch{}return n;}
function quotaFor(c){if(!churchExtrasPresent)return 3;return quotaLimit(c);}
function quotaText(c,count){const q=quotaFor(c);return q===null?count+' · без квоты':count+' / '+q;}
function quotaExhausted(c,count){const q=quotaFor(c);return q!==null&&count>=q;}
function wineFor(c){if(!churchExtrasPresent)return 1;const n=Number(c?.default_wine);return Number.isFinite(n)?Math.max(0,Math.min(10,Math.round(n))):1;}
function churchState(c){const s=churchExtrasPresent?(c?.state||'active'):'active';return CHURCH_STATUSES[s]?s:'active';}
function stateLabel(c){return CHURCH_STATUSES[churchState(c)];}
function stateBadge(c){const s=churchState(c);return '<span class="state-badge state-'+s+'">'+esc(CHURCH_STATUSES[s])+'</span>';}
function entryDate(){return modal.querySelector('[name="date"]')?.value||monthPrefix()+'-01';}
function statsFor(c,date){return stats(c.id,data.entries,Number(date.slice(0,4))||year,today);}
function warningText(w){if(!w)return '';const what=w.kind==='rule'?'обязательная служба':'запланированная служба';return 'Через '+w.days+' дн. '+what+' ('+shortDate(w.date)+')';}
function warningCompact(w){return '⚠ '+w.days+' дн. ('+shortDate(w.date).slice(0,5)+')';}
function upcomingFor(c,date){return upcomingMandatoryService(c.id,date,warningDays,data.rules,data.entries,editing?.id||null);}
function candidateLabel(c){
  const date=entryDate(), s=statsFor(c,date), w=upcomingFor(c,date);
  const parts=[quotaText(c,s.count)];
  if(quotaExhausted(c,s.count))parts.push('квота исчерпана');
  parts.push(lastLabel(s.last));
  if(w)parts.push(warningCompact(w));
  const status=churchState(c)==='active'?'':' · '+CHURCH_STATUSES[churchState(c)];
  return c.name+status+' · '+parts.join(' · ');
}
function optionClass(c,date){
  const s=statsFor(c,date);
  return quotaExhausted(c,s.count)?'exhausted':'';
}
function migrationNotice(){
  if(!config.cloud||churchExtrasPresent)return '';
  return '<div class="notice warn"><b>Новые параметры храмов пока не активны.</b> В базе нет колонок <code>annual_quota</code>, <code>default_wine</code>, <code>state</code>. Выполните <code>2026_annual_quota.sql</code> в Supabase SQL Editor — после этого включится квота 3, вино 1 и статусы храмов.</div>';
}

// ---------- Audit log ----------
const AUDIT_SECTIONS={churches:'Храмы',rules:'Правила',entries:'График'};
const AUDIT_FIELDS={
  churches:{name:'Название',address:'Адрес',kind:'Тип объекта',notes:'Примечание',district:'Благочиние',annual_quota:'Годовая квота',default_wine:'Вино по умолчанию',state:'Состояние'},
  rules:{binding:'Привязка',key:'Дата/ключ',feast:'Праздник',level:'Уровень',service_type:'Тип службы',time:'Время',vigil:'Всенощная накануне',church_id:'Храм',obligation:'Обязательность',notes:'Примечание',easter_offset:'Смещение от Пасхи',reviewed:'Проверено'},
  entries:{date:'Дата',time:'Время',church_id:'Храм',service_type:'Тип службы',color:'Цвет облачения',wine:'Вино',reading:'Чтение',notes:'Примечание',status:'Статус',feast:'Праздник',candidates:'Кандидаты',source:'Источник',rule_id:'ID правила',parent_id:'Родительская запись'}
};
function auditValue(table,field,value){
  if(field==='state')return CHURCH_STATUSES[value]||value||'—';
  if(field==='status')return STATUSES[value]||value||'—';
  if(field==='binding')return BINDING_LABELS[value]||value||'—';
  if(field==='obligation')return OBLIGATION_LABELS[value]||value||'—';
  if(field==='church_id')return value?(church(value)?.name||value):'—';
  if(field==='candidates')return (Array.isArray(value)?value:[]).map(id=>church(id)?.name||id).join(', ')||'—';
  if(field==='vigil'||field==='reviewed')return value?'Да':'Нет';
  if(field==='date')return shortDate(value);
  if(field==='annual_quota')return value==null?'без лимита':String(value);
  if(value==null||value==='')return '—';
  if(typeof value==='string'&&value.length>120)return value.slice(0,117)+'…';
  return String(value);
}
function auditEntity(table,row){
  if(table==='churches')return row.name||row.id;
  if(table==='rules')return row.feast||row.id;
  return [shortDate(row.date),row.time,row.service_type].filter(Boolean).join(' · ');
}
function auditChangeMap(table,oldRow,newRow){
  const out={};
  for(const key of new Set([...Object.keys(oldRow||{}),...Object.keys(newRow||{})])){
    if(key==='id')continue;
    if(JSON.stringify(oldRow?.[key])!==JSON.stringify(newRow?.[key]))out[key]={from:oldRow?.[key]??null,to:newRow?.[key]??null};
  }
  return out;
}
function auditDiffText(table,oldRow,newRow){
  const labels=AUDIT_FIELDS[table]||{}, parts=[];
  for(const key of new Set([...Object.keys(oldRow||{}),...Object.keys(newRow||{})])){
    if(key==='id')continue;
    if(JSON.stringify(oldRow?.[key])===JSON.stringify(newRow?.[key]))continue;
    parts.push((labels[key]||key)+': '+auditValue(table,key,oldRow?.[key])+' → '+auditValue(table,key,newRow?.[key]));
  }
  return parts.join('; ');
}
function auditCreateText(table,row){
  const labels=AUDIT_FIELDS[table]||{};
  const keys=table==='churches'?['address','annual_quota','default_wine','state']:table==='rules'?['key','obligation','service_type','church_id']:['status','church_id','wine','time'];
  return keys.map(key=>(labels[key]||key)+': '+auditValue(table,key,row[key])).join('; ');
}
function buildAuditEvents(prev,next){
  const events=[];
  for(const [key,table] of [['churches','churches'],['rules','rules'],['entries','schedule_entries']]){
    const oldMap=new Map((prev[key]||[]).map(r=>[r.id,r])), newMap=new Map((next[key]||[]).map(r=>[r.id,r]));
    for(const row of next[key]||[]){
      const old=oldMap.get(row.id);
      if(!old){
        events.push({section:AUDIT_SECTIONS[key],action:'создано',entity_id:row.id,entity_name:auditEntity(table,row),detail:auditCreateText(table,row),changes:auditChangeMap(table,{},row)});
        continue;
      }
      const detail=auditDiffText(table,old,row);
      if(detail)events.push({section:AUDIT_SECTIONS[key],action:'изменено',entity_id:row.id,entity_name:auditEntity(table,row),detail,changes:auditChangeMap(table,old,row)});
    }
    for(const old of prev[key]||[])if(!newMap.has(old.id))events.push({section:AUDIT_SECTIONS[key],action:'удалено',entity_id:old.id,entity_name:auditEntity(table,old),detail:'Удалена запись',changes:{}});
  }
  return events;
}
async function loadAudit(){
  auditError='';
  if(!config.cloud||mode!=='supabase'||!authSession){audit=[];auditAvailable=false;return;}
  try{
    audit=await api('audit_log','GET',null,'?select=*&order=created_at.desc&limit=1000');
    auditAvailable=true;
  }catch(e){
    audit=[];auditAvailable=false;
    auditError=e.status===404?'Журнал действий ещё не создан. Выполните 2026_audit_log.sql.':e.message;
  }
}
async function logAudit(events){
  if(!config.cloud||mode!=='supabase'||!auditAvailable||!authSession?.user?.email||!events.length)return;
  const user=authSession.user;
  const payload=events.map(e=>({user_id:user.id,user_email:user.email,section:e.section,action:e.action,entity_id:e.entity_id??null,entity_name:e.entity_name||'',detail:e.detail||'',changes:e.changes||{}}));
  try{
    await api('audit_log','POST',payload,'','return=minimal');
    const stamp=new Date().toISOString();
    audit=[...payload.map((e,i)=>({...e,id:'local-'+Date.now()+'-'+i,created_at:stamp})),...audit].slice(0,1000);
  }catch(e){
    auditAvailable=false;
    auditError=e.status===404?'Журнал действий ещё не создан. Выполните 2026_audit_log.sql.':e.message;
  }
}

// ---------- Supabase Auth ----------
function authMarkup(body,title='График богослужений',subtitle='Епархиальный рабочий кабинет'){
  return '<div class="authpage"><div class="authcard"><div class="authcrest"><img src="./assets/gerb.webp" alt="Герб Запорожской епархии"></div>'+
    '<div class="authhead"><div class="eyebrow">ЗАПОРОЖСКАЯ ЕПАРХИЯ</div><h1>'+esc(title)+'</h1><p>'+esc(subtitle)+'</p></div>'+body+
    '<p class="authfoot">Запорожская епархия</p></div></div>';
}
function renderSplash(label='Проверяем сессию…'){
  app.innerHTML=authMarkup('<div class="authloading"><span class="spinner"></span>'+esc(label)+'</div>','График богослужений','Готовим рабочее место');
}
function renderConfigError(){
  app.innerHTML=authMarkup('<div class="authmsg error" role="alert">'+esc(cloudError||'Подключение к Supabase не настроено.')+'</div>'+
    '<div class="authactions"><button class="primary" data-action="reload">Повторить</button></div>',
    'Нет подключения к данным','Проверьте переменные окружения облачной сборки и доступ к Supabase');
}
function authErrorText(err){
  const m=err?.message||String(err||'');
  if(/invalid login credentials/i.test(m))return 'Неверный email или пароль.';
  if(/email not confirmed/i.test(m))return 'Email не подтверждён. Подтвердите адрес в письме Supabase.';
  if(/rate limit|too many/i.test(m))return 'Слишком много попыток входа. Повторите через несколько минут.';
  if(/failed to fetch|networkerror|fetch failed/i.test(m))return 'Нет связи с Supabase. Проверьте интернет и адрес проекта.';
  if(/user not found/i.test(m))return 'Пользователь с таким email не найден.';
  return m||'Не удалось войти.';
}
function renderLogin(){
  app.innerHTML=authMarkup(
    '<form id="loginform" class="authform" autocomplete="on">'+
    (loginError?'<div class="authmsg error" role="alert">'+esc(loginError)+'</div>':'')+
    '<label>Email<input name="email" id="login-email" type="email" required autocomplete="username" value="'+esc(loginEmail)+'" placeholder="name@example.com"></label>'+
    '<label>Пароль<input name="password" id="login-password" type="password" required autocomplete="current-password"></label>'+
    '<button class="primary authsubmit" id="login-submit" type="submit">Войти</button>'+
    '<p class="authhint">Доступ только для сотрудников, которым выдан аккаунт. Регистрация в приложении не предусмотрена.</p>'+
    '</form>','Вход в кабинет','После входа данные графика загрузятся из Supabase');
  const form=document.querySelector('#loginform');
  form.onsubmit=async ev=>{
    ev.preventDefault();
    const f=new FormData(form);
    const email=String(f.get('email')||'').trim(), password=String(f.get('password')||'');
    loginEmail=email;
    if(!email||!password){loginError='Введите email и пароль.';renderLogin();return;}
    loginError='';
    const submit=document.querySelector('#login-submit'); submit.disabled=true; submit.textContent='Вход…';
    try{
      if(!supabase)throw Error('Клиент Supabase не инициализирован.');
      const {data:result,error:authError}=await supabase.auth.signInWithPassword({email,password});
      if(authError)throw authError;
      authSession=result.session||null;
      if(authSession){loginEmail='';await loadCloud();}
      else{loginError='Не удалось получить сессию. Попробуйте ещё раз.';renderLogin();}
    }catch(err){loginError=authErrorText(err);renderLogin();}
  };
  document.querySelector('#login-email')?.focus();
}
async function signOut(){
  try{if(supabase)await supabase.auth.signOut();}catch{}
  authSession=null; cloudLoaded=false; cloudState='signedOut'; data=emptyData(); mode='local'; accessMessage=''; loginError=''; loginEmail=''; editing=null; candidateIds=[]; audit=[]; auditAvailable=false; auditError='';
  if(modal.open)modal.close();
  render();toast('Вы вышли из кабинета');
}
async function checkAccess(){
  if(!authSession)return;
  try{await api('churches','GET',null,'?select=id&limit=1');accessMessage='HTTP 200 — доступ к Supabase подтверждён активной сессией.';}
  catch(e){accessMessage='Проверка не прошла'+(e.status?' (HTTP '+e.status+')':'')+': '+e.message;}
  render();
}

// ---------- Supabase REST ----------
function supabaseHeaders(extra={}){
  const token=authSession?.access_token;
  return {apikey:authKey(),...(token?{Authorization:'Bearer '+token}:{}),...extra};
}
async function api(table,method='GET',body=null,query='',prefer=null){
  if(!config.url||!authKey())throw Error('Не настроены VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY.');
  for(let attempt=0;attempt<2;attempt++){
    const token=authSession?.access_token;
    if(config.cloud&&!token)throw Error('Сессия не найдена. Войдите снова.');
    const headers=supabaseHeaders({'Content-Type':'application/json'});
    if(method==='POST')headers.Prefer=prefer||'resolution=merge-duplicates,return=minimal';
    const res=await fetch(config.url+'/rest/v1/'+table+query,{method,headers,...(body?{body:JSON.stringify(body)}:{})});
    if(res.status===401&&attempt===0&&supabase){
      const {data,error}=await supabase.auth.refreshSession();
      if(!error&&data.session){authSession=data.session;continue;}
    }
    if(!res.ok){
      let detail='';
      try{const text=await res.text();const payload=JSON.parse(text);detail=payload.message||payload.error_description||payload.msg||'';}catch{}
      const err=Error('Supabase: запрос не выполнен ('+res.status+').'+(detail?' '+detail:''));err.status=res.status;throw err;
    }
    return method==='GET'?res.json():null;
  }
  throw Error('Supabase: не удалось подтвердить сессию (401).');
}
async function allRows(table){
  let rows=[];
  for(let offset=0;;offset+=500){
    const batch=await api(table,'GET',null,'?select=*&order=id&limit=500&offset='+offset);
    rows.push(...batch);if(batch.length<500)return rows;
  }
}
async function commit(next,auditSummary=null){
  if(config.cloud&&mode!=='supabase')throw Error('Облачные данные недоступны.');
  if(mode==='supabase'){
    for(const [key,table] of [['churches','churches'],['rules','rules'],['entries','schedule_entries']]){
      const old=new Map(data[key].map(x=>[x.id,JSON.stringify(x)]));
      const changed=next[key].filter(x=>old.get(x.id)!==JSON.stringify(x));
      for(let i=0;i<changed.length;i+=100)await api(table,'POST',changed.slice(i,i+100));
    }
  }else localStorage.setItem(storageKey,JSON.stringify(next));
  const events=config.cloud&&mode==='supabase'&&auditAvailable
    ?(auditSummary?[{...auditSummary}]:buildAuditEvents(data,next))
    :[];
  data=next;
  if(events.length)await logAudit(events);
  render();
}
const clone=()=>structuredClone(data);
async function loadCloud(){
  if(cloudLoadPromise)return cloudLoadPromise;
  cloudLoadPromise=(async()=>{
    if(!authSession){cloudState='signedOut';render();return;}
    cloudState='loading';cloudError='';render();
    try{
      const [churches,rules,entries]=await Promise.all(['churches','rules','schedule_entries'].map(allRows));
      data={churches,rules,entries};mode='supabase';cloudLoaded=true;cloudState='ready';
      churchExtrasPresent=churches.length?['annual_quota','default_wine','state'].every(k=>Object.prototype.hasOwnProperty.call(churches[0],k)):true;
      await loadAudit();
      accessMessage='HTTP 200 — данные загружены с активной сессией.';
    }catch(e){
      cloudLoaded=false;cloudState='error';
      cloudError=e.status===401?'Сессия не подтверждена (HTTP 401). Войдите снова.'
        :e.status===403?'Вход выполнен, но у роли authenticated нет грантов на таблицы/представление (HTTP 403). Выполните supabase_access.sql в Supabase SQL Editor.'
        :(e.message||'Не удалось загрузить данные из Supabase.');
    }finally{cloudLoadPromise=null;render();}
  })();
  return cloudLoadPromise;
}
async function bootCloud(){
  if(!config.url||!authKey()){
    cloudState='error';cloudError='Не заданы VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY. Пересоберите сайт с файлом .env.';render();return;
  }
  supabase=createClient(config.url,authKey(),{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,storageKey:'liturgy-schedule-auth-v1'}});
  supabase.auth.onAuthStateChange((event,session)=>{
    authSession=session||null;
    if(event==='SIGNED_OUT'){cloudLoaded=false;cloudState='signedOut';data=emptyData();audit=[];auditAvailable=false;auditError='';if(modal.open)modal.close();render();return;}
    if(session&&(event==='INITIAL_SESSION'||event==='SIGNED_IN')&&!cloudLoaded&&cloudState!=='loading'){
      setTimeout(()=>{loadCloud().catch(error);},0);
    }
  });
  const {data:sessionData,error:sessionError}=await supabase.auth.getSession();
  authSession=sessionData?.session||null;
  if(sessionError&&!authSession){cloudState='error';cloudError=authErrorText(sessionError);render();return;}
  if(authSession)await loadCloud();
  else{cloudState='signedOut';render();}
}

// ---------- Layout ----------
function shell(content){
  const nav=[['schedule','▦','График'],['churches','⌂','Храмы'],['rules','◇','Правила'],['audit','◔','История'],['print','▤','Печать / PDF'],['settings','⚙','Подключение']];
  return '<div class="layout"><aside><div class="brand"><div class="brandmark"><img src="./assets/gerb-256.webp" alt="Герб Запорожской епархии"></div><div><strong>Богослужения</strong><small>Запорожская епархия</small></div></div>'+
    '<div class="navlabel">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>'+nav.map(([id,icon,label])=>
      '<button data-nav="'+id+'" class="navitem '+(page===id?'active':'')+'"><span>'+icon+'</span>'+label+'</button>').join('')+
    '</nav><div class="sidefoot"><i></i> '+(config.cloud?'Облачный кабинет':mode==='local'?'Локальное хранение':'Supabase')+
    (config.cloud&&authSession?.user?.email?'<span class="sideuser">'+esc(authSession.user.email)+'</span>':'')+
    '<small>Запорожская епархия</small></div></aside>'+
    '<main><div class="topbar"><span>Запорожская епархия</span><span class="topbar-right">'+
    (config.cloud&&authSession?.user?.email?'<span class="userpill" title="Вы вошли">'+esc(authSession.user.email)+'</span>':'')+
    '<span class="pill">'+(mode==='local'?'Локальная версия':'Supabase')+'</span></span></div>'+content+'</main></div>';
}
function header(kicker,title,subtitle,actions=''){
  return '<div class="pagehead"><div><div class="eyebrow">'+kicker+'</div><h1>'+title+'</h1><p>'+subtitle+'</p></div><div class="actions">'+actions+'</div></div>';
}
const button=(action,label,primary=false)=>'<button class="'+(primary?'primary':'secondary')+'" data-action="'+action+'">'+label+'</button>';
function filters(){
  return '<div class="filters"><label>Месяц<select id="month">'+monthNames.map((n,i)=>option(i+1,n,month)).join('')+
    '</select></label><label>Год<input id="year" type="number" min="1900" max="2099" value="'+year+'"></label></div>';
}
function rowsForMonth(){return data.entries.filter(e=>e.date.startsWith(monthPrefix())).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));}

// ---------- Pages ----------
function schedule(){
  const rows=rowsForMonth();
  const unresolved=rows.filter(e=>!e.church_id&&e.status!=='cancelled').length;
  const confirmed=rows.filter(e=>e.status==='confirmed').length;
  let html=header('ПЛАНИРОВАНИЕ','График богослужений','Назначения храмов и подготовка расписания.',
    button('new','+ Запись',true)+button('generate','Сформировать месяц'));
  html+=migrationNotice();
  html+='<div class="metrics"><div><small>Записей в месяце</small><strong>'+rows.length+'</strong></div><div><small>Без назначения</small><strong>'+unresolved+'</strong></div><div><small>Подтверждено</small><strong>'+confirmed+'</strong></div></div>';
  html+='<section class="panel">'+filters()+'<div class="tablewrap"><table><thead><tr><th>Дата</th><th>Время</th><th>Служба / праздник</th><th>Храм</th><th>Статус</th><th></th></tr></thead><tbody>';
  for(const e of rows){
    const c=e.church_id?church(e.church_id):null;
    const cstats=c?stats(c.id,data.entries,year,today):null;
    const exhausted=c&&quotaExhausted(c,cstats.count);
    html+='<tr><td><b>'+shortDate(e.date)+'</b><small>'+weekday(e.date)+'</small></td><td>'+esc(e.time)+'</td><td>'+esc(e.service_type)+'<small>'+esc(e.feast)+'</small></td><td>'+
      (c?esc(c.name)+(churchState(c)!=='active'?' '+stateBadge(c):'')+'<small>'+quotaText(c,cstats.count)+(exhausted?' · квота исчерпана':'')+' · '+esc(lastLabel(cstats.last))+'</small>':'<span class="muted">Не назначен</span>')+'</td><td><span class="status '+esc(e.status)+'">'+esc(STATUSES[e.status])+'</span></td><td><button class="textbutton" data-edit="'+esc(e.id)+'">Изменить</button></td></tr>';
  }
  html+='</tbody></table></div>';
  if(!rows.length)html+='<div class="empty"><div class="emptyicon">▦</div><h2>График пока пуст</h2><p>Сформируйте месяц по правилам или добавьте запись вручную.</p>'+button('generate','Сформировать месяц',true)+'</div>';
  return html+'</section>';
}
function churchPage(){
  return header('СПРАВОЧНИК','Храмы','Адреса, объекты и сведения для назначения.',button('new-church','+ Храм',true))+
    migrationNotice()+
    '<section class="panel"><div class="filters"><input id="search" placeholder="Поиск по названию и адресу" value="'+esc(search)+'">'+
    '<label>Состояние<select id="state-filter">'+option('all','Все',stateFilter)+Object.entries(CHURCH_STATUSES).map(([k,v])=>option(k,v,stateFilter)).join('')+'</select></label></div><div id="church-list">'+churchList()+'</div></section>';
}
function churchList(){
  const q=search.toLowerCase();
  return data.churches.filter(c=>(c.name+' '+c.address+' '+c.id).toLowerCase().includes(q)&&(stateFilter==='all'||churchState(c)===stateFilter)).map(c=>{
    const s=stats(c.id,data.entries,year,today), exhausted=quotaExhausted(c,s.count);
    return '<div class="listrow '+(exhausted?'quota-exhausted':'')+'"><div><b>'+esc(c.name)+'</b> '+stateBadge(c)+'<small>'+esc(c.address)+'</small></div><div class="listend"><small>'+quotaText(c,s.count)+(exhausted?' · квота исчерпана':'')+' · '+esc(lastLabel(s.last))+'</small><button class="textbutton" data-church="'+esc(c.id)+'">Изменить</button></div></div>';
  }).join('')||'<p class="muted pad">Ничего не найдено.</p>';
}
function rulePage(){
  const pending=data.rules.filter(r=>r.binding==='Переходящая'&&!r.reviewed).length;
  return header('СПРАВОЧНИК','Правила и праздники','Фиксированные даты и переходящие праздники.',button('new-rule','+ Правило',true))+
    '<section class="panel"><div class="filters"><span class="pill">'+data.rules.length+' правил</span><span class="muted">Переходящих на проверке: '+pending+'</span></div>'+
    data.rules.map(r=>'<div class="listrow"><div><b>'+esc(r.feast)+'</b><small>'+esc(r.key)+' · '+esc(OBLIGATION_LABELS[r.obligation]||r.obligation)+' · '+esc(church(r.church_id)?.name||'По месту')+'</small></div><button class="textbutton" data-rule="'+esc(r.id)+'">Изменить</button></div>').join('')+'</section>';
}
function auditWhen(value){
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return {date:'—',time:'—'};
  return {date:d.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}),time:d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})};
}
function auditList(){
  const q=auditSearch.trim().toLowerCase();
  const rows=audit.filter(a=>
    (auditSection==='all'||a.section===auditSection)&&
    (auditUser==='all'||a.user_email===auditUser)&&
    (!q||(a.entity_name+' '+a.action+' '+a.detail+' '+a.section+' '+a.user_email).toLowerCase().includes(q))
  );
  if(!rows.length)return '<div class="empty"><div class="emptyicon">◔</div><h2>Событий нет</h2><p>Изменения храмов, графика и правил будут появляться здесь.</p></div>';
  return '<div class="tablewrap"><table class="audit-table"><thead><tr><th>Дата</th><th>Время</th><th>Раздел</th><th>Действие</th><th>Конкретика</th><th>Пользователь</th></tr></thead><tbody>'+
    rows.map(a=>{const w=auditWhen(a.created_at);const action=[a.entity_name,a.action].filter(Boolean).join(' — ');
      return '<tr><td>'+esc(w.date)+'</td><td>'+esc(w.time)+'</td><td>'+esc(a.section)+'</td><td><b>'+esc(action)+'</b></td><td class="audit-detail">'+esc(a.detail||'—')+'</td><td>'+esc(a.user_email)+'</td></tr>';}).join('')+
    '</tbody></table></div>';
}
function auditPage(){
  if(!config.cloud)return header('ЖУРНАЛ','История действий','Кто, когда и что менял.')+
    '<section class="panel pad"><p class="muted">История действий ведётся в облачной версии кабинета. Локальный режим хранит данные только в этом браузере.</p></section>';
  const sections=[...new Set(audit.map(a=>a.section).filter(Boolean))].sort();
  const users=[...new Set(audit.map(a=>a.user_email).filter(Boolean))].sort();
  let html=header('ЖУРНАЛ','История действий','Кто, когда и что менял.',button('audit-refresh','Обновить'));
  if(!auditAvailable)html+='<div class="notice warn"><b>Журнал действий пока не создан.</b> '+esc(auditError||'Выполните 2026_audit_log.sql в Supabase SQL Editor.')+'</div>';
  else{
    html+='<div class="filters"><label>Раздел<select id="audit-section">'+option('all','Все',auditSection)+sections.map(s=>option(s,s,auditSection)).join('')+'</select></label>'+
      '<label>Пользователь<select id="audit-user">'+option('all','Все',auditUser)+users.map(u=>option(u,u,auditUser)).join('')+'</select></label>'+
      '<input id="audit-search" placeholder="Поиск по действию, объекту, конкретике" value="'+esc(auditSearch)+'"></div>';
  }
  html+='<section class="panel">'+(auditAvailable?'<div id="audit-list">'+auditList()+'</div>':'')+'</section>';
  if(auditAvailable)html+='<p class="muted audit-note">Показаны последние 1000 событий. Журнал доступен только авторизованным сотрудникам.</p>';
  return html;
}
function printPage(){
  const rows=rowsForMonth().filter(e=>e.status==='confirmed');
  return header('ДОКУМЕНТ','Печать графика','Предпросмотр подтверждённых назначений.',button('print','Печать / PDF',true)+button('export-csv','Скачать CSV'))+
    '<section class="panel printpanel">'+filters()+'<div class="printarea"><div class="printhead"><img class="printcrest" src="./assets/gerb-192.png" alt="Герб Запорожской епархии"><div class="printtitle">ЗАПОРОЖСКАЯ ЕПАРХИЯ</div></div><h2>График богослужений</h2><p>'+monthNames[month-1]+' '+year+'</p><div class="tablewrap"><table><thead><tr><th>Дата / День</th><th>Время</th><th>Тип службы</th><th>Храм и адрес</th><th>Цвет обл.</th><th>Вино</th><th>Чтение</th></tr></thead><tbody>'+
    rows.map(e=>{const c=church(e.church_id);return '<tr><td>'+shortDate(e.date)+'<br>'+weekday(e.date)+'</td><td>'+esc(e.time)+'</td><td>'+esc(e.service_type)+'</td><td>'+esc(c?.name||'Не назначен')+'<br>'+esc(c?.address||'')+'</td><td>'+esc(e.color)+'</td><td>'+e.wine+'</td><td>'+esc(e.reading)+'</td></tr>';}).join('')+
    '</tbody></table></div></div></section>';
}
function warningSettings(){
  return '<section class="panel pad"><h2>Предупреждения</h2><label>Горизонт предупреждений, дней<input id="warningdays-setting" type="number" min="1" max="365" value="'+warningDays+'"></label>'+
    '<p class="muted">Показывать ближайшую обязательную службу по правилам или уже запланированную запись для храма в пределах этого окна. Сохранение записи не блокируется.</p></section>';
}
function settings(){
  if(config.cloud)return header('ОБЛАЧНЫЙ КАБИНЕТ','Подключение','Данные графика хранятся в Supabase.')+
    migrationNotice()+
    warningSettings()+
    '<section class="panel pad"><h2>Аккаунт</h2><p>Текущий пользователь: <b>'+esc(authSession?.user?.email||'—')+'</b></p>'+
    '<p class="muted">Запросы выполняются с JWT-токеном активной сессии. Публичный ключ используется только как <code>apikey</code>.</p>'+
    (accessMessage?'<p class="accessline">'+esc(accessMessage)+'</p>':'')+
    '<div class="actions">'+button('check-access','Проверить доступ')+button('connect','Повторить подключение')+button('signout','Выйти')+'</div></section>'+
    '<section class="panel pad"><h2>Supabase</h2><p>'+esc(config.url)+'</p><p class="muted">'+
    (mode==='supabase'?'Данные загружены.':'Данные пока недоступны. '+esc(cloudError))+'</p></section>';
  return header('ДАННЫЕ','Хранение и подключение','Локальный демонстрационный режим.')+
    warningSettings()+
    '<section class="panel pad"><h2>Локальные данные</h2><p>Текущий источник — этот браузер. Данные сохраняются только на этом устройстве.</p>'+
    '<p class="muted">Для совместной работы откройте облачную сборку и войдите по email. Локальная сборка не подключается к Supabase.</p></section>'+
    '<section class="panel pad"><h2>Архив 2026</h2><p>Необязательный архив из исходного журнала, включая две переходные даты 2027 года.</p>'+
    button('archive','Добавить архив')+'</section>';
}

// ---------- Dialogs ----------
function openDialog(title,body,saveLabel='Сохранить'){
  modal.innerHTML='<form id="editform"><div class="dialoghead"><h2>'+esc(title)+'</h2><button type="button" class="textbutton" data-close>Закрыть</button></div>'+body+
    '<div class="dialogfoot"><button type="button" class="secondary" data-close>Отмена</button><button class="primary" type="submit">'+saveLabel+'</button></div></form>';
  modal.showModal();
}
function field(label,name,value,type='text',extra=''){
  return '<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+extra+'></label>';
}
function selectField(label,name,opts){return '<label>'+label+'<select name="'+name+'">'+opts+'</select></label>';}
function editEntry(id){
  editing=data.entries.find(e=>e.id===id)||{id:uid(),date:monthPrefix()+'-01',time:'09:00',church_id:null,
    service_type:LITURGY,color:'',wine:1,reading:'',notes:'',status:'draft',feast:'',candidates:[],source:'manual',rule_id:null,parent_id:null};
  wineTouched=false;
  const e=editing;candidateIds=[...e.candidates];
  openDialog(id?'Назначение':'Новая запись',
    '<div class="formgrid">'+field('Дата','date',e.date,'date','required')+field('Время','time',e.time,'time','required')+'</div>'+
    selectField('Тип службы','service_type',[...new Set([...TYPES,...data.rules.map(r=>r.service_type),e.service_type])].map(t=>option(t,t,e.service_type)).join(''))+
    '<div class="candidatebox"><b>Кандидаты «На выбор»</b><small>До пяти храмов. Можно оставить список пустым.</small>'+
    '<select id="addcandidate"></select><div id="candidatechips"></div></div>'+
    '<div id="churchfield"></div><div id="churchhint" class="churchhint"></div>'+
    '<label class="sortline">Предупреждать за <input id="warningdays" type="number" min="1" max="365" value="'+warningDays+'"> дн. <span class="muted">(обязательные службы и запланированные записи)</span></label>'+
    '<label class="sortline"><input type="checkbox" id="sortstats"> Сначала давно не служили</label>'+
    selectField('Статус','status',Object.entries(STATUSES).map(([k,v])=>option(k,v,e.status)).join(''))+
    '<div class="formgrid">'+field('Цвет облачения','color',e.color)+selectField('Вино, бутылок','wine',Array.from({length:11},(_,i)=>option(i,i,e.wine)).join(''))+'</div>'+
    field('Чтение','reading',e.reading)+field('Праздник','feast',e.feast)+
    '<label>Примечание<textarea name="notes">'+esc(e.notes)+'</textarea></label>');
  drawCandidates(e.church_id);
  modal.querySelector('[name="service_type"]').onchange=()=>{if(!wineTouched){const cid=modal.querySelector('[name="church_id"]')?.value;modal.querySelector('[name="wine"]').value=wineFor(church(cid));}};
  modal.querySelector('[name="wine"]').onchange=()=>{wineTouched=true;};
  modal.querySelector('#sortstats').onchange=()=>drawCandidates(modal.querySelector('[name="church_id"]')?.value);
  modal.querySelector('[name="date"]').onchange=()=>drawCandidates(modal.querySelector('[name="church_id"]')?.value);
  modal.querySelector('#warningdays').onchange=ev=>{setWarningDays(ev.target.value);ev.target.value=warningDays;drawCandidates(modal.querySelector('[name="church_id"]')?.value);};
  modal.querySelector('#addcandidate').onchange=ev=>{
    if(ev.target.value&&candidateIds.length<5){candidateIds.push(ev.target.value);drawCandidates(modal.querySelector('[name="church_id"]')?.value);}
  };
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));
    if(f.status==='confirmed'&&!f.church_id){error('Для подтверждения выберите храм.');return;}
    const updated={...e,...f,church_id:f.church_id||null,wine:Number(f.wine),candidates:candidateIds};
    const next=clone(),idx=next.entries.findIndex(x=>x.id===e.id);
    if(idx<0)next.entries.push(updated);else next.entries[idx]=updated;
    next.entries=syncChildren(next.entries,updated);
    try{await commit(next);modal.close();toast('Запись сохранена');}catch(err){error(err);}
  };
}
function drawCandidates(selected){
  const pick=modal.querySelector('#addcandidate');
  let available=data.churches.filter(c=>!candidateIds.includes(c.id));
  const date=entryDate(), y=Number(date.slice(0,4))||year;
  if(modal.querySelector('#sortstats').checked){
    available.sort((a,b)=>{
      const x=stats(a.id,data.entries,y,today),z=stats(b.id,data.entries,y,today);
      return x.count-z.count||(x.last||'').localeCompare(z.last||'');
    });
  }
  pick.innerHTML=option('','Добавить кандидата…','')+available.map(c=>option(c.id,candidateLabel(c),'',optionClass(c,date))).join('');
  pick.disabled=candidateIds.length>=5;
  modal.querySelector('#candidatechips').innerHTML=candidateIds.map(id=>{
    const c=church(id);
    return '<button type="button" class="chip '+(c?optionClass(c,date):'')+'" data-remove-candidate="'+esc(id)+'">'+esc(c?candidateLabel(c):id)+' ×</button>';
  }).join('');
  drawChurchField(selected);
}
function drawChurchField(selected){
  let list=candidateIds.length?data.churches.filter(c=>candidateIds.includes(c.id)):[...data.churches];
  if(selected&&!list.some(c=>c.id===selected)){const assigned=church(selected);if(assigned)list=[assigned,...list];}
  const date=entryDate(), y=Number(date.slice(0,4))||year;
  if(modal.querySelector('#sortstats').checked)list.sort((a,b)=>{
    const x=stats(a.id,data.entries,y,today),z=stats(b.id,data.entries,y,today);
    return x.count-z.count||(x.last||'').localeCompare(z.last||'');
  });
  modal.querySelector('#churchfield').innerHTML=selectField('Назначенный храм','church_id',option('','Не назначен',selected)+
    list.map(c=>option(c.id,candidateLabel(c),selected,optionClass(c,date))).join(''));
  const picker=modal.querySelector('[name="church_id"]');
  picker.onchange=()=>{if(!wineTouched)modal.querySelector('[name="wine"]').value=wineFor(church(picker.value));drawHint(picker.value);};
  drawHint(picker.value);
}
function drawHint(id){
  const hint=modal.querySelector('#churchhint');
  if(!church(id)){hint.innerHTML='';return;}
  const date=entryDate(), c=church(id), s=statsFor(c,date), w=upcomingFor(c,date);
  hint.innerHTML='<b>'+quotaText(c,s.count)+(quotaExhausted(c,s.count)?' · квота исчерпана':'')+'</b><small>Состояние: '+esc(stateLabel(c))+'</small><small>Последняя служба · '+esc(lastLabel(s.last))+'</small>'+
    (w?'<div class="warning">'+esc(warningText(w))+(w.feast?' · '+esc(w.feast):'')+'</div>':'');
}
function editChurch(id){
  const c=church(id)||{id:uid(),name:'',address:'',kind:'Храм',district:'',notes:'',annual_quota:3,default_wine:1,state:'active'};
  const extraFields=churchExtrasPresent
    ?field('Годовая квота (пусто = без лимита)','annual_quota',c.annual_quota??'','number','min="0" step="1"')+
      field('Вино по умолчанию, бутылок','default_wine',c.default_wine??1,'number','min="0" max="10" step="1"')+
      selectField('Состояние','state',Object.entries(CHURCH_STATUSES).map(([k,v])=>option(k,v,c.state||'active')).join(''))
    :'<p class="muted">Колонок <code>annual_quota</code>, <code>default_wine</code>, <code>state</code> ещё нет. Выполните <code>2026_annual_quota.sql</code> — после этого квоту, вино по умолчанию и состояние можно будет задать.</p>';
  openDialog(id?'Редактировать храм':'Новый храм',field('Название','name',c.name,'text','required')+
    field('Адрес','address',c.address,'text','required')+field('Тип объекта','kind',c.kind)+
    field('Благочиние','district',c.district)+extraFields+'<label>Примечания и старые адреса<textarea name="notes">'+esc(c.notes)+'</textarea></label>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const form=Object.fromEntries(new FormData(ev.target));
    const updated={...c,...form};
    if(churchExtrasPresent){
      updated.annual_quota=form.annual_quota===''?null:Number(form.annual_quota);
      if(updated.annual_quota!==null&&!Number.isFinite(updated.annual_quota))updated.annual_quota=null;
      if(updated.annual_quota!==null)updated.annual_quota=Math.max(0,Math.round(updated.annual_quota));
      updated.default_wine=Math.max(0,Math.min(10,Math.round(Number(form.default_wine)||0)));
      updated.state=CHURCH_STATUSES[form.state]?form.state:'active';
    }else delete updated.annual_quota,delete updated.default_wine,delete updated.state;
    const next=clone();const i=next.churches.findIndex(x=>x.id===c.id);if(i<0)next.churches.push(updated);else next.churches[i]=updated;
    try{await commit(next);modal.close();toast('Храм сохранён');}catch(e){error(e);}
  };
}
function editRule(id){
  const r=data.rules.find(x=>x.id===id)||{id:uid(),binding:'Фиксированная',key:'',feast:'',level:'Престольный',
    service_type:LITURGY,time:'09:00',vigil:false,church_id:null,obligation:'Жёстко',notes:'',easter_offset:null,reviewed:false};
  openDialog('Правило',
    selectField('Привязка','binding',['Фиксированная','Переходящая'].map(v=>option(v,BINDING_LABELS[v]||v,r.binding)).join(''))+
    field('Дата ДД.ММ или название ключа','key',r.key,'text','required')+
    field('Праздник','feast',r.feast,'text','required')+
    field('Смещение от Пасхи для переходящих, в днях','easter_offset',r.easter_offset??'','number')+
    '<label class="sortline"><input type="checkbox" name="reviewed" '+(r.reviewed?'checked':'')+'> Дата переходящего правила проверена</label>'+
    selectField('Тип службы','service_type',[...new Set([...TYPES,r.service_type])].map(v=>option(v,v,r.service_type)).join(''))+
    selectField('Храм','church_id',option('','По месту',r.church_id||'')+data.churches.map(c=>option(c.id,c.name,r.church_id)).join(''))+
    selectField('Обязательность','obligation',['Жёстко','На выбор','По месту'].map(v=>option(v,OBLIGATION_LABELS[v]||v,r.obligation)).join(''))+
    field('Время','time',r.time,'time','required')+
    '<label class="sortline"><input type="checkbox" name="vigil" '+(r.vigil?'checked':'')+'> Всенощная накануне</label>'+
    '<p class="muted">'+esc(r.notes)+'</p>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target)),next=clone();
    const updated={...r,...f,church_id:f.church_id||null,vigil:!!f.vigil,reviewed:!!f.reviewed,easter_offset:f.easter_offset==null||f.easter_offset===''?null:Number(f.easter_offset)};
    if(updated.binding==='Переходящая'&&updated.reviewed&&updated.easter_offset===null){error('Укажите смещение от Пасхи.');return;}
    if(id)next.rules=next.rules.map(x=>x.id===id?updated:x);else next.rules.push(updated);
    try{await commit(next);modal.close();toast('Правило сохранено');}catch(e){error(e);}
  };
}

// ---------- Actions ----------
function csvCell(value){return '"'+String(value??'').replace(/"/g,'""')+'"';}
function exportCsv(){
  const rows=rowsForMonth();
  const header=['ID','Дата','Время','День недели','Храм','Адрес','Тип службы','Праздник','Статус','Цвет облачения','Вино','Чтение','Примечание','Кандидаты','Источник','ID правила','Родительская запись'];
  const lines=[header,...rows.map(e=>{const c=church(e.church_id);return [e.id,e.date,e.time,weekday(e.date),c?.name||'',c?.address||'',e.service_type,e.feast,STATUSES[e.status]||e.status,e.color,e.wine,e.reading,e.notes,(e.candidates||[]).join(', '),e.source,e.rule_id||'',e.parent_id||'']})];
  const csv='\uFEFF'+lines.map(line=>line.map(csvCell).join(';')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download='график-'+monthPrefix()+'.csv';document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);toast('CSV сохранён: все поля и статусы');
}
async function doAction(action){
  if(action==='reload')return location.reload();
  if(action==='new')return editEntry();
  if(action==='new-church')return editChurch();
  if(action==='new-rule')return editRule();
  if(action==='print')return window.print();
  if(action==='export-csv')return exportCsv();
  if(action==='signout')return signOut();
  if(action==='check-access')return checkAccess();
  if(action==='audit-refresh'){await loadAudit();render();return;}
  if(action==='generate'){
    const generated=[...generate(data.rules,year),...(year<2099?generate(data.rules,year+1):[])].filter(e=>e.date.startsWith(monthPrefix()));
    const ids=new Set(data.entries.map(e=>e.id));
    const occupied=new Set(data.entries.filter(e=>e.status!=='cancelled'&&e.church_id).map(slotKey));
    const fresh=generated.filter(e=>!ids.has(e.id)&&!(e.church_id&&occupied.has(slotKey(e)))).map(e=>({...e,wine:e.church_id?wineFor(church(e.church_id)):1}));
    if(!fresh.length)return toast('Новых строк для месяца нет.');
    if(!confirm('Добавить '+fresh.length+' строк? Существующие записи сохранятся. Непроверенные переходящие правила будут пропущены.'))return;
    const next=clone();next.entries.push(...fresh);
    await commit(next,{section:'График',action:'сформировано',entity_name:monthNames[month-1]+' '+year,detail:'Добавлено строк: '+fresh.length});
    toast('Добавлено строк: '+fresh.length);return;
  }
  if(action==='archive'){
    if(!confirm('Добавить архивные строки 2026 и переходные даты?'))return;
    const next=clone(),ids=new Set(next.entries.map(e=>e.id));
    const occupied=new Set(next.entries.filter(e=>e.status!=='cancelled'&&e.church_id).map(slotKey));
    const fresh=[];
    for(const e of seed.archive){
      if(ids.has(e.id))continue;
      const key=slotKey(e);
      if(e.church_id&&occupied.has(key))continue;
      fresh.push({...e,parent_id:null});if(e.church_id)occupied.add(key);
    }
    if(!fresh.length)return toast('Новых архивных строк нет.');
    next.entries.push(...fresh);
    await commit(next,{section:'Архив',action:'импортировано',entity_name:'Архив 2026',detail:'Добавлено строк: '+fresh.length});
    toast('Добавлено архивных строк: '+fresh.length);return;
  }
  if(action==='connect'){if(config.cloud)await loadCloud();return;}
}
document.addEventListener('click',ev=>{
  const b=ev.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-close'))return modal.close();
  if(b.dataset.nav){page=b.dataset.nav;search='';if(page==='audit'&&config.cloud&&mode==='supabase'){loadAudit().then(render);return;}render();return;}
  if(b.dataset.edit)return editEntry(b.dataset.edit);
  if(b.dataset.church)return editChurch(b.dataset.church);
  if(b.dataset.rule)return editRule(b.dataset.rule);
  if(b.dataset.removeCandidate){candidateIds=candidateIds.filter(id=>id!==b.dataset.removeCandidate);drawCandidates(modal.querySelector('[name="church_id"]')?.value);return;}
  if(b.dataset.action)doAction(b.dataset.action).catch(error);
});
document.addEventListener('change',ev=>{
  if(ev.target.id==='month'){month=Number(ev.target.value);render();}
  if(ev.target.id==='year'){const n=Number(ev.target.value);if(n>=1900&&n<=2099){year=n;render();}else{ev.target.value=year;toast('Год должен быть от 1900 до 2099');}}
  if(ev.target.id==='warningdays-setting'){setWarningDays(ev.target.value);render();}
  if(ev.target.id==='state-filter'){stateFilter=ev.target.value;document.querySelector('#church-list').innerHTML=churchList();}
  if(ev.target.id==='audit-section'){auditSection=ev.target.value;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.id==='audit-user'){auditUser=ev.target.value;document.querySelector('#audit-list').innerHTML=auditList();}
});
document.addEventListener('input',ev=>{
  if(ev.target.id==='search'){search=ev.target.value;document.querySelector('#church-list').innerHTML=churchList();}
  if(ev.target.id==='audit-search'){auditSearch=ev.target.value;document.querySelector('#audit-list').innerHTML=auditList();}
});

// ---------- Render ----------
function render(){
  if(config.cloud){
    if(cloudState==='error'&&!authSession)return renderConfigError();
    if(!authSession){
      if(cloudState==='checking')return renderSplash();
      return renderLogin();
    }
    if(cloudState==='error'){
      app.innerHTML=authMarkup('<div class="authmsg error" role="alert">'+esc(cloudError||'Не удалось загрузить данные.')+'</div>'+
        '<div class="authactions"><button class="primary" data-action="connect">Повторить</button><button class="secondary" data-action="signout">Выйти</button></div>',
        'Нет доступа к данным','Проверьте подключение и права пользователя');
      return;
    }
    if(cloudState!=='ready'||!cloudLoaded)return renderSplash('Загружаем данные из Supabase…');
  }
  app.innerHTML=shell(({schedule,churches:churchPage,rules:rulePage,audit:auditPage,print:printPage,settings}[page])());
}
if(config.cloud)await bootCloud();
else render();
