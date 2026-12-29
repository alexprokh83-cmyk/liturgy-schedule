import {STATUSES,TYPES,LITURGY,iso,shortDate,stats,generate,syncChildren,quotaLimit,upcomingMandatoryService,BINDING_LABELS,OBLIGATION_LABELS,CHURCH_STATUSES} from './core.mjs';
import {config} from './config.mjs';
import {createClient} from './vendor/supabase-js.mjs';

const app=document.querySelector('#app'), modal=document.querySelector('#modal'), confirmDialog=document.querySelector('#confirm');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option=(v,label,selected,cls='')=>'<option value="'+esc(v)+'" '+(String(v)===String(selected)?'selected':'')+(cls?' class="'+esc(cls)+'"':'')+'>'+esc(label)+'</option>';
const today=iso(new Date());
let year=Math.max(2027,Number(today.slice(0,4))), month=1, page='schedule', mode='local', search='', stateFilter='all', data;
let cloudError='', accessMessage='', loginError='', loginEmail='';
let authSession=null, supabase=null, cloudState=config.cloud?'checking':'local', cloudLoaded=false, cloudLoadPromise=null;
let warningDays=30, churchExtrasPresent=true, editing=null, candidateIds=[], wineTouched=false;
let audit=[], auditAvailable=false, auditError='', auditSection='all', auditUser='all', auditSearch='';
let calendarRefs=new Map(), calendarMonthKey='', calendarMonthLoading=false, calendarMonthLoaded=false, calendarMonthError='', calendarMonthRequest=0;
let calendarMeta={checked:false,available:false,loading:false,year:null,count:0,lastUpdate:null,error:''};
let calendarImport=null, printCalendar=false;
let sidebarCollapsed=false;
try{sidebarCollapsed=localStorage.getItem('liturgy-sidebar-collapsed')==='1';}catch{}
try{const saved=Number(localStorage.getItem('liturgy-warning-days-v2'));if(Number.isFinite(saved)&&saved>=1&&saved<=365)warningDays=Math.round(saved);}catch{}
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
function setWarningDays(value){const n=Math.max(1,Math.min(365,Math.round(Number(value)||30)));warningDays=n;try{localStorage.setItem('liturgy-warning-days-v2',String(n));}catch{}return n;}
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
  const status=churchState(c)==='active'?'':' · '+CHURCH_STATUSES[churchState(c)];
  return c.name+status;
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
  for(const [key,table] of [['churches','churches'],['rules','rules'],['entries','entries']]){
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
// ---------- Calendar reference ----------
const CALENDAR_SOURCE='https://www.holytrinityorthodox.com/htc/ru/pravoslavnyi-kalendar/';
function resetCalendarState(){
  calendarRefs=new Map();calendarMonthKey='';calendarMonthLoading=false;calendarMonthLoaded=false;calendarMonthError='';calendarMonthRequest++;
  calendarMeta={checked:false,available:false,loading:false,year:null,count:0,lastUpdate:null,error:''};
  calendarImport=null;
}
function calendarRowsForMonth(prefix){
  const y=prefix.slice(0,4),m=Number(prefix.slice(5,7));
  const last=String(new Date(Date.UTC(Number(y),m,0)).getUTCDate()).padStart(2,'0');
  return api('calendar_reference','GET',null,'?select=ref_date,calendar_style,title,fasting,readings,source_url&ref_date=gte.'+prefix+'-01&ref_date=lte.'+prefix+'-'+last+'&calendar_style=eq.julian_ru&order=ref_date');
}
async function loadCalendarMonth(){
  if(!config.cloud||mode!=='supabase'||!authSession){calendarRefs=new Map();calendarMonthKey=monthPrefix();calendarMonthLoaded=true;calendarMonthLoading=false;return;}
  const key=monthPrefix();
  if(calendarMonthLoading&&calendarMonthKey===key)return;
  if(calendarMonthLoaded&&calendarMonthKey===key)return;
  const request=++calendarMonthRequest;
  calendarMonthKey=key;calendarMonthLoading=true;calendarMonthLoaded=false;calendarMonthError='';calendarRefs=new Map();
  try{
    const rows=await calendarRowsForMonth(key);
    if(calendarMonthRequest!==request||calendarMonthKey!==key)return;
    calendarRefs=new Map(rows.map(r=>[r.ref_date,r]));
    calendarMonthLoaded=true;
  }catch(e){
    if(calendarMonthRequest!==request||calendarMonthKey!==key)return;
    calendarRefs=new Map();calendarMonthLoaded=true;
    calendarMonthError=e.status===404?'Таблица calendar_reference ещё не создана. Выполните 2026_calendar_reference.sql.':(e.message||'Не удалось загрузить календарь.');
  }finally{
    if(calendarMonthRequest===request){
      calendarMonthLoading=false;
      if(page==='schedule'||page==='print')render();
    }
  }
}
async function refreshCalendarMonth(){
  if(!config.cloud||mode!=='supabase')return;
  const key=monthPrefix();
  let rows;
  try{rows=await calendarRowsForMonth(key);}catch(e){
    calendarMonthKey=key;calendarMonthLoaded=true;calendarMonthError=e.status===404?'Таблица calendar_reference ещё не создана. Выполните 2026_calendar_reference.sql.':(e.message||'Не удалось загрузить календарь.');
    if(page==='schedule')render();
    error(Error(calendarMonthError));return;
  }
  if(calendarMonthKey!==key)return;
  if(!rows.length){
    calendarRefs=new Map();calendarMonthKey=key;calendarMonthLoaded=true;calendarMonthError='';calendarMonthLoading=false;
    if(page==='schedule')render();
    toast('В календаре за '+monthNames[month-1]+' '+year+' записей нет. Импортируйте календарь в разделе «Правила».');
    return;
  }
  if(!confirm('Обновить календарь на '+monthNames[month-1]+' '+year+'? Найдено дней: '+rows.length+'. Назначения храмов и статусы не изменятся.'))return;
  calendarRefs=new Map(rows.map(r=>[r.ref_date,r]));calendarMonthLoaded=true;calendarMonthError='';calendarMonthLoading=false;
  if(page==='schedule')render();
  toast('Календарь обновлён: '+rows.length+' дн.');
}
async function loadCalendarMeta(y=year){
  if(!config.cloud||mode!=='supabase'||!authSession){calendarMeta={checked:true,available:false,loading:false,year:y,count:0,lastUpdate:null,error:''};return;}
  calendarMeta={...calendarMeta,loading:true,year:y,error:''};
  try{
    const [latest,list]=await Promise.all([
      api('calendar_reference','GET',null,'?select=ref_date,imported_at&order=imported_at.desc&limit=1'),
      api('calendar_reference','GET',null,'?select=ref_date&ref_date=gte.'+y+'-01-01&ref_date=lte.'+y+'-12-31&limit=400')
    ]);
    calendarMeta={checked:true,available:true,loading:false,year:y,count:list.length,lastUpdate:latest[0]?.imported_at||null,error:''};
  }catch(e){
    const missing=e.status===404||/calendar_reference/i.test(e.message||'');
    calendarMeta={checked:true,available:false,loading:false,year:y,count:0,lastUpdate:null,error:missing?'Таблица calendar_reference ещё не создана. Выполните 2026_calendar_reference.sql.':(e.message||'Не удалось загрузить календарь.')};
  }
  if(page==='rules')render();
}
function ensureCalendarMeta(){
  if(!config.cloud||mode!=='supabase'||!authSession||calendarMeta.loading)return;
  if(calendarMeta.checked&&calendarMeta.year===year)return;
  loadCalendarMeta(year).catch(()=>{});
}
function calendarContent(date){
  const r=calendarRefs.get(date);
  if(!r)return '<span class="muted">—</span>';
  const parts=[];
  if(r.title)parts.push('<b>'+esc(r.title)+'</b>');
  if(r.fasting)parts.push('<small class="cal-fast">'+esc(r.fasting)+'</small>');
  if(r.readings)parts.push('<small class="cal-read">'+esc(r.readings)+'</small>');
  return parts.join('')||'<span class="muted">—</span>';
}
function calendarCell(date){return '<td class="calendar-cell">'+calendarContent(date)+'</td>';}
function calendarNotice(){
  if(!config.cloud||mode!=='supabase')return '';
  if(calendarMonthError)return '<div class="notice warn"><b>Календарь недоступен.</b> '+esc(calendarMonthError)+'</div>';
  if(calendarMonthLoading)return '<div class="notice">Загружаем православный календарь за '+esc(monthNames[month-1]+' '+year)+'…</div>';
  if(calendarMonthKey===monthPrefix()&&calendarMonthLoaded&&!calendarRefs.size)return '<div class="notice warn"><b>Календарь на '+esc(monthNames[month-1]+' '+year)+' не загружен.</b> Импортируйте справочник в разделе «Правила». <button class="textbutton" data-nav="rules">Перейти в «Правила»</button></div>';
  return '';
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
  authSession=null; cloudLoaded=false; cloudState='signedOut'; data=emptyData(); mode='local'; accessMessage=''; loginError=''; loginEmail=''; editing=null; candidateIds=[]; audit=[]; auditAvailable=false; auditError=''; resetCalendarState(); printCalendar=false;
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
      const nextIds=new Set(next[key].map(x=>x.id));
      for(const row of data[key].filter(x=>!nextIds.has(x.id)))await api(table,'DELETE',null,'?id=eq.'+encodeURIComponent(row.id));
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
      await loadCalendarMeta();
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
    if(event==='SIGNED_OUT'){cloudLoaded=false;cloudState='signedOut';data=emptyData();audit=[];auditAvailable=false;auditError='';resetCalendarState();printCalendar=false;if(modal.open)modal.close();render();return;}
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
  return '<div class="layout'+(sidebarCollapsed?' sidebar-collapsed':'')+'"><aside>'+
    '<button type="button" class="sidebar-toggle" data-sidebar-toggle aria-label="'+(sidebarCollapsed?'Развернуть меню':'Свернуть меню')+'" title="'+(sidebarCollapsed?'Развернуть меню':'Свернуть меню')+'" aria-expanded="'+(sidebarCollapsed?'false':'true')+'">'+(sidebarCollapsed?'›':'‹')+'</button>'+
    '<div class="brand"><div class="brandmark"><img src="./assets/gerb-256.webp" alt="Герб Запорожской епархии"></div><div><strong>Богослужения</strong><small>Запорожская епархия</small></div></div>'+
    '<div class="navlabel">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>'+nav.map(([id,icon,label])=>
      '<button data-nav="'+id+'" class="navitem '+(page===id?'active':'')+'" title="'+label+'"><span>'+icon+'</span>'+label+'</button>').join('')+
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
function monthDays(){
  const count=new Date(Date.UTC(year,month,0)).getUTCDate();
  return Array.from({length:count},(_,i)=>year+'-'+String(month).padStart(2,'0')+'-'+String(i+1).padStart(2,'0'));
}
const feastKey=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
function suggestionCovered(s,entries){
  const sf=feastKey(s.feast);
  return entries.some(e=>{
    if(e.id===s.id)return true;
    if(e.status==='cancelled')return false;
    if(s.rule_id&&e.rule_id&&s.rule_id===e.rule_id&&e.date===s.date)return true;
    if(e.date!==s.date||e.service_type!==s.service_type)return false;
    if(e.time===s.time&&(e.church_id||'')===(s.church_id||''))return true;
    const ef=feastKey(e.feast);
    return !!sf&&!!ef&&sf===ef;
  });
}
function generatedForMonth(y,m){
  const prefix=y+'-'+String(m).padStart(2,'0');
  return [...generate(data.rules,y),...(y<2099?generate(data.rules,y+1):[])]
    .filter(e=>e.date.startsWith(prefix));
}
function monthSuggestions(){
  try{return generatedForMonth(year,month).filter(s=>!suggestionCovered(s,data.entries));}catch{return [];}
}
function dateCell(date){return '<td class="datecell"><b>'+shortDate(date)+'</b><small>'+weekday(date)+'</small></td>';}

// ---------- Pages ----------
function candidateText(e,limit=3){
  const names=(e.candidates||[]).map(id=>church(id)?.name||id).filter(Boolean);
  return names.slice(0,limit).join(', ')+(names.length>limit?' …':'');
}
function entryChurchCell(e){
  const c=e.church_id?church(e.church_id):null;
  const cstats=c?stats(c.id,data.entries,year,today):null;
  const exhausted=c&&quotaExhausted(c,cstats.count);
  const names=candidateText(e);
  const content=c
    ?'<span class="churchname">'+esc(c.name)+'</span>'+(churchState(c)!=='active'?' '+stateBadge(c):'')+'<small>'+quotaText(c,cstats.count)+(exhausted?' · квота исчерпана':'')+' · '+esc(lastLabel(cstats.last))+'</small>'
    :'<span class="notassigned">Не назначен</span>'+(names?'<small>Кандидаты: '+esc(names)+'</small>':'');
  return '<td class="churchcell"><button type="button" class="churchlink" data-edit="'+esc(e.id)+'" title="Открыть назначение">'+content+'</button></td>';
}
function ruleChurchCell(s){
  const c=s.church_id?church(s.church_id):null;
  const names=candidateText(s);
  const content=c
    ?'<span class="churchname">'+esc(c.name)+'</span><small>по правилу</small>'
    :'<span class="notassigned">Не назначен</span>'+(names?'<small>Кандидаты: '+esc(names)+'</small>':'');
  return '<td class="churchcell"><button type="button" class="churchlink" data-quick-rule="'+esc(s.id)+'" title="Назначить храм">'+content+'</button></td>';
}
function emptyChurchCell(date){
  return '<td class="churchcell"><button type="button" class="churchlink" data-quick-date="'+esc(date)+'" title="Добавить запись"><span class="notassigned">Не назначен</span><small>Нажмите, чтобы добавить</small></button></td>';
}
function statusSelect(e){
  return '<select class="statusselect status-'+esc(e.status)+'" data-status="'+esc(e.id)+'" aria-label="Статус">'+Object.entries(STATUSES).map(([k,v])=>option(k,v,e.status)).join('')+'</select>';
}
function colorInput(e){return '<input class="cellinput colorinput" data-color="'+esc(e.id)+'" maxlength="5" value="'+esc(e.color)+'" aria-label="Цвет облачения" autocomplete="off">';}
function wineInput(e){return '<input class="cellinput wineinput" data-wine="'+esc(e.id)+'" type="number" min="0" max="10" step="1" value="'+esc(e.wine)+'" aria-label="Вино, бутылок">';}
function entryRow(e){
  const sun=weekday(e.date)==='воскресенье';
  return '<tr class="'+(sun?'sunday':'')+'">'+dateCell(e.date)+'<td>'+esc(e.time)+'</td><td>'+esc(e.service_type)+'<small>'+esc(e.feast)+'</small></td>'+calendarCell(e.date)+
    '<td class="colorcell">'+colorInput(e)+'</td><td class="winecell">'+wineInput(e)+'</td>'+entryChurchCell(e)+'<td>'+statusSelect(e)+'</td></tr>';
}
function ruleRow(s){
  const sun=weekday(s.date)==='воскресенье';
  return '<tr class="rule-ghost'+(sun?' sunday':'')+'">'+dateCell(s.date)+'<td>'+esc(s.time)+'</td><td>'+esc(s.service_type)+'<small>'+esc(s.feast)+(s.feast?' · ':'')+'по правилу</small></td>'+calendarCell(s.date)+
    '<td class="muted-cell">—</td><td class="muted-cell">—</td>'+ruleChurchCell(s)+'<td><span class="status status-rule">Правило</span></td></tr>';
}
function emptyDayRow(date){
  const sun=weekday(date)==='воскресенье';
  return '<tr class="empty-day'+(sun?' sunday':'')+'">'+dateCell(date)+'<td>—</td><td><span class="empty-label">Нет записи</span></td>'+calendarCell(date)+
    '<td class="muted-cell">—</td><td class="muted-cell">—</td>'+emptyChurchCell(date)+'<td><span class="status status-empty">Пусто</span></td></tr>';
}
function schedule(){
  if(config.cloud&&mode==='supabase'&&authSession&&!calendarMonthLoading&&(!calendarMonthLoaded||calendarMonthKey!==monthPrefix()))loadCalendarMonth();
  const rows=rowsForMonth();
  const unresolved=rows.filter(e=>!e.church_id&&e.status!=='cancelled').length;
  const confirmed=rows.filter(e=>e.status==='confirmed').length;
  const suggestions=monthSuggestions();
  const entriesByDate=new Map(), suggestionsByDate=new Map();
  for(const e of rows){if(!entriesByDate.has(e.date))entriesByDate.set(e.date,[]);entriesByDate.get(e.date).push(e);}
  for(const s of suggestions){if(!suggestionsByDate.has(s.date))suggestionsByDate.set(s.date,[]);suggestionsByDate.get(s.date).push(s);}
  let html=header('ПЛАНИРОВАНИЕ','График богослужений','Полный календарь месяца: назначения, правила и свободные дни.',
    button('new','+ Запись',true)+(config.cloud?button('calendar-refresh','Обновить календарь'):'')+button('generate','Сформировать месяц'));
  html+=migrationNotice()+calendarNotice();
  html+='<div class="metrics"><div><small>Записей в месяце</small><strong>'+rows.length+'</strong></div><div><small>Без назначения</small><strong>'+unresolved+'</strong></div><div><small>Подтверждено</small><strong>'+confirmed+'</strong></div></div>';
  html+='<section class="panel">'+filters()+'<div class="legend"><span><i class="lg-sunday"></i>воскресенье</span><span><i class="lg-rule"></i>правило ещё не записано</span><span><i class="lg-empty"></i>свободный день</span></div>';
  html+='<div class="tablewrap"><table class="schedule-table"><thead><tr><th>Дата</th><th>Время</th><th>Служба / праздник</th><th>Календарь</th><th>Цвет</th><th>Вино</th><th>Храм</th><th>Статус</th></tr></thead><tbody>';
  for(const date of monthDays()){
    const dayEntries=entriesByDate.get(date)||[], daySuggestions=suggestionsByDate.get(date)||[];
    if(!dayEntries.length&&!daySuggestions.length){html+=emptyDayRow(date);continue;}
    for(const e of dayEntries)html+=entryRow(e);
    for(const s of daySuggestions)html+=ruleRow(s);
  }
  html+='</tbody></table></div>';
  if(!rows.length)html+='<p class="muted pad">В базе за этот месяц пока нет записей. Свободные дни не сохраняются как пустые строки — запись появится после назначения храма.</p>';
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
function calendarPanel(){
  if(!config.cloud)return '<section class="panel pad calendar-panel"><h2>Календарь / Справочник</h2><p class="muted">Импорт православного календаря доступен в облачной версии кабинета.</p></section>';
  let meta='';
  if(calendarMeta.loading)meta='<p class="muted">Проверяем справочник…</p>';
  else if(!calendarMeta.checked)meta='<p class="muted">Сведения о календаре загружаются…</p>';
  else if(!calendarMeta.available)meta='<div class="notice warn">'+esc(calendarMeta.error||'Таблица calendar_reference ещё не создана.')+'</div>';
  else{
    const w=calendarMeta.lastUpdate?auditWhen(calendarMeta.lastUpdate):{date:'—',time:'—'};
    meta='<div class="cal-meta"><span class="pill">Дней за '+year+': '+calendarMeta.count+'</span><span class="muted">Последнее обновление: '+esc(w.date)+' '+esc(w.time)+'</span></div>';
  }
  return '<section class="panel pad calendar-panel"><div class="calendar-panel-head"><div><h2>Календарь / Справочник</h2><p class="muted">Православный календарь: праздник или память дня, пост и чтения. Это справочный слой — он не меняет назначения храмов и статусы графика.</p></div>'+
    '<button class="primary" data-action="calendar-import">Импортировать календарь на год</button></div>'+meta+
    '<p class="muted">Формат импорта: JSON-массив или CSV с колонками <code>ref_date</code>, <code>title</code>, <code>fasting</code>, <code>readings</code>. Даты — <code>YYYY-MM-DD</code> или <code>ДД.ММ.ГГГГ</code>.</p>'+
    '<p class="muted">Источник: <a href="'+esc(CALENDAR_SOURCE)+'" target="_blank" rel="noopener noreferrer">holytrinityorthodox.com</a>. Для автоматической загрузки: <code>npm run import-calendar -- --year '+year+' --push</code>.</p></section>';
}
function rulePage(){
  ensureCalendarMeta();
  const pending=data.rules.filter(r=>r.binding==='Переходящая'&&!r.reviewed).length;
  return header('СПРАВОЧНИК','Правила и праздники','Фиксированные даты и переходящие праздники.',button('new-rule','+ Правило',true))+
    '<section class="panel"><div class="filters"><span class="pill">'+data.rules.length+' правил</span><span class="muted">Переходящих на проверке: '+pending+'</span></div>'+
    data.rules.map(r=>'<div class="listrow"><div><b>'+esc(r.feast)+'</b><small>'+esc(r.key)+' · '+esc(OBLIGATION_LABELS[r.obligation]||r.obligation)+' · '+esc(church(r.church_id)?.name||'По месту')+'</small></div><button class="textbutton" data-rule="'+esc(r.id)+'">Изменить</button></div>').join('')+'</section>'+calendarPanel();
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
  if(config.cloud&&mode==='supabase'&&authSession&&!calendarMonthLoading&&(!calendarMonthLoaded||calendarMonthKey!==monthPrefix()))loadCalendarMonth();
  const rows=rowsForMonth().filter(e=>e.status==='confirmed');
  const calHead=printCalendar?'<th>Календарь</th>':'';
  const calCell=e=>printCalendar?'<td>'+calendarContent(e.date)+'</td>':'';
  return header('ДОКУМЕНТ','Печать графика','Предпросмотр подтверждённых назначений.',button('print','Печать / PDF',true)+button('export-csv','Скачать CSV'))+
    '<section class="panel printpanel">'+filters()+(config.cloud?'<div class="printcalendar-toggle"><label class="sortline"><input type="checkbox" id="print-calendar" '+(printCalendar?'checked':'')+'> Включить колонку «Календарь»</label></div>':'')+
    '<div class="printarea"><div class="printhead"><img class="printcrest" src="./assets/gerb-192.png" alt="Герб Запорожской епархии"><div class="printtitle">ЗАПОРОЖСКАЯ ЕПАРХИЯ</div></div><h2>График богослужений</h2><p>'+monthNames[month-1]+' '+year+'</p><div class="tablewrap"><table><thead><tr><th>Дата / День</th><th>Время</th><th>Тип службы</th><th>Храм и адрес</th><th>Цвет обл.</th><th>Вино</th><th>Чтение</th>'+calHead+'</tr></thead><tbody>'+
    rows.map(e=>{const c=church(e.church_id);return '<tr><td>'+shortDate(e.date)+'<br>'+weekday(e.date)+'</td><td>'+esc(e.time)+'</td><td>'+esc(e.service_type)+'</td><td>'+esc(c?.name||'Не назначен')+'<br>'+esc(c?.address||'')+'</td><td>'+esc(e.color)+'</td><td>'+e.wine+'</td><td>'+esc(e.reading)+'</td>'+calCell(e)+'</tr>';}).join('')+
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
function editEntry(id,preset=null){
  const base={id:uid(),date:monthPrefix()+'-01',time:'09:00',church_id:null,
    service_type:LITURGY,color:'',wine:1,reading:'',notes:'',status:'draft',feast:'',candidates:[],source:'manual',rule_id:null,parent_id:null};
  if(id)editing=data.entries.find(e=>e.id===id)||base;
  else{
    const p=preset||{};
    editing={...base,...p,id:uid(),candidates:[...(p.candidates||[])],source:'manual',parent_id:null};
    editing.wine=p.church_id?wineFor(church(p.church_id)):1;
  }
  wineTouched=false;
  const e=editing;candidateIds=[...e.candidates];
  openDialog(id?'Назначение':'Новая запись',
    '<div class="formgrid">'+field('Дата','date',e.date,'date','required')+field('Время','time',e.time,'time','required')+'</div>'+
    selectField('Тип службы','service_type',[...new Set([...TYPES,...data.rules.map(r=>r.service_type),e.service_type])].map(t=>option(t,t,e.service_type)).join(''))+
    '<div class="churchcard"><div id="churchfield"></div><div id="churchhint" class="churchhint"></div>'+
    selectField('Статус','status',Object.entries(STATUSES).map(([k,v])=>option(k,v,e.status)).join(''))+'</div>'+
    '<div class="candidatebox"><b>Кандидаты «На выбор»</b><small>До пяти храмов. Можно оставить список пустым.</small>'+
    '<select id="addcandidate"></select><div id="candidatechips"></div>'+
    '<label class="sortline"><input type="checkbox" id="sortstats"> Сначала давно не служили</label></div>'+
    '<label class="sortline">Предупреждать за <input id="warningdays" type="number" min="1" max="365" value="'+warningDays+'"> дн. <span class="muted">(обязательные службы и запланированные записи)</span></label>'+
    '<div class="formgrid">'+field('Цвет облачения','color',e.color,'text','maxlength="5"')+selectField('Вино, бутылок','wine',Array.from({length:11},(_,i)=>option(i,i,e.wine)).join(''))+'</div>'+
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
  if(id){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset.deleteEntry=id;del.textContent='Удалить';
    foot.prepend(del);
  }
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
function calendarIsoDate(value){
  let s=String(value??'').trim();
  if(!s)return null;
  const full=/^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const ru=/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  let y,m,d;
  if(full){y=Number(full[1]);m=Number(full[2]);d=Number(full[3]);}
  else if(ru){d=Number(ru[1]);m=Number(ru[2]);y=Number(ru[3]);}
  else return null;
  const date=new Date(Date.UTC(y,m-1,d));
  if(date.getUTCFullYear()!==y||date.getUTCMonth()!==m-1||date.getUTCDate()!==d)return null;
  return y+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0');
}
function parseCsvMatrix(text){
  const source=String(text||'').replace(/^\uFEFF/,'');
  const first=source.split(/\r?\n/,1)[0]||'';
  const delimiter=first.includes(';')?';':',';
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quoted){
      if(ch==='"'){
        if(source[i+1]==='"'){field+='"';i++;}
        else quoted=false;
      }else field+=ch;
    }else if(ch==='"')quoted=true;
    else if(ch===delimiter){row.push(field);field='';}
    else if(ch==='\n'){row.push(field);rows.push(row);row=[];field='';}
    else if(ch!=='\r')field+=ch;
  }
  if(field.length||row.length){row.push(field);rows.push(row);}
  return rows;
}
function normalizeCalendarRow(row){
  const rawDate=row.ref_date??row.date??row['дата'];
  const ref=calendarIsoDate(rawDate);
  if(!ref)throw Error('Некорректная дата: '+String(rawDate??'пусто'));
  const title=String(row.title??row['праздник']??'').replace(/\s+/g,' ').trim();
  const fasting=String(row.fasting??row['пост']??'').replace(/\s+/g,' ').trim();
  const readings=String(row.readings??row.reading??row['чтения']??'').replace(/\s+/g,' ').trim();
  return {
    ref_date:ref,
    calendar_style:String(row.calendar_style??row['стиль']??'julian_ru').trim()||'julian_ru',
    title:title.slice(0,2000),
    fasting:fasting.slice(0,1000),
    readings:readings.slice(0,4000),
    source_url:String(row.source_url??CALENDAR_SOURCE).trim()||CALENDAR_SOURCE
  };
}
function parseCalendarData(text,fileName,yearValue){
  const source=String(text||'').replace(/^\uFEFF/,'');
  let raw;
  if(/^\s*[\[{]/.test(source)||/\.json$/i.test(fileName||'')){
    let parsed;
    try{parsed=JSON.parse(source);}catch(e){throw Error('JSON не разобран: '+e.message);}
    raw=Array.isArray(parsed)?parsed:Array.isArray(parsed?.days)?parsed.days:Array.isArray(parsed?.rows)?parsed.rows:Array.isArray(parsed?.data)?parsed.data:null;
    if(!raw)throw Error('JSON должен быть массивом дней (или содержать days/rows/data).');
  }else{
    const matrix=parseCsvMatrix(source);
    if(matrix.length<2)throw Error('CSV пуст или не содержит строк.');
    const header=matrix[0].map(h=>String(h||'').trim().toLowerCase());
    raw=matrix.slice(1).filter(row=>row.some(v=>String(v||'').trim())).map(row=>Object.fromEntries(header.map((h,i)=>[h,row[i]??''])));
  }
  const y=Number(yearValue)||year;
  const allRows=[],errors=[];
  for(const row of raw){
    try{allRows.push(normalizeCalendarRow(row));}catch(e){errors.push(e.message);}
  }
  const unique=new Map();
  let outside=0;
  for(const row of allRows){
    if(row.ref_date.slice(0,4)!==String(y)){outside++;continue;}
    unique.set(row.ref_date+'|'+row.calendar_style,row);
  }
  const rows=[...unique.values()].sort((a,b)=>a.ref_date.localeCompare(b.ref_date));
  return {text:source,fileName:fileName||'файл',year:y,allRows,rows,outside,errors};
}
function renderCalendarImportPreview(){
  const box=modal.querySelector('#calendar-import-preview');
  const btn=modal.querySelector('#calendar-import-submit');
  if(!box)return;
  if(!calendarImport){
    box.innerHTML='<p class="muted">Выберите JSON или CSV. Дни других лет и строки с ошибками не импортируются.</p>';
    if(btn)btn.disabled=true;
    return;
  }
  const s=calendarImport;
  const w=calendarMeta.lastUpdate?auditWhen(calendarMeta.lastUpdate):{date:'—',time:'—'};
  const preview=s.rows.slice(0,5).map(r=>'<div class="cal-import-row"><b>'+shortDate(r.ref_date)+'</b><span>'+esc(r.title||'—')+'</span>'+(r.fasting?'<small>'+esc(r.fasting)+'</small>':'')+'</div>').join('');
  box.innerHTML='<div class="cal-import-summary">'+
    '<div><b>Файл:</b> '+esc(s.fileName)+'</div>'+
    '<div><b>К импорту за '+s.year+':</b> '+s.rows.length+' дн.</div>'+
    (s.outside?'<div class="muted">Других лет пропущено: '+s.outside+'</div>':'')+
    (s.errors.length?'<div class="cal-import-error">Ошибок: '+s.errors.length+' — '+esc(s.errors.slice(0,3).join('; '))+'</div>':'')+
    '<div class="muted">Последнее обновление в базе: '+esc(w.date)+' '+esc(w.time)+'</div></div>'+
    (preview?'<div class="cal-import-rows">'+preview+'</div>':'');
  if(btn)btn.disabled=!s.rows.length;
}
function openCalendarImport(){
  calendarImport=null;
  modal.innerHTML='<form id="calendarimport"><div class="dialoghead"><h2>Импорт календаря на год</h2><button type="button" class="textbutton" data-close>Закрыть</button></div>'+
    '<label>Год импорта<input id="calendar-import-year" type="number" min="1900" max="2099" value="'+year+'"></label>'+
    '<label>Файл JSON или CSV<input id="calendar-import-file" type="file" accept=".json,.csv,application/json,text/csv"></label>'+
    '<p class="muted">Колонки: <code>ref_date</code> (или <code>date</code>), <code>title</code>, <code>fasting</code>, <code>readings</code>. Даты — <code>YYYY-MM-DD</code> или <code>ДД.ММ.ГГГГ</code>. Импорт обновляет только <code>calendar_reference</code>.</p>'+
    '<div id="calendar-import-preview" class="calendar-import-preview"><p class="muted">Выберите JSON или CSV. Дни других лет и строки с ошибками не импортируются.</p></div>'+
    '<div class="dialogfoot"><button type="button" class="secondary" data-close>Отмена</button><button type="submit" class="primary" id="calendar-import-submit" disabled>Импортировать</button></div></form>';
  modal.showModal();
  const fileEl=modal.querySelector('#calendar-import-file'), yearEl=modal.querySelector('#calendar-import-year');
  fileEl.onchange=async ev=>{
    const f=ev.target.files?.[0];if(!f)return;
    try{
      const text=await f.text();
      calendarImport=parseCalendarData(text,f.name,Number(yearEl.value)||year);
      renderCalendarImportPreview();
    }catch(e){calendarImport=null;renderCalendarImportPreview();error(e);}
  };
  yearEl.onchange=()=>{
    const y=Number(yearEl.value);
    if(!Number.isInteger(y)||y<1900||y>2099){yearEl.value=year;toast('Год должен быть от 1900 до 2099');return;}
    if(calendarImport){
      try{calendarImport=parseCalendarData(calendarImport.text,calendarImport.fileName,y);renderCalendarImportPreview();}catch(e){error(e);}
    }
  };
  modal.querySelector('#calendarimport').onsubmit=async ev=>{
    ev.preventDefault();
    if(!calendarImport?.rows?.length)return;
    const s=calendarImport;
    if(!confirm('Импортировать '+s.rows.length+' дней за '+s.year+'? Записи календаря за эти даты будут обновлены. График и храмы не изменятся.'))return;
    const btn=modal.querySelector('#calendar-import-submit');btn.disabled=true;btn.textContent='Импорт…';
    try{
      await importCalendarRows(s);
      modal.close();calendarImport=null;
      toast('Импортировано дней: '+s.rows.length);
    }catch(e){btn.disabled=false;btn.textContent='Импортировать';error(e);}
  };
}
async function importCalendarRows(state){
  const importedAt=new Date().toISOString();
  const payload=state.rows.map(r=>({...r,imported_at:importedAt}));
  for(let i=0;i<payload.length;i+=100){
    await api('calendar_reference','POST',payload.slice(i,i+100),'?on_conflict=ref_date,calendar_style','resolution=merge-duplicates,return=minimal');
  }
  if(config.cloud&&mode==='supabase'&&auditAvailable){
    await logAudit([{section:'Календарь',action:'импортировано',entity_name:state.year+' год',detail:'Дней: '+state.rows.length+' · '+(state.fileName||'файл'),changes:{}}]);
  }
  calendarMeta={...calendarMeta,checked:false};
  if(year===state.year){calendarMonthKey='';calendarMonthLoaded=false;calendarRefs=new Map();}
  await loadCalendarMeta(year);
  if(page==='schedule')await loadCalendarMonth();
  render();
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

function openDeleteConfirm(id){
  const e=data.entries.find(x=>x.id===id);
  if(!e)return;
  const c=e.church_id?church(e.church_id):null;
  const kids=data.entries.filter(x=>x.parent_id===e.id).length;
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Удаление записи</h2>'+
    '<p class="confirmtitle">Удалить запись / день '+esc(shortDate(e.date))+'?</p>'+
    '<p class="muted">'+esc(e.time)+' · '+esc(e.service_type)+(c?' · '+esc(c.name):'')+'</p>'+
    '<p class="muted">Запись будет удалена из базы. Действие нельзя отменить.'+(kids?' Связанная запись останется и будет отвязана.':'')+'</p>'+
    '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Отменить</button>'+
    '<button type="button" class="primary dangerbtn" data-confirm-delete="'+esc(id)+'">Удалить</button></div></div>';
  confirmDialog.showModal();
}
async function deleteEntry(id){
  if(!data.entries.some(e=>e.id===id))return;
  const next=clone();
  next.entries=next.entries.filter(e=>e.id!==id);
  next.entries=next.entries.map(e=>e.parent_id===id?{...e,parent_id:null}:e);
  try{
    await commit(next);
    confirmDialog.close();
    if(modal.open)modal.close();
    editing=null;candidateIds=[];
    toast('Запись удалена');
  }catch(err){error(err);}
}

async function saveInlineEntry(id,patch,message){
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  const next=clone(),idx=next.entries.findIndex(e=>e.id===id);
  if(idx<0)return;
  const updated={...entry,...patch};
  next.entries[idx]=updated;
  if(patch.status)next.entries=syncChildren(next.entries,updated);
  try{await commit(next);toast(message);}catch(err){error(err);render();}
}
async function setInlineStatus(id,value){
  const entry=data.entries.find(e=>e.id===id);
  if(!entry||!STATUSES[value])return;
  if(value==='confirmed'&&!entry.church_id){error('Для подтверждения выберите храм.');render();return;}
  if(value===entry.status)return;
  await saveInlineEntry(id,{status:value},'Статус обновлён');
}
async function saveInlineColor(id,value){
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  const color=String(value??'').slice(0,5).trim();
  if(color===String(entry.color??''))return;
  await saveInlineEntry(id,{color},'Цвет обновлён');
}
async function saveInlineWine(id,value){
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  const n=Math.max(0,Math.min(10,Math.round(Number(value)||0)));
  if(Number(entry.wine)===n)return;
  await saveInlineEntry(id,{wine:n},'Вино обновлено');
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
  if(action==='calendar-import')return openCalendarImport();
  if(action==='calendar-refresh')return refreshCalendarMonth();
  if(action==='generate'){
    const fresh=monthSuggestions().map(e=>({...e,wine:e.church_id?wineFor(church(e.church_id)):1}));
    if(!fresh.length)return toast('Новых строк для месяца нет.');
    if(!confirm('Добавить '+fresh.length+' строк? Уже существующие записи и правила будут пропущены, пустые дни не сохраняются.'))return;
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
  if(b.hasAttribute('data-close-confirm'))return confirmDialog.close();
  if(b.hasAttribute('data-sidebar-toggle')){sidebarCollapsed=!sidebarCollapsed;try{localStorage.setItem('liturgy-sidebar-collapsed',sidebarCollapsed?'1':'0');}catch{}render();return;}
  if(b.dataset.nav){page=b.dataset.nav;search='';if(page==='audit'&&config.cloud&&mode==='supabase'){loadAudit().then(render);return;}render();return;}
  if(b.dataset.deleteEntry)return openDeleteConfirm(b.dataset.deleteEntry);
  if(b.dataset.confirmDelete){deleteEntry(b.dataset.confirmDelete).catch(error);return;}
  if(b.dataset.quickRule){const s=monthSuggestions().find(x=>x.id===b.dataset.quickRule);if(s)editEntry(null,s);else error('Правило не найдено.');return;}
  if(b.dataset.quickDate)return editEntry(null,{date:b.dataset.quickDate});
  if(b.dataset.edit)return editEntry(b.dataset.edit);
  if(b.dataset.church)return editChurch(b.dataset.church);
  if(b.dataset.rule)return editRule(b.dataset.rule);
  if(b.dataset.removeCandidate){candidateIds=candidateIds.filter(id=>id!==b.dataset.removeCandidate);drawCandidates(modal.querySelector('[name="church_id"]')?.value);return;}
  if(b.dataset.action)doAction(b.dataset.action).catch(error);
});
document.addEventListener('change',ev=>{
  if(ev.target.id==='month'){month=Number(ev.target.value);calendarMonthRequest++;calendarMonthLoading=false;calendarMonthKey='';calendarMonthLoaded=false;calendarMonthError='';calendarRefs=new Map();render();}
  if(ev.target.id==='year'){const n=Number(ev.target.value);if(n>=1900&&n<=2099){year=n;calendarMonthRequest++;calendarMonthLoading=false;calendarMonthKey='';calendarMonthLoaded=false;calendarMonthError='';calendarRefs=new Map();render();}else{ev.target.value=year;toast('Год должен быть от 1900 до 2099');}}
  if(ev.target.id==='print-calendar'){printCalendar=ev.target.checked;render();}
  if(ev.target.id==='warningdays-setting'){setWarningDays(ev.target.value);render();}
  if(ev.target.id==='state-filter'){stateFilter=ev.target.value;document.querySelector('#church-list').innerHTML=churchList();}
  if(ev.target.id==='audit-section'){auditSection=ev.target.value;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.id==='audit-user'){auditUser=ev.target.value;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.matches?.('[data-status]')){setInlineStatus(ev.target.dataset.status,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-color]')){saveInlineColor(ev.target.dataset.color,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-wine]')){saveInlineWine(ev.target.dataset.wine,ev.target.value).catch(error);return;}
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
