// GAS 版の API（Node 版 src/server.js と同じ道筋・同じ返り値）
// 画面からは google.script.run.api({ method, path, body, token }) で呼ばれる。
import { API_VERSION } from '../../src/bets.js';
import { config } from './config.js';
import { loadCore, withLock, readRaceFile, newId } from './store.js';
import * as scheduler from './scheduler.js';
import { normalizeTicket, normalizeConfidence, MARKS, UNIQUE_MARKS, BET_TYPES, ticketLabel, entryKey, isDrawFixed, migrateMarks } from '../../src/bets.js';
import { judgePrediction, ranking, recentHits, titlesFor } from '../../src/stats.js';
import { toggleReaction, reactionView } from '../../src/social.js';
import { summarizeRace, summarizeDates, buildHome } from '../../src/summary.js';
import { urls } from '../../src/sources/netkeiba.js';
import { jraG1Code } from '../../src/sources/jra.js';
import { todayJst } from '../../src/time.js';
import { publicProfileUser, memberProfile, memberList, validateProfileUpdate } from '../../src/profile.js';

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

// ---------- 認証（名前 + 暗証番号。ログイン状態は署名付きトークンを端末に保存） ----------
const hex = (bytes) => bytes.map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
const secret = () => PropertiesService.getScriptProperties().getProperty('SECRET') || 'kb';
const sign = (v) => Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(v, secret())).replace(/=+$/, '');

function hashPin(pin, salt) {
  let h = `${salt}:${pin}`;
  for (let i = 0; i < 300; i++) h = hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, `${salt}${h}`, Utilities.Charset.UTF_8));
  return h;
}

const TOKEN_DAYS = 180;
function makeToken(userId) {
  const v = `${userId}.${Date.now() + TOKEN_DAYS * 24 * 3600 * 1000}`;
  return `${v}.${sign(v)}`;
}

function userFromToken(core, token) {
  const [id, exp, sig] = String(token || '').split('.');
  if (!sig || sig !== sign(`${id}.${exp}`) || Number(exp) < Date.now()) return null;
  return core.users[id] || null;
}

const publicUser = (u) => publicProfileUser(u);
const isStarted = (race) => race.postAt && Date.now() >= new Date(race.postAt).getTime();

function loginTries(name, add) {
  const cache = CacheService.getScriptCache();
  const key = `login:${name}`;
  const n = Number(cache.get(key) || 0);
  if (add) cache.put(key, String(n + 1), 600);
  return n;
}

// ---------- 道筋 ----------
const routes = [];
const on = (method, pattern, opts, fn) => routes.push({ method, pattern, auth: opts.auth !== false, admin: !!opts.admin, fn });

on('POST', /^\/api\/login$/, { auth: false }, ({ body }) => {
  const name = String(body.name || '').trim().slice(0, 20);
  const pin = String(body.pin || '');
  if (!name || !/^\d{4,8}$/.test(pin)) fail(400, '名前と4〜8桁の暗証番号を入力してください');
  if (loginTries(name) >= 10) fail(429, 'しばらく待ってからやり直してください');
  return withLock((core) => {
    let user = Object.values(core.users).find((u) => u.name === name);
    if (user) {
      if (hashPin(pin, user.salt) !== user.pinHash) { loginTries(name, true); fail(401, '暗証番号が違います'); }
    } else {
      const pass = config.groupPasscode;
      if (pass && body.passcode !== pass) { loginTries(name, true); fail(401, '合言葉が違います', { needPasscode: true }); }
      const salt = newId();
      const admins = config.adminNames;
      const isAdmin = admins.length ? admins.includes(name) : Object.keys(core.users).length === 0;
      user = { id: newId(), name, salt, pinHash: hashPin(pin, salt), isAdmin, createdAt: new Date().toISOString() };
      core.users[user.id] = user;
    }
    return { user: publicUser({ ...user, isAdmin: user.isAdmin || config.adminNames.includes(user.name) }), token: makeToken(user.id) };
  });
});

on('POST', /^\/api\/logout$/, { auth: false }, () => ({ ok: true }));

