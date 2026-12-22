import test from 'node:test';
import assert from 'node:assert/strict';
import { expandTicket, judgeTicket, normalizeTicket, ticketLabel } from '../src/bets.js';

const payouts = {
  tansho: [{ combo: [4], pay: 260 }],
  fukusho: [{ combo: [4], pay: 120 }, { combo: [7], pay: 190 }, { combo: [1], pay: 480 }],
  wakuren: [{ combo: [2, 4], pay: 780 }],
  umaren: [{ combo: [4, 7], pay: 820 }],
  wide: [{ combo: [4, 7], pay: 350 }, { combo: [1, 4], pay: 1020 }, { combo: [1, 7], pay: 1980 }],
  umatan: [{ combo: [4, 7], pay: 1290 }],
  sanrenpuku: [{ combo: [1, 4, 7], pay: 3560 }],
  sanrentan: [{ combo: [4, 7, 1], pay: 12340 }],
};

test('点数の計算', () => {
  assert.equal(expandTicket({ type: 'umaren', mode: 'box', cols: [[1, 4, 7, 9]] }).length, 6);
  assert.equal(expandTicket({ type: 'umatan', mode: 'box', cols: [[1, 4, 7]] }).length, 6);
  assert.equal(expandTicket({ type: 'sanrentan', mode: 'box', cols: [[1, 4, 7, 9]] }).length, 24);
  assert.equal(expandTicket({ type: 'sanrenpuku', mode: 'box', cols: [[1, 4, 7, 9, 10]] }).length, 10);
  // 3連単 1着4 → 2着1,7 → 3着1,7,9 = 4点
  assert.equal(expandTicket({ type: 'sanrentan', mode: 'form', cols: [[4], [1, 7], [1, 7, 9]] }).length, 4);
  // 3連複 軸4 → 相手1,7,9 の流し（1頭目4, 2・3頭目1,7,9）= 3点
  assert.equal(expandTicket({ type: 'sanrenpuku', mode: 'form', cols: [[4], [1, 7, 9], [1, 7, 9]] }).length, 3);
  // 馬連 同じ組み合わせは1点にまとめる
  assert.equal(expandTicket({ type: 'umaren', mode: 'form', cols: [[4, 7], [4, 7]] }).length, 1);
  // 枠連はゾロ目あり
  assert.equal(expandTicket({ type: 'wakuren', mode: 'form', cols: [[2], [2, 4]] }).length, 2);
});

test('的中判定', () => {
  assert.equal(judgeTicket({ type: 'tansho', mode: 'form', cols: [[4]], amount: 500 }, payouts).ret, 1300);
  assert.equal(judgeTicket({ type: 'fukusho', mode: 'form', cols: [[1]], amount: 100 }, payouts).ret, 480);
  const wide = judgeTicket({ type: 'wide', mode: 'box', cols: [[1, 4, 7]], amount: 100 }, payouts);
  assert.deepEqual([wide.points, wide.invest, wide.ret, wide.hits.length], [3, 300, 3350, 3]);
  assert.equal(judgeTicket({ type: 'umaren', mode: 'form', cols: [[7], [4]], amount: 200 }, payouts).ret, 1640);
  assert.equal(judgeTicket({ type: 'umatan', mode: 'form', cols: [[7], [4]], amount: 100 }, payouts).ret, 0);
  assert.equal(judgeTicket({ type: 'sanrentan', mode: 'form', cols: [[4], [1, 7], [1, 7, 9]], amount: 100 }, payouts).ret, 12340);
  assert.equal(judgeTicket({ type: 'sanrenpuku', mode: 'box', cols: [[7, 1, 4]], amount: 100 }, payouts).ret, 3560);
  assert.equal(judgeTicket({ type: 'wakuren', mode: 'form', cols: [[4], [2]], amount: 100 }, payouts).ret, 780);
});

