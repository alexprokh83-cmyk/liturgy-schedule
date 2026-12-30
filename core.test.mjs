import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {easter,ruleDate,generate,stats,defaultWine,LITURGY,VIGIL,O_EP,EVENT,syncChildren,formatDate,quotaLimit,isQuotaExhausted,upcomingMandatoryService,isEventType,isLiturgyType,normalizeServiceType} from './core.mjs';
const seed=JSON.parse(readFileSync(new URL('./seed.json',import.meta.url),'utf8'));
test('seed references and archive boundary',()=>{
  const ids=new Set(seed.churches.map(c=>c.id));
  assert.equal(ids.size,74);
  assert.equal(seed.rules.length,94);
  assert.ok(seed.rules.every(r=>!r.church_id||ids.has(r.church_id)));
  assert.equal(seed.archive.filter(e=>e.date.startsWith('2027')).length,2);
});
test('calendar dates and unresolved movable rules',()=>{
  assert.equal(easter(2026),'2026-04-12');
  assert.equal(easter(2027),'2027-05-02');
  assert.equal(ruleDate({binding:'Фиксированная',key:'31.02'},2027),null);
  assert.equal(ruleDate({binding:'Переходящая',easter_offset:null},2027),null);
  assert.equal(ruleDate({binding:'Переходящая',easter_offset:49},2027),'2027-06-20');
  assert.ok(formatDate('2026-04-12').includes('2026'));
});
test('generation groups candidates and links vigils',()=>{
  const entries=generate(seed.rules,2027);
  assert.equal(new Set(entries.map(e=>e.id)).size,entries.length);
  assert.ok(entries.some(e=>e.status==='choice'&&e.candidates.length>1&&!e.church_id));
  assert.ok(entries.every(e=>e.candidates.length<=5));
  const parent=entries.find(e=>entries.some(c=>c.parent_id===e.id));
  assert.ok(parent);
  const child=entries.find(c=>c.parent_id===parent.id);
  assert.equal(child.service_type,VIGIL);
  assert.equal(child.wine,0);
  assert.equal(defaultWine(LITURGY),1);
  assert.equal(defaultWine('Молебен'),0);
  const updated=syncChildren(entries,{...parent,church_id:'CH_01',status:'confirmed'});
  assert.equal(updated.find(c=>c.id===child.id).church_id,'CH_01');
});
test('quota statistics count only confirmed services for the graph year',()=>{
  const rows=[
    {church_id:'a',date:'2025-04-12',status:'confirmed',service_type:LITURGY},
    {church_id:'a',date:'2026-04-12',status:'cancelled',service_type:LITURGY},
    {church_id:'a',date:'2027-04-12',status:'confirmed',service_type:LITURGY},
    {church_id:'a',date:'2027-04-13',status:'choice',service_type:LITURGY},
    {church_id:'a',date:'2027-04-14',status:'draft',service_type:LITURGY}
  ];
  assert.deepEqual(stats('a',rows,2026,'2026-12-28'),{count:0,last:'2025-04-12'});
  assert.deepEqual(stats('a',rows,2027,'2026-12-28'),{count:1,last:'2025-04-12'});
  assert.deepEqual(stats('b',rows,2027),{count:0,last:null});
  const withUnknown=[
    {church_id:'c',date:'2026-04-12',status:'confirmed',service_type:'Не указан'},
    {church_id:'c',date:'2026-05-31',status:'confirmed',service_type:LITURGY},
    {church_id:'c',date:'2026-06-01',status:'confirmed',service_type:'Шахматный турнир (внебогослужебное)'}
  ];
  assert.deepEqual(stats('c',withUnknown,2026,'2026-12-28'),{count:2,last:'2026-05-31'});
});

