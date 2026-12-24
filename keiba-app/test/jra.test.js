import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseJraCard, parseJraLinks, parseJraG1Past, jraG1Code, parseJraEntryIndex, parseJraEntryRace, findEntryIndexCname, parseJraResult } from '../src/sources/jra.js';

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

test('JRA の出馬表・結果のページから各レースの cname を拾う', async () => {
  const { parseJraLinks, jraAccessUrl } = await import('../src/sources/jra.js');
  const html = `<a onclick="doAction('/JRADB/accessD.html','pw01drl10062026050320261212/43')">中山</a>
    <a onclick="doAction('/JRADB/accessD.html','pw01dde1006202605031120261212/68')">11R</a>
    <a onclick="doAction('/JRADB/accessS.html','pw01sde1006202605030120261212/D2')">1R</a>`;
  const r = parseJraLinks(html);
  assert.deepEqual(r.days, [{ cname: 'pw01drl10062026050320261212/43', date: '2026-12-12' }]);
  assert.equal(r.cards['202606050311'], 'pw01dde1006202605031120261212/68');
  assert.equal(r.results['202606050301'], 'pw01sde1006202605030120261212/D2');
  assert.equal(r.cards['202606050301'], undefined);
  assert.equal(jraAccessUrl('pw01sli00/AF'), 'https://www.jra.go.jp/JRADB/accessS.html');
  assert.equal(jraAccessUrl('pw03trl00/29'), 'https://www.jra.go.jp/JRADB/accessT.html');
});

test('JRA レース結果: 着順と払戻を netkeiba と同じ形で読む', () => {
  const r = parseJraResult(sjis('jra_result_race.html'));
  assert.equal(r.confirmed, true);
  assert.equal(r.order.length, 16);
  assert.deepEqual(r.order[0], { rank: 1, rankText: '1', waku: 5, umaban: 10, name: 'エコロレーヴ', jockey: 'T.マーカンド', time: '1:08.9', margin: '', ninki: 3, odds: 4.8, last3f: '35.8' });
  assert.equal(r.order[1].margin, '3');
  const stop = r.order.find((o) => o.rankText === '中止');
  assert.equal(stop.rank, null);
  assert.deepEqual(r.payouts.tansho, [{ combo: [10], pay: 480, ninki: 3 }]);
  assert.equal(r.payouts.fukusho.length, 3);
  assert.equal(r.payouts.wide.length, 3);
  assert.deepEqual(r.payouts.wakuren, [{ combo: [5, 5], pay: 1530, ninki: 6 }]);
  assert.deepEqual(r.payouts.umatan, [{ combo: [10, 9], pay: 2340, ninki: 7 }]);
  assert.deepEqual(r.payouts.sanrenpuku, [{ combo: [9, 10, 16], pay: 11370, ninki: 31 }]);
  assert.equal(parseJraResult('<html></html>').confirmed, false);
});

test('JRA 過去のGⅠ成績: 年によって形が違うページから着順・枠・性齢・人気・4角を読む', () => {
  const a = parseJraG1Past(sjis('jra_g1_arima2025.html'));
  assert.equal(a.date, '2025-12-28');
  assert.equal(a.rows.length, 16);
  assert.deepEqual(a.rows[0], { rank: 1, waku: 2, umaban: 4, name: 'ミュージアムマイル', sexAge: '牡3', ninki: 3, last3f: '34.6', corner: 11 });
  assert.equal(a.rows[1].name, 'コスモキュランダ', 'ブリンカーの印は名前に入れない');
  const b = parseJraG1Past(sjis('jra_g1_arima2017.html'));
  assert.equal(b.rows[0].name, 'キタサンブラック');
  assert.equal(b.rows[0].waku, 1);
  assert.equal(b.rows[0].corner, null);
  const c = parseJraG1Past(sjis('jra_g1_arima2016.html'));
  assert.equal(c.date, '2016-12-25');
  assert.deepEqual([c.rows[0].rank, c.rows[0].waku, c.rows[0].umaban, c.rows[0].name, c.rows[0].ninki], [1, 6, 11, 'サトノダイヤモンド', 1]);
  assert.deepEqual(['有馬記念', 'ジャパンC', '天皇賞(秋)', '朝日杯FS', '阪神JF', 'ターコイズS'].map(jraG1Code), ['arima', 'jc', 'akiten', 'afs', 'hjf', null]);
});

test('JRA 出馬表: 枠・馬番・騎手・性齢・斤量を読む／出馬表のリンク（pw01dde01…）を拾う', () => {
  const r = parseJraCard(sjis('jra_card_arima.html'), '202606050811');
  assert.equal(r.name, '有馬記念');
  assert.equal(r.date, '2026-12-27');
  assert.equal(r.entries.length, 16);
  assert.ok(r.entries.every((e) => e.waku >= 1 && e.umaban >= 1));
  assert.deepEqual(r.entries.map((e) => e.umaban), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual(r.entries[1], { waku: 1, umaban: 2, name: 'ダノンデサイル', horseId: '2021105143', sexAge: '牡5', weight: 58, jockey: '戸崎 圭太', jockeyId: undefined, trainer: '安田 翔伍', bodyWeight: '', odds: null, ninki: null, scratched: false });
  const l = parseJraLinks('<a onclick="doAction(\'/JRADB/accessD.html\', \'pw01drl00062026050820261227/1A\')"></a><a onclick="doAction(\'/JRADB/accessD.html\', \'pw01dde0106202605081120261227/D3\')"></a>');
  assert.equal(l.cards['202606050811'], 'pw01dde0106202605081120261227/D3');
  assert.equal(l.days[0].date, '2026-12-27');
});

test('JRA 過去のGⅠ成績: 枠の欄が無い古い年は、馬番と頭数から枠を決める', async () => {
  const { wakuOf } = await import('../src/sources/jra.js');
  assert.deepEqual(Array.from({ length: 16 }, (_, i) => wakuOf(i + 1, 16)), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
  assert.deepEqual(Array.from({ length: 14 }, (_, i) => wakuOf(i + 1, 14)), [1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
  assert.deepEqual(Array.from({ length: 18 }, (_, i) => wakuOf(i + 1, 18)), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 7, 8, 8, 8]);
  assert.equal(wakuOf(5, 8), 5);
});