test('入力のチェック', () => {
  assert.throws(() => normalizeTicket({ type: 'x', cols: [[1]], amount: 100 }));
  assert.throws(() => normalizeTicket({ type: 'umaren', mode: 'form', cols: [[1], [1]], amount: 100 }));
  assert.throws(() => normalizeTicket({ type: 'tansho', mode: 'form', cols: [[1]], amount: 50 }));
  assert.equal(normalizeTicket({ type: 'umaren', mode: 'box', cols: [[1, 2, 3]], amount: 300 }).points, 3);
  assert.equal(ticketLabel({ type: 'umatan', mode: 'form', cols: [[4], [7]] }), '馬単 4→7');
  assert.equal(ticketLabel({ type: 'umaren', mode: 'box', cols: [[1, 4, 7]] }), '馬連 ボックス 1,4,7');
});

test('ながしの表示と点数', () => {
  const t = normalizeTicket({ type: 'sanrenpuku', mode: 'form', kind: 'nagashi', axis: 1, cols: [[4], [1, 7, 9], [1, 7, 9]], amount: 100 });
  assert.equal(t.points, 3);
  assert.equal(ticketLabel(t), '3連複 ながし 軸4 相手1,7,9');
  const t2 = normalizeTicket({ type: 'sanrenpuku', mode: 'form', kind: 'nagashi', axis: 2, cols: [[4], [7], [1, 9, 12]], amount: 100 });
  assert.equal(t2.points, 3);
  assert.equal(ticketLabel(t2), '3連複 ながし 軸4,7 相手1,9,12');
  assert.equal(ticketLabel(normalizeTicket({ type: 'umatan', mode: 'form', kind: 'nagashi', axis: 1, cols: [[4], [1, 2]], amount: 100 })), '馬単 ながし 軸4 相手1,2');
});

test('枠順確定前の印は、枠順が決まると馬番に引き継がれる', async () => {
  const { entryKey, isDrawFixed, migrateMarks } = await import('../src/bets.js');
  const pre = [{ name: 'アオイ', horseId: '111', umaban: null }, { name: 'ミドリ', umaban: null }, { name: 'キイロ', horseId: '333', umaban: null }];
  assert.equal(entryKey(pre[0]), 'h:111');
  assert.equal(entryKey(pre[1]), 'n:ミドリ');
  assert.equal(isDrawFixed(pre), false);
  const marks = { 'h:111': '◎', 'n:ミドリ': '○', 'h:333': '▲' };
  assert.deepEqual(migrateMarks(marks, pre), marks, '確定前はそのまま');
  const post = [{ name: 'アオイ', horseId: '111', waku: 4, umaban: 7 }, { name: 'ミドリ', horseId: '222', waku: 2, umaban: 3 }];
  assert.equal(isDrawFixed(post), true);
  assert.deepEqual(migrateMarks(marks, post), { 7: '◎', 3: '○' }, '出走しない馬の印は消える');
  assert.deepEqual(migrateMarks({ 5: '◎' }, post), { 5: '◎' });
});

