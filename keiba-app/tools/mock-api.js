// プレビュー用: サーバーの API をブラウザ内で再現する（デモデータ・保存はページ内だけ）
import { API_VERSION } from '../src/bets.js';
import { todayJst } from '../src/time.js';
import { BET_TYPES, MARKS, UNIQUE_MARKS, normalizeTicket, normalizeConfidence, ticketLabel, isDrawFixed, migrateMarks } from '../src/bets.js';
import { judgePrediction, ranking, recentHits, titlesFor } from '../src/stats.js';
import { toggleReaction, reactionView } from '../src/social.js';
import { makeDemoData } from '../src/demo-data.js';
import { summarizeRace, summarizeDates, buildHome } from '../src/summary.js';
import { publicProfileUser, memberProfile, memberList, validateProfileUpdate } from '../src/profile.js';

let n = 0;
const newId = () => `p${Date.now().toString(36)}${(n++).toString(36)}`;
const db = makeDemoData({ today: todayJst(), newId });
db.meta = {
  fetchLog: [
    { at: new Date().toISOString(), level: 'info', message: 'プレビューでは自動取得は動きません（架空のデモデータ）' },
  ],
};
let me = Object.values(db.users)[0];
const pub = (u) => publicProfileUser(u);
const started = (r) => r.postAt && Date.now() >= new Date(r.postAt).getTime();

