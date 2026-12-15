import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseJraEntryIndex, parseJraEntryRace, findEntryIndexCname } from '../src/sources/jra.js';

const sjis = (f) => new TextDecoder('shift_jis').decode(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));

test('JRA 特別レース登録馬の一覧: レースのリンクを netkeiba の race_id に置き換える', () => {
  const list = parseJraEntryIndex(sjis('jra_entry_index.html'));
  assert.ok(list.length >= 20);
  const arima = list.find((r) => r.name === '有馬記念');
  assert.deepEqual(arima, { id: '202606050811', date: '2026-12-27', raceNo: 11, venue: '中山', cname: 'pw03tde000605081120261227/11', name: '有馬記念', grade: 'G1' });
  const hope = list.find((r) => r.id === '202606050711');
  assert.equal(hope.name, 'ホープフルステークス');
  assert.equal(hope.grade, 'G1');
  assert.equal(list.find((r) => r.id === '202606050511').grade, 'G3');
  assert.ok(list.some((r) => r.grade === 'L'));
  assert.ok(list.every((r) => /^\d{12}$/.test(r.id) && /^\d{4}-\d{2}-\d{2}$/.test(r.date)));
});

test('JRA 特別レース登録馬: レースページから登録馬（馬ID・負担重量）を読む', () => {
  const r = parseJraEntryRace(sjis('jra_entry_race.html'), '202606050811');
  assert.equal(r.date, '2026-12-27');
  assert.equal(r.name, '有馬記念');
  assert.equal(r.grade, 'G1');
  assert.equal(r.course, '芝2500m');
  assert.equal(r.distance, 2500);
  assert.match(r.entryNote, /出走可能頭数16頭/);
  assert.equal(r.entries.length, 21);
  assert.deepEqual(r.entries[0], {
    waku: null, umaban: null, name: 'アクアヴァーナル', horseId: '2021105433', sexAge: '', weight: 56,
    jockey: '', jockeyId: undefined, trainer: '', bodyWeight: '', odds: null, ninki: null, scratched: false,
  });
  assert.ok(r.entries.some((e) => e.name === 'レガレイラ'));
});

test('JRA トップページから登録馬一覧の cname を拾う', () => {
  assert.equal(findEntryIndexCname(`<a onclick="return doAction('/JRADB/accessT.html', 'pw03trl00/29');">特別登録</a>`), 'pw03trl00/29');
  assert.equal(findEntryIndexCname('<html></html>'), null);
});
