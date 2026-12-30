import {STATUSES,LITURGY,VIGIL,GREAT_VESPERS,EVENT,LEGACY_EVENT_TYPES,iso,shortDate,stats,countsAsService,generate,syncChildren,quotaLimit,upcomingMandatoryService,BINDING_LABELS,OBLIGATION_LABELS,CHURCH_STATUSES,normalizeServiceType,typeLabel,isEventType,isLiturgyType,isVigilType,addDays,ruleDate,DEFAULT_CATALOG,DEFAULT_COLORS,DEFAULT_DISTRICTS,DEFAULT_CHURCH_KINDS,DEFAULT_QUOTA_CATEGORIES,setCatalogEventTypes} from './core.mjs';
import {config} from './config.mjs';
import {createClient} from './vendor/supabase-js.mjs';
import html2canvas from './vendor/html2canvas.mjs';
import {AlignmentType,BorderStyle,Document,ImageRun,Packer,PageOrientation,Paragraph,Table,TableCell,TableRow,TextRun,VerticalAlign,WidthType} from './vendor/docx.mjs';

const app=document.querySelector('#app'), modal=document.querySelector('#modal'), confirmDialog=document.querySelector('#confirm');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option=(v,label,selected,cls='')=>'<option value="'+esc(v)+'" '+(String(v)===String(selected)?'selected':'')+(cls?' class="'+esc(cls)+'"':'')+'>'+esc(label)+'</option>';
const today=iso(new Date());
let year=Math.max(2027,Number(today.slice(0,4))), month=1, page='schedule', mode='local', search='', stateFilter='all', data;
let statsYear=year, statsMonth=0, statsDistrict='all', statsChurch='all', statsView='all', statsSort='name-asc', statsTab='services', statsDataMode='confirmed', statsWineView='church', statsWineSort='bottles-desc', statsColorSort='count-desc', statsWineShowAll=false;
let cloudError='', accessMessage='', loginError='', loginEmail='';
const APP_USERS=[
  {role:'bishop',label:'Архиерей',email:'arhierey.zp@ukr.net',note:'Редактирование графика, печать и благословение месяца (без формирования месяца и календаря)'},
  {role:'editor',label:'Редактор',email:'genaelin2202@gmail.com',note:'Редактирование графика и справочников'},
  {role:'admin',label:'Администратор',email:'alexprokh@ukr.net',note:'Полный доступ: история, календарь, база'}
];
const ROLE_BY_EMAIL=Object.fromEntries(APP_USERS.map(u=>[String(u.email).toLowerCase(),u.role]));
const PERMISSIONS={
  bishop:{edit:false,scheduleEdit:true,generate:false,history:false,calendar:false,settings:false,bless:true},
  editor:{edit:true,scheduleEdit:true,generate:true,history:false,calendar:false,settings:false,bless:false},
  admin:{edit:true,scheduleEdit:true,generate:true,history:true,calendar:true,settings:true,bless:false}
};
function currentRole(){
  if(!config.cloud||mode!=='supabase')return 'admin';
  const email=String(authSession?.user?.email||'').trim().toLowerCase();
  return ROLE_BY_EMAIL[email]||'editor';
}
function can(permission){return !!PERMISSIONS[currentRole()]?.[permission];}
function currentPeriodKey(){return iso(new Date()).slice(0,7);}
function isPastPeriod(y=year,m=month){return (y+'-'+String(m).padStart(2,'0'))<currentPeriodKey();}
function scheduleEditing(){return can('scheduleEdit')&&(currentRole()==='admin'||!isPastPeriod());}
function canEditEntryDate(date){return can('scheduleEdit')&&(currentRole()==='admin'||String(date||'').slice(0,7)>=currentPeriodKey());}
function entriesTouchedInPast(prev,next){
  const before=new Map((prev.entries||[]).map(e=>[e.id,e]));
  const after=new Map((next.entries||[]).map(e=>[e.id,e]));
  for(const id of new Set([...before.keys(),...after.keys()])){
    const a=before.get(id),b=after.get(id);
    if(JSON.stringify(a)===JSON.stringify(b))continue;
    const date=(b?.date||a?.date||'');
    if(date.slice(0,7)<currentPeriodKey())return true;
  }
  return false;
}
function changedEntryMonths(prevEntries,nextEntries){
  const before=new Map((prevEntries||[]).map(e=>[e.id,e]));
  const after=new Map((nextEntries||[]).map(e=>[e.id,e]));
  const months=new Set();
  for(const id of new Set([...before.keys(),...after.keys()])){
    const a=before.get(id),b=after.get(id);
    if(JSON.stringify(a)===JSON.stringify(b))continue;
    for(const e of [a,b])if(e?.date)months.add(String(e.date).slice(0,7));
  }
  return months;
}
let authSession=null, supabase=null, cloudState=config.cloud?'checking':'local', cloudLoaded=false, cloudLoadPromise=null;
let warningDays=30, churchExtrasPresent=true, rulesExtrasPresent=true, editing=null, candidateIds=[], wineTouched=false, timeTouched=false;
let audit=[], auditAvailable=false, auditError='', auditSection='all', auditUser='all', auditSearch='', auditPageNo=1;
const AUDIT_PAGE_SIZE=50;
let calendarRefs=new Map(), calendarMonthKey='', calendarMonthLoading=false, calendarMonthLoaded=false, calendarMonthError='', calendarMonthRequest=0;
let calendarMeta={checked:false,available:false,loading:false,year:null,count:0,lastUpdate:null,error:''};
let calendarImport=null, printCalendar=false;
let sidebarCollapsed=false;
let scheduleSearch='', saveState='saved', undoDeleteState=null, toastAction=null, blessingProblemKey='';
let churchCombo=null, churchComboAnchor=null, colorCombo=null, colorComboAnchor=null;
let hiddenDays=new Set(), hiddenSuggestions=new Set();
try{const days=JSON.parse(localStorage.getItem('liturgy-hidden-days-v1')||'[]'),sugs=JSON.parse(localStorage.getItem('liturgy-hidden-suggestions-v1')||'[]');if(Array.isArray(days))hiddenDays=new Set(days.filter(Boolean));if(Array.isArray(sugs))hiddenSuggestions=new Set(sugs.filter(Boolean));}catch{}
try{sidebarCollapsed=localStorage.getItem('liturgy-sidebar-collapsed')==='1';}catch{}
try{if(window.matchMedia('(max-width:1400px)').matches)sidebarCollapsed=true;}catch{}
try{const saved=Number(localStorage.getItem('liturgy-warning-days-v2'));if(Number.isFinite(saved)&&saved>=1&&saved<=365)warningDays=Math.round(saved);}catch{}
const authKey=()=>config.anonKey||config.publishableKey||'';
const emptyData=()=>({churches:[],rules:[],entries:[],catalog:structuredClone(DEFAULT_CATALOG),colors:structuredClone(DEFAULT_COLORS),districts:structuredClone(DEFAULT_DISTRICTS),kinds:structuredClone(DEFAULT_CHURCH_KINDS),quotaCategories:structuredClone(DEFAULT_QUOTA_CATEGORIES),blessings:[],catalogAvailable:false,catalogColorRequiredAvailable:false,catalogQuickAddAvailable:false,colorsAvailable:false,districtCatalogAvailable:false,kindCatalogAvailable:false,quotaCatalogAvailable:false,quotaCategoryAvailable:false,quotaSnapshotsAvailable:false,lastQuotaSnapshot:null,blessingsAvailable:false,characteristicsReady:false});
let seed=config.cloud?{churches:[],rules:[],archive:[]}:await (await fetch('/seed.json')).json();
const storageKey='liturgy-workspace-v1';
const quotaSnapshotKey='liturgy-quota-snapshot-v1';
const localDefaults=()=>({churches:seed.churches,rules:seed.rules,entries:[],catalog:structuredClone(DEFAULT_CATALOG),colors:structuredClone(DEFAULT_COLORS),districts:structuredClone(DEFAULT_DISTRICTS),kinds:structuredClone(DEFAULT_CHURCH_KINDS),quotaCategories:structuredClone(DEFAULT_QUOTA_CATEGORIES),blessings:[],catalogAvailable:true,catalogColorRequiredAvailable:true,catalogQuickAddAvailable:true,colorsAvailable:true,districtCatalogAvailable:true,kindCatalogAvailable:true,quotaCatalogAvailable:true,quotaCategoryAvailable:true,quotaSnapshotsAvailable:true,lastQuotaSnapshot:null,blessingsAvailable:false,characteristicsReady:true});
try{
  if(config.cloud)data=emptyData();
  else{const saved=JSON.parse(localStorage.getItem(storageKey));data=saved?{...localDefaults(),...saved,catalog:Array.isArray(saved.catalog)&&saved.catalog.length?saved.catalog:structuredClone(DEFAULT_CATALOG),colors:Array.isArray(saved.colors)&&saved.colors.length?saved.colors:structuredClone(DEFAULT_COLORS),catalogAvailable:true,colorsAvailable:true,characteristicsReady:true}:localDefaults();}
}catch{data=config.cloud?emptyData():localDefaults();}
if(!config.cloud){
  try{const snap=JSON.parse(localStorage.getItem(quotaSnapshotKey));if(snap)data.lastQuotaSnapshot=snap;}catch{}
}
const church=id=>data.churches.find(c=>c.id===id);
function catalogAllRows(){
  const rows=Array.isArray(data.catalog)?data.catalog:DEFAULT_CATALOG;
  return [...rows].sort((a,b)=>(a.sort_order||0)-(b.sort_order||0)||String(a.name||'').localeCompare(String(b.name||''),'ru'));
}
function catalogRows(kind=null){
  return catalogAllRows().filter(c=>c.active!==false&&(!kind||c.kind===kind));
}
function catalogColorRequired(item){return item?.color_required!==false;}
function quickAddTypes(){
  if(config.cloud&&!data.catalogQuickAddAvailable)return [LITURGY,VIGIL,GREAT_VESPERS,EVENT];
  return catalogAllRows().filter(c=>(c.kind==='service'||c.kind==='event')&&c.active!==false&&c.quick_add===true).map(c=>c.name);
}
function catalogColorRequiredCell(item){
  if(item?.kind==='characteristic')return '—';
  return catalogColorRequired(item)?'<span class="cat-status cat-on">обязателен</span>':'<span class="cat-status cat-off">не обязателен</span>';
}
function districtCatalogAllRows(){
  const rows=Array.isArray(data.districts)?data.districts:DEFAULT_DISTRICTS;
  return [...rows].sort((a,b)=>(Number(a.sort_order)||0)-(Number(b.sort_order)||0)||String(a.name||'').localeCompare(String(b.name||''),'ru'));
}
function kindCatalogAllRows(){
  const rows=Array.isArray(data.kinds)?data.kinds:DEFAULT_CHURCH_KINDS;
  return [...rows].sort((a,b)=>(Number(a.sort_order)||0)-(Number(b.sort_order)||0)||String(a.name||'').localeCompare(String(b.name||''),'ru'));
}
function quotaCategoryRows(){
  const rows=Array.isArray(data.quotaCategories)?data.quotaCategories:DEFAULT_QUOTA_CATEGORIES;
  return [...rows].sort((a,b)=>Number(a.category)-Number(b.category));
}
function quotaCategoryFor(category){
  return quotaCategoryRows().find(r=>Number(r.category)===Number(category))||null;
}
function quotaCategoryChoices(selected=''){
  const rows=quotaCategoryRows().filter(r=>r.active!==false);
  const values=[...new Set([
    ...rows.map(r=>Number(r.category)),
    ...data.churches.map(c=>c.quota_category).filter(v=>v!=null&&v!=='').map(Number).filter(Number.isFinite),
    ...(selected!=null&&selected!==''?[Number(selected)].filter(Number.isFinite):[])
  ])];
  return values.map(v=>{const r=quotaCategoryFor(v);return {category:v,quota:r?.quota??null};});
}
function districtChoices(selected=''){
  const rows=districtCatalogAllRows().filter(r=>r.active!==false);
  const values=[...new Set([...rows.map(r=>r.name),...data.churches.map(c=>c.district).filter(Boolean),selected].filter(Boolean))];
  return values;
}
function kindChoices(selected=''){
  const rows=kindCatalogAllRows().filter(r=>r.active!==false);
  const values=[...new Set([...rows.map(r=>r.name),...data.churches.map(c=>c.kind).filter(Boolean),selected].filter(Boolean))];
  return values;
}
function serviceTypeOptions(current){
  const types=catalogRows().filter(c=>c.kind==='service'||c.kind==='event').map(c=>c.name);
  return [...new Set([...types,...data.rules.map(r=>normalizeServiceType(r.service_type)),current].filter(Boolean))];
}
function characteristicOptions(){return catalogRows('characteristic').map(c=>c.name);}
function colorCatalogAllRows(){
  const rows=Array.isArray(data.colors)?data.colors:DEFAULT_COLORS;
  return [...rows].sort((a,b)=>(a.sort_order||0)-(b.sort_order||0)||String(a.code||'').localeCompare(String(b.code||''),'ru'));
}
function colorCatalogRows(){return colorCatalogAllRows().filter(c=>c.active!==false);}
function defaultTimeForService(serviceType){
  const normalized=normalizeServiceType(serviceType);
  const row=catalogAllRows().find(c=>(c.kind==='service'||c.kind==='event')&&normalizeServiceType(c.name)===normalized&&c.active!==false);
  const value=String(row?.default_time||'').slice(0,5);
  if(value)return value;
  return normalized===VIGIL?'16:00':'09:00';
}
function applyCatalog(){setCatalogEventTypes(catalogRows('event').map(c=>c.name));}
applyCatalog();
const monthNames=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const week=['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота'];
const weekday=s=>week[new Date(s+'T12:00:00Z').getUTCDay()];
const uid=()=>crypto.randomUUID();
const monthPrefix=()=>year+'-'+String(month).padStart(2,'0');
const lastLabel=value=>value?shortDate(value):'нет данных';
const slotKey=e=>[e.date,e.time,e.church_id||'',e.service_type].join('|');
let toastTimer;
function toast(s,action=null){
  const el=document.querySelector('#toast');
  el.innerHTML=esc(s)+(action?' <button type="button" class="toast-action" data-toast-action="'+esc(action.id)+'">'+esc(action.label)+'</button>':'');
  el.classList.add('visible');clearTimeout(toastTimer);
  toastAction=action;
  toastTimer=setTimeout(()=>{el.classList.remove('visible');toastAction=null;},action?7000:4200);
}
function error(e){toast(e.message||String(e));}
function setSaveState(state){
  saveState=state;
  const el=document.querySelector('#save-state');if(!el)return;
  el.className='savebar '+state;
  el.innerHTML=state==='saving'?'<span class="savemark">…</span>Сохранение…':state==='error'?'<span class="savemark">!</span>Не удалось сохранить':'<span class="savemark">✓</span>Все изменения сохранены автоматически';
}
function setWarningDays(value){const n=Math.max(1,Math.min(365,Math.round(Number(value)||30)));warningDays=n;try{localStorage.setItem('liturgy-warning-days-v2',String(n));}catch{}return n;}
function quotaFor(c){if(!churchExtrasPresent)return 3;return quotaLimit(c);}
function quotaText(c,count,periodYear){const q=quotaFor(c);const text=q===null?count+' · без квоты':count+' / '+q;return periodYear?text+' за '+periodYear:text;}
function quotaBreakdown(c,date){
  const y=String(date||'').slice(0,4);let confirmed=0,planned=0;
  for(const e of data.entries){
    if(e.church_id!==c.id||!String(e.date||'').startsWith(y+'-')||e.status==='cancelled'||!countsAsService(e))continue;
    if(e.status==='confirmed')confirmed++;else planned++;
  }
  return {confirmed,planned};
}
function quotaExhausted(c,count){const q=quotaFor(c);return q!==null&&count>=q;}
function wineFor(c){if(!churchExtrasPresent)return 1;const n=Number(c?.default_wine);return Number.isFinite(n)?Math.max(0,Math.min(10,Math.round(n))):1;}
function churchState(c){const s=churchExtrasPresent?(c?.state||'active'):'active';return CHURCH_STATUSES[s]?s:'active';}
function stateLabel(c){return CHURCH_STATUSES[churchState(c)];}
function stateBadge(c){const s=churchState(c);return '<span class="state-badge state-'+s+'">'+esc(CHURCH_STATUSES[s])+'</span>';}
function entryDate(){return modal.querySelector('[name="date"]')?.value||monthPrefix()+'-01';}
function statsFor(c,date){return stats(c.id,data.entries,Number(date.slice(0,4))||year,today);}
function warningText(w){if(!w)return '';const what=w.kind==='rule'?'обязательная служба по правилу':'служба уже назначена';return 'Через '+w.days+' дн. '+what+' ('+shortDate(w.date)+')';}
function upcomingFor(c,date,excludeId=editing?.id||null){return upcomingMandatoryService(c.id,date,warningDays,data.rules,data.entries,excludeId);}
function churchOptionInner(c,date,excludeId=null){
  const y=Number((date||'').slice(0,4))||year;
  const s=statsFor(c,date),exhausted=quotaExhausted(c,s.count),w=upcomingFor(c,date,excludeId);
  const status=churchState(c)!=='active'?' '+stateBadge(c):'';
  const address=String(c.address||'').trim();
  return '<span class="combo-option-name">'+esc(c.name)+status+'</span>'+
    (address?'<small class="combo-option-address">'+esc(address)+'</small>':'')+
    '<small class="combo-option-quota">Квота: '+esc(quotaText(c,s.count,y))+(exhausted?' · квота исчерпана':'')+' · последняя: '+esc(lastLabel(s.last))+'</small>'+
    (w?'<small class="combo-option-alert" title="'+(w.feast?esc(w.feast):'')+'">⚠ '+esc(warningText(w))+'</small>':'');
}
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
const AUDIT_SECTIONS={churches:'Храмы',rules:'Правила',entries:'График',catalog:'Справочник'};
const AUDIT_FIELDS={
  churches:{name:'Название',address:'Адрес',kind:'Тип объекта',notes:'Примечание',district:'Благочиние',annual_quota:'Годовая квота',default_wine:'Вино по умолчанию',state:'Состояние'},
  rules:{binding:'Привязка',key:'Дата/ключ',feast:'Праздник',level:'Уровень',service_type:'Тип службы',time:'Время',vigil:'Всенощная накануне',church_id:'Храм',obligation:'Обязательность',notes:'Примечание',easter_offset:'Смещение от Пасхи',reviewed:'Проверено',color:'Цвет облачения',wine:'Кол-во вина'},
  entries:{date:'Дата',time:'Время',church_id:'Храм',service_type:'Тип службы',characteristics:'Характеристика',color:'Цвет облачения',wine:'Вино',reading:'Чтение',notes:'Примечание',status:'Статус',feast:'Праздник',candidates:'Кандидаты',source:'Источник',rule_id:'ID правила',parent_id:'Родительская запись'},
  catalog:{name:'Название',kind:'Вид',sort_order:'Порядок',active:'Активен'}
};
function auditValue(table,field,value){
  if(field==='characteristics')return (Array.isArray(value)?value:[]).join(', ')||'—';
  if(field==='kind'&&table==='catalog')return {service:'Служба',event:'Мероприятие',characteristic:'Характеристика'}[value]||value||'—';
  if(field==='active')return value?'Да':'Нет';
  if(field==='state')return CHURCH_STATUSES[value]||value||'—';
  if(field==='status')return STATUSES[value]||value||'—';
  if(field==='service_type')return typeLabel(value)||'—';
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
  if(table==='catalog')return row.name||row.id;
  return [shortDate(row.date),row.time,typeLabel(row.service_type)].filter(Boolean).join(' · ');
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
  const keys=table==='churches'?['address','annual_quota','default_wine','state']:table==='rules'?['key','obligation','service_type','church_id']:table==='catalog'?['kind','sort_order','active']:['status','church_id','wine','time','characteristics'];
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
async function clearAuditLog(){
  if(currentRole()!=='admin')return;
  if(!confirm('Очистить журнал действий? Все записи будут удалены. Останется только одна запись о самой очистке. Отменить действие нельзя.'))return;
  try{
    const result=await api('rpc/clear_audit_log','POST',{},'','return=representation',true);
    auditSearch='';auditSection='all';auditUser='all';auditPageNo=1;
    await loadAudit();render();
    toast('Журнал очищен. Удалено записей: '+(result?.deleted??'—'));
  }catch(e){
    const msg=String(e?.message||e);
    if(/clear_audit_log/i.test(msg)&&(e?.status===404||e?.status===400||/does not exist/i.test(msg)))error('Выполните 2026_clear_audit_log.sql в Supabase SQL Editor — функция очистки журнала ещё не создана.');
    else error(msg);
  }
}
async function loadAudit(){
  auditError='';
  if(!can('history')){audit=[];auditAvailable=false;return;}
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
  if(!can('calendar'))return;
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
  if(!confirm('Перечитать календарь на '+monthNames[month-1]+' '+year+'? Найдено дней: '+rows.length+'. Назначения храмов и статусы не изменятся.'))return;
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
function calendarReadings(date){return calendarRefs.get(date)?.readings||'';}
function readingFor(e){return isEventType(e.service_type)?'':(e.reading||calendarReadings(e.date));}
function calendarContent(date,includeReadings=false){
  const r=calendarRefs.get(date);
  if(!r)return '<span class="muted">—</span>';
  const parts=[];
  if(r.title)parts.push('<div class="cal-print-rich">'+calendarTitleHtml(r.title)+'</div>');
  if(r.fasting)parts.push('<small class="cal-fast">'+esc(r.fasting)+'</small>');
  if(includeReadings&&r.readings)parts.push('<small class="cal-read">'+esc(r.readings)+'</small>');
  return parts.join('')||'<span class="muted">—</span>';
}
function calendarCell(date){return '<td class="calendar-cell">'+calendarContent(date)+'</td>';}
function calendarNotice(){
  if(!config.cloud||mode!=='supabase')return '';
  if(calendarMonthError)return '<div class="notice warn"><b>Календарь недоступен.</b> '+esc(calendarMonthError)+'</div>';
  if(calendarMonthLoading)return '<div class="notice">Загружаем православный календарь за '+esc(monthNames[month-1]+' '+year)+'…</div>';
  if(calendarMonthKey===monthPrefix()&&calendarMonthLoaded&&!calendarRefs.size)return '<div class="notice warn"><b>Календарь на '+esc(monthNames[month-1]+' '+year)+' не загружен.</b> '+(can('calendar')?'Импортируйте справочник в разделе «Правила». <button class="textbutton" data-nav="rules">Перейти в «Правила»</button>':'Обратитесь к администратору для импорта календаря.')+'</div>';
  return '';
}

async function logAudit(events){
  if(!config.cloud||mode!=='supabase'||!authSession?.user?.email||!events.length)return;
  const user=authSession.user;
  const payload=events.map(e=>({user_id:user.id,user_email:user.email,section:e.section,action:e.action,entity_id:e.entity_id??null,entity_name:e.entity_name||'',detail:e.detail||'',changes:e.changes||{}}));
  try{
    await api('audit_log','POST',payload,'','return=minimal');
    if(can('history')){
      const stamp=new Date().toISOString();
      audit=[...payload.map((e,i)=>({...e,id:'local-'+Date.now()+'-'+i,created_at:stamp})),...audit].slice(0,1000);
    }
  }catch(e){
    if(can('history')){
      auditAvailable=false;
      auditError=e.status===404?'Журнал действий ещё не создан. Выполните 2026_audit_log.sql.':e.message;
    }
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
  if(!loginEmail)loginEmail=APP_USERS[0].email;
  const selected=APP_USERS.find(u=>u.email===loginEmail);
  app.innerHTML=authMarkup(
    '<form id="loginform" class="authform" autocomplete="on">'+
    (loginError?'<div class="authmsg error" role="alert">'+esc(loginError)+'</div>':'')+
    '<label>Пользователь<select id="login-user" name="login-user">'+APP_USERS.map(u=>'<option value="'+esc(u.email)+'" '+(u.email===loginEmail?'selected':'')+'>'+esc(u.label)+'</option>').join('')+'<option value="__other__" '+(!selected?'selected':'')+'>Другой пользователь…</option></select></label>'+
    '<input type="hidden" name="email" id="login-email" type="email" value="'+esc(loginEmail)+'">'+
    '<label class="loginemailfield" id="login-email-field" '+(selected||!loginEmail?'hidden':'')+'>Email<input name="email-manual" id="login-email-manual" type="email" autocomplete="username" value="'+esc(selected?'':loginEmail)+'" placeholder="name@example.com"></label>'+
    '<label>Пароль<input name="password" id="login-password" type="password" required autocomplete="current-password"></label>'+
    '<button class="primary authsubmit" id="login-submit" type="submit">Войти</button>'+
    '<p class="authhint">Доступ только для сотрудников, которым выдан аккаунт. Регистрация в приложении не предусмотрена.</p>'+
    '</form>','Вход в кабинет','Выберите пользователя и введите пароль');
  const form=document.querySelector('#loginform');
  const emailInput=form.querySelector('#login-email');
  const userSelect=form.querySelector('#login-user');
  const manualField=form.querySelector('#login-email-field');
  const manualInput=form.querySelector('#login-email-manual');
  userSelect.onchange=()=>{
    if(userSelect.value==='__other__'){
      manualField.hidden=false;manualInput.focus();
      loginEmail=manualInput.value.trim();emailInput.value=loginEmail;
    }else{
      manualField.hidden=true;loginEmail=userSelect.value;emailInput.value=loginEmail;
      form.querySelector('#login-password')?.focus();
    }
  };
  manualInput.oninput=()=>{loginEmail=manualInput.value.trim();emailInput.value=loginEmail;};
  form.onsubmit=async ev=>{
    ev.preventDefault();
    const f=new FormData(form);
    const email=String(f.get('email')||f.get('email-manual')||'').trim(), password=String(f.get('password')||'');
    loginEmail=email;
    if(!email||!password){loginError='Выберите пользователя и введите пароль.';renderLogin();return;}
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
  if(selected||loginEmail)form.querySelector('#login-password')?.focus();
  else userSelect.focus();
}
async function signOut(){
  try{if(supabase)await supabase.auth.signOut();}catch{}
  authSession=null; cloudLoaded=false; cloudState='signedOut'; data=emptyData(); mode='local'; accessMessage=''; loginError=''; loginEmail=''; page='schedule'; search=''; editing=null; candidateIds=[]; audit=[]; auditAvailable=false; auditError=''; auditPageNo=1; resetCalendarState(); printCalendar=false;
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
async function api(table,method='GET',body=null,query='',prefer=null,returnJson=false){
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
    return method==='GET'||returnJson?res.json():null;
  }
  throw Error('Supabase: не удалось подтвердить сессию (401).');
}
async function allRows(table,order='id'){
  let rows=[];
  for(let offset=0;;offset+=500){
    const batch=await api(table,'GET',null,'?select=*&order='+encodeURIComponent(order)+'&limit=500&offset='+offset);
    rows.push(...batch);if(batch.length<500)return rows;
  }
}
async function commit(next,auditSummary=null){
  setSaveState('saving');
  try{
    if(config.cloud&&mode!=='supabase')throw Error('Облачные данные недоступны.');
    if(currentRole()!=='admin'&&entriesTouchedInPast(data,next))throw Error('Прошлые месяцы может изменять только администратор.');
    if(!rulesExtrasPresent)next={...next,rules:next.rules.map(({color,wine,...rest})=>rest)};
    const changedMonths=changedEntryMonths(data.entries,next.entries);
    if(mode==='supabase'){
      for(const [key,table] of [['churches','churches'],['rules','rules'],['entries','schedule_entries']]){
        const old=new Map(data[key].map(x=>[x.id,JSON.stringify(x)]));
        let changed=next[key].filter(x=>old.get(x.id)!==JSON.stringify(x));
        if(key==='entries'&&!data.characteristicsReady)changed=changed.map(row=>{const {characteristics,...rest}=row;return rest;});
        for(let i=0;i<changed.length;i+=100)await api(table,'POST',changed.slice(i,i+100));
        const nextIds=new Set(next[key].map(x=>x.id));
        for(const row of data[key].filter(x=>!nextIds.has(x.id)))await api(table,'DELETE',null,'?id=eq.'+encodeURIComponent(row.id));
      }
    }else localStorage.setItem(storageKey,JSON.stringify(next));
    const events=config.cloud&&mode==='supabase'&&authSession?.user?.email
      ?(auditSummary?[{...auditSummary}]:buildAuditEvents(data,next))
      :[];
    data=next;
    if(config.cloud&&changedMonths.size&&Array.isArray(data.blessings)){
      const stamp=new Date().toISOString(),email=authSession?.user?.email||'',uid=authSession?.user?.id||null;
      data.blessings=data.blessings.map(b=>changedMonths.has(String(b.year)+'-'+String(b.month).padStart(2,'0'))&&b.blessed_at?{...b,invalidated_at:stamp,invalidated_by:uid,invalidated_email:email}:b);
    }
    if(events.length)await logAudit(events);
    setSaveState('saved');
    render();
  }catch(e){setSaveState('error');throw e;}
}
const clone=()=>structuredClone(data);
async function loadCloud(){
  if(cloudLoadPromise)return cloudLoadPromise;
  cloudLoadPromise=(async()=>{
    if(!authSession){cloudState='signedOut';render();return;}
    cloudState='loading';cloudError='';render();
    try{
      const [churches,rules,entries]=await Promise.all(['churches','rules','schedule_entries'].map(table=>allRows(table)));
      let catalog=[],catalogAvailable=false,colors=[],colorsAvailable=false,characteristicsReady=false,catalogColorRequiredAvailable=false,catalogQuickAddAvailable=false;
      let districts=structuredClone(DEFAULT_DISTRICTS),kinds=structuredClone(DEFAULT_CHURCH_KINDS),quotaCategories=structuredClone(DEFAULT_QUOTA_CATEGORIES),blessings=[],districtCatalogAvailable=false,kindCatalogAvailable=false,quotaCatalogAvailable=false,blessingsAvailable=false;
      let quotaCategoryAvailable=churches.some(c=>c&&typeof c==='object'&&Object.prototype.hasOwnProperty.call(c,'quota_category'));
      let quotaSnapshotsAvailable=false,lastQuotaSnapshot=null;
      try{catalog=await allRows('service_catalog');catalogAvailable=true;try{await api('service_catalog','GET',null,'?select=color_required&limit=1');catalogColorRequiredAvailable=true;}catch{}try{await api('service_catalog','GET',null,'?select=quick_add&limit=1');catalogQuickAddAvailable=true;}catch{}}catch{}
      try{colors=await allRows('color_catalog','code');colorsAvailable=true;}catch{}
      try{districts=await allRows('district_catalog','name');districtCatalogAvailable=true;}catch{}
      try{kinds=await allRows('church_kind_catalog','name');kindCatalogAvailable=true;}catch{}
      try{quotaCategories=await allRows('quota_category_catalog','category');quotaCatalogAvailable=true;}catch{}
      if(currentRole()==='admin'){try{const rows=await api('quota_snapshots','GET',null,'?select=*&order=id.desc&limit=1');lastQuotaSnapshot=Array.isArray(rows)?rows[0]||null:rows||null;quotaSnapshotsAvailable=true;}catch{}}
      try{blessings=await allRows('schedule_blessings','year,month');blessingsAvailable=true;}catch{}
      try{await api('schedule_entries','GET',null,'?select=characteristics&limit=1');characteristicsReady=true;}catch{}
      try{await api('rules','GET',null,'?select=color,wine&limit=1');rulesExtrasPresent=true;}catch{rulesExtrasPresent=false;}
      data={churches,rules,entries,catalog:catalog.length?catalog:structuredClone(DEFAULT_CATALOG),colors:colors.length?colors:structuredClone(DEFAULT_COLORS),districts:districts.length?districts:structuredClone(DEFAULT_DISTRICTS),kinds:kinds.length?kinds:structuredClone(DEFAULT_CHURCH_KINDS),quotaCategories:quotaCategories.length?quotaCategories:structuredClone(DEFAULT_QUOTA_CATEGORIES),blessings,catalogAvailable,catalogColorRequiredAvailable,catalogQuickAddAvailable,colorsAvailable,districtCatalogAvailable,kindCatalogAvailable,quotaCatalogAvailable,quotaCategoryAvailable,quotaSnapshotsAvailable,lastQuotaSnapshot,blessingsAvailable,characteristicsReady};
      mode='supabase';cloudLoaded=true;cloudState='ready';applyCatalog();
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
function invalidatedBlessingsBanner(){
  if(page==='print'||!config.cloud||!Array.isArray(data.blessings))return '';
  const rows=data.blessings.filter(b=>b.invalidated_at).sort((a,b)=>(a.year-b.year)||(a.month-b.month));
  if(!rows.length)return '';
  const first=rows[0],list=rows.map(b=>monthNames[b.month-1]+' '+b.year).join(', ');
  return '<div class="notice warn rebless-banner"><b>Требуется переблагословение:</b> '+esc(list)+'. '+
    (can('bless')?'Откройте месяц и нажмите «БЛАГОСЛОВЛЯЮ».':'Месяц должен повторно благословить архиерей.')+
    ' <button type="button" class="textbutton" data-open-invalidated="'+esc(first.year+'-'+String(first.month).padStart(2,'0'))+'">Открыть '+esc(monthNames[first.month-1]+' '+first.year)+'</button>'+
    (currentRole()==='admin'?' <button type="button" class="textbutton" data-nav="settings">Снять в настройках</button>':'')+'</div>';
}
const NAV_ICONS={
  schedule:'<rect x="3.5" y="5.5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path class="accent" d="M12 7.5v6.5M9.4 10.2h5.2"/><path class="accent" d="M7.5 14.8h2M14.5 14.8h2M7.5 17.8h2M14.5 17.8h2"/>',
  stats:'<path d="M3.5 20.2h17"/><rect class="accent" x="7" y="13.5" width="3" height="6.7" rx="1"/><rect x="10.7" y="9.6" width="3" height="10.6" rx="1"/><rect class="accent" x="14.4" y="5.7" width="3" height="14.5" rx="1"/>',
  churches:'<path d="M12 2.5v4M10 4.5h4"/><path d="M12 7c-2.2 1.7-3.8 3.5-3.8 5.7 0 1.5 1.1 2.6 2.5 3.3h2.6c1.4-.7 2.5-1.8 2.5-3.3C15.8 10.5 14.2 8.7 12 7z"/><path d="M8.4 16h7.2l4 4.4H4.4z"/><path d="M5 20.4v1.6M19 20.4v1.6M5 22h14"/><path d="M10.4 22v-2.7a1.6 1.6 0 0 1 3.2 0V22"/><path class="accent" d="M8.3 18.2h1.8M13.9 18.2h1.8"/>',
  rules:'<rect x="4.5" y="3" width="15" height="18" rx="3"/><path d="M7.5 3v18"/><path class="accent" d="M12 5.8v4M10 7.8h4"/><path class="accent" d="M8.8 12l1.6 1.6 2.8-2.8"/><path d="M14.8 12h2.2M14.8 15h2.2M8.8 18h8.2"/>',
  catalog:'<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8.5 3v18"/><path d="M5 7h3.5M5 11h3.5M5 15h3.5M5 19h3.5"/><path class="accent" d="M11.5 7.5h5M11.5 11.5h4M11.5 15.5h5"/><path class="accent" d="M14 21l-2.4 1.4v-3.4"/>',
  audit:'<path d="M4 11.5a8.5 8.5 0 1 1 2.4 7.4"/><path class="accent" d="M3.4 6.5v5h5"/><circle cx="12.5" cy="12.5" r="6.6"/><path d="M12.5 9v3.7l2.6 1.5"/>',
  print:'<path d="M7 9V4h9l3 3v2"/><path d="M16 4v3h3"/><rect x="4" y="9.5" width="16" height="8" rx="2"/><path d="M7 17.5h10v3.8H7z"/><rect class="accent" x="8.8" y="19" width="6.4" height="2.4" rx="0.7"/><path d="M7.3 13h3"/><circle cx="17" cy="13" r="1" fill="currentColor" stroke="none"/>',
  settings:'<circle class="accent" cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
};
function navIcon(id){
  return '<svg class="navicon-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'+(NAV_ICONS[id]||'')+'</svg>';
}
function shell(content){
  const nav=[
    ['schedule','График'],['stats','Статистика'],['churches','Храмы'],['rules','Правила'],['catalog','Справочник'],
    ...(can('history')?[['audit','История']]:[]),
    ['print','Печать / PDF'],
    ...(can('settings')?[['settings','Настройки']]:[])
  ];
  return '<div class="layout page-'+esc(page)+(sidebarCollapsed?' sidebar-collapsed':'')+'"><aside>'+
    '<div class="brand"><button type="button" class="brandmark" data-sidebar-toggle title="Свернуть/развернуть меню" aria-label="Свернуть или развернуть меню"><img src="./assets/gerb-256.webp" alt="Герб Запорожской епархии"></button><button type="button" class="brandtext" data-nav="schedule" title="График богослужений"><strong>Богослужения</strong><small>Запорожская епархия</small></button></div>'+
    '<div class="navlabel">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>'+nav.map(([id,label])=>
      '<button data-nav="'+id+'" class="navitem '+(page===id?'active':'')+'" title="'+label+'"><span class="navicon">'+navIcon(id)+'</span>'+label+'</button>').join('')+
    '</nav><div class="sidefoot"><i></i> '+(config.cloud?'Облачный кабинет':mode==='local'?'Локальное хранение':'Supabase')+
    (config.cloud&&authSession?.user?.email?'<span class="sideuser">'+esc(authSession.user.email)+'</span>':'')+
    (authSession?'<button type="button" class="textbutton sideout" data-action="signout">Выйти</button>':'')+
    '<small>Запорожская епархия</small></div></aside>'+
    '<button type="button" class="sidebar-backdrop" data-sidebar-backdrop aria-label="Свернуть меню"></button>'+
    '<main><div class="topbar"><span>Запорожская епархия</span><span class="topbar-right">'+
    (config.cloud&&authSession?.user?.email?'<span class="userpill" title="Вы вошли">'+esc(authSession.user.email)+'</span>':'')+
    '<span class="pill">'+(mode==='local'?'Локальная версия':'Supabase')+'</span></span></div>'+content+'</main></div>';
}
function header(kicker,title,subtitle,actions='',cls=''){
  return '<div class="pagehead'+(cls?' '+cls:'')+'"><div>'+(kicker?'<div class="eyebrow">'+kicker+'</div>':'')+'<h1>'+title+'</h1><p>'+subtitle+'</p></div><div class="actions">'+actions+'</div></div>';
}
const button=(action,label,primary=false)=>'<button class="'+(primary?'primary':'secondary')+(String(action).startsWith('new')?' addbutton':'')+'" data-action="'+action+'">'+label+'</button>';
function filters(){
  return '<div class="filters"><label>Месяц<select id="month">'+monthNames.map((n,i)=>option(i+1,n,month)).join('')+
    '</select></label><label>Год<input id="year" type="number" min="1900" max="2099" value="'+year+'"></label></div>';
}
function rowsForMonth(){return data.entries.filter(e=>e.date.startsWith(monthPrefix())).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));}
function scheduleEntryWithoutChurch(e){
  return !isEventType(e.service_type)&&!e.church_id;
}
function scheduleEntryServerEmpty(e){
  if(isEventType(e.service_type)||e.church_id)return false;
  const needsChoice=(e.status==='draft'||e.status==='choice')&&(e.status==='choice'||(Array.isArray(e.candidates)&&e.candidates.length>=2));
  return !needsChoice;
}
function colorRequiredForEntry(e){
  const kind=isEventType(e.service_type)?'event':'service';
  const row=catalogAllRows().find(c=>c.kind===kind&&normalizeServiceType(c.name)===normalizeServiceType(e.service_type));
  return row?catalogColorRequired(row):!isEventType(e.service_type);
}
function entryProblems(e){
  if(e.status==='cancelled')return [];
  const gaps=[];
  if(!String(e.service_type||'').trim())gaps.push('не указан тип службы');
  if(!isEventType(e.service_type)&&!e.church_id)gaps.push('не назначен храм');
  if(can('bless')){
    if(colorRequiredForEntry(e)&&!String(e.color||'').trim())gaps.push('не указан цвет облачения');
    if(!isEventType(e.service_type)&&isLiturgyType(e.service_type)&&!(Number(e.wine)>0))gaps.push('не указано вино');
  }
  return gaps;
}
function showProblemHighlights(){return blessingProblemKey===monthPrefix()||!!blessingFor(year,month);}
function daysOfMonth(y,m){
  const count=new Date(Date.UTC(y,m,0)).getUTCDate();
  return Array.from({length:count},(_,i)=>y+'-'+String(m).padStart(2,'0')+'-'+String(i+1).padStart(2,'0'));
}
function monthDays(){return daysOfMonth(year,month);}
function saveHiddenSchedule(){
  try{
    localStorage.setItem('liturgy-hidden-days-v1',JSON.stringify([...hiddenDays]));
    localStorage.setItem('liturgy-hidden-suggestions-v1',JSON.stringify([...hiddenSuggestions]));
  }catch{}
}
function noChurchRuleSuggestions(entries=data.entries){
  return monthSuggestions(entries).filter(s=>!isEventType(s.service_type)&&!s.church_id);
}
function visibleEmptyDays(entries=rowsForMonth(),suggestions=monthSuggestions()){
  const dates=new Set([...entries.map(e=>e.date),...suggestions.map(s=>s.date)]);
  return monthDays().filter(date=>!dates.has(date)&&!hiddenDays.has(date));
}
function hiddenScheduleRowsCount(){
  const prefix=monthPrefix();
  const hiddenDaysCount=[...hiddenDays].filter(date=>date.startsWith(prefix)).length;
  const hiddenSuggestionsCount=monthSuggestions(data.entries,true).filter(s=>hiddenSuggestions.has(s.id)).length;
  return hiddenDaysCount+hiddenSuggestionsCount;
}
function rulesOnDate(date){
  const y=Number(date.slice(0,4));
  return data.rules.filter(r=>{
    if(r.binding==='Переходящая'&&!r.reviewed)return false;
    return ruleDate(r,y)===date;
  });
}
function isGreatFeastTitle(value){
  const title=String(value||'');
  if(/Предпразднство|Отдание|Навечерие|Седмица|Неделя|Суббота|Попразднство/i.test(title))return false;
  return /Рождество Христово|Рождество Господа|Богоявление|Крещение Господне|Сретение|Благовещение|Вход Господень|Пасха|Воскресение Христово|Вознесение|Троица|Пятидесятница|Преображение|Успение|Воздвижение|Введение|Рождество Богородицы|Покров/i.test(title);
}
function isGreatFeastDate(date){
  if(rulesOnDate(date).some(r=>r.level==='Двунадесятый'||r.level==='Великий'||r.vigil===true))return true;
  const ref=calendarRefs.get(date);
  return !!(ref&&isGreatFeastTitle(calendarPlain(ref.title)));
}
function greatFeastTitle(date){
  const rule=rulesOnDate(date).find(r=>r.level==='Двунадесятый'||r.level==='Великий'||r.vigil===true);
  if(rule)return rule.feast||'';
  const ref=calendarRefs.get(date);
  const plain=ref?.title?calendarPlain(ref.title):'';
  return plain?String(plain).replace(/\.$/,'').trim():'';
}
function sundayDefaultsForMonth(base,y,m,entries=data.entries){
  const result=[];
  for(const date of daysOfMonth(y,m)){
    if(weekday(date)!=='воскресенье')continue;
    const litExists=entries.some(e=>e.date===date&&e.status!=='cancelled'&&isLiturgyType(e.service_type))||base.some(s=>s.date===date&&isLiturgyType(s.service_type));
    if(!litExists){
      result.push({id:'gen:sunday:'+date+':lit',date,time:'09:00',church_id:null,service_type:LITURGY,color:'',wine:1,reading:'',notes:'',status:'draft',feast:'Воскресная литургия',candidates:[],source:'generated-sunday',rule_id:null,parent_id:null});
    }
    const next=addDays(date,1);
    if(isGreatFeastDate(next)){
      const vigilExists=entries.some(e=>e.date===date&&e.status!=='cancelled'&&isVigilType(e.service_type))||base.some(s=>s.date===date&&isVigilType(s.service_type));
      if(!vigilExists){
        const title=greatFeastTitle(next);
        result.push({id:'gen:sunday:'+date+':vigil',date,time:'15:00',church_id:null,service_type:VIGIL,color:'',wine:1,reading:'',notes:'',status:'draft',feast:'Всенощное бдение'+(title?' · перед '+title:''),candidates:[],source:'generated-sunday',rule_id:null,parent_id:null});
      }
    }
  }
  return result;
}
const feastKey=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
function suggestionCovered(s,entries){
  const sf=feastKey(s.feast);
  return entries.some(e=>{
    if(e.id===s.id)return true;
    if(e.status==='cancelled')return false;
    if(s.rule_id&&e.rule_id&&s.rule_id===e.rule_id&&e.date===s.date)return true;
    if(e.date!==s.date||normalizeServiceType(e.service_type)!==normalizeServiceType(s.service_type))return false;
    if(e.time===s.time&&(e.church_id||'')===(s.church_id||''))return true;
    const ef=feastKey(e.feast);
    return !!sf&&!!ef&&sf===ef;
  });
}
function generatedForMonth(y,m,entries=data.entries){
  const prefix=y+'-'+String(m).padStart(2,'0');
  const base=[...generate(data.rules,y),...(y<2099?generate(data.rules,y+1):[])]
    .filter(e=>e.date.startsWith(prefix));
  return [...base,...sundayDefaultsForMonth(base,y,m,entries)];
}
function monthSuggestions(entries=data.entries,ignoreHidden=false){
  try{return generatedForMonth(year,month,entries).filter(s=>!suggestionCovered(s,entries)&&(ignoreHidden||!hiddenSuggestions.has(s.id)));}catch{return [];}
}
function dateCell(date,rowspan=1){
  return '<td class="datecell"'+(rowspan>1?' rowspan="'+rowspan+'"':'')+'><div class="datewrap"><div><b>'+shortDate(date)+'</b><small>'+weekday(date)+'</small></div>'+
    (scheduleEditing()?'<button type="button" class="dayadd" data-day-add="'+esc(date)+'" title="Добавить запись" aria-label="Добавить запись на '+esc(shortDate(date))+'">+</button>':'')+'</div></td>';
}

// ---------- Pages ----------
function candidateText(e,limit=3){
  const names=(e.candidates||[]).map(id=>church(id)?.name||id).filter(Boolean);
  return names.slice(0,limit).join(', ')+(names.length>limit?' …':'');
}
function entryChurchCell(e,readOnly=false){
  const c=e.church_id?church(e.church_id):null;
  const cstats=c?statsFor(c,e.date):null;
  const exhausted=c&&quotaExhausted(c,cstats.count);
  const names=candidateText(e);
  const content=c
    ?'<span class="churchname">'+esc(c.name)+'</span>'+(churchState(c)!=='active'?' '+stateBadge(c):'')+'<small>'+quotaText(c,cstats.count)+(exhausted?' · квота исчерпана':'')+' · '+esc(lastLabel(cstats.last))+'</small>'
    :'<span class="notassigned">Не назначен</span>'+(names?'<small>Кандидаты: '+esc(names)+'</small>':'<small>'+(readOnly?'':'Нажмите, чтобы выбрать храм')+'</small>');
  return '<td class="churchcell">'+(readOnly?'<div class="churchcombo-trigger readonlytrigger">'+content+'</div>':'<button type="button" class="churchcombo-trigger" data-combo-toggle="'+esc(e.id)+'" aria-haspopup="listbox" aria-expanded="false" title="Выбрать храм">'+content+'<span class="combo-caret">▾</span></button>')+'</td>';
}
function eventChurchCell(e,readOnly=false){
  const content='<span class="churchname">'+esc(e.feast||'Событие')+'</span><small>мероприятие</small>';
  return '<td class="churchcell">'+(readOnly?'<div class="churchlink eventlink readonlytrigger">'+content+'</div>':'<button type="button" class="churchlink eventlink" data-edit="'+esc(e.id)+'" title="Открыть событие">'+content+'</button>')+'</td>';
}
function ruleChurchCell(s,readOnly=false){
  const c=s.church_id?church(s.church_id):null;
  const names=candidateText(s);
  const content=c
    ?'<span class="churchname">'+esc(c.name)+'</span><small>по правилу</small>'
    :'<span class="notassigned">Не назначен</span>'+(names?'<small>Кандидаты: '+esc(names)+'</small>':(readOnly?'':'<small>Нажмите, чтобы добавить</small>'));
  return '<td class="churchcell">'+(readOnly?'<div class="churchlink readonlytrigger">'+content+'</div>':'<button type="button" class="churchlink" data-quick-rule="'+esc(s.id)+'" title="Назначить храм">'+content+'</button>')+'</td>';
}
function emptyChurchCell(date,readOnly=false){
  const content='<span class="notassigned">Не назначен</span>'+(readOnly?'':'<small>Нажмите, чтобы добавить</small>');
  return '<td class="churchcell">'+(readOnly?'<div class="churchlink readonlytrigger">'+content+'</div>':'<button type="button" class="churchlink" data-quick-date="'+esc(date)+'" title="Добавить запись">'+content+'</button>')+'</td>';
}
function serviceSelect(e){
  const current=normalizeServiceType(e.service_type);
  return '<select class="cellselect serviceselect" data-service-type="'+esc(e.id)+'" aria-label="Тип службы"'+(scheduleEditing()?'':' disabled')+'>'+serviceTypeOptions(current).map(t=>option(t,typeLabel(t),current)).join('')+'</select>';
}
function characteristicChips(e){
  const values=(Array.isArray(e.characteristics)?e.characteristics:[]).filter(Boolean);
  return values.length?'<div class="char-chips">'+values.map(v=>'<span class="char-chip">'+esc(v)+'</span>').join('')+'</div>':'';
}
function serviceCell(e){return '<td class="servicecell">'+serviceSelect(e)+characteristicChips(e)+'</td>';}
function ghostServiceCell(s,edit=true){
  const sundayDefault=s.source==='generated-sunday';
  return '<td class="servicecell"><span class="servicetype">'+esc(typeLabel(s.service_type))+'</span><small class="rule-edit-hint">'+(sundayDefault?'воскресная служба':'по правилу')+(edit?' · изменить':'')+'</small></td>';
}
function statusSelect(e){
  return '<select class="statusselect status-'+esc(e.status)+'" data-status="'+esc(e.id)+'" aria-label="Статус"'+(scheduleEditing()?'':' disabled')+'>'+Object.entries(STATUSES).map(([k,v])=>option(k,v,e.status)).join('')+'</select>';
}
function colorInput(e){return '<input class="cellinput colorinput" data-color="'+esc(e.id)+'" data-color-open maxlength="5" value="'+esc(e.color)+'" aria-label="Цвет облачения" autocomplete="off" aria-haspopup="listbox" aria-expanded="false">';}
function openColorCombo(input){
  if(!input||input.disabled)return;
  closeChurchCombo();
  closeColorCombo();
  const current=String(input.value||'').trim(),sel=current.toLowerCase(),rows=colorCatalogRows();
  const panel=document.createElement('div');panel.className='colorcombo-pop';panel.setAttribute('role','listbox');
  const option=(code,label,selected)=>'<button type="button" class="color-combo-option'+(selected?' selected':'')+'" data-color-pick="'+esc(code)+'" role="option"><b>'+esc(code||'—')+'</b><span>'+esc(label)+'</span></button>';
  let html=option('','Без цвета',!sel);
  for(const c of rows)html+=option(c.code,c.name||'',String(c.code||'').toLowerCase()===sel);
  if(current&&!rows.some(c=>String(c.code||'').toLowerCase()===sel))html+=option(current,'текущее значение',true);
  panel.innerHTML='<div class="color-combo-list">'+html+'</div>';
  (input.closest('dialog')||document.body).appendChild(panel);
  colorCombo={input,panel};colorComboAnchor=input;input.setAttribute('aria-expanded','true');
  const rect=input.getBoundingClientRect(),width=Math.min(220,window.innerWidth-24),margin=12,gap=6;
  panel.style.width=width+'px';
  panel.style.left=Math.max(margin,Math.min(rect.left,window.innerWidth-width-margin))+'px';
  const spaceBelow=Math.max(0,window.innerHeight-rect.bottom-gap-margin),spaceAbove=Math.max(0,rect.top-gap-margin);
  const openBelow=spaceBelow>=spaceAbove;
  panel.style.maxHeight=Math.max(120,Math.min(340,openBelow?spaceBelow:spaceAbove))+'px';
  const h=panel.offsetHeight,top=openBelow?rect.bottom+gap:Math.max(margin,rect.top-gap-h);
  panel.style.top=top+'px';
}
function closeColorCombo(){
  if(!colorCombo)return;
  if(colorComboAnchor)colorComboAnchor.setAttribute('aria-expanded','false');
  colorCombo.panel?.remove();
  colorCombo=null;colorComboAnchor=null;
}
function pickColor(value){
  if(!colorCombo)return;
  const input=colorCombo.input,next=String(value||''),old=input.value;
  closeColorCombo();
  if(old!==next){input.value=next;input.dispatchEvent(new Event('change',{bubbles:true}));}
}
function wineInput(e){
  const id=esc(e.id),value=Math.max(0,Math.min(10,Math.round(Number(e.wine)||0)));
  return '<select class="cellselect wineinput" data-wine="'+id+'" aria-label="Вино, бутылок">'+Array.from({length:11},(_,i)=>option(i,i,value)).join('')+'</select>';
}
function readingCell(e,readOnly=false){
  if(isEventType(e.service_type))return '<td class="readingcell"><textarea class="celltextarea readinginput reading-na" readonly tabindex="-1" rows="3" aria-label="Чтения">—</textarea></td>';
  const auto=calendarReadings(e.date),value=e.reading||auto;
  const fromCalendar=!e.reading&&!!auto;
  return '<td class="readingcell"><textarea class="celltextarea readinginput'+(fromCalendar?' from-calendar':'')+(readOnly?' reading-static':'')+'" '+(readOnly?'readonly tabindex="-1"':'data-reading="'+esc(e.id)+'"')+' rows="3" placeholder="Чтения..." title="'+(fromCalendar?'Подставлено из calendar_reference':'Чтения записи')+'">'+esc(value)+'</textarea></td>';
}
function readingCellForDate(date){
  const value=calendarReadings(date),editable=can('calendar');
  return '<td class="readingcell"><textarea class="celltextarea readinginput reading-static" '+(editable?'data-calendar-reading="'+esc(date)+'"':'readonly tabindex="-1"')+' rows="3" aria-label="Чтения из календаря" title="'+(value?'Чтения из calendar_reference':'')+'">'+(value?esc(value):'')+'</textarea></td>';
}
async function saveCalendarReading(date,value){
  if(!can('calendar'))return;
  const before=calendarRefs.get(date)||{};
  const row={ref_date:date,calendar_style:'julian_ru',title:before.title||'',fasting:before.fasting||'',readings:String(value??''),source_url:before.source_url||CALENDAR_SOURCE,imported_at:new Date().toISOString()};
  await api('calendar_reference','POST',[{ref_date:row.ref_date,calendar_style:row.calendar_style,title:row.title,fasting:row.fasting,readings:row.readings,source_url:row.source_url,imported_at:row.imported_at}],'?on_conflict=ref_date,calendar_style','resolution=merge-duplicates,return=minimal');
  calendarRefs.set(date,{...before,ref_date:date,calendar_style:'julian_ru',title:row.title,fasting:row.fasting,readings:row.readings});
  await logAudit([{section:'Календарь',action:'изменено',entity_name:shortDate(date),detail:'Чтения обновлены в таблице',changes:{readings:{from:before.readings||'',to:row.readings}}}]);
  updateScheduleBody();toast('Чтения обновлены');
}
function shortFasting(value){
  const s=String(value||'').trim();if(!s)return '';
  return s.length<=42?s:s.split('. ')[0].replace(/\.$/,'');
}
const MAJOR_FEAST_RE=/(Богоявление|Крещение Господне|Навечерие|Сретение|Благовещение|Вход Господень|Пасха|Воскресение Христово|Вознесение|Троица|Пятидесятница|Преображение|Успение|Воздвижение|Введение|Покров|Собор|Святых жен-мироносиц|Перенесение мощей|Рождество Христово|Рождество Господа|Рождество Пресвятой Богородицы|Рождество Богородицы)/i;
const calendarNorm=s=>String(s||'').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function feastFamily(value){
  const n=calendarNorm(value);if(!n||/навечерие|предпразднство|отдание/.test(n))return '';
  if(/рождество/.test(n))return 'рождество';
  if(/богоявление|крещение/.test(n))return 'богоявление';
  if(/пасха|воскресение/.test(n))return 'пасха';
  if(/троица|пятидесятница/.test(n))return 'троица';
  if(/покров/.test(n))return 'покров';
  if(/успение/.test(n))return 'успение';
  if(/воздвижение/.test(n))return 'воздвижение';
  if(/введение/.test(n))return 'введение';
  if(/сретение/.test(n))return 'сретение';
  if(/благовещение/.test(n))return 'благовещение';
  if(/преображение/.test(n))return 'преображение';
  if(/вознесение/.test(n))return 'вознесение';
  if(/вход господень/.test(n))return 'вход';
  if(/собор/.test(n))return 'собор';
  return '';
}
function calendarPlain(value){
  const raw=String(value||'');
  if(raw.trim().startsWith('{')){try{const o=JSON.parse(raw);if(o&&o.v===1)return [o.heading,...(o.lines||[]).map(line=>(line.parts||[]).map(p=>p.text||'').join(''))].filter(Boolean).join(' ');}catch{}}
  return raw;
}
function calendarMainFeast(date){
  const raw=calendarRefs.get(date)?.title||'';if(!String(raw).trim())return '';
  if(String(raw).trim().startsWith('{')){
    try{const o=JSON.parse(raw);const lines=(o.lines||[]).filter(l=>!l.minor);const main=lines.find(l=>l.marker&&l.marker!=='0'&&l.marker!=='o')||lines.find(l=>l.marker!=='o')||lines[0];return main?((main.parts||[]).map(p=>p.text||'').join('').trim()):'';}catch{}
  }
  const plain=calendarPlain(raw),colon=plain.indexOf(':');return (colon>0?plain.slice(0,colon):plain).trim();
}
function calendarRichHtml(obj){
  let html='';
  if(obj.heading)html+='<div class="cal-rich-heading">'+esc(obj.heading)+'</div>';
  for(const line of obj.lines||[]){
    const linePlain=(line.parts||[]).map(p=>p.text||'').join('').trim();
    const feastLine=!line.minor&&/^(Навечерие|Богоявление|Рождество|Крещение|Сретение|Благовещение|Вход Господень|Пасха|Воскресение|Вознесение|Троица|Пятидесятница|Преображение|Успение|Воздвижение|Введение|Покров)/i.test(linePlain);
    const cls='cal-rich-line'+(line.minor?' cal-minor':'')+(line.bold?' cal-bold':'')+(feastLine?' cal-feast-line':'');
    const bullet=!line.minor&&line.marker&&line.marker!=='o'?'<span class="cal-bullet">•</span>':'';
    const parts=(line.parts||[]).map(p=>{
      const text=esc(p.text||'');
      if(p.class==='main')return '<span class="cal-main">'+text+'</span>';
      if(p.class==='abbr')return '<span class="cal-abbr">'+text+'</span>';
      if(p.class==='abbr-gold')return '<span class="cal-abbr-gold">'+text+'</span>';
      if(p.class==='minor')return '<span class="cal-minor">'+text+'</span>';
      if(p.class==='italic')return '<i>'+text+'</i>';
      return text;
    }).join('');
    html+='<div class="'+cls+'">'+bullet+parts+'</div>';
  }
  return html;
}
function calendarTitleHtml(value){
  const raw=String(value||'').trim();if(!raw)return '';
  if(raw.startsWith('{')){try{const o=JSON.parse(raw);if(o&&o.v===1&&Array.isArray(o.lines))return calendarRichHtml(o);}catch{}}
  const colon=raw.indexOf(':');
  if(colon>0)return '<span class="cal-main">'+esc(raw.slice(0,colon+1))+'</span><span class="cal-list">'+esc(raw.slice(colon+1))+'</span>';
  return MAJOR_FEAST_RE.test(raw)?'<span class="cal-main">'+esc(raw)+'</span>':'<span class="cal-saint">'+esc(raw)+'</span>';
}
function ownFeastsForDay(dayEntries,daySuggestions,date){
  const out=[],seen=new Set();
  const refTitle=calendarRefs.get(date)?.title||'',refPlain=calendarPlain(refTitle),refNorm=calendarNorm(refPlain),refFamily=feastFamily(refPlain);
  for(const row of [...dayEntries,...daySuggestions]){
    const feast=String(row.feast||'').trim();if(!feast)continue;
    const key=feastKey(feast);if(seen.has(key))continue;
    const ownNorm=calendarNorm(feast);
    if(refNorm&&ownNorm&&(refNorm.includes(ownNorm)||ownNorm.includes(refNorm)))continue;
    const ownFamily=feastFamily(feast);
    if(refFamily&&ownFamily&&refFamily===ownFamily)continue;
    seen.add(key);out.push(feast);
  }
  return out;
}
function calendarDayCell(date,rowspan,ownFeasts=[]){
  const ref=calendarRefs.get(date),parts=[];
  if(ref?.title)parts.push('<div class="cal-fulltitle">'+calendarTitleHtml(ref.title)+'</div>');
  const fast=shortFasting(ref?.fasting);
  if(fast)parts.push('<div class="cal-fast-line">'+esc(fast)+'</div>');
  if(ownFeasts.length)parts.push('<div class="cal-own"><span>Праздник:</span> '+ownFeasts.map(f=>'<b>'+esc(f)+'</b>').join('; ')+'</div>');
  if(!parts.length)parts.push('<span class="muted">—</span>');
  const title=ref?[calendarPlain(ref.title),ref.fasting].filter(Boolean).join(' · '):'';
  return '<td class="calendar-cell calendar-daycell"'+(rowspan>1?' rowspan="'+rowspan+'"':'')+(title?' title="'+esc(title)+'"':'')+'><div class="cal-scroll-wrap" style="height:'+(Math.max(1,rowspan)*104)+'px"><div class="cal-day-scroll">'+parts.join('')+'</div><div class="cal-scroll-rail"><div class="cal-scroll-thumb"></div></div></div></td>';
}
function trashIcon(){return '<svg class="trashicon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v6m4-6v6"/></svg>';}
function rowDeleteCell(e){
  return '<td class="deletecell"><button type="button" class="rowdelete" data-delete-inline="'+esc(e.id)+'" title="Удалить запись" aria-label="Удалить запись">'+trashIcon()+'</button></td>';
}
function ghostDeleteCell(s){
  return '<td class="deletecell"><button type="button" class="rowdelete ghostdelete" data-delete-ghost="'+esc(s.id)+'" title="Скрыть подсказку правила" aria-label="Скрыть подсказку правила">'+trashIcon()+'</button></td>';
}
function emptyDeleteCell(date){
  return '<td class="deletecell"><button type="button" class="rowdelete ghostdelete" data-delete-day="'+esc(date)+'" title="Скрыть свободный день" aria-label="Скрыть свободный день">'+trashIcon()+'</button></td>';
}
function entryRow(e,dateHtml='',calendarHtml=''){
  const sun=weekday(e.date)==='воскресенье',event=isEventType(e.service_type),edit=scheduleEditing();
  const gaps=showProblemHighlights()?entryProblems(e):[];
  const cls=[sun?'sunday':'',event?'event-row':'',gaps.length?'problem-row':''].filter(Boolean).join(' ');
  return '<tr class="'+cls+'"'+(gaps.length?' title="'+esc('Пропуски: '+gaps.join('; '))+'"':'')+'>'+calendarHtml+dateHtml+'<td class="timecell">'+(gaps.length?'<span class="problem-flag" title="'+esc('Пропуски: '+gaps.join('; '))+'" aria-label="Есть пропуски">!</span>':'')+(edit?'<button type="button" class="timebutton" data-edit="'+esc(e.id)+'" title="Изменить запись">'+esc(e.time)+'</button>':'<span class="timebutton">'+esc(e.time)+'</span>')+'</td>'+serviceCell(e)+
    (event?eventChurchCell(e,!edit):entryChurchCell(e,!edit))+
    '<td class="colorcell">'+(event?'<span class="muted">—</span>':edit?colorInput(e):'<span>'+esc(e.color||'—')+'</span>')+'</td><td class="winecell">'+(event?'<span class="muted">—</span>':edit?wineInput(e):'<span>'+esc(e.wine)+'</span>')+'</td>'+
    readingCell(e,!edit)+'<td class="statuscell">'+statusSelect(e)+'</td>'+(edit?rowDeleteCell(e):'')+'</tr>';
}
function ruleRow(s,dateHtml='',calendarHtml=''){
  const sun=weekday(s.date)==='воскресенье',edit=scheduleEditing();
  const sundayDefault=s.source==='generated-sunday';
  return '<tr class="rule-ghost'+(sun?' sunday':'')+'"'+(edit?' data-rule-edit="'+esc(s.id)+'" title="Нажмите на строку, чтобы изменить и добавить её"':'')+'>'+calendarHtml+dateHtml+'<td class="timecell">'+esc(s.time)+'</td>'+ghostServiceCell(s,edit)+ruleChurchCell(s,!edit)+
    '<td class="muted-cell">—</td><td class="muted-cell">—</td>'+readingCellForDate(s.date)+
    '<td class="statuscell"><span class="status status-rule">'+(sundayDefault?'Воскресенье':'Правило')+'</span></td>'+(edit?ghostDeleteCell(s):'')+'</tr>';
}
function emptyDayRow(date,dateHtml='',calendarHtml=''){
  const sun=weekday(date)==='воскресенье',edit=scheduleEditing();
  return '<tr class="empty-day'+(sun?' sunday':'')+'">'+calendarHtml+dateHtml+'<td class="timecell">—</td><td class="servicecell"><span class="empty-label">Нет записи</span></td>'+emptyChurchCell(date,!edit)+
    '<td class="muted-cell">—</td><td class="muted-cell">—</td>'+readingCellForDate(date)+
    '<td class="statuscell"><span class="status status-empty">Пусто</span></td>'+(edit?emptyDeleteCell(date):'')+'</tr>';
}
function scheduleFilters(){
  return '<label>Месяц<select id="month">'+monthNames.map((n,i)=>option(i+1,n,month)).join('')+'</select></label>'+
    '<label>Год<input id="year" type="number" min="1900" max="2099" value="'+year+'"></label>';
}
function kpiChip(label,value,cls=''){return '<span class="kpi-chip'+(cls?' '+cls:'')+'"><small>'+label+'</small><b>'+value+'</b></span>';}
function saveBar(){return '<div class="savebar'+' '+saveState+'" id="save-state">'+(saveState==='saving'?'<span class="savemark">…</span>Сохранение…':saveState==='error'?'<span class="savemark">!</span>Не удалось сохранить':'<span class="savemark">✓</span>Все изменения сохранены автоматически')+'</div>';}
function scheduleSearchTextForEntry(e){
  const ref=calendarRefs.get(e.date);
  return [typeLabel(e.service_type),e.service_type,...(Array.isArray(e.characteristics)?e.characteristics:[]),e.feast,e.time,e.notes,e.reading,e.color,e.wine,church(e.church_id)?.name||'',...(e.candidates||[]).map(id=>church(id)?.name||''),ref?.title,ref?.fasting,ref?.readings].join(' ').toLowerCase();
}
function scheduleSearchTextForSuggestion(s){
  const ref=calendarRefs.get(s.date);
  return [typeLabel(s.service_type),s.service_type,s.feast,s.time,church(s.church_id)?.name||'',...(s.candidates||[]).map(id=>church(id)?.name||''),ref?.title,ref?.fasting,ref?.readings].join(' ').toLowerCase();
}
function scheduleTableBody(){
  const rows=rowsForMonth(),suggestions=monthSuggestions(),q=scheduleSearch.trim().toLowerCase();
  const entriesByDate=new Map(),suggestionsByDate=new Map();
  for(const e of rows){if(!entriesByDate.has(e.date))entriesByDate.set(e.date,[]);entriesByDate.get(e.date).push(e);}
  for(const s of suggestions){if(!suggestionsByDate.has(s.date))suggestionsByDate.set(s.date,[]);suggestionsByDate.get(s.date).push(s);}
  let html='',shown=0;
  for(const date of monthDays()){
    const dayEntries=entriesByDate.get(date)||[],daySuggestions=suggestionsByDate.get(date)||[];
    let dayRows=[];
    if(!dayEntries.length&&!daySuggestions.length){
      if(hiddenDays.has(date))continue;
      dayRows.push({type:'empty'});
    }
    else{
      for(const e of dayEntries)dayRows.push({type:'entry',data:e});
      for(const s of daySuggestions)dayRows.push({type:'rule',data:s});
    }
    if(q){
      dayRows=dayRows.filter(row=>row.type==='entry'?scheduleSearchTextForEntry(row.data).includes(q):row.type==='rule'?scheduleSearchTextForSuggestion(row.data).includes(q):false);
      if(!dayRows.length)continue;
    }
    const dateHtml=dateCell(date,dayRows.length);
    const calendarHtml=calendarDayCell(date,dayRows.length,ownFeastsForDay(dayEntries,daySuggestions,date));
    shown+=dayRows.length;
    dayRows.forEach((row,i)=>{
      const cell=i===0?dateHtml:'',calCell=i===0?calendarHtml:'';
      if(row.type==='entry')html+=entryRow(row.data,cell,calCell);
      else if(row.type==='rule')html+=ruleRow(row.data,cell,calCell);
      else html+=emptyDayRow(date,cell,calCell);
    });
  }
  if(q&&!shown)return '<tr class="search-empty"><td colspan="10">Ничего не найдено. Измените запрос или очистите поиск.</td></tr>';
  return html;
}
function syncCalScroll(el){
  const wrap=el.closest('.cal-scroll-wrap');if(!wrap)return;
  const rail=wrap.querySelector('.cal-scroll-rail'),thumb=wrap.querySelector('.cal-scroll-thumb');if(!rail||!thumb)return;
  const track=rail.clientHeight,ratio=Math.min(1,el.clientHeight/Math.max(el.scrollHeight,1)),h=Math.max(18,Math.round(track*ratio));
  const max=Math.max(0,el.scrollHeight-el.clientHeight),pos=max?el.scrollTop/max:0;
  thumb.style.height=h+'px';thumb.style.transform='translateY('+Math.round((track-h)*pos)+'px)';
  rail.classList.toggle('is-scrollable',max>0);
}
function syncCalScrolls(){document.querySelectorAll('.cal-day-scroll').forEach(syncCalScroll);}
function syncScheduleX(){
  const scroll=document.querySelector('#schedule-scroll'),wrap=document.querySelector('#schedule-xscroll');
  const rail=wrap?.querySelector('.schedule-xrail'),thumb=wrap?.querySelector('.schedule-xthumb');
  if(!scroll||!wrap||!rail||!thumb)return;
  const max=Math.max(0,scroll.scrollWidth-scroll.clientWidth);
  wrap.hidden=max<=0;
  if(max<=0){rail.classList.remove('is-scrollable');rail.setAttribute('aria-valuenow','0');return;}
  const track=rail.clientWidth,trackW=Math.max(1,track);
  const width=Math.max(48,Math.round(trackW*scroll.clientWidth/Math.max(scroll.scrollWidth,1)));
  const pos=max?Math.min(1,Math.max(0,scroll.scrollLeft/max)):0;
  thumb.style.width=width+'px';
  thumb.style.transform='translateX('+Math.round((trackW-width)*pos)+'px)';
  rail.classList.add('is-scrollable');
  rail.setAttribute('aria-valuenow',String(Math.round(pos*100)));
}
function syncScheduleXSoon(){requestAnimationFrame(syncScheduleX);}
function updateScheduleBody(){const body=document.querySelector('#schedule-tbody');if(body){body.innerHTML=scheduleTableBody();syncCalScrolls();syncScheduleXSoon();}}
function blessingFor(y,m){return (data.blessings||[]).find(b=>Number(b.year)===Number(y)&&Number(b.month)===Number(m))||null;}
function blessingPlaqueHtml(y,m){
  if(!config.cloud)return '';
  const b=blessingFor(y,m);
  if(!b)return can('bless')?'':'<span class="bless-plaque pending" title="График ещё не благословлён">НЕ БЛАГОСЛОВЛЕНО</span>';
  if(b.invalidated_at){
    const w=auditWhen(b.invalidated_at),old=auditWhen(b.blessed_at);
    const who=b.invalidated_email?' · '+b.invalidated_email:'';
    return '<span class="bless-plaque invalidated" title="Было благословлено '+esc(old.date)+' в '+esc(old.time)+'; изменено '+esc(w.date)+' в '+esc(w.time)+who+'">ИЗМЕНЕНО '+esc(w.date)+'</span>';
  }
  const w=auditWhen(b.blessed_at);
  return '<span class="bless-plaque" title="Благословено '+esc(w.date)+' в '+esc(w.time)+'">БЛАГОСЛОВЛЕНО '+esc(w.date)+'</span>';
}
function blessBlockerLine(b){
  const raw=String(b.date||'');const date=/^\d{2}\.\d{2}\.\d{4}$/.test(raw)?raw:shortDate(raw);
  const type=typeLabel(b.service_type)||b.service_type||'Служба';
  if(b.reason==='church'){
    const n=Number(b.candidates)||0;
    return '<b>'+esc(date)+'</b> — надо выбрать храм'+(n>1?' (выбор из '+esc(n)+' храмов)':'')+'.<small> '+esc(type)+'</small>';
  }
  if(b.reason==='wine')return '<b>'+esc(date)+'</b> — '+esc(type)+': укажите вино больше 0.';
  if(b.reason==='color')return '<b>'+esc(date)+'</b> — '+esc(type)+': укажите цвет облачения.';
  return '<b>'+esc(date)+'</b> — '+esc(type)+': проверьте заполнение.';
}
function showBlessBlockers(blockers){
  const lines=[...blockers].map(blessBlockerLine).map(html=>'<li>'+html+'</li>').join('');
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Благословение пока недоступно</h2>'+
    '<p class="muted">'+esc(monthNames[month-1])+' '+esc(year)+'</p>'+
    '<p>Перед благословением исправьте:</p>'+
    '<ul class="bless-blockers">'+lines+'</ul>'+
    '<p class="muted">Пустые служебные строки без храма убираются автоматически; строки «На выбор» нужно назначить.</p>'+
    '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Понятно</button></div></div>';
  confirmDialog.showModal();
}
async function openBlessDialog(){
  if(!can('bless'))return;
  if(!config.cloud||mode!=='supabase')return;
  if(isPastPeriod()){
    const previous=blessingFor(year,month);
    if(!previous?.invalidated_at){error(previous?'Прошлый месяц не изменялся после благословения.':'Прошлый месяц не был благословлён; первоначальное благословение прошлого месяца недоступно.');return;}
  }
  try{
    await cleanEmptyRowsBeforeBless();
    const preview=await api('rpc/bless_schedule_month','POST',{p_year:year,p_month:month,p_apply:false},'','return=representation',true);
    if(!Array.isArray(preview.blockers)){
      error('Сервер ещё не выполняет проверку благословения. Выполните 2026_blessing_validation.sql в Supabase SQL Editor.');
      return;
    }
    if(preview.blockers.length){blessingProblemKey=monthPrefix();render();showBlessBlockers(preview.blockers);return;}
    blessingProblemKey=monthPrefix();
    const existing=blessingFor(year,month);
    confirmDialog.innerHTML='<div class="confirmbox"><h2>Благословение графика</h2>'+
      '<p class="muted">'+esc(monthNames[month-1])+' '+year+'</p>'+
      '<p class="confirmtitle">Ваше Высокопреосвященство!</p>'+
      '<p>'+(existing?'Новых служб к подтверждению':'Всего служб подтверждается')+': <b>'+esc(preview.services??0)+'</b>. Из них выбор храма был в <b>'+esc(preview.choice??0)+'</b>.</p>'+
      (existing?'<p class="muted">Счётчик показывает только черновики и «На выбор»; уже подтверждённые службы сохраняются.</p>':'')+
      (preview.events?'<p class="muted">Мероприятий также будет подтверждено: '+esc(preview.events)+'.</p>':'')+
      (preview.empty?'<p class="muted">Пустых строк без храма будет удалено: '+esc(preview.empty)+'.</p>':'')+
      '<p class="muted">Все «Черновик» и «На выбор» станут «Подтверждено».</p>'+
      (existing?(existing.invalidated_at
        ?'<p class="muted">График был благословлён '+esc(auditWhen(existing.blessed_at).date)+', затем изменён '+esc(auditWhen(existing.invalidated_at).date)+'. Сейчас благословение не активно.</p>'
        :'<p class="muted">График уже был благословлён '+esc(auditWhen(existing.blessed_at).date)+'; повторное благословение обновит дату.</p>'):'')+
      '<p class="confirmtitle">Вы согласны?</p>'+
      '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Нет</button><button type="button" class="primary blessconfirm" data-bless-confirm>Да</button></div></div>';
    confirmDialog.showModal();
    const yes=confirmDialog.querySelector('[data-bless-confirm]'),no=confirmDialog.querySelector('[data-close-confirm]');
    yes.onclick=async()=>{
      yes.disabled=true;no.disabled=true;yes.textContent='Благословляю…';
      try{
        await api('rpc/bless_schedule_month','POST',{p_year:year,p_month:month,p_apply:true},'','return=representation',true);
        confirmDialog.close();
        toast('График благословлён: «'+monthNames[month-1]+' '+year+'»');
        await loadCloud();
      }catch(e){
        yes.disabled=false;no.disabled=false;yes.textContent='Да';
        error('Не удалось благословить: '+(e?.message||e));
      }
    };
  }catch(e){
    const msg=String(e?.message||e);
    if(/bless_schedule_month|schedule_blessings|function/i.test(msg)&&(e?.status===404||e?.status===400))error('Выполните 2026_blessing.sql в Supabase SQL Editor — функция благословения ещё не создана.');
    else error('Не удалось подготовить благословение: '+msg);
  }
}
function schedule(){
  if(config.cloud&&mode==='supabase'&&authSession&&!calendarMonthLoading&&(!calendarMonthLoaded||calendarMonthKey!==monthPrefix()))loadCalendarMonth();
  const rows=rowsForMonth();
  const unresolved=rows.filter(e=>!isEventType(e.service_type)&&!e.church_id&&e.status!=='cancelled').length;
  const emptyRows=rows.filter(scheduleEntryWithoutChurch);
  const emptySuggestions=noChurchRuleSuggestions();
  const emptyDays=visibleEmptyDays(rows);
  const emptyTotal=(emptyRows.length||emptySuggestions.length)?emptyRows.length+emptySuggestions.length+emptyDays.length:0;
  const hiddenCount=hiddenScheduleRowsCount();
  const problemRows=showProblemHighlights()?rows.filter(e=>e.status!=='cancelled'&&entryProblems(e).length).length:0;
  const confirmed=rows.filter(e=>e.status==='confirmed').length;
  const actions=(scheduleEditing()?'<button class="secondary addbutton" data-action="new" title="Добавить одну запись вручную">+ Запись</button>':'')+
    (scheduleEditing()&&emptyTotal?'<button class="secondary" data-action="delete-empty" title="Удалить служебные записи без храма, скрыть подсказки без храма и пустые дни. Восстановить скрытые строки можно кнопкой «Показать скрытые».">Удалить пустые строки ('+emptyTotal+')</button>':'')+
    (hiddenCount?'<button class="secondary" data-action="show-hidden" title="Вернуть скрытые подсказки правил и пустые дни текущего месяца">Показать скрытые ('+hiddenCount+')</button>':'')+
    (config.cloud&&can('calendar')?'<button class="secondary" data-action="calendar-refresh" title="Заново загрузить справочный календарь выбранного месяца из базы. График и правила не меняются.">Перечитать календарь</button>':'')+
    (can('generate')&&scheduleEditing()?'<button class="primary" data-action="generate" title="Откроет выбор: добавить только недостающие строки или перезаполнить месяц с нуля. Сразу ничего не удаляется.">Сформировать месяц…</button>':'')+
    '<button class="secondary" data-nav="print" title="Печать только подтверждённых записей">Печать / PDF</button>'+
    blessingPlaqueHtml(year,month)+
    (can('bless')&&(!isPastPeriod()||blessingFor(year,month)?.invalidated_at)?'<button class="primary blessbutton" data-action="bless" title="Подтвердить черновики и выбор храма за выбранный месяц">БЛАГОСЛОВЛЯЮ</button>':'');
  let html=header('','График богослужений','Полный календарь месяца: назначения, правила и свободные дни.',actions,'schedule-head');
  html+=migrationNotice()+calendarNotice();
  if(config.cloud&&isPastPeriod()&&!scheduleEditing()){
    const rebless=can('bless')&&blessingFor(year,month)?.invalidated_at;
    html+='<div class="notice warn"><b>Прошлый период доступен только для просмотра.</b> '+(rebless?'График изменён после благословения — архиерей может переблагословить месяц. ':'')+'Изменять прошлые месяцы и годы может только администратор.</div>';
  }
  if(config.cloud&&mode==='supabase'&&!data.blessingsAvailable)html+='<div class="notice warn"><b>Благословение графика пока не подключено.</b> Выполните <code>2026_blessing.sql</code> в Supabase SQL Editor — после этого появится кнопка архиерея и отметка о благословении.</div>';
  if(problemRows)html+='<div class="notice danger"><b>'+(can('bless')?'Проблемные строки отмечены красным и значком «!» ('+problemRows+').':'Строки без храма отмечены красным и значком «!» ('+problemRows+').')+'</b> '+(can('bless')?'Воскресные строки остаются бледно-розовыми. Проверьте пропуски: не назначен храм, не указан цвет облачения по флагу, вино для Литургии.':'Назначьте храм; цвет облачения и вино проверяет архиерей при благословении.')+'</div>';
  html+='<div class="schedule-tools"><div class="schedule-toolbar"><div class="schedfilters">'+scheduleFilters()+'</div><div class="kpirow">'+
    kpiChip('Записей в месяце',rows.length)+kpiChip('Без назначения',unresolved,'warn')+kpiChip('Подтверждено',confirmed,'ok')+'</div></div>'+
    '<div class="schedule-toolbar sub"><div class="legend"><span><i class="lg-sunday"></i>воскресенье</span><span><i class="lg-event"></i>событие / мероприятие</span><span><i class="lg-empty"></i>свободный день</span></div>'+
    '<input id="schedule-search" type="search" placeholder="Поиск храма, службы, праздника..." value="'+esc(scheduleSearch)+'" aria-label="Поиск по графику"></div>'+
    '<details class="schedule-help"><summary>Что делают кнопки?</summary><div class="schedule-help-body">'+
    '<span><b>+ Запись</b> — добавить одну запись вручную.</span>'+
    (scheduleEditing()&&emptyTotal?'<span><b>Удалить пустые строки</b> — удалить служебные записи без храма (включая «На выбор»), а подсказки без храма и пустые дни скрыть; вернуть скрытые можно кнопкой «Показать скрытые».</span>':'')+
    (hiddenCount?'<span><b>Показать скрытые</b> — вернуть скрытые подсказки правил и пустые дни текущего месяца.</span>':'')+
    '<span><b>+ на дате</b> — быстро выбрать тип новой записи.</span>'+
    (config.cloud&&can('calendar')?'<span><b>Перечитать календарь</b> — заново загрузить справочный календарь месяца из базы; график не меняется.</span>':'')+
    (can('generate')?'<span><b>Сформировать месяц…</b> — откроет выбор: добавить недостающие, перезаполнить с нуля или перенести службы из прошлого года; сразу ничего не удаляется.</span>':'')+
    '<span><b>Печать / PDF</b> — печатать подтверждённые записи.</span>'+
    (can('bless')?'<span><b>БЛАГОСЛОВЛЯЮ</b> — архиерей подтверждает черновики и выбор храма за месяц.</span>':'')+
    '</div></details></div>';
  html+='<section class="panel schedule-panel"><div class="schedule-xscroll" id="schedule-xscroll" hidden><div class="schedule-xrail" role="scrollbar" aria-controls="schedule-scroll" aria-orientation="horizontal"><div class="schedule-xthumb"></div></div></div><div class="tablewrap schedule-scroll" id="schedule-scroll"><table class="schedule-table"><colgroup><col class="sc-calendar"><col class="sc-date"><col class="sc-time"><col class="sc-service"><col class="sc-church"><col class="sc-color"><col class="sc-wine"><col class="sc-reading"><col class="sc-status"><col class="sc-delete"></colgroup><thead><tr><th>Календарь / Праздник</th><th>Дата</th><th>Время</th><th>Служба</th><th>Храм / Кандидаты</th><th>Цв. обл.</th><th>Вино</th><th>Чтения</th><th>Статус</th><th>Удалить</th></tr></thead><tbody id="schedule-tbody">'+scheduleTableBody()+'</tbody></table></div>';
  if(!rows.length)html+='<p class="muted pad schedule-empty-note">В базе за этот месяц пока нет записей. Свободные дни не сохраняются как пустые строки — запись появится после назначения храма.</p>';
  return html+saveBar()+'</section>';
}
function quotaSnapshotData(){
  return {churches:data.churches.map(c=>({id:c.id,name:c.name,annual_quota:c.annual_quota??null,quota_category:c.quota_category??null}))};
}
async function saveQuotaSnapshot(label='Ручное сохранение'){
  if(currentRole()!=='admin')throw Error('Снимок квот доступен только администратору.');
  if(config.cloud&&!data.quotaSnapshotsAvailable)throw Error('Выполните 2026_quota_categories.sql — таблица снимков квот ещё не создана.');
  const snapshot=quotaSnapshotData();
  if(config.cloud){
    const row={created_by:authSession?.user?.id||null,created_email:authSession?.user?.email||'',label:String(label||''),data:snapshot};
    const rows=await api('quota_snapshots','POST',[row],'','return=representation',true);
    data.lastQuotaSnapshot=(Array.isArray(rows)?rows[0]:rows)||{created_at:new Date().toISOString(),label:String(label||''),data:snapshot};
    data.quotaSnapshotsAvailable=true;
  }else{
    data.lastQuotaSnapshot={id:Date.now(),created_at:new Date().toISOString(),created_by:null,created_email:'local',label:String(label||''),data:snapshot};
    try{localStorage.setItem(quotaSnapshotKey,JSON.stringify(data.lastQuotaSnapshot));}catch{}
    data.quotaSnapshotsAvailable=true;
  }
  return data.lastQuotaSnapshot;
}
function quotaSnapshotText(snap){
  if(!snap)return 'Снимков ещё нет.';
  const w=auditWhen(snap.created_at);
  return 'Последний снимок: '+esc(w.date)+' '+esc(w.time)+(snap.label?' — '+esc(snap.label):'');
}
function quotaSettingsSection(){
  if(currentRole()!=='admin')return '';
  const prev=year-1,supported=!config.cloud||data.quotaSnapshotsAvailable;
  const categoryReady=!config.cloud||(data.quotaCategoryAvailable&&data.quotaCatalogAvailable);
  const snap=data.lastQuotaSnapshot;
  const disabled=!supported?' disabled title="Выполните 2026_quota_categories.sql"':'';
  const categoryDisabled=!categoryReady||!supported?' disabled title="Выполните 2026_quota_categories.sql"':'';
  const restoreDisabled=!snap||!supported?' disabled':'';
  return '<section class="panel pad quota-year-settings"><h2>Квоты на год</h2>'+
    '<p class="muted">Заполнение перезаписывает годовые квоты храмов. Перед каждым заполнением автоматически сохраняется снимок текущих квот — его можно восстановить кнопкой ниже.</p>'+
    '<div class="notice warn"><b>Внимание:</b> квоты будут перезаписаны (сброшены) для храмов, выбранных режимом заполнения. Текущие квоты сохраняются в снимок.</div>'+
    (!supported?'<div class="cat-warning">Снимки квот недоступны: выполните <code>2026_quota_categories.sql</code>.</div>':'')+
    (!categoryReady?'<div class="cat-warning">Категории квот недоступны: выполните <code>2026_quota_categories.sql</code>.</div>':'')+
    '<div class="quota-admin-actions">'+
      '<button type="button" class="secondary" data-action="quota-snapshot"'+disabled+'>Сохранить текущие квоты</button>'+
      '<button type="button" class="secondary" data-action="quota-by-previous"'+disabled+'>Из '+prev+' года</button>'+
      '<button type="button" class="secondary" data-action="quota-by-category"'+categoryDisabled+'>По категориям</button>'+
      '<button type="button" class="secondary" data-action="quota-restore"'+restoreDisabled+'>Восстановить сохранённые</button>'+
    '</div>'+
    '<p class="muted quota-snapshot-line">'+quotaSnapshotText(snap)+'</p>'+
    '<p class="muted quota-note">«Из прошлого года» — по подтверждённым службам '+prev+' года для храмов с назначениями. «По категориям» — по значениям справочника «Категории квот»; храмы без категории не меняются.</p>'+
    '</section>';
}
async function saveQuotaSnapshotAction(){
  if(currentRole()!=='admin')return;
  try{await saveQuotaSnapshot('Ручное сохранение '+(new Date()).toLocaleString('ru-RU'));toast('Квоты сохранены в снимок');render();}catch(e){error(e);}
}
async function applyPreviousYearQuotas(){
  if(currentRole()!=='admin')return;
  if(config.cloud&&!data.quotaSnapshotsAvailable){error('Выполните 2026_quota_categories.sql — таблица снимков квот ещё не создана.');return;}
  const srcYear=year-1,prefix=srcYear+'-';
  const counts=new Map(data.churches.map(c=>[c.id,0]));
  let total=0;
  for(const e of data.entries){
    if(e.status!=='confirmed'||!countsAsService(e)||!e.church_id||!String(e.date||'').startsWith(prefix)||!counts.has(e.church_id))continue;
    counts.set(e.church_id,counts.get(e.church_id)+1);total++;
  }
  if(!total){error('За '+srcYear+' год нет подтверждённых служб для переноса.');return;}
  const zeros=[...counts.values()].filter(n=>n===0).length;
  if(!confirm('Внимание: годовые квоты всех храмов будут перезаписаны (сброшены) количеством подтверждённых служб за '+srcYear+' год. Всего служб: '+total+'. Храмов с квотой 0: '+zeros+'. Перед заполнением будет сохранён снимок текущих квот. Продолжить?'))return;
  try{await saveQuotaSnapshot('Автоснимок перед заполнением из '+srcYear+' года');}catch(e){error('Не удалось сохранить снимок квот: '+e.message);return;}
  const next=clone();next.churches=next.churches.map(c=>({...c,annual_quota:counts.get(c.id)||0}));
  await commit(next,{section:'Храмы',action:'квоты из прошлого года',entity_name:srcYear+' → '+year,detail:'Лимиты на '+year+' год: '+total+' служб; храмов с нулём: '+zeros});
  toast('Квоты на '+year+' год перенесены из '+srcYear+': '+total+' служб');
}
async function applyCategoryQuotas(){
  if(currentRole()!=='admin')return;
  if(config.cloud&&(!data.quotaCategoryAvailable||!data.quotaCatalogAvailable)){error('Выполните 2026_quota_categories.sql — категории квот ещё не подключены.');return;}
  if(config.cloud&&!data.quotaSnapshotsAvailable){error('Выполните 2026_quota_categories.sql — таблица снимков квот ещё не создана.');return;}
  const byCategory=new Map(quotaCategoryRows().filter(r=>r&&Number.isFinite(Number(r.quota))).map(r=>[Number(r.category),Math.max(0,Math.round(Number(r.quota)))]));
  const targets=data.churches.filter(c=>c.quota_category!=null&&byCategory.has(Number(c.quota_category)));
  const skipped=data.churches.length-targets.length;
  if(!targets.length){error('Ни одному храму не назначена категория. Назначьте категории в карточках храмов.');return;}
  if(!confirm('Внимание: квоты '+targets.length+' храмов будут перезаписаны (сброшены) по категориям. Храмов без категории или с неизвестной категорией: '+skipped+' — их квоты не изменятся. Перед заполнением будет сохранён снимок текущих квот. Продолжить?'))return;
  try{await saveQuotaSnapshot('Автоснимок перед заполнением по категориям');}catch(e){error('Не удалось сохранить снимок квот: '+e.message);return;}
  const next=clone();next.churches=next.churches.map(c=>byCategory.has(Number(c.quota_category))?{...c,annual_quota:byCategory.get(Number(c.quota_category))}:c);
  await commit(next,{section:'Храмы',action:'квоты по категориям',entity_name:year+' год',detail:'Заполнено по категориям: '+targets.length+'; без категории: '+skipped});
  toast('Квоты заполнены по категориям: '+targets.length);
}
async function restoreQuotaSnapshot(){
  if(currentRole()!=='admin')return;
  const snap=data.lastQuotaSnapshot;
  if(!snap||!snap.data||!Array.isArray(snap.data.churches)){error('Сохранённый снимок квот не найден.');return;}
  const w=auditWhen(snap.created_at);
  if(!confirm('Восстановить квоты из снимка от '+w.date+' '+w.time+'? Текущие квоты всех храмов будут перезаписаны.'))return;
  const saved=new Map(snap.data.churches.map(x=>[x.id,x]));
  const next=clone();
  next.churches=next.churches.map(c=>{
    const x=saved.get(c.id);if(!x)return c;
    const row={...c,annual_quota:x.annual_quota??null};
    if(Object.prototype.hasOwnProperty.call(x,'quota_category'))row.quota_category=x.quota_category??null;
    return row;
  });
  await commit(next,{section:'Храмы',action:'квоты восстановлены',entity_name:year+' год',detail:'Из снимка от '+w.date+' '+w.time+'; затронуто храмов: '+saved.size});
  toast('Квоты восстановлены из снимка');
}
function churchPage(){
  return header('СПРАВОЧНИК','Храмы','Адреса, объекты и сведения для назначения.',can('edit')?button('new-church','+ Храм',true):'')+
    migrationNotice()+
    (config.cloud&&!data.quotaCategoryAvailable?'<div class="notice warn"><b>Категории квот ещё не подключены.</b> Выполните <code>2026_quota_categories.sql</code> — после этого в карточке храма появится поле «Категория квоты» и колонка в таблице.</div>':'')+
    '<p class="muted quota-note">Квота годовая: в колонке «Квота» показаны только подтверждённые службы выбранного года; черновики и «На выбор» отображаются как запланированные, но в квоту не входят. С 1 января счётчик обнуляется, лимит храма сохраняется. Категория квоты задаётся в карточке храма; массовое заполнение — в «Настройках».</p>'+
    '<section class="panel"><div class="filters"><input id="search" placeholder="Поиск по названию, адресу, благочинию, категории, примечанию" value="'+esc(search)+'">'+
    '<label>Состояние<select id="state-filter">'+option('all','Все',stateFilter)+Object.entries(CHURCH_STATUSES).map(([k,v])=>option(k,v,stateFilter)).join('')+'</select></label></div><div id="church-list">'+churchList()+'</div></section>';
}
function churchList(){
  const q=search.toLowerCase();
  const rows=data.churches.filter(c=>(c.name+' '+c.address+' '+(c.district||'')+' '+(c.quota_category??'')+' '+(c.notes||'')+' '+c.id).toLowerCase().includes(q)&&(stateFilter==='all'||churchState(c)===stateFilter));
  if(!rows.length)return '<div class="cat-empty">Ничего не найдено.</div>';
  const categoryHead=data.quotaCategoryAvailable?'<th>Категория</th>':'';
  return '<div class="tablewrap"><table class="catalog-table church-table"><thead><tr><th>Название</th><th>Адрес</th><th>Благочиние</th>'+categoryHead+'<th>Квота за '+year+'</th><th>Вино по умолчанию</th><th>Состояние</th><th>Примечание</th></tr></thead><tbody>'+
    rows.map(c=>{
      const s=stats(c.id,data.entries,year,today),exhausted=quotaExhausted(c,s.count);
      const categoryCell=data.quotaCategoryAvailable?'<td class="cat-order" title="'+(c.quota_category!=null?'Квота категории: '+esc(quotaCategoryFor(c.quota_category)?.quota??'—'):'Категория не задана')+'">'+(c.quota_category!=null?'Категория '+esc(c.quota_category):'—')+'</td>':'';
      return '<tr class="'+(exhausted?'quota-exhausted':'')+'">'+
        '<td><button type="button" class="tablelink" data-church="'+esc(c.id)+'">'+esc(c.name)+'</button></td>'+
        '<td>'+esc(c.address||'—')+'</td><td>'+esc(c.district||'—')+'</td>'+categoryCell+
        '<td class="cat-time">'+esc(quotaText(c,s.count))+(exhausted?'<small class="cat-subline">квота исчерпана</small>':'')+'</td>'+
        '<td class="cat-order">'+esc(wineFor(c))+'</td><td>'+stateBadge(c)+'</td><td>'+esc(c.notes||'—')+'</td></tr>';
    }).join('')+'</tbody></table></div>';
}
function statsServiceEntries(entries){return entries.filter(e=>e.status!=='cancelled'&&!isEventType(e.service_type));}
function statsEventEntries(entries){return entries.filter(e=>e.status!=='cancelled'&&isEventType(e.service_type));}
function statsMonthOf(e){return Number(e.date.slice(5,7));}
function statsYearEntries(){return data.entries.filter(e=>e.date.startsWith(statsYear+'-'));}
function statsInScope(e){
  if(statsChurch!=='all')return e.church_id===statsChurch;
  if(statsDistrict!=='all'){const c=church(e.church_id);return !!(c&&(c.district||'Без благочиния')===statsDistrict);}
  return true;
}
function statsTabLabel(tab=statsTab){return tab==='wine'?'Вино':tab==='colors'?'Облачения':'Службы';}
function statsPeriodText(){return (statsMonth?monthNames[statsMonth-1]+' ':'')+statsYear+(statsMonth?'':' год');}
function statsFmt(value,digits=0){const n=Number(value);if(!Number.isFinite(n))return '—';return n.toLocaleString('ru-RU',{minimumFractionDigits:digits,maximumFractionDigits:digits});}
function statsFmtAvg(value){const n=Number(value);if(!Number.isFinite(n))return '—';return n.toLocaleString('ru-RU',{maximumFractionDigits:2});}
function statsRu(n,one,few,many){const v=Math.abs(Number(n)||0),n10=v%10,n100=v%100;if(n10===1&&n100!==11)return one;if(n10>=2&&n10<=4&&(n100<10||n100>=20))return few;return many;}
function statsEntryMatchesMode(e,mode=statsDataMode){
  if(mode==='confirmed')return e.status==='confirmed';
  if(mode==='planned')return e.status==='draft'||e.status==='choice';
  return true;
}
function statsFilterMode(entries,mode=statsDataMode){return entries.filter(e=>statsEntryMatchesMode(e,mode));}
function statsDataModeLabel(mode=statsDataMode){return mode==='planned'?'план (черновики и «На выбор»)':mode==='all'?'общее (подтверждённые + план)':'подтверждённые';}
function statsDataModeHeadLabel(mode=statsDataMode){return mode==='planned'?'План (черновики и «На выбор»)':mode==='all'?'Общее (подтверждённые + план)':'Подтверждённые';}
function statsDataModeShortLabel(mode=statsDataMode){return mode==='planned'?'план':mode==='all'?'общее':'подтверждённые';}
function statsDataModeKpiLabel(mode=statsDataMode){return mode==='planned'?'В плане':mode==='all'?'Всего служб':'Подтверждено';}
function statsWineKpiLabel(mode=statsDataMode){return mode==='planned'?'Вино (нужно)':mode==='all'?'Вино (всего)':'Вино (потрачено)';}
function statsDataModeHelp(mode=statsDataMode){return mode==='planned'?'План: черновики и «На выбор» — сколько служб ожидает подтверждения и сколько вина потребуется.':mode==='all'?'Общее: подтверждённые службы и план вместе.': 'Факт: сколько служб отработано и сколько вина потрачено.';}
function statsReportEntries(mode=statsDataMode,periodOnly=true){
  let rows=statsServiceEntries(data.entries.filter(e=>String(e.date||'').startsWith(statsYear+'-'))).filter(statsInScope);
  rows=statsFilterMode(rows,mode);
  if(periodOnly&&statsMonth)rows=rows.filter(e=>statsMonthOf(e)===statsMonth);
  return rows;
}
function statsServiceTypeGroups(entries,limit=4){
  const counts=new Map();
  for(const e of entries){const label=typeLabel(normalizeServiceType(e.service_type))||'Не указан';counts.set(label,(counts.get(label)||0)+1);}
  const sorted=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'ru'));
  const groups=sorted.slice(0,limit).map(([label,count])=>({label,count}));
  const rest=sorted.slice(limit);
  const restCount=rest.reduce((sum,x)=>sum+x[1],0);
  if(restCount)groups.push({label:'Другие',count:restCount});
  return {groups,total:entries.length,restNames:rest.map(x=>x[0]),restDetail:rest,restCount};
}
function statsTopChurches(entries,limit=8){
  const map=new Map();
  for(const e of entries){
    const c=e.church_id?church(e.church_id):null;
    const key=c?c.id:'__none__',name=c?c.name:'Без назначения';
    if(!map.has(key))map.set(key,{key,name,services:0});
    map.get(key).services++;
  }
  return [...map.values()].sort((a,b)=>b.services-a.services||a.name.localeCompare(b.name,'ru')).slice(0,limit);
}
function statsWineGroups(entries,by=statsWineView){
  const map=new Map();
  for(const e of entries){
    const c=e.church_id?church(e.church_id):null;
    let key,name;
    if(by==='district'){name=c?(c.district||'Без благочиния'):'Без назначения';key=name;}
    else{key=c?c.id:'__none__';name=c?c.name:'Без назначения';}
    if(!map.has(key))map.set(key,{key,name,services:0,bottles:0});
    const row=map.get(key);row.services++;row.bottles+=Number(e.wine)||0;
  }
  const rows=[...map.values()];
  if(statsWineSort==='name-asc')rows.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  else rows.sort((a,b)=>b.bottles-a.bottles||b.services-a.services||a.name.localeCompare(b.name,'ru'));
  return rows;
}
const STATS_COLOR_SWATCH={'Б':'#F6F2E8','БЗ':'#D6B158','Г':'#5381C5','З':'#3E8E55','К':'#B53A42','С':'#2D4E8E','Ф':'#7C4C9D','Ч':'#20252D'};
function statsColorSwatch(code){return STATS_COLOR_SWATCH[String(code||'').trim().toUpperCase()]||'#A9B9CC';}
function statsColorReport(entries){
  const catalog=colorCatalogAllRows(),byCode=new Map(),byName=new Map();
  for(const c of catalog){const code=String(c.code||'').trim(),name=String(c.name||'').trim();if(code)byCode.set(code.toLowerCase(),c);if(name)byName.set(name.toLowerCase(),c);}
  const counts=new Map();let colored=0,without=0;
  for(const e of entries){
    const raw=String(e.color||'').trim();if(!raw){without++;continue;}colored++;
    const match=byCode.get(raw.toLowerCase())||byName.get(raw.toLowerCase());
    const key=match?'cat:'+String(match.code).toLowerCase():'raw:'+raw.toLowerCase();
    if(!counts.has(key))counts.set(key,{count:0,raw});
    counts.get(key).count++;
  }
  const rows=[];
  for(const c of catalog){const code=String(c.code||'').trim();if(!code)continue;const key='cat:'+code.toLowerCase();rows.push({key,code,name:String(c.name||code),count:counts.get(key)?.count||0,catalog:true,swatch:statsColorSwatch(code)});}
  for(const [key,info] of counts){if(!key.startsWith('raw:'))continue;rows.push({key,code:info.raw,name:'Вне справочника',count:info.count,catalog:false,swatch:'#A9B9CC'});}
  if(statsColorSort==='name-asc')rows.sort((a,b)=>(a.code+' '+a.name).localeCompare(b.code+' '+b.name,'ru'));
  else rows.sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'ru'));
  return {rows,total:entries.length,colored,without,usedColors:rows.filter(r=>r.count>0).length,coverage:entries.length?Math.round(colored/entries.length*100):0};
}
function statsChurchesForFilter(){
  return data.churches.filter(c=>{
    if(statsChurch!=='all'&&c.id!==statsChurch)return false;
    if(statsDistrict!=='all'&&(c.district||'Без благочиния')!==statsDistrict)return false;
    return true;
  });
}
function statsQuotaSummary(churches){
  const values=churches.map(c=>quotaFor(c));
  const unlimited=values.some(v=>v===null);
  const total=values.reduce((sum,v)=>sum+(v||0),0);
  return {unlimited,total,label:unlimited?'без лимита':String(total)};
}
function statsPct(count,churches){
  const q=statsQuotaSummary(churches);
  if(q.unlimited||!q.total)return '—';
  return Math.round(count/q.total*100)+'%';
}
function statsCountsByMonth(entries){
  const months=Array(12).fill(0);
  for(const e of entries)months[statsMonthOf(e)-1]++;
  return months;
}
function statsPageData(){
  const yearEntries=statsYearEntries();
  const allServices=statsServiceEntries(yearEntries),allEvents=statsEventEntries(yearEntries);
  const allScoped=allServices.filter(statsInScope),allEventsScoped=allEvents.filter(statsInScope);
  const inPeriod=e=>!statsMonth||statsMonthOf(e)===statsMonth;
  const allPeriod=allScoped.filter(inPeriod),allEventsPeriod=allEventsScoped.filter(inPeriod);
  const scoped=statsFilterMode(allScoped),period=statsFilterMode(allPeriod);
  const scopedEvents=statsFilterMode(allEventsScoped),periodEvents=statsFilterMode(allEventsPeriod);
  const confirmedScoped=allScoped.filter(e=>e.status==='confirmed'),confirmedPeriod=allPeriod.filter(e=>e.status==='confirmed');
  const plannedScoped=allScoped.filter(e=>e.status==='draft'||e.status==='choice'),plannedPeriod=allPeriod.filter(e=>e.status==='draft'||e.status==='choice');
  const quotaChurches=statsChurchesForFilter();
  const rows=[];
  const quotaValue=row=>{const q=statsQuotaSummary(row.churches);return q.unlimited?Number.POSITIVE_INFINITY:q.total;};
  const cmpName=(a,b)=>String(a.label||'').localeCompare(String(b.label||''),'ru');
  const cmpRows=(a,b)=>{
    if(statsSort==='quota-desc'||statsSort==='quota-asc'){
      const diff=quotaValue(b)-quotaValue(a);
      if(diff)return statsSort==='quota-desc'?diff:-diff;
      return cmpName(a,b);
    }
    return statsSort==='name-desc'?cmpName(b,a):cmpName(a,b);
  };
  if(statsView==='all'){
    rows.push({label:'ВСЕГО',entries:allScoped,churches:quotaChurches,kind:'all'});
    if(statsDistrict==='all'&&statsChurch==='all')rows.push({label:'Без назначения',entries:allScoped.filter(e=>!e.church_id),churches:[],kind:'unassigned'});
  }else if(statsView==='district'){
    const groups=new Map();
    for(const c of quotaChurches){const name=c.district||'Без благочиния';if(!groups.has(name))groups.set(name,{label:name,churches:[],entries:[],kind:'district'});groups.get(name).churches.push(c);}
    for(const e of allScoped){const c=e.church_id?church(e.church_id):null;if(!c)continue;const name=c.district||'Без благочиния';if(groups.has(name))groups.get(name).entries.push(e);}
    rows.push(...groups.values());
  }else if(statsView==='district-church'){
    const groups=new Map();
    for(const c of quotaChurches){const name=c.district||'Без благочиния';if(!groups.has(name))groups.set(name,{label:name,churches:[],entries:[],kind:'district'});groups.get(name).churches.push(c);}
    for(const e of allScoped){const c=e.church_id?church(e.church_id):null;if(!c)continue;const name=c.district||'Без благочиния';if(groups.has(name))groups.get(name).entries.push(e);}
    const groupList=[...groups.values()].sort(cmpRows);
    for(const g of groupList){
      rows.push(g);
      const children=[...g.churches].sort((a,b)=>cmpRows({label:a.name,churches:[a]},{label:b.name,churches:[b]})).map(c=>({label:c.name,entries:allScoped.filter(e=>e.church_id===c.id),churches:[c],kind:'church-child',church:c}));
      rows.push(...children);
    }
  }else{
    for(const c of quotaChurches)rows.push({label:c.name,entries:allScoped.filter(e=>e.church_id===c.id),churches:[c],kind:'church',church:c});
  }
  if(statsView!=='all'&&statsView!=='district-church')rows.sort(cmpRows);
  return {yearEntries,allServices,allEvents,allScoped,allPeriod,scoped,period,scopedEvents,periodEvents,confirmedScoped,confirmedPeriod,plannedScoped,plannedPeriod,quotaChurches,rows};
}
function statsPrepareRow(row){
  const all=Array.isArray(row.entries)?row.entries:[];
  return {...row,allEntries:all,entries:statsFilterMode(all),confirmedCount:all.filter(e=>e.status==='confirmed').length};
}
function statsRowHtml(row){
  const months=statsCountsByMonth(row.entries);
  const quota=statsQuotaSummary(row.churches);
  const cells=(statsMonth?[months[statsMonth-1]]:months).map(n=>'<td class="stats-num">'+(n||'')+'</td>').join('');
  const confirmed=Number.isInteger(row.confirmedCount)?row.confirmedCount:row.entries.filter(e=>e.status==='confirmed').length;
  return '<tr class="'+(row.kind==='all'||row.kind==='total'?'stats-total':row.kind==='unassigned'?'stats-unassigned':row.kind==='district'?'stats-group':row.kind==='church-child'?'stats-child':'')+'"><td class="stats-label">'+esc(row.label)+'</td>'+cells+'<td class="stats-num" title="Выбранные данные за год">'+row.entries.length+'</td>'+(statsDataMode!=='confirmed'?'<td class="stats-num" title="Только подтверждённые; по ним считается процент квоты">'+confirmed+'</td>':'')+'<td class="stats-num">'+esc(quota.label)+'</td><td class="stats-num" title="Подтверждённые службы / годовая квота">'+esc(statsPct(confirmed,row.churches))+'</td></tr>';
}
function statsKpiCard(label,value,sub,cls=''){
  return '<div class="stats-kpi-card '+(cls||'')+'"><small>'+esc(label)+'</small><b>'+esc(value)+'</b><span>'+esc(sub)+'</span></div>';
}
function statsTabsBar(){
  const tabs=[['services','Службы'],['wine','Вино'],['colors','Облачения']];
  return '<div class="stats-tabs" role="tablist" aria-label="Разделы статистики">'+tabs.map(([id,label])=>'<button type="button" class="stats-tab'+(statsTab===id?' active':'')+'" data-stats-tab="'+id+'" role="tab" aria-selected="'+(statsTab===id?'true':'false')+'">'+label+'</button>').join('')+'</div>';
}
function statsModeBar(){
  const modes=[['confirmed','Подтверждённые','факт'],['planned','План','черновики и «На выбор»'],['all','Общее','факт + план']];
  return '<div class="stats-mode-bar"><span class="stats-mode-title">Данные</span><div class="stats-mode-switch" role="group" aria-label="Какие данные показывать">'+
    modes.map(([id,label,sub])=>'<button type="button" class="stats-mode-btn'+(statsDataMode===id?' active':'')+'" data-stats-mode="'+id+'" aria-pressed="'+(statsDataMode===id?'true':'false')+'"><span>'+label+'</span><small>'+sub+'</small></button>').join('')+
    '</div><span class="stats-mode-help">'+esc(statsDataModeHelp())+'</span></div>';
}
function statsFilterPanel(years,districts,churchOptions){
  const yearSel='<label>Год<select id="stats-year">'+years.map(y=>option(y,y,statsYear)).join('')+'</select></label>';
  const monthSel='<label>Месяц<select id="stats-month">'+option(0,'Весь год',statsMonth)+monthNames.map((n,i)=>option(i+1,n,statsMonth)).join('')+'</select></label>';
  const districtSel='<label>Благочиние<select id="stats-district">'+option('all','Все благочиния',statsDistrict)+districts.map(x=>option(x,x,statsDistrict)).join('')+'</select></label>';
  const churchSel='<label>Храм<select id="stats-church">'+option('all','Все храмы',statsChurch)+churchOptions.map(c=>option(c.id,c.name,statsChurch)).join('')+'</select></label>';
  const reset='<button type="button" class="secondary stats-reset" data-action="stats-reset" title="Сбросить все фильтры статистики и вернуть год выбранного графика">Сбросить фильтры</button>';
  if(statsTab==='services'){
    const viewSel='<label>Разрез<select id="stats-view">'+option('all','Всего',statsView)+option('district','Благочиния',statsView)+option('district-church','Благочиния → храмы',statsView)+option('church','Храм',statsView)+'</select></label>';
    const sortSel='<label>Сортировка<select id="stats-sort">'+option('name-asc','Название А–Я',statsSort)+option('name-desc','Название Я–А',statsSort)+option('quota-desc','Квота: больше → меньше',statsSort)+option('quota-asc','Квота: меньше → больше',statsSort)+'</select></label>';
    return '<section class="panel pad stats-filters stats-filters-services"><div class="stats-filter-grid">'+yearSel+monthSel+viewSel+districtSel+churchSel+sortSel+reset+'</div><p class="muted quota-note">Сейчас: '+esc(statsDataModeLabel())+'. Квота и процент всегда считаются только по подтверждённым службам; «План» — это черновики и «На выбор», «Общее» — подтверждённые плюс план. В месяцах и колонке «Год» — выбранные данные. Диаграмма по месяцам — за год, структура и топ — за выбранный период. С 1 января счётчик квоты начинается заново.</p></section>';
  }
  if(statsTab==='wine'){
    const viewSel='<label>Разрез<select id="stats-wine-view">'+option('church','Храмы',statsWineView)+option('district','Благочиния',statsWineView)+'</select></label>';
    const sortSel='<label>Сортировка<select id="stats-wine-sort">'+option('bottles-desc','По бутылкам ↓',statsWineSort)+option('name-asc','По названию А–Я',statsWineSort)+'</select></label>';
    return '<section class="panel pad stats-filters stats-filters-wine"><div class="stats-filter-grid">'+yearSel+monthSel+viewSel+districtSel+churchSel+sortSel+reset+'</div><p class="muted quota-note">Сейчас: '+esc(statsDataModeLabel())+'. События и отменённые записи не входят. Вино — сумма поля «Вино, бутылок»: подтверждённые — потрачено, план — потребность. '+(statsMonth?'Месячная динамика — за год, выбранный месяц выделен.':'')+'</p></section>';
  }
  const sortSel='<label>Сортировка<select id="stats-color-sort">'+option('count-desc','По частоте ↓',statsColorSort)+option('name-asc','По названию А–Я',statsColorSort)+'</select></label>';
  return '<section class="panel pad stats-filters stats-filters-colors"><div class="stats-filter-grid">'+yearSel+monthSel+districtSel+churchSel+sortSel+reset+'</div><p class="muted quota-note">Сейчас: '+esc(statsDataModeLabel())+'. События и отменённые записи не входят. Одна служба — один цвет. Пустое поле попадает в «Без цвета», значения вне справочника — в «Вне справочника».</p></section>';
}
function statsWineTotal(entries){return entries.reduce((sum,e)=>sum+(Number(e.wine)||0),0);}
function statsServiceKpiCards(d,quota){
  const hasMonth=!!statsMonth;
  const current=hasMonth?d.period:d.scoped,year=d.scoped;
  const count=current.length,yearCount=year.length;
  const wineCurrent=statsWineTotal(current),wineYear=statsWineTotal(year);
  const unassignedCurrent=current.filter(e=>!e.church_id).length,unassignedYear=year.filter(e=>!e.church_id).length;
  const churchesCurrent=new Set(current.map(e=>e.church_id).filter(Boolean)).size,churchesYear=new Set(year.map(e=>e.church_id).filter(Boolean)).size;
  const events=hasMonth?d.periodEvents.length:d.scopedEvents.length;
  const mainLabel=statsDataModeKpiLabel()+(hasMonth?' за период':' за год');
  const mainSub=hasMonth?'за год: '+statsFmt(yearCount):(statsDataMode==='confirmed'?'факт':statsDataMode==='planned'?'ожидают подтверждения':'факт + план');
  const wineLabel=statsWineKpiLabel();
  const wineSub=hasMonth?'за год: '+statsFmt(wineYear)+' бут.':(statsDataMode==='confirmed'?'по подтверждённым службам':statsDataMode==='planned'?'по черновикам и «На выбор»':'по всем службам');
  const cards=[
    statsKpiCard(mainLabel,statsFmt(count),mainSub),
    statsKpiCard(wineLabel,statsFmt(wineCurrent)+' бут.',wineSub),
    statsKpiCard('Без назначения',statsFmt(unassignedCurrent),hasMonth?'за год: '+statsFmt(unassignedYear):'служб без храма'),
    statsKpiCard('Храмов с службами',statsFmt(churchesCurrent),hasMonth?'за год: '+statsFmt(churchesYear):'по выбранным данным'),
    statsKpiCard('Мероприятий',statsFmt(events),'не входят в службы'),
    statsKpiCard('Годовая квота',quota.label,'сумма по '+statsFmt(d.quotaChurches.length)+' храмам','quota')
  ];
  return '<div class="stats-kpi-cards">'+cards.join('')+'</div>';
}
function statsServiceMonthChart(d){
  const mode=statsDataMode;
  const months=Array.from({length:12},()=>({confirmed:0,planned:0,total:0}));
  for(const e of d.scoped){const i=statsMonthOf(e)-1;if(i<0||i>11)continue;if(e.status==='confirmed')months[i].confirmed++;else months[i].planned++;months[i].total++;}
  const max=Math.max(1,...months.map(m=>m.total));
  const confirmedTotal=months.reduce((sum,m)=>sum+m.confirmed,0),plannedTotal=months.reduce((sum,m)=>sum+m.planned,0);
  const cols=months.map((m,i)=>{
    const stackH=Math.round(m.total/max*100);
    const plannedH=mode==='all'?(m.total?Math.round(m.planned/m.total*100):0):mode==='planned'?(m.total?100:0):0;
    const confirmedH=mode==='all'?(m.total?Math.max(0,100-plannedH):0):mode==='confirmed'?(m.total?100:0):0;
    return '<div class="stats-month-col'+(statsMonth===i+1?' selected':'')+'" title="'+esc(monthNames[i]+' '+statsYear+': '+statsFmt(m.total)+' '+statsRu(m.total,'служба','службы','служб')+'; подтверждено '+statsFmt(m.confirmed)+'; в плане '+statsFmt(m.planned))+'">'+
      '<span class="stats-month-value">'+statsFmt(m.total)+'</span>'+
      '<div class="stats-month-track"><div class="stats-month-stack" style="height:'+stackH+'%"><div class="planned" style="height:'+plannedH+'%"></div><div class="confirmed" style="height:'+confirmedH+'%"></div></div></div>'+
      '<span class="stats-month-label">'+esc(monthNames[i].slice(0,3))+'</span></div>';
  }).join('');
  const legend=mode==='all'
    ?'<span><i class="stats-dot confirmed"></i>Подтверждено</span><span><i class="stats-dot planned"></i>План (черновики и «На выбор»)</span>'
    :mode==='planned'?'<span><i class="stats-dot planned"></i>План (черновики и «На выбор»)</span>':'<span><i class="stats-dot confirmed"></i>Подтверждено</span>';
  const pill=mode==='all'
    ?statsFmt(d.scoped.length)+' всего · '+statsFmt(confirmedTotal)+' подтв. · '+statsFmt(plannedTotal)+' план'
    :statsFmt(d.scoped.length)+' '+statsRu(d.scoped.length,'служба','службы','служб');
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Службы по месяцам</h2><p>'+esc(statsDataModeHeadLabel())+' за '+statsYear+' год'+(statsMonth?'; выбранный месяц выделен':'')+'</p></div><span class="pill">'+pill+'</span></div>'+
    '<div class="stats-report-body"><div class="stats-legend">'+legend+'</div><div class="stats-month-chart">'+cols+'</div></div></section>';
}
function statsServiceTypePanel(d){
  const {groups,total,restDetail,restCount}=statsServiceTypeGroups(d.period,4);
  const palette=['#2F6FED','#7FA8E8','#49A7A1','#D2A64A','#C3D0E1'];
  let acc=0;const stops=groups.map((g,i)=>{const from=acc;const to=from+(total?g.count/total*360:0);acc=to;return palette[i]+' '+from+'deg '+to+'deg';}).join(',');
  const legend=groups.map((g,i)=>'<div class="stats-donut-row"><span class="sw" style="background:'+palette[i]+'"></span><span>'+esc(g.label)+'</span><b>'+statsFmt(g.count)+'</b></div>').join('');
  let note='';
  if(restCount){
    const unknown=restDetail.find(([label])=>label==='Не указан');
    note='<p class="stats-donut-note">В «Другие» — '+statsFmt(restCount)+' '+statsRu(restCount,'служба','службы','служб')+(unknown?' (включая «Не указан» — '+statsFmt(unknown[1])+')':'')+'.</p>';
  }
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Структура по типам</h2><p>'+esc(statsDataModeHeadLabel())+' · '+esc(statsPeriodText())+' · '+statsFmt(total)+' '+statsRu(total,'служба','службы','служб')+'</p></div></div>'+
    '<div class="stats-report-body"><div class="stats-donut-wrap"><div class="stats-donut"'+(groups.length?' style="background:conic-gradient('+stops+')"':'')+'><div class="stats-donut-center"><b>'+statsFmt(total)+'</b><small>'+statsRu(total,'служба','службы','служб')+'</small></div></div><div class="stats-donut-legend">'+(legend||'<span class="muted">Нет служб за период.</span>')+'</div></div>'+note+'</div></section>';
}
function statsTopChurchesPanel(d){
  const top=statsTopChurches(d.period,8),max=top.length?top[0].services:1;
  const rows=top.map((row,i)=>'<div class="stats-top-row"><span class="stats-top-rank">'+(i+1)+'</span><span class="stats-top-name">'+esc(row.name)+'</span><div class="stats-top-bar"><i style="width:'+(max?Math.round(row.services/max*100):0)+'%"></i></div><span class="stats-top-count">'+statsFmt(row.services)+'</span></div>').join('');
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Топ храмов по службам</h2><p>'+esc(statsDataModeHeadLabel())+' за '+esc(statsPeriodText())+'; без мероприятий</p></div>'+(top.length?'<a class="stats-link" href="#stats-detail">Все — в таблице ниже</a>':'')+'</div>'+
    '<div class="stats-report-body" style="padding-top:0">'+(top.length?'<div class="stats-top-list">'+rows+'</div>':'<p class="muted">Нет служб за выбранный период.</p>')+'</div></section>';
}
function statsServiceTable(d){
  const viewLabel=statsView==='all'?'Всего':statsView==='district'?'Благочиния':statsView==='district-church'?'Благочиния → храмы':'Храм';
  const monthColumns=statsMonth?[statsMonth]:Array.from({length:12},(_,i)=>i+1);
  const extraRows=[];
  if(statsView==='district-church'){
    if(statsDistrict==='all'&&statsChurch==='all')extraRows.push({label:'Без назначения',entries:d.allScoped.filter(e=>!e.church_id),churches:[],kind:'unassigned'});
    extraRows.push({label:'Итого',entries:d.allScoped,churches:d.quotaChurches,kind:'total'});
  }else if(statsView!=='all'){
    extraRows.push({label:'Итого',entries:d.allScoped.filter(e=>e.church_id),churches:d.quotaChurches,kind:'total'});
    if(statsDistrict==='all'&&statsChurch==='all')extraRows.push({label:'Без назначения',entries:d.allScoped.filter(e=>!e.church_id),churches:[],kind:'unassigned'});
  }
  const rowsHtml=[...d.rows,...extraRows].map(statsPrepareRow).map(statsRowHtml).join('');
  const confirmedHeader=statsDataMode!=='confirmed'?'<th class="stats-num" title="Только подтверждённые службы; по ним считается квота">Подтв.</th>':'';
  return '<section class="panel stats-panel" id="stats-detail"><div class="stats-table-head"><div><h2>'+esc(viewLabel)+'</h2><p class="muted">'+esc(monthNames[statsMonth-1]||'Весь год')+' '+esc(statsYear)+' · данные: '+esc(statsDataModeShortLabel())+'; квота и процент — по подтверждённым'+(statsView==='all'?' · включая без назначения':'')+'</p></div><span class="pill">'+d.period.length+' '+statsRu(d.period.length,'служба','службы','служб')+' за период</span></div>'+
    '<div class="tablewrap"><table class="stats-table"><thead><tr><th class="stats-label">'+esc(statsView==='all'?'Всего':statsView==='district'?'Благочиние':statsView==='district-church'?'Благочиние / Храм':'Храм')+'</th>'+
    monthColumns.map(m=>'<th class="stats-num">'+esc(monthNames[m-1].slice(0,3))+'</th>').join('')+'<th class="stats-num" title="Выбранные данные за год">Год</th>'+confirmedHeader+'<th class="stats-num">Квота за год</th><th class="stats-num">%</th></tr></thead><tbody>'+
    rowsHtml+'</tbody></table></div></section>';
}
function statsWineKpiCards(periodEntries,yearEntries){
  const hasMonth=!!statsMonth;
  const total=periodEntries.reduce((sum,e)=>sum+(Number(e.wine)||0),0);
  const totalYear=yearEntries.reduce((sum,e)=>sum+(Number(e.wine)||0),0);
  const churches=new Set(periodEntries.map(e=>e.church_id).filter(Boolean)).size;
  const avg=periodEntries.length?total/periodEntries.length:null;
  const cards=[
    statsKpiCard(hasMonth?'Служб за период':'Служб за год',statsFmt(periodEntries.length),hasMonth?'за год: '+statsFmt(yearEntries.length):statsDataModeLabel(),'wine'),
    statsKpiCard(statsWineKpiLabel(),statsFmt(total)+' бут.',hasMonth?'за год: '+statsFmt(totalYear)+' бут.':(statsDataMode==='confirmed'?'по подтверждённым службам':statsDataMode==='planned'?'по черновикам и «На выбор»':'по всем службам'),'wine'),
    statsKpiCard('В среднем на службу',avg==null?'—':statsFmtAvg(avg),'бутылки','wine'),
    statsKpiCard('Храмов в отчёте',statsFmt(churches),'храмов с службами','wine')
  ];
  return '<div class="stats-kpi-cards">'+cards.join('')+'</div>';
}
function statsWineMonthChart(yearEntries){
  const months=Array.from({length:12},()=>({bottles:0,services:0}));
  for(const e of yearEntries){const i=statsMonthOf(e)-1;if(i<0||i>11)continue;months[i].bottles+=Number(e.wine)||0;months[i].services++;}
  const max=Math.max(1,...months.map(m=>m.bottles));
  const totalYear=months.reduce((sum,m)=>sum+m.bottles,0);
  const cols=months.map((m,i)=>'<div class="stats-wine-col'+(statsMonth===i+1?' selected':'')+'">'+
    '<span class="stats-wine-value">'+statsFmt(m.bottles)+'</span>'+
    '<div class="stats-wine-track"><div class="stats-wine-fill" style="height:'+(max?Math.round(m.bottles/max*100):0)+'%"></div></div>'+
    '<span class="stats-wine-month">'+esc(monthNames[i].slice(0,3))+'</span>'+
    '<span class="stats-wine-services">'+statsFmt(m.services)+' сл.</span></div>').join('');
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Вино по месяцам</h2><p>'+esc(statsDataModeHeadLabel())+' · бутылок и служб за '+statsYear+' год'+(statsMonth?'; выбранный месяц выделен':'')+'</p></div><span class="pill">за год: '+statsFmt(totalYear)+' бут. · '+statsFmt(yearEntries.length)+' '+statsRu(yearEntries.length,'служба','службы','служб')+'</span></div>'+
    '<div class="stats-report-body"><div class="stats-wine-chart">'+cols+'</div></div></section>';
}
function statsWineInfoPanel(periodEntries){
  const rows=[
    ['Период',statsPeriodText()],
    ['Данные',statsDataModeLabel()],
    ['Вино','сумма по полю «Вино, бутылок»'],
    ['Мероприятия','не учитываются']
  ];
  if(statsMonth)rows.push(['Месячная динамика','за '+statsYear+' год, выбранный месяц выделен']);
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Что учитывается</h2><p>Коротко о цифрах</p></div></div><div class="stats-report-body">'+
    rows.map(([label,value])=>'<div class="stats-info-row"><span>'+esc(label)+':</span><b>'+esc(value)+'</b></div>').join('')+
    '<p class="muted stats-report-note">Отчёт пересчитывается при смене года, месяца, данных, благочиния или храма. Кнопка «Печать отчёта» печатает текущий разрез.</p></div></section>';
}
function statsWineTopPanel(periodEntries){
  const all=statsWineGroups(periodEntries,statsWineView);
  const totalBottles=periodEntries.reduce((sum,e)=>sum+(Number(e.wine)||0),0);
  const rows=statsWineShowAll?all:all.slice(0,8);
  const max=all.length?Math.max(...all.map(row=>row.bottles)):1;
  const groupLabel=statsWineView==='district'?'Благочиние':'Храм';
  const title=statsWineView==='district'?'Топ благочиний по вину':'Топ храмов по вину';
  const tableRows=rows.map(row=>{
    const avg=row.services?row.bottles/row.services:0,share=totalBottles?row.bottles/totalBottles*100:0;
    return '<tr><td class="churchname">'+esc(row.name)+'</td><td class="num">'+statsFmt(row.services)+'</td><td class="num">'+statsFmt(row.bottles)+'</td><td class="num">'+statsFmtAvg(avg)+'</td><td class="sharecell"><span>'+statsFmt(share,1)+'%</span><div class="stats-sharebar"><i style="width:'+(max?Math.round(row.bottles/max*100):0)+'%"></i></div></td></tr>';
  }).join('');
  const more=all.length>8?'<button type="button" class="stats-link" data-action="stats-wine-all">'+(statsWineShowAll?'Свернуть':'Показать все '+all.length+' →')+'</button>':'';
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>'+esc(title)+'</h2><p>'+esc(groupLabel)+' · '+esc(statsPeriodText())+' · '+esc(statsDataModeHeadLabel())+'</p></div>'+more+'</div><div class="stats-report-body flush" style="padding:0 0 2px">'+
    (rows.length?'<div class="stats-wine-wrap"><table class="stats-report-table"><thead><tr><th>'+esc(groupLabel)+'</th><th class="num">Служб</th><th class="num">Бутылок</th><th class="num">Бут./службу</th><th>Доля</th></tr></thead><tbody>'+tableRows+'</tbody></table></div>':'<p class="muted" style="padding:0 18px 16px">Нет служб за выбранный период.</p>')+'</div></section>';
}
function statsWinePanel(){
  const periodEntries=statsReportEntries(statsDataMode,true),yearEntries=statsReportEntries(statsDataMode,false);
  return statsWineKpiCards(periodEntries,yearEntries)+'<div class="stats-report-grid">'+statsWineMonthChart(yearEntries)+statsWineInfoPanel(periodEntries)+'</div>'+statsWineTopPanel(periodEntries);
}
function statsColorKpiCards(entries,report){
  const hasMonth=!!statsMonth;
  const cards=[
    statsKpiCard(hasMonth?'Служб за период':'Служб за год',statsFmt(entries.length),statsDataModeLabel()),
    statsKpiCard('С цветом',statsFmt(report.colored),'заполненное поле цвета'),
    statsKpiCard('Без цвета',statsFmt(report.without),'служб без указания цвета'),
    statsKpiCard('Использовано цветов',statsFmt(report.usedColors),'из справочника')
  ];
  return '<div class="stats-kpi-cards">'+cards.join('')+'</div>';
}
function statsColorEmptyPanel(entries,report){
  const total=entries.length;
  if(!total){
    return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Цвета облачения</h2><p>'+esc(statsDataModeHeadLabel())+' · сколько служб прошло в каждом цвете за '+esc(statsPeriodText())+'</p></div><span class="pill">0 служб</span></div><div class="stats-report-body"><div class="stats-color-empty"><div class="stats-empty-icon"></div><h3>Нет служб за выбранный период</h3><p>Проверьте год, месяц, данные и фильтры благочиния/храма.</p><div class="actions"><button type="button" class="secondary" data-action="stats-open-schedule">Открыть График</button><button type="button" class="secondary" data-action="stats-open-colors">К справочнику цветов</button></div></div></div></section>';
  }
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Цвета облачения</h2><p>'+esc(statsDataModeHeadLabel())+' · сколько служб прошло в каждом цвете за '+esc(statsPeriodText())+'</p></div><span class="pill">0 служб · 0% с цветом</span></div><div class="stats-report-body"><div class="stats-color-empty"><div class="stats-empty-icon"></div><h3>Цвета пока не указаны</h3>'+
    '<p>За '+esc(statsPeriodText())+' поле «Цвет облачения» не заполнено ни у одной службы. Всего служб: <b>'+statsFmt(total)+'</b> · '+esc(statsDataModeLabel())+'.</p>'+
    '<p class="muted">Заполните цвет в карточке записи графика — после этого здесь появится рейтинг цветов: Белое, Белозолотое, Красное, Зеленое, Голубое, Фиолетовое, Синее, Черное.</p>'+
    '<div class="actions"><button type="button" class="secondary" data-action="stats-open-schedule">Открыть График</button><button type="button" class="secondary" data-action="stats-open-colors">К справочнику цветов</button></div>'+
    '<div class="notice warn"><b>Почему это важно:</b> по цветам облачения сейчас нельзя построить отчёт за выбранный период. Это не ошибка расчёта — в базе отсутствуют значения поля у записей.</div>'+
    '<span class="stats-empty-note">Использовано цветов: '+statsFmt(report.usedColors)+' из '+statsFmt(report.rows.filter(r=>r.catalog).length)+' справочника.</span></div></div></section>';
}
function statsColorListPanel(entries,report){
  const allRows=report.rows.slice();
  if(report.without>0)allRows.push({key:'__none__',code:'—',name:'Без цвета',count:report.without,noColor:true,swatch:null});
  const max=Math.max(1,...allRows.map(r=>r.count));
  const total=report.total;
  const rows=allRows.map(row=>{
    const pct=total?row.count/total*100:0;
    const style=row.noColor?'background:#F8FBFF':('background:'+row.swatch);
    return '<div class="stats-color-row'+(row.count===0?' zero':'')+(row.noColor?' nocolor':'')+'"><span class="stats-color-swatch" style="'+style+'"></span><span class="stats-color-name"><b>'+esc(row.code)+'</b>'+esc(row.name)+'</span><div class="stats-color-bar"><i style="width:'+(row.count?Math.round(row.count/max*100):0)+'%"></i></div><span class="stats-color-count">'+statsFmt(row.count)+'</span><span class="stats-color-pct">'+statsFmt(pct,1)+'%</span></div>';
  }).join('');
  const coverage=report.coverage;
  return '<section class="panel stats-report-panel"><div class="stats-report-head"><div><h2>Цвета облачения</h2><p>'+esc(statsDataModeHeadLabel())+' · сколько служб прошло в каждом цвете за '+esc(statsPeriodText())+'</p></div><span class="pill">'+statsFmt(total)+' '+statsRu(total,'служба','службы','служб')+' · '+coverage+'% с цветом</span></div><div class="stats-report-body">'+
    '<div class="stats-color-summary"><span>Заполненность:</span><b>'+statsFmt(report.colored)+' из '+statsFmt(total)+' служб</b><span>·</span><span>Цветов использовано:</span><b>'+statsFmt(report.usedColors)+'</b></div>'+
    '<div class="stats-color-list">'+rows+'</div><p class="muted stats-report-note">Доли — от всех служб выбранного периода. Цвета без использования показаны серой строкой; значения вне справочника — отдельной строкой «Вне справочника».</p></div></section>';
}
function statsColorsPanel(){
  const entries=statsReportEntries(statsDataMode,true);
  const report=statsColorReport(entries);
  return statsColorKpiCards(entries,report)+(report.colored?statsColorListPanel(entries,report):statsColorEmptyPanel(entries,report));
}
function statsPrintTitle(){return 'Статистика · '+statsTabLabel()+' · '+statsPeriodText()+' · '+statsDataModeLabel();}
function statsPage(){
  const years=[...new Set([...data.entries.map(e=>Number(e.date.slice(0,4))),statsYear])].filter(Boolean).sort((a,b)=>b-a);
  const districts=[...new Set(data.churches.map(c=>c.district||'Без благочиния'))].sort();
  const churchOptions=data.churches.filter(c=>statsDistrict==='all'||(c.district||'Без благочиния')===statsDistrict);
  let content='';
  if(statsTab==='wine'){
    content=statsWinePanel();
  }else if(statsTab==='colors'){
    content=statsColorsPanel();
  }else{
    const d=statsPageData(),quota=statsQuotaSummary(d.quotaChurches),groupCount=new Set(d.quotaChurches.map(c=>c.district||'Без благочиния')).size;
    const chartNote=statsMonth
      ?'Диаграмма по месяцам — за '+statsYear+' год, выбранный месяц выделен; структура и топ — за '+monthNames[statsMonth-1]+' '+statsYear+'.'
      :'Диаграмма по месяцам, структура и топ — за '+statsYear+' год.';
    content=statsServiceKpiCards(d,quota)+
      '<div class="stats-caption"><b>Данные: '+esc(statsDataModeLabel())+'.</b> '+esc(chartNote)+' Благочиний: '+esc(groupCount)+'.</div>'+
      '<div class="stats-report-grid">'+statsServiceMonthChart(d)+statsServiceTypePanel(d)+'</div>'+
      statsTopChurchesPanel(d)+statsServiceTable(d);
  }
  return header('АНАЛИТИКА','Статистика','Подтверждённые службы, вино и облачения — по умолчанию; план и общее доступны переключателем.',button('print-stats','Печать отчёта'))+
    '<div class="stats-print-head">'+esc(statsPrintTitle())+'</div>'+
    statsTabsBar()+statsModeBar()+statsFilterPanel(years,districts,churchOptions)+content;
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
    (can('calendar')?'<button class="primary" data-action="calendar-import">Импортировать календарь на год</button>':'')+'</div>'+meta+
    '<p class="muted">Формат импорта: JSON-массив или CSV с колонками <code>ref_date</code>, <code>title</code>, <code>fasting</code>, <code>readings</code>. Даты — <code>YYYY-MM-DD</code> или <code>ДД.ММ.ГГГГ</code>.</p>'+
    '<p class="muted">Источник: <a href="'+esc(CALENDAR_SOURCE)+'" target="_blank" rel="noopener noreferrer">holytrinityorthodox.com</a>. Для автоматической загрузки: <code>npm run import-calendar -- --year '+year+' --push</code>.</p></section>';
}
function colorPanel(){
  const rows=colorCatalogAllRows();
  const canEdit=can('edit')&&(!config.cloud||data.colorsAvailable);
  const notice=config.cloud&&!data.colorsAvailable?'<div class="notice warn"><b>Справочник цветов пока не активен.</b> Таблицы <code>color_catalog</code> ещё нет. Выполните <code>2026_service_catalog.sql</code>.</div>':'';
  return '<section class="panel pad catalog-panel"><div class="calendar-panel-head"><div><h2>Цвета облачения</h2><p class="muted">Сокращение — название. В ячейке «Цв. обл.» можно выбрать из списка или написать вручную.</p></div>'+
    (canEdit?'<div class="actions">'+button('new-color','+ Цвет')+'</div>':'')+'</div>'+notice+
    '<div class="catalog-list">'+(rows.length?rows.map(c=>'<button type="button" class="listrow clickable" data-color-catalog="'+esc(c.code)+'"><div><b>'+esc(c.code)+'</b> <span class="state-badge">'+esc(c.name)+'</span>'+(c.active===false?' <span class="state-badge state-closed">Выключен</span>':'')+'</div><div class="listend"><small>порядок '+esc(c.sort_order??0)+'</small></div></button>').join(''):'<p class="muted">В справочнике цветов пока нет строк.</p>')+'</div></section>';
}
function editColor(code=null){
  if(!can('edit')&&!code)return;
  if(config.cloud&&!data.colorsAvailable&&can('edit')){error('Выполните 2026_service_catalog.sql — таблица color_catalog ещё не создана.');return;}
  const item=code?colorCatalogAllRows().find(c=>c.code===code):null;
  const current=item||{code:'',name:'',sort_order:colorCatalogAllRows().reduce((m,c)=>Math.max(m,Number(c.sort_order)||0),0)+10,active:true};
  openDialog(code?'Цвет облачения':'Новый цвет облачения',
    field('Сокращение','code',current.code,'text','required')+
    field('Название','name',current.name,'text','required')+
    field('Порядок','sort_order',current.sort_order,'number','min="0" step="1"')+
    '<label class="sortline"><input type="checkbox" name="active" '+(current.active!==false?'checked':'')+'> Активен (показывать в списке)</label>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));
    const row={code:String(f.code||'').trim(),name:String(f.name||'').trim(),sort_order:Number(f.sort_order)||0,active:!!f.active};
    if(!row.code||!row.name){error('Укажите сокращение и название.');return;}
    if(colorCatalogAllRows().some(c=>c.code!==row.code&&String(c.code).toLowerCase()===row.code.toLowerCase())){error('Такое сокращение уже есть.');return;}
    try{await saveColorItem(row,!code);modal.close();toast(code?'Цвет обновлён':'Цвет добавлен');}catch(e){error(e);}
  };
  if(code){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset.colorDelete=code;del.textContent='Удалить';
    foot.prepend(del);
  }
  if(!can('edit'))lockDialog();
}
async function saveColorItem(row,isNew){
  if(!can('edit'))return;
  const clean={code:row.code,name:row.name,sort_order:Number(row.sort_order)||0,active:row.active!==false};
  if(colorCatalogAllRows().some(c=>c.code!==clean.code&&String(c.code).toLowerCase()===clean.code.toLowerCase()))throw Error('Такое сокращение уже есть.');
  if(config.cloud){
    await api('color_catalog','POST',[clean]);
    if(data.colors.some(c=>c.code===clean.code))data.colors=data.colors.map(c=>c.code===clean.code?clean:c);else data.colors.push(clean);
    await logAudit([{section:AUDIT_SECTIONS.catalog,action:isNew?'создано':'изменено',entity_id:clean.code,entity_name:clean.code+' — '+clean.name,detail:'Цвет облачения',changes:{}}]);
  }else{
    if(data.colors.some(c=>c.code===clean.code))data.colors=data.colors.map(c=>c.code===clean.code?clean:c);else data.colors.push(clean);
    try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
  }
  render();
}
function usageCountText(n,one,few,many){return statsFmt(n)+' '+statsRu(n,one,few,many);}
function usageDates(entries,max=3){const dates=[...new Set(entries.map(e=>shortDate(e.date)).filter(Boolean))].slice(0,max);return dates.length?' ('+dates.join(', ')+')':'';}
function showDeleteBlocked(title,lines){
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Удаление невозможно</h2><p class="confirmtitle">'+esc(title)+'</p><p class="muted">Сначала уберите ссылки на эту сущность:</p><ul class="delete-usage-list">'+lines.map(line=>'<li>'+esc(line)+'</li>').join('')+'</ul><p class="muted">После этого удаление станет доступно.</p><div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Понятно</button></div></div>';
  confirmDialog.showModal();
}
function churchDeleteUsages(id){
  const entries=data.entries.filter(e=>e.church_id===id);
  const candidateEntries=data.entries.filter(e=>Array.isArray(e.candidates)&&e.candidates.includes(id));
  const rules=data.rules.filter(r=>r.church_id===id);
  const lines=[];
  if(entries.length)lines.push('График: '+usageCountText(entries.length,'запись','записи','записей')+usageDates(entries)+'.');
  if(candidateEntries.length)lines.push('Кандидаты «На выбор»: '+usageCountText(candidateEntries.length,'запись','записи','записей')+usageDates(candidateEntries)+'.');
  if(rules.length)lines.push('Правила: '+usageCountText(rules.length,'правило','правила','правил')+'.');
  return lines;
}
function ruleDeleteUsages(id){
  const entries=data.entries.filter(e=>e.rule_id===id);
  return entries.length?['График: '+usageCountText(entries.length,'запись','записи','записей')+usageDates(entries)+'.']:[];
}
function serviceTypeMatchesItem(value,name){return normalizeServiceType(String(value??'').trim())===normalizeServiceType(String(name??'').trim());}
function catalogDeleteUsages(item){
  const lines=[];
  if(item.kind==='characteristic'){
    const name=String(item.name||'').trim();
    const entries=data.entries.filter(e=>Array.isArray(e.characteristics)&&e.characteristics.some(x=>String(x).trim()===name));
    if(entries.length)lines.push('График: '+usageCountText(entries.length,'запись','записи','записей')+' с этой характеристикой'+usageDates(entries)+'.');
  }else{
    const entries=data.entries.filter(e=>serviceTypeMatchesItem(e.service_type,item.name));
    const rules=data.rules.filter(r=>serviceTypeMatchesItem(r.service_type,item.name));
    if(entries.length)lines.push('График: '+usageCountText(entries.length,'запись','записи','записей')+' с этим типом'+usageDates(entries)+'.');
    if(rules.length)lines.push('Правила: '+usageCountText(rules.length,'правило','правила','правил')+' с этим типом.');
  }
  return lines;
}
function colorValueMatchesItem(value,item){
  const v=String(value??'').trim().toLowerCase();if(!v)return false;
  return v===String(item.code||'').trim().toLowerCase()||v===String(item.name||'').trim().toLowerCase();
}
function colorDeleteUsages(item){
  const entries=data.entries.filter(e=>colorValueMatchesItem(e.color,item));
  const rules=data.rules.filter(r=>colorValueMatchesItem(r.color,item));
  const lines=[];
  if(entries.length)lines.push('График: '+usageCountText(entries.length,'запись','записи','записей')+' с этим цветом'+usageDates(entries)+'.');
  if(rules.length)lines.push('Правила: '+usageCountText(rules.length,'правило','правила','правил')+' с этим цветом.');
  return lines;
}
function dictionaryDeleteUsages(kind,name){
  const key=kind==='district'?'district':'kind';
  const needle=String(name??'').trim().toLowerCase();
  const churches=data.churches.filter(c=>String(c[key]??'').trim().toLowerCase()===needle);
  return churches.length?['Храмы: '+usageCountText(churches.length,'храм','храма','храмов')+(churches.length===1?' использует это значение.':' используют это значение.')]:[];
}
async function deleteColorItem(code){
  if(!can('edit'))return;
  const item=colorCatalogAllRows().find(c=>c.code===code);if(!item)return;
  const blocked=colorDeleteUsages(item);
  if(blocked.length){showDeleteBlocked('Цвет «'+item.code+' — '+item.name+'» используется',blocked);return;}
  if(!confirm('Удалить цвет «'+item.code+' — '+item.name+'»? Это действие необратимо.'))return;
  try{
    if(config.cloud){
      await api('color_catalog','DELETE',null,'?code=eq.'+encodeURIComponent(code));
      data.colors=data.colors.filter(c=>c.code!==code);
      await logAudit([{section:AUDIT_SECTIONS.catalog,action:'удалено',entity_id:code,entity_name:code+' — '+item.name,detail:'Цвет облачения',changes:{}}]);
    }else{
      data.colors=data.colors.filter(c=>c.code!==code);
      try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
    }
    modal.close();render();toast('Цвет удалён из справочника');
  }catch(e){error(e);}
}
function catalogPanel(){
  const rows=catalogAllRows();
  const canEdit=can('edit')&&(!config.cloud||data.catalogAvailable);
  const notice=config.cloud&&!data.catalogAvailable?'<div class="notice warn"><b>Справочник служб пока не активен.</b> Таблицы <code>service_catalog</code> ещё нет. Выполните <code>2026_service_catalog.sql</code> в Supabase SQL Editor — после этого типы и характеристики можно будет добавлять и менять.</div>':'';
  const kindLabel=kind=>kind==='characteristic'?'Характеристика':kind==='event'?'Мероприятие':'Служба';
  const display=c=>c.kind==='characteristic'?c.name:typeLabel(c.name);
  return '<section class="panel pad catalog-panel"><div class="calendar-panel-head"><div><h2>Справочник служб и мероприятий</h2><p class="muted">Типы для поля «Служба» и характеристики, которые можно поставить любой записи.</p></div>'+
    (canEdit?'<div class="actions">'+button('new-catalog-service','+ Служба')+button('new-catalog-event','+ Мероприятие')+button('new-catalog-characteristic','+ Характеристика')+'</div>':'')+'</div>'+notice+
    '<div class="catalog-list">'+(rows.length?rows.map(c=>'<button type="button" class="listrow clickable" data-catalog="'+esc(c.id)+'"><div><b>'+esc(display(c))+'</b> <span class="state-badge">'+esc(kindLabel(c.kind))+'</span>'+(c.active===false?' <span class="state-badge state-closed">Выключен</span>':'')+'</div><div class="listend"><small>'+(c.kind==='characteristic'?'':esc(c.default_time||'')+' · ')+'порядок '+esc(c.sort_order??0)+'</small></div></button>').join(''):'<p class="muted">В справочнике пока нет строк.</p>')+'</div></section>';
}
function editCatalog(id=null,kind='service'){
  if(!can('edit')&&!id)return;
  if(config.cloud&&!data.catalogAvailable&&can('edit')){error('Выполните 2026_service_catalog.sql — таблица service_catalog ещё не создана.');return;}
  const item=id?catalogAllRows().find(c=>c.id===id):null;
  const colorFlagAvailable=!config.cloud||data.catalogColorRequiredAvailable;
  const current=item||{id:uid(),name:'',kind,sort_order:(catalogAllRows().reduce((m,c)=>Math.max(m,Number(c.sort_order)||0),0)+10),active:true,color_required:true};
  const displayName=current.kind==='characteristic'?current.name:typeLabel(current.name);
  const kindOptions=[['service','Служба'],['event','Мероприятие'],['characteristic','Характеристика']];
  const colorRequiredField=current.kind==='characteristic'?'':(colorFlagAvailable?'<label class="sortline"><input type="checkbox" name="color_required" '+(catalogColorRequired(current)?'checked':'')+'> Цвет облачения обязателен</label>':'<p class="muted">Флаг «цвет обязателен» станет доступен после выполнения <code>2026_blessing_validation.sql</code>. До этого цвет считается обязательным для всех служб.</p>');
  openDialog(id?'Тип справочника':'Новый тип справочника',
    field('Название','name',displayName,'text','required')+
    selectField('Вид','kind',kindOptions.map(([k,v])=>option(k,v,current.kind)).join(''))+
    field('Время по умолчанию','default_time',current.default_time||'','time')+
    field('Порядок','sort_order',current.sort_order,'number','min="0" step="1"')+
    '<label class="sortline"><input type="checkbox" name="active" '+(current.active!==false?'checked':'')+'> Активен (показывать в выборе)</label>'+
    colorRequiredField+
    (current.kind==='characteristic'?'':'<p class="muted">Если флаг включён, при благословении месяца запись этого типа без цвета облачения не будет подтверждена.</p>')+
    '<p class="muted">Удаление или переименование не меняет уже сохранённые записи. Существующие записи сохранят прежнее значение.</p>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const fd=new FormData(ev.target),f=Object.fromEntries(fd);
    const row={...current,name:String(f.name||'').trim(),kind:f.kind,default_time:String(f.default_time||'').slice(0,5),sort_order:Number(f.sort_order)||0,active:!!f.active};
    if(colorFlagAvailable&&current.kind!=='characteristic')row.color_required=!!f.color_required;
    else if(!colorFlagAvailable)delete row.color_required;
    if(!row.name){error('Укажите название.');return;}
    try{await saveCatalogItem(row,!id);modal.close();toast(id?'Тип обновлён':'Тип добавлен');}catch(e){error(e);}
  };
  if(id){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset.catalogDelete=id;del.textContent='Удалить';
    foot.prepend(del);
  }
  if(!can('edit'))lockDialog();
}
async function saveCatalogItem(row,isNew){
  if(!can('edit'))return;
  const name=row.kind==='characteristic'?String(row.name||'').trim():normalizeServiceType(String(row.name||'').trim());
  if(!name)throw Error('Укажите название.');
  const clean={id:row.id,name,kind:row.kind,default_time:String(row.default_time||'').slice(0,5),sort_order:Number(row.sort_order)||0,active:row.active!==false};
  if(!config.cloud||data.catalogColorRequiredAvailable)clean.color_required=row.color_required!==false;
  if(!config.cloud||data.catalogQuickAddAvailable)clean.quick_add=row.quick_add===true;
  if(catalogAllRows().some(c=>c.id!==clean.id&&c.kind===clean.kind&&String(c.name||'').toLowerCase()===clean.name.toLowerCase()))throw Error('Такой тип уже есть в справочнике.');
  if(config.cloud){
    await api('service_catalog','POST',[clean]);
    if(data.catalog.some(c=>c.id===clean.id))data.catalog=data.catalog.map(c=>c.id===clean.id?clean:c);else data.catalog.push(clean);
    await logAudit([{section:AUDIT_SECTIONS.catalog,action:isNew?'создано':'изменено',entity_id:clean.id,entity_name:clean.name,detail:'Вид: '+auditValue('catalog','kind',clean.kind)+'; порядок: '+clean.sort_order+'; активен: '+(clean.active?'да':'нет')+(clean.color_required===false?'; цвет не обязателен':'; цвет обязателен'),changes:{}}]);
  }else{
    if(data.catalog.some(c=>c.id===clean.id))data.catalog=data.catalog.map(c=>c.id===clean.id?clean:c);else data.catalog.push(clean);
    try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
  }
  applyCatalog();render();
}
async function deleteCatalogItem(id){
  if(!can('edit'))return;
  const item=catalogAllRows().find(c=>c.id===id);if(!item)return;
  const blocked=catalogDeleteUsages(item);
  const itemLabel=item.kind==='characteristic'?item.name:typeLabel(item.name);
  if(blocked.length){showDeleteBlocked('«'+itemLabel+'» используется',blocked);return;}
  if(!confirm('Удалить «'+itemLabel+'» из справочника? Это действие необратимо.'))return;
  try{
    if(config.cloud){
      await api('service_catalog','DELETE',null,'?id=eq.'+encodeURIComponent(id));
      data.catalog=data.catalog.filter(c=>c.id!==id);
      await logAudit([{section:AUDIT_SECTIONS.catalog,action:'удалено',entity_id:id,entity_name:item.name,detail:'Удалено из справочника',changes:{}}]);
    }else{
      data.catalog=data.catalog.filter(c=>c.id!==id);
      try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
    }
    modal.close();applyCatalog();render();toast('Тип удалён из справочника');
  }catch(e){error(e);}
}
function catalogStatus(active){return active===false?'<span class="cat-status cat-off">Выключен</span>':'<span class="cat-status cat-on">Активен</span>';}
function catalogStatusEntry(status){
  const cls=status==='confirmed'?'ok':status==='cancelled'?'cancel':status==='draft'?'draft':'';
  return '<span class="cat-status '+cls+'">'+esc(STATUSES[status]||status||'—')+'</span>';
}
function catalogCard(title,subtitle,actions,body,extra='',wide=false){
  return '<section class="panel catalog-card'+(wide?' catalog-wide':'')+'"><div class="catalog-head"><div><h2>'+esc(title)+'</h2><p class="catalog-sub">'+esc(subtitle)+'</p></div>'+(actions?'<div class="catalog-head-actions">'+actions+'</div>':'')+'</div>'+extra+body+'</section>';
}
function catalogEmpty(text){return '<div class="cat-empty">'+esc(text)+'</div>';}
function catalogNameButton(attr,id,label,sub=''){
  return '<button type="button" class="tablelink" '+attr+'="'+esc(id)+'">'+esc(label)+'</button>'+(sub?'<small class="cat-subline">'+esc(sub)+'</small>':'');
}
function catalogServiceCard(canEdit){
  const rows=catalogAllRows().filter(c=>c.kind==='service');
  const notice=config.cloud&&!data.catalogAvailable?'<div class="cat-warning"><b>Справочник служб пока не активен.</b> Таблицы <code>service_catalog</code> ещё нет. Выполните <code>2026_service_catalog.sql</code> в Supabase SQL Editor.</div>':'';
  const colorNotice=config.cloud&&!data.catalogColorRequiredAvailable?'<div class="cat-warning"><b>Флаг «цвет обязателен» пока не активен.</b> Выполните <code>2026_blessing_validation.sql</code> — до этого флаг считается включённым для всех служб.</div>':'';
  const actions=canEdit?button('new-catalog-service','+ Служба'):'';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>Служба</th><th>Время</th><th>Цвет обл.</th><th>Порядок</th><th>Статус</th></tr></thead><tbody>'+rows.map(c=>'<tr><td>'+catalogNameButton('data-catalog',c.id,typeLabel(c.name))+'</td><td class="cat-time">'+esc(c.default_time||'—')+'</td><td>'+catalogColorRequiredCell(c)+'</td><td class="cat-order">'+esc(c.sort_order??0)+'</td><td>'+catalogStatus(c.active)+'</td></tr>').join('')+'</tbody></table></div>':catalogEmpty('Служб пока нет.');
  return catalogCard('Службы','Типы для поля «Служба»: название, время по умолчанию, обязательность цвета и порядок.',actions,notice+colorNotice+body);
}
function catalogEventTypesCard(canEdit){
  const rows=catalogAllRows().filter(c=>c.kind==='event');
  const names=new Set(rows.map(c=>c.name));
  const legacy=LEGACY_EVENT_TYPES.filter(t=>!names.has(t));
  const actions=canEdit?button('new-catalog-event','+ Тип мероприятия'):'';
  const colorNotice=config.cloud&&!data.catalogColorRequiredAvailable?'<div class="cat-warning"><b>Флаг «цвет обязателен» пока не активен.</b> Выполните <code>2026_blessing_validation.sql</code> — до этого флаг считается включённым для всех типов.</div>':'';
  const html=[
    ...rows.map(c=>'<tr><td>'+catalogNameButton('data-catalog',c.id,typeLabel(c.name))+'</td><td class="cat-time">'+esc(c.default_time||'—')+'</td><td>'+catalogColorRequiredCell(c)+'</td><td class="cat-order">'+esc(c.sort_order??0)+'</td><td>'+catalogStatus(c.active)+'</td></tr>'),
    ...legacy.map(t=>'<tr><td><span class="cat-legacy-name">'+esc(typeLabel(t))+'</span></td><td class="cat-time">—</td><td class="cat-order">—</td><td>—</td><td><span class="cat-status cat-legacy">архив</span></td></tr>')
  ].join('');
  const body=html?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>Тип мероприятия</th><th>Время</th><th>Цвет обл.</th><th>Порядок</th><th>Статус</th></tr></thead><tbody>'+html+'</tbody></table></div>':catalogEmpty('Типов мероприятий пока нет.');
  return catalogCard('Типы мероприятий','Названия для поля «Служба» при создании мероприятия, включая старые типы из архива. Цвет облачения можно отключить для отдельных типов. Сами мероприятия — в таблице ниже.',actions,colorNotice+body);
}
function catalogEventsCard(){
  const rows=data.entries.filter(e=>isEventType(e.service_type)).sort((a,b)=>(a.date||'').localeCompare(b.date||'')||(a.time||'').localeCompare(b.time||''));
  const actions='<button type="button" class="secondary" data-nav="schedule">Открыть график</button>';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table catalog-events-table"><thead><tr><th>Дата</th><th>Время</th><th>Мероприятие</th><th>Характеристики</th><th>Статус</th></tr></thead><tbody>'+rows.map(e=>{
    const chars=(Array.isArray(e.characteristics)?e.characteristics:[]).filter(Boolean);
    return '<tr><td class="cat-date"><b>'+esc(shortDate(e.date))+'</b><small>'+esc(weekday(e.date))+'</small></td><td class="cat-time">'+esc(e.time)+'</td><td>'+catalogNameButton('data-edit',e.id,typeLabel(e.service_type),e.feast||'')+'</td><td>'+esc(chars.join(' · ')||'—')+'</td><td>'+catalogStatusEntry(e.status)+'</td></tr>';
  }).join('')+'</tbody></table></div>':catalogEmpty('В графике пока нет мероприятий.');
  return catalogCard('Мероприятия в графике','Записи из графика с датами. Редактируются в разделе «График».',actions,body,'',true);
}
function catalogCharacteristicsCard(canEdit){
  const rows=catalogAllRows().filter(c=>c.kind==='characteristic');
  const actions=canEdit?button('new-catalog-characteristic','+ Характеристика'):'';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>Характеристика</th><th>Порядок</th><th>Статус</th></tr></thead><tbody>'+rows.map(c=>'<tr><td>'+catalogNameButton('data-catalog',c.id,c.name)+'</td><td class="cat-order">'+esc(c.sort_order??0)+'</td><td>'+catalogStatus(c.active)+'</td></tr>').join('')+'</tbody></table></div>':catalogEmpty('Характеристик пока нет.');
  return catalogCard('Характеристики','Отметки, которые можно поставить любой записи: «Благочинные», «Общегор.», «Общеепарх.».',actions,body);
}
function catalogColorsCard(){
  const rows=colorCatalogAllRows();
  const canEdit=can('edit')&&(!config.cloud||data.colorsAvailable);
  const notice=config.cloud&&!data.colorsAvailable?'<div class="cat-warning"><b>Справочник цветов пока не активен.</b> Таблицы <code>color_catalog</code> ещё нет. Выполните <code>2026_service_catalog.sql</code>.</div>':'';
  const actions=canEdit?button('new-color','+ Цвет'):'';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>Сокр.</th><th>Название</th><th>Порядок</th><th>Статус</th></tr></thead><tbody>'+rows.map(c=>'<tr><td><button type="button" class="codechip" data-color-catalog="'+esc(c.code)+'">'+esc(c.code)+'</button></td><td>'+catalogNameButton('data-color-catalog',c.code,c.name)+'</td><td class="cat-order">'+esc(c.sort_order??0)+'</td><td>'+catalogStatus(c.active)+'</td></tr>').join('')+'</tbody></table></div>':catalogEmpty('Цветов пока нет.');
  return catalogCard('Цвета облачения','Сокращение — название. В ячейке «Цв. обл.» можно выбрать из списка или написать вручную.',actions,notice+body);
}
function churchDictionaryConfig(kind){
  if(kind==='district')return {kind,label:'Благочиние',title:'Благочиния',table:'district_catalog',dataKey:'districts',flag:'districtCatalogAvailable',defaults:DEFAULT_DISTRICTS,attr:'district',newAction:'new-district',sql:'2026_church_dictionaries.sql'};
  return {kind,label:'Тип объекта',title:'Типы объектов',table:'church_kind_catalog',dataKey:'kinds',flag:'kindCatalogAvailable',defaults:DEFAULT_CHURCH_KINDS,attr:'kind',newAction:'new-church-kind',sql:'2026_church_dictionaries.sql'};
}
function churchDictionaryRows(kind){return kind==='district'?districtCatalogAllRows():kindCatalogAllRows();}
function catalogChurchDictionaryCard(kind){
  const cfg=churchDictionaryConfig(kind),rows=churchDictionaryRows(kind);
  const canEdit=can('edit')&&(!config.cloud||data[cfg.flag]);
  const notice=config.cloud&&!data[cfg.flag]?'<div class="cat-warning"><b>Справочник «'+esc(cfg.title)+'» пока не активен.</b> Таблицы <code>'+esc(cfg.table)+'</code> ещё нет. Выполните <code>'+esc(cfg.sql)+'</code> в Supabase SQL Editor.</div>':'';
  const actions=canEdit?button(cfg.newAction,'+ '+cfg.label):'';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>'+esc(cfg.title)+'</th><th>Порядок</th><th>Статус</th></tr></thead><tbody>'+rows.map(r=>'<tr><td><button type="button" class="tablelink" data-'+cfg.attr+'="'+esc(r.name)+'">'+esc(r.name)+'</button></td><td class="cat-order">'+esc(r.sort_order??0)+'</td><td>'+catalogStatus(r.active)+'</td></tr>').join('')+'</tbody></table></div>':catalogEmpty('Справочник пуст.');
  return catalogCard(cfg.title,kind==='district'?'Благочиния для карточек храмов.':'Типы объектов для поля «Тип объекта» в карточке храма.',actions,notice+body);
}
function catalogDistrictsCard(){return catalogChurchDictionaryCard('district');}
function catalogKindsCard(){return catalogChurchDictionaryCard('kind');}
function catalogQuotaCategoriesCard(){
  const rows=quotaCategoryRows();
  const canEdit=can('edit')&&(!config.cloud||data.quotaCatalogAvailable);
  const notice=config.cloud&&!data.quotaCatalogAvailable?'<div class="cat-warning"><b>Справочник категорий квот пока не активен.</b> Выполните <code>2026_quota_categories.sql</code> в Supabase SQL Editor.</div>':'';
  const body=rows.length?'<div class="tablewrap"><table class="catalog-table"><thead><tr><th>Категория</th><th>Квота в год</th><th>Статус</th></tr></thead><tbody>'+rows.map(r=>'<tr><td>'+(canEdit?'<button type="button" class="tablelink" data-quota-category="'+esc(r.category)+'">Категория '+esc(r.category)+'</button>':'Категория '+esc(r.category))+'</td><td class="cat-order">'+esc(r.quota)+'</td><td>'+catalogStatus(r.active)+'</td></tr>').join('')+'</tbody></table></div>':catalogEmpty('Категорий квот пока нет.');
  return catalogCard('Категории квот','Категория назначается храму в его карточке. По категориям можно заполнить годовые квоты в «Настройках».', '', notice+body);
}
function editQuotaCategory(category){
  if(!can('edit'))return;
  if(config.cloud&&!data.quotaCatalogAvailable){error('Выполните 2026_quota_categories.sql — справочник категорий квот ещё не создан.');return;}
  const item=quotaCategoryFor(category);
  if(!item){error('Категория не найдена.');return;}
  openDialog('Категория квот '+item.category,
    field('Квота, служб в год','quota',item.quota,'number','min="0" step="1" required')+
    '<label class="sortline"><input type="checkbox" name="active" '+(item.active!==false?'checked':'')+'> Активна</label>'+
    '<p class="muted">Категория меняет только значение по умолчанию для массового заполнения. Уже выставленные квоты храмов не меняются до нажатия «По категориям».</p>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));const quota=Number(f.quota);
    if(!Number.isInteger(quota)||quota<0){error('Квота — целое число от 0.');return;}
    const clean={category:Number(item.category),quota,active:!!f.active};
    try{
      if(config.cloud){
        await api('quota_category_catalog','POST',[clean]);
        data.quotaCategories=quotaCategoryRows().map(r=>Number(r.category)===clean.category?clean:r);
        await logAudit([{section:AUDIT_SECTIONS.catalog,action:'изменено',entity_id:'quota-category-'+clean.category,entity_name:'Категория квот '+clean.category,detail:'Квота: '+clean.quota+'; активна: '+(clean.active?'да':'нет'),changes:{}}]);
      }else{
        data.quotaCategories=quotaCategoryRows().map(r=>Number(r.category)===clean.category?clean:r);
        try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
      }
      modal.close();render();toast('Категория квот сохранена');
    }catch(e){error(e);}
  };
}
function editChurchDictionary(kind,name=null){
  const cfg=churchDictionaryConfig(kind);
  if(config.cloud&&!data[cfg.flag]&&can('edit')){error('Выполните '+cfg.sql+' — таблица '+cfg.table+' ещё не создана.');return;}
  const rows=churchDictionaryRows(kind),item=name?rows.find(r=>r.name===name):null;
  const current=item||{name:'',sort_order:rows.reduce((m,r)=>Math.max(m,Number(r.sort_order)||0),0)+10,active:true};
  openDialog(name?'Редактировать: '+cfg.label.toLowerCase():'Новый '+cfg.label.toLowerCase(),
    field('Название','name',current.name,'text','required'+(name?' readonly':''))+
    field('Порядок','sort_order',current.sort_order,'number','min="0" step="1"')+
    '<label class="sortline"><input type="checkbox" name="active" '+(current.active!==false?'checked':'')+'> Активен (показывать в выборе)</label>'+
    '<p class="muted">'+(name?'Название не меняется, чтобы не сломать уже назначенные храмы. Изменяются порядок и активность.':'Название появится в выпадающем списке карточки храма.')+'</p>');
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));
    const row={name:String(f.name||'').trim(),sort_order:Number(f.sort_order)||0,active:!!f.active};
    if(!row.name){error('Укажите название.');return;}
    try{await saveChurchDictionaryItem(kind,row,!name);modal.close();toast(cfg.label+' сохранён');}catch(e){error(e);}
  };
  if(name){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset[cfg.attr+'Delete']=name;del.textContent='Удалить';
    foot.prepend(del);
  }
  if(!can('edit'))lockDialog();
}
async function saveChurchDictionaryItem(kind,row,isNew){
  if(!can('edit'))return;
  const cfg=churchDictionaryConfig(kind);
  if(config.cloud&&!data[cfg.flag])throw Error('Выполните '+cfg.sql+' — таблица '+cfg.table+' ещё не создана.');
  const clean={name:String(row.name||'').trim(),sort_order:Number(row.sort_order)||0,active:row.active!==false};
  if(!clean.name)throw Error('Укажите название.');
  const rows=churchDictionaryRows(kind);
  if(rows.some(r=>String(r.name||'').toLowerCase()===clean.name.toLowerCase()&&r.name!==clean.name))throw Error('Такое название уже есть.');
  if(config.cloud){
    await api(cfg.table,'POST',[clean]);
    const list=Array.isArray(data[cfg.dataKey])?data[cfg.dataKey]:[];
    data[cfg.dataKey]=list.some(r=>r.name===clean.name)?list.map(r=>r.name===clean.name?clean:r):[...list,clean];
    await logAudit([{section:AUDIT_SECTIONS.catalog,action:isNew?'создано':'изменено',entity_id:clean.name,entity_name:clean.name,detail:cfg.label+' · порядок: '+clean.sort_order+'; активен: '+(clean.active?'да':'нет'),changes:{}}]);
  }else{
    const list=Array.isArray(data[cfg.dataKey])?data[cfg.dataKey]:[];
    data[cfg.dataKey]=list.some(r=>r.name===clean.name)?list.map(r=>r.name===clean.name?clean:r):[...list,clean];
    try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
  }
  render();
}
async function deleteChurchDictionary(kind,name){
  if(!can('edit'))return;
  const cfg=churchDictionaryConfig(kind),item=churchDictionaryRows(kind).find(r=>r.name===name);if(!item)return;
  const blocked=dictionaryDeleteUsages(kind,name);
  if(blocked.length){showDeleteBlocked('«'+name+'» используется',blocked);return;}
  if(!confirm('Удалить «'+name+'» из справочника «'+cfg.title+'»? Это действие необратимо.'))return;
  try{
    if(config.cloud){
      await api(cfg.table,'DELETE',null,'?name=eq.'+encodeURIComponent(name));
      data[cfg.dataKey]=(data[cfg.dataKey]||[]).filter(r=>r.name!==name);
      await logAudit([{section:AUDIT_SECTIONS.catalog,action:'удалено',entity_id:name,entity_name:name,detail:cfg.label+' удалён из справочника',changes:{}}]);
    }else{
      data[cfg.dataKey]=(data[cfg.dataKey]||[]).filter(r=>r.name!==name);
      try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}
    }
    modal.close();render();toast(cfg.label+' удалён из справочника');
  }catch(e){error(e);}
}
function catalogPage(){
  const canEdit=can('edit')&&(!config.cloud||data.catalogAvailable);
  return header('СПРАВОЧНИК','Справочник','Службы, типы мероприятий, мероприятия в графике, характеристики, цвета облачения, благочиния и типы объектов.')+
    '<div class="catalog-cards">'+catalogServiceCard(canEdit)+catalogEventTypesCard(canEdit)+catalogEventsCard()+catalogCharacteristicsCard(canEdit)+catalogColorsCard()+catalogDistrictsCard()+catalogKindsCard()+catalogQuotaCategoriesCard()+'</div>';
}
function rulePage(){
  ensureCalendarMeta();
  const pending=data.rules.filter(r=>r.binding==='Переходящая'&&!r.reviewed).length;
  const rulesNotice=config.cloud&&!rulesExtrasPresent?'<div class="notice warn"><b>Цвет и вино правил пока не сохраняются.</b> В таблице <code>rules</code> ещё нет колонок <code>color</code> и <code>wine</code>. Выполните <code>2026_rule_color_wine.sql</code> в Supabase SQL Editor.</div>':'';
  const rows=data.rules.map(r=>({r,date:ruleDate(r,year)})).sort((a,b)=>(a.date||'9999-99-99').localeCompare(b.date||'9999-99-99')||String(a.r.feast||'').localeCompare(String(b.r.feast||''),'ru'));
  const body=rows.map(({r,date})=>{
    const colorName=r.color?colorDisplayName(r.color):'';
    const wine=r.wine==null?'по умолч.':String(r.wine);
    return '<tr><td class="cat-date"><b>'+esc(date?shortDate(date):'—')+'</b>'+(r.binding==='Переходящая'?'<small>'+esc(r.key||('Пасха + '+(r.easter_offset??'?')))+'</small>':'')+'</td>'+
      '<td><button type="button" class="tablelink" data-rule="'+esc(r.id)+'">'+esc(r.feast)+'</button><small class="cat-subline">'+esc(typeLabel(r.service_type))+' · '+esc(OBLIGATION_LABELS[r.obligation]||r.obligation||'')+(r.vigil?' · всенощная':'')+'</small></td>'+
      '<td>'+esc(church(r.church_id)?.name||'По месту')+'</td><td class="cat-time">'+esc(r.time||'—')+'</td><td>'+esc(colorName||'—')+'</td><td class="cat-order">'+esc(wine)+'</td></tr>';
  }).join('');
  return header('СПРАВОЧНИК','Правила и праздники','Фиксированные даты и переходящие праздники.',can('edit')?button('new-rule','+ Правило',true):'')+
    rulesNotice+
    '<section class="panel rules-panel"><div class="filters"><span class="pill">'+data.rules.length+' правил</span><span class="muted">Переходящих на проверке: '+pending+' · даты на '+year+' год</span></div>'+
    '<div class="tablewrap"><table class="catalog-table rules-table"><thead><tr><th>Дата</th><th>Праздник</th><th>Храм</th><th>Время</th><th>Цвет обл.</th><th>Кол-во вина</th></tr></thead><tbody>'+body+'</tbody></table></div></section>'+calendarPanel();
}
function auditWhen(value){
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return {date:'—',time:'—'};
  return {date:d.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}),time:d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})};
}
function auditPagerHtml(total,pages,start,end){
  if(pages<=1)return '';
  const prev=Math.max(1,auditPageNo-1),next=Math.min(pages,auditPageNo+1);
  return '<div class="audit-pager"><span>Страница '+auditPageNo+' из '+pages+' · '+start+'–'+end+' из '+total+'</span>'+
    '<div class="audit-pager-actions"><button type="button" class="secondary" data-audit-page="'+prev+'"'+(auditPageNo<=1?' disabled':'')+'>← Назад</button>'+
    '<button type="button" class="secondary" data-audit-page="'+next+'"'+(auditPageNo>=pages?' disabled':'')+'>Вперёд →</button></div></div>';
}
function auditList(){
  const q=auditSearch.trim().toLowerCase();
  const rows=audit.filter(a=>
    (auditSection==='all'||a.section===auditSection)&&
    (auditUser==='all'||a.user_email===auditUser)&&
    (!q||(a.entity_name+' '+a.action+' '+a.detail+' '+a.section+' '+a.user_email).toLowerCase().includes(q))
  );
  if(!rows.length)return '<div class="empty"><div class="emptyicon">◔</div><h2>Событий нет</h2><p>Изменения храмов, графика и правил будут появляться здесь.</p></div>';
  const pages=Math.max(1,Math.ceil(rows.length/AUDIT_PAGE_SIZE));
  auditPageNo=Math.min(Math.max(1,auditPageNo),pages);
  const start=(auditPageNo-1)*AUDIT_PAGE_SIZE,visible=rows.slice(start,start+AUDIT_PAGE_SIZE);
  const pager=auditPagerHtml(rows.length,pages,start+1,start+visible.length);
  return pager+'<div class="tablewrap"><table class="audit-table"><thead><tr><th>Дата</th><th>Время</th><th>Раздел</th><th>Действие</th><th>Конкретика</th><th>Пользователь</th></tr></thead><tbody>'+
    visible.map(a=>{const w=auditWhen(a.created_at);const action=[a.entity_name,a.action].filter(Boolean).join(' — ');
      return '<tr><td>'+esc(w.date)+'</td><td>'+esc(w.time)+'</td><td>'+esc(a.section)+'</td><td><b>'+esc(action)+'</b></td><td class="audit-detail">'+esc(a.detail||'—')+'</td><td>'+esc(a.user_email)+'</td></tr>';}).join('')+
    '</tbody></table></div>'+pager;
}
function auditPage(){
  if(!config.cloud)return header('ЖУРНАЛ','История действий','Кто, когда и что менял.')+
    '<section class="panel pad"><p class="muted">История действий ведётся в облачной версии кабинета. Локальный режим хранит данные только в этом браузере.</p></section>';
  const sections=[...new Set(audit.map(a=>a.section).filter(Boolean))].sort();
  const users=[...new Set(audit.map(a=>a.user_email).filter(Boolean))].sort();
  const auditActions=button('audit-refresh','Обновить')+(currentRole()==='admin'&&auditAvailable?'<button type="button" class="secondary dangerbtn" data-action="clear-audit" title="Удалить все записи журнала; останется одна запись об очистке">Очистить лог</button>':'');
  let html=header('ЖУРНАЛ','История действий','Кто, когда и что менял.',auditActions);
  if(!auditAvailable)html+='<div class="notice warn"><b>Журнал действий пока не создан.</b> '+esc(auditError||'Выполните 2026_audit_log.sql в Supabase SQL Editor.')+'</div>';
  else{
    html+='<div class="filters"><label>Раздел<select id="audit-section">'+option('all','Все',auditSection)+sections.map(s=>option(s,s,auditSection)).join('')+'</select></label>'+
      '<label>Пользователь<select id="audit-user">'+option('all','Все',auditUser)+users.map(u=>option(u,u,auditUser)).join('')+'</select></label>'+
      '<input id="audit-search" placeholder="Поиск по действию, объекту, конкретике" value="'+esc(auditSearch)+'"></div>';
  }
  html+='<section class="panel">'+(auditAvailable?'<div id="audit-list">'+auditList()+'</div>':'')+'</section>';
  if(auditAvailable)html+='<p class="muted audit-note">Загружены последние 1000 событий, по '+AUDIT_PAGE_SIZE+' на странице. Журнал доступен только авторизованным сотрудникам.</p>';
  return html;
}
function colorDisplayName(value){
  const v=String(value||'').trim();if(!v)return '';
  const row=colorCatalogRows().find(c=>String(c.code||'').toLowerCase()===v.toLowerCase());
  return row?.name||v;
}
function printPage(){
  if(config.cloud&&mode==='supabase'&&authSession&&!calendarMonthLoading&&(!calendarMonthLoaded||calendarMonthKey!==monthPrefix()))loadCalendarMonth();
  const rows=rowsForMonth().filter(e=>e.status==='confirmed');
  const calHead=printCalendar?'<th>Календарь</th>':'';
  const calCell=e=>printCalendar?'<td>'+calendarContent(e.date)+'</td>':'';
  const colgroup=printCalendar
    ?'<colgroup><col style="width:9%"><col style="width:12%"><col style="width:27%"><col style="width:40%"><col style="width:12%"></colgroup>'
    :'<colgroup><col style="width:10%"><col style="width:14%"><col style="width:31%"><col style="width:45%"></colgroup>';
  const bodyRows=rows.map(e=>{
    const c=church(e.church_id),event=isEventType(e.service_type);
    const chars=(Array.isArray(e.characteristics)?e.characteristics:[]).filter(Boolean);
    const reading=readingFor(e);
    const notes=[];
    if(reading)notes.push('<div class="print-reading">'+esc(reading)+'</div>');
    const meta=[];
    if(!event&&e.color)meta.push('Цвет облачения: '+colorDisplayName(e.color));
    if(!event&&Number(e.wine)>0)meta.push('Кол-во вина: '+e.wine);
    if(meta.length)notes.push('<div class="print-meta">'+esc(meta.join(' · '))+'</div>');
    return '<tr>'+
      '<td class="print-date"><b>'+shortDate(e.date)+'</b><br>'+esc(weekday(e.date))+'<br><span class="print-time">'+esc(e.time)+'</span></td>'+
      '<td>'+esc(typeLabel(e.service_type))+(e.feast?'<br><small>'+esc(e.feast)+'</small>':'')+(chars.length?'<br><small class="print-chars">'+esc(chars.join(' · '))+'</small>':'')+'</td>'+
      '<td>'+esc(c?.name||(event?'—':'Не назначен'))+'<br>'+esc(c?.address||'')+'</td>'+
      '<td class="print-notes">'+(notes.join('')||'—')+'</td>'+
      calCell(e)+'</tr>';
  }).join('');
  return header('ДОКУМЕНТ','Печать графика','Предпросмотр подтверждённых назначений.',button('print','Печать / PDF',true)+button('export-png','Скачать PNG')+button('export-word','Скачать Word')+button('export-csv','Скачать CSV'))+
    '<section class="panel printpanel">'+filters()+(config.cloud?'<div class="printcalendar-toggle"><label class="sortline"><input type="checkbox" id="print-calendar" '+(printCalendar?'checked':'')+'> Включить колонку «Календарь»</label></div>':'')+
    '<div class="printarea"><div class="printhead printhead-left"><img class="printcrest" src="./assets/gerb-192.png" alt="Герб Запорожской епархии"><div class="printheadtext"><div class="printtitle">ЗАПОРОЖСКАЯ ЕПАРХИЯ</div><h2>ГРАФИК БОГОСЛУЖЕНИЙ: '+esc(monthNames[month-1].toUpperCase())+' - '+year+'</h2></div></div><div class="tablewrap"><table class="print-table">'+colgroup+'<thead><tr><th>Дата</th><th>Служба</th><th>Храм и адрес</th><th>Примечания</th>'+calHead+'</tr></thead><tbody>'+
    bodyRows+
    '</tbody></table></div></div></section>';
}
function warningSettings(){
  return '<section class="panel pad"><h2>Предупреждения</h2><label>Горизонт предупреждений, дней<input id="warningdays-setting" type="number" min="1" max="365" value="'+warningDays+'"></label>'+
    '<p class="muted">Показывать ближайшую обязательную службу по правилам или уже запланированную запись для храма в пределах этого окна. Сохранение записи не блокируется.</p></section>';
}
const BACKUP_TABLES=[['churches','id'],['rules','id'],['schedule_entries','id'],['service_catalog','id'],['color_catalog','code'],['district_catalog','name'],['church_kind_catalog','name'],['quota_category_catalog','category'],['quota_snapshots','id'],['schedule_blessings','year,month'],['calendar_reference','ref_date,calendar_style'],['audit_log','id']];
function quickAddSettingsSection(){
  if(currentRole()!=='admin')return '';
  if(config.cloud&&!data.catalogQuickAddAvailable)return '<section class="panel pad"><h2>Быстрое добавление записи</h2><p class="muted">Список ещё не подключён. Выполните <code>2026_quick_add_types.sql</code> после <code>2026_service_catalog.sql</code>.</p></section>';
  const rows=catalogAllRows().filter(c=>(c.kind==='service'||c.kind==='event')&&c.active!==false);
  if(!rows.length)return '';
  return '<section class="panel pad quickadd-settings"><h2>Быстрое добавление записи</h2>'+
    '<p class="muted">Отметьте типы, которые показываются в окне «Новая запись» при нажатии «+» на дате. Порядок кнопок берётся из справочника — поле «Порядок».'+(config.cloud?' Изменение общее для всех пользователей.':'')+'</p>'+
    '<div class="quickadd-list">'+rows.map(c=>'<label class="quickadd-option"><input type="checkbox" data-quick-add-id="'+esc(c.id)+'" '+(c.quick_add===true?'checked':'')+'><span>'+esc(typeLabel(c.name))+'<small>'+esc(c.kind==='event'?'мероприятие':'служба')+' · порядок '+esc(c.sort_order)+'</small></span></label>').join('')+'</div>'+
    '<div class="actions"><button type="button" class="secondary" data-save-quick-add>Сохранить список</button></div></section>';
}
async function saveQuickAddSettings(){
  if(currentRole()!=='admin')return;
  if(config.cloud&&!data.catalogQuickAddAvailable){error('Выполните 2026_quick_add_types.sql — список ещё не подключён.');return;}
  const checked=new Set([...document.querySelectorAll('[data-quick-add-id]')].filter(i=>i.checked).map(i=>i.dataset.quickAddId));
  if(!checked.size){error('Выберите хотя бы один тип для быстрого добавления.');return;}
  const rows=catalogAllRows().filter(c=>(c.kind==='service'||c.kind==='event')&&c.active!==false);
  const changes=rows.filter(c=>(c.quick_add===true)!==checked.has(c.id));
  if(!changes.length){toast('Быстрый список не изменился');return;}
  try{
    if(config.cloud){
      await Promise.all(changes.map(c=>api('service_catalog','PATCH',{quick_add:checked.has(c.id)},'?id=eq.'+encodeURIComponent(c.id),'return=minimal')));
    }
    for(const c of changes)c.quick_add=checked.has(c.id);
    if(!config.cloud){try{localStorage.setItem(storageKey,JSON.stringify(data));}catch{}}
    if(config.cloud)await logAudit([{section:AUDIT_SECTIONS.catalog,action:'изменено',entity_id:'quick-add',entity_name:'Быстрое добавление записи',detail:'Быстрый список: '+changes.map(c=>(checked.has(c.id)?'вкл ':'выкл ')+c.name).join('; '),changes:{}}]);
    render();toast('Быстрый список сохранён');
  }catch(e){error(e);}
}
function blessingResetSection(){
  if(currentRole()!=='admin'||!config.cloud)return '';
  if(!data.blessingsAvailable)return '<section class="panel pad"><h2>Служебные отметки благословения</h2><p class="muted">Таблица отметок благословения ещё не подключена. Выполните <code>2026_blessing.sql</code>.</p></section>';
  const rows=(data.blessings||[]).filter(b=>b.invalidated_at).sort((a,b)=>a.year-b.year||a.month-b.month);
  const list=rows.map(b=>{
    const when=auditWhen(b.invalidated_at),old=auditWhen(b.blessed_at);
    const who=b.invalidated_email?': '+b.invalidated_email:'';
    return '<div class="blessing-reset-row"><div><b>'+esc(monthNames[b.month-1])+' '+esc(b.year)+'</b><small>Благословлено '+esc(old.date)+' · изменено '+esc(when.date)+' '+esc(when.time)+esc(who)+'</small></div>'+
      '<button type="button" class="secondary dangerbtn" data-clear-blessing="'+esc(b.year+'-'+String(b.month).padStart(2,'0'))+'">Снять благословение</button></div>';
  }).join('');
  return '<section class="panel pad blessing-reset-panel"><h2>Служебные отметки благословения</h2>'+
    '<p class="muted">Снятие убирает баннер «Требуется переблагословение» и делает месяц неблагословлённым. Данные графика, храмы, правила и история не изменяются; архиерей сможет благословить месяц заново.</p>'+
    (rows.length?'<div class="blessing-reset-list">'+list+'</div>':'<p class="muted">Месяцев, требующих переблагословения, нет.</p>')+
    (rows.length>1?'<div class="actions"><button type="button" class="secondary dangerbtn" data-clear-all-invalidated>Снять все изменённые ('+rows.length+')</button></div>':'')+
    '</section>';
}
function backupSection(){
  return '<section class="panel pad"><h2>Резервная копия</h2><p class="muted">Скачивает JSON с храмами, правилами, графиком, справочниками, благословениями'+(config.cloud?', календарём и историей':'')+'. Это копия данных приложения; аккаунты Supabase Auth в файл не входят.</p>'+
    '<p class="muted">Для полного резервного копирования базы используйте Supabase → Database → Backups. JSON удобно хранить вне проекта и периодически обновлять.</p>'+
    button('backup','Скачать резервную копию')+'</section>';
}
async function exportBackup(){
  if(currentRole()!=='admin'){error('Резервную копию может скачать только администратор.');return;}
  const tables={};
  if(config.cloud&&mode==='supabase'){
    for(const [table,order] of BACKUP_TABLES){
      try{tables[table]=await allRows(table,order);}
      catch(e){tables[table]={error:e?.message||String(e)};}
    }
  }else{
    tables.churches=data.churches;
    tables.rules=data.rules;
    tables.schedule_entries=data.entries;
    tables.service_catalog=data.catalog;
    tables.color_catalog=data.colors;
    tables.district_catalog=data.districts;
    tables.church_kind_catalog=data.kinds;
    tables.quota_category_catalog=data.quotaCategories||[];
    tables.quota_snapshots=data.lastQuotaSnapshot?[data.lastQuotaSnapshot]:[];
    tables.schedule_blessings=data.blessings||[];
  }
  const counts={};for(const [table,rows] of Object.entries(tables))counts[table]=Array.isArray(rows)?rows.length:null;
  const payload={format:'liturgy-backup',version:1,exported_at:new Date().toISOString(),source:config.cloud?'supabase':'local',project:config.url||'',note:'Application data only. Supabase Auth users, schema and secrets are not included.',counts,data:tables};
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
  const now=new Date(),name='liturgy-backup-'+iso(now)+'-'+String(now.getHours()).padStart(2,'0')+String(now.getMinutes()).padStart(2,'0')+'.json';
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  toast('Резервная копия скачана: '+name);
}
async function clearBlessing(key){
  if(currentRole()!=='admin')return;
  const m=/^(\d{4})-(\d{2})$/.exec(String(key||''));if(!m)return;
  const y=Number(m[1]),mo=Number(m[2]),b=blessingFor(y,mo);
  if(!b?.invalidated_at)return;
  const label=monthNames[mo-1]+' '+y;
  if(!confirm('Снять благословение за '+label+'? Баннер «Требуется переблагословение» исчезнет, месяц станет неблагословлённым. Данные графика не изменятся.'))return;
  try{
    await api('rpc/clear_schedule_blessing','POST',{p_year:y,p_month:mo},'','return=representation',true);
    data.blessings=(data.blessings||[]).filter(x=>!(Number(x.year)===y&&Number(x.month)===mo));
    render();toast('Благословение снято: '+label);
  }catch(e){
    const msg=String(e?.message||e);
    if(/clear_schedule_blessing/i.test(msg)&&(e?.status===404||e?.status===400||/does not exist/i.test(msg)))error('Выполните 2026_blessing_reset.sql в Supabase SQL Editor — функция снятия благословения ещё не создана.');
    else error(msg);
  }
}
async function clearAllInvalidatedBlessings(){
  if(currentRole()!=='admin')return;
  const rows=(data.blessings||[]).filter(b=>b.invalidated_at).sort((a,b)=>a.year-b.year||a.month-b.month);
  if(!rows.length)return;
  const label=rows.map(b=>monthNames[b.month-1]+' '+b.year).join(', ');
  if(!confirm('Снять благословение за изменённые месяцы: '+label+'? Баннер «Требуется переблагословение» исчезнет, месяцы станут неблагословлёнными. Данные графика не изменятся.'))return;
  try{
    await api('rpc/clear_invalidated_blessings','POST',{},'','return=representation',true);
    data.blessings=(data.blessings||[]).filter(b=>!b.invalidated_at);
    render();toast('Снято благословений: '+rows.length);
  }catch(e){
    const msg=String(e?.message||e);
    if(/clear_invalidated_blessings/i.test(msg)&&(e?.status===404||e?.status===400||/does not exist/i.test(msg)))error('Выполните 2026_blessing_reset.sql в Supabase SQL Editor — функция снятия благословения ещё не создана.');
    else error(msg);
  }
}
function settings(){
  if(config.cloud)return header('ОБЛАЧНЫЙ КАБИНЕТ','Настройки','Данные графика хранятся в Supabase.')+
    migrationNotice()+
    warningSettings()+
    quotaSettingsSection()+
    quickAddSettingsSection()+
    blessingResetSection()+
    backupSection()+
    '<section class="panel pad"><h2>Аккаунт</h2><p>Текущий пользователь: <b>'+esc(authSession?.user?.email||'—')+'</b></p>'+
    '<p class="muted">Запросы выполняются с JWT-токеном активной сессии. Публичный ключ используется только как <code>apikey</code>.</p>'+
    (accessMessage?'<p class="accessline">'+esc(accessMessage)+'</p>':'')+
    '<div class="actions">'+button('check-access','Проверить доступ')+button('connect','Переподключиться')+button('signout','Выйти')+'</div></section>'+
    '<section class="panel pad"><h2>Supabase</h2><p>'+esc(config.url)+'</p><p class="muted">'+
    (mode==='supabase'?'Данные загружены.':'Данные пока недоступны. '+esc(cloudError))+'</p></section>';
  return header('ДАННЫЕ','Настройки','Локальный демонстрационный режим.')+
    warningSettings()+
    quotaSettingsSection()+
    quickAddSettingsSection()+
    backupSection()+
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
function lockDialog(){
  const form=modal.querySelector('form');if(!form)return;
  form.querySelectorAll('button[type="submit"],.dangerbtn,[data-delete-entry],[data-church-delete],[data-rule-delete],[data-catalog-delete],[data-remove-candidate]').forEach(b=>b.hidden=true);
  form.querySelectorAll('input,select,textarea,button').forEach(el=>{if(el.matches('button[data-close]'))return;el.disabled=true;});
}
function selectField(label,name,opts){return '<label>'+label+'<select name="'+name+'">'+opts+'</select></label>';}
function searchSelectField({caption,name='church_id',selected='',label,menu,searchId,placeholder='Поиск храма...'}){
  return '<div class="search-select-field">'+(caption?'<span>'+esc(caption)+'</span>':'')+'<div class="search-select" data-search-select>'+
    '<button type="button" class="search-select-toggle" data-search-toggle aria-haspopup="listbox" aria-expanded="false"><span class="search-select-label">'+esc(label)+'</span><span class="combo-caret">▾</span></button>'+
    '<div class="search-select-menu" hidden><div class="combo-search"><input id="'+esc(searchId)+'" type="search" placeholder="'+esc(placeholder)+'" autocomplete="off" aria-label="'+esc(placeholder)+'"></div><div class="combo-list" role="listbox">'+menu+'<div class="combo-none" data-no-results hidden>Ничего не найдено</div></div></div>'+
    '<input type="hidden"'+(name?' name="'+esc(name)+'"':'')+' value="'+esc(selected||'')+'"></div></div>';
}
function initSearchSelect(root,onSelect=null){
  if(!root)return;
  const toggle=root.querySelector('[data-search-toggle]'),menu=root.querySelector('.search-select-menu'),input=root.querySelector('.search-select-menu input[type="search"]'),hidden=root.querySelector('input[type="hidden"]'),label=toggle.querySelector('.search-select-label');
  const options=[...menu.querySelectorAll('[data-select-option]')],none=menu.querySelector('[data-no-results]');
  const applyFilter=()=>{const q=input.value.trim().toLowerCase();let shown=0;for(const o of options){const hide=!!q&&!(o.dataset.search||'').includes(q);o.hidden=hide;if(!hide)shown++;}if(none)none.hidden=shown>0;};
  const close=()=>{menu.hidden=true;toggle.setAttribute('aria-expanded','false');};
  const open=()=>{menu.hidden=false;toggle.setAttribute('aria-expanded','true');requestAnimationFrame(()=>input.focus());};
  toggle.onclick=()=>{if(menu.hidden)open();else close();};
  input.oninput=applyFilter;
  input.onkeydown=ev=>{if(ev.key==='Escape'){close();toggle.focus();}};
  for(const o of options){
    o.onclick=()=>{hidden.value=o.dataset.value||'';label.textContent=o.dataset.label||'';options.forEach(x=>x.classList.toggle('selected',x===o));close();onSelect?.(hidden.value);};
  }
  root.querySelectorAll('[data-select-option]').forEach(o=>o.classList.toggle('selected',(o.dataset.value||'')===(hidden.value||'')));
  applyFilter();
}
document.addEventListener('click',ev=>{
  document.querySelectorAll('.search-select').forEach(root=>{
    if(root.contains(ev.target))return;
    const menu=root.querySelector('.search-select-menu'),toggle=root.querySelector('[data-search-toggle]');
    if(menu&&!menu.hidden){menu.hidden=true;toggle?.setAttribute('aria-expanded','false');}
  });
});
function characteristicField(e){
  const opts=characteristicOptions();
  const notReady=config.cloud&&!data.characteristicsReady;
  const notice=notReady?'<div class="notice warn">Колонка <code>characteristics</code> ещё не создана. Выполните <code>2026_service_catalog.sql</code> — после этого характеристики можно будет сохранять.</div>':'';
  return '<fieldset class="characteristic-field"><legend>Характеристика</legend>'+
    (opts.length?opts.map(v=>'<label class="checkline"><input type="checkbox" name="characteristics" value="'+esc(v)+'" '+((e.characteristics||[]).includes(v)?'checked':'')+(notReady?' disabled':'')+'> '+esc(v)+'</label>').join(''):'<span class="muted">В справочнике пока нет характеристик.</span>')+
    notice+'</fieldset>';
}
function editEntry(id,preset=null){
  if(!can('scheduleEdit'))return;
  const foundEntry=id?data.entries.find(e=>e.id===id):null;
  const entryDate=foundEntry?.date||preset?.date||monthPrefix()+'-01';
  if(!canEditEntryDate(entryDate)){error('Прошлые месяцы может изменять только администратор.');return;}
  const base={id:uid(),date:monthPrefix()+'-01',time:'09:00',church_id:null,
    service_type:LITURGY,color:'',wine:1,reading:'',notes:'',status:'draft',feast:'',candidates:[],source:'manual',rule_id:null,parent_id:null,characteristics:[]};
  if(id)editing=data.entries.find(e=>e.id===id)||base;
  else{
    const p=preset||{};
    editing={...base,...p,id:p.id||uid(),candidates:[...(p.candidates||[])],source:'manual',parent_id:null};
    if(!p.time)editing.time=defaultTimeForService(editing.service_type);
    editing.wine=p.church_id?wineFor(church(p.church_id)):1;
  }
  editing.characteristics=[...(editing.characteristics||[])];
  const ruleForEntry=editing.rule_id?data.rules.find(r=>r.id===editing.rule_id):null;
  if(!String(editing.feast||'').trim()&&!isEventType(editing.service_type))editing.feast=ruleForEntry?.feast||calendarMainFeast(editing.date)||'';
  wineTouched=false;timeTouched=false;let feastTouched=false;
  const e=editing;candidateIds=[...e.candidates];let lastServiceType=normalizeServiceType(e.service_type);
  openDialog(id?'Назначение':'Новая запись',
    '<div class="formgrid">'+field('Дата','date',e.date,'date','required')+field('Время','time',e.time,'time','required')+'</div>'+
    selectField('Тип службы','service_type',serviceTypeOptions(normalizeServiceType(e.service_type)).map(t=>option(t,typeLabel(t),normalizeServiceType(e.service_type))).join(''))+
    characteristicField(e)+
    '<div class="churchcard"><div id="churchfield"></div><div id="churchhint" class="churchhint"></div>'+
    selectField('Статус','status',Object.entries(STATUSES).map(([k,v])=>option(k,v,e.status)).join(''))+'</div>'+
    '<div class="candidatebox"><b>Кандидаты «На выбор»</b><small>До пяти храмов. Можно оставить список пустым.</small>'+
    '<div id="addcandidate"></div><div id="candidatechips"></div>'+
    '<label class="sortline"><input type="checkbox" id="sortstats"> Сначала давно не служили</label></div>'+
    '<label class="sortline">Предупреждать за <input id="warningdays" type="number" min="1" max="365" value="'+warningDays+'"> дн. <span class="muted">(обязательные службы и запланированные записи)</span></label>'+
    '<div class="formgrid">'+field('Цвет облачения','color',e.color,'text','data-color-open maxlength="5" autocomplete="off" aria-haspopup="listbox" aria-expanded="false"')+selectField('Вино, бутылок','wine',Array.from({length:11},(_,i)=>option(i,i,e.wine)).join(''))+'</div>'+
    field('Чтение','reading',readingFor(e))+field('Праздник','feast',e.feast)+
    '<label>Примечание<textarea name="notes">'+esc(e.notes)+'</textarea></label>');
  if(can('edit')){
    const foot=modal.querySelector('.dialogfoot');
    const addRule=document.createElement('button');addRule.type='button';addRule.className='secondary addbutton';addRule.dataset.addRule='1';addRule.textContent='Добавить / обновить правило';addRule.title='Обновит существующее правило на эту дату или создаст новое';
    foot.prepend(addRule);
  }
  drawCandidates(e.church_id);
  modal.querySelector('[name="service_type"]').onchange=()=>{
    const nextType=normalizeServiceType(modal.querySelector('[name="service_type"]').value);
    const timeField=modal.querySelector('[name="time"]');
    if(timeField&&!timeTouched&&(!timeField.value||timeField.value===defaultTimeForService(lastServiceType)))timeField.value=defaultTimeForService(nextType);
    lastServiceType=nextType;
    if(!wineTouched){const cid=modal.querySelector('[name="church_id"]')?.value;modal.querySelector('[name="wine"]').value=wineFor(church(cid));}
    drawHint(modal.querySelector('[name="church_id"]')?.value);
  };
  modal.querySelector('[name="time"]').oninput=()=>{timeTouched=true;};
  modal.querySelector('[name="wine"]').onchange=()=>{wineTouched=true;};
  modal.querySelector('[name="feast"]').oninput=()=>{feastTouched=true;};
  modal.querySelector('#sortstats').onchange=()=>drawCandidates(modal.querySelector('[name="church_id"]')?.value);
  modal.querySelector('[name="date"]').onchange=()=>{
    const dateField=modal.querySelector('[name="date"]'),readingField=modal.querySelector('[name="reading"]'),feastField=modal.querySelector('[name="feast"]');
    if(readingField&&!e.reading){
      const prevAuto=calendarReadings(e.date).trim(),value=readingField.value.trim();
      if(!value||value===prevAuto)readingField.value=calendarReadings(dateField.value);
    }
    if(feastField&&!feastTouched&&!e.rule_id&&!isEventType(modal.querySelector('[name="service_type"]')?.value)){
      const nextFeast=calendarMainFeast(dateField.value);
      if(nextFeast)feastField.value=nextFeast;
    }
    drawCandidates(modal.querySelector('[name="church_id"]')?.value);
  };
  modal.querySelector('#warningdays').onchange=ev=>{setWarningDays(ev.target.value);ev.target.value=warningDays;drawCandidates(modal.querySelector('[name="church_id"]')?.value);};
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const fd=new FormData(ev.target);const f=Object.fromEntries(fd);f.characteristics=fd.getAll('characteristics');
    if(f.status==='confirmed'&&!f.church_id&&!isEventType(f.service_type)){error('Для подтверждения выберите храм.');return;}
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
  if(!canEditEntryDate(e.date))lockDialog();
}
function drawCandidates(selected){
  const pick=modal.querySelector('#addcandidate');
  let available=data.churches.filter(c=>!candidateIds.includes(c.id)&&churchState(c)!=='closed');
  const date=entryDate(), y=Number(date.slice(0,4))||year;
  if(modal.querySelector('#sortstats').checked){
    available.sort((a,b)=>{
      const x=stats(a.id,data.entries,y,today),z=stats(b.id,data.entries,y,today);
      return x.count-z.count||(x.last||'').localeCompare(z.last||'');
    });
  }
  pick.innerHTML=(()=>{
    if(candidateIds.length>=5)return '<div class="combo-none">Достигнут лимит 5 кандидатов.</div>';
    if(!available.length)return '<div class="combo-none">Все храмы уже добавлены в кандидаты.</div>';
    const menu=available.map(c=>{
      const s=statsFor(c,date),exhausted=quotaExhausted(c,s.count),name=candidateLabel(c);
      const search=(c.name+' '+(c.address||'')+' '+(c.notes||'')).toLowerCase();
      return '<button type="button" class="combo-option'+(exhausted?' exhausted':'')+'" data-select-option data-value="'+esc(c.id)+'" data-label="'+esc(name)+'" data-search="'+esc(search)+'" role="option">'+churchOptionInner(c,date,editing?.id||null)+'</button>';
    }).join('');
    return searchSelectField({caption:'',name:'',selected:'',label:'Добавить кандидата…',menu,searchId:'modal-candidate-search'});
  })();
  const candidateSearch=pick.querySelector('.search-select');
  if(candidateSearch)initSearchSelect(candidateSearch,value=>{
    if(!value||candidateIds.length>=5||candidateIds.includes(value))return;
    candidateIds.push(value);drawCandidates(modal.querySelector('[name="church_id"]')?.value||'');
  });
  modal.querySelector('#candidatechips').innerHTML=candidateIds.map(id=>{
    const c=church(id);
    return '<button type="button" class="chip '+(c?optionClass(c,date):'')+'" data-remove-candidate="'+esc(id)+'">'+esc(c?candidateLabel(c):id)+' ×</button>';
  }).join('');
  drawChurchField(selected);
}
function drawChurchField(selected){
  let list=[...data.churches].filter(c=>churchState(c)!=='closed');
  if(selected&&!list.some(c=>c.id===selected)){const assigned=church(selected);if(assigned&&churchState(assigned)!=='closed')list=[assigned,...list];}
  const date=entryDate(), y=Number(date.slice(0,4))||year;
  if(modal.querySelector('#sortstats').checked)list.sort((a,b)=>{
    const x=stats(a.id,data.entries,y,today),z=stats(b.id,data.entries,y,today);
    return x.count-z.count||(x.last||'').localeCompare(z.last||'');
  });
  const selectedChurch=church(selected);
  const opts=list.map(c=>{
    const s=statsFor(c,date),exhausted=quotaExhausted(c,s.count);
    const name=candidateLabel(c);
    const search=(c.name+' '+(c.address||'')+' '+(c.notes||'')).toLowerCase();
    return '<button type="button" class="combo-option'+(exhausted?' exhausted':'')+'" data-select-option data-value="'+esc(c.id)+'" data-label="'+esc(name)+'" data-search="'+esc(search)+'" role="option">'+churchOptionInner(c,date,editing?.id||null)+'</button>';
  }).join('');
  const clear='<button type="button" class="combo-option combo-clear" data-select-option data-value="" data-label="Не назначен" data-search="не назначен" role="option"><span class="combo-option-name">Не назначен</span><small>Снять назначение</small></button>';
  modal.querySelector('#churchfield').innerHTML=searchSelectField({caption:'Назначенный храм',selected:selected||'',label:selectedChurch?candidateLabel(selectedChurch):'Не назначен',menu:clear+opts,searchId:'modal-church-search'});
  initSearchSelect(modal.querySelector('#churchfield .search-select'),value=>{
    if(!wineTouched)modal.querySelector('[name="wine"]').value=wineFor(church(value));
    drawHint(value);
  });
  drawHint(selected||'');
}
function drawHint(id){
  const hint=modal.querySelector('#churchhint');
  if(isEventType(modal.querySelector('[name="service_type"]')?.value)){
    hint.innerHTML='<div class="muted">Для события храм, квота и дата последней службы не учитываются.</div>';return;
  }
  if(!church(id)){hint.innerHTML='';return;}
  const date=entryDate(), c=church(id), y=Number(date.slice(0,4))||year, s=statsFor(c,date), w=upcomingFor(c,date);
  const bd=quotaBreakdown(c,date);
  hint.innerHTML='<b>'+quotaText(c,s.count,y)+(quotaExhausted(c,s.count)?' · квота исчерпана':'')+'</b><small>В этом году: подтверждено '+bd.confirmed+' · запланировано '+bd.planned+'</small><small>Состояние: '+esc(stateLabel(c))+'</small><small>Последняя служба · '+esc(lastLabel(s.last))+'</small>'+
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
    title:title.slice(0,12000),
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
  const preview=s.rows.slice(0,5).map(r=>'<div class="cal-import-row"><b>'+shortDate(r.ref_date)+'</b><span>'+esc(calendarPlain(r.title)||'—')+'</span>'+(r.fasting?'<small>'+esc(r.fasting)+'</small>':'')+'</div>').join('');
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
  if(!can('calendar'))return;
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
  if(!can('calendar'))return;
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
  if(!can('edit')&&!id)return;
  const c=church(id)||{id:uid(),name:'',address:'',kind:'Храм',district:'',notes:'',annual_quota:3,default_wine:1,state:'active'};
  const extraFields=churchExtrasPresent
    ?field('Годовая квота (пусто = без лимита)','annual_quota',c.annual_quota??'','number','min="0" step="1"')+
      field('Вино по умолчанию, бутылок','default_wine',c.default_wine??1,'number','min="0" max="10" step="1"')+
      selectField('Состояние','state',Object.entries(CHURCH_STATUSES).map(([k,v])=>option(k,v,c.state||'active')).join(''))
    :'<p class="muted">Колонок <code>annual_quota</code>, <code>default_wine</code>, <code>state</code> ещё нет. Выполните <code>2026_annual_quota.sql</code> — после этого квоту, вино по умолчанию и состояние можно будет задать.</p>';
    const currentCategory=c.quota_category==null?'':String(c.quota_category);
  const categoryField=data.quotaCategoryAvailable
    ?selectField('Категория квоты','quota_category',option('','Не задана',currentCategory)+quotaCategoryChoices(currentCategory).map(x=>option(String(x.category),'Категория '+x.category+(x.quota!=null?' — '+x.quota+' служб':''),currentCategory)).join(''))
    :'';
  openDialog(id?'Редактировать храм':'Новый храм',field('Название','name',c.name,'text','required')+
    field('Адрес','address',c.address,'text','required')+
    selectField('Тип объекта','kind',option('','Не указан',c.kind||'')+kindChoices(c.kind).map(v=>option(v,v,c.kind||'')).join(''))+
    selectField('Благочиние','district',option('','Не указано',c.district||'')+districtChoices(c.district).map(v=>option(v,v,c.district||'')).join(''))+
    categoryField+extraFields+'<label>Примечания и старые адреса<textarea name="notes">'+esc(c.notes)+'</textarea></label>');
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
    if(data.quotaCategoryAvailable)updated.quota_category=form.quota_category===''||form.quota_category==null?null:Number(form.quota_category);
    else delete updated.quota_category;
    const next=clone();const i=next.churches.findIndex(x=>x.id===c.id);if(i<0)next.churches.push(updated);else next.churches[i]=updated;
    try{await commit(next);modal.close();toast('Храм сохранён');}catch(e){error(e);}
  };
  if(id&&can('edit')){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset.churchDelete=id;del.textContent='Удалить';
    foot.prepend(del);
  }
  if(!can('edit'))lockDialog();
}
async function deleteChurch(id){
  if(!can('edit'))return;
  const c=church(id);if(!c)return;
  const blocked=churchDeleteUsages(id);
  if(blocked.length){showDeleteBlocked('Храм «'+c.name+'» используется',blocked);return;}
  if(!confirm('Удалить храм «'+c.name+'»? Это действие необратимо.'))return;
  const next=clone();next.churches=next.churches.filter(x=>x.id!==id);
  try{await commit(next);if(modal.open)modal.close();toast('Храм удалён');}catch(e){error(e);}
}
function findRuleForEntry(entry,overrides={}){
  if(entry?.rule_id){const own=data.rules.find(r=>r.id===entry.rule_id);if(own)return own;}
  const date=String(overrides.date||entry?.date||'');if(!date)return null;
  const key=date.slice(8,10)+'.'+date.slice(5,7);
  const churchId=String(overrides.church_id??entry?.church_id??'');
  const type=normalizeServiceType(overrides.service_type??entry?.service_type??'');
  const feast=String(overrides.feast??entry?.feast??'').trim().toLowerCase();
  const fixed=data.rules.filter(r=>r.binding==='Фиксированная'&&r.key===key&&normalizeServiceType(r.service_type)===type);
  return fixed.find(r=>String(r.church_id||'')===churchId&&String(r.feast||'').trim().toLowerCase()===feast)||
    fixed.find(r=>String(r.church_id||'')===churchId)||
    fixed.find(r=>String(r.feast||'').trim().toLowerCase()===feast)||null;
}
function openRuleFromEntry(){
  if(!can('edit'))return;
  const form=modal.querySelector('#editform');if(!form)return;
  const f=Object.fromEntries(new FormData(form));
  const date=String(f.date||''),churchId=f.church_id||null;
  const entryFeast=String(f.feast||'').trim(),service=typeLabel(f.service_type),calendarFeast=calendarMainFeast(date);
  const ruleFeast=!entryFeast||entryFeast===service?(calendarFeast||entryFeast||service):entryFeast;
  const existing=findRuleForEntry(editing,{date,church_id:churchId,service_type:f.service_type,feast:ruleFeast});
  const shared={feast:ruleFeast||'Богослужение',service_type:f.service_type,time:f.time||'09:00',church_id:churchId,
    color:String(f.color||'').trim(),wine:f.wine==null||f.wine===''?null:Number(f.wine)};
  if(existing){
    const fixed=existing.binding==='Фиксированная';
    editRule(existing.id,{...shared,...(fixed?{binding:'Фиксированная',key:date.slice(8,10)+'.'+date.slice(5,7)}:{})});
    return;
  }
  editRule(null,{...shared,binding:'Фиксированная',key:date?date.slice(8,10)+'.'+date.slice(5,7):'',
    notes:date?'Создано из записи '+shortDate(date):'',obligation:churchId?'Жёстко':'По месту'});
}
function editRule(id,preset=null){
  if(!can('edit')&&!id)return;
  const base={id:uid(),binding:'Фиксированная',key:'',feast:'',level:'Престольный',
    service_type:LITURGY,time:'09:00',color:'',wine:null,vigil:false,church_id:null,obligation:'Жёстко',notes:'',easter_offset:null,reviewed:false};
  const found=data.rules.find(x=>x.id===id);
  const r=found?{...found,...(preset||{})}:{...base,...(preset||{})};
  const ruleFieldsNotice=config.cloud&&!rulesExtrasPresent?'<div class="notice warn">Колонки <code>color</code> и <code>wine</code> в таблице <code>rules</code> ещё не созданы. Выполните <code>2026_rule_color_wine.sql</code> — пока цвет и вино правила сохраняться не будут.</div>':'';
  const ruleDateForOptions=(()=>{try{const d=ruleDate(r,year);if(d)return d;const m=/^(\d{2})\.(\d{2})$/.exec(String(r.key||''));if(m){const d2=year+'-'+m[2]+'-'+m[1],dt=new Date(d2+'T12:00:00Z');if(!Number.isNaN(dt.getTime())&&iso(dt)===d2)return d2;}}catch{}return year+'-01-01';})();
  openDialog(id?'Правило':(preset?'Новое правило из записи':'Новое правило'),ruleFieldsNotice+
    selectField('Привязка','binding',['Фиксированная','Переходящая'].map(v=>option(v,BINDING_LABELS[v]||v,r.binding)).join(''))+
    field('Дата ДД.ММ или название ключа','key',r.key,'text','required')+
    field('Праздник','feast',r.feast,'text','required')+
    field('Смещение от Пасхи для переходящих, в днях','easter_offset',r.easter_offset??'','number')+
    '<label class="sortline"><input type="checkbox" name="reviewed" '+(r.reviewed?'checked':'')+'> Дата переходящего правила проверена</label>'+
    selectField('Тип службы','service_type',serviceTypeOptions(normalizeServiceType(r.service_type)).map(v=>option(v,typeLabel(v),normalizeServiceType(r.service_type))).join(''))+
    searchSelectField({caption:'Храм',selected:r.church_id||'',label:r.church_id?candidateLabel(church(r.church_id)||{name:'—'}):'По месту',searchId:'rule-church-search',
      menu:'<button type="button" class="combo-option combo-clear" data-select-option data-value="" data-label="По месту" data-search="по месту" role="option"><span class="combo-option-name">По месту</span><small>Не привязывать к храму</small></button>'+
        data.churches.filter(c=>churchState(c)!=='closed').map(c=>{const name=candidateLabel(c),search=(c.name+' '+(c.address||'')+' '+(c.notes||'')).toLowerCase();return '<button type="button" class="combo-option" data-select-option data-value="'+esc(c.id)+'" data-label="'+esc(name)+'" data-search="'+esc(search)+'" role="option">'+churchOptionInner(c,ruleDateForOptions,editing?.id||null)+'</button>';}).join('')})+
    selectField('Обязательность','obligation',['Жёстко','На выбор','По месту'].map(v=>option(v,OBLIGATION_LABELS[v]||v,r.obligation)).join(''))+
    field('Время','time',r.time,'time','required')+
    field('Цвет облачения','color',r.color||'','text','data-color-open maxlength="5" autocomplete="off" placeholder="БЗ или Белозолотое" aria-haspopup="listbox" aria-expanded="false"')+
    field('Кол-во вина','wine',r.wine??'','number','min="0" max="10" step="1" placeholder="по умолчанию"')+
    '<label class="sortline"><input type="checkbox" name="vigil" '+(r.vigil?'checked':'')+'> Всенощная накануне</label>'+
    (r.notes?'<p class="muted">'+esc(r.notes)+'</p>':''));
  initSearchSelect(modal.querySelector('.search-select'));
  let lastRuleType=normalizeServiceType(r.service_type),ruleTimeTouched=false;
  modal.querySelector('[name="service_type"]').onchange=()=>{
    const nextType=normalizeServiceType(modal.querySelector('[name="service_type"]').value);
    const timeField=modal.querySelector('[name="time"]');
    if(timeField&&!ruleTimeTouched&&(!timeField.value||timeField.value===defaultTimeForService(lastRuleType)))timeField.value=defaultTimeForService(nextType);
    lastRuleType=nextType;
  };
  modal.querySelector('[name="time"]').oninput=()=>{ruleTimeTouched=true;};
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target)),next=clone();
    const updated={...r,...f,church_id:f.church_id||null,color:String(f.color||'').trim(),wine:f.wine==null||f.wine===''?null:Number(f.wine),vigil:!!f.vigil,reviewed:!!f.reviewed,easter_offset:f.easter_offset==null||f.easter_offset===''?null:Number(f.easter_offset)};
    if(updated.binding==='Переходящая'&&updated.reviewed&&updated.easter_offset===null){error('Укажите смещение от Пасхи.');return;}
    if(id)next.rules=next.rules.map(x=>x.id===id?updated:x);else next.rules.push(updated);
    try{await commit(next);modal.close();toast('Правило сохранено');}catch(e){error(e);}
  };
  if(id&&can('edit')){
    const foot=modal.querySelector('.dialogfoot');
    const del=document.createElement('button');del.type='button';del.className='secondary dangerbtn';del.dataset.ruleDelete=id;del.textContent='Удалить';
    foot.prepend(del);
  }
  if(!can('edit'))lockDialog();
}
async function deleteRule(id){
  if(!can('edit'))return;
  const r=data.rules.find(x=>x.id===id);if(!r)return;
  const blocked=ruleDeleteUsages(id);
  if(blocked.length){showDeleteBlocked('Правило «'+(r.feast||r.key||'')+'» используется',blocked);return;}
  if(!confirm('Удалить правило «'+(r.feast||r.key||'')+'»? Это действие необратимо.'))return;
  const next=clone();next.rules=next.rules.filter(x=>x.id!==id);
  try{await commit(next);if(modal.open)modal.close();toast('Правило удалено');}catch(e){error(e);}
}

