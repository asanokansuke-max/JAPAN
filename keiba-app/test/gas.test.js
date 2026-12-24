// GAS 版の通し確認: gas/dist/Code.js を、Google のサービスを真似た箱の中で動かす
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { build } from '../gas/build.mjs';
import { FakeDate } from './clock.js';

const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const signed = (buf) => Array.from(new Int8Array(buf.buffer, buf.byteOffset, buf.length));

export function fakeGoogle() {
  const props = new Map();
  const cache = new Map();
  const files = new Map();
  const fetched = [];
  const opts = { predraw: false, predrawDate: null, jra: false, nkResultDown: false, g1past: false };
  let seq = 0;
  const makeFile = (name, content) => {
    const id = `f${++seq}`;
    const f = {
      name, content, trashed: false,
      getId: () => id,
      setContent: (c) => { f.content = c; },
      getBlob: () => ({ getDataAsString: () => f.content }),
      setTrashed: (t) => { f.trashed = t; },
    };
    files.set(id, f);
    return f;
  };
  const folder = { createFile: (name, content) => makeFile(name, content), getId: () => 'folder1' };
  const bytes = (s) => Buffer.byteLength(s, 'utf8');
  const sjis = (f) => new TextDecoder('shift_jis').decode(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
  const page = (url, o) => {
    // JRA「過去のGⅠ成績」（形の違う3年分を、朝日杯FS の過去の年として返す）
    const g1 = /\/datafile\/seiseki\/g1\/(\w+)\/result\/\w+?(\d{4})\.html/.exec(url);
    if (g1) {
      if (!opts.g1past) return null;
      return { 2025: sjis('jra_g1_arima2025.html'), 2017: sjis('jra_g1_arima2017.html'), 2016: sjis('jra_g1_arima2016.html') }[g1[2]] ?? null;
    }
    if (url.includes('jra.go.jp')) {
      if (!opts.jra) return null;
      const cname = o?.payload?.cname || '';
      if (opts.jraCard && cname.startsWith('pw01dli00')) return '<a onclick="doAction(\'/JRADB/accessD.html\', \'pw01dde0109202605041120261220/C1\')">11R</a>';
      if (opts.jraCard && cname.startsWith('pw01dde0109202605041120261220')) return sjis('jra_card_arima.html');
      if (cname.startsWith('pw03trl00')) return sjis('jra_entry_index.html');
      if (cname.startsWith('pw03tde000605081120261227')) return sjis('jra_entry_race.html');
      // 結果の開催選択 → 開催日のページ → レースの結果ページ（race_id 202609050411）
      if (cname.startsWith('pw01sli00')) return '<a onclick="doAction(\'/JRADB/accessS.html\', \'pw01srl10092026050420261220/A1\')">阪神</a>';
      if (cname.startsWith('pw01srl10')) return '<a onclick="doAction(\'/JRADB/accessS.html\', \'pw01sde1009202605041120261220/B2\')">11R</a>';
      if (cname.startsWith('pw01sde1009202605041120261220')) return sjis('jra_result_race.html');
      return null;
    }
    if (url.includes('race_list_sub')) return url.includes('20261220') ? fx('race_list.html') : '<html><body></body></html>';
    if (url.includes('shutuba_past')) {
      const html = fx('shutuba_past.html');
      return opts.predraw ? html.replace(/<td class="Waku\d">\d+<\/td><td class="Waku Txt_C">\d+<\/td>/g, '<td class="Waku"></td><td class="Waku Txt_C"></td>') : html;
    }
    if (url.includes('shutuba.html')) {
      // 枠順確定前の出馬表（枠・馬番が空）
      if (opts.predraw) return fx('shutuba.html').replace(/20261220/g, opts.predrawDate || '20261220').replace(/<td class="Waku\d[^"]*"><span>\d+<\/span><\/td>/g, '<td class="Waku Txt_C"><span></span></td>').replace(/<td class="Umaban\d[^"]*">\d+<\/td>/g, '<td class="Umaban Txt_C"></td>');
      return fx('shutuba.html');
    }
    if (url.includes('api_get_jra_odds')) return fx('odds.json');
    if (url.includes('result.html')) return opts.nkResultDown ? null : fx('result.html');
    return null;
  };
  const g = {
    Date: FakeDate,
    console: { log() {}, error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)) }) },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cache.get(k) ?? null,
        put: (k, v) => { if (bytes(v) > 100 * 1024) throw new Error('Argument too large'); cache.set(k, v); },
        putAll: (o) => { for (const [k, v] of Object.entries(o)) { if (bytes(v) > 100 * 1024) throw new Error('Argument too large'); cache.set(k, v); } },
        getAll: (keys) => Object.fromEntries(keys.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])),
        remove: (k) => cache.delete(k),
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    DriveApp: {
      createFolder: () => folder,
      getFolderById: () => folder,
      getFileById: (id) => { const f = files.get(id); if (!f || f.trashed) throw new Error('not found'); return f; },
    },
    UrlFetchApp: {
      fetch: (url, o) => {
        fetched.push(o?.payload?.cname ? `${url}#${o.payload.cname}` : url);
        const body = page(url, o);
        return {
          getResponseCode: () => (body == null ? 404 : 200),
          getHeaders: () => ({ 'Content-Type': url.includes('api_get') ? 'application/json' : 'text/html; charset=EUC-JP' }),
          getContentText: () => body ?? '',
        };
      },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => signed(crypto.createHash(alg).update(s, 'utf8').digest()),
      computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', k).update(v).digest()),
      base64EncodeWebSafe: (b) => Buffer.from(Uint8Array.from(b, (x) => (x + 256) % 256)).toString('base64url'),
      getUuid: () => crypto.randomUUID(),
      sleep() {},
    },
    ScriptApp: {
      triggers: [],
      getProjectTriggers() { return this.triggers; },
      deleteTrigger() {},
      newTrigger(fn) { const self = this; return { timeBased: () => ({ everyMinutes: () => ({ create: () => self.triggers.push({ getHandlerFunction: () => fn }) }) }) }; },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => { const o = { text, mime: null, setMimeType: (m) => { o.mime = m; return o; } }; return o; },
    },
    HtmlService: { createHtmlOutputFromFile: () => { const o = { setTitle: () => o, addMetaTag: () => o, setFaviconUrl: () => o }; return o; } },
  };
  return { g, props, cache, files, fetched, opts };
}

