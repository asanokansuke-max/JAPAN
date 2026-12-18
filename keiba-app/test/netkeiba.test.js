import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseJockeyName, parseRaceList, parseShutuba, parseOdds, parseResult, parseRaceId } from '../src/sources/netkeiba.js';
import { isDrawFixed } from '../src/bets.js';

const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('race_id を分解する', () => {
  assert.deepEqual(parseRaceId('202609050411'), { id: '202609050411', year: '2026', venueCode: '09', venue: '阪神', kai: 5, day: 4, raceNo: 11 });
  assert.equal(parseRaceId('abc'), null);
});

test('レース一覧', () => {
  const list = parseRaceList(fx('race_list.html'), '2026-12-20');
  assert.equal(list.length, 3);
  const asahi = list.find((r) => r.id === '202609050411');
  assert.equal(asahi.name, '朝日杯FS');
  assert.equal(asahi.grade, 'G1');
  assert.equal(asahi.venue, '阪神');
  assert.equal(asahi.startTime, '15:40');
  assert.equal(asahi.postAt, '2026-12-20T06:40:00.000Z');
  assert.equal(asahi.course, '芝1600m');
  assert.equal(asahi.headcount, 18);
  assert.equal(list.find((r) => r.raceNo === 1).surface, 'ダート');
});

test('出馬表', () => {
  const r = parseShutuba(fx('shutuba.html'), '202609050611');
  assert.equal(r.name, '朝日杯FS');
  assert.equal(r.grade, 'G1');
  assert.equal(r.date, '2026-12-20');
  assert.equal(r.startTime, '15:40');
  assert.equal(r.baba, '良');
  assert.deepEqual(r.entries.slice(0, 2).map((e) => e.oddsKey), [1, 2]);
  // 騎手名はリンクの title（切られていない名前）を使う
  const r2 = parseShutuba(fx('shutuba.html').replace('title="ルメール">', 'title="Ｍ．デムーロ">').replace(/(title="Ｍ．デムーロ">)\s*ルメール/, '$1デムー'), '202609050611');
  assert.equal(r2.entries[0].jockey, 'Ｍ．デムーロ'); // オッズAPIの番号（odds-1_01）
  assert.equal(r.weather, '晴');
  assert.equal(r.entries.length, 3);
  const [a, b, c] = r.entries;
  assert.deepEqual([a.waku, a.umaban, a.name, a.sexAge, a.weight, a.jockey, a.trainer, a.bodyWeight, a.odds, a.ninki],
    [1, 1, 'サンプルアロー', '牡2', 56, 'ルメール', '木村', '480(+4)', 2.8, 1]);
  assert.equal(a.horseId, '2024100001');
  assert.equal(a.jockeyId, '05339', '騎手のページの ID');
  assert.equal(b.jockeyId, undefined);
  assert.equal(b.odds, null);
  assert.equal(b.ninki, null);
  assert.equal(c.scratched, true);
});

test('枠順確定は枠番・馬番の両方が全頭そろった場合だけ', () => {
  assert.equal(isDrawFixed([{ waku: 1, umaban: 1 }, { waku: 2, umaban: 2 }]), true);
  assert.equal(isDrawFixed([{ waku: null, umaban: 1 }, { waku: 2, umaban: 2 }]), false);
  assert.equal(isDrawFixed([{ waku: 1, umaban: null }, { waku: 2, umaban: 2 }]), false);
  assert.equal(isDrawFixed([]), false);
});

test('枠番セルのクラス名が Waku の場合も枠番を読む', () => {
  const html = `<table><tr class="Header"><th>枠</th><th>馬番</th><th>馬名</th></tr>
    <tr class="HorseList"><td class="Waku">1</td><td class="Umaban">1</td><td class="HorseName"><a>サンプル1</a></td></tr>
    <tr class="HorseList"><td class="Waku">2</td><td class="Umaban">2</td><td class="HorseName"><a>サンプル2</a></td></tr>
    <tr class="HorseList"><td class="Waku">3</td><td class="Umaban">3</td><td class="HorseName"><a>サンプル3</a></td></tr></table>`;
  const r = parseShutuba(html, '202609050611');
  assert.deepEqual(r.entries.map((e) => e.waku), [1, 2, 3]);
});

