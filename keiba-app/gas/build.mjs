// GAS 版を組み立てる: node gas/build.mjs  →  gas/dist/ に Code.js・index.html・appsscript.json
//   そのまま clasp push するか、3つのファイルを Apps Script のエディタに貼り付ける。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dist = path.join(here, 'dist');

// src/sources/netkeiba.js が読む Node 用の設定を、GAS 用に差し替える
const gasConfig = {
  name: 'gas-config',
  setup(b) {
    b.onResolve({ filter: /config\.js$/ }, (args) => (args.importer.includes(`${path.sep}src${path.sep}`)
      ? { path: path.join(here, 'server', 'config.js') } : undefined));
  },
};

export async function build({ quiet = false } = {}) {
  fs.mkdirSync(dist, { recursive: true });
  const server = await esbuild.build({
    entryPoints: [path.join(here, 'server', 'main.js')],
    absWorkingDir: root, bundle: true, write: false, format: 'iife', globalName: 'KB', platform: 'neutral',
    mainFields: ['module', 'main'], conditions: ['import', 'default'],
    target: 'es2019', alias: { cheerio: 'cheerio/slim' }, plugins: [gasConfig],
    minify: true, legalComments: 'none', charset: 'utf8', logLevel: 'error',
  });
  const stubs = ['doGet', 'doPost', 'api', 'tick', 'setup', 'stopAutoFetch']
    .map((f) => `function ${f}(a) { return KB.${f}(a); }`).join('\n');
  // GAS には atob が無い（HTML の文字参照の表を読むのに使われる）
  const polyfill = `var atob = typeof atob === 'function' ? atob : function (s) {
  var t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = '', buf = 0, bits = 0;
  s = String(s).replace(/[^A-Za-z0-9+/]/g, '');
  for (var i = 0; i < s.length; i++) {
    buf = (buf << 6) | t.indexOf(s.charAt(i)); bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 255); }
  }
  return out;
};`;
  const code = `// 競馬予想ボード（GAS 版）— このファイルは gas/build.mjs が作ります。直接編集しないでください。\n${stubs}\n\n${polyfill}\n\n${server.outputFiles[0].text}`;
  fs.writeFileSync(path.join(dist, 'Code.js'), code);

  const client = await esbuild.build({
    entryPoints: [path.join(here, 'client', 'main.js')],
    absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2019', minify: true, legalComments: 'none', charset: 'utf8',
    plugins: [{ name: 'lib-bets', setup(b) { b.onResolve({ filter: /^\/lib\/bets\.js$/ }, () => ({ path: path.join(root, 'src', 'bets.js') })); } }],
    logLevel: 'error',
  });
  let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const css = (await esbuild.transform(fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8'), { loader: 'css', minify: true })).code;
  html = html.replace('<link rel="stylesheet" href="/style.css">', () => `<style>\n${css}</style>`);
  html = html.replace('<p class="drawer-foot" id="drawer-foot">競馬予想ボード</p>', '<p class="drawer-foot" id="drawer-foot">競馬予想ボード（GAS 版）</p>');
  // HtmlService はスクリプト中の "</script" を嫌い、さらに "//" から行末までをコメントとして消してしまう
  // （文字列の中の https:// でも消される）。どちらも JS では同じ意味になる書き方に置き換える。
  const safe = async (code) => {
    const out = code.replace(/<\/script/gi, '<\\/script').replace(/\/\//g, '\\/\\/');
    await esbuild.transform(out, { loader: 'js' }); // 置き換え後も JS として正しいか確かめる
    return out;
  };
  const js = await safe(client.outputFiles[0].text);
  const boot = await safe((await esbuild.transform(fs.readFileSync(path.join(here, 'client', 'boot.js'), 'utf8'), { minify: true, target: 'es5' })).code);
  html = html.replace(/<script type="module" src="\/app\.js"><\/script>/, () => `<script>\n${boot}\n</script>\n<script>\n${js}\n</script>`);
  if (!html.includes('KB_API')) throw new Error('index.html への埋め込みに失敗しました');
  fs.writeFileSync(path.join(dist, 'index.html'), html);

  fs.copyFileSync(path.join(here, 'appsscript.json'), path.join(dist, 'appsscript.json'));
  if (!quiet) {
    const kb = (f) => `${Math.round(fs.statSync(path.join(dist, f)).size / 1024)}KB`;
    console.log(`gas/dist に書き出しました: Code.js ${kb('Code.js')}, index.html ${kb('index.html')}, appsscript.json`);
  }
  return dist;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build();