test('GAS 版: 初期設定→登録→取得→予想→結果→ランキング', async () => {
  const dist = await build({ quiet: true });
  const code = fs.readFileSync(`${dist}/Code.js`, 'utf8');
  assert.ok(!code.includes('import.meta'), 'import.meta が残っている');
  assert.ok(!/[^\w$]require\(/.test(code), 'require( が残っている');
  const html = fs.readFileSync(`${dist}/index.html`, 'utf8');
  assert.ok(!/<script[^>]+src=/.test(html), '画面は1ファイルに埋め込まれている');
  // HtmlService は "//" から行末までを消すので、埋め込んだスクリプトに "//" が残っていてはいけない
  for (const [, js] of html.matchAll(/<script>\n([\s\S]*?)\n<\/script>/g)) {
    assert.ok(!js.includes('//'), `スクリプトに // が残っている: ${js.slice(js.indexOf('//') - 40, js.indexOf('//') + 20)}`);
    assert.ok(!js.includes('<!--'), 'スクリプトに <!-- が残っている');
  }

  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(code, ctx, { filename: 'Code.js' });
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));

  // 初期設定前はエラーになる
  assert.equal(call('GET', '/api/me').status, 500);
  assert.match(ctx.setup(), /準備ができました/);
  assert.equal(env.g.ScriptApp.triggers.length, 1);
  assert.ok(ctx.doGet());

  // 登録とログイン（最初の人が管理者）
  env.props.set('GROUP_PASSCODE', 'umauma');
  assert.equal(call('POST', '/api/login', { name: 'たろう', pin: '1234' }).status, 401);
  const a = call('POST', '/api/login', { name: 'たろう', pin: '1234', passcode: 'umauma' });
  assert.equal(a.status, 200);
  assert.ok(a.data.user.isAdmin);
  const ta = a.data.token;
  const b = call('POST', '/api/login', { name: 'はなこ', pin: '5678', passcode: 'umauma' }).data;
  assert.equal(b.user.isAdmin, false);
  assert.equal(call('POST', '/api/login', { name: 'はなこ', pin: '0000' }).status, 401);
  assert.equal(call('GET', '/api/me', null, ta).data.user.name, 'たろう');
  assert.equal(call('GET', '/api/me', null, `${ta}x`).data.user, null, '改ざんしたトークンは通らない');
  assert.equal(call('GET', '/api/races?date=2026-12-20').status, 401);
  // GitHub Pages の画面からは doPost で同じ API を呼ぶ
  const post = ctx.doPost({ postData: { contents: JSON.stringify({ method: 'GET', path: '/api/me', body: null, token: ta }) } });
  assert.equal(post.mime, 'application/json');
  assert.equal(JSON.parse(post.text).data.user.name, 'たろう');
  assert.equal(call('GET', '/api/admin/status', null, b.token).status, 403);

  // 自動取得: 1回目で7日分の一覧を取る（＋先の大レースを探す準備）
  const t1 = ctx.tick();
  assert.equal(t1.planned, 10); // JRA の出馬表・結果のリンク集めを含む
  const dates = call('GET', '/api/dates', null, ta).data.dates;
  assert.deepEqual(dates.map((d) => d.date), ['2026-12-20']);
  assert.equal(dates[0].top.grade, 'G1');
  let races = call('GET', '/api/races?date=2026-12-20', null, ta).data.races;
  assert.equal(races.length, 3);

  // 管理画面から出馬表・オッズ・近5走・結果をまとめて取る
  const id = '202609050411';
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, ta).status, 200);
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'odds', id }, ta).status, 200);
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'past', id }, ta).status, 200);
  let detail = call('GET', `/api/races/${id}`, null, ta).data;
  assert.equal(detail.race.entries.length, 3);
  assert.equal(detail.race.entries[1].odds, 5.1);
  assert.equal(detail.race.entries[0].past[0].race, 'デイリー杯2歳S');
  races = call('GET', '/api/races?date=2026-12-20', null, ta).data.races;
  const sum = races.find((r) => r.id === id);
  assert.equal(sum.hasEntries, true);
  assert.ok(sum.favorite, '一覧に1番人気が出る');

  // 近5走は core.json には入らない（軽いまま）
  const coreFile = [...env.files.values()].find((f) => f.name === 'core.json');
  assert.ok(!coreFile.content.includes('デイリー杯2歳S'));
  assert.ok([...env.files.values()].some((f) => f.name === `race-${id}.json` && f.content.includes('デイリー杯2歳S')));

  // 予想（発走前は、自分が予想するまで他人のは見えない）
  const n1 = detail.race.entries[0].umaban;
  const n2 = detail.race.entries[1].umaban;
  const body = { marks: { [n1]: '◎', [n2]: '○' }, tickets: [{ type: 'tansho', mode: 'form', cols: [[n1]], amount: 100 }], comment: 'いける' };
  assert.equal(call('PUT', `/api/races/${id}/prediction`, body, ta).status, 200);
  assert.equal(call('GET', `/api/races/${id}`, null, b.token).data.hiddenCount, 1);
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks: { [n2]: '◎' }, tickets: [{ type: 'tansho', mode: 'form', cols: [[n2]], amount: 50 }] }, b.token).status, 400, '100円単位でない');
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks: { [n2]: '◎' } }, b.token).status, 200);
  assert.equal(call('GET', `/api/races/${id}`, null, b.token).data.predictions.length, 2);

  // コメント
  assert.equal(call('POST', `/api/races/${id}/comments`, { text: '【パドック】よさそう' }, b.token).status, 200);
  const cid = call('GET', `/api/races/${id}`, null, ta).data.comments[0].id;
  assert.equal(call('DELETE', `/api/comments/${cid}`, null, b.token).status, 200);

  // 発走時刻を過ぎたことにして、自動取得で結果を取る
  const core = JSON.parse(coreFile.content);
  core.races[id].postAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  coreFile.content = JSON.stringify(core);
  env.cache.clear();
  env.fetched.length = 0;
  ctx.tick();
  assert.ok(env.fetched.some((u) => u.includes('result.html')), '結果を取りに行く');
  detail = call('GET', `/api/races/${id}`, null, ta).data;
  assert.equal(detail.race.result.confirmed, true);
  assert.equal(detail.started, true);
  assert.equal(call('PUT', `/api/races/${id}/prediction`, body, b.token).status, 400, '発走後は変更できない');
  const mine = detail.predictions.find((p) => p.user.name === 'たろう');
  assert.equal(mine.settled, true);

  const rank = call('GET', '/api/ranking?period=all', null, ta).data.rows;
  assert.equal(rank.length, 2);
  assert.ok(rank.find((r) => r.name === 'たろう').races === 1);
  const st = call('GET', '/api/admin/status', null, ta).data;
  assert.ok(st.log.some((l) => /結果・払戻/.test(l.message)));
  assert.equal(st.users.length, 2);

  // 暗証番号の再設定
  assert.equal(call('POST', `/api/admin/users/${b.user.id}/reset-pin`, { pin: '2468' }, ta).status, 200);
  assert.equal(call('POST', '/api/login', { name: 'はなこ', pin: '2468' }).status, 200);
});