test('オッズ', () => {
  const o = parseOdds(fx('odds.json'));
  assert.deepEqual(o.odds[1], { odds: 2.6, ninki: 1 });
  assert.deepEqual(o.odds[3], { odds: null, ninki: 0 });
  // 発売前の予想オッズ（status: yoso）と、JSON でない返事
  const y = parseOdds({ status: 'yoso', data: { odds: { 1: { '01': ['3.4', '', '2'], '02': ['1.9', '', '1'] } } } });
  assert.equal(y.status, 'yoso');
  assert.deepEqual(y.odds[2], { odds: 1.9, ninki: 1 });
  assert.equal(parseOdds('<html>'), null);
});

test('結果と払戻', () => {
  const r = parseResult(fx('result.html'));
  assert.equal(r.confirmed, true);
  assert.equal(r.order.length, 4);
  assert.deepEqual([r.order[0].rank, r.order[0].umaban, r.order[0].name, r.order[0].ninki, r.order[0].odds, r.order[0].time], [1, 4, 'サンプルアロー', 1, 2.6, '1:33.4']);
  assert.equal(r.order[3].rank, null);
  assert.equal(r.order[3].rankText, '中止');
  assert.deepEqual(r.payouts.tansho, [{ combo: [4], pay: 260, ninki: 1 }]);
  assert.deepEqual(r.payouts.fukusho.map((p) => [p.combo, p.pay, p.ninki]), [[[4], 120, 1], [[7], 190, 3], [[1], 480, 8]]);
  assert.deepEqual(r.payouts.wakuren[0].combo, [2, 4]);
  assert.deepEqual(r.payouts.umaren[0], { combo: [4, 7], pay: 820, ninki: 3 });
  assert.deepEqual(r.payouts.wide.map((p) => [p.combo, p.pay]), [[[4, 7], 350], [[1, 4], 1020], [[1, 7], 1980]]);
  assert.deepEqual(r.payouts.sanrentan[0], { combo: [4, 7, 1], pay: 12340, ninki: 35 });
  assert.deepEqual(r.payouts.sanrenpuku[0].combo, [1, 4, 7]);
});

test('近5走（馬柱）', async () => {
  const { parsePast } = await import('../src/sources/netkeiba.js');
  const r = parsePast(fx('shutuba_past.html'));
  assert.deepEqual(Object.keys(r), ['1', '2']);
  assert.equal(r[1].name, 'サンプルアロー');
  assert.equal(r[1].horseId, '2024100001');
  assert.equal(r[2].past[0].raceId, '', 'リンクがなければ空');
  assert.equal(r[1].past.length, 2, '休養と空欄は数えない');
  assert.deepEqual(r[1].past[0], {
    raceId: '202608050211', date: '2026-11-08', venue: '京都', race: 'デイリー杯2歳S', grade: 'G2', rank: 1, rankText: '1',
    headcount: 12, umaban: 5, ninki: 1, jockey: 'ルメール', weight: 56, course: '芝1600', time: '1:33.8', baba: '良',
    passage: '3-3', last3f: '33.9', bodyWeight: '476(+2)', winner: 'テストブレイブ', margin: '0.2',
  });
  assert.equal(r[1].past[1].baba, '稍重');
  assert.equal(r[1].past[1].passage, '5-5-4-3');
  assert.equal(r[2].past[1].rank, null);
  assert.equal(r[2].past[1].rankText, '中止');
  assert.equal(r[2].past[1].course, 'ダ1400');
  assert.equal(r[2].past[1].baba, '不良');
});

