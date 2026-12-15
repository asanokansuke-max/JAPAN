// GitHub Pages 版を組み立てる: node pages/build.mjs [書き出し先]  →  既定は pages/dist/
//   画面だけ（HTML・CSS・JS・アイコン）。データの取得と保存は GAS の Web アプリが受け持つ。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

export async function buildPages({ out = path.join(here, 'dist'), quiet = false, gasUrl } = {}) {
  fs.mkdirSync(path.join(out, 'icons'), { recursive: true });
  const ver = new Date().toISOString().replace(/\D/g, '').slice(0, 12);

  const app = await esbuild.build({
    entryPoints: [path.join(here, 'client', 'main.js')],
    absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2019', minify: true, legalComments: 'none', charset: 'utf8',
    plugins: [{ name: 'lib-bets', setup(b) { b.onResolve({ filter: /^\/lib\/bets\.js$/ }, () => ({ path: path.join(root, 'src', 'bets.js') })); } }],
    logLevel: 'error',
  });
  fs.writeFileSync(path.join(out, 'app.js'), app.outputFiles[0].text);
  const css = (await esbuild.transform(fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8'), { loader: 'css', minify: true })).code;
  fs.writeFileSync(path.join(out, 'style.css'), css);

  let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  html = html.replace('<link rel="stylesheet" href="/style.css">', () => [
    `<link rel="stylesheet" href="style.css?v=${ver}">`,
    '<link rel="manifest" href="manifest.webmanifest">',
    '<link rel="icon" type="image/png" href="icons/icon-192.png">',
    '<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="予想ボード">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
  ].join('\n'));
  html = html.replace(/<script type="module" src="\/app\.js"><\/script>/, () => `<script>window.KB_BUILD = '${ver}';</script>\n<script src="config.js?v=${ver}"></script>\n<script src="loader.js?v=${ver}"></script>`);
  if (!html.includes('loader.js')) throw new Error('index.html の書き換えに失敗しました');
  fs.writeFileSync(path.join(out, 'index.html'), html);

  const st = path.join(here, 'static');
  for (const f of ['loader.js', 'manifest.webmanifest']) fs.copyFileSync(path.join(st, f), path.join(out, f));
  for (const f of fs.readdirSync(path.join(st, 'icons'))) fs.copyFileSync(path.join(st, 'icons', f), path.join(out, 'icons', f));
  fs.writeFileSync(path.join(out, 'sw.js'), fs.readFileSync(path.join(st, 'sw.js'), 'utf8').replace(/__BUILD__/g, ver));
  // config.js は、書き出し先にすでにあれば（GitHub で URL を書き込んだもの）消さない
  const cfg = path.join(out, 'config.js');
  if (gasUrl) fs.writeFileSync(cfg, fs.readFileSync(path.join(st, 'config.js'), 'utf8').replace("window.KB_GAS_URL = '';", `window.KB_GAS_URL = '${gasUrl}';`));
  else if (!fs.existsSync(cfg)) fs.copyFileSync(path.join(st, 'config.js'), cfg);
  fs.writeFileSync(path.join(out, '.nojekyll'), '');
  if (!quiet) console.log(`GitHub Pages 用に書き出しました: ${out}（app.js ${Math.round(fs.statSync(path.join(out, 'app.js')).size / 1024)}KB）`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const gasUrl = process.env.GAS_URL;
  await buildPages({ out: process.argv[2] ? path.resolve(process.argv[2]) : undefined, gasUrl });
}
