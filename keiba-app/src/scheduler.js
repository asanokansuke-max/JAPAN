// 自動取得のスケジューラー
//  - レース一覧: 6時間ごとに今日から7日分
//  - 出馬表    : 1週間以内のレースを、当日は2時間・3日以内は6時間・それより先（出走予定馬）は12時間ごと
//  - オッズ    : 当日、発走3時間前から ODDS_INTERVAL_MIN 分ごと（それより前は1時間ごと）
//  - 結果      : 発走10分後から5分ごと、払戻が確定するまで（最大30回）
// リクエストは1本ずつ、FETCH_DELAY_MS 空けて送る。

import { config } from './config.js';
import { getDb, upsertRace, addFetchLog, save } from './store.js';
import { todayJst, addDays, jstParts } from './time.js';
import { source as netkeiba, pastFor } from './sources/netkeiba.js';
import { isDrawFixed, migrateMarks } from './bets.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
let running = false;
let source = netkeiba;

export const setSource = (s) => { source = s; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const age = (iso) => (iso ? Date.now() - new Date(iso).getTime() : Infinity);

export async function fetchRaceList(date) {
  const list = await source.raceList(date);
  for (const r of list) upsertRace(r);
  getDb().meta.listFetchedAt ||= {};
  getDb().meta.listFetchedAt[date] = new Date().toISOString();
  save();
  return list.length;
}

export async function fetchShutuba(id) {
  const r = await source.shutuba(id);
  if (!r.entries?.length) throw new Error(`出馬表から出走馬を読み取れませんでした: ${id}`);
  const cur = getDb().races[id] || {};
  // 出馬表ページのオッズは空のことが多いので、取得済みのオッズを消さない
  if (cur.entries && r.entries) {
    for (const e of r.entries) {
      const old = cur.entries.find((x) => (e.horseId && x.horseId === e.horseId) || (e.umaban != null && x.umaban === e.umaban && x.name === e.name) || x.name === e.name);
      if (old && e.odds == null) { e.odds = old.odds; e.ninki = old.ninki; }
      if (old?.past && old.name === e.name) e.past = old.past;
    }
  }
  if (r.entries && r.entries.length === 0) delete r.entries;
  const race = upsertRace({ ...r, entriesUpdatedAt: new Date().toISOString() });
  delete race.shutubaFailedAt;
  race.drawFixed = isDrawFixed(race.entries);
  // 枠順確定前に馬ごとに付けた印を、馬番に付け替える
  if (race.entries?.length) {
    for (const p of Object.values(getDb().predictions)) {
      if (p.raceId === id) p.marks = migrateMarks(p.marks, race.entries);
    }
  }
  save();
}

export async function fetchOdds(id) {
  const o = await source.odds(id);
  const race = getDb().races[id];
  if (!o || !race?.entries) return;
  for (const e of race.entries) {
    const x = o.odds[e.umaban];
    if (x?.odds) { e.odds = x.odds; e.ninki = x.ninki; }
  }
  race.oddsUpdatedAt = new Date().toISOString();
  save();
  return race.entries.some((e) => o.odds[e.umaban]?.odds);
}

// 近5走（全頭ぶんを1ページで取得）
export async function fetchPast(id) {
  const data = await source.past(id);
  const race = getDb().races[id];
  if (!race?.entries || !data) return 0;
  let n = 0;
  for (const e of race.entries) {
    const x = pastFor(data, e);
    if (x) { e.past = x.past; if (x.horseId) e.horseId = x.horseId; n++; }
  }
  race.pastUpdatedAt = new Date().toISOString();
  save();
  return n;
}

export async function fetchResult(id) {
  const res = await source.result(id);
  const race = getDb().races[id];
  if (!race) return;
  race.resultTries = (race.resultTries || 0) + 1;
  if (res.order.length) {
    race.result = { ...res, fetchedAt: new Date().toISOString() };
  }
  save();
  return res.confirmed;
}

// 今やるべき取得をリストにする
export function planJobs(now = Date.now()) {
  const db = getDb();
  const today = todayJst();
  const jobs = [];

  for (let i = 0; i < 7; i++) {
    const d = addDays(today, i);
    if (age(db.meta.listFetchedAt?.[d]) > 6 * HOUR) jobs.push({ kind: 'list', date: d });
  }

  const races = Object.values(db.races);
  const nowJstTime = jstParts(new Date(now)).time;
  for (const r of races) {
    if (!r.date || r.date < today) {
      // 過去のレースは結果だけ
    } else if (r.date <= addDays(today, 6) && !r.result?.confirmed) {
      // 3日以上先は出走予定馬（枠順確定前）を12時間ごとに
      const limit = r.date === today ? 2 * HOUR : r.date <= addDays(today, 2) ? 6 * HOUR : 12 * HOUR;
      if ((!r.entries?.length || age(r.entriesUpdatedAt) > limit) && age(r.shutubaFailedAt) > 30 * MIN) jobs.push({ kind: 'shutuba', id: r.id });
    }

    // 近5走は出馬表が出てから（1週間以内のレース）1日1回
    if (r.entries?.length && r.date >= today && r.date <= addDays(today, 6) && !r.result?.confirmed && age(r.pastUpdatedAt) > 20 * HOUR) {
      jobs.push({ kind: 'past', id: r.id });
    }

    const post = r.postAt ? new Date(r.postAt).getTime() : null;
    if (r.date === today && post && now < post && r.entries?.length && nowJstTime >= '07:30') {
      const interval = post - now < 3 * HOUR ? config.oddsIntervalMin * MIN : HOUR;
      if (age(r.oddsUpdatedAt) > interval) jobs.push({ kind: 'odds', id: r.id, post });
    }

    if (post && now > post + 10 * MIN && !r.result?.confirmed && (r.resultTries || 0) < 30
      && now - post < 7 * 24 * HOUR) {
      if (age(r.result?.fetchedAt || r.resultTriedAt) > 5 * MIN) jobs.push({ kind: 'result', id: r.id });
    }
  }

  const prio = { result: 0, odds: 1, shutuba: 2, past: 3, list: 4 };
  jobs.sort((a, b) => prio[a.kind] - prio[b.kind] || (a.post || 0) - (b.post || 0));
  return jobs;
}

export async function runJob(job) {
  const db = getDb();
  if (job.kind === 'list') {
    const n = await fetchRaceList(job.date);
    if (n) addFetchLog('info', `${job.date} のレース一覧 ${n}件`);
  } else if (job.kind === 'shutuba') {
    await fetchShutuba(job.id);
  } else if (job.kind === 'past') {
    await fetchPast(job.id);
  } else if (job.kind === 'odds') {
    await fetchOdds(job.id);
  } else if (job.kind === 'result') {
    db.races[job.id].resultTriedAt = new Date().toISOString();
    const ok = await fetchResult(job.id);
    if (ok) addFetchLog('info', `${job.id} の結果・払戻を取得`);
  }
}

export async function tick() {
  if (running) return;
  running = true;
  try {
    const jobs = planJobs().slice(0, config.maxRequestsPerTick);
    for (const job of jobs) {
      try {
        await runJob(job);
      } catch (e) {
        addFetchLog('error', `${job.kind} ${job.id || job.date}: ${e.message}`);
        if (job.kind === 'list') {
          getDb().meta.listFetchedAt ||= {};
          // 失敗しても1時間は再試行しない
          getDb().meta.listFetchedAt[job.date] = new Date(Date.now() - 5 * HOUR).toISOString();
        }
        const race = getDb().races[job.id];
        if (job.kind === 'shutuba' && race) race.shutubaFailedAt = new Date().toISOString();
        if (job.kind === 'odds' && race) race.oddsUpdatedAt = new Date().toISOString();
        if (job.kind === 'past' && race) race.pastUpdatedAt = new Date().toISOString();
      }
      await sleep(config.fetchDelayMs);
    }
  } finally {
    running = false;
  }
}

export function start() {
  if (!config.fetchEnabled) {
    console.log('自動取得は無効です（FETCH_ENABLED=0）');
    return;
  }
  setTimeout(tick, 3000);
  setInterval(tick, MIN);
  console.log('自動取得を開始しました（1分ごとに確認）');
}