test('guessRaceIds: 前の開催から次の土日の race_id を推測する', async () => {
  const { guessRaceIds } = await import('../src/sources/netkeiba.js');
  const races = [{ id: '202606050301', date: '2026-12-12' }, { id: '202606050401', date: '2026-12-13' }, { id: '202609050401', date: '2026-12-13' }];
  assert.deepEqual(guessRaceIds(races, '2026-12-19', { raceNos: [11] }), ['202606050511', '202609050511']);
  assert.deepEqual(guessRaceIds(races, '2026-12-20', { raceNos: [11] }), ['202606050611', '202609050611']);
  assert.deepEqual(guessRaceIds(races, '2026-12-16'), [], '平日は推測しない');
  assert.equal(guessRaceIds(races, '2026-12-19').length, 24);
});

test('lookaheadIds: 同じ回の先の日の11Rを、3週間先まで並べる', async () => {
  const { lookaheadIds } = await import('../src/sources/netkeiba.js');
  const races = [{ id: '202606050401', date: '2026-12-13' }, { id: '202606050511', date: '2026-12-19' }, { id: '202601010101', date: '2026-10-01' }];
  assert.deepEqual(lookaheadIds(races, '2026-12-15'), [
    { id: '202606050611', date: '2026-12-20' },
    { id: '202606050711', date: '2026-12-26' },
    { id: '202606050811', date: '2026-12-27' },
    { id: '202606050911', date: '2027-01-02' },
    { id: '202606051011', date: '2027-01-03' },
  ]);
});

test('parsePast: 馬番が空（枠順確定前）でも馬ID・馬名で拾う', async () => {
  const { parsePast, pastFor } = await import('../src/sources/netkeiba.js');
  const html = fs.readFileSync(new URL('./fixtures/shutuba_past.html', import.meta.url), 'utf8')
    .replace(/<td class="Waku\d">\d+<\/td><td class="Waku Txt_C">\d+<\/td>/g, '<td class="Waku"></td><td class="Waku Txt_C"></td>');
  const data = parsePast(html);
  assert.ok(data['h:2024100001']);
  assert.equal(pastFor(data, { umaban: null, horseId: '2024100001', name: 'サンプルアロー' }).past[0].race, 'デイリー杯2歳S');
  assert.ok(pastFor(data, { umaban: null, name: 'テストブレイブ' }));
});

test('出馬表: 発売前の「予想オッズ」を読み、人気はオッズの低い順に数える', () => {
  const html = fx('shutuba.html')
    .replace('<th>オッズ</th>', '<th>予想オッズ</th>')
    .replace('<a href="#">テストブレイブ</a>', '<a href="https://db.netkeiba.com/horse/2024100002">テストブレイブ</a>')
    .replace(/<tr class="HorseList/g, '<tr class="Row')
    .replace(/<td class="Txt_R Popular"><span id="odds-1_0(\d)">[^<]*<\/span><\/td>/g, (m, n) => `<td class="Txt_R">${n === '1' ? '4.5' : n === '2' ? '2.1' : '---.-'}</td>`)
    .replace(/<td class="Popular Popular_Ninki Txt_C"><span>[^<]*<\/span><\/td>/g, '<td class="Txt_C"></td>')
    .replace(/<td class="Waku\d[^"]*"><span>\d+<\/span><\/td>/g, '<td class="Waku"></td>')
    .replace(/<td class="Umaban\d[^"]*">\d+<\/td>/g, '<td class="Umaban"></td>');
  const r = parseShutuba(html, '202609050611');
  assert.equal(r.oddsKind, 'yoso');
  assert.deepEqual(r.entries.map((e) => [e.name, e.odds, e.ninki, e.umaban]).slice(0, 2), [['サンプルアロー', 4.5, 2, null], ['テストブレイブ', 2.1, 1, null]]);
});

test('騎手のフルネーム', () => {
  assert.equal(parseJockeyName('<html><head><title>C.ルメール | 騎手データ - netkeiba</title></head><body><div class="db_head_name"><h1>クリストフ・ルメール (Christophe Lemaire)</h1></div></body></html>'), 'クリストフ・ルメール');
  assert.equal(parseJockeyName('<title>川田将雅の騎手成績 | 競馬データベース - netkeiba</title>'), '川田将雅');
  assert.equal(parseJockeyName('<html><body>not found</body></html>'), null);
});
