// GAS 版のデータ置き場（Google ドライブのフォルダに JSON で保存）
//   core.json        … メンバー・予想・コメント・レースの要約（一覧に必要なぶんだけ）
//   race-<id>.json   … 出馬表（近5走・オッズ込み）と結果の全部
// 読み込みは CacheService に載せて速くし、書き込みは LockService で1つずつ行う。

const PROPS = () => PropertiesService.getScriptProperties();
const CHUNK = 30000; // CacheService は1件100KBまで（日本語は1文字3バイト）
const TTL = 6 * 60 * 60;

export function emptyCore() {
  return { users: {}, predictions: {}, comments: [], races: {}, files: {}, meta: { fetchLog: [], listFetchedAt: {}, probe: {}, jra: {} } };
}

// ---------- キャッシュ（大きい文字列を分割して入れる） ----------
function cachePut(key, text) {
  const cache = CacheService.getScriptCache();
  const ver = Utilities.getUuid().slice(0, 8);
  const parts = {};
  const n = Math.ceil(text.length / CHUNK) || 1;
  for (let i = 0; i < n; i++) parts[`${key}:${ver}:${i}`] = text.slice(i * CHUNK, (i + 1) * CHUNK);
  try {
    cache.putAll(parts, TTL);
    cache.put(key, `${ver}:${n}`, TTL);
  } catch (e) {
    cache.remove(key);
  }
}

function cacheGet(key) {
  const cache = CacheService.getScriptCache();
  const head = cache.get(key);
  if (!head) return null;
  const [ver, n] = head.split(':');
  const keys = Array.from({ length: Number(n) }, (_, i) => `${key}:${ver}:${i}`);
  const got = cache.getAll(keys);
  if (keys.some((k) => got[k] == null)) return null;
  return keys.map((k) => got[k]).join('');
}

const cacheDel = (key) => CacheService.getScriptCache().remove(key);

// ---------- ドライブ ----------
function folder() {
  const id = PROPS().getProperty('DATA_FOLDER_ID');
  if (!id) throw new Error('初期設定がまだです。エディタで setup を実行してください');
  return DriveApp.getFolderById(id);
}

export function ensureStorage() {
  const props = PROPS();
  let folderId = props.getProperty('DATA_FOLDER_ID');
  if (!folderId) {
    folderId = DriveApp.createFolder('競馬予想ボードのデータ').getId();
    props.setProperty('DATA_FOLDER_ID', folderId);
  }
  if (!props.getProperty('CORE_FILE_ID')) {
    const f = DriveApp.getFolderById(folderId).createFile('core.json', JSON.stringify(emptyCore()), 'application/json');
    props.setProperty('CORE_FILE_ID', f.getId());
  }
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  return folderId;
}

function normalize(core) {
  const c = { ...emptyCore(), ...core };
  c.meta = { fetchLog: [], listFetchedAt: {}, probe: {}, jra: {}, ...c.meta };
  return c;
}

export function loadCore() {
  const cached = cacheGet('core');
  if (cached) return normalize(JSON.parse(cached));
  const id = PROPS().getProperty('CORE_FILE_ID');
  if (!id) throw new Error('初期設定がまだです。エディタで setup を実行してください');
  const text = DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8');
  cachePut('core', text);
  return normalize(JSON.parse(text));
}

export function saveCore(core) {
  const text = JSON.stringify(core);
  DriveApp.getFileById(PROPS().getProperty('CORE_FILE_ID')).setContent(text);
  cachePut('core', text);
}

/** 書き込みは必ずこれを通す（最新の core を読み直してから fn を実行し、保存する） */
export function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const core = loadCore();
    const result = fn(core);
    saveCore(core);
    return result;
  } finally {
    lock.releaseLock();
  }
}

// ---------- レースの詳細ファイル ----------
export function readRaceFile(core, id) {
  const cached = cacheGet(`race:${id}`);
  if (cached) return JSON.parse(cached);
  const fileId = core.files[id];
  if (!fileId) return null;
  try {
    const text = DriveApp.getFileById(fileId).getBlob().getDataAsString('UTF-8');
    cachePut(`race:${id}`, text);
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

export function writeRaceFile(core, id, data) {
  const text = JSON.stringify(data);
  const fileId = core.files[id];
  if (fileId) {
    DriveApp.getFileById(fileId).setContent(text);
  } else {
    core.files[id] = folder().createFile(`race-${id}.json`, text, 'application/json').getId();
  }
  cachePut(`race:${id}`, text);
}

export function deleteRaceFile(core, id) {
  const fileId = core.files[id];
  if (fileId) {
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) { /* もう無い */ }
  }
  delete core.files[id];
  cacheDel(`race:${id}`);
}

// ---------- 小物 ----------
export const newId = () => Utilities.getUuid().replace(/-/g, '').slice(0, 16);

export function addFetchLog(core, level, message) {
  core.meta.fetchLog.unshift({ at: new Date().toISOString(), level, message });
  core.meta.fetchLog.length = Math.min(core.meta.fetchLog.length, 100);
}

/** 一覧用の軽い形（出馬表の中身は持たず、要約だけ） */
export function upsertLite(core, r) {
  const cur = core.races[r.id] || {};
  const merged = { ...cur };
  for (const [k, v] of Object.entries(r)) {
    if (k === 'entries') continue;
    if (v !== undefined && v !== null && v !== '') merged[k] = v;
  }
  core.races[r.id] = merged;
  return merged;
}

export function deriveFromEntries(lite, entries) {
  if (!entries?.length) return;
  lite.hasEntries = true;
  lite.drawFixed = entries.every((e) => e.waku != null && e.umaban != null);
  lite.headcount = entries.filter((e) => !e.scratched).length || entries.length;
  lite.favorite = entries.find((e) => e.ninki === 1)?.name || lite.favorite || null;
}

export function compactResult(result) {
  if (!result) return result;
  return {
    confirmed: !!result.confirmed,
    fetchedAt: result.fetchedAt,
    source: result.source,
    payouts: result.payouts,
    order: (result.order || []).map((o) => ({ rank: o.rank, umaban: o.umaban, name: o.name })),
  };
}
