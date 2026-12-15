// GAS の入口（ビルドで1つの Code.js にまとめ、末尾にトップレベル関数を足す）
import { handle } from './api.js';
import { ensureStorage, loadCore } from './store.js';
import { tick as runTick } from './scheduler.js';

export function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('競馬予想ボード')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setFaviconUrl('https://fonts.gstatic.com/s/e/notoemoji/latest/1f40e/72.png');
}

/** 画面から呼ばれる（JSON 文字列で受け渡しする） */
export function api(req) {
  return JSON.stringify(handle(typeof req === 'string' ? JSON.parse(req) : req));
}

/** GitHub Pages など別の場所に置いた画面から呼ばれる（本文は JSON 文字列。text/plain で送ると事前確認なしで届く） */
export function doPost(e) {
  const out = api((e && e.postData && e.postData.contents) || '{}');
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

export function tick() {
  return runTick();
}

/** 最初に1回だけ、エディタから実行する */
export function setup() {
  const folderId = ensureStorage();
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'tick') ScriptApp.deleteTrigger(t);
  }
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  const core = loadCore();
  const msg = `準備ができました。データはドライブのフォルダ（ID: ${folderId}）に保存されます。自動取得は5分ごとに動きます。メンバー ${Object.keys(core.users).length} 人。`;
  console.log(msg);
  return msg;
}

/** 自動取得を止める（トリガーを消す） */
export function stopAutoFetch() {
  let n = 0;
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'tick') { ScriptApp.deleteTrigger(t); n++; }
  }
  return `自動取得を止めました（${n}件）`;
}