on('GET', /^\/api\/me$/, { auth: false }, ({ user }) => ({
  user: publicUser(user),
  needPasscode: !!config.groupPasscode,
  reveal: config.reveal,
  apiVersion: API_VERSION,
  ai: config.aiEnabled,
  appUrl: config.appUrl,
  today: todayJst(),
  marks: MARKS, uniqueMarks: UNIQUE_MARKS, betTypes: BET_TYPES,
}));

function raceSummary(core, r, userId) {
  const preds = Object.values(core.predictions).filter((p) => p.raceId === r.id);
  return summarizeRace(r, preds, userId, core.comments.filter((c) => c.raceId === r.id).length);
}

on('GET', /^\/api\/dates$/, {}, ({ core }) => ({ dates: summarizeDates(Object.values(core.races)) }));

// 開催日の一覧と、その日のレースを1回で（画面を速く出すため）
on('GET', /^\/api\/home$/, {}, ({ core, query, user }) => {
  return { ...buildHome(Object.values(core.races), query.date, todayJst(), (r) => raceSummary(core, r, user.id)), hits: recentHits(core, todayJst()) };
});

on('GET', /^\/api\/races$/, {}, ({ core, query, user }) => {
  const date = String(query.date || todayJst());
  const races = Object.values(core.races).filter((r) => r.date === date)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => raceSummary(core, r, user.id));
  return { date, races };
});

/** 一覧用の要約に、ファイルの出馬表・結果を重ねて、レースの全部にする */
function fullRace(core, id) {
  const lite = core.races[id];
  if (!lite) return null;
  const file = readRaceFile(core, id) || {};
  const jk = core.meta?.jockeys || {};
  const entries = (file.entries || []).map((e) => (e.jockeyId && jk[e.jockeyId] ? { ...e, jockeyFull: jk[e.jockeyId] } : e));
  // G1 は JRA の過去の成績（過去10年の傾向）を付ける
  const code = lite.grade === 'G1' ? jraG1Code(lite.name) : null;
  const t = code && core.meta?.trends?.[code];
  const trend = t && Object.keys(t.years || {}).length ? { code, years: t.years } : undefined;
  return { ...lite, entries, result: file.result || lite.result, ...(trend ? { trend } : {}) };
}

on('GET', /^\/api\/races\/(\w+)$/, {}, ({ core, user, params }) => {
  const race = fullRace(core, params[0]);
  if (!race) fail(404, 'レースが見つかりません');
  const started = isStarted(race);
  const mine = core.predictions[`${race.id}:${user.id}`];
  const canSeeOthers = config.reveal === 'always' || started || (config.reveal === 'after-own' && !!mine);
  const all = Object.values(core.predictions).filter((p) => p.raceId === race.id);
  const visible = all.filter((p) => p.userId === user.id || canSeeOthers || p.userId === 'ai'); // AI予想は参考なのでいつでも見られる
  const predictions = visible.map((p) => {
    const marks = migrateMarks(p.marks, race.entries);
    const j = judgePrediction({ ...p, marks }, race);
    return {
      key: `${p.raceId}:${p.userId}`, reactions: reactionView(p.reactions, core.users, user.id),
      user: publicUser(core.users[p.userId]), marks, comment: p.comment, confidence: p.confidence || null, updatedAt: p.updatedAt,
      tickets: j.tickets.map((t) => ({ ...t, label: ticketLabel(t) })), invest: j.invest, ret: j.ret, settled: j.settled, honmei: j.honmei,
    };
  });
  const markSummary = {};
  for (const p of visible) {
    for (const [umaban, m] of Object.entries(migrateMarks(p.marks, race.entries))) {
      markSummary[umaban] ||= {};
      markSummary[umaban][m] = (markSummary[umaban][m] || 0) + 1;
    }
  }
  return {
    race: { ...race, sourceUrl: urls.page(race.id) },
    started,
    hiddenCount: all.length - visible.length,
    predictions,
    markSummary,
    comments: core.comments.filter((c) => c.raceId === race.id).map((c) => ({ ...c, reactions: reactionView(c.reactions, core.users, user.id), user: publicUser(core.users[c.userId]) })),
    sameDay: Object.values(core.races).filter((r) => r.date === race.date).sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, venue: r.venue, raceNo: r.raceNo })),
  };
});