function routeApi(method, path, body) {
  const url = new URL(path, 'http://x');
  const p = url.pathname;
  const err = (status, error) => ({ status, data: { error } });
  if (p === '/api/me' && method !== 'PUT') return { data: { user: pub(me), needPasscode: false, reveal: 'after-own', apiVersion: API_VERSION, ai: true, today: todayJst(), marks: MARKS, uniqueMarks: UNIQUE_MARKS, betTypes: BET_TYPES } };
  if (p === '/api/login') {
    const name = String(body.name || '').trim();
    if (!name || !/^\d{4,8}$/.test(body.pin || '')) return err(400, '名前と4〜8桁の暗証番号を入力してください');
    let u = Object.values(db.users).find((x) => x.name === name);
    if (u && u.pin && u.pin !== body.pin) return err(401, '暗証番号が違います');
    if (!u) { u = { id: newId(), name, pin: body.pin, isAdmin: false }; db.users[u.id] = u; }
    me = u;
    return { data: { user: pub(u) } };
  }
  if (p === '/api/logout') { me = null; return { data: { ok: true } }; }
  if (!me) return err(401, 'ログインしてください');

  if (p === '/api/dates') {
    return { data: { dates: summarizeDates(Object.values(db.races)) } };
  }
  if (p === '/api/home') {
    return { data: { ...buildHome(Object.values(db.races), url.searchParams.get('date'), todayJst(), (r) => {
      const preds = Object.values(db.predictions).filter((x) => x.raceId === r.id);
      return summarizeRace(r, preds, me.id, db.comments.filter((c) => c.raceId === r.id).length);
    }), hits: recentHits(db, todayJst()) } };
  }
  if (p === '/api/races') {
    const date = url.searchParams.get('date');
    const races = Object.values(db.races).filter((r) => r.date === date).sort((a, b) => a.id.localeCompare(b.id)).map((r) => {
      const preds = Object.values(db.predictions).filter((x) => x.raceId === r.id);
      return summarizeRace(r, preds, me.id, db.comments.filter((c) => c.raceId === r.id).length);
    });
    return { data: { date, races } };
  }
  let m = /^\/api\/races\/(\w+)$/.exec(p);
  if (m) {
    const race = db.races[m[1]];
    if (!race) return err(404, 'レースが見つかりません');
    const mine = db.predictions[`${race.id}:${me.id}`];
    const canSee = started(race) || !!mine;
    const all = Object.values(db.predictions).filter((x) => x.raceId === race.id);
    const visible = all.filter((x) => x.userId === me.id || canSee || x.userId === 'ai');
    const markSummary = {};
    for (const x of visible) for (const [u, mk] of Object.entries(migrateMarks(x.marks, race.entries))) { markSummary[u] ||= {}; markSummary[u][mk] = (markSummary[u][mk] || 0) + 1; }
    return { data: {
      race: { ...race, sourceUrl: `https://race.netkeiba.com/race/shutuba.html?race_id=${race.id}` },
      started: started(race), hiddenCount: all.length - visible.length, markSummary,
      predictions: visible.map((x) => { const marks = migrateMarks(x.marks, race.entries); const j = judgePrediction({ ...x, marks }, race); return { key: `${x.raceId}:${x.userId}`, reactions: reactionView(x.reactions, db.users, me.id), user: pub(db.users[x.userId]), marks, comment: x.comment, confidence: x.confidence || null, updatedAt: x.updatedAt, tickets: j.tickets.map((t) => ({ ...t, label: ticketLabel(t) })), invest: j.invest, ret: j.ret, settled: j.settled }; }),
      comments: db.comments.filter((c) => c.raceId === race.id).map((c) => ({ ...c, reactions: reactionView(c.reactions, db.users, me.id), user: pub(db.users[c.userId]) })),
      sameDay: Object.values(db.races).filter((r) => r.date === race.date).map((r) => ({ id: r.id, venue: r.venue, raceNo: r.raceNo })),
    } };
  }
  m = /^\/api\/races\/(\w+)\/prediction$/.exec(p);
  if (m && method === 'PUT') {
    const race = db.races[m[1]];
    if (started(race) && !me.isAdmin) return err(400, '発走時刻を過ぎたので予想は変更できません');
    try {
      const tickets = (body.tickets || []).map(normalizeTicket);
      if (tickets.length && race.entries?.length && !isDrawFixed(race.entries)) return err(400, '買い目は枠順が決まってから作れます');
      db.predictions[`${race.id}:${me.id}`] = { raceId: race.id, userId: me.id, marks: body.marks || {}, tickets, comment: body.comment || '', ...(normalizeConfidence(body.confidence) ? { confidence: normalizeConfidence(body.confidence) } : {}), updatedAt: new Date().toISOString() };
    } catch (e) { return err(400, e.message); }
    return { data: { ok: true } };
  }
  m = /^\/api\/races\/(\w+)\/odds$/.exec(p);
  if (m && method === 'POST') {
    // 画面確認用: オッズを少し動かす
    const race = db.races[m[1]];
    for (const e of race?.entries || []) if (e.odds) e.odds = Math.max(1.1, Math.round(e.odds * (0.85 + Math.random() * 0.3) * 10) / 10);
    [...(race?.entries || [])].filter((e) => e.odds).sort((a, b) => a.odds - b.odds).forEach((e, i) => { e.ninki = i + 1; });
    if (race) race.oddsUpdatedAt = new Date().toISOString();
    return { data: { ok: true, updated: true, message: 'オッズを更新しました' } };
  }
  m = /^\/api\/races\/(\w+)\/comments$/.exec(p);
  if (m) {
    if (!String(body.text || '').trim()) return err(400, 'コメントを入力してください');
    const c = { id: newId(), raceId: m[1], userId: me.id, text: String(body.text).trim(), createdAt: new Date().toISOString() };
    db.comments.push(c);
    return { data: { ok: true, id: c.id, createdAt: c.createdAt } };
  }
  if (p === '/api/reactions' && method === 'POST') {
    const t = body.kind === 'pred' ? db.predictions[body.id] : db.comments.find((c) => c.id === body.id);
    if (!t) return err(404, '見つかりません');
    try { toggleReaction(t, body.emoji, me.id); } catch (e) { return err(400, e.message); }
    return { data: { reactions: reactionView(t.reactions, db.users, me.id) } };
  }
  m = /^\/api\/comments\/(\w+)$/.exec(p);
  if (m) { db.comments = db.comments.filter((c) => c.id !== m[1]); return { data: { ok: true } }; }
  if (p === '/api/members') return { data: { members: memberList(db) } };
  m = /^\/api\/users\/(\w+)$/.exec(p);
  if (m) { const prof = memberProfile(db, m[1], { viewerId: me.id, today: todayJst() }); return prof ? { data: prof } : err(404, 'メンバーが見つかりません'); }
  if (p === '/api/me' && method === 'PUT') {
    try {
      const changes = validateProfileUpdate(body || {}, db.users, me);
      if (body.newPin != null) {
        if (!/^\d{4,8}$/.test(String(body.newPin))) return err(400, '新しい暗証番号は4〜8桁の数字にしてください');
        if (me.pin && me.pin !== String(body.pin || '')) return err(400, '今の暗証番号が違います');
        me.pin = String(body.newPin);
      }
      Object.assign(me, changes);
    } catch (e) { return err(400, e.message); }
    return { data: { user: pub(me) } };
  }
  if (p === '/api/ranking') { const period = url.searchParams.get('period') || 'all'; return { data: { period, rows: ranking(db, period), titles: titlesFor(ranking(db, 'all')) } }; }
  if (p === '/api/admin/status') return { data: { fetchEnabled: false, log: db.meta.fetchLog, pending: [], users: Object.values(db.users).map(pub) } };
  if (p.startsWith('/api/admin/')) return { data: { ok: true, message: 'プレビューでは取得できません' } };
  return err(404, 'not found');
}

const realFetch = window.fetch.bind(window);
window.fetch = async (path, opts = {}) => {
  if (typeof path !== 'string' || !path.startsWith('/api/')) return realFetch(path, opts);
  const { status = 200, data } = routeApi(opts.method || 'GET', path, opts.body ? JSON.parse(opts.body) : {});
  // 本番（GAS）の待ち時間に少し近づけて、読み込み中の表示を確かめられるようにする
  await new Promise((r) => setTimeout(r, opts.method && opts.method !== 'GET' ? 700 : 350));
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
};
// プレビューの枠では confirm/prompt が使えないので置き換える
window.confirm = () => true;
window.prompt = () => null;
