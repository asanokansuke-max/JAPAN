// GAS 版を貼り付けるためのページ（ボタン1つで各ファイルを丸ごとコピー）を作る
//   node tools/build-gas-installer.mjs [出力先]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../gas/build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'gas-installer.html'));
const dist = await build({ quiet: true });
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
const files = [
  { name: 'Code.js', to: 'コード.gs（中身を全部消してから貼る）', text: read('Code.js') },
  { name: 'index.html', to: 'index（HTML ファイル）', text: read('index.html') },
  { name: 'appsscript.json', to: 'appsscript.json', text: read('appsscript.json') },
];
const data = JSON.stringify(files.map((f) => ({ ...f, chars: f.text.length, tail: f.text.trim().slice(-24) })))
  .replace(/</g, '\\u003c');
const stamp = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>競馬予想ボード GAS 貼り付け用</title>
<style>
:root { --green: #00a862; --green-d: #008a51; --ink: #1d2b24; --muted: #66756d; --soft: #eef5f1; --card: #fff; --bg: #f2f8f4; }
@media (prefers-color-scheme: dark) { :root { --ink: #e7efe9; --muted: #9aaba1; --soft: #1d2a24; --card: #16211c; --bg: #0f1814; } }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, "Hiragino Sans", sans-serif; background: var(--bg); color: var(--ink); line-height: 1.6; }
main { max-width: 640px; margin: 0 auto; padding: 20px 16px 40px; }
h1 { font-size: 22px; margin: 4px 0 4px; }
.sub { color: var(--muted); font-size: 13px; margin: 0 0 18px; }
.file { background: var(--card); border-radius: 18px; padding: 16px; margin-bottom: 12px; box-shadow: 0 2px 10px rgba(0,0,0,.06); }
.file h2 { font-size: 17px; margin: 0; font-family: ui-monospace, Menlo, monospace; }
.to { font-size: 13px; color: var(--muted); margin: 2px 0 10px; }
.row { display: flex; gap: 8px; align-items: center; }
button { flex: none; border: 0; border-radius: 14px; padding: 12px 22px; font: inherit; font-weight: 800; font-size: 16px; color: #fff; background: var(--green); box-shadow: 0 3px 0 var(--green-d); cursor: pointer; }
button.done { background: #2f6bff; box-shadow: 0 3px 0 #1d4fd0; }
.meta { font-size: 12px; color: var(--muted); }
.meta code { background: var(--soft); padding: 1px 5px; border-radius: 5px; word-break: break-all; }
ol { padding-left: 20px; font-size: 14px; }
li { margin-bottom: 6px; }
.note { background: var(--soft); border-radius: 14px; padding: 12px 14px; font-size: 13px; }
textarea { position: fixed; left: -9999px; top: 0; }
</style>
</head>
<body>
<main>
  <h1>競馬予想ボード GAS 貼り付け用</h1>
  <p class="sub">ボタンを押すとファイルが丸ごとコピーされます。（${stamp} 版）</p>
  <div id="files"></div>
  <div class="note">
    <b>貼り付けたあと</b>
    <ol>
      <li>💾 保存する</li>
      <li>はじめてのときだけ、関数 <b>setup</b> を選んで ▶ 実行</li>
      <li>「デプロイ」→「デプロイを管理」→ ✏ →「新バージョン」→「デプロイ」</li>
    </ol>
    貼り付けた最後が、下に書いてある「末尾」と同じになっていれば全部入っています。
  </div>
</main>
<script>
const FILES = ${data};
const box = document.getElementById('files');
FILES.forEach((f, i) => {
  const el = document.createElement('section');
  el.className = 'file';
  el.innerHTML = '<h2></h2><p class="to"></p><div class="row"><button type="button">コピー</button><span class="meta"></span></div><p class="meta">末尾: <code></code></p>';
  el.querySelector('h2').textContent = (i + 1) + '. ' + f.name;
  el.querySelector('.to').textContent = '貼る場所: ' + f.to;
  el.querySelector('.row .meta').textContent = f.chars.toLocaleString() + ' 文字';
  el.querySelector('code').textContent = f.tail;
  const btn = el.querySelector('button');
  btn.onclick = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(f.text); ok = true; } catch (e) { /* 下の方法で */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = f.text; document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, f.text.length);
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
    }
    btn.textContent = ok ? 'コピーしました' : 'コピーできませんでした';
    btn.classList.toggle('done', ok);
    setTimeout(() => { btn.textContent = 'コピー'; btn.classList.remove('done'); }, 2500);
  };
  box.appendChild(el);
});
</script>
</body>
</html>
`;
fs.writeFileSync(out, html);
console.log(`貼り付け用ページを書き出しました: ${out}`);
