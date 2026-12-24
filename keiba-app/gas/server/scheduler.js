// GAS 版の自動取得（時間主導トリガーから5分ごとに tick を呼ぶ）
//  - レース一覧: 6時間ごとに今日から7日分
//  - 出馬表    : 1週間以内のレースを、当日は2時間・3日以内は6時間・それより先（出走予定馬）は12時間ごと
//  - 近5走     : 出馬表が出たら1日1回
//  - オッズ    : 当日 7:30 から1時間ごと、発走3時間前からは10分ごと
//  - 結果      : 発走10分後から5分ごと、払戻が確定するまで（最大30回）。netkeiba で取れなければ JRA 公式の結果ページ
//  - AI予想    : 当日、発走30分前から（オッズが出ていれば）仲間の1人として予想を出す
//  - JRA公式   : 「特別レース登録馬」を12時間ごと。netkeiba に出走予定馬が無い特別レースを埋める
// ネットへの取得はロックの外で行い、反映するときだけロックを取る。
import { config } from './config.js';
import {
  loadCore, withLock, readRaceFile, writeRaceFile, deleteRaceFile,
  addFetchLog, upsertLite, deriveFromEntries, compactResult,
} from './store.js';
import { todayJst, addDays, jstParts } from '../../src/time.js';
import { migrateMarks } from '../../src/bets.js';
import { API_VERSION } from '../../src/bets.js';
import { urls, parseJockeyName, parseRaceList, parseShutuba, parseOdds, parsePast, parseResult, guessRaceIds, lookaheadIds, pastFor, parseRaceId } from '../../src/sources/netkeiba.js';
import { aiPredict, AI_USER } from '../../src/ai.js';
import { jraUrls, jraAccessUrl, parseJraLinks, parseJraResult, parseJraEntryIndex, parseJraEntryRace, findEntryIndexCname, jraG1Code, jraG1Url, parseJraG1Past, parseJraCard } from '../../src/sources/jra.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const age = (iso) => (iso ? Date.now() - new Date(iso).getTime() : Infinity);
const nowIso = () => new Date().toISOString();

// ---------- 取得（ネット） ----------
export function fetchText(url) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'Accept-Language': 'ja' } });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error(`HTTP ${code} ${url}`);
  const headers = res.getHeaders() || {};
  const ct = headers['Content-Type'] || headers['content-type'] || '';
  let charset = (/charset=([\w-]+)/i.exec(ct) || [])[1];
  if (!charset) {
    const head = res.getContentText('ISO-8859-1').slice(0, 2048);
    charset = (/charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'UTF-8';
  }
  try {
    return res.getContentText(charset.toUpperCase());
  } catch (e) {
    return res.getContentText('UTF-8');
  }
}

// ---------- 取得して反映 ----------
export function fetchRaceList(date) {
  const list = parseRaceList(fetchText(urls.raceList(date.replace(/-/g, ''))), date);
  withLock((core) => {
    for (const r of list) upsertLite(core, r);
    core.meta.listFetchedAt[date] = nowIso();
    if (list.length) addFetchLog(core, 'info', `${date} のレース一覧 ${list.length}件`);
    // 枠順確定前は一覧に載らないことがあるので、前の開催から race_id を推測して11Rから確かめる
    const hasDay = list.length || Object.values(core.races).some((r) => r.date === date);
    if (!hasDay && date >= todayJst()) {
      const ids = guessRaceIds(Object.values(core.races), date, { raceNos: [11] }).filter((id) => !core.races[id]);
      for (const id of ids) core.meta.probe[id] = date;
      if (ids.length) addFetchLog(core, 'info', `${date} はレース一覧に未掲載。出走予定馬を ${ids.length}場分さがします`);
    }
  });
  return list.length;
}

// 推測した race_id の出馬表を見て、出走予定馬が載っていればレースとして登録する
export function fetchProbe(id, date) {
  const r = parseShutuba(fetchText(urls.shutuba(id)), id);
  const found = !!r.entries?.length;
  if (found) applyShutuba(id, { ...r, date: r.date || date });
  withLock((core) => {
    delete core.meta.probe[id];
    const raceDate = r.date || date;
    if (found && id.endsWith('11') && raceDate <= addDays(todayJst(), 6)) {
      // 11Rが当たったら、同じ開催の他のレースも確かめる
      for (let no = 1; no <= 12; no++) {
        const other = id.slice(0, 10) + String(no).padStart(2, '0');
        if (!core.races[other] && other !== id) core.meta.probe[other] = date;
      }
      addFetchLog(core, 'info', `${date} ${r.venue || ''} の出走予定馬が見つかりました（${r.name || id}）`);
    }
  });
  return found;
}

export function queueLookahead() {
  let n = 0;
  withLock((core) => {
    for (const { id, date } of lookaheadIds(Object.values(core.races), todayJst())) {
      if (!core.meta.probe[id]) { core.meta.probe[id] = date; n++; }
    }
    core.meta.lookaheadAt = nowIso();
  });
  return n;
}