function comboSections(entry,q,showAll){
  const match=c=>!q||(c.name+' '+(c.address||'')+' '+(c.notes||'')).toLowerCase().includes(q);
  const candidates=(entry.candidates||[]).map(church).filter(Boolean).filter(c=>churchState(c)!=='closed');
  const candidateMatches=candidates.filter(match);
  const all=data.churches.filter(c=>churchState(c)!=='closed').filter(match);
  const optionFor=c=>comboOption(c,entry,entry.church_id);
  const section=(title,list)=>'<div class="combo-section">'+title+'</div>'+(list.length?list.map(optionFor).join(''):'<div class="combo-none">Нет храмов</div>');
  let listHtml='';
  if(!showAll&&candidateMatches.length&&!q){
    listHtml=section('Кандидаты',candidateMatches);
  }else{
    if(candidateMatches.length)listHtml+=section('Кандидаты',candidateMatches);
    const rest=all.filter(c=>!candidateMatches.some(x=>x.id===c.id));
    listHtml+=section('Все храмы',rest);
    if(!candidateMatches.length&&!rest.length)listHtml='<div class="combo-none">Ничего не найдено</div>';
  }
  return listHtml;
}
function comboOption(c,entry,currentId){
  const date=entry.date,s=statsFor(c,date),exhausted=quotaExhausted(c,s.count);
  return '<button type="button" class="combo-option'+(exhausted?' exhausted':'')+(c.id===currentId?' selected':'')+'" data-combo-pick="'+esc(c.id)+'" role="option">'+
    churchOptionInner(c,date,entry.id)+'</button>';
}
function renderChurchCombo(){
  if(!churchCombo)return;
  const entry=data.entries.find(e=>e.id===churchCombo.entryId),list=document.querySelector('#churchcombo-list'),foot=document.querySelector('#churchcombo-foot');
  if(!entry||!list)return;
  const q=(churchCombo.query||'').trim().toLowerCase();
  const candidates=(entry.candidates||[]).map(church).filter(Boolean);
  const showAll=churchCombo.all||!!q||!candidates.length;
  list.innerHTML='<button type="button" class="combo-option combo-clear'+(entry.church_id?'':' selected')+'" data-combo-pick="" role="option"><span class="combo-option-name">Не назначен</span><small>Снять назначение</small></button>'+
    comboSections(entry,q,showAll);
  if(!churchCombo)return;
  let footHtml='';
  if(!showAll)footHtml+='<button type="button" class="combo-link" data-combo-all>Все храмы →</button>';
  footHtml+='<button type="button" class="combo-link" data-combo-manage="'+esc(entry.id)+'">Управление кандидатами…</button>';
  foot.innerHTML=footHtml;
}
function openChurchCombo(id,anchor){
  if(!scheduleEditing())return;
  closeColorCombo();
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  churchCombo={entryId:id,query:'',all:false};
  const panel=document.querySelector('#churchcombo');
  panel.innerHTML='<div class="combo-search"><input id="churchcombo-search" type="search" placeholder="Поиск храма..." autocomplete="off" aria-label="Поиск храма"><button type="button" class="combo-close" data-combo-close aria-label="Закрыть">×</button></div><div class="combo-list" id="churchcombo-list" role="listbox"></div><div class="combo-foot" id="churchcombo-foot"></div>';
  panel.hidden=false;
  const rect=anchor.getBoundingClientRect();
  const width=Math.min(470,window.innerWidth-24);
  panel.style.width=width+'px';
  panel.style.left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12))+'px';
  panel.style.top='0px';
  renderChurchCombo();
  const h=panel.offsetHeight;
  const below=rect.bottom+6,top=below+h>window.innerHeight-12?Math.max(12,rect.top-h-6):below;
  panel.style.top=top+'px';
  anchor.setAttribute('aria-expanded','true');
  churchComboAnchor=anchor;
  panel.querySelector('#churchcombo-search')?.focus();
}
function closeChurchCombo(){
  if(churchComboAnchor)churchComboAnchor.setAttribute('aria-expanded','false');
  churchCombo=null;churchComboAnchor=null;
  const panel=document.querySelector('#churchcombo');
  if(panel){panel.hidden=true;panel.innerHTML='';}
}
async function pickComboChurch(churchId){
  if(!churchCombo)return;
  const entryId=churchCombo.entryId,entry=data.entries.find(e=>e.id===entryId);
  closeChurchCombo();
  if(!entry||(entry.church_id||null)===(churchId||null))return;
  await saveInlineEntry(entryId,{church_id:churchId||null},'Храм обновлён');
}
function openQuickType(date){
  if(!scheduleEditing())return;
  const types=quickAddTypes();
  const body=types.length?'<div class="quicktypes">'+types.map(t=>'<button type="button" class="quicktype addbutton" data-quick-type="'+esc(t)+'" data-quick-type-date="'+esc(date)+'">'+esc(typeLabel(t))+'</button>').join('')+'</div>':'<p class="muted">Быстрые типы не выбраны. Закройте окно и добавьте запись через «+ Запись» или попросите администратора настроить список.</p>';
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Новая запись</h2><p class="confirmtitle">'+esc(shortDate(date))+' · выберите тип</p>'+body+
    '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Отменить</button></div></div>';
  confirmDialog.showModal();
}
function nthWeekdayDate(y,m,weekday,nth){
  let seen=0;
  for(let day=1;day<=daysOfMonth(y,m);day++){
    const date=y+'-'+String(m).padStart(2,'0')+'-'+String(day).padStart(2,'0');
    if(new Date(date+'T12:00:00Z').getUTCDay()!==weekday)continue;
    if(seen===nth)return date;
    seen++;
  }
  return null;
}
function mapPreviousEntryDate(source){
  const rule=source.rule_id?data.rules.find(r=>r.id===source.rule_id):null;
  let date=null;
  if(rule){
    date=ruleDate(rule,year);
    if(!date)return null;
  }else if(source.source==='generated-sunday'){
    const d=new Date(source.date+'T12:00:00Z');
    date=nthWeekdayDate(year,month,d.getUTCDay(),Math.floor((d.getUTCDate()-1)/7));
  }else{
    const same=year+source.date.slice(4),d=new Date(same+'T12:00:00Z');
    if(!Number.isNaN(d.getTime())&&iso(d)===same)date=same;
  }
  return date&&date.startsWith(monthPrefix())?date:null;
}
function copyDedupKey(e){
  const base=[e.date,e.time,normalizeServiceType(e.service_type),e.church_id||''].join('|');
  return isEventType(e.service_type)?base+'|'+(e.feast||''):base;
}
function buildPreviousYearCopy(){
  const sourceYear=year-1,sourcePrefix=sourceYear+'-'+String(month).padStart(2,'0');
  const source=data.entries.filter(e=>e.date.startsWith(sourcePrefix)&&e.status!=='cancelled');
  if(!source.length)return {sourceYear,entries:[],skipped:0};
  const existingKeys=new Set(rowsForMonth().filter(e=>e.status!=='cancelled').map(copyDedupKey));
  const usedIds=new Set(data.entries.map(e=>e.id));
  const planned=[],idMap=new Map();
  let skipped=0;
  for(const s of source){
    const date=mapPreviousEntryDate(s);
    if(!date){skipped++;continue;}
    const entry={id:'copy:'+year+':'+s.id,date,time:s.time,church_id:s.church_id,service_type:s.service_type,
      color:s.color||'',wine:Number.isInteger(s.wine)?s.wine:(s.church_id?wineFor(church(s.church_id)):1),
      reading:s.reading||'',notes:s.notes||'',status:s.status==='choice'?'choice':'draft',feast:s.feast||'',
      candidates:[...(s.candidates||[])],source:'copy-previous',rule_id:s.rule_id||null,parent_id:null,
      characteristics:[...(s.characteristics||[])]};
    const key=copyDedupKey(entry);
    if(usedIds.has(entry.id)||existingKeys.has(key)){skipped++;continue;}
    existingKeys.add(key);usedIds.add(entry.id);idMap.set(s.id,entry.id);planned.push({entry,parentSource:s.parent_id});
  }
  for(const {entry,parentSource} of planned){
    if(parentSource&&idMap.has(parentSource))entry.parent_id=idMap.get(parentSource);
  }
  return {sourceYear,entries:planned.map(x=>x.entry),skipped};
}
function openGenerateDialog(){
  if(!can('generate')||!scheduleEditing())return;
  const prefix=monthPrefix();
  const existing=rowsForMonth();
  const addFresh=monthSuggestions(data.entries,true);
  const copyPlan=buildPreviousYearCopy();
  if(!existing.length&&!addFresh.length&&!copyPlan.entries.length)return toast('Новых строк для месяца нет.');
  if(!existing.length){
    confirmDialog.innerHTML='<div class="confirmbox"><h2>Сформировать месяц</h2>'+
      '<p class="confirmtitle">'+esc(monthNames[month-1])+' '+year+'</p>'+
      '<p class="muted">Можно сформировать месяц по правилам или перенести службы из '+copyPlan.sourceYear+' года.</p>'+
      '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Отмена</button>'+
      '<button type="button" class="secondary" data-generate-add '+(addFresh.length?'':'disabled')+'>По правилам ('+addFresh.length+')</button>'+
      (copyPlan.entries.length?'<button type="button" class="secondary" data-copy-previous>По прошлому году ('+copyPlan.entries.length+')</button>':'')+
      '</div></div>';
    confirmDialog.showModal();
    return;
  }
  const replaceEntries=data.entries.filter(e=>!e.date.startsWith(prefix));
  const replaceFresh=monthSuggestions(replaceEntries,true);
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Сформировать месяц</h2>'+
    '<p class="confirmtitle">В месяце уже '+existing.length+' записей</p>'+
    '<p class="muted">Добавить только недостающие строки или перезаполнить месяц с нуля?</p>'+
    '<p class="muted"><b>Перезаполнение удалит все записи месяца</b>, включая события и ручные правки, и создаст их заново по правилам. Действие нельзя отменить.</p>'+
    '<p class="muted">«По прошлому году» добавит службы из '+copyPlan.sourceYear+' года: правила — по текущим датам, ручные — по числу месяца. Существующие строки не дублируются, новые будут черновиками.</p>'+
    '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Отмена</button>'+
    '<button type="button" class="secondary" data-generate-add '+(addFresh.length?'':'disabled')+'>Добавить недостающие ('+addFresh.length+')</button>'+
    (copyPlan.entries.length?'<button type="button" class="secondary" data-copy-previous>По прошлому году ('+copyPlan.entries.length+')</button>':'')+
    '<button type="button" class="primary dangerbtn" data-generate-replace '+(replaceFresh.length?'':'disabled')+'>Перезаполнить с нуля ('+replaceFresh.length+')</button></div></div>';
  confirmDialog.showModal();
}
async function copyPreviousMonth(){
  if(!can('generate')||!scheduleEditing())return;
  const plan=buildPreviousYearCopy();
  if(!plan.entries.length)return toast('Для переноса из '+plan.sourceYear+' года нет подходящих строк.');
  const next=clone();next.entries.push(...plan.entries);
  hiddenSuggestions.clear();hiddenDays.clear();saveHiddenSchedule();
  await commit(next,{section:'График',action:'заполнено по прошлому году',entity_name:monthNames[month-1]+' '+year,detail:'Перенесено из '+plan.sourceYear+': '+plan.entries.length+' строк; пропущено: '+plan.skipped});
  toast('Перенесено из '+plan.sourceYear+' года строк: '+plan.entries.length);
}
async function generateMonth(replace){
  if(!can('generate')||!scheduleEditing())return;
  const prefix=monthPrefix();
  const entriesBefore=replace?data.entries.filter(e=>!e.date.startsWith(prefix)):data.entries;
  const fresh=monthSuggestions(entriesBefore,true).map(e=>({...e,wine:e.church_id?wineFor(church(e.church_id)):1}));
  if(!fresh.length)return toast('Новых строк для месяца нет.');
  const next=clone();
  if(replace)next.entries=next.entries.filter(e=>!e.date.startsWith(prefix));
  next.entries.push(...fresh);
  hiddenSuggestions.clear();hiddenDays.clear();saveHiddenSchedule();
  await commit(next,{section:'График',action:replace?'перезаполнено':'сформировано',entity_name:monthNames[month-1]+' '+year,detail:(replace?'Перезаполнено':'Добавлено')+' строк: '+fresh.length});
  toast(replace?'Месяц перезаполнен. Строк: '+fresh.length:'Добавлено строк: '+fresh.length);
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
function requestDelete(id){
  if(!can('scheduleEdit'))return;
  const e=data.entries.find(x=>x.id===id);if(!e)return;
  if(!canEditEntryDate(e.date)){error('Прошлые месяцы может изменять только администратор.');return;}
  const fast=e.status!=='confirmed';
  if(fast)deleteEntry(id,{undo:true}).catch(error);
  else openDeleteConfirm(id);
}
async function deleteEntry(id,opts={}){
  if(!can('scheduleEdit'))return;
  const target=data.entries.find(e=>e.id===id);if(!target)return;
  if(!canEditEntryDate(target.date)){error('Прошлые месяцы может изменять только администратор.');return;}
  const before=clone();
  const next=clone();
  next.entries=next.entries.filter(e=>e.id!==id);
  next.entries=next.entries.map(e=>e.parent_id===id?{...e,parent_id:null}:e);
  try{
    await commit(next);
    confirmDialog.close();
    if(modal.open)modal.close();
    editing=null;candidateIds=[];
    if(opts.undo){
      undoDeleteState={kind:'entry',entry:before.entries.find(e=>e.id===id),children:before.entries.filter(e=>e.parent_id===id).map(e=>({id:e.id,parent_id:e.parent_id}))};
      toast('Запись удалена',{id:'undo-delete',label:'Отменить'});
    }else{
      undoDeleteState=null;toast('Запись удалена');
    }
  }catch(err){error(err);}
}
function restoreHiddenScheduleRows(){
  const prefix=monthPrefix();
  try{for(const s of generatedForMonth(year,month,data.entries))hiddenSuggestions.delete(s.id);}catch{}
  for(const date of [...hiddenDays])if(date.startsWith(prefix))hiddenDays.delete(date);
  saveHiddenSchedule();
  render();
  toast('Скрытые строки возвращены');
}
async function removeNoChurchEntries(entries){
  if(!entries.length)return 0;
  const ids=new Set(entries.map(e=>e.id)),next=clone();
  next.entries=next.entries.filter(e=>!ids.has(e.id)).map(e=>ids.has(e.parent_id)?{...e,parent_id:null}:e);
  await commit(next);
  return entries.length;
}
function hideNoChurchVisuals(){
  for(const s of noChurchRuleSuggestions())hiddenSuggestions.add(s.id);
  const dates=new Set([...rowsForMonth().map(e=>e.date),...monthSuggestions().map(s=>s.date)]);
  for(const date of monthDays())if(!dates.has(date))hiddenDays.add(date);
  saveHiddenSchedule();
}
async function cleanEmptyRowsBeforeBless(){
  if(!scheduleEditing())return 0;
  const rows=rowsForMonth();
  if(!rows.length&&!noChurchRuleSuggestions().length)return 0;
  const entries=rows.filter(scheduleEntryServerEmpty);
  const removed=await removeNoChurchEntries(entries);
  hideNoChurchVisuals();
  render();
  return removed;
}
async function deleteEmptyRows(){
  if(!scheduleEditing())return;
  const entries=rowsForMonth().filter(scheduleEntryWithoutChurch);
  const suggestions=noChurchRuleSuggestions();
  if(!entries.length&&!suggestions.length){toast('Пустых служебных строк без храма нет');return;}
  const days=visibleEmptyDays();
  const label=monthNames[month-1]+' '+year;
  let message='Убрать пустые строки за '+label+'?';
  if(entries.length)message+=' Служебных записей без храма: '+entries.length+' — будут удалены.';
  if(suggestions.length||days.length)message+=' Подсказки без храма: '+suggestions.length+', пустых дней: '+days.length+' — будут скрыты.';
  message+=' Удалённые записи восстановить нельзя; скрытые строки можно вернуть кнопкой «Показать скрытые».';
  if(!confirm(message))return;
  try{
    const removed=await removeNoChurchEntries(entries);
    hideNoChurchVisuals();
    render();
    toast(removed?'Удалено записей без храма: '+removed+'. Пустые строки убраны':'Пустые строки скрыты');
  }catch(err){error(err);}
}
function openHideConfirm(kind,id){
  const what=kind==='day'?'свободный день':'подсказку правила';
  confirmDialog.innerHTML='<div class="confirmbox"><h2>Скрыть строку?</h2>'+
    '<p class="confirmtitle">Уверены, что хотите скрыть '+what+'?</p>'+
    '<p class="muted">Строка исчезнет из таблицы месяца. Её можно вернуть кнопкой «Отменить» внизу.</p>'+
    '<div class="confirmfoot"><button type="button" class="secondary" data-close-confirm>Отмена</button>'+
    '<button type="button" class="primary dangerbtn" data-confirm-hide="'+esc(kind)+'" data-hide-id="'+esc(id)+'">Скрыть</button></div></div>';
  confirmDialog.showModal();
}
function hideSuggestion(id){
  if(!scheduleEditing())return;
  hiddenSuggestions.add(id);
  saveHiddenSchedule();
  updateScheduleBody();
  undoDeleteState={kind:'suggestion',id};
  toast('Подсказка скрыта',{id:'undo-delete',label:'Отменить'});
}
function hideEmptyDay(date){
  if(!scheduleEditing())return;
  hiddenDays.add(date);
  saveHiddenSchedule();
  updateScheduleBody();
  undoDeleteState={kind:'day',id:date};
  toast('Свободный день скрыт',{id:'undo-delete',label:'Отменить'});
}
async function undoDelete(){
  if(!scheduleEditing())return;
  if(!undoDeleteState)return;
  const state=undoDeleteState;undoDeleteState=null;
  if(state.kind==='suggestion'){
    hiddenSuggestions.delete(state.id);saveHiddenSchedule();updateScheduleBody();toast('Подсказка возвращена');return;
  }
  if(state.kind==='day'){
    hiddenDays.delete(state.id);saveHiddenSchedule();updateScheduleBody();toast('Свободный день возвращён');return;
  }
  const next=clone();
  if(state.entry&&!next.entries.some(e=>e.id===state.entry.id))next.entries.push(state.entry);
  const childMap=new Map(state.children.map(c=>[c.id,c.parent_id]));
  next.entries=next.entries.map(e=>childMap.has(e.id)?{...e,parent_id:childMap.get(e.id)}:e);
  try{await commit(next);toast('Удаление отменено');}catch(err){error(err);}
}

let inlineSaveQueue=Promise.resolve();
function saveInlineEntry(id,patch,message){
  const run=async()=>{
    if(!scheduleEditing())return;
    const entry=data.entries.find(e=>e.id===id);
    if(!entry)return;
    const next=clone(),idx=next.entries.findIndex(e=>e.id===id);
    if(idx<0)return;
    const updated={...entry,...patch};
    next.entries[idx]=updated;
    if(patch.status)next.entries=syncChildren(next.entries,updated);
    try{await commit(next);toast(message);}catch(err){error(err);render();}
  };
  inlineSaveQueue=inlineSaveQueue.then(run,run);
  return inlineSaveQueue;
}
async function setInlineServiceType(id,value){
  if(!scheduleEditing())return;
  const entry=data.entries.find(e=>e.id===id);if(!entry)return;
  const type=normalizeServiceType(value);
  if(!type||type===normalizeServiceType(entry.service_type))return;
  if(entry.status==='confirmed'&&!entry.church_id&&!isEventType(type)){error('Для подтверждения выберите храм.');render();return;}
  await saveInlineEntry(id,{service_type:type},'Тип службы обновлён');
}
const readingSaveTimers=new Map();
async function saveInlineReading(id,value){
  if(!scheduleEditing())return;
  const timer=readingSaveTimers.get(id);if(timer){clearTimeout(timer);readingSaveTimers.delete(id);}
  const entry=data.entries.find(e=>e.id===id);if(!entry)return;
  const reading=String(value??'').trim();
  if(reading===String(entry.reading??'').trim())return;
  await saveInlineEntry(id,{reading},'Чтения обновлены');
}
async function setInlineStatus(id,value){
  if(!scheduleEditing())return;
  const entry=data.entries.find(e=>e.id===id);
  if(!entry||!STATUSES[value])return;
  if(value==='confirmed'&&!entry.church_id&&!isEventType(entry.service_type)){error('Для подтверждения выберите храм.');render();return;}
  if(value===entry.status)return;
  await saveInlineEntry(id,{status:value},'Статус обновлён');
}
async function saveInlineColor(id,value){
  if(!scheduleEditing())return;
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  const color=String(value??'').slice(0,5).trim();
  if(color===String(entry.color??''))return;
  await saveInlineEntry(id,{color},'Цвет обновлён');
}
async function saveInlineWine(id,value){
  if(!scheduleEditing())return;
  const entry=data.entries.find(e=>e.id===id);
  if(!entry)return;
  const n=Math.max(0,Math.min(10,Math.round(Number(value)||0)));
  if(Number(entry.wine)===n)return;
  await saveInlineEntry(id,{wine:n},'Вино обновлено');
}
async function stepInlineWine(id,delta){
  if(!scheduleEditing())return;
  const entry=data.entries.find(e=>e.id===id);if(!entry)return;
  const n=Math.max(0,Math.min(10,Math.round(Number(entry.wine)||0)+Number(delta)));
  if(n===Number(entry.wine))return;
  await saveInlineEntry(id,{wine:n},'Вино обновлено');
}

// ---------- Actions ----------
function csvCell(value){return '"'+String(value??'').replace(/"/g,'""')+'"';}
function exportCsv(){
  const rows=rowsForMonth();
  const header=['ID','Дата','Время','День недели','Храм','Адрес','Тип службы','Характеристики','Праздник','Статус','Цвет облачения','Вино','Чтение','Примечание','Кандидаты','Источник','ID правила','Родительская запись'];
  const lines=[header,...rows.map(e=>{const c=church(e.church_id);return [e.id,e.date,e.time,weekday(e.date),c?.name||'',c?.address||'',typeLabel(e.service_type),(e.characteristics||[]).join(', '),e.feast,STATUSES[e.status]||e.status,e.color,e.wine,readingFor(e),e.notes,(e.candidates||[]).join(', '),e.source,e.rule_id||'',e.parent_id||'']})];
  const csv='\uFEFF'+lines.map(line=>line.map(csvCell).join(';')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download='график-'+monthPrefix()+'.csv';document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);toast('CSV сохранён: все поля и статусы');
}
let pngExporting=false;
async function exportPrintImage(){
  if(pngExporting)return;
  const node=document.querySelector('.printarea');if(!node)return;
  pngExporting=true;toast('Готовим картинку…');
  try{
    node.classList.add('png-mode');
    const canvas=await html2canvas(node,{backgroundColor:'#fff',scale:2,useCORS:true,logging:false,windowWidth:node.scrollWidth,width:node.scrollWidth,height:node.scrollHeight});
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('Не удалось собрать PNG.');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download='график-богослужений-'+monthPrefix()+'.png';document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    toast('Картинка сохранена: «'+monthNames[month-1]+' '+year+'»');
  }catch(e){error('Не удалось сохранить картинку: '+(e?.message||e));}
  finally{node.classList.remove('png-mode');pngExporting=false;}
}
let wordExporting=false;
function wordParagraph(text,opts={}){
  return new Paragraph({spacing:{after:opts.after??20},children:[new TextRun({text:String(text??''),size:opts.size??18,bold:!!opts.bold,color:opts.color||'000000'})]});
}
function wordCell(children,width,opts={}){
  return new TableCell({width:{size:width,type:WidthType.DXA},shading:opts.shading?{fill:opts.shading}:undefined,margins:{top:70,bottom:70,left:90,right:90},verticalAlign:VerticalAlign.TOP,children:children.length?children:[wordParagraph('')]});
}
function calendarWordText(date){
  const ref=calendarRefs.get(date);if(!ref)return '';
  const title=ref.title?calendarPlain(ref.title):'';
  return [title,ref.readings].filter(Boolean).join('\n');
}
function buildWordDocument(rows,crest){
  const calendar=printCalendar;
  const cols=calendar?[1300,1700,3300,4700,3400]:[1500,2100,4200,5900];
  const head=['Дата','Служба','Храм и адрес','Примечания'].concat(calendar?['Календарь']:[]);
  const headerRow=new TableRow({tableHeader:true,children:head.map((title,i)=>wordCell([wordParagraph(title,{size:17,bold:true,color:'1B4B8F'})],cols[i],{shading:'E9F2FF'}))});
  const bodyRows=rows.map(e=>{
    const c=church(e.church_id),event=isEventType(e.service_type);
    const chars=(Array.isArray(e.characteristics)?e.characteristics:[]).filter(Boolean);
    const dateCell=[wordParagraph(shortDate(e.date),{size:18,bold:true}),wordParagraph(weekday(e.date),{size:15}),wordParagraph(e.time,{size:17,bold:true})];
    const serviceCell=[wordParagraph(typeLabel(e.service_type),{size:17,bold:true}),...(e.feast?[wordParagraph(e.feast,{size:15})]:[]),...(chars.length?[wordParagraph(chars.join(' · '),{size:14,color:'6C8099'})]:[])];
    const churchCell=[wordParagraph(c?.name||(event?'—':'Не назначен'),{size:16}),...(c?.address?[wordParagraph(c.address,{size:14,color:'6C8099'})]:[])];
    const reading=readingFor(e),meta=[];
    if(!event&&e.color)meta.push('Цвет облачения: '+colorDisplayName(e.color));
    if(!event&&Number(e.wine)>0)meta.push('Кол-во вина: '+e.wine);
    const notesCell=[...(reading?[wordParagraph(reading,{size:15})]:[]),...(meta.length?[wordParagraph(meta.join(' · '),{size:14,color:'34506F'})]:[])];
    const cells=[wordCell(dateCell,cols[0]),wordCell(serviceCell,cols[1]),wordCell(churchCell,cols[2]),wordCell(notesCell.length?notesCell:[wordParagraph('—')],cols[3])];
    if(calendar)cells.push(wordCell([wordParagraph(calendarWordText(e.date)||'—',{size:13})],cols[4]));
    return new TableRow({cantSplit:true,children:cells});
  });
  const table=new Table({width:{size:100,type:WidthType.PERCENTAGE},columnWidths:cols,borders:{top:{style:BorderStyle.SINGLE,size:4,color:'AAB8C8'},bottom:{style:BorderStyle.SINGLE,size:4,color:'AAB8C8'},left:{style:BorderStyle.SINGLE,size:4,color:'AAB8C8'},right:{style:BorderStyle.SINGLE,size:4,color:'AAB8C8'},insideHorizontal:{style:BorderStyle.SINGLE,size:4,color:'D5DEE9'},insideVertical:{style:BorderStyle.SINGLE,size:4,color:'D5DEE9'}},rows:[headerRow,...bodyRows]});
  return new Document({
    styles:{default:{document:{run:{font:'Arial',size:18}}}},
    sections:[{properties:{page:{size:{width:16838,height:11906,orientation:PageOrientation.LANDSCAPE},margin:{top:720,right:720,bottom:720,left:720}}},children:[
      new Paragraph({spacing:{after:40},children:[new ImageRun({type:'png',data:crest,transformation:{width:52,height:52}})]}),
      new Paragraph({spacing:{after:40},children:[new TextRun({text:'ЗАПОРОЖСКАЯ ЕПАРХИЯ',size:18,bold:true,color:'1B4B8F'})]}),
      new Paragraph({spacing:{after:140},children:[new TextRun({text:'ГРАФИК БОГОСЛУЖЕНИЙ: '+monthNames[month-1].toUpperCase()+' - '+year,size:30,bold:true})]}),
      table
    ]}]
  });
}
async function exportWord(){
  if(wordExporting)return;
  wordExporting=true;toast('Готовим Word…');
  try{
    const rows=rowsForMonth().filter(e=>e.status==='confirmed');
    const response=await fetch('./assets/gerb-192.png');
    if(!response.ok)throw Error('Не удалось загрузить герб.');
    const crest=await response.arrayBuffer();
    const blob=await Packer.toBlob(buildWordDocument(rows,crest));
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='график-богослужений-'+monthPrefix()+'.docx';document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    toast('Word-файл сохранён: «'+monthNames[month-1]+' '+year+'»');
  }catch(e){error('Не удалось сохранить Word: '+(e?.message||e));}
  finally{wordExporting=false;}
}
async function doAction(action){
  if(['new-church','new-rule','new-catalog-service','new-catalog-event','new-catalog-characteristic','new-district','new-church-kind','generate','archive'].includes(action)&&!can('edit'))return;
  if(action==='new'&&!scheduleEditing())return;
  if(action==='delete-empty'&&!scheduleEditing())return;
  if(action==='generate'&&(!can('generate')||!scheduleEditing()))return;
  if(action==='archive'&&!scheduleEditing())return;
  if(['quota-snapshot','quota-by-previous','quota-by-category','quota-restore','backup'].includes(action)&&currentRole()!=='admin')return;

  if(!can('calendar')&&['calendar-import','calendar-refresh'].includes(action))return;
  if(action==='bless'&&!can('bless'))return;
  if(action==='stats-reset'){statsYear=year;statsMonth=0;statsView='all';statsSort='name-asc';statsDistrict='all';statsChurch='all';statsDataMode='confirmed';statsWineView='church';statsWineSort='bottles-desc';statsColorSort='count-desc';statsWineShowAll=false;render();return;}
  if(action==='stats-wine-all'){statsWineShowAll=!statsWineShowAll;render();return;}
  if(action==='stats-open-schedule'){year=statsYear;if(statsMonth)month=statsMonth;page='schedule';render();return;}
  if(action==='stats-open-colors'){page='catalog';render();return;}
  if(!can('history')&&action==='audit-refresh')return;
  if(action==='clear-audit'&&currentRole()!=='admin')return;
  if(!can('settings')&&action==='check-access')return;
  if(action==='reload')return location.reload();
  if(action==='new')return editEntry();
  if(action==='delete-empty')return deleteEmptyRows();
  if(action==='show-hidden')return restoreHiddenScheduleRows();
  if(action==='new-church')return editChurch();
  if(action==='new-rule')return editRule();
  if(action==='new-catalog-service')return editCatalog(null,'service');
  if(action==='new-catalog-event')return editCatalog(null,'event');
  if(action==='new-catalog-characteristic')return editCatalog(null,'characteristic');
  if(action==='new-color')return editColor();
  if(action==='new-district')return editChurchDictionary('district');
  if(action==='new-church-kind')return editChurchDictionary('kind');
  if(action==='print')return window.print();
  if(action==='print-stats')return window.print();
  if(action==='bless')return openBlessDialog();
  if(action==='export-csv')return exportCsv();
  if(action==='export-png')return exportPrintImage();
  if(action==='export-word')return exportWord();
  if(action==='signout')return signOut();
  if(action==='check-access')return checkAccess();
  if(action==='audit-refresh'){await loadAudit();render();return;}
  if(action==='clear-audit')return clearAuditLog();
  if(action==='calendar-import')return openCalendarImport();
  if(action==='calendar-refresh')return refreshCalendarMonth();
  if(action==='generate')return openGenerateDialog();
  if(action==='quota-snapshot')return saveQuotaSnapshotAction();
  if(action==='quota-by-previous')return applyPreviousYearQuotas();
  if(action==='quota-by-category')return applyCategoryQuotas();
  if(action==='quota-restore')return restoreQuotaSnapshot();
  if(action==='backup')return exportBackup();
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
document.addEventListener('focusin',ev=>{
  const target=ev.target.closest?.('[data-color-open]');
  if(target)openColorCombo(target);
});
document.addEventListener('click',ev=>{
  const colorPick=ev.target.closest?.('[data-color-pick]');
  if(colorPick){pickColor(colorPick.dataset.colorPick);return;}
  const colorOpen=ev.target.closest?.('[data-color-open]');
  if(colorOpen){if(!colorCombo||colorCombo.input!==colorOpen)openColorCombo(colorOpen);return;}
  const ghost=ev.target.closest?.('tr.rule-ghost[data-rule-edit]');
  if(ghost&&!ev.target.closest('button,input,select,a,.calendar-daycell')){
    const s=monthSuggestions().find(x=>x.id===ghost.dataset.ruleEdit);
    if(s)return editEntry(null,s);
  }
  const b=ev.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-close'))return modal.close();
  if(b.hasAttribute('data-close-confirm'))return confirmDialog.close();
  if(b.dataset.statsTab){statsTab=b.dataset.statsTab;render();return;}
  if(b.dataset.statsMode){if(['confirmed','planned','all'].includes(b.dataset.statsMode)){statsDataMode=b.dataset.statsMode;statsWineShowAll=false;render();}return;}
  if(b.hasAttribute('data-sidebar-toggle')){sidebarCollapsed=!sidebarCollapsed;try{localStorage.setItem('liturgy-sidebar-collapsed',sidebarCollapsed?'1':'0');}catch{}render();return;}
  if(b.hasAttribute('data-sidebar-backdrop')){sidebarCollapsed=true;render();return;}
  if(b.dataset.openInvalidated){const parts=b.dataset.openInvalidated.split('-'),y=Number(parts[0]),m=Number(parts[1]);if(y>=1900&&m>=1&&m<=12){year=y;month=m;page='schedule';render();}return;}
  if(b.dataset.nav){page=b.dataset.nav;search='';if(window.matchMedia('(max-width:1400px)').matches)sidebarCollapsed=true;if(page==='audit'&&config.cloud&&mode==='supabase'){loadAudit().then(render);return;}render();return;}
  if(b.dataset.auditPage){
    auditPageNo=Math.max(1,Number(b.dataset.auditPage)||1);
    const list=document.querySelector('#audit-list');if(list)list.innerHTML=auditList();
    return;
  }
  if(b.hasAttribute('data-toast-action')){if(b.dataset.toastAction==='undo-delete')undoDelete().catch(error);return;}
  if(b.dataset.clearBlessing)return clearBlessing(b.dataset.clearBlessing).catch(error);
  if(b.hasAttribute('data-clear-all-invalidated'))return clearAllInvalidatedBlessings().catch(error);
  if(b.hasAttribute('data-save-quick-add'))return saveQuickAddSettings().catch(error);
  if(b.dataset.deleteEntry)return requestDelete(b.dataset.deleteEntry);
  if(b.dataset.deleteInline)return requestDelete(b.dataset.deleteInline);
  if(b.dataset.deleteGhost)return openHideConfirm('suggestion',b.dataset.deleteGhost);
  if(b.dataset.deleteDay)return openHideConfirm('day',b.dataset.deleteDay);
  if(b.dataset.confirmHide){const kind=b.dataset.confirmHide,id=b.dataset.hideId;confirmDialog.close();if(kind==='day')hideEmptyDay(id);else hideSuggestion(id);return;}
  if(b.dataset.confirmDelete){deleteEntry(b.dataset.confirmDelete).catch(error);return;}
  if(b.dataset.comboToggle){if(churchCombo?.entryId===b.dataset.comboToggle)closeChurchCombo();else openChurchCombo(b.dataset.comboToggle,b);return;}
  if(b.hasAttribute('data-combo-pick')){pickComboChurch(b.getAttribute('data-combo-pick')||null).catch(error);return;}
  if(b.hasAttribute('data-combo-all')){if(churchCombo){churchCombo.all=true;renderChurchCombo();}return;}
  if(b.dataset.comboManage){const id=b.dataset.comboManage;closeChurchCombo();return editEntry(id);}
  if(b.hasAttribute('data-combo-close')){closeChurchCombo();return;}
  if(b.hasAttribute('data-generate-add')){confirmDialog.close();generateMonth(false).catch(error);return;}
  if(b.hasAttribute('data-generate-replace')){confirmDialog.close();generateMonth(true).catch(error);return;}
  if(b.hasAttribute('data-copy-previous')){confirmDialog.close();copyPreviousMonth().catch(error);return;}
  if(b.dataset.wineStep){stepInlineWine(b.dataset.wineId,Number(b.dataset.wineStep)).catch(error);return;}
  if(b.dataset.dayAdd)return openQuickType(b.dataset.dayAdd);
  if(b.dataset.quickType){const date=b.dataset.quickTypeDate;const type=b.dataset.quickType;confirmDialog.close();return editEntry(null,{date,service_type:type});}
  if(b.dataset.quickRule){const s=monthSuggestions().find(x=>x.id===b.dataset.quickRule);if(s)editEntry(null,s);else error('Правило не найдено.');return;}
  if(b.dataset.quickDate)return editEntry(null,{date:b.dataset.quickDate});
  if(b.dataset.edit)return editEntry(b.dataset.edit);
  if(b.dataset.addRule)return openRuleFromEntry();
  if(b.dataset.church)return editChurch(b.dataset.church);
  if(b.dataset.churchDelete)return deleteChurch(b.dataset.churchDelete).catch(error);
  if(b.dataset.rule)return editRule(b.dataset.rule);
  if(b.dataset.ruleDelete)return deleteRule(b.dataset.ruleDelete).catch(error);
  if(b.dataset.catalog)return editCatalog(b.dataset.catalog);
  if(b.dataset.catalogDelete)return deleteCatalogItem(b.dataset.catalogDelete).catch(error);
  if(b.dataset.districtDelete)return deleteChurchDictionary('district',b.dataset.districtDelete).catch(error);
  if(b.dataset.kindDelete)return deleteChurchDictionary('kind',b.dataset.kindDelete).catch(error);
  if(b.dataset.district)return editChurchDictionary('district',b.dataset.district);
  if(b.dataset.kind)return editChurchDictionary('kind',b.dataset.kind);
  if(b.dataset.quotaCategory)return editQuotaCategory(b.dataset.quotaCategory);
  if(b.dataset.colorCatalog)return editColor(b.dataset.colorCatalog);
  if(b.dataset.colorDelete)return deleteColorItem(b.dataset.colorDelete).catch(error);
  if(b.dataset.removeCandidate){candidateIds=candidateIds.filter(id=>id!==b.dataset.removeCandidate);drawCandidates(modal.querySelector('[name="church_id"]')?.value);return;}
  if(b.dataset.action)doAction(b.dataset.action).catch(error);
});
document.addEventListener('change',ev=>{
  if(ev.target.id==='month'){month=Number(ev.target.value);calendarMonthRequest++;calendarMonthLoading=false;calendarMonthKey='';calendarMonthLoaded=false;calendarMonthError='';calendarRefs=new Map();render();}
  if(ev.target.id==='year'){const n=Number(ev.target.value);if(n>=1900&&n<=2099){year=n;calendarMonthRequest++;calendarMonthLoading=false;calendarMonthKey='';calendarMonthLoaded=false;calendarMonthError='';calendarRefs=new Map();render();}else{ev.target.value=year;toast('Год должен быть от 1900 до 2099');}}
  if(ev.target.id==='print-calendar'){printCalendar=ev.target.checked;render();}
  if(ev.target.id==='warningdays-setting'){setWarningDays(ev.target.value);render();}
  if(ev.target.id==='state-filter'){stateFilter=ev.target.value;document.querySelector('#church-list').innerHTML=churchList();}
  if(ev.target.id==='stats-year'){statsYear=Number(ev.target.value)||year;statsWineShowAll=false;render();}
  if(ev.target.id==='stats-month'){statsMonth=Number(ev.target.value)||0;statsWineShowAll=false;render();}
  if(ev.target.id==='stats-view'){statsView=ev.target.value;render();}
  if(ev.target.id==='stats-sort'){statsSort=ev.target.value;render();}
  if(ev.target.id==='stats-wine-view'){statsWineView=ev.target.value==='district'?'district':'church';statsWineShowAll=false;render();}
  if(ev.target.id==='stats-wine-sort'){statsWineSort=ev.target.value;render();}
  if(ev.target.id==='stats-color-sort'){statsColorSort=ev.target.value;render();}
  if(ev.target.id==='stats-district'){statsDistrict=ev.target.value;statsWineShowAll=false;if(statsChurch!=='all'&&!statsChurchesForFilter().some(c=>c.id===statsChurch))statsChurch='all';render();}
  if(ev.target.id==='stats-church'){statsChurch=ev.target.value;statsWineShowAll=false;render();}
  if(ev.target.id==='audit-section'){auditSection=ev.target.value;auditPageNo=1;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.id==='audit-user'){auditUser=ev.target.value;auditPageNo=1;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.matches?.('[data-service-type]')){setInlineServiceType(ev.target.dataset.serviceType,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-status]')){setInlineStatus(ev.target.dataset.status,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-color]')){saveInlineColor(ev.target.dataset.color,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-wine]')){saveInlineWine(ev.target.dataset.wine,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-reading]')){saveInlineReading(ev.target.dataset.reading,ev.target.value).catch(error);return;}
  if(ev.target.matches?.('[data-calendar-reading]')){saveCalendarReading(ev.target.dataset.calendarReading,ev.target.value).catch(error);return;}
});
document.addEventListener('input',ev=>{
  if(ev.target.id==='search'){search=ev.target.value;document.querySelector('#church-list').innerHTML=churchList();}
  if(ev.target.id==='audit-search'){auditSearch=ev.target.value;auditPageNo=1;document.querySelector('#audit-list').innerHTML=auditList();}
  if(ev.target.id==='schedule-search'){scheduleSearch=ev.target.value;updateScheduleBody();}
  if(ev.target.id==='churchcombo-search'&&churchCombo){churchCombo.query=ev.target.value;renderChurchCombo();}
  if(ev.target.matches?.('[data-reading]')){
    const id=ev.target.dataset.reading,value=ev.target.value;
    const oldTimer=readingSaveTimers.get(id);if(oldTimer)clearTimeout(oldTimer);
    readingSaveTimers.set(id,setTimeout(()=>{readingSaveTimers.delete(id);saveInlineReading(id,value).catch(error);},700));
  }
});
document.addEventListener('click',ev=>{
  if(!churchCombo)return;
  const path=typeof ev.composedPath==='function'?ev.composedPath():[];
  const inside=path.some(node=>node?.id==='churchcombo'||(node?.hasAttribute&&node.hasAttribute('data-combo-toggle')))||ev.target.closest?.('#churchcombo')||ev.target.closest?.('[data-combo-toggle]');
  if(!inside)closeChurchCombo();
});
document.addEventListener('click',ev=>{
  if(!colorCombo)return;
  const inside=ev.target.closest?.('.colorcombo-pop')||ev.target.closest?.('[data-color-open]');
  if(!inside)closeColorCombo();
});
document.addEventListener('keydown',ev=>{
  if(ev.key==='Escape'&&churchCombo)closeChurchCombo();
  if(ev.key==='Escape'&&colorCombo)closeColorCombo();
});
modal.addEventListener('close',()=>{if(colorCombo)closeColorCombo();});
confirmDialog.addEventListener('close',()=>{if(colorCombo)closeColorCombo();});
document.addEventListener('scroll',ev=>{
  if(ev.target.matches?.('.cal-day-scroll'))syncCalScroll(ev.target);
  if(ev.target.id==='schedule-scroll')syncScheduleX();
},true);
window.addEventListener('resize',()=>syncScheduleXSoon());
let scheduleXDrag=null;
document.addEventListener('pointerdown',ev=>{
  const thumb=ev.target.closest?.('.schedule-xthumb');if(!thumb)return;
  const scroll=document.querySelector('#schedule-scroll'),rail=thumb.parentElement;if(!scroll||!rail)return;
  scheduleXDrag={thumb,scroll,startX:ev.clientX,startLeft:scroll.scrollLeft,track:rail.clientWidth,thumb:thumb.getBoundingClientRect().width,max:Math.max(0,scroll.scrollWidth-scroll.clientWidth)};
  thumb.setPointerCapture?.(ev.pointerId);ev.preventDefault();
});
document.addEventListener('pointermove',ev=>{
  if(!scheduleXDrag)return;
  const d=ev.clientX-scheduleXDrag.startX;
  const track=Math.max(1,scheduleXDrag.track-scheduleXDrag.thumb);
  const delta=track?d/track*scheduleXDrag.max:0;
  scheduleXDrag.scroll.scrollLeft=Math.max(0,Math.min(scheduleXDrag.max,scheduleXDrag.startLeft+delta));
});
document.addEventListener('pointerup',()=>{scheduleXDrag=null;});
document.addEventListener('pointercancel',()=>{scheduleXDrag=null;});
document.addEventListener('click',ev=>{
  const rail=ev.target.closest?.('.schedule-xrail');if(!rail||ev.target.closest('.schedule-xthumb'))return;
  const scroll=document.querySelector('#schedule-scroll');if(!scroll)return;
  const rect=rail.getBoundingClientRect(),ratio=Math.min(1,Math.max(0,(ev.clientX-rect.left)/Math.max(1,rect.width)));
  scroll.scrollLeft=ratio*Math.max(0,scroll.scrollWidth-scroll.clientWidth);
});
try{window.matchMedia('(max-width:1400px)').addEventListener('change',e=>{if(e.matches){sidebarCollapsed=true;render();}});}catch{}

// ---------- Render ----------
function render(){
  if(churchCombo)closeChurchCombo();
  if(colorCombo)closeColorCombo();
  if(page==='audit'&&!can('history'))page='schedule';
  if(page==='settings'&&!can('settings'))page='schedule';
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
  app.innerHTML=shell(invalidatedBlessingsBanner()+({schedule,stats:statsPage,churches:churchPage,rules:rulePage,catalog:catalogPage,audit:auditPage,print:printPage,settings}[page])());
  requestAnimationFrame(()=>{syncCalScrolls();syncScheduleX();});
}
if(config.cloud)await bootCloud();
else render();
