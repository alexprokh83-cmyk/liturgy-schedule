export const STATUSES = {draft:'Черновик', choice:'На выбор', confirmed:'Подтверждено', cancelled:'Отменено'};
export const CHURCH_STATUSES = {active:'Действует', construction:'Стройка/Ремонт', closed:'Закрыт'};
export const LITURGY = 'Лит';
export const VIGIL = 'В.бд.';
export const O_EP = 'О/еп';
export const GREAT_VESPERS = 'Великая вечерня';
export const EVENT = 'Событие';
export const LEGACY_LITURGY = 'Литургия';
export const LEGACY_VIGIL = 'Всенощное бдение';
export const TYPES = [LITURGY, VIGIL, GREAT_VESPERS, EVENT, 'Молебен', 'Литургия Преждеосвященных Даров',
  'Заупокойная лития', 'Великий канон', 'Чин Торжества Православия',
  'Чин Погребения Плащаницы', 'Не указан'];
export const CHARACTERISTICS = ['Благочинные','Общегор.','Общеепарх.'];
export const DEFAULT_COLORS = [
  {code:'Б',name:'Белое',sort_order:10,active:true},
  {code:'БЗ',name:'Белозолотое',sort_order:20,active:true},
  {code:'Г',name:'Голубое',sort_order:30,active:true},
  {code:'З',name:'Зеленое',sort_order:40,active:true},
  {code:'К',name:'Красное',sort_order:50,active:true},
  {code:'С',name:'Синее',sort_order:60,active:true},
  {code:'Ф',name:'Фиолетовое',sort_order:70,active:true},
  {code:'Ч',name:'Черное',sort_order:80,active:true}
];
export const DEFAULT_DISTRICTS = [
  {name:'Андреевское',sort_order:10,active:true},
  {name:'Покровское',sort_order:20,active:true},
  {name:'Никольское',sort_order:30,active:true},
  {name:'Больничное',sort_order:40,active:true},
  {name:'Воскресенское',sort_order:50,active:true},
  {name:'Монастырское',sort_order:60,active:true},
  {name:'Вольнянское',sort_order:70,active:true},
  {name:'Новониколаевское',sort_order:80,active:true},
  {name:'ЗП Районное',sort_order:90,active:true}
];
export const DEFAULT_CHURCH_KINDS = [
  {name:'Храм',sort_order:10,active:true},
  {name:'Собор',sort_order:20,active:true},
  {name:'Монастырь',sort_order:30,active:true},
  {name:'Памятное место',sort_order:40,active:true},
  {name:'Часовня',sort_order:50,active:true},
  {name:'Тюремный храм',sort_order:60,active:true},
  {name:'Домовый храм / резиденция',sort_order:70,active:true},
  {name:'Община (без здания)',sort_order:80,active:true},
  {name:'Храм (строящийся)',sort_order:90,active:true},
  {name:'Памятный знак',sort_order:100,active:true}
];
export const DEFAULT_QUOTA_CATEGORIES = [
  {category:1,quota:15,active:true},
  {category:2,quota:10,active:true},
  {category:3,quota:3,active:true},
  {category:4,quota:1,active:true},
  {category:5,quota:0,active:true}
];
export const DEFAULT_CATALOG = [
  {id:'svc-liturgy',name:LITURGY,kind:'service',sort_order:10,active:true,default_time:'09:00',quick_add:true},
  {id:'svc-vigil',name:VIGIL,kind:'service',sort_order:20,active:true,default_time:'16:00',quick_add:true},
  {id:'svc-great-vespers',name:GREAT_VESPERS,kind:'service',sort_order:30,active:true,default_time:'16:00',quick_add:true},
  {id:'evt-event',name:EVENT,kind:'event',sort_order:40,active:true,default_time:'09:00',quick_add:true},
  {id:'svc-moleben',name:'Молебен',kind:'service',sort_order:50,active:true,default_time:'09:00'},
  {id:'svc-presanctified',name:'Литургия Преждеосвященных Даров',kind:'service',sort_order:60,active:true,default_time:'09:00'},
  {id:'svc-memorial',name:'Заупокойная лития',kind:'service',sort_order:70,active:true,default_time:'09:00'},
  {id:'svc-great-canon',name:'Великий канон',kind:'service',sort_order:80,active:true,default_time:'16:00'},
  {id:'svc-triumph',name:'Чин Торжества Православия',kind:'service',sort_order:90,active:true,default_time:'16:00'},
  {id:'svc-shroud',name:'Чин Погребения Плащаницы',kind:'service',sort_order:100,active:true,default_time:'16:00'},
  {id:'svc-unknown',name:'Не указан',kind:'service',sort_order:110,active:true,default_time:'09:00'},
  {id:'char-blagochinnye',name:'Благочинные',kind:'characteristic',sort_order:200,active:true,default_time:''},
  {id:'char-obshchegor',name:'Общегор.',kind:'characteristic',sort_order:210,active:true,default_time:''},
  {id:'char-obshcheparh',name:'Общеепарх.',kind:'characteristic',sort_order:220,active:true,default_time:''}
].map(c=>({...c,color_required:c.color_required!==false}));
export const normalizeServiceType = type => type === LEGACY_LITURGY ? LITURGY : type === LEGACY_VIGIL ? VIGIL : type;
export const LEGACY_EVENT_TYPES = ['Шахматный турнир (внебогослужебное)','Вечер колядок','День церковного певчего','Архиерейская ёлка','Общеепарх'];
export const TYPE_LABELS = {[LITURGY]:'Литургия',[VIGIL]:'Всенощное бдение',[GREAT_VESPERS]:GREAT_VESPERS,[EVENT]:'Событие'};
export const typeLabel = type => { const normalized=normalizeServiceType(type); return TYPE_LABELS[normalized]||normalized||''; };
const CATALOG_EVENT_TYPES = new Set();
export function setCatalogEventTypes(types=[]){ CATALOG_EVENT_TYPES.clear(); for(const type of types)if(type)CATALOG_EVENT_TYPES.add(type); }
export const isEventType = type => type === EVENT || LEGACY_EVENT_TYPES.includes(type) || CATALOG_EVENT_TYPES.has(type);
export const isLiturgyType = type => normalizeServiceType(type) === LITURGY || type === 'Литургия Преждеосвященных Даров';
export const isVigilType = type => normalizeServiceType(type) === VIGIL;
export const BINDING_LABELS = {'Фиксированная':'Фиксированная','Переходящая':'Переходящая'};
export const OBLIGATION_LABELS = {'Жёстко':'Жёстко','На выбор':'На выбор','По месту':'По месту'};
export const MANDATORY_OBLIGATION = 'Жёстко';
export const defaultWine = type => normalizeServiceType(type) === LITURGY || type === 'Литургия Преждеосвященных Даров' ? 1 : 0;
export const iso = d => d.toISOString().slice(0,10);
export const addDays = (s,n) => { const d = new Date(s+'T12:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return iso(d); };
export const formatDate = s => s ? new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(s+'T12:00:00Z')).replace(' г.',' года') : 'нет данных';
export const shortDate = s => s ? s.split('-').reverse().join('.') : '—';
export const daysBetween = (from,to) => Math.round((Date.parse(to+'T12:00:00Z')-Date.parse(from+'T12:00:00Z'))/86400000);
export function easter(year) {
  if(year<1900 || year>2099) throw Error('Поддерживаются годы 1900–2099');
  const a=year%4,b=year%7,c=year%19,d=(19*c+15)%30,e=(2*a+4*b-d+34)%7;
  const m=Math.floor((d+e+114)/31), day=(d+e+114)%31+1;
  return addDays(year+'-'+String(m).padStart(2,'0')+'-'+String(day).padStart(2,'0'),13);
}
export function ruleDate(rule,year) {
  if(rule.binding==='Переходящая') {
    return Number.isInteger(rule.easter_offset) ? addDays(easter(year),rule.easter_offset) : null;
  }
  const m=/^(\d{2})\.(\d{2})$/.exec(rule.key);
  if(!m) return null;
  const s=year+'-'+m[2]+'-'+m[1];
  const d=new Date(s+'T12:00:00Z');
  return !isNaN(d) && iso(d)===s ? s : null;
}
export function countsAsService(e) {
  // Записи без типа — это богослужение с незаполненным типом; не считаем только
  // явные внебогослужебные события.
  return !!e.service_type && !isEventType(e.service_type);
}
export function quotaLimit(church){
  const raw=church?.annual_quota;
  if(raw==null||raw==='')return null;
  const n=Number(raw);
  return Number.isFinite(n)?n:null;
}
export function isQuotaExhausted(church,count){const q=quotaLimit(church);return q!==null&&count>=q;}
// Квота и последняя служба: только подтверждённые службы. Черновики и «На выбор»
// на квоту не влияют, пока их не подтвердят (вручную или благословением архиерея).
export function stats(churchId, entries, year, today=iso(new Date())) {
  const eligible=entries.filter(e=>e.church_id===churchId && e.status==='confirmed' && countsAsService(e));
  return {count:eligible.filter(e=>e.date.startsWith(year+'-')).length,
    last:eligible.filter(e=>e.date<=today).map(e=>e.date).sort().at(-1)||null};
}
// Ближайшая обязательная служба для храма: правила с обязательностью
// «Жёстко» на этот храм и уже запланированные не отменённые записи.
export function upcomingMandatoryService(churchId,date,days,rules,entries,excludeId=null){
  if(!churchId||!date)return null;
  const end=addDays(date,Math.max(0,Number(days)||0));
  const firstYear=Number(date.slice(0,4)), lastYear=Number(end.slice(0,4));
  const found=[];
  for(const rule of rules){
    if(rule.obligation!==MANDATORY_OBLIGATION||rule.church_id!==churchId)continue;
    if(rule.binding==='Переходящая'&&!rule.reviewed)continue;
    for(let y=firstYear;y<=lastYear;y++){
      const d=ruleDate(rule,y);
      if(!d||d<date||d>end)continue;
      found.push({date:d,days:daysBetween(date,d),kind:'rule',feast:rule.feast||'',service_type:rule.service_type,rule_id:rule.id});
    }
  }
  for(const e of entries){
    if(e.id===excludeId||e.church_id!==churchId||e.status==='cancelled'||!countsAsService(e))continue;
    if(!e.date||e.date<date||e.date>end)continue;
    found.push({date:e.date,days:daysBetween(date,e.date),kind:'entry',feast:e.feast||'',service_type:e.service_type,id:e.id});
  }
  found.sort((a,b)=>a.date.localeCompare(b.date)||(a.kind==='rule'?-1:1));
  return found[0]||null;
}
export function generate(rules,year) {
  const groups=new Map();
  for(const r of rules) {
    if(r.binding==='Переходящая' && !r.reviewed) continue;
    const date=ruleDate(r,year);
    if(!date) continue;
    const key=[date,r.feast,normalizeServiceType(r.service_type),r.obligation].join('|');
    if(!groups.has(key)) groups.set(key,{date,rules:[]});
    groups.get(key).rules.push(r);
  }
  const result=[];
  for(const {date,rules:rs} of groups.values()) {
    const r=rs[0], candidates=[...new Set(rs.map(x=>x.church_id).filter(Boolean))];
    if(candidates.length>5) throw Error('Более пяти кандидатов в правиле «'+r.feast+'». Уточните группу в справочнике.');
    const choice=r.obligation!=='Жёстко' || candidates.length!==1;
    const id='gen:'+year+':'+rs.map(x=>x.id).sort().join('+');
    const entry={id,date,time:r.time||'09:00',church_id:choice?null:candidates[0],
      service_type:normalizeServiceType(r.service_type),color:r.color||'',wine:Number.isInteger(r.wine)?r.wine:defaultWine(r.service_type),reading:'',notes:'',
      status:choice?'choice':'draft',feast:r.feast,candidates,source:'generated',rule_id:r.id,parent_id:null};
    result.push(entry);
    entry._vigil=rs.some(x=>x.vigil);
  }
  for(const e of [...result]) {
    if(!e._vigil || e.service_type===VIGIL) continue;
    const date=addDays(e.date,-1);
    const explicit=result.some(x=>x.date===date && normalizeServiceType(x.service_type)===VIGIL &&
      (x.feast.includes(e.feast)||e.feast.includes(x.feast)));
    if(!explicit) result.push({...e,id:e.id+':vigil',date,time:'15:00',service_type:VIGIL,
      wine:0,parent_id:e.id,status:'draft',feast:e.feast+' · накануне'});
  }
  return result.map(({_vigil,...e})=>e);
}
export function syncChildren(entries,parent) {
  return entries.map(e=>e.parent_id===parent.id ? {...e,church_id:parent.church_id,
    status:parent.status==='cancelled'?'cancelled':'draft'} : e);
}