export function fetchShutuba(id) {
  const r = parseShutuba(fetchText(urls.shutuba(id)), id);
  // HTTP 200 でも出馬表を解析できなければ失敗扱いにし、成功時刻を進めない。
  if (!r.entries?.length) throw new Error(`出馬表から出走馬を読み取れませんでした: ${id}`);
  const hasOdds = r.entries.some((e) => e.odds);
  applyShutuba(id, { ...r, entrySource: 'netkeiba', ...(hasOdds ? { oddsUpdatedAt: nowIso() } : {}) });
  return !!hasOdds;
}

// ---------- 騎手のフルネーム（一度調べたらずっと覚える） ----------
export function fetchJockey(id) {
  const name = parseJockeyName(fetchText(urls.jockey(id)));
  withLock((core) => {
    core.meta.jockeys ||= {};
    core.meta.jockeyMiss ||= {};
    if (name) { core.meta.jockeys[id] = name; delete core.meta.jockeyMiss[id]; } else core.meta.jockeyMiss[id] = nowIso();
    core.meta.jockeyQueue = (core.meta.jockeyQueue || []).filter((x) => x !== id);
  });
  return !!name;
}

// ---------- AI予想 ----------
export function runAi(id) {
  return withLock((core) => {
    const lite = core.races[id];
    if (!lite) return false;
    lite.aiTriedAt = nowIso();
    const file = readRaceFile(core, id);
    const ai = aiPredict(file?.entries, { ...lite, ...file });
    if (!ai) return false;
    if (!core.users.ai) core.users.ai = { ...AI_USER, createdAt: nowIso() };
    const key = `${id}:ai`;
    core.predictions[key] = { raceId: id, userId: 'ai', ...ai, updatedAt: nowIso(), ...(core.predictions[key]?.reactions ? { reactions: core.predictions[key].reactions } : {}) };
    return true;
  });
}

// ---------- JRA 公式「特別レース登録馬」 ----------
// POST で取り、Shift_JIS（Windows-31J）で読む
export function fetchJra(cname) {
  const res = UrlFetchApp.fetch(jraAccessUrl(cname), { method: 'post', payload: { cname }, muteHttpExceptions: true, followRedirects: true });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error(`HTTP ${code} JRA ${cname}`);
  for (const cs of ['Windows-31J', 'Shift_JIS']) {
    try { return res.getContentText(cs); } catch (e) { /* 次の文字コードで */ }
  }
  return res.getContentText();
}

