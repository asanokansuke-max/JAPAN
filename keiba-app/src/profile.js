// マイページ・メンバーのページ（サーバー・GAS・プレビューで共用）
import { judgePrediction, ranking, titlesFor, analyzeUser } from './stats.js';
import { BET_TYPES } from './bets.js';

export const PROFILE_COLORS = ['#ffd23f', '#3fa9f5', '#ff4f8b', '#12b76a', '#9b6bff', '#ff9f1c', '#00b8d9', '#e8590c', '#495057'];

/** 画面に出してよい利用者の情報 */
export const publicProfileUser = (u) => u && {
  id: u.id, name: u.name, isAdmin: !!u.isAdmin, color: u.color || null, bio: u.bio || '', since: u.createdAt || null, bot: !!u.bot,
};

const EMPTY = { races: 0, invest: 0, ret: 0, profit: 0, recovery: null, hitRate: null, hitRaces: 0, ticketRaces: 0, honmei: 0, honmeiWin: 0, honmeiTop3: 0, honmeiWinRate: null, honmeiTop3Rate: null, bestPay: 0, bestRace: null };

const monthsBack = (now, n) => {
  const out = [];
  const [y, m] = now.slice(0, 7).split('-').map(Number);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
};

// ◎の馬: 馬番なら結果の着順表から名前を、馬名の鍵ならそのまま
function honmeiOf(marks, race) {
  const key = Object.entries(marks || {}).find(([, m]) => m === '◎')?.[0];
  if (!key) return null;
  if (/^\d+$/.test(key)) {
    const row = race.result?.order?.find((o) => o.umaban === Number(key));
    const e = race.entries?.find((x) => x.umaban === Number(key));
    return { umaban: Number(key), name: row?.name || e?.name || '', rank: row?.rank ?? null };
  }
  if (key.startsWith('n:')) return { umaban: null, name: key.slice(2), rank: null };
  const e = race.entries?.find((x) => x.horseId === key.slice(2));
  return { umaban: null, name: e?.name || '', rank: null };
}

/**
 * メンバー1人のページ
 *  - 他の人の、まだ発走していないレースの予想は中身を出さない（件数だけ）
 *  - today: 'YYYY-MM-DD'（日本時間）、now: ISO 時刻
 */
export function memberProfile(db, userId, { viewerId, now = new Date().toISOString(), today = now.slice(0, 10), limit = 40 } = {}) {
  const user = db.users[userId];
  if (!user) return null;
  const own = viewerId === userId;
  const statsFor = (period) => ({ ...EMPTY, ...(ranking(db, period).find((r) => r.userId === userId) || {}) });

  let pending = 0;
  const history = [];
  for (const p of Object.values(db.predictions)) {
    if (p.userId !== userId) continue;
    const race = db.races[p.raceId];
    if (!race) continue;
    const started = !!race.result?.confirmed || (!!race.postAt && race.postAt <= now);
    if (!own && !started) { pending++; continue; }
    const j = judgePrediction(p, race);
    history.push({
      race: { id: race.id, date: race.date, venue: race.venue, raceNo: race.raceNo, name: race.name, grade: race.grade || '', postAt: race.postAt || null },
      settled: j.settled, started,
      invest: j.invest, ret: j.ret, hit: j.settled && j.ret > 0,
      tickets: j.tickets.length, marks: Object.keys(p.marks || {}).length,
      honmei: honmeiOf(p.marks, race),
      comment: p.comment || '',
    });
  }
  history.sort((a, b) => (b.race.date || '').localeCompare(a.race.date || '') || (b.race.postAt || '').localeCompare(a.race.postAt || ''));

  const monthly = monthsBack(today, 6).map((m) => {
    const s = statsFor(m);
    return { month: m, races: s.races, invest: s.invest, ret: s.ret, profit: s.profit };
  });

  const allRows = ranking(db, 'all');
  return {
    user: publicProfileUser(user),
    titles: titlesFor(allRows)[userId] || [],
    analysis: analyzeUser(db, userId, Object.fromEntries(Object.entries(BET_TYPES).map(([k, v]) => [k, v.label]))),
    own,
    stats: { all: statsFor('all'), year: statsFor(today.slice(0, 4)), month: statsFor(today.slice(0, 7)) },
    monthly,
    history: history.slice(0, limit),
    historyTotal: history.length,
    pending,
    comments: (db.comments || []).filter((c) => c.userId === userId).length,
  };
}

/** メンバー一覧（全期間の成績つき） */
export function memberList(db) {
  const all = ranking(db, 'all');
  const rows = new Map(all.map((r) => [r.userId, r]));
  const titles = titlesFor(all);
  const count = {};
  for (const p of Object.values(db.predictions)) count[p.userId] = (count[p.userId] || 0) + 1;
  return Object.values(db.users)
    .map((u) => {
      const r = rows.get(u.id) || EMPTY;
      return { ...publicProfileUser(u), predictions: count[u.id] || 0, races: r.races, profit: r.profit, recovery: r.recovery, hitRate: r.hitRate, titles: titles[u.id] || [] };
    })
    .sort((a, b) => b.predictions - a.predictions || a.name.localeCompare(b.name, 'ja'));
}

/** マイページの設定の変更を確かめて、変える値だけを返す（暗証番号は別に扱う） */
export function validateProfileUpdate(body, users, me) {
  const out = {};
  if (body.name != null) {
    const name = String(body.name).trim().slice(0, 20);
    if (!name) throw new Error('名前を入れてください');
    if (name !== me.name && Object.values(users).some((u) => u.id !== me.id && u.name === name)) throw new Error('その名前はもう使われています');
    out.name = name;
  }
  if (body.bio != null) out.bio = String(body.bio).replace(/\s+/g, ' ').trim().slice(0, 60);
  if (body.color != null) {
    if (body.color && !PROFILE_COLORS.includes(body.color)) throw new Error('色が正しくありません');
    out.color = body.color || null;
  }
  return out;
}
