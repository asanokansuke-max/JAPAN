// GitHub Pages 版の起動: GAS の URL を決めてから本体（app.js）を読む
(function () {
  var KEY = 'keiba-board-gas-url';
  var OK = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* 保存できない端末 */ } }

  // ?install=1 付きで開くと、ホーム画面に追加する手順をすぐ出す（GAS の画面の「ホーム画面に追加」から）
  if (/[?&]install=1/.test(location.search)) {
    try { sessionStorage.setItem('keiba-board-install', '1'); } catch (e) { /* 保存できない端末 */ }
  }
  // ?gas=URL 付きで開くと覚える（仲間に送るリンク用）
  var m = /[?&]gas=([^&#]+)/.exec(location.search);
  if (m) {
    var q = decodeURIComponent(m[1]);
    if (OK.test(q)) set(q);
    history.replaceState(null, '', location.pathname + location.hash);
  }

  // ?t=… 付きで開くと、ログイン状態を引き継ぐ（GAS の画面の「アプリ版を開く」から）
  var t = /[?&]t=([^&#]+)/.exec(location.search);
  if (t) {
    try { localStorage.setItem('keiba-board-token', decodeURIComponent(t[1])); } catch (e) { /* 保存できない端末 */ }
    history.replaceState(null, '', location.pathname + location.hash);
  }

  if (/[?&]install=1/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
  // Android の Chrome などの「インストール」の合図を取っておく（ボタンから出すため）
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); window.KB_INSTALL = e; });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  var url = window.KB_GAS_URL || get();
  if (url) {
    window.KB_GAS_URL = url;
    var s = document.createElement('script');
    s.src = 'app.js?v=' + (window.KB_BUILD || '');
    document.body.appendChild(s);
    return;
  }

  var app = document.getElementById('app');
  app.innerHTML = '<form class="card login" id="gas-setup">'
    + '<h1>🏇 競馬予想ボード</h1>'
    + '<p class="muted small">はじめに、GAS の Web アプリの URL を入れてください（https://script.google.com/macros/s/……/exec）。一度入れれば、この端末では次から不要です。</p>'
    + '<label>GAS の URL<input name="url" inputmode="url" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" required></label>'
    + '<p class="muted small" id="gas-err"></p>'
    + '<button class="btn primary block">はじめる</button></form>';
  document.getElementById('gas-setup').onsubmit = function (ev) {
    ev.preventDefault();
    var v = ev.target.url.value.trim();
    if (!OK.test(v)) { document.getElementById('gas-err').textContent = 'URL の形が違います。GAS の「デプロイを管理」に出ている、/exec で終わる URL をコピーしてください。'; return; }
    set(v);
    location.reload();
  };
})();