// ---------- 過去10年の傾向（JRA「過去のGⅠ成績」） ----------
export const TREND_YEARS = 10;
// 1回の取得で1年分。読めた年は行を短い配列で持つ: [着順, 枠, 馬番, 馬名, 性齢, 人気, 上り, 4角]
export function fetchTrend(code, year) {
  let rows = [];
  let date = null;
  let ok = false;
  const res = UrlFetchApp.fetch(jraG1Url(code, year), { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() === 200) {
    let html = '';
    for (const cs of ['Windows-31J', 'Shift_JIS']) {
      try { html = res.getContentText(cs); break; } catch (e) { /* 次の文字コードで */ }
    }
    if (!html) html = res.getContentText();
    const r = parseJraG1Past(html);
    rows = r.rows;
    date = r.date;
    ok = rows.length > 0;
  }
  withLock((core) => {
    const t = ((core.meta.trends ||= {})[code] ||= { years: {}, tried: {} });
    t.tried[year] = nowIso();
    if (ok) t.years[year] = { date, rows: rows.map((x) => [x.rank, x.waku, x.umaban, x.name, x.sexAge, x.ninki, x.last3f, x.corner]) };
    t.updatedAt = nowIso();
  });
  return ok;
}

// JRA 公式の「出馬表」「レース結果」で、各レースのページの cname を覚える（レース画面の「JRA」ボタン用）
export function fetchJraLinks() {
  const today = todayJst();
  const found = { card: {}, result: {} };
  const add = (x) => { Object.assign(found.card, x.cards); Object.assign(found.result, x.results); };
  const take = (indexCname, from, to, max) => {
    const idx = parseJraLinks(fetchJra(indexCname));
    add(idx);
    for (const d of idx.days.filter((x) => x.date >= from && x.date <= to).slice(0, max)) {
      try { add(parseJraLinks(fetchJra(d.cname))); } catch (e) { /* その日だけ飛ばす */ }
    }
  };
  take(jraUrls.cardIndexCname, addDays(today, -1), addDays(today, 7), 8);
  take(jraUrls.resultIndexCname, addDays(today, -7), today, 8);
  let n = 0;
  withLock((core) => {
    core.meta.jraLinksAt = nowIso();
    for (const [id, c] of Object.entries(found.card)) if (core.races[id]) { core.races[id].jraCard = c; n++; }
    for (const [id, c] of Object.entries(found.result)) if (core.races[id]) { core.races[id].jraResult = c; n++; }
  });
  return n > 0;
}

// 登録馬を取りに行くレース（netkeiba に出走予定馬がまだ無い・JRA から入れたものは取り直す）
function jraWanted(core, x, today) {
  if (x.date < today || x.date > addDays(today, 21)) return false;
  const r = core.races[x.id];
  if (!r) return true;
  if (r.drawFixed || r.result?.confirmed) return false;
  if (r.hasEntries && r.entrySource !== 'jra') return false;
  return age(r.jraFetchedAt) > 12 * HOUR;
}

export function fetchJraIndex() {
  let cname = loadCore().meta.jraIndexCname || jraUrls.entryIndexCname;
  let list = parseJraEntryIndex(fetchJra(cname));
  if (!list.length) {
    // 一覧の cname が変わったときは、トップページから拾い直す
    const found = findEntryIndexCname(fetchText(jraUrls.top));
    if (found && found !== cname) { cname = found; list = parseJraEntryIndex(fetchJra(cname)); }
  }
  const today = todayJst();
  let n = 0;
  withLock((core) => {
    core.meta.jraAt = nowIso();
    core.meta.jraIndexCname = cname;
    core.meta.jra = {};
    for (const x of list) {
      // JRA 公式のページへのリンク用に覚えておく
      if (core.races[x.id]) core.races[x.id].jraCname = x.cname;
      if (!jraWanted(core, x, today)) continue;
      core.meta.jra[x.id] = x.cname;
      // まだ無いレースは、名前と日付だけ先に入れておく
      if (!core.races[x.id]) upsertLite(core, { ...parseRaceId(x.id), date: x.date, name: x.name, grade: x.grade, jraCname: x.cname });
      n++;
    }
    addFetchLog(core, 'info', `JRA 特別レース登録馬 ${list.length}レース（取りに行く ${n}）`);
  });
  return n;
}

export function fetchJraRace(id) {
  const cname = loadCore().meta.jra?.[id];
  if (!cname) return false;
  const r = parseJraEntryRace(fetchJra(cname), id);
  let skip = false;
  withLock((core) => {
    delete core.meta.jra[id];
    const cur = core.races[id];
    // そのあいだに netkeiba で出馬表が取れていたら、そちらを優先
    skip = !!(cur && cur.hasEntries && cur.entrySource !== 'jra');
    if (cur) cur.jraFetchedAt = nowIso();
  });
  if (skip || !r.entries.length) return false;
  applyShutuba(id, { ...parseRaceId(id), ...r, entrySource: 'jra', jraFetchedAt: nowIso() });
  return true;
}

// JRA 公式の出馬表から枠順を取る（netkeiba より先に出ることがある。有馬記念は木曜の枠順抽選のあとすぐ載る）
export function fetchJraCard(id) {
  const cname = loadCore().races[id]?.jraCard;
  if (!cname) return false;
  const r = parseJraCard(fetchJra(cname), id);
  const ok = r.entries.length > 0 && r.entries.every((e) => e.waku != null && e.umaban != null);
  let skip = false;
  withLock((core) => {
    const cur = core.races[id];
    if (cur) cur.jraCardAt = nowIso();
    // そのあいだに netkeiba で枠順まで取れていたら、そちらを優先
    skip = !!cur?.drawFixed;
  });
  if (!ok || skip) return false;
  const meta = Object.fromEntries(Object.entries(r).filter(([k, v]) => v !== undefined && k !== 'entries'));
  applyShutuba(id, { ...parseRaceId(id), ...meta, entries: r.entries, entrySource: 'jraCard' });
  withLock((core) => {
    const lite = core.races[id];
    if (lite) addFetchLog(core, 'info', `${lite.venue || ''}${lite.raceNo || ''}R ${lite.name || id} の枠順を JRA 公式の出馬表から取得`);
  });
  return true;
}

function applyShutuba(id, r) {
  withLock((core) => {
    const file = readRaceFile(core, id) || { id };
    if (r.entries?.length) {
      // 出馬表ページのオッズは空のことが多いので、取得済みのオッズ・近5走を消さない
      for (const e of r.entries) {
        const old = file.entries?.find((x) => (e.horseId && x.horseId === e.horseId) || (e.umaban != null && x.umaban === e.umaban && x.name === e.name) || x.name === e.name);
        if (old && (e.odds == null || (r.oddsKind === 'yoso' && core.races[id]?.oddsKind === 'live'))) { e.odds = old.odds; e.ninki = old.ninki; }
        if (old?.past && old.name === e.name) e.past = old.past;
        if (old?.horseId && !e.horseId) e.horseId = old.horseId;
        if (old?.jockeyId && !e.jockeyId && old.jockey && e.jockey && old.jockey.replace(/\s/g, '').slice(0, 2) === e.jockey.replace(/\s/g, '').slice(0, 2)) e.jockeyId = old.jockeyId;
      }
      file.entries = r.entries;
      writeRaceFile(core, id, file);
      // 騎手のフルネームを調べる順番待ちに入れる
      // （読めなかった騎手は2日たったらもう一度）
      const jk = (core.meta.jockeys ||= {});
      const miss = (core.meta.jockeyMiss ||= {});
      const q = (core.meta.jockeyQueue ||= []);
      for (const e of r.entries) {
        const id = e.jockeyId;
        if (id && !jk[id] && !(miss[id] && age(miss[id]) < 2 * DAY) && !q.includes(id)) q.push(id);
      }
    }
    // オッズの種類はオッズAPIで取れていればそちらを優先（出馬表の見出しだけで「予想」に戻さない）
    const { oddsKind, ...rest } = r;
    const lite = upsertLite(core, { ...rest, ...(core.races[id]?.oddsKind && core.races[id]?.oddsUpdatedAt ? {} : { oddsKind }), entriesUpdatedAt: nowIso() });
    delete lite.shutubaFailedAt;
    deriveFromEntries(lite, file.entries);
    // 枠順確定前に馬ごとに付けた印を、馬番に付け替える
    if (file.entries?.length) {
      for (const p of Object.values(core.predictions)) {
        if (p.raceId === id) p.marks = migrateMarks(p.marks, file.entries);
      }
    }
  });
}

// オッズAPIの馬の番号: 枠順確定後は馬番、確定前は出馬表の odds-1_N の N（仮の番号）
const oddsKeyOf = (e) => e.umaban ?? e.oddsKey;

export function fetchOdds(id) {
  const has = (x) => x && Object.values(x.odds).some((v) => v.odds);
  let o = parseOdds(fetchText(urls.odds(id, 'init')));
  if (!has(o)) o = parseOdds(fetchText(urls.odds(id, 'update'))) || o;
  // 仮の番号をまだ持っていない（古い取り込み・JRA の登録馬）なら、先に出馬表を取り直す
  if (has(o)) {
    const cur = readRaceFile(loadCore(), id);
    if (cur?.entries?.length && !cur.entries.some((e) => oddsKeyOf(e) != null)) fetchShutuba(id);
  }
  let got = false;
  withLock((core) => {
    const file = readRaceFile(core, id);
    const lite = core.races[id];
    if (lite) lite.oddsUpdatedAt = nowIso();
    if (!o || !file?.entries || !lite) return;
    const hit = (e) => (oddsKeyOf(e) != null ? o.odds[oddsKeyOf(e)] : null);
    // 種類はオッズAPIの status で決める（G1 などは前日発売があり、前日でも本当のオッズが出る）。status が無いときだけ日付で判断
    if (file.entries.some((e) => hit(e)?.odds)) { lite.oddsKind = o.status ? (o.status === 'yoso' ? 'yoso' : 'live') : lite.date > todayJst() ? 'yoso' : 'live'; got = true; }
    for (const e of file.entries) {
      const x = hit(e);
      // 発売前は 0.0 が返ることがあるので、取れている予想オッズを消さない
      if (x?.odds) { e.odds = x.odds; e.ninki = x.ninki || e.ninki; }
    }
    writeRaceFile(core, id, file);
    deriveFromEntries(lite, file.entries);
  });
  return got;
}

export function fetchPast(id) {
  const data = parsePast(fetchText(urls.past(id)));
  return withLock((core) => {
    const file = readRaceFile(core, id);
    const lite = core.races[id];
    if (lite) lite.pastUpdatedAt = nowIso();
    if (!file?.entries || !data) return 0;
    let n = 0;
    for (const e of file.entries) {
      const x = pastFor(data, e);
      if (x) { e.past = x.past; if (x.horseId) e.horseId = x.horseId; n++; }
    }
    writeRaceFile(core, id, file);
    if (lite) lite.pastCount = n;
    return n;
  });
}

// JRA 公式のレース結果ページの cname（覚えていなければ、結果の開催選択→その日のページから探す）
function jraResultCname(id, date) {
  const known = loadCore().races[id]?.jraResult;
  if (known) return known;
  const idx = parseJraLinks(fetchJra(jraUrls.resultIndexCname));
  let found = idx.results;
  if (!found[id]) {
    for (const d of idx.days.filter((x) => x.date === date)) {
      found = { ...found, ...parseJraLinks(fetchJra(d.cname)).results };
      if (found[id]) break;
    }
  }
  if (Object.keys(found).length) {
    withLock((core) => { for (const [rid, c] of Object.entries(found)) if (core.races[rid]) core.races[rid].jraResult = c; });
  }
  return found[id] || null;
}

// netkeiba の結果ページ → だめなら JRA 公式の結果ページ
//   netkeiba が普通に動いていれば、発走20分後までは JRA を見に行かない（確定の遅れくらいは待つ）
function readResult(id, lite) {
  let nk = null;
  let nkError = null;
  try { nk = parseResult(fetchText(urls.result(id))); } catch (e) { nkError = e; }
  if (nk?.confirmed) return { ...nk, source: 'netkeiba' };
  const post = lite?.postAt ? Date.parse(lite.postAt) : null;
  if (nk && post && Date.now() < post + 20 * MIN) return { ...nk, source: 'netkeiba' };
  const date = lite?.date;
  let jra = null;
  let jraError = null;
  try {
    const cname = jraResultCname(id, date);
    if (cname) jra = parseJraResult(fetchJra(cname));
  } catch (e) { jraError = e; }
  if (jra?.order.length && (jra.confirmed || !nk?.order.length)) return { ...jra, source: 'jra' };
  if (nk) return { ...nk, source: 'netkeiba' };
  if (jra) return { ...jra, source: 'jra' };
  throw nkError || jraError || new Error('結果ページが読めない');
}

export function fetchResult(id) {
  const res = readResult(id, loadCore().races[id]);
  return withLock((core) => {
    const lite = core.races[id];
    if (!lite) return false;
    lite.resultTries = (lite.resultTries || 0) + 1;
    lite.resultTriedAt = nowIso();
    if (res.order.length) {
      const file = readRaceFile(core, id) || { id };
      // JRA の結果には単勝オッズの列がないので、最後に取ったオッズで埋める
      for (const o of res.order) {
        if (o.odds == null) o.odds = (file.entries || []).find((e) => e.umaban === o.umaban)?.odds ?? null;
      }
      const result = { ...res, fetchedAt: nowIso() };
      file.result = result;
      writeRaceFile(core, id, file);
      lite.result = compactResult(result);
      if (res.confirmed) addFetchLog(core, 'info', `${lite.venue || ''}${lite.raceNo || ''}R ${lite.name || id} の結果・払戻を取得${res.source === 'jra' ? '（JRA公式から）' : ''}`);
    }
    return !!res.confirmed;
  });
}

// ---------- 今やるべき取得 ----------
export function planJobs(core, now = Date.now()) {
  const today = todayJst();
  const jobs = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(today, i);
    if (age(core.meta.listFetchedAt?.[d]) > 6 * HOUR) jobs.push({ kind: 'list', date: d });
  }
  // 2〜3週間先の大レース（有馬記念など）: 12時間ごとに、同じ回の先の日の11Rに登録馬が出ていないか見る
  if (age(core.meta.lookaheadAt) > 12 * HOUR) jobs.push({ kind: 'lookahead' });
  // JRA 公式の特別レース登録馬（2週間先くらいまで）
  if (age(core.meta.jraAt) > 12 * HOUR) jobs.push({ kind: 'jraIndex' });
  // 1週間以内に枠順未確定のレースがあるときは、JRA の出馬表のリンクを1時間ごとに集め直す（枠順が出たらすぐ拾う）
  const undrawnSoon = Object.values(core.races).some((r) => r.hasEntries && !r.drawFixed && r.date >= today && r.date <= addDays(today, 7));
  if (age(core.meta.jraLinksAt) > (undrawnSoon ? HOUR : 6 * HOUR)) jobs.push({ kind: 'jraLinks' });
  for (const id of Object.keys(core.meta.jra || {})) jobs.push({ kind: 'jra', id });
  for (const id of (core.meta.jockeyQueue || []).slice(0, 6)) jobs.push({ kind: 'jockey', id });
  for (const [id, date] of Object.entries(core.meta.probe || {})) {
    if (date >= today) jobs.push({ kind: 'probe', id, date });
  }
  const nowJstTime = jstParts(new Date(now)).time;
  for (const r of Object.values(core.races)) {
    if (r.date && r.date >= today && r.date <= addDays(today, 21) && !r.result?.confirmed) {
      // 3日以上先は出走予定馬（枠順確定前）を12時間ごとに
      // 枠順未確定で3日以内のレースは、枠順が出るまで1時間ごと
      const limit = r.date === today ? 2 * HOUR : r.hasEntries && !r.drawFixed && r.date <= addDays(today, 3) ? HOUR : r.date <= addDays(today, 2) ? 6 * HOUR : 12 * HOUR;
      // まだ馬が載っていないレースは1時間おきに確かめる（毎回取りに行かない）
      // 失敗後は30分あけて再試行。entriesUpdatedAt は最後に成功した時刻のまま保持する。
      if (age(r.entriesUpdatedAt) > (r.hasEntries ? limit : Math.min(limit, HOUR))
        && age(r.shutubaFailedAt) > 30 * MIN) jobs.push({ kind: 'shutuba', id: r.id });
    }
    if (r.jraCard && r.hasEntries && !r.drawFixed && r.date >= today && r.date <= addDays(today, 7) && age(r.jraCardAt) > 50 * MIN) jobs.push({ kind: 'jraCard', id: r.id });
    if (r.hasEntries && r.date >= today && r.date <= addDays(today, 21) && !r.result?.confirmed && age(r.pastUpdatedAt) > (r.pastCount ? 20 : 3) * HOUR) {
      jobs.push({ kind: 'past', id: r.id });
    }
    const post = r.postAt ? new Date(r.postAt).getTime() : null;
    // 当日は本当のオッズ。前日までは予想オッズ（明日は3時間ごと、2週間先までは6時間ごと。枠順確定前も取れる）
    if (r.hasEntries && !r.result?.confirmed && (!post || now < post)) {
      const ahead = r.date > today && r.date <= addDays(today, 14);
      const interval = r.date === today ? (post && post - now < 3 * HOUR ? config.oddsIntervalMin * MIN : HOUR)
        : r.date === addDays(today, 1) ? 3 * HOUR : 6 * HOUR;
      if (((r.date === today && nowJstTime >= '07:30') || ahead) && age(r.oddsUpdatedAt) > interval) jobs.push({ kind: 'odds', id: r.id, post });
    }
    // AI予想（通信なし）: 枠順が決まった前日から出し、発走が近づくほど細かく出し直す
    //   前日〜発走6時間前は3時間ごと、1時間前までは1時間ごと、それ以降は15分ごと（発走2分前まで）
    if (config.aiEnabled && post && r.drawFixed && r.hasEntries && (r.date === today || r.date === addDays(today, 1)) && now < post - 2 * MIN) {
      const every = post - now <= HOUR ? 15 * MIN : post - now <= 6 * HOUR ? HOUR : 3 * HOUR;
      if (age(core.predictions[`${r.id}:ai`]?.updatedAt) > every && age(r.aiTriedAt) > Math.min(every, HOUR)) jobs.push({ kind: 'ai', id: r.id, post });
    }
    if (post && now > post + 10 * MIN && !r.result?.confirmed && (r.resultTries || 0) < 30 && now - post < 7 * 24 * HOUR) {
      if (age(r.resultTriedAt) > 5 * MIN) jobs.push({ kind: 'result', id: r.id, post });
    }
  }
  // G1 の過去10年の傾向（3週間先まで）。過去の結果は変わらないので、1年につき1回だけ（失敗したら1日あけて）
  const trendCodes = new Map();
  for (const r of Object.values(core.races)) {
    if (r.grade === 'G1' && r.date >= today && r.date <= addDays(today, 21)) {
      const code = jraG1Code(r.name);
      if (code && !trendCodes.has(code)) trendCodes.set(code, Number(r.date.slice(0, 4)));
    }
  }
  for (const [code, y] of trendCodes) {
    const t = core.meta.trends?.[code];
    for (let year = y - 1; year >= y - TREND_YEARS; year--) {
      if (t?.years?.[year]) continue;
      if (t?.tried?.[year] && (age(t.tried[year]) < 24 * HOUR || year < y - 3)) continue;
      jobs.push({ kind: 'trend', code, year });
    }
  }
  // lookahead は通信なしで候補を並べるだけなので最初に。推測した出馬表の確認も、取り直しより先に
  const prio = { ai: -2, lookahead: -1, result: 0, odds: 1, jraIndex: 2, jra: 2, probe: 2, jraLinks: 5, jraCard: 2, shutuba: 3, past: 4, list: 5, jockey: 6, trend: 7 };
  jobs.sort((a, b) => prio[a.kind] - prio[b.kind] || (a.post || 0) - (b.post || 0));
  return jobs;
}