on('PUT', /^\/api\/races\/(\w+)\/prediction$/, {}, ({ core: snapshot, user, params, body }) => {
  const id = params[0];
  const race = fullRace(snapshot, id);
  if (!race) fail(404, 'レースが見つかりません');
  if (isStarted(race) && !user.isAdmin) fail(400, '発走時刻を過ぎたので予想は変更できません');
  const marks = {};
  const used = new Set();
  const valid = new Set((race.entries || []).map(entryKey));
  // 画面を開いたあとに馬IDが分かった・枠順が決まったときのために、送られた鍵を今の出馬表の鍵に直してから確かめる
  for (const [umaban, m] of Object.entries(migrateMarks(body.marks || {}, race.entries || []))) {
    if (!MARKS.includes(m)) continue;
    if (valid.size && !valid.has(String(umaban))) continue;
    if (UNIQUE_MARKS.includes(m)) {
      if (used.has(m)) fail(400, `${m} は1頭だけにしてください`);
      used.add(m);
    }
    marks[umaban] = m;
  }
  let tickets;
  try { tickets = (body.tickets || []).slice(0, 50).map(normalizeTicket); } catch (e) { fail(400, e.message); }
  if (tickets.length && race.entries?.length && !isDrawFixed(race.entries)) fail(400, '買い目は枠順が決まってから作れます');
  const comment = String(body.comment || '').slice(0, 1000);
  const confidence = normalizeConfidence(body.confidence);
  return withLock((core) => {
    const key = `${id}:${user.id}`;
    if (!Object.keys(marks).length && !tickets.length && !comment.trim()) delete core.predictions[key];
    else core.predictions[key] = { raceId: id, userId: user.id, marks, tickets, comment, ...(confidence ? { confidence } : {}), updatedAt: new Date().toISOString(), ...(core.predictions[key]?.reactions ? { reactions: core.predictions[key].reactions } : {}) };
    return { ok: true };
  });
});

// みんなが押せる「オッズ更新」（同じレースは1分に1回まで）
on('POST', /^\/api\/races\/(\w+)\/odds$/, {}, ({ core, params }) => {
  const id = params[0];
  const r = core.races[id];
  if (!r) fail(404, 'レースが見つかりません');
  if (r.result?.confirmed) fail(400, '結果が確定したレースです');
  let drew = false;
  // 枠順がまだのときは、先に枠順を見に行く（netkeiba → だめなら JRA 公式の出馬表）
  if (r.hasEntries && !r.drawFixed && (!r.jraCardAt || Date.now() - new Date(r.jraCardAt).getTime() > 60 * 1000)) {
    try { scheduler.fetchShutuba(id); } catch (e) { /* JRA を見る */ }
    if (!loadCore().races[id]?.drawFixed) {
      try {
        const c = loadCore();
        // リンク集めは JRA へ何回か取りに行くので、10分に1回まで
        if (!c.races[id]?.jraCard && (!c.meta.jraLinksAt || Date.now() - new Date(c.meta.jraLinksAt).getTime() > 10 * 60 * 1000)) scheduler.fetchJraLinks();
        scheduler.fetchJraCard(id);
      } catch (e) { /* オッズだけ取る */ }
    }
    drew = !!loadCore().races[id]?.drawFixed;
  }
  if (drew) return { ok: true, updated: true, drawn: true, message: '枠順が決まりました。出馬表を更新しました' };
  const last = r.oddsUpdatedAt ? Date.now() - new Date(r.oddsUpdatedAt).getTime() : Infinity;
  if (last < 60 * 1000) return { ok: true, skipped: true, message: 'さっき更新したばかりです。少し待ってからどうぞ' };
  let got = false;
  try {
    // 予想オッズ（発売前・枠順確定前も）・本当のオッズはオッズAPIから。取れなければ出馬表を取り直す
    if (r.hasEntries) got = scheduler.fetchOdds(id);
    if (!got) got = scheduler.fetchShutuba(id);
  } catch (e) {
    fail(502, `オッズを取れませんでした（${e.message || e}）`);
  }
  return { ok: true, updated: got, message: got ? 'オッズを更新しました' : 'まだオッズが出ていません' };
});