test('メンバーのページ: 他の人の発走前の予想は中身を出さない', async () => {
  const { memberProfile } = await import('../src/profile.js');
  const db = {
    users: { a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' } },
    races: {
      r1: { id: 'r1', date: '2026-12-13', postAt: '2026-12-13T06:00:00.000Z', name: 'X', venue: '中山', raceNo: 11,
        result: { confirmed: true, order: [{ rank: 1, umaban: 3, name: 'カチウマ' }], payouts: { tansho: [{ combo: [3], pay: 500 }] } } },
      r2: { id: 'r2', date: '2026-12-20', postAt: '2026-12-20T06:00:00.000Z', name: 'Y', venue: '中山', raceNo: 11 },
    },
    predictions: {
      'r1:a': { raceId: 'r1', userId: 'a', marks: { 3: '◎' }, tickets: [{ type: 'tansho', mode: 'form', cols: [[3]], amount: 100 }] },
      'r2:a': { raceId: 'r2', userId: 'a', marks: { 'n:ミライ': '◎' }, tickets: [] },
    },
    comments: [],
  };
  const now = '2026-12-15T00:00:00.000Z';
  const other = memberProfile(db, 'a', { viewerId: 'b', now, today: '2026-12-15' });
  assert.equal(other.history.length, 1);
  assert.equal(other.pending, 1);
  assert.equal(other.history[0].honmei.name, 'カチウマ');
  assert.equal(other.history[0].honmei.rank, 1);
  assert.equal(other.stats.all.races, 1);
  const own = memberProfile(db, 'a', { viewerId: 'a', now, today: '2026-12-15' });
  assert.equal(own.history.length, 2);
  assert.equal(own.history[0].honmei.name, 'ミライ');
});

test('払戻の目安: 単勝はオッズそのまま、組み合わせは確率から見積もる', async () => {
  const { estimatePayout } = await import('../src/bets.js');
  const odds = [2.6, 5.1, 7, 9.5, 12, 18, 25, 40];
  const entries = odds.map((o, i) => ({ umaban: i + 1, waku: i + 1, odds: o }));
  const tan = estimatePayout({ type: 'tansho', mode: 'form', cols: [[2]], amount: 300 }, entries);
  assert.equal(tan.min, 510);
  assert.equal(tan.hitMax, 1530);
  const fav = estimatePayout({ type: 'sanrentan', mode: 'form', cols: [[1], [2], [3]], amount: 100 }, entries).min;
  const long = estimatePayout({ type: 'sanrentan', mode: 'form', cols: [[8], [7], [6]], amount: 100 }, entries).min;
  assert.ok(long > fav * 20, '人気薄の組み合わせほど高い');
  const box = estimatePayout({ type: 'umaren', mode: 'box', cols: [[1, 2, 3]], amount: 100 }, entries);
  assert.equal(box.perCombo.length, 3);
  assert.ok(box.min < box.max);
  assert.ok(estimatePayout({ type: 'fukusho', mode: 'form', cols: [[1]], amount: 100 }, entries).min >= 110);
  assert.equal(estimatePayout({ type: 'tansho', mode: 'form', cols: [[1]], amount: 100 }, entries.map((e) => ({ ...e, odds: null }))), null, 'オッズが無ければ出さない');
});

test('最近の的中: 3日以内の払戻があった予想を新しい順に', async () => {
  const { recentHits } = await import('../src/stats.js');
  const result = { confirmed: true, order: [{ rank: 1, umaban: 3 }], payouts: { tansho: [{ combo: [3], pay: 1250 }] } };
  const db = {
    users: { u1: { id: 'u1', name: 'たろう' }, u2: { id: 'u2', name: 'はなこ' } },
    races: {
      a: { id: 'a', date: '2026-12-13', venue: '中山', raceNo: 11, name: 'A', result },
      b: { id: 'b', date: '2026-12-01', venue: '中山', raceNo: 11, name: 'B', result },
    },
    predictions: {
      'a:u1': { raceId: 'a', userId: 'u1', marks: {}, tickets: [{ type: 'tansho', mode: 'form', cols: [[3]], amount: 200, points: 1 }] },
      'a:u2': { raceId: 'a', userId: 'u2', marks: {}, tickets: [{ type: 'tansho', mode: 'form', cols: [[1]], amount: 100, points: 1 }] },
      'b:u2': { raceId: 'b', userId: 'u2', marks: {}, tickets: [{ type: 'tansho', mode: 'form', cols: [[3]], amount: 100, points: 1 }] },
    },
  };
  const hits = recentHits(db, '2026-12-15');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].user.name, 'たろう');
  assert.equal(hits[0].ret, 2500);
  assert.deepEqual(hits[0].best, { type: 'tansho', combo: [3], pay: 1250 });
});

