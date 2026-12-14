// デモ用データを作る（架空の馬・レース）。自動取得なしで画面を試すときに使う。
//   DATA_DIR=./demo-data npm run demo
//   DATA_DIR=./demo-data FETCH_ENABLED=0 npm start
// メンバー: たろう / はなこ / じろう（暗証番号はすべて 1234、たろうが管理者）
import crypto from 'node:crypto';
import { load, flush, getDb } from './store.js';
import { todayJst, addDays, postAtIso } from './time.js';
import { judgeTicket } from './bets.js';

load();
const db = getDb();
db.users = {}; db.races = {}; db.predictions = {}; db.comments = [];
db.meta = { fetchLog: [], listFetchedAt: {} };

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

const A = ['サクラ', 'ミライ', 'ハヤテ', 'ソラノ', 'ヒカリ', 'カゼノ', 'ユメノ', 'ホシノ', 'アオイ', 'キタノ', 'シロガネ', 'アカツキ'];
const B = ['アロー', 'ブレイブ', 'キセキ', 'スター', 'ダンサー', 'クラウン', 'ウイング', 'ハート', 'ロード', 'ソング', 'ジェット', 'ルビー'];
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
      weight: pick([54, 55, 56, 57, 58]), jockey: pick(JOCKEYS), trainer: pick(TRAINERS),
      bodyWeight: `${440 + Math.floor(rnd() * 70)}(${pick(['+2', '-4', '0', '+6', '-2'])})`,
      strength: rnd(),
    });
  }
  const ranked = [...entries].sort((a, b) => b.strength - a.strength);
  ranked.forEach((e, i) => { e.ninki = i + 1; e.odds = Math.round((1.8 + i * i * 0.9 + rnd() * 2) * 10) / 10; });
  return entries;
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
    payouts, confirmed: true, fetchedAt: new Date().toISOString(),
  };
}

const RACE_NAMES = ['2歳未勝利', '2歳未勝利', '3歳以上1勝クラス', '2歳新馬', '3歳以上1勝クラス', '3歳以上2勝クラス', '3歳以上2勝クラス', '3歳以上3勝クラス'];
const today = todayJst();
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
      const past = postAtIso(date, startTime) < new Date().toISOString();
      db.races[id] = {
        id, date, venue, venueCode: code, raceNo: no, kai: 5, day: di * 2 + 3, name, grade, startTime,
        postAt: postAtIso(date, startTime), course: `${surface}${dist}m`, surface: surface === 'ダ' ? 'ダート' : '芝', distance: dist,
        headcount: n, weather: '晴', baba: '良',
        entries: entries.map(({ strength, ...e }) => e),
        entriesUpdatedAt: new Date().toISOString(), oddsUpdatedAt: new Date().toISOString(),
        ...(past ? { result: makeResult(entries) } : {}),
      };
    }
  }
});

const users = ['たろう', 'はなこ', 'じろう'].map((name, i) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const u = { id: crypto.randomBytes(8).toString('hex'), name, salt, pinHash: crypto.scryptSync('1234', salt, 32).toString('hex'), isAdmin: i === 0, createdAt: new Date().toISOString() };
  db.users[u.id] = u;
  return u;
});

const COMMENTS = ['内枠の先行馬が有利な馬場', '前走の内容から巻き返しに期待', '人気薄の逃げ馬が面白い', '堅く収まりそう', '荒れると見て手広く'];
for (const race of Object.values(db.races)) {
  if (race.raceNo < 9) continue;
  for (const u of users) {
    if (rnd() < 0.2) continue;
    const pool = [...race.entries].sort((a, b) => (a.ninki + rnd() * 6) - (b.ninki + rnd() * 6));
    const marks = {};
    ['◎', '○', '▲', '△', '△'].forEach((m, i) => { marks[pool[i].umaban] = m; });
    const [h, t1, t2, t3] = pool.map((e) => e.umaban);
    const tickets = [
      { type: 'tansho', mode: 'form', cols: [[h]], amount: 500 },
      { type: 'umaren', mode: 'form', cols: [[h], [t1, t2, t3]], amount: 300 },
      { type: 'sanrenpuku', mode: 'box', cols: [[h, t1, t2, t3]], amount: 100 },
    ].slice(0, 1 + Math.floor(rnd() * 3));
    for (const t of tickets) t.points = judgeTicket(t, {}).points;
    db.predictions[`${race.id}:${u.id}`] = { raceId: race.id, userId: u.id, marks, tickets, comment: rnd() < 0.5 ? pick(COMMENTS) : '', updatedAt: new Date().toISOString() };
  }
  if (race.raceNo === 11) {
    db.comments.push({ id: crypto.randomBytes(8).toString('hex'), raceId: race.id, userId: users[1].id, text: 'パドックで2番がいい雰囲気でした', createdAt: new Date().toISOString() });
  }
}

flush();
console.log(`デモデータを作りました: レース ${Object.keys(db.races).length} 件、予想 ${Object.keys(db.predictions).length} 件`);
console.log('ログイン: たろう / はなこ / じろう（暗証番号 1234）');