test('GAS 版: 大きいデータもキャッシュを分けて出し入れできる', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const coreFile = [...env.files.values()].find((f) => f.name === 'core.json');
  const core = JSON.parse(coreFile.content);
  for (let i = 0; i < 400; i++) core.races[`2026090504${String(i).padStart(2, '0')}x${i}`] = { id: `r${i}`, date: '2026-12-20', name: 'あいうえおかきくけこ'.repeat(20) };
  coreFile.content = JSON.stringify(core);
  env.cache.clear();
  const token = JSON.parse(ctx.api(JSON.stringify({ method: 'POST', path: '/api/login', body: { name: 'a', pin: '1111' } }))).data.token;
  assert.ok(token);
  assert.ok([...env.cache.keys()].filter((k) => k.startsWith('core:')).length > 2, '分割してキャッシュされる');
  const d = JSON.parse(ctx.api(JSON.stringify({ method: 'GET', path: '/api/dates', token })));
  assert.equal(d.data.dates[0].count, 400);
});

test('GAS 版: 枠順確定前に付けた印が、枠順確定後に馬番へ引き継がれる', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const token = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  const id = '202609050411';
  env.opts.predraw = true;
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, token).status, 200);
  let d = call('GET', `/api/races/${id}`, null, token).data;
  assert.ok(d.race.entries.every((e) => e.umaban == null), '馬番は未定');
  // 枠順確定前でも近5走が付く（馬番ではなく馬ID・馬名で合わせる）
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'past', id }, token).status, 200);
  d = call('GET', `/api/races/${id}`, null, token).data;
  assert.ok(d.race.entries.filter((e) => e.past?.length).length >= 2, '確定前の馬にも近走');
  assert.ok(d.sameDay.some((r) => r.id === id), '同じ日のレースも一緒に返す');
  const home = call('GET', '/api/home', null, token).data;
  assert.equal(home.races.find((r) => r.id === id).hasEntries, true);
  // 馬ID・馬名の鍵で印を付ける。買い目はまだ作れない
  const marks = { 'h:2024100001': '◎', 'n:テストブレイブ': '○' };
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks, tickets: [{ type: 'tansho', mode: 'form', cols: [[1]], amount: 100 }] }, token).status, 400);
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks }, token).status, 200);
  d = call('GET', `/api/races/${id}`, null, token).data;
  // 近5走の取得で馬IDが分かった馬は、馬名の鍵から馬IDの鍵に移る（印は消えない）
  assert.deepEqual(d.predictions[0].marks, { 'h:2024100001': '◎', 'h:2024100002': '○' });
  // 枠順が決まった出馬表を取ると、印が馬番に付け替わる
  env.opts.predraw = false;
  assert.equal(call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, token).status, 200);
  d = call('GET', `/api/races/${id}`, null, token).data;
  assert.deepEqual(d.predictions[0].marks, { 1: '◎', 2: '○' });
  const core = JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  assert.deepEqual(core.predictions[`${id}:${d.predictions[0].user.id}`].marks, { 1: '◎', 2: '○' }, '保存されている印も付け替わる');
  assert.equal(core.races[id].drawFixed, true);
});