test('穴馬・称号・得意苦手・AI予想・リアクション', async () => {
  const { ranking, titlesFor, analyzeUser } = await import('../src/stats.js');
  const { aiPredict, formScore, raceCond, wetFit, jockeyForm } = await import('../src/ai.js');
  const { toggleReaction, reactionView } = await import('../src/social.js');
  const order = [{ rank: 1, umaban: 7, ninki: 8 }, { rank: 2, umaban: 1, ninki: 1 }, { rank: 3, umaban: 2, ninki: 2 }];
  const result = { confirmed: true, order, payouts: { tansho: [{ combo: [7], pay: 2500 }] } };
  const db = {
    users: { u1: { id: 'u1', name: 'たろう' }, ai: { id: 'ai', name: 'AI予想', bot: true } },
    races: {
      a: { id: 'a', date: '2026-12-13', venue: '中山', raceNo: 11, course: 'ダ1200m', result },
      b: { id: 'b', date: '2026-12-13', venue: '阪神', raceNo: 11, surface: '芝', distance: 2000, result },
    },
    predictions: {
      'a:u1': { raceId: 'a', userId: 'u1', marks: { 7: '◎' }, tickets: [{ type: 'tansho', mode: 'form', cols: [[7]], amount: 100, points: 1 }] },
      'b:u1': { raceId: 'b', userId: 'u1', marks: { 1: '◎', 7: '☆' }, tickets: [{ type: 'tansho', mode: 'form', cols: [[1]], amount: 100, points: 1 }] },
      'a:ai': { raceId: 'a', userId: 'ai', marks: { 7: '☆' }, tickets: [] },
    },
  };
  const rows = ranking(db, 'all');
  const taro = rows.find((r) => r.userId === 'u1');
  assert.equal(taro.anaHits, 2);
  assert.equal(taro.honmeiAvgNinki, 4.5);
  const t = titlesFor(rows);
  assert.ok(t.u1.some((x) => x.key === 'ana'));
  assert.equal(t.ai, undefined, 'AIは称号をもらわない');
  const a = analyzeUser(db, 'u1', { tansho: '単勝' });
  assert.deepEqual(a.surface.map((x) => [x.key, x.recovery]).sort(), [['ダート', 2500], ['芝', 0]]);
  assert.deepEqual(a.dist.map((x) => x.key).sort(), ['中距離', '短距離']);
  assert.equal(a.type[0].key, '単勝');

  const entries = [2.6, 5.1, 7, 9.5, 12, 18, 25, 40].map((o, i) => ({ umaban: i + 1, name: `馬${i + 1}`, odds: o, ninki: i + 1 }));
  const p = aiPredict(entries);
  assert.equal(Object.values(p.marks).filter((m) => m === '◎').length, 1);
  assert.ok(p.tickets.every((x) => x.points > 0));
  assert.equal(aiPredict(entries.map((e) => ({ ...e, odds: null }))), null);
  // 条件重視: 同じオッズの2頭で、芝2000の好走馬とダ1200の好走馬 → 芝2000では前者、ダ1200では後者が上
  const run = (course, rank) => ({ course, rank, headcount: 16 });
  const two = entries.map((e) => (e.umaban === 3 ? { ...e, odds: 6, past: [run('芝2000', 1), run('芝1800', 2), run('ダ1200', 14)] }
    : e.umaban === 4 ? { ...e, odds: 6, past: [run('ダ1200', 1), run('ダ1150', 2), run('芝2000', 14)] } : e));
  const turf = aiPredict(two, { course: '芝2000m' });
  const dirt = aiPredict(two, { surface: 'ダート', distance: 1200 });
  const MK = ['◎', '○', '▲', '△', '☆'];
  const rankOf = (r, u) => { const m = r.marks[u]; return m ? MK.indexOf(m) : 9; };
  assert.ok(rankOf(turf, 3) < rankOf(turf, 4), JSON.stringify(turf.marks));
  assert.ok(rankOf(dirt, 4) < rankOf(dirt, 3), JSON.stringify(dirt.marks));
  assert.equal(formScore([run('ダ1200', 1)], raceCond({ course: '芝2400m' })) < formScore([run('芝2400', 1)], raceCond({ course: '芝2400m' })), true);
  // 馬場: 道悪の得意な馬は重馬場で上がり、良馬場では近走の良い馬が上
  const br = (baba, rank) => ({ course: '芝2000', baba, rank, headcount: 16 });
  const wetTest = entries.map((e) => (e.umaban === 3 ? { ...e, odds: 6, past: [br('良', 10), br('重', 2), br('不良', 1), br('良', 12)] }
    : e.umaban === 4 ? { ...e, odds: 6, past: [br('良', 2), br('重', 12), br('稍重', 10), br('良', 3)] } : e));
  const heavy = aiPredict(wetTest, { course: '芝2000m', baba: '重' });
  const good = aiPredict(wetTest, { course: '芝2000m', baba: '良' });
  assert.ok(rankOf(heavy, 3) < rankOf(heavy, 4), JSON.stringify(heavy.marks));
  assert.ok(rankOf(good, 4) < rankOf(good, 3), JSON.stringify(good.marks));
  assert.match(heavy.comment, /^馬場重。/);
  assert.equal(wetFit(wetTest[2].past).top3, 2);
  const jf = jockeyForm([{ past: [{ jockey: 'ルメール', rank: 1, headcount: 16 }, { jockey: 'Ｃ．ルメール', rank: 2, headcount: 16 }] }], 'ルメール');
  assert.equal(jf.rides, 2);
  assert.equal(jockeyForm([{ past: [{ jockey: 'M.デムーロ', rank: 1, headcount: 16 }] }], 'デムー').rides, 1);
  assert.ok(jf.score > 0.6);

  const obj = {};
  toggleReaction(obj, '🔥', 'u1');
  assert.deepEqual(reactionView(obj.reactions, db.users, 'u1'), [{ e: '🔥', n: 1, mine: true, who: ['たろう'] }]);
  toggleReaction(obj, '🔥', 'u1');
  assert.deepEqual(obj.reactions, {});
  assert.throws(() => toggleReaction(obj, '💩', 'u1'));
});

