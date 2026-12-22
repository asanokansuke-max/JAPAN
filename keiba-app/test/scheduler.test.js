import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeDate } from './clock.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'keiba-test-'));
const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const nk = await import('../src/sources/netkeiba.js');
const store = await import('../src/store.js');
const scheduler = await import('../src/scheduler.js');
const { todayJst } = await import('../src/time.js');

test('一覧→出馬表→オッズ→結果 の流れ', async () => {
  store.load();
  const today = todayJst();
  const calls = [];
  scheduler.setSource({
    raceList: async (d) => { calls.push(['list', d]); return d === today ? nk.parseRaceList(fx('race_list.html'), d) : []; },
    shutuba: async (id) => { calls.push(['shutuba', id]); return nk.parseShutuba(fx('shutuba.html'), id); },
    odds: async (id) => { calls.push(['odds', id]); return nk.parseOdds(fx('odds.json')); },
    past: async (id) => { calls.push(['past', id]); return nk.parsePast(fx('shutuba_past.html')); },
    result: async (id) => { calls.push(['result', id]); return nk.parseResult(fx('result.html')); },
  });

  await scheduler.runJob({ kind: 'list', date: today });
  const db = store.getDb();
  assert.equal(Object.keys(db.races).length, 3);
  const jobs = scheduler.planJobs();
  assert.ok(jobs.some((j) => j.kind === 'shutuba' && j.id === '202609050411'));
  assert.ok(!jobs.some((j) => j.kind === 'list' && j.date === today), '取得済みの日は再取得しない');

  await scheduler.fetchShutuba('202609050411');
  const race = db.races['202609050411'];
  assert.equal(race.entries.length, 3);
  assert.equal(race.date, '2026-12-20', '出馬表ページの日付で上書きされる');

  await scheduler.fetchOdds('202609050411');
  assert.equal(race.entries[1].odds, 5.1);
  // 近5走は出馬表のあとに予定され、馬名で突き合わせる
  assert.ok(scheduler.planJobs().some((j) => j.kind === 'past' && j.id === '202609050411'));
  assert.equal(await scheduler.fetchPast('202609050411'), 2);
  assert.equal(race.entries[0].past[0].race, 'デイリー杯2歳S');
  assert.ok(!scheduler.planJobs().some((j) => j.kind === 'past' && j.id === '202609050411'));
  // 出馬表を取り直しても、空のオッズで上書きしない
  await scheduler.fetchShutuba('202609050411');
  assert.equal(db.races['202609050411'].entries[1].odds, 5.1);
  assert.equal(db.races['202609050411'].entries[0].past.length, 2, '出馬表を取り直しても近5走は残る');

  // 発走時刻を過ぎたら結果を取りに行く
  db.races['202609050411'].postAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  assert.ok(scheduler.planJobs().some((j) => j.kind === 'result' && j.id === '202609050411'));
  assert.equal(await scheduler.fetchResult('202609050411'), true);
  assert.ok(!scheduler.planJobs().some((j) => j.kind === 'result' && j.id === '202609050411'), '確定後は取りに行かない');
  store.flush();
});
