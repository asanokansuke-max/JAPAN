// JSON ファイルに保存する小さなデータストア（仲間内の規模なら十分）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const file = path.join(config.dataDir, 'db.json');

function empty() {
  return { users: {}, races: {}, predictions: {}, comments: [], meta: { fetchLog: [] } };
}

let db = empty();
let timer = null;

export function load() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (fs.existsSync(file)) db = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  db.meta.fetchLog ||= [];
  return db;
}

export function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
}

export function flush() {
  clearTimeout(timer);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, file);
}

export const getDb = () => db;
export const newId = () => crypto.randomBytes(8).toString('hex');

export function upsertRace(r) {
  const cur = db.races[r.id] || {};
  const merged = { ...cur };
  for (const [k, v] of Object.entries(r)) {
    if (v !== undefined && v !== null && v !== '') merged[k] = v;
  }
  db.races[r.id] = merged;
  save();
  return merged;
}

export function addFetchLog(level, message) {
  db.meta.fetchLog.unshift({ at: new Date().toISOString(), level, message });
  db.meta.fetchLog.length = Math.min(db.meta.fetchLog.length, 100);
  save();
}

export function secret() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const f = path.join(config.dataDir, 'secret');
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}