test('GAS 版: レース一覧に未掲載の先の開催は、前の開催から race_id を推測して出走予定馬を拾う', async (t) => {
  const target = '2026-12-26';
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  // 「1週間より先はメインの11Rだけ」を確かめるので、テスト用の日付が1週間以内に入ったら飛ばす
  if ((Date.parse(target) - Date.parse(today)) / 86400e3 <= 7) return t.skip('テスト用の日付が近づいた（1週間以内）');
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const token = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  // 前の開催（12/20 中山5回4日・阪神5回4日）を入れておく
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, token);
  env.opts.predraw = true;
  env.opts.predrawDate = '20261226';
  assert.match(call('POST', '/api/admin/fetch', { kind: 'list', date: target }, token).data.message, /0 件/);
  let core = JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  assert.deepEqual(Object.keys(core.meta.probe).sort(), ['202606050511', '202609050511'], '次の土曜は5日目の11Rから確かめる');
  // 確認用レポート
  const rep = call('POST', '/api/admin/probe', { date: target }, token);
  assert.equal(rep.status, 200);
  assert.match(rep.data.report, /読み取れた馬 \d+頭/);
  ctx.tick(); // 11R が見つかる → 同じ開催の他のレースも確認待ちに
  ctx.tick();
  ctx.tick();
  const home = call('GET', `/api/home?date=${target}`, null, token).data;
  // 12/26 は日付バーにも、「この先の大レース」の別枠にも出す
  assert.ok(home.dates.some((d) => d.date === target));
  const top = call('GET', '/api/home?date=2026-12-20', null, token).data;
  assert.ok(top.ahead.some((r) => r.date === target && r.grade === 'G1' && r.id.slice(8, 10) === '05'), '別枠に出る');
  // （偽ページは前の開催の出馬表も 12/26 と名乗るので、推測した5日目のレースだけを数える）
  const guessed = home.races.filter((r) => r.id.slice(8, 10) === '05');
  assert.equal(guessed.length, 2, '1週間より先はメインの11Rだけ（2場）');
  assert.ok(guessed.every((r) => r.date === target && r.hasEntries && !r.drawFixed));
  core = JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  assert.deepEqual(core.meta.probe, {});
});

