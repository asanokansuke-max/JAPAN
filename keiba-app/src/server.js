// ウェブサーバー（API + 画面の配信）
import { API_VERSION } from './bets.js';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import { load, flush, getDb, save, newId, secret } from './store.js';
import { normalizeTicket, normalizeConfidence, MARKS, UNIQUE_MARKS, BET_TYPES, ticketLabel, entryKey, isDrawFixed, migrateMarks } from './bets.js';
import { judgePrediction, ranking, recentHits, titlesFor } from './stats.js';
import { toggleReaction, reactionView } from './social.js';
import * as scheduler from './scheduler.js';
import { urls } from './sources/netkeiba.js';
import { todayJst } from './time.js';
import { summarizeRace, summarizeDates, buildHome } from './summary.js';
import { publicProfileUser, memberProfile, memberList, validateProfileUpdate } from './profile.js';

load();
const SECRET = secret();
const app = express();
app.use(express.json({ limit: '200kb' }));

// ---------- 認証（名前 + 暗証番号。初回登録だけ合言葉が必要） ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');

function setSession(res, userId) {
  const exp = Date.now() + 90 * 24 * 3600 * 1000;
  const v = `${userId}.${exp}`;
  res.cookie('sid', `${v}.${sign(v)}`, { httpOnly: true, sameSite: 'lax', maxAge: 90 * 24 * 3600 * 1000, secure: !!process.env.COOKIE_SECURE });
}

function currentUser(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('sid='))?.slice(4);
  if (!raw) return null;
  const [id, exp, sig] = decodeURIComponent(raw).split('.');
  if (!sig || sig.length !== sign(`${id}.${exp}`).length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(`${id}.${exp}`)))) return null;
  if (Number(exp) < Date.now()) return null;
  return getDb().users[id] || null;
}

const auth = (req, res, next) => {
  req.user = currentUser(req);
  if (!req.user) return res.status(401).json({ error: 'ログインしてください' });
  next();
};
const adminOnly = (req, res, next) => (req.user?.isAdmin ? next() : res.status(403).json({ error: '管理者だけが使えます' }));
const publicUser = (u) => publicProfileUser(u);
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));

const loginTries = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const t = loginTries.get(ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 10 * 60 * 1000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ error: 'しばらく待ってからやり直してください' });

  const name = String(req.body.name || '').trim().slice(0, 20);
  const pin = String(req.body.pin || '');
  if (!name || !/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: '名前と4〜8桁の暗証番号を入力してください' });
  const db = getDb();
  let user = Object.values(db.users).find((u) => u.name === name);
  if (user) {
    if (hashPin(pin, user.salt) !== user.pinHash) {
      t.n++; loginTries.set(ip, t);
      return res.status(401).json({ error: '暗証番号が違います' });
    }
  } else {
    if (config.groupPasscode && req.body.passcode !== config.groupPasscode) {
      t.n++; loginTries.set(ip, t);
      return res.status(401).json({ error: '合言葉が違います', needPasscode: true });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const isAdmin = config.adminNames.length ? config.adminNames.includes(name) : Object.keys(db.users).length === 0;
    user = { id: newId(), name, salt, pinHash: hashPin(pin, salt), isAdmin, createdAt: new Date().toISOString() };
    db.users[user.id] = user;
    save();
  }
  loginTries.delete(ip);
  setSession(res, user.id);
  res.json({ user: publicUser(user) });
});

app.post('/api/logout', (req, res) => { res.clearCookie('sid'); res.json({ ok: true }); });

app.get('/api/me', (req, res) => {
  const user = currentUser(req);
  res.json({
    user: publicUser(user),
    needPasscode: !!config.groupPasscode,
    reveal: config.reveal,
    apiVersion: API_VERSION,
    ai: false,
    today: todayJst(),
    marks: MARKS, uniqueMarks: UNIQUE_MARKS,
    betTypes: BET_TYPES,
  });
});

// ---------- レース ----------
const isStarted = (race) => race.postAt && Date.now() >= new Date(race.postAt).getTime();

function raceSummary(r, userId) {
  const db = getDb();
  const preds = Object.values(db.predictions).filter((p) => p.raceId === r.id);
  return summarizeRace(r, preds, userId, db.comments.filter((c) => c.raceId === r.id).length);
}

app.get('/api/dates', auth, (req, res) => {
  res.json({ dates: summarizeDates(Object.values(getDb().races)) });
});

// 開催日の一覧と、その日のレースを1回で（画面を速く出すため）
app.get('/api/home', auth, (req, res) => {
  res.json({ ...buildHome(Object.values(getDb().races), req.query.date, todayJst(), (r) => raceSummary(r, req.user.id)), hits: recentHits(getDb(), todayJst()) });
});

app.get('/api/races', auth, (req, res) => {
  const date = String(req.query.date || todayJst());
  const races = Object.values(getDb().races).filter((r) => r.date === date)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => raceSummary(r, req.user.id));
  res.json({ date, races });
});