export function runJob(job) {
  if (job.kind === 'list') return fetchRaceList(job.date);
  if (job.kind === 'shutuba') return fetchShutuba(job.id);
  if (job.kind === 'probe') return fetchProbe(job.id, job.date);
  if (job.kind === 'lookahead') return queueLookahead();
  if (job.kind === 'ai') return runAi(job.id);
  if (job.kind === 'jraIndex') return fetchJraIndex();
  if (job.kind === 'jraLinks') return fetchJraLinks();
  if (job.kind === 'jra') return fetchJraRace(job.id);
  if (job.kind === 'jraCard') return fetchJraCard(job.id);
  if (job.kind === 'jockey') return fetchJockey(job.id);
  if (job.kind === 'past') return fetchPast(job.id);
  if (job.kind === 'odds') return fetchOdds(job.id);
  if (job.kind === 'result') return fetchResult(job.id);
  if (job.kind === 'trend') return fetchTrend(job.code, job.year);
  throw new Error(`不明な取得: ${job.kind}`);
}

// 失敗したときは、しばらく同じ取得を繰り返さないように時刻だけ進める
function markFailed(job, message) {
  withLock((core) => {
    addFetchLog(core, 'error', `${job.kind} ${job.id || job.date}: ${message}`);
    if (job.kind === 'probe') delete core.meta.probe[job.id];
    if (job.kind === 'trend') { const t = ((core.meta.trends ||= {})[job.code] ||= { years: {}, tried: {} }); t.tried[job.year] = nowIso(); }
    if (job.kind === 'jraIndex') core.meta.jraAt = new Date(Date.now() - 10 * HOUR).toISOString();
    if (job.kind === 'jraLinks') core.meta.jraLinksAt = new Date(Date.now() - 4 * HOUR).toISOString();
    if (job.kind === 'jra' && core.meta.jra) delete core.meta.jra[job.id];
    if (job.kind === 'jockey') { (core.meta.jockeyMiss ||= {})[job.id] = nowIso(); core.meta.jockeyQueue = (core.meta.jockeyQueue || []).filter((x) => x !== job.id); }
    const r = core.races[job.id];
    if (job.kind === 'list') core.meta.listFetchedAt[job.date] = new Date(Date.now() - 5 * HOUR).toISOString();
    if (!r) return;
    if (job.kind === 'shutuba') r.shutubaFailedAt = nowIso();
    if (job.kind === 'odds') r.oddsUpdatedAt = nowIso();
    if (job.kind === 'past') r.pastUpdatedAt = nowIso();
    if (job.kind === 'jraCard') r.jraCardAt = nowIso();
    if (job.kind === 'result') { r.resultTriedAt = nowIso(); r.resultTries = (r.resultTries || 0) + 1; }
  });
}

