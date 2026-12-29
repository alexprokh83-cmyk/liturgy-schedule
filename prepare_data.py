import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(__file__).resolve().parent


def read(name):
    with (ROOT / name).open(encoding='utf-8-sig', newline='') as source:
        return list(csv.DictReader(source, delimiter=';'))


churches = []
for row in read('churches_dictionary.xlsx'):
    churches.append(dict(id=row['ID_храма'], name=row['Каноническое_название'],
                         address=row['Актуальный_адрес'], kind=row['Тип_объекта'],
                         notes=row['Старые_адреса_и_примечания'], district='',
                         annual_quota=3, default_wine=1, state='active'))

proposed_offsets = {
    '50-й день после Пасхи': 49,
    'Вторая нед. по Пятидесятнице': 63,
    'Пасха': 0,
    'Первое Воскресенье после Пятидесятницы': 56,
    'Следующий день, после Пятидесятницы': 50,
    'Четверг 4-й седм. по Пасхе': 25,
}
rules = []
for i, row in enumerate(read('service_rules.csv'), 1):
    rules.append(dict(id=f'R{i:03}', binding=row['Тип_привязки'], key=row['Дата_или_ключ'],
                      feast=row['Название_праздника'], level=row['Уровень_праздника'],
                      service_type=row['Тип_службы'], time=row['Время_умолчания'],
                      vigil=row['Накануне_всенощная'] == 'Да', church_id=row['ID_храма'] or None,
                      obligation=row['Обязательность'], notes=row['Примечание'],
                      easter_offset=proposed_offsets.get(row['Дата_или_ключ']),
                      reviewed=row['Тип_привязки'] != 'Переходящая'))

archive = []
for i, row in enumerate(read('liturgy_log_2026.csv'), 1):
    day, month, year = row['Дата'].split('.')
    archive.append(dict(id=f'A{i:03}', date=f'{year}-{month}-{day}', time=row['Время'],
                        church_id=row['ID_храма'], service_type=row['Тип_службы'] or 'Не указан',
                        color='', wine=1, reading='', notes=row['Примечание'], status='confirmed',
                        feast='', candidates=[], source='archive', rule_id=None))

data = dict(churches=churches, rules=rules, archive=archive)
(OUT / 'seed.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
print(f'Prepared {len(churches)} churches, {len(rules)} rules, {len(archive)} archive rows')

def seed_sql(table, rows):
    payload = json.dumps(rows, ensure_ascii=False, separators=(',', ':'))
    return (f"insert into {table} select * from jsonb_populate_recordset"
            f"(null::{table}, $seed${payload}$seed$::jsonb) on conflict (id) do nothing;\n")

(OUT / 'seed.sql').write_text(seed_sql('churches', churches) + seed_sql('rules', rules), encoding='utf-8')
(OUT / 'bootstrap.sql').write_text(
    (OUT / 'schema.sql').read_text(encoding='utf-8') + '\n' +
    (OUT / 'seed.sql').read_text(encoding='utf-8'), encoding='utf-8')
(OUT / 'archive_2026.sql').write_text(seed_sql('schedule_entries', [
    dict(row, parent_id=None) for row in archive
]), encoding='utf-8')