test('GAS 版: メンバーのページ・設定の変更', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const a = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data;
  const b = call('POST', '/api/login', { name: 'はなこ', pin: '5678' }).data;
  // 自分の設定
  assert.equal(call('PUT', '/api/me', { name: 'はなこ' }, a.token).status, 400, '使われている名前');
  assert.equal(call('PUT', '/api/me', { color: '#123456' }, a.token).status, 400, '決まった色だけ');
  let r = call('PUT', '/api/me', { name: 'たろちゃん', bio: '穴党です', color: '#00b8d9' }, a.token);
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.user.name, r.data.user.bio, r.data.user.color], ['たろちゃん', '穴党です', '#00b8d9']);
  assert.equal(call('PUT', '/api/me', { pin: '0000', newPin: '4321' }, a.token).status, 400, '今の暗証番号が違う');
  assert.equal(call('PUT', '/api/me', { pin: '1234', newPin: '4321' }, a.token).status, 200);
  assert.equal(call('POST', '/api/login', { name: 'たろちゃん', pin: '1234' }).status, 401);
  assert.equal(call('POST', '/api/login', { name: 'たろちゃん', pin: '4321' }).status, 200, '新しい名前と暗証番号でログインできる');
  // 他の人から見たページ・一覧
  const prof = call('GET', `/api/users/${a.user.id}`, null, b.token);
  assert.equal(prof.status, 200);
  assert.equal(prof.data.user.bio, '穴党です');
  assert.equal(prof.data.own, false);
  assert.equal(prof.data.monthly.length, 6);
  assert.ok('all' in prof.data.stats && 'month' in prof.data.stats);
  assert.equal(call('GET', `/api/users/${a.user.id}`, null, a.token).data.own, true);
  assert.equal(call('GET', '/api/users/nobody', null, b.token).status, 404);
  const mem = call('GET', '/api/members', null, b.token).data.members;
  assert.deepEqual(mem.map((m) => m.name).sort(), ['たろちゃん', 'はなこ']);
});

test('GAS 版: JRA 公式の特別レース登録馬で、先の大レースの出走予定馬を入れる', async (t) => {
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  if (today > '2026-12-26') return t.skip('テスト用の日付が過ぎています');
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  env.opts.jra = true;
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const token = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  const res = call('POST', '/api/admin/fetch', { kind: 'jra' }, token);
  assert.equal(res.status, 200);
  assert.match(res.data.message, /1 レースに登録馬/);
  assert.ok(env.fetched.some((u) => u.includes('accessT.html#pw03trl00/29')));
  const d = call('GET', '/api/races/202606050811', null, token).data;
  assert.equal(d.race.name, '有馬記念');
  assert.equal(d.race.date, '2026-12-27');
  assert.equal(d.race.entries.length, 21);
  assert.equal(d.race.entries[0].horseId, '2021105433');
  assert.equal(d.race.drawFixed, false);
  // 一覧で見つけた他の重賞も、名前と日付だけ先に入る
  const home = call('GET', '/api/home?date=2026-12-26', null, token).data;
  assert.ok(home.races.some((r) => r.id === '202606050711' && r.name === 'ホープフルステークス'));
  const core = JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  assert.equal(core.races['202606050811'].entrySource, 'jra');
});