on('POST', /^\/api\/races\/(\w+)\/comments$/, {}, ({ user, params, body }) => {
  const text = String(body.text || '').trim().slice(0, 500);
  if (!text) fail(400, 'コメントを入力してください');
  return withLock((core) => {
    if (!core.races[params[0]]) fail(404, 'レースが見つかりません');
    const c = { id: newId(), raceId: params[0], userId: user.id, text, createdAt: new Date().toISOString() };
    core.comments.push(c);
    return { ok: true, id: c.id, createdAt: c.createdAt };
  });
});

// リアクション（予想・コメント）。もう一度押すと外れる
on('POST', /^\/api\/reactions$/, {}, ({ user, body }) => withLock((core) => {
  const target = body.kind === 'pred' ? core.predictions[String(body.id)] : body.kind === 'comment' ? core.comments.find((c) => c.id === body.id) : null;
  if (!target) fail(404, '見つかりません（消された可能性があります）');
  try { toggleReaction(target, body.emoji, user.id); } catch (e) { fail(400, e.message); }
  return { reactions: reactionView(target.reactions, core.users, user.id) };
}));

on('DELETE', /^\/api\/comments\/(\w+)$/, {}, ({ user, params }) => withLock((core) => {
  const c = core.comments.find((x) => x.id === params[0]);
  if (!c) fail(404, 'コメントが見つかりません');
  if (c.userId !== user.id && !user.isAdmin) fail(403, '自分のコメントだけ消せます');
  core.comments = core.comments.filter((x) => x !== c);
  return { ok: true };
}));

on('GET', /^\/api\/ranking$/, {}, ({ core, query }) => {
  const period = String(query.period || 'all');
  return { period, rows: ranking(core, period), titles: titlesFor(ranking(core, 'all')) };
});

// ---------- メンバー・マイページ ----------
on('GET', /^\/api\/members$/, {}, ({ core }) => ({
  members: memberList(core).map((m) => ({ ...m, isAdmin: m.isAdmin || config.adminNames.includes(m.name) })),
}));

on('GET', /^\/api\/users\/(\w+)$/, {}, ({ core, params, user }) => {
  const prof = memberProfile(core, params[0], { viewerId: user.id, today: todayJst() });
  if (!prof) fail(404, 'メンバーが見つかりません');
  prof.user.isAdmin = prof.user.isAdmin || config.adminNames.includes(prof.user.name);
  return prof;
});

on('PUT', /^\/api\/me$/, {}, ({ user, body }) => withLock((core) => {
  const me = core.users[user.id];
  let changes;
  try { changes = validateProfileUpdate(body, core.users, me); } catch (e) { fail(400, e.message); }
  if (body.newPin != null) {
    if (!/^\d{4,8}$/.test(String(body.newPin))) fail(400, '新しい暗証番号は4〜8桁の数字にしてください');
    if (hashPin(String(body.pin || ''), me.salt) !== me.pinHash) fail(400, '今の暗証番号が違います');
    me.pinHash = hashPin(String(body.newPin), me.salt);
  }
  Object.assign(me, changes);
  return { user: publicUser({ ...me, isAdmin: me.isAdmin || config.adminNames.includes(me.name) }) };
}));

// ---------- 管理 ----------
on('GET', /^\/api\/admin\/status$/, { admin: true }, ({ core }) => ({
  fetchEnabled: config.fetchEnabled,
  log: core.meta.fetchLog.slice(0, 50),
  pending: scheduler.planJobs(core).slice(0, 30),
  users: Object.values(core.users).map((u) => publicUser({ ...u, isAdmin: u.isAdmin || config.adminNames.includes(u.name) })),
}));

