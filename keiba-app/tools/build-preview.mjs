// 画面のプレビュー（サーバー不要・デモデータ入りの1ファイル）を作る
//   node tools/build-preview.mjs [出力先]   … 既定は preview.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'preview.html'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// 小さなバンドラー: import/export を書き換えて1つのスクリプトにまとめる
const modules = [
  ['time', 'src/time.js'], ['bets', 'src/bets.js'], ['stats', 'src/stats.js'], ['social', 'src/social.js'], ['ai', 'src/ai.js'],
  ['demo', 'src/demo-data.js'], ['summary', 'src/summary.js'], ['profile', 'src/profile.js'], ['mock', 'tools/mock-api.js'], ['app', 'public/app.js'],
];
const byFile = { 'time.js': 'time', 'bets.js': 'bets', 'stats.js': 'stats', 'demo-data.js': 'demo', 'summary.js': 'summary', 'profile.js': 'profile', 'social.js': 'social', 'ai.js': 'ai' };
const js = modules.map(([name, file]) => {
  let src = read(file);
  const exported = [];
  src = src.replace(/^import\s*\{([^}]+)\}\s*from\s*'([^']+)';/gm, (_, names, from) => `const {${names}} = __${byFile[path.basename(from)]};`);
  src = src.replace(/^export (async function|function|const|let) (\w+)/gm, (_, kw, id) => { exported.push(id); return `${kw} ${id}`; });
  return `const __${name} = (() => {\n${src}\nreturn { ${exported.join(', ')} };\n})();`;
}).join('\n\n');

let html = read('public/index.html');
html = html.replace('<link rel="stylesheet" href="/style.css">', `<style>\n${read('public/style.css')}</style>`);
html = html.replace('<title>競馬予想ボード</title>', '<title>競馬予想ボード</title>\n<meta name="claude:search" content="仲間内で競馬の予想を共有するウェブアプリの画面プレビュー。出馬表に印を付け、買い目を組み、みんなの予想や結果、回収率ランキングを見られる。架空のデモデータで動く。">');
html = html.replace('<small>KEIBA BOARD</small>', '<small>KEIBA BOARD <em class="demo-pill">DEMO</em></small>');
html = html.replace('<p class="drawer-foot" id="drawer-foot">競馬予想ボード</p>', '<p class="drawer-foot">プレビュー版：馬・レース・メンバーは架空のデータで、保存はされません。</p>');
html = html.replace('<script type="module" src="/app.js"></script>', `<script type="module">\n${js}\n</script>`);
fs.writeFileSync(out, html);
console.log(`プレビューを書き出しました: ${out}`);