/** 古くて誰も予想・コメントしていないレースを消す（1日1回） */
export function prune(core) {
  const limit = addDays(todayJst(), -10);
  const used = new Set([
    ...Object.values(core.predictions).map((p) => p.raceId),
    ...core.comments.map((c) => c.raceId),
  ]);
  let n = 0;
  for (const r of Object.values(core.races)) {
    if (r.date && r.date < limit && !used.has(r.id)) {
      deleteRaceFile(core, r.id);
      delete core.races[r.id];
      n++;
    }
  }
  for (const d of Object.keys(core.meta.listFetchedAt)) if (d < limit) delete core.meta.listFetchedAt[d];
  // 過去10年の傾向は、60日使っていない G1 の分を消す
  for (const [code, t] of Object.entries(core.meta.trends || {})) if (age(t.updatedAt) > 60 * 24 * HOUR) delete core.meta.trends[code];
  const today = todayJst();
  for (const [id, d] of Object.entries(core.meta.probe)) if (d < today) delete core.meta.probe[id];
  core.meta.prunedAt = nowIso();
  return n;
}

export function tick() {
  if (!config.fetchEnabled) return { skipped: true };
  const started = Date.now();
  const core = loadCore();
  if (age(core.meta.prunedAt) > 24 * HOUR) withLock(prune);
  const jobs = planJobs(core).slice(0, config.maxRequestsPerTick);
  let done = 0;
  for (const job of jobs) {
    if (Date.now() - started > config.tickBudgetMs) break;
    try {
      runJob(job);
    } catch (e) {
      markFailed(job, e.message || String(e));
    }
    done++;
    Utilities.sleep(config.fetchDelayMs);
  }
  return { planned: jobs.length, done };
}