test('GAS 版: みんなが押せる「オッズ更新」（1分に1回まで）', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const admin = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  const token = call('POST', '/api/login', { name: 'はなこ', pin: '5678' }).data.token;
  const id = '202609050411';
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, admin);
  // 出馬表がまだのレースでも、押すと出馬表（オッズ入り）を取りに行く
  const r1 = call('POST', `/api/races/${id}/odds`, null, token);
  assert.equal(r1.status, 200);
  assert.equal(r1.data.updated, true);
  const d = call('GET', `/api/races/${id}`, null, token).data.race;
  assert.equal(d.entries[0].odds, 2.8);
  assert.ok(d.oddsUpdatedAt);
  const r2 = call('POST', `/api/races/${id}/odds`, null, token);
  assert.equal(r2.data.skipped, true, '続けて押しても取りに行かない');
  assert.equal(call('POST', '/api/races/000000000000/odds', null, token).status, 404);
});

test('GAS 版: netkeiba の結果が読めないときは JRA 公式の結果ページから取る', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const admin = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  const id = '202609050411';
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, admin);
  call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, admin);
  env.opts.nkResultDown = true;
  env.opts.jra = true;
  env.fetched.length = 0;
  const rr = call('POST', '/api/admin/fetch', { kind: 'result', id }, admin); assert.equal(rr.status, 200, JSON.stringify(rr) + env.fetched.join(' '));
  assert.ok(env.fetched.some((u) => u.includes('result.html')), 'まず netkeiba を見る');
  assert.ok(env.fetched.some((u) => u.includes('#pw01sde1009202605041120261220')), 'だめなら JRA の結果ページ');
  const r = call('GET', `/api/races/${id}`, null, admin).data.race.result;
  assert.equal(r.confirmed, true);
  assert.equal(r.source, 'jra');
  assert.equal(r.order[0].umaban, 10);
  assert.deepEqual(r.payouts.sanrentan, [{ combo: [10, 9, 16], pay: 39270, ninki: 109 }]);
  assert.equal(r.payouts.fukusho.length, 3);
  const st = call('GET', '/api/admin/status', null, admin).data;
  assert.ok(st.log.some((l) => /JRA公式から/.test(l.message)));
  // 2回目は覚えた cname で直接取りに行く（開催選択は見ない）
  env.fetched.length = 0;
  call('POST', '/api/admin/fetch', { kind: 'result', id }, admin);
  assert.ok(!env.fetched.some((u) => u.includes('#pw01sli00')));
});

test('GAS 版: リアクションと AI予想', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const ta = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  const tb = call('POST', '/api/login', { name: 'はなこ', pin: '5678' }).data.token;
  const id = '202609050411';
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, ta);
  call('POST', '/api/admin/fetch', { kind: 'all', id }, ta);
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks: { 1: '◎' }, tickets: [], comment: 'これで決まり' }, ta).status, 200);
  call('PUT', `/api/races/${id}/prediction`, { marks: { 2: '◎' }, tickets: [] }, tb);
  const r = call('POST', '/api/reactions', { kind: 'pred', id: `${id}:${call('GET', '/api/me', null, ta).data.user.id}`, emoji: '😂' }, tb);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.reactions.map((x) => [x.e, x.n]), [['😂', 1]]);
  // 予想を出し直してもリアクションは残る
  call('PUT', `/api/races/${id}/prediction`, { marks: { 1: '◎' }, tickets: [], comment: 'やっぱり' }, ta);
  const d = call('GET', `/api/races/${id}`, null, tb).data;
  assert.equal(d.predictions.find((p) => p.comment === 'やっぱり').reactions[0].e, '😂');
  assert.equal(call('POST', '/api/reactions', { kind: 'pred', id: 'x', emoji: '😂' }, tb).status, 404);
  // AI予想: 発走30分前に tick で出る
  const core = () => JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  const race = core().races[id];
  assert.ok(race.hasEntries && race.drawFixed);
  // 発走時刻を20分後にして tick
  env.cache.clear();
  const c = core();
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  c.races[id].date = today;
  c.races[id].postAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const f = [...env.files.values()].find((x) => x.name === 'core.json');
  f.content = JSON.stringify(c);
  // 出馬表を8頭にする（偽の出馬表は3頭しかいない）
  const rf = [...env.files.values()].find((x) => x.name === `race-${id}.json`);
  const file = JSON.parse(rf.content);
  file.entries = [2.6, 5.1, 7, 9.5, 12, 18, 25, 40].map((o, i) => ({ waku: i + 1, umaban: i + 1, name: `馬${i + 1}`, odds: o, ninki: i + 1 }));
  rf.content = JSON.stringify(file);
  ctx.tick();
  const after = core();
  assert.ok(after.predictions[`${id}:ai`], 'AI予想が出る');
  assert.equal(after.users.ai.name, 'AI予想');
  assert.ok(call('GET', '/api/ranking', null, ta).data.titles);
});