test('マルチ（馬単・3連単のながし）', () => {
  // 馬単 軸1 相手2,3 マルチ = 1→2,1→3,2→1,3→1
  const u = normalizeTicket({ type: 'umatan', mode: 'form', kind: 'nagashi', axis: 1, multi: true, cols: [[1], [2, 3]], amount: 100 });
  assert.equal(u.multi, true);
  assert.equal(u.points, 4);
  assert.equal(judgeTicket(u, { umatan: [{ combo: [3, 1], pay: 1500 }] }).ret, 1500);
  assert.match(ticketLabel(u), /馬単 ながしマルチ 軸1 相手2,3/);
  // 3連単 1頭軸マルチ 相手4頭 = 4P2(12) × 3 = 36点
  assert.equal(normalizeTicket({ type: 'sanrentan', mode: 'form', kind: 'nagashi', axis: 1, multi: true, cols: [[1], [2, 3, 4, 5], [2, 3, 4, 5]], amount: 100 }).points, 36);
  // 3連単 2頭軸マルチ 相手3頭 = 3 × 6 = 18点
  assert.equal(normalizeTicket({ type: 'sanrentan', mode: 'form', kind: 'nagashi', axis: 2, multi: true, cols: [[1], [2], [3, 4, 5]], amount: 100 }).points, 18);
  // 順番の無い券種・ながし以外ではマルチは付かない
  const r = normalizeTicket({ type: 'sanrenpuku', mode: 'form', kind: 'nagashi', axis: 1, multi: true, cols: [[1], [2, 3], [2, 3]], amount: 100 });
  assert.equal(r.multi, undefined);
  assert.equal(r.points, 1);
});