test('annual quota limits and exhausted state',()=>{
  assert.equal(quotaLimit({annual_quota:3}),3);
  assert.equal(quotaLimit({annual_quota:0}),0);
  assert.equal(quotaLimit({annual_quota:null}),null);
  assert.equal(quotaLimit({}),null);
  assert.equal(isQuotaExhausted({annual_quota:3},2),false);
  assert.equal(isQuotaExhausted({annual_quota:3},3),true);
  assert.equal(isQuotaExhausted({},9),false);
});
test('annual quota usage resets on January 1 and ignores unconfirmed entries',()=>{
  const rows=[
    {church_id:'a',date:'2026-12-31',status:'confirmed',service_type:LITURGY},
    {church_id:'a',date:'2027-01-01',status:'draft',service_type:LITURGY},
    {church_id:'a',date:'2027-01-02',status:'choice',service_type:LITURGY},
    {church_id:'a',date:'2027-01-03',status:'cancelled',service_type:LITURGY}
  ];
  const dec=stats('a',rows,2026,'2027-01-02');
  const jan=stats('a',rows,2027,'2027-01-02');
  assert.equal(dec.count,1);
  assert.equal(jan.count,0);
  assert.equal(isQuotaExhausted({annual_quota:2},jan.count),false);
  assert.equal(isQuotaExhausted({annual_quota:2},dec.count),false);
  assert.equal(isQuotaExhausted({annual_quota:3},stats('a',rows,2028,'2028-01-01').count),false);
});

test('events are not services and short type labels are normalized',()=>{
  const rows=[
    {church_id:'a',date:'2027-01-01',status:'confirmed',service_type:EVENT},
    {church_id:'a',date:'2027-01-02',status:'confirmed',service_type:LITURGY},
    {church_id:'a',date:'2027-01-03',status:'confirmed',service_type:O_EP},
    {church_id:'a',date:'2027-01-04',status:'confirmed',service_type:'Литургия'}
  ];
  assert.deepEqual(stats('a',rows,2027,'2027-01-31'),{count:3,last:'2027-01-04'});
  assert.equal(isEventType(EVENT),true);
  assert.equal(isEventType(LITURGY),false);
  assert.equal(isLiturgyType('Литургия'),true);
  assert.equal(isLiturgyType(LITURGY),true);
  assert.equal(defaultWine('Литургия'),1);
  assert.equal(defaultWine(LITURGY),1);
  assert.equal(defaultWine('Всенощное бдение'),0);
  assert.equal(normalizeServiceType('Литургия'),LITURGY);
  assert.equal(normalizeServiceType('Всенощное бдение'),VIGIL);
  const event={id:'event',church_id:'a',date:'2027-01-05',status:'confirmed',service_type:EVENT};
  assert.equal(upcomingMandatoryService('a','2027-01-01',31,[],[event]),null);
});

test('upcoming mandatory service combines hard rules and non-cancelled entries',()=>{
  const rules=[
    {id:'r1',binding:'Фиксированная',key:'25.12',obligation:'Жёстко',church_id:'a',reviewed:true,feast:'Різдво',service_type:LITURGY},
    {id:'r2',binding:'Фиксированная',key:'20.12',obligation:'На выбор',church_id:'a',reviewed:true,feast:'Вибір',service_type:LITURGY},
    {id:'r3',binding:'Переходящая',easter_offset:0,obligation:'Жёстко',church_id:'a',reviewed:false,feast:'Пасха',service_type:LITURGY},
    {id:'r4',binding:'Фиксированная',key:'23.12',obligation:'Жёстко',church_id:'b',reviewed:true,feast:'Інший храм',service_type:LITURGY}
  ];
  const entries=[
    {id:'cancelled',church_id:'a',date:'2026-12-05',status:'cancelled',service_type:LITURGY},
    {id:'planned',church_id:'a',date:'2026-12-30',status:'draft',service_type:LITURGY},
    {id:'event',church_id:'a',date:'2026-12-28',status:'confirmed',service_type:'Шахматный турнир (внебогослужебное)'}
  ];
  const near=upcomingMandatoryService('a','2026-12-01',45,rules,entries);
  assert.equal(near.date,'2026-12-25');
  assert.equal(near.kind,'rule');
  assert.equal(near.days,24);
  const later=upcomingMandatoryService('a','2026-12-26',10,rules,entries);
  assert.equal(later.date,'2026-12-30');
  assert.equal(later.kind,'entry');
  assert.equal(later.days,4);
  assert.equal(upcomingMandatoryService('a','2026-12-26',10,rules,entries,'planned'),null);
});
