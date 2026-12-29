import {writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {loadEnvironment} from './env.mjs';
import {createClient} from '@supabase/supabase-js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const env=loadEnvironment(root);
const SOURCE='https://www.holytrinityorthodox.com/htc/ru/pravoslavnyi-kalendar/';
const ENDPOINT='https://www.holytrinityorthodox.com/htc/ocalendar/ru/v2calendar.php';

function arg(name,fallback=null){
  const i=process.argv.indexOf('--'+name);
  if(i<0)return fallback;
  const value=process.argv[i+1];
  return value&&!value.startsWith('--')?value:true;
}
const year=Number(arg('year',new Date().getFullYear()));
const monthArg=arg('month',null);
const month=monthArg?Number(monthArg):null;
const input=arg('input',null);
const outArg=arg('out',null);
const delay=Math.max(0,Number(arg('delay',120)));
const style=String(arg('style','julian_ru'));
const push=!!arg('push',false);
if(!Number.isInteger(year)||year<1900||year>2099){console.error('Укажите --year 2027 (1900–2099).');process.exit(1);}
if(month!==null&&(!Number.isInteger(month)||month<1||month>12)){console.error('Месяц должен быть 1–12.');process.exit(1);}

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const decode=s=>String(s||'')
  .replace(/&nbsp;/gi,' ')
  .replace(/&amp;/gi,'&')
  .replace(/&lt;/gi,'<')
  .replace(/&gt;/gi,'>')
  .replace(/&quot;/gi,'"')
  .replace(/&#0*39;/g,"'")
  .replace(/&#x0*27;/gi,"'")
  .replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
const clean=s=>decode(String(s||'').replace(/<br\s*\/?>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').replace(/\s+([.,;:!?])/g,'$1').trim();
const cleanRaw=s=>decode(String(s||'').replace(/<br\s*\/?>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ');
const isoDate=(y,m,d)=>y+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0');
const daysInMonth=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate();

function parseLifeLine(raw){
  const marker=raw.match(/<span class="typicon-([^"]+)">/i)?.[1]||'';
  const minor=/class="minortext/.test(raw);
  const source=raw.replace(/<span class="typicon-[^"]*">[\s\S]*?<\/span>/i,'');
  const parts=[];let buffer='';
  const flush=()=>{const value=cleanRaw(buffer);if(value.trim())parts.push({text:value,class:'plain'});buffer='';};
  const tokenRe=/<a\b[^>]*class="[^"]*\bcal-main\b[^"]*"[^>]*>([\s\S]*?)<\/a>|<span class="minortext[^"]*">([\s\S]*?)<\/span>|<i>([\s\S]*?)<\/i>|<[^>]+>|[^<]+/gi;
  for(const m of source.matchAll(tokenRe)){
    if(m[1]!=null){flush();parts.push({text:clean(m[1]),class:'main'});}
    else if(m[2]!=null){flush();parts.push({text:clean(m[2]),class:minor?'minor':'plain'});}
    else if(m[3]!=null){flush();parts.push({text:clean(m[3]),class:'italic'});}
    else if(m[0].startsWith('<')){/* markup only */}
    else buffer+=m[0];
  }
  flush();
  if(!minor&&parts.length){
    const first=parts[0];
    const abbr=/^\s*([А-Яа-яЁёA-Za-z]{2,15}\.)\s*/.exec(first.text||'');
    if(abbr){
      const rest=(first.text||'').slice(abbr[0].length);
      first.text=abbr[1]+' ';
      first.class=/^(Блж|Блаж)\.$/i.test(abbr[1])?'abbr-gold':'abbr';
      if(rest.trim())parts.splice(1,0,{text:' '+rest.trimStart(),class:'plain'});
    }
  }
  const plain=parts.map(p=>p.text).join('').trim();
  return {marker,minor,bold:!minor&&/^Собор\b/i.test(plain),parts};
}
function parseDay(html,date){
  const fastingMatch=html.match(/<span class="(?:headerfast|headernofast)">([\s\S]*?)<\/span>/i);
  const headingMatch=html.match(/<span class="headerheader">([\s\S]*?)(?:<br\s*\/?>|<\/span>)/i);
  const heading=clean(headingMatch?.[1]||'');
  const before=html.split(/<p class="pscriptureheader">/i)[0]||html;
  const livesPart=before.split(/<span class="normaltext">/i).slice(1).join('<span class="normaltext">')||'';
  const lines=livesPart.split(/<br\s*\/?>/i).map(parseLifeLine).filter(line=>line.parts.length);
  const title=JSON.stringify({v:1,heading,lines});
  const after=html.split(/<p class="pscriptureheader">/i)[1]||'';
  const readingsPart=after
    .replace(/<span class="scriptureheader">[\s\S]*?<\/span>/gi,'')
    .replace(/<span class="typicon-[^"]*">[\s\S]*?<\/span>/gi,'');
  const readings=readingsPart.split(/<br\s*\/?>/i).map(clean).filter(Boolean).join('; ');
  return {
    ref_date:date,
    calendar_style:style,
    title:title.slice(0,12000),
    fasting:clean(fastingMatch?.[1]||'').slice(0,500),
    readings:readings.slice(0,2000),
    source_url:SOURCE
  };
}

async function fetchDay(y,m,d){
  const url=ENDPOINT+'?month='+m+'&today='+d+'&year='+y+'&dt=1&header=1&lives=1&trp=0&scripture=1';
  let lastError;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const res=await fetch(url,{headers:{'User-Agent':'liturgy-schedule-calendar-import/1.0','Accept':'text/html'}});
      if(!res.ok)throw Error('HTTP '+res.status+' '+url);
      const buffer=await res.arrayBuffer();
      // The reference endpoint serves windows-1251 (see Content-Type).
      try{return new TextDecoder('windows-1251').decode(buffer);}catch{return new TextDecoder('utf-8').decode(buffer);}
    }catch(err){
      lastError=err;
      if(attempt<2)await sleep(500*(attempt+1));
    }
  }
  throw lastError;
}

function csvCell(value){return '"'+String(value??'').replace(/"/g,'""')+'"';}
function toCsv(rows){
  const header=['ref_date','calendar_style','title','fasting','readings','source_url'];
  return '\uFEFF'+[header,...rows.map(r=>[r.ref_date,r.calendar_style,r.title,r.fasting,r.readings,r.source_url])]
    .map(line=>line.map(csvCell).join(';')).join('\r\n');
}
function normalize(row){
  const ref=String(row.ref_date||row.date||'').trim().replace(/^(\d{2})[./](\d{2})[./](\d{4})$/,'$3-$2-$1');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(ref))throw Error('Некорректная дата: '+(row.ref_date||row.date||'пусто'));
  return {
    ref_date:ref,
    calendar_style:String(row.calendar_style||style),
    title:String(row.title||'').trim(),
    fasting:String(row.fasting||'').trim(),
    readings:String(row.readings||row.reading||'').trim(),
    source_url:String(row.source_url||SOURCE).trim(),
    imported_at:new Date().toISOString()
  };
}

async function pushRows(rows){
  const url=String(env.VITE_SUPABASE_URL||'').trim().replace(/\/+$/,'');
  const key=String(env.VITE_SUPABASE_ANON_KEY||env.VITE_SUPABASE_PUBLISHABLE_KEY||'').trim();
  const email=String(env.SUPABASE_TEST_EMAIL||'').trim();
  const password=String(env.SUPABASE_TEST_PASSWORD||'');
  if(!url||!key||!email||!password){
    throw Error('Для --push нужны VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_TEST_EMAIL, SUPABASE_TEST_PASSWORD в .env.');
  }
  const supabase=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const auth=await supabase.auth.signInWithPassword({email,password});
  if(auth.error)throw auth.error;
  for(let i=0;i<rows.length;i+=100){
    const batch=rows.slice(i,i+100);
    const {error}=await supabase.from('calendar_reference').upsert(batch,{onConflict:'ref_date,calendar_style'});
    if(error)throw error;
    console.log('  загружено '+(Math.min(rows.length,i+batch.length))+' / '+rows.length);
  }
  await supabase.auth.signOut();
}

async function main(){
  let rows;
  if(input){
    const raw=JSON.parse(readFileSync(resolve(root,input),'utf8'));
    if(!Array.isArray(raw))throw Error('JSON должен быть массивом объектов.');
    rows=raw.map(normalize);
    console.log('Прочитано из '+input+': '+rows.length+' дней');
  }else{
    const from=month||1, to=month||12;
    rows=[];
    for(let m=from;m<=to;m++){
      const count=daysInMonth(year,m);
      for(let d=1;d<=count;d++){
        const date=isoDate(year,m,d);
        const html=await fetchDay(year,m,d);
        rows.push(parseDay(html,date));
        process.stdout.write('\r'+date+' ('+rows.length+')');
        if(delay)await sleep(delay);
      }
    }
    process.stdout.write('\n');
  }
  const out=outArg||('calendar-'+(month?year+'-'+String(month).padStart(2,'0'):year)+'.json');
  const outPath=resolve(root,out);
  rows.sort((a,b)=>a.ref_date.localeCompare(b.ref_date));
  await writeFile(outPath,JSON.stringify(rows,null,2)+'\n','utf8');
  await writeFile(outPath.replace(/\.json$/i,'')+'.csv',toCsv(rows),'utf8');
  const dated=rows.map(r=>r.ref_date).sort();
  console.log('Сохранено: '+out+' и '+out.replace(/\.json$/i,'')+'.csv');
  console.log('Дней: '+rows.length+(dated.length?' · '+dated[0]+' — '+dated[dated.length-1]:''));
  if(push){
    console.log('Загрузка в Supabase...');
    await pushRows(rows);
    console.log('Готово: '+rows.length+' дней в calendar_reference.');
  }
}
main().catch(err=>{console.error('\nОШИБКА: '+(err?.message||err));process.exit(1);});