app.get('/api/races/:id', auth, (req, res) => {
  const db = getDb();
  const race = db.races[req.params.id];
  if (!race) return res.status(404).json({ error: 'レースが見つかりません' });
  const started = isStarted(race);
  const mine = db.predictions[`${race.id}:${req.user.id}`];
  const canSeeOthers = config.reveal === 'always' || started || (config.reveal === 'after-own' && !!mine);

  const all = Object.values(db.predictions).filter((p) => p.raceId === race.id);
  const visible = all.filter((p) => p.userId === req.user.id || canSeeOthers || p.userId === 'ai'); // AI予想は参考なのでいつでも見られる
  const predictions = visible.map((p) => {
    const marks = migrateMarks(p.marks, race.entries);
    const j = judgePrediction({ ...p, marks }, race);
    return {
      key: `${p.raceId}:${p.userId}`, reactions: reactionView(p.reactions, db.users, req.user.id),
      user: publicUser(db.users[p.userId]), marks, comment: p.comment, confidence: p.confidence || null, updatedAt: p.updatedAt,
      tickets: j.tickets.map((t) => ({ ...t, label: ticketLabel(t) })), invest: j.invest, ret: j.ret, settled: j.settled, honmei: j.honmei,
    };
  });

  // みんなの印の集計（見られる範囲で）
  const markSummary = {};
  for (const p of visible) {
    for (const [umaban, m] of Object.entries(migrateMarks(p.marks, race.entries))) {
      markSummary[umaban] ||= {};
      markSummary[umaban][m] = (markSummary[umaban][m] || 0) + 1;
    }
  }

  res.json({
    race: { ...race, sourceUrl: urls.page(race.id) },
    started,
    hiddenCount: all.length - visible.length,
    predictions,
    markSummary,
    comments: db.comments.filter((c) => c.raceId === race.id)
      .map((c) => ({ ...c, reactions: reactionView(c.reactions, db.users, req.user.id), user: publicUser(db.users[c.userId]) })),
    // 同じ日のレース（前後のレースへの移動用。もう1回呼ばなくて済むように）
    sameDay: Object.values(db.races).filter((r) => r.date === race.date).sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, venue: r.venue, raceNo: r.raceNo })),
  });
});

app.put('/api/races/:id/prediction', auth, wrap((req, res) => {
  const db = getDb();
  const race = db.races[req.params.id];
  if (!race) throw new Error('レースが見つかりません');
  if (isStarted(race) && !req.user.isAdmin) throw new Error('発走時刻を過ぎたので予想は変更できません');

  const marks = {};
  const used = new Set();
  const valid = new Set((race.entries || []).map(entryKey));
  // 画面を開いたあとに馬IDが分かった・枠順が決まったときのために、送られた鍵を今の出馬表の鍵に直してから確かめる
  for (const [umaban, m] of Object.entries(migrateMarks(req.body.marks || {}, race.entries || []))) {
    if (!MARKS.includes(m)) continue;
    if (valid.size && !valid.has(String(umaban))) continue;
    if (UNIQUE_MARKS.includes(m)) {
      if (used.has(m)) throw new Error(`${m} は1頭だけにしてください`);
      used.add(m);
    }
    marks[umaban] = m;
  }
  const tickets = (req.body.tickets || []).slice(0, 50).map(normalizeTicket);
  if (tickets.length && race.entries?.length && !isDrawFixed(race.entries)) throw new Error('買い目は枠順が決まってから作れます');
  const comment = String(req.body.comment || '').slice(0, 1000);
  const confidence = normalizeConfidence(req.body.confidence);
  const key = `${race.id}:${req.user.id}`;
  if (!Object.keys(marks).length && !tickets.length && !comment.trim()) {
    delete db.predictions[key];
  } else {
    db.predictions[key] = { raceId: race.id, userId: req.user.id, marks, tickets, comment, ...(confidence ? { confidence } : {}), updatedAt: new Date().toISOString(), ...(db.predictions[key]?.reactions ? { reactions: db.predictions[key].reactions } : {}) };
  }
  save();
  res.json({ ok: true });
}));

app.post('/api/reactions', auth, wrap((req, res) => {
  const db = getDb();
  const b = req.body || {};
  const target = b.kind === 'pred' ? db.predictions[String(b.id)] : b.kind === 'comment' ? db.comments.find((c) => c.id === b.id) : null;
  if (!target) return res.status(404).json({ error: '見つかりません（消された可能性があります）' });
  toggleReaction(target, b.emoji, req.user.id);
  save();
  res.json({ reactions: reactionView(target.reactions, db.users, req.user.id) });
}));

app.post('/api/races/:id/odds', auth, wrap(async (req, res) => {
  const r = getDb().races[req.params.id];
  if (!r) return res.status(404).json({ error: 'レースが見つかりません' });
  if (r.result?.confirmed) return res.status(400).json({ error: '結果が確定したレースです' });
  if (r.oddsUpdatedAt && Date.now() - new Date(r.oddsUpdatedAt).getTime() < 60 * 1000) return res.json({ ok: true, skipped: true, message: 'さっき更新したばかりです。少し待ってからどうぞ' });
  let got = false;
  try {
    if (r.drawFixed !== false && r.entries?.length) got = await scheduler.fetchOdds(r.id);
    if (!got) { await scheduler.fetchShutuba(r.id); got = getDb().races[r.id]?.entries?.some((e) => e.odds) || false; }
  } catch (e) {
    return res.status(502).json({ error: `オッズを取れませんでした（${e.message}）` });
  }
  res.json({ ok: true, updated: got, message: got ? 'オッズを更新しました' : 'まだオッズが出ていません' });
}));

