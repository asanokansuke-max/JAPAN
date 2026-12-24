// デモ用の架空データ（馬・レース・メンバー・予想）を作る。
// Node でもブラウザでも動くように、ファイルや乱数の外部依存を持たない。
import { addDays, postAtIso } from './time.js';
import { judgeTicket, entryKey } from './bets.js';
import { aiPredict, AI_USER } from './ai.js';

export function makeDemoData({ today, nowIso = new Date().toISOString(), newId }) {
  const db = { users: {}, races: {}, predictions: {}, comments: [] };
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];

  const A = ['サクラ', 'ミライ', 'ハヤテ', 'ソラノ', 'ヒカリ', 'カゼノ', 'ユメノ', 'ホシノ', 'アオイ', 'キタノ', 'シロガネ', 'アカツキ'];
  const B = ['アロー', 'ブレイブ', 'キセキ', 'スター', 'ダンサー', 'クラウン', 'ウイング', 'ハート', 'ロード', 'ソング', 'ジェット', 'ルビー'];
  const GIVEN = ['翔太', '健一', '大輔', '優斗', '拓海'];
  const JOCKEYS = ['佐藤', '鈴木', '高橋', '田中', '伊藤', '渡辺', '山本', '中村', '小林', '加藤', '吉田', '山田', '松本', '井上'];
  const TRAINERS = ['森', '池田', '橋本', '石川', '山崎', '阿部', '前田', '藤田'];

  function makeEntries(n) {
    const used = new Set();
    const entries = [];
    for (let i = 1; i <= n; i++) {
      let name;
      do name = pick(A) + pick(B); while (used.has(name));
      used.add(name);
      const waku = n <= 8 ? i : Math.min(8, Math.ceil((i * 8) / n));
      entries.push({
        waku, umaban: i, name, sexAge: `${pick(['牡', '牡', '牝', 'セ'])}${2 + Math.floor(rnd() * 4)}`,
        weight: pick([54, 55, 56, 57, 58]), jockey: pick(JOCKEYS), jockeyId: String(1000 + Math.floor(rnd() * 9000)).padStart(5, '0'), trainer: pick(TRAINERS),
        bodyWeight: `${440 + Math.floor(rnd() * 70)}(${pick(['+2', '-4', '0', '+6', '-2'])})`,
        strength: rnd(),
      });
      { const last = entries.at(-1); last.jockeyFull = `${last.jockey}${GIVEN[JOCKEYS.indexOf(last.jockey) % GIVEN.length]}`; }
    }
    const ranked = [...entries].sort((a, b) => b.strength - a.strength);
    ranked.forEach((e, i) => { e.ninki = i + 1; e.odds = Math.round((1.8 + i * i * 0.9 + rnd() * 2) * 10) / 10; });
    for (const e of entries) e.past = makePast(e, entries);
    return entries;
  }

  // 近5走（架空）。強い馬ほど上位に来やすい
  const PAST_RACES = ['3歳以上1勝クラス', '3歳以上2勝クラス', '2歳未勝利', 'ハヤブサ特別', 'ツバキ賞', 'アオバステークス', 'ミドリノカップ', 'ヨゾラ賞'];
  const PAST_VENUES = ['東京', '中山', '京都', '阪神', '中京', '新潟', '福島', '小倉'];
  function makePast(e, field) {
    const runs = [];
    let d = addDays(today, -(10 + Math.floor(rnd() * 20)));
    const count = 2 + Math.floor(rnd() * 4);
    for (let k = 0; k < count; k++) {
      const head = 10 + Math.floor(rnd() * 9);
      const rank = Math.max(1, Math.min(head, Math.round(1 + (1 - e.strength) * head * 0.8 + (rnd() - 0.5) * 6)));
      const ninki = Math.max(1, Math.min(head, Math.round(rank + (rnd() - 0.5) * 6)));
      const dist = pick([1200, 1400, 1600, 1800, 2000, 2200]);
      const sec = dist / 1000 * 60 + (dist / 1000) * 0.5 + rnd() * 2;
      const other = pick(field.filter((x) => x !== e)).name;
      const raceName = pick(PAST_RACES);
      runs.push({
        // 同じ番目・同じレース名は同じレース扱い（相手関係のデモ用）
        raceId: `demo${k}${PAST_RACES.indexOf(raceName)}`,
        date: d, venue: pick(PAST_VENUES), race: raceName, grade: rnd() < 0.08 ? 'G3' : '',
        rank, rankText: String(rank), headcount: head, umaban: 1 + Math.floor(rnd() * head), ninki,
        jockey: rnd() < 0.7 ? e.jockey : pick(JOCKEYS), weight: e.weight, course: `${pick(['芝', '芝', 'ダ'])}${dist}`,
        time: `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`, baba: pick(['良', '良', '良', '稍重', '重']),
        passage: Array.from({ length: dist >= 1800 ? 4 : 2 }, () => 1 + Math.floor(rnd() * head)).join('-'),
        last3f: (33.5 + rnd() * 3).toFixed(1), bodyWeight: e.bodyWeight.replace(/\(.*/, `(${pick(['+2', '-2', '0', '+4', '-6'])})`),
        winner: rank === 1 ? other : other, margin: rank === 1 ? `-${(rnd() * 0.5).toFixed(1)}` : (rnd() * 1.5 + 0.1).toFixed(1),
      });
      d = addDays(d, -(21 + Math.floor(rnd() * 50)));
    }
    return runs;
  }

  // 過去10年の傾向（架空。本番は JRA の過去の成績から）
  function makeTrend() {
    const years = {};
    for (let y = Number(today.slice(0, 4)) - 1; y >= Number(today.slice(0, 4)) - 20; y--) {
      const rows = Array.from({ length: 16 }, (_, i) => {
        const umaban = i + 1;
        return { umaban, waku: Math.min(8, Math.ceil(umaban / 2)), s: rnd() + (umaban <= 6 ? 0.25 : 0), ninki: 0 };
      });
      [...rows].sort((a, b) => b.s - a.s + (rnd() - 0.5) * 0.6).forEach((r, i) => { r.ninki = i + 1; });
      rows.sort((a, b) => b.s - a.s).forEach((r, i) => { r.rank = i + 1; });
      years[y] = { date: `${y}-12-2${y % 7}`, rows: rows.map((r) => [r.rank, r.waku, r.umaban, `${pick(['ユメ', 'カゼ', 'ソラ', 'ヒカリ', 'ハヤテ'])}${pick(['ノルビー', 'ノキセキ', 'ウイング', 'ブレイブ', 'スター'])}`, `${pick(['牡', '牡', '牝', 'せん'])}${3 + Math.floor(rnd() * 5)}`, r.ninki, (34 + rnd() * 2.5).toFixed(1), y >= Number(today.slice(0, 4)) - 7 ? 1 + Math.floor(rnd() * 16) : null]) };
    }
    return { code: 'demo', years };
  }

  function makeResult(entries) {
    const order = [...entries].map((e) => ({ e, s: e.strength + rnd() * 0.6 })).sort((a, b) => b.s - a.s).map((x) => x.e);
    const [f, s, t] = order;
    const base = (e) => e.odds * 100;
    const payouts = {
      tansho: [{ combo: [f.umaban], pay: Math.round(base(f) / 10) * 10, ninki: f.ninki }],
      fukusho: [f, s, t].map((e) => ({ combo: [e.umaban], pay: Math.max(110, Math.round(base(e) / 30) * 10), ninki: e.ninki })),
      wakuren: [{ combo: [f.waku, s.waku].sort((a, b) => a - b), pay: Math.round(base(f) * s.odds / 30) * 10 + 200, ninki: null }],
      umaren: [{ combo: [f.umaban, s.umaban].sort((a, b) => a - b), pay: Math.round(base(f) * s.odds / 25) * 10 + 200, ninki: null }],
      wide: [[f, s], [f, t], [s, t]].map(([x, y]) => ({ combo: [x.umaban, y.umaban].sort((a, b) => a - b), pay: Math.round(base(x) * y.odds / 80) * 10 + 110, ninki: null })),
      umatan: [{ combo: [f.umaban, s.umaban], pay: Math.round(base(f) * s.odds / 13) * 10 + 300, ninki: null }],
      sanrenpuku: [{ combo: [f.umaban, s.umaban, t.umaban].sort((a, b) => a - b), pay: Math.round(base(f) * s.odds * t.odds / 150) * 10 + 300, ninki: null }],
      sanrentan: [{ combo: [f.umaban, s.umaban, t.umaban], pay: Math.round(base(f) * s.odds * t.odds / 25) * 10 + 1000, ninki: null }],
    };
    return {
      order: order.map((e, i) => ({ rank: i + 1, rankText: String(i + 1), waku: e.waku, umaban: e.umaban, name: e.name, jockey: e.jockey,
        time: `1:${(33 + i * 0.2 + rnd() * 0.1).toFixed(1)}`, margin: i ? pick(['クビ', 'ハナ', '1/2', '1', '1.1/4', '2']) : '', ninki: e.ninki, odds: e.odds })),
      payouts, confirmed: true, fetchedAt: nowIso,
    };
  }

  const RACE_NAMES = ['2歳未勝利', '2歳未勝利', '3歳以上1勝クラス', '2歳新馬', '3歳以上1勝クラス', '3歳以上2勝クラス', '3歳以上2勝クラス', '3歳以上3勝クラス'];
  const days = [addDays(today, -1), today, addDays(today, 6)];
  const venues = [['06', '中山'], ['09', '阪神']];
  const mains = { '06': ['ホシゾラステークス', 'G3'], '09': ['ミライカップ', 'G1'] };

  days.forEach((date, di) => {
    for (const [code, venue] of venues) {
      for (let no = 1; no <= 12; no++) {
        const id = `${date.slice(0, 4)}${code}05${String(di * 2 + 3).padStart(2, '0')}${String(no).padStart(2, '0')}`;
        const n = no === 11 ? 16 : 10 + Math.floor(rnd() * 7);
        const hh = 9 + Math.floor((50 + (no - 1) * 32) / 60);
        const mm = (50 + (no - 1) * 32) % 60;
        const startTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        const [name, grade] = no === 11 ? mains[code] : [RACE_NAMES[(no + di) % RACE_NAMES.length], ''];
        const surface = no % 3 === 0 ? 'ダ' : '芝';
        const dist = pick([1200, 1400, 1600, 1800, 2000, 2200]);
        const entries = makeEntries(n);
        const past = postAtIso(date, startTime) < nowIso;
        db.races[id] = {
          id, date, venue, venueCode: code, raceNo: no, kai: 5, day: di * 2 + 3, name, grade, startTime,
          postAt: postAtIso(date, startTime), course: `${surface}${dist}m`, surface: surface === 'ダ' ? 'ダート' : '芝', distance: dist,
          headcount: n, weather: '晴', baba: '良',
          // 1週間先のレースは枠順確定前（出走予定馬だけ・馬番は未定、netkeiba の予想オッズあり）
          entries: entries.map(({ strength, ...e }) => (di === 2 ? { ...e, waku: null, umaban: null } : e)),
          drawFixed: di !== 2,
          entriesUpdatedAt: nowIso, oddsUpdatedAt: nowIso, ...(di === 2 ? { oddsKind: 'yoso' } : {}),
          ...(past ? { result: makeResult(entries) } : {}),
          ...(grade === 'G1' ? { trend: makeTrend() } : {}),
        };
      }
    }
  });

  // 2週間先の大レース（登録馬だけ出ている。トップの「この先の大レース」に出る）
  [[12, '2026', 'ゆく年ステークス', 7], [13, '2026', 'グランプリ記念', 8]].forEach(([plus, , name, day]) => {
    const date = addDays(today, plus);
    const id = `${date.slice(0, 4)}0605${String(day).padStart(2, '0')}11`;
    const entries = makeEntries(18).map(({ strength, ...e }) => ({ ...e, waku: null, umaban: null, odds: null, ninki: null }));
    db.races[id] = {
      id, date, venue: '中山', venueCode: '06', raceNo: 11, kai: 5, day, name, grade: 'G1', startTime: '15:40',
      postAt: postAtIso(date, '15:40'), course: plus === 12 ? '芝2000m' : '芝2500m', surface: '芝', distance: plus === 12 ? 2000 : 2500,
      headcount: 18, entries, drawFixed: false, entriesUpdatedAt: nowIso,
    };
  });

  const users = ['たろう', 'はなこ', 'じろう'].map((name, i) => {
      const u = { id: newId(), name, isAdmin: i === 0, createdAt: nowIso };
      db.users[u.id] = u;
      return u;
    });

    const COMMENTS = ['内枠の先行馬が有利な馬場', '前走の内容から巻き返しに期待', '人気薄の逃げ馬が面白い', '堅く収まりそう', '荒れると見て手広く'];
  for (const race of Object.values(db.races)) {
    if (race.raceNo < 9) continue;
    for (const u of users) {
      if (rnd() < 0.2) continue;
      const pool = [...race.entries].sort((a, b) => ((a.ninki ?? rnd() * 10) + rnd() * 6) - ((b.ninki ?? rnd() * 10) + rnd() * 6));
      const marks = {};
      ['◎', '○', '▲', '△', '△'].forEach((m, i) => { marks[entryKey(pool[i])] = m; });
      const [h, t1, t2, t3] = pool.map((e) => e.umaban);
      const tickets = [
        { type: 'tansho', mode: 'form', cols: [[h]], amount: 500 },
        { type: 'umaren', mode: 'form', cols: [[h], [t1, t2, t3]], amount: 300 },
        { type: 'sanrenpuku', mode: 'box', cols: [[h, t1, t2, t3]], amount: 100 },
      ].slice(0, race.drawFixed ? 1 + Math.floor(rnd() * 3) : 0);
      for (const t of tickets) t.points = judgeTicket(t, {}).points;
      db.predictions[`${race.id}:${u.id}`] = { raceId: race.id, userId: u.id, marks, tickets, comment: rnd() < 0.5 ? pick(COMMENTS) : '', updatedAt: nowIso };
    }
    // AI予想（オッズが出ているレース）と、リアクション
    const ai = race.drawFixed ? aiPredict(race.entries, race) : null;
    if (ai) {
      db.users.ai ||= { ...AI_USER, createdAt: nowIso };
      db.predictions[`${race.id}:ai`] = { raceId: race.id, userId: 'ai', ...ai, updatedAt: nowIso };
    }
    for (const p of Object.values(db.predictions)) {
      if (p.raceId === race.id && p.comment && rnd() < 0.6) p.reactions = { [pick(['👍', '🔥', '😂'])]: users.filter(() => rnd() < 0.5).map((u) => u.id) };
    }
    if (race.raceNo === 11) {
      const at = (min) => new Date(Date.parse(race.postAt) + min * 60000).toISOString();
      const past = race.postAt < nowIso;
      const talk = [
        [-95, 0, '朝から雨上がりで馬場は少し重そう'],
        [-40, 1, '【パドック】2番がいい雰囲気でした'],
        [-38, 1, '毛ヅヤぴかぴか'],
        [-30, 2, 'マジか、ちょっと買い足そうかな'],
        [-12, 0, '【オッズ】1番人気だいぶ売れてきたね'],
        ...(past ? [[4, 2, 'うおー差し届かず！'], [6, 1, '【感想】直線しびれた。また来週！']] : []),
      ];
      for (const [min, ui, text] of talk) db.comments.push({ id: newId(), raceId: race.id, userId: users[ui].id, text, createdAt: at(min) });
    }
  }
  return db;
}