test('GAS 版: G1 は JRA の過去の成績を1年ずつ取り込み、レースに過去10年の傾向として付ける・自信度を保存する', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  env.opts.g1past = true;
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const token = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, token);
  for (let i = 0; i < 6; i++) ctx.tick();
  const core = JSON.parse([...env.files.values()].find((f) => f.name === 'core.json').content);
  const t = core.meta.trends.afs;
  assert.deepEqual(Object.keys(t.years).sort(), ['2016', '2017', '2025'], '読めた年だけ持つ（ページの形が違っても読む）');
  assert.equal(Object.keys(t.tried).length, 10, '過去10年分を確かめる');
  assert.ok(env.fetched.some((u) => u.endsWith('/datafile/seiseki/g1/afs/result/afs2025.html')));
  assert.deepEqual(t.years[2025].rows[0], [1, 2, 4, 'ミュージアムマイル', '牡3', 3, '34.6', 11]);
  assert.equal(t.years[2017].rows[0][7], null, '2017年以前は4コーナーの位置なし');
  const id = '202609050411';
  const race = call('GET', `/api/races/${id}`, null, token).data.race;
  assert.equal(race.trend.code, 'afs');
  assert.equal(race.trend.years[2016].rows.length, 16);
  // 取り込み済みの年はもう取りに行かない
  env.fetched.length = 0;
  ctx.tick();
  assert.ok(!env.fetched.some((u) => u.includes('/datafile/seiseki/g1/')));
  // 自信度（1〜5、それ以外は無し）
  call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, token);
  assert.equal(call('PUT', `/api/races/${id}/prediction`, { marks: {}, comment: 'x', confidence: 4 }, token).status, 200);
  assert.equal(call('GET', `/api/races/${id}`, null, token).data.predictions[0].confidence, 4);
  call('PUT', `/api/races/${id}/prediction`, { marks: {}, comment: 'x', confidence: 9 }, token);
  assert.equal(call('GET', `/api/races/${id}`, null, token).data.predictions[0].confidence, null);
});

test('GAS 版: netkeiba で枠順がまだでも、JRA 公式の出馬表に枠順が出たら取り込む（オッズ更新ボタンでもすぐ）', async () => {
  const dist = await build({ quiet: true });
  const env = fakeGoogle();
  const ctx = vm.createContext({ ...env.g });
  vm.runInContext(fs.readFileSync(`${dist}/Code.js`, 'utf8'), ctx);
  ctx.setup();
  const call = (method, path, body, token) => JSON.parse(ctx.api(JSON.stringify({ method, path, body, token })));
  const token = call('POST', '/api/login', { name: 'たろう', pin: '1234' }).data.token;
  call('POST', '/api/admin/fetch', { kind: 'list', date: '2026-12-20' }, token);
  const id = '202609050411';
  env.opts.predraw = true;
  call('POST', '/api/admin/fetch', { kind: 'shutuba', id }, token);
  assert.ok(call('GET', `/api/races/${id}`, null, token).data.race.entries.every((e) => e.umaban == null));
  env.opts.jra = true;
  env.opts.jraCard = true;
  const r = call('POST', `/api/races/${id}/odds`, null, token).data;
  assert.equal(r.drawn, true, r.message);
  const race = call('GET', `/api/races/${id}`, null, token).data.race;
  assert.equal(race.entries.length, 16);
  assert.deepEqual([race.entries[0].waku, race.entries[0].umaban, race.entries[0].name, race.entries[0].jockey, race.entries[0].sexAge], [1, 1, 'クロワデュノール', 'C.デムーロ', '牡4']);
  assert.equal(race.drawFixed, true);
});