app.post('/api/races/:id/comments', auth, wrap((req, res) => {
  const db = getDb();
  if (!db.races[req.params.id]) throw new Error('レースが見つかりません');
  const text = String(req.body.text || '').trim().slice(0, 500);
  if (!text) throw new Error('コメントを入力してください');
  const c = { id: newId(), raceId: req.params.id, userId: req.user.id, text, createdAt: new Date().toISOString() };
  db.comments.push(c);
  save();
  res.json({ ok: true, id: c.id, createdAt: c.createdAt });
}));

app.delete('/api/comments/:id', auth, wrap((req, res) => {
  const db = getDb();
  const c = db.comments.find((x) => x.id === req.params.id);
  if (!c) throw new Error('コメントが見つかりません');
  if (c.userId !== req.user.id && !req.user.isAdmin) throw new Error('自分のコメントだけ消せます');
  db.comments = db.comments.filter((x) => x !== c);
  save();
  res.json({ ok: true });
}));

app.get('/api/ranking', auth, (req, res) => {
  const period = String(req.query.period || 'all');
  res.json({ period, rows: ranking(getDb(), period), titles: titlesFor(ranking(getDb(), 'all')) });
});

// ---------- メンバー・マイページ ----------
app.get('/api/members', auth, (req, res) => res.json({ members: memberList(getDb()) }));

app.get('/api/users/:id', auth, (req, res) => {
  const prof = memberProfile(getDb(), req.params.id, { viewerId: req.user.id, today: todayJst() });
  if (!prof) return res.status(404).json({ error: 'メンバーが見つかりません' });
  res.json(prof);
});

app.put('/api/me', auth, wrap((req, res) => {
  const db = getDb();
  const me = db.users[req.user.id];
  const changes = validateProfileUpdate(req.body || {}, db.users, me);
  if (req.body?.newPin != null) {
    if (!/^\d{4,8}$/.test(String(req.body.newPin))) throw new Error('新しい暗証番号は4〜8桁の数字にしてください');
    if (hashPin(String(req.body.pin || ''), me.salt) !== me.pinHash) throw new Error('今の暗証番号が違います');
    me.pinHash = hashPin(String(req.body.newPin), me.salt);
  }
  Object.assign(me, changes);
  save();
  res.json({ user: publicUser(me) });
}));

// ---------- 管理 ----------
app.get('/api/admin/status', auth, adminOnly, (req, res) => {
  const db = getDb();
  res.json({
    fetchEnabled: config.fetchEnabled,
    log: db.meta.fetchLog.slice(0, 50),
    pending: scheduler.planJobs().slice(0, 30),
    users: Object.values(db.users).map(publicUser),
  });
});

app.post('/api/admin/fetch', auth, adminOnly, wrap(async (req, res) => {
  const { kind, date, id } = req.body;
  if (kind === 'list') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('日付を YYYY-MM-DD で指定してください');
    const n = await scheduler.fetchRaceList(date);
    return res.json({ ok: true, message: `${date} のレースを ${n} 件取得しました` });
  }
  if (!/^\d{12}$/.test(id || '')) throw new Error('race_id（12桁）を指定してください');
  if (kind === 'shutuba') await scheduler.fetchShutuba(id);
  else if (kind === 'odds') await scheduler.fetchOdds(id);
  else if (kind === 'result') await scheduler.fetchResult(id);
  else if (kind === 'past') await scheduler.fetchPast(id);
  else if (kind === 'all') {
    await scheduler.fetchShutuba(id);
    await scheduler.fetchOdds(id).catch(() => {});
    await scheduler.fetchPast(id).catch(() => {});
    await scheduler.fetchResult(id).catch(() => {});
  } else throw new Error('kind が正しくありません');
  res.json({ ok: true, message: '取得しました' });
}));

app.post('/api/admin/users/:id/reset-pin', auth, adminOnly, wrap((req, res) => {
  const u = getDb().users[req.params.id];
  if (!u) throw new Error('利用者が見つかりません');
  const pin = String(req.body.pin || '');
  if (!/^\d{4,8}$/.test(pin)) throw new Error('4〜8桁の数字にしてください');
  u.salt = crypto.randomBytes(16).toString('hex');
  u.pinHash = hashPin(pin, u.salt);
  save();
  res.json({ ok: true });
}));

app.get('/lib/bets.js', (req, res) => res.type('js').sendFile(path.join(config.root, 'src', 'bets.js')));
app.use(express.static(path.join(config.root, 'public')));

const server = app.listen(config.port, () => {
  console.log(`競馬予想ボード: http://localhost:${config.port}`);
  if (!config.groupPasscode) console.log('※ GROUP_PASSCODE が未設定です。URL を知っている人は誰でも登録できます。');
});
scheduler.start();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { flush(); server.close(); process.exit(0); });
}