on('POST', /^\/api\/admin\/fetch$/, { admin: true }, ({ body }) => {
  const { kind, date, id } = body;
  if (kind === 'list') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) fail(400, '日付を YYYY-MM-DD で指定してください');
    const n = scheduler.fetchRaceList(date);
    return { ok: true, message: `${date} のレースを ${n} 件取得しました` };
  }
  if (kind === 'jra') {
    // JRA 公式「特別レース登録馬」をまとめて取り直す
    const n = scheduler.fetchJraIndex();
    const ids = Object.keys(loadCore().meta.jra || {});
    let got = 0;
    for (const x of ids) { try { if (scheduler.fetchJraRace(x)) got++; } catch (e) { /* 次へ */ } }
    return { ok: true, message: `JRA の特別レース登録馬: ${n} レースを確認、${got} レースに登録馬を入れました` };
  }
  if (!/^\d{12}$/.test(id || '')) fail(400, 'race_id（12桁）を指定してください');
  if (!loadCore().races[id]) {
    // 一覧に無いレースでも、出馬表から登録できるようにする
    if (kind !== 'all' && kind !== 'shutuba') fail(400, '先に出馬表を取得してください');
  }
  const soft = (fn) => { try { fn(); } catch (e) { /* 出ていないものは飛ばす */ } };
  if (kind === 'shutuba') scheduler.fetchShutuba(id);
  else if (kind === 'odds') scheduler.fetchOdds(id);
  else if (kind === 'result') scheduler.fetchResult(id);
  else if (kind === 'past') scheduler.fetchPast(id);
  else if (kind === 'all') {
    scheduler.fetchShutuba(id);
    soft(() => scheduler.fetchOdds(id));
    soft(() => scheduler.fetchPast(id));
    soft(() => scheduler.fetchResult(id));
  } else fail(400, 'kind が正しくありません');
  return { ok: true, message: '取得しました' };
});

on('POST', /^\/api\/admin\/probe$/, { admin: true }, ({ body }) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) fail(400, '日付を YYYY-MM-DD で指定してください');
  return { report: scheduler.probeReport(body.date) };
});

on('POST', /^\/api\/admin\/users\/(\w+)\/reset-pin$/, { admin: true }, ({ params, body }) => {
  const pin = String(body.pin || '');
  if (!/^\d{4,8}$/.test(pin)) fail(400, '4〜8桁の数字にしてください');
  return withLock((core) => {
    const u = core.users[params[0]];
    if (!u) fail(404, '利用者が見つかりません');
    u.salt = newId();
    u.pinHash = hashPin(pin, u.salt);
    return { ok: true };
  });
});

// ---------- 入口 ----------
function parseQuery(qs) {
  const out = {};
  for (const part of (qs || '').split('&')) {
    if (!part) continue;
    const [k, v = ''] = part.split('=');
    out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
  }
  return out;
}

/** @returns {{status:number, data:object}} */
export function handle(req) {
  const method = String(req?.method || 'GET').toUpperCase();
  const [path, qs] = String(req?.path || '').split('?');
  const route = routes.find((r) => r.method === method && r.pattern.test(path));
  if (!route) return { status: 404, data: { error: '見つかりません' } };
  try {
    const core = loadCore();
    const found = userFromToken(core, req.token);
    // スクリプト プロパティ ADMIN_NAMES に書いた名前は、あとからでも管理者になる
    const user = found && { ...found, isAdmin: !!found.isAdmin || config.adminNames.includes(found.name) };
    if (route.auth && !user) return { status: 401, data: { error: 'ログインしてください' } };
    if (route.admin && !user.isAdmin) return { status: 403, data: { error: '管理者だけが使えます' } };
    const params = route.pattern.exec(path).slice(1);
    const data = route.fn({ core, user, token: req.token, params, query: parseQuery(qs), body: req.body || {} });
    return { status: 200, data };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, data: { error: e.message, ...(e.extra || {}) } };
    console.error(e && e.stack || e);
    return { status: 500, data: { error: (e && e.message) || 'エラーが起きました' } };
  }
}