// ---------- 管理画面の「取得の確認」: netkeiba から何が返ってきているかを文章で返す（保存はしない） ----------
function rawFetch(url) {
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'Accept-Language': 'ja' } });
    const code = res.getResponseCode();
    let text = '';
    try { text = code === 200 ? fetchText(url) : res.getContentText(); } catch (e) { text = res.getContentText(); }
    return { code, text };
  } catch (e) {
    return { code: 0, text: '', error: e.message || String(e) };
  }
}

const strip = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const titleOf = (html) => strip((/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');

function describePage(label, url, page) {
  const lines = [`■ ${label}`, url, `HTTP ${page.code}${page.error ? ` (${page.error})` : ''} / ${page.text.length}文字 / タイトル: ${titleOf(page.text) || 'なし'}`];
  const count = (re) => (page.text.match(re) || []).length;
  lines.push(`race_id のリンク ${count(/race_id=\d{12}/g)} / 馬へのリンク ${count(/\/horse\/\w+/g)} / HorseList ${count(/HorseList/g)} / Umaban ${count(/Umaban/g)}`);
  const body = strip(page.text);
  const at = Math.max(0, ['出走予定', '登録馬', '馬名', '枠'].map((w) => body.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0);
  lines.push(`本文: ${body.slice(at, at + 300)}`);
  return lines;
}

export function probeReport(date) {
  const core = loadCore();
  const nowJ = jstParts(new Date());
  const out = [`${date} の確認（${nowJ.date} ${nowJ.time} 調べ・サーバー版 ${API_VERSION}）`];
  const listUrl = urls.raceList(date.replace(/-/g, ''));
  const listPage = rawFetch(listUrl);
  out.push(...describePage('レース一覧', listUrl, listPage));
  let ids = [];
  if (listPage.code === 200) {
    const list = parseRaceList(listPage.text, date);
    out.push(`→ 読み取れたレース ${list.length}件 ${list.slice(0, 3).map((r) => `${r.id} ${r.name}`).join(' / ')}`);
    ids = list.filter((r) => r.raceNo === 11).map((r) => r.id);
  }
  if (!ids.length) {
    ids = guessRaceIds(Object.values(core.races), date, { raceNos: [11] });
    out.push(`→ 前の開催から推測した11R: ${ids.join(', ') || 'なし（直近の開催がアプリに入っていません）'}`);
  }
  for (const id of ids.slice(0, 2)) {
    const url = urls.shutuba(id);
    const page = rawFetch(url);
    out.push('', ...describePage(`出馬表 ${id}`, url, page));
    if (page.code === 200) {
      const r = parseShutuba(page.text, id);
      out.push(`→ 読み取れた馬 ${r.entries.length}頭（枠番あり ${r.entries.filter((e) => e.waku != null).length} / 馬番あり ${r.entries.filter((e) => e.umaban != null).length}）: ${r.entries.slice(0, 6).map((e) => `${e.waku ?? '-'}枠-${e.umaban ?? '-'}番 ${e.name}`).join('、')} / レース名: ${r.name || 'なし'} / オッズあり ${r.entries.filter((e) => e.odds).length}頭${r.oddsKind === 'yoso' ? '（予想オッズ）' : ''}`);
      // オッズのセルの中身（JS で後から入るなら空のはず）
      const cell = /<td[^>]*(?:Popular|Odds)[^>]*>[\s\S]{0,200}?<\/td>/i.exec(page.text);
      out.push(`オッズのセル: ${cell ? cell[0].replace(/\s+/g, ' ').slice(0, 200) : '見つからない'}`);
    }
    // アプリに保存されているこのレースのオッズ
    const lite = core.races[id];
    const file = lite ? readRaceFile(core, id) : null;
    const es = file?.entries || [];
    out.push(`■ アプリの保存: 馬 ${es.length}頭 / 枠番あり ${es.filter((e) => e.waku != null).length}頭 / 馬番あり ${es.filter((e) => e.umaban != null).length}頭 / オッズあり ${es.filter((e) => e.odds).length}頭 / 種類 ${lite?.oddsKind || '-'} / オッズ取得 ${lite?.oddsUpdatedAt ? jstParts(new Date(lite.oddsUpdatedAt)).time : 'まだ'}（${lite?.oddsUpdatedAt?.slice(5, 10) || ''}） / 出馬表取得 ${lite?.entriesUpdatedAt?.slice(5, 16) || 'まだ'} / 取得失敗 ${lite?.shutubaFailedAt?.slice(5, 16) || 'なし'}`);
    // オッズ API（発売前は予想オッズが返るか）
    for (const action of ['init', 'update']) {
      const ou = urls.odds(id, action);
      const op = rawFetch(ou);
      const parsed = op.code === 200 ? parseOdds(op.text) : null;
      const n = parsed ? Object.values(parsed.odds).filter((v) => v.odds).length : 0;
      out.push(`■ オッズAPI(${action}) HTTP ${op.code} / status: ${parsed?.status ?? '-'} / オッズあり ${n}頭 / 先頭: ${op.text.replace(/\s+/g, ' ').slice(0, 220)}`);
    }
  }
  // 枠順確定前のレースの近5走ページ
  const pre = Object.values(core.races).filter((r) => r.hasEntries && r.drawFixed === false && r.date >= todayJst()).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (pre) {
    const url = urls.past(pre.id);
    const page = rawFetch(url);
    out.push('', ...describePage(`近5走 ${pre.id} ${pre.name || ''}`, url, page));
    if (page.code === 200) {
      const data = parsePast(page.text);
      const vals = Object.values(data);
      out.push(`→ 読み取れた馬 ${vals.length}頭（近走あり ${vals.filter((v) => v.past.length).length}頭）/ アプリで近走が付いた馬 ${pre.pastCount ?? '未取得'}`);
    }
  }
  const ahead = lookaheadIds(Object.values(core.races), todayJst());
  out.push('', `先の大レースの候補（11R）: ${ahead.map((x) => `${x.id}(${x.date.slice(5)})`).join(', ') || 'なし'}`);
  const big = Object.values(core.races).filter((r) => r.date > addDays(todayJst(), 6) && r.hasEntries);
  out.push(`見つかっている先のレース: ${big.map((r) => `${r.date.slice(5)} ${r.name || r.id}`).join(' / ') || 'なし'}`);
  // オッズ取得のエラー（新しい順に5件）
  const oddsErr = (core.meta.fetchLog || []).filter((l) => l.level === 'error' && /^odds /.test(l.message)).slice(0, 5);
  out.push('', `■ オッズ取得のエラー: ${oddsErr.length ? oddsErr.map((l) => `${l.at.slice(5, 16)} ${l.message.slice(0, 120)}`).join(' / ') : 'なし'}`);
  // 騎手のフルネーム
  const jk = core.meta.jockeys || {};
  const missIds = Object.keys(core.meta.jockeyMiss || {}).concat(Object.keys(jk).filter((k) => !jk[k]));
  out.push('', `■ 騎手のフルネーム: 分かった ${Object.values(jk).filter(Boolean).length}人 / 読めなかった ${new Set(missIds).size}人 / 順番待ち ${(core.meta.jockeyQueue || []).length}人`);
  const okId = Object.keys(jk).find((k) => jk[k]);
  for (const id of [...new Set(missIds)].slice(0, 2).concat(okId ? [okId] : [])) {
    const url = urls.jockey(id);
    const page = rawFetch(url);
    const h1 = (/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(page.text) || [])[1] || '';
    out.push(`${id}${jk[id] ? `（${jk[id]}）` : ''}: HTTP ${page.code} / タイトル: ${titleOf(page.text) || 'なし'} / h1: ${strip(h1).slice(0, 80) || 'なし'} / 読み取り: ${page.code === 200 ? parseJockeyName(page.text) || '読めない' : '-'}`);
  }
  const races = Object.values(core.races).filter((r) => r.date === date);
  out.push('', `アプリに入っているこの日のレース ${races.length}件（出走予定馬あり ${races.filter((r) => r.hasEntries).length}）/ 確認待ち ${Object.values(core.meta.probe || {}).filter((d) => d === date).length}件`);
  return out.join('\n');
}
