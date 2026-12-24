import { expandTicket, ticketLabel, judgeTicket, isMulti, BET_TYPES, entryKey, isDrawFixed, estimatePayout, API_VERSION } from '/lib/bets.js';

const $app = document.getElementById('app');
const state = { me: null, info: null, venue: null };

// ---------- 共通 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const yen = (n) => (n == null ? '-' : `${Number(n).toLocaleString('ja-JP')}円`);
const fmtOdds = (n) => (n == null ? '-' : Number(n).toFixed(1));
const pct = (n) => (n == null ? '-' : `${n}%`);
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const fmtDate = (d) => {
  const x = new Date(`${d}T12:00:00+09:00`);
  return `${x.getMonth() + 1}/${x.getDate()}(${WEEK[x.getDay()]})`;
};
const fmtDateTime = (iso) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const gradeCls = (g) => ({ '3勝': 'C3', '2勝': 'C2', '1勝': 'C1' }[g] || String(g).replace('J・', ''));
const grade = (g) => (g ? `<span class="grade ${esc(gradeCls(g))}">${esc(g)}</span>` : '');

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2500);
}

// ---------- 通信中の表示 ----------
// どの通信でも、少し時間がかかったら画面の上に細いバーを流す。
let inflight = 0;
let barTimer = null;
function progress(delta) {
  inflight = Math.max(0, inflight + delta);
  const bar = document.getElementById('progress');
  if (!bar) return;
  clearTimeout(barTimer);
  if (inflight > 0) barTimer = setTimeout(() => bar.classList.add('on'), 120);
  else bar.classList.remove('on');
}

/** ボタンを押したら、終わるまでぐるぐるを出して二度押しを防ぐ */
async function withBusy(btn, fn) {
  if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try { return await fn(); } finally {
    if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove('loading'); }
  }
}

// 確認・入力のダイアログ（GAS の画面の中ではブラウザの confirm / prompt が出ないことがあるので自前で出す）
function dialog({ message, ok = 'OK', input = null }) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'dlg';
    d.innerHTML = `<div class="dlg-back"></div><div class="dlg-box" role="dialog" aria-modal="true">
      <p>${esc(message)}</p>
      ${input ? `<input class="dlg-in" ${input.inputmode ? `inputmode="${input.inputmode}"` : ''} autocomplete="off">` : ''}
      <div class="dlg-btns"><button class="btn" data-v="0">やめる</button><button class="btn ${ok === '削除する' ? 'danger' : 'primary'}" data-v="1">${esc(ok)}</button></div></div>`;
    document.body.appendChild(d);
    const inp = d.querySelector('.dlg-in');
    const done = (v) => { d.remove(); resolve(v); };
    d.querySelector('[data-v="0"]').onclick = () => done(input ? null : false);
    d.querySelector('.dlg-back').onclick = () => done(input ? null : false);
    d.querySelector('[data-v="1"]').onclick = () => done(input ? inp.value.trim() || null : true);
    (inp || d.querySelector('[data-v="1"]')).focus();
  });
}
// 説明などを重ねて見せる（閉じると元の画面のまま）
function showSheet(title, html) {
  const d = document.createElement('div');
  d.className = 'dlg';
  d.innerHTML = `<div class="dlg-back"></div><div class="dlg-box sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <h2>${esc(title)}</h2><div class="sheet-body">${html}</div>
    <div class="dlg-btns"><button class="btn primary" data-v="1">閉じる</button></div></div>`;
  document.body.appendChild(d);
  const close = () => d.remove();
  d.querySelector('.dlg-back').onclick = close;
  d.querySelector('[data-v="1"]').onclick = close;
  d.querySelector('[data-v="1"]').focus();
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-help]');
  if (!b) return;
  ev.preventDefault();
  if (b.dataset.help === 'bets') showSheet('馬券の種類', helpBetsHtml());
  if (b.dataset.help === 'ways') showSheet('買い方のちがい', helpWaysHtml());
  if (b.dataset.help === 'marks') showSheet('印の意味', helpMarksHtml());
});
const askConfirm = (message, ok) => dialog({ message, ok });
const askInput = (message, input = {}) => dialog({ message, input });

/** 保存などの間、画面の下に「◯◯中…」の吹き出しを出し、終わったら結果を出す */
async function withPopup(message, fn, done) {
  const pop = document.getElementById('busy-pop');
  pop.querySelector('span').textContent = message;
  pop.classList.add('show');
  try {
    const r = await fn();
    pop.classList.remove('show');
    if (done) toast(`✓ ${done}`);
    return r;
  } catch (e) {
    pop.classList.remove('show');
    throw e;
  }
}

async function api(path, opts = {}) {
  let status;
  let data;
  const method = opts.method || 'GET';
  if (method !== 'GET') cache.clear(); // 書き込んだら、覚えている表示用データは捨てる
  if (!opts.quiet) progress(1);
  try {
  if (window.KB_API) {
    // GAS 版: google.script.run 経由（gas/client/transport.js）
    ({ status, data } = await window.KB_API(opts.method || 'GET', path, opts.body));
  } else {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    status = res.status;
    data = await res.json().catch(() => ({}));
  }
  } finally {
    if (!opts.quiet) progress(-1);
  }
  data ||= {};
  if (status === 401 && !path.startsWith('/api/login')) { nav.go('#/login', { replace: true }); throw new Error(data.error); }
  // サーバー（GAS）が古くて、この画面が使う機能がまだ無いとき
  if (status === 404 && data.error === '見つかりません') data.error = 'サーバー側（GAS）が古いため、この画面はまだ使えません。管理者の人に、GAS の Code.js・index.html を貼り直して「新バージョン」でデプロイしてもらってください。';
  if (status >= 400) { const e = new Error(data.error || `エラー (${status})`); e.data = data; throw e; }
  return data;
}

// ---------- 表示用データの覚え書き ----------
// 一度見た画面は覚えておいてすぐ出し、裏で新しいデータを取り直して、変わっていたら描き直す。
const cache = new Map();
let routeSeq = 0;
const FRESH_MS = 4000;

async function load(path) {
  const hit = cache.get(path);
  if (hit?.promise) {
    try { return await hit.promise; } catch (e) { cache.delete(path); }
  } else if (hit) {
    if (Date.now() - hit.at > FRESH_MS) {
      const seq = routeSeq;
      api(path, { quiet: true }).then((d) => {
        cache.set(path, { data: d, at: Date.now() });
        if (seq === routeSeq && !state.dirty && JSON.stringify(d) !== JSON.stringify(hit.data)) {
          const y = window.scrollY;
          route().then(() => window.scrollTo(0, y));
        }
      }).catch(() => {});
    }
    return hit.data;
  }
  const d = await api(path);
  cache.set(path, { data: d, at: Date.now() });
  return d;
}

/** よく開く画面のデータを先に取っておく（裏で静かに） */
function prefetch(paths, delay = 400) {
  setTimeout(() => {
    for (const p of paths) {
      if (cache.has(p)) continue;
      const promise = api(p, { quiet: true }).then((d) => { cache.set(p, { data: d, at: Date.now() }); return d; });
      promise.catch(() => cache.delete(p));
      cache.set(p, { promise });
    }
  }, delay);
}

const PAGE_TITLE = { home: 'レース', rank: 'ランキング', admin: '管理', me: 'マイページ', members: 'メンバー', member: 'メンバー', help: '使い方' };

function setNav(name) {
  const me = state.me;
  document.getElementById('menu-btn').hidden = !me;
  document.getElementById('nav-admin').hidden = !me?.isAdmin;
  document.getElementById('page-title').textContent = PAGE_TITLE[name] || '';
  if (me) {
    const initial = (me.name || '?').slice(0, 1);
    document.getElementById('me-big').textContent = initial;
    document.getElementById('me-big').style.background = avatarColor(me);
    document.getElementById('me-name').textContent = me.name;
    document.getElementById('me-role').textContent = me.isAdmin ? '管理者' : 'メンバー';
  }
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
  closeMenu();
}

// ---------- メニュー ----------
const drawer = document.getElementById('drawer');
const menuBtn = document.getElementById('menu-btn');
function openMenu() {
  drawer.hidden = false;
  requestAnimationFrame(() => drawer.classList.add('open'));
  menuBtn.setAttribute('aria-expanded', 'true');
  document.body.classList.add('lock');
  drawer.querySelector('.drawer-panel a, .drawer-panel button')?.focus({ preventScroll: true });
}
function closeMenu() {
  if (drawer.hidden) return;
  drawer.classList.remove('open');
  menuBtn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('lock');
  setTimeout(() => { if (!drawer.classList.contains('open')) drawer.hidden = true; }, 200);
}
menuBtn.onclick = openMenu;
drawer.addEventListener('click', (ev) => { if (ev.target.closest('[data-close], a[data-nav]')) closeMenu(); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeMenu(); });

// ---------- 再読み込み（ホーム画面のアプリにはブラウザの再読み込みボタンが無いので） ----------
async function reloadApp() {
  if (state.dirty && !(await dialog({ message: '保存していない予想があります。再読み込みしますか？', ok: '再読み込み' }))) return;
  location.reload();
}
document.getElementById('reload').onclick = reloadApp;

// ---------- ホーム画面に追加 ----------
//  - GAS の画面（Google のページ）では追加できないので、ログインしたままアプリ版へ移って手順を出す
//  - アプリ版: Android は「インストール」を直接出す。iPhone は共有ボタンからの手順を出す
const isStandaloneApp = () => !!(window.navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches);
function appUrlWithToken(extra = '') {
  let token = '';
  try { token = localStorage.getItem('keiba-board-token') || ''; } catch (e) { /* 読めない端末 */ }
  const q = [token && `t=${encodeURIComponent(token)}`, extra].filter(Boolean).join('&');
  return `${state.info?.appUrl || ''}${q ? `?${q}` : ''}`;
}
function setupInstallItem() {
  const el = document.getElementById('install');
  if (!el) return;
  const gas = isGasPage();
  el.hidden = isStandaloneApp() || (gas && !state.info?.appUrl);
  if (el.hidden) return;
  if (gas) {
    el.href = appUrlWithToken('install=1');
    el.onclick = () => closeMenu();
  } else {
    el.removeAttribute('target');
    el.onclick = (ev) => { ev.preventDefault(); closeMenu(); showInstall(); };
  }
}
async function showInstall() {
  if (window.KB_INSTALL) {
    const ev = window.KB_INSTALL;
    window.KB_INSTALL = null;
    ev.prompt();
    try { await ev.userChoice; } catch (e) { /* 閉じられた */ }
    return;
  }
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const inApp = /Line\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(ua);
  const steps = inApp
    ? `<p>LINE などのアプリの中のブラウザでは追加できません。右下（または右上）のメニューから<b>「Safari で開く」「ブラウザで開く」</b>を選んでから、もう一度このボタンを押してください。</p>`
    : ios
      ? `<ol class="inst-steps">
          <li><span class="inst-ic"><svg viewBox="0 0 24 24"><path d="M12 15V3m-4 4 4-4 4 4M6 11H5v10h14V11h-1"/></svg></span><span>画面の下（iPad は右上）の<b>共有ボタン</b>を押す</span></li>
          <li><span class="inst-ic"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg></span><span>下にスクロールして<b>「ホーム画面に追加」</b>を押す</span></li>
          <li><span class="inst-ic">✓</span><span>右上の<b>「追加」</b>を押すと、ホーム画面にアイコンができます</span></li>
        </ol>
        ${/CriOS|FxiOS|EdgiOS/.test(ua) ? '<p class="muted small">Chrome などでは、右上（または右下）の共有ボタンから同じように追加できます。うまくいかなければ Safari で開いてください。</p>' : ''}`
      : `<ol class="inst-steps">
          <li><span class="inst-ic">⋮</span><span>右上の<b>メニュー（⋮）</b>を押す</span></li>
          <li><span class="inst-ic"><svg viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M12 7v7m-3-3 3 3 3-3"/></svg></span><span><b>「ホーム画面に追加」</b>または<b>「アプリをインストール」</b>を押す</span></li>
        </ol>`;
  const d = document.createElement('div');
  d.className = 'dlg';
  d.innerHTML = `<div class="dlg-back"></div><div class="dlg-box inst-box" role="dialog" aria-modal="true" aria-label="ホーム画面に追加">
    <b class="inst-title">📱 ホーム画面に追加</b>
    <p class="muted small">追加すると、アプリのように全画面で開けて、ログインもこの端末に保存されます。</p>
    ${steps}
    <div class="dlg-btns"><button class="btn primary" data-v="1">わかった</button></div></div>`;
  document.body.appendChild(d);
  const done = () => d.remove();
  d.querySelector('.dlg-back').onclick = done;
  d.querySelector('[data-v="1"]').onclick = done;
  if (ios && !inApp) d.querySelector('.inst-box').classList.add('ios');
}
// GAS の画面の「ホーム画面に追加」から来たときは、すぐ手順を出す
function maybeShowInstallOnArrival() {
  let flag = null;
  try { flag = sessionStorage.getItem('keiba-board-install'); sessionStorage.removeItem('keiba-board-install'); } catch (e) { /* 読めない端末 */ }
  if (flag && !isGasPage() && !isStandaloneApp()) setTimeout(showInstall, 400);
}

// 画面のいちばん上で下に引っぱって離すと再読み込み（ホーム画面のアプリ・スマホのとき）
(() => {
  const standalone = window.navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches;
  if (!standalone || !('ontouchstart' in window)) return;
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.innerHTML = '<span class="ptr-ic" aria-hidden="true"></span><span class="ptr-t">引っぱって再読み込み</span>';
  document.body.appendChild(ind);
  const LIMIT = 80;
  let y0 = null;
  let dy = 0;
  window.addEventListener('touchstart', (ev) => {
    y0 = window.scrollY <= 0 && !document.querySelector('.dlg, .sheet-back') ? ev.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  window.addEventListener('touchmove', (ev) => {
    if (y0 == null) return;
    dy = ev.touches[0].clientY - y0;
    if (dy <= 0 || window.scrollY > 0) { ind.style.transform = ''; ind.classList.remove('on', 'ready'); return; }
    const d = Math.min(dy * 0.5, LIMIT);
    ind.classList.add('on');
    ind.classList.toggle('ready', dy > LIMIT * 1.6);
    ind.querySelector('.ptr-t').textContent = dy > LIMIT * 1.6 ? '離すと再読み込み' : '引っぱって再読み込み';
    ind.style.transform = `translate(-50%, ${d}px)`;
  }, { passive: true });
  window.addEventListener('touchend', () => {
    if (y0 == null) return;
    const go = dy > LIMIT * 1.6 && window.scrollY <= 0;
    y0 = null;
    ind.style.transform = '';
    ind.classList.remove('on', 'ready');
    if (go) {
      ind.querySelector('.ptr-t').textContent = '読み込み中…';
      ind.classList.add('loading');
      reloadApp();
      setTimeout(() => ind.classList.remove('loading'), 3000);
    }
  });
})();

// しばらく裏にいたアプリに戻ってきたら、今の画面を新しいデータで描き直す（未保存の予想があるときは何もしない）
(() => {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 10 * 60 * 1000 && state.me && !state.dirty && !document.querySelector('.dlg, .sheet-back')) route();
  });
})();

document.getElementById('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  state.me = null;
  nav.go('#/login');
};

// ---------- ルーター ----------
// 読み込みに少しかかるときは、画面の形だけ先に出す（押したことがすぐ分かるように）
function skeleton(kind) {
  const line = (w, h = 14) => `<span class="sk" style="width:${w};height:${h}px"></span>`;
  const card = (inner, cls = '') => `<div class="card sk-card ${cls}">${inner}</div>`;
  if (kind === 'race') {
    return `<div class="sk-row">${line('42%', 36)}${line('26%', 36)}</div>
      ${card(`${line('18%', 24)}${line('40%', 14)}${line('70%', 30)}${line('85%', 26)}`, 'sk-hero')}
      ${card(`<div class="sk-row">${line('22%', 44)}${line('22%', 44)}${line('22%', 44)}${line('22%', 44)}</div>`)}
      ${card(Array.from({ length: 5 }, () => `<div class="sk-row">${line('40px', 40)}${line('60%', 40)}${line('40px', 40)}</div>`).join(''))}`;
  }
  return `${card(`<div class="sk-row">${line('30%', 48)}${line('30%', 48)}${line('30%', 48)}</div>`)}
    ${card(`${line('20%', 24)}${line('65%', 32)}${line('80%', 16)}`, 'sk-hero')}
    ${card(`${line('50%', 22)}`)}${card(`${line('50%', 22)}`)}`;
}

async function route() {
  const hash = nav.get().slice(1) || '/';
  const parts = hash.split('/').filter(Boolean);
  const seq = ++routeSeq;
  state.dirty = false;
  const skTimer = setTimeout(() => {
    if (seq === routeSeq && state.me) $app.innerHTML = skeleton(parts[0] === 'r' ? 'race' : 'home');
  }, 150);
  try {
    if (!state.info) {
      // 最初の1回: ログイン確認と同時に、トップのデータも取りに行く（往復を1回減らす）
      if (!parts.length) prefetch(['/api/home'], 0);
      state.info = await api('/api/me');
      setupInstallItem();
      maybeShowInstallOnArrival();
      state.me = state.info.user;
    }
    if (parts[0] === 'help') return renderHelp(parts[1]);
    if (!state.me && parts[0] !== 'login') { nav.go('#/login', { replace: true }); return; }
    if (parts[0] === 'login') return renderLogin();
    if (parts[0] === 'r') return await renderRace(parts[1], parts[2]);
    if (parts[0] === 'rank') return await renderRanking(parts[1]);
    if (parts[0] === 'admin') return await renderAdmin();
    if (parts[0] === 'me') return await renderMember(state.me.id);
    if (parts[0] === 'u' && parts[1]) return await renderMember(parts[1]);
    if (parts[0] === 'members') return await renderMembers();
    return await renderHome(parts[0] === 'd' ? parts[1] : null);
  } catch (e) {
    if (e.message && seq === routeSeq) $app.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  } finally {
    clearTimeout(skTimer);
  }
}

// ---------- 画面の移動 ----------
// GAS の Web アプリは画面が iframe の中にあり location.hash が使えないので、今いる場所を自前で持つ。
// 戻るボタンは、GAS では google.script.history、ふつうのブラウザでは history API で効かせる。
const nav = (() => {
  const gh = window.google?.script?.history;
  let cur = gh ? '' : location.hash;
  const show = () => { window.scrollTo(0, 0); route(); };
  if (gh) {
    gh.setChangeHandler((e) => { cur = e.location?.hash ? `#${e.location.hash}` : ''; show(); });
  } else {
    const sync = () => { if (location.hash !== cur) { cur = location.hash; show(); } };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
  }
  return {
    get: () => cur,
    /** 画面は描き直さず、今いる場所だけ書き換える（タブの切り替えなど） */
    set(hash) {
      cur = hash;
      try {
        if (gh) gh.replace(null, null, hash.slice(1));
        else history.replaceState(null, '', hash);
      } catch (e) { /* 履歴に積めなくても動かす */ }
    },
    go(hash, { replace = false } = {}) {
      if (hash === cur) { show(); return; }
      cur = hash;
      try {
        if (gh) (replace ? gh.replace : gh.push)(null, null, hash.slice(1));
        else history[replace ? 'replaceState' : 'pushState'](null, '', hash);
      } catch (e) { /* 履歴に積めなくても画面は動かす */ }
      show();
    },
    start() {
      if (window.__kb) window.__kb.started = true;
      route();
    },
  };
})();

// 画面内の「#/...」リンクは自前で移動する
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('a[href^="#"]');
  if (!a || a.target || ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button) return;
  ev.preventDefault();
  nav.go(a.getAttribute('href'));
});

// 読み込みで止まったときに、理由が画面に出るようにする
window.addEventListener('error', (ev) => {
  if (document.getElementById('boot-loading')) $app.innerHTML = `<div class="card error">画面の読み込みでエラーが起きました：${esc(ev.message)}</div>`;
});
setTimeout(() => {
  const loading = document.getElementById('boot-loading');
  if (loading) loading.textContent = '読み込みに時間がかかっています…（通信が遅いか、サーバーでエラーが起きている可能性があります）';
}, 15000);

nav.start();

// ---------- ログイン ----------
// GAS の画面（Google のページの中）で開いているか
const isGasPage = () => !!window.google?.script?.run;
const APP_HINT_KEY = 'keiba-board-app-hint';
// GAS の画面で開いている人に、ログインが保存されるアプリ版を案内する（ログインしたまま移れる）
function appVersionCard() {
  if (!isGasPage() || !state.info?.appUrl || localStorage.getItem(APP_HINT_KEY)) return '';
  const href = appUrlWithToken('install=1');
  return `<div class="card app-hint"><b>📱 ログインを毎回しなくてよくなります</b>
    <p>アプリ版で開いて「ホーム画面に追加」すると、ログインが保存されます（このボタンならログインしたまま移れます）。</p>
    <div class="ah-btns"><a class="btn primary small" href="${esc(href)}" target="_top">アプリ版を開く</a><button type="button" class="btn small" id="app-hint-x">今は使わない</button></div></div>`;
}

function renderLogin() {
  setNav(null);
  const need = state.info?.needPasscode;
  $app.innerHTML = `
  <form class="card login" id="login">
    <h1>🏇 競馬予想ボード</h1>
    <p class="muted small">仲間内で予想を共有するためのページです。初めての人は、名前と暗証番号を決めて登録してください。</p>
    <label class="field"><span>名前（ニックネーム）</span><input name="name" maxlength="20" autocomplete="username" required></label>
    <label class="field"><span>暗証番号（4〜8桁の数字）</span><input name="pin" type="password" inputmode="numeric" pattern="\\d{4,8}" autocomplete="current-password" required></label>
    ${need ? '<label class="field"><span>合言葉（初回登録のときだけ）</span><input name="passcode" autocomplete="off"></label>' : ''}
    <p class="error" id="err"></p>
    <button class="btn primary" style="width:100%">ログイン / 登録</button>
    <a class="login-help" href="#/help">はじめての人へ・使い方を見る</a>
  </form>
  ${isGasPage() && state.info?.appUrl ? `<div class="card app-hint"><b>毎回ログインが必要になるときは</b>
    <p>この画面（Google のページ）は、iPhone などではログインが保存されないことがあります。<a href="${esc(state.info.appUrl)}" target="_top">アプリ版</a>で開いてホーム画面に追加すると、ログインが保存されます。</p></div>` : ''}`;
  document.getElementById('login').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    try {
      const r = await withBusy(ev.target.querySelector('button'), () => api('/api/login', { method: 'POST', body: Object.fromEntries(f) }));
      state.me = r.user;
      state.info.user = r.user;
      nav.go('#/');
    } catch (e) {
      document.getElementById('err').textContent = e.message;
    }
  };
}

// ---------- 開催日・レース一覧 ----------
const GRADE_RANK = { G1: 1, G2: 2, G3: 3, L: 4 };
const gradeRank = (g) => GRADE_RANK[g] || 9;

// 払戻の金額で色分け（100円あたり）
function payTier(pay) {
  if (pay == null) return '';
  if (pay >= 10000) return 'p4';
  if (pay >= 5000) return 'p3';
  if (pay >= 1000) return 'p2';
  return 'p1';
}
const payHtml = (pay) => `<span class="pay ${payTier(pay)}">${yen(pay)}</span>${pay >= 10000 ? '<span class="man">万馬券</span>' : ''}`;

function countdown(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return '発走済み';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `締切まであと${m}分`;
  const h = Math.floor(m / 60);
  if (h < 24) return `締切まであと${h}時間${m % 60}分`;
  return `締切まであと${Math.floor(h / 24)}日`;
}

// 開いている競馬場（ページを移っても覚えておく）
const openVenues = new Set((() => { try { return JSON.parse(sessionStorage.getItem('openVenues') || '[]'); } catch { return []; } })());
const rememberVenues = () => { try { sessionStorage.setItem('openVenues', JSON.stringify([...openVenues])); } catch { /* 保存できなくても動く */ } };

// ---------- リアクション ----------
const REACTIONS = ['👍', '🔥', '😂', '😱', '🙏'];
function reactBar(kind, id, list = []) {
  return `<div class="react" data-rk="${kind}" data-rid="${esc(id)}">${list.map((r) => `<button type="button" class="rx ${r.mine ? 'mine' : ''}" data-emoji="${r.e}" title="${esc(r.who.join('、'))}">${r.e}<b>${r.n}</b></button>`).join('')}<button type="button" class="rx-add" aria-label="リアクションを付ける">☺︎<small>＋</small></button></div>`;
}
document.addEventListener('click', async (ev) => {
  const add = ev.target.closest('.rx-add');
  const bar = ev.target.closest('.react');
  if (!bar) { document.querySelectorAll('.rx-pick').forEach((x) => x.remove()); return; }
  if (add) {
    const open = bar.querySelector('.rx-pick');
    document.querySelectorAll('.rx-pick').forEach((x) => x.remove());
    if (!open) bar.insertAdjacentHTML('beforeend', `<span class="rx-pick">${REACTIONS.map((e) => `<button type="button" data-emoji="${e}">${e}</button>`).join('')}</span>`);
    return;
  }
  const b = ev.target.closest('[data-emoji]');
  if (!b) return;
  try {
    const r = await api('/api/reactions', { method: 'POST', body: { kind: bar.dataset.rk, id: bar.dataset.rid, emoji: b.dataset.emoji }, quiet: true });
    bar.outerHTML = reactBar(bar.dataset.rk, bar.dataset.rid, r.reactions.map((x) => x));
  } catch (e) { toast(e.message); }
});

// ---------- 的中のお祝い ----------
const HIT_SEEN_KEY = 'keiba-board-hits-seen';
const seenHits = () => { try { return new Set(JSON.parse(localStorage.getItem(HIT_SEEN_KEY) || '[]')); } catch { return new Set(); } };
function markHitsSeen(keys) {
  const s = seenHits();
  keys.forEach((k) => s.add(k));
  localStorage.setItem(HIT_SEEN_KEY, JSON.stringify([...s].slice(-200)));
}
function confetti(n = 70) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  box.setAttribute('aria-hidden', 'true');
  const colors = ['#ff4f8b', '#ffd23f', '#00a862', '#3fa9f5', '#9b6bff', '#ff9f1c'];
  box.innerHTML = Array.from({ length: n }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${colors[i % colors.length]};animation-delay:${(Math.random() * 0.6).toFixed(2)}s;animation-duration:${(2.2 + Math.random() * 1.6).toFixed(2)}s;--dx:${Math.round(Math.random() * 160 - 80)}px;--r:${Math.round(Math.random() * 720)}deg;width:${6 + Math.round(Math.random() * 6)}px"></i>`).join('');
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 4800);
}
const hitTitle = (h) => `${esc(h.race.venue || '')}${h.race.raceNo}R ${esc(h.race.name || '')}`;
const hitBest = (h) => (h.best ? `${BET_TYPES[h.best.type]?.label || ''} ${h.best.combo.join(BET_TYPES[h.best.type]?.ordered ? '→' : '-')}` : '');
function hitsSection(hits) {
  if (!hits?.length) return '';
  return `<section class="hits" aria-label="最近の的中">
    <h2 class="hits-h">🎉 最近の的中</h2>
    <div class="hits-list">${hits.map((h) => `<a class="hit-card ${h.ret >= 10000 ? 'big' : ''} ${h.user.id === state.me.id ? 'me' : ''}" href="#/r/${h.race.id}/all">
      <span class="hc-av" style="background:${avatarColor(h.user)}">${esc(h.user.name.slice(0, 1))}</span>
      <span class="hc-main"><b class="one">${esc(h.user.name)}${h.user.id === state.me.id ? '<span class="you">あなた</span>' : ''}</b>
        <small class="one">${hitTitle(h)}</small>
        <small class="one">${esc(hitBest(h))}</small></span>
      <span class="hc-pay"><b>${yen(h.ret)}</b><small>${h.invest ? `回収 ${Math.round((h.ret / h.invest) * 100)}%` : ''}</small></span>
    </a>`).join('')}</div></section>`;
}
// 初めて見る的中があれば、お祝いを出す（自分の的中は大きく）
function celebrateHits(hits) {
  if (!hits?.length) return;
  const seen = seenHits();
  const fresh = hits.filter((h) => !seen.has(h.key));
  if (!fresh.length) return;
  markHitsSeen(fresh.map((h) => h.key));
  const mine = fresh.filter((h) => h.user.id === state.me.id).sort((a, b) => b.ret - a.ret)[0];
  const big = fresh.filter((h) => h.ret >= 10000).sort((a, b) => b.ret - a.ret)[0];
  if (mine) {
    confetti(110);
    const d = document.createElement('div');
    d.className = 'dlg';
    d.innerHTML = `<div class="dlg-back"></div><div class="dlg-box hit-pop" role="dialog" aria-modal="true">
      <div class="hp-burst" aria-hidden="true">🎯</div>
      <h2>的中おめでとう！</h2>
      <p class="hp-race">${hitTitle(mine)}</p>
      <p class="hp-ticket">${esc(hitBest(mine))}</p>
      <p class="hp-ret"><b>${yen(mine.ret)}</b><small>払戻（購入 ${yen(mine.invest)}）</small></p>
      <div class="dlg-btns"><a class="btn" href="#/r/${mine.race.id}/result">結果を見る</a><button class="btn primary" data-v="1">やったー</button></div></div>`;
    document.body.appendChild(d);
    const close = () => d.remove();
    d.querySelector('.dlg-back').onclick = close;
    d.querySelector('[data-v="1"]').onclick = close;
    d.querySelector('a').onclick = close;
  } else if (big) {
    confetti(70);
    toast(`🎉 ${big.user.name}さんが ${big.race.venue}${big.race.raceNo}R で ${yen(big.ret)} 的中！`);
  } else {
    toast(`🎉 ${fresh[0].user.name}さんが ${fresh[0].race.venue}${fresh[0].race.raceNo}R で的中！`);
  }
}

const HELP_TIP_KEY = 'keiba-board-help-tip';
// サーバー（GAS）が画面より古いとき（貼り直し・新バージョンのデプロイ忘れ）に出す
function staleServerCard() {
  const v = state.info?.apiVersion || 0;
  if (v >= API_VERSION) return '';
  return `<div class="card stale-srv"><b>⚠ サーバー（GAS）の更新が必要です</b>
    <p>画面は新しくなっていますが、GAS 側が古いままです。マイページ・予想オッズ・AI予想・リアクションなどが動きません。</p>
    <ol><li>Apps Script のエディタで <b>Code.js</b> と <b>index.html</b> を新しいものに貼り替えて保存</li>
    <li>右上「デプロイ」→「デプロイを管理」→ 鉛筆マーク →「バージョン」を<b>「新バージョン」</b>にして「デプロイ」</li></ol>
    <small>保存だけでは反映されません（URL はそのまま使えます）。${state.me?.isAdmin ? '' : '管理者の人に伝えてください。'}</small></div>`;
}

async function renderHome(date) {
  setNav('home');
  const seq = routeSeq;
  const home = await load(`/api/home${date ? `?date=${date}` : ''}`);
  if (seq !== routeSeq) return; // 読み込み中に別の画面へ移った
  const { dates, races } = home;
  date = home.date;
  const today = state.info.today;
  const venues = [...new Set(races.map((r) => r.venue))];
  const graded = races.filter((r) => gradeRank(r.grade) <= 3).sort((a, b) => gradeRank(a.grade) - gradeRank(b.grade) || a.raceNo - b.raceNo);

  const dateBar = renderDateBar(dates, date, today);
  const showTip = !localStorage.getItem(HELP_TIP_KEY);
  $app.innerHTML = `
    ${dateBar}
    ${staleServerCard()}
    ${appVersionCard()}
    ${hitsSection(home.hits)}
    ${showTip ? `<div class="card help-tip"><span class="ht-ic" aria-hidden="true">?</span><a href="#/help"><b>はじめての人へ</b><small>予想のしかた・馬券の種類・用語をまとめました</small></a><button class="ht-x" aria-label="閉じる">×</button></div>` : ''}
    ${races.length ? '' : `<div class="card muted">${fmtDate(date)} のレースはまだ取得されていません。出馬表は通常、開催の2日前（木曜）ごろに出ます。${state.me.isAdmin ? '<br><a href="#/admin">管理画面</a>から手動で取得もできます。' : ''}</div>`}
    ${graded.length ? `<div class="features">${graded.map(featureCard).join('')}</div>` : ''}
    ${home.ahead?.length ? `<section class="ahead" aria-label="この先の大レース">
      <h2 class="ahead-h">この先の大レース<small>登録馬が出ています。枠順確定前でも印を付けられます</small></h2>
      <div class="ahead-list">${home.ahead.map((r) => aheadCard(r, today)).join('')}</div></section>` : ''}
    ${venues.map((v) => {
      const list = races.filter((r) => r.venue === v);
      const main = [...list].sort((a, b) => gradeRank(a.grade) - gradeRank(b.grade) || b.raceNo - a.raceNo).find((r) => r.raceNo === 11 || r.grade) || list.at(-1);
      const mine = list.filter((r) => r.mine).length;
      const done = list.filter((r) => r.hasResult).length;
      const key = `${date}:${v}`;
      return `<details class="card venue" data-key="${esc(key)}" ${openVenues.has(key) ? 'open' : ''}>
        <summary>
          <span class="venue-name">${esc(v)}</span>
          <span class="v-info">
            <span class="v-sub">${list[0].kai ? `${list[0].kai}回${esc(v)}${list[0].day}日目 ・ ` : ''}${done === list.length ? '全R確定' : done ? `${done}/${list.length}R確定` : `${list.length}R`}</span>
            ${main ? `<span class="v-main">${main.raceNo}R ${grade(main.grade)}${esc(main.name)}</span>` : ''}
          </span>
          <span class="v-mine ${mine ? 'on' : ''}">予想<b>${mine}</b>/${list.length}</span>
          <span class="chev" aria-hidden="true"></span>
        </summary>
        <div class="races">${list.map(raceItem).join('')}</div>
      </details>`;
    }).join('')}`;
  celebrateHits(home.hits);
  $app.querySelector('#day-cal')?.addEventListener('click', () => openCalendar(dates, date, today));
  $app.querySelector('#app-hint-x')?.addEventListener('click', (ev) => {
    localStorage.setItem(APP_HINT_KEY, '1');
    ev.target.closest('.app-hint')?.remove();
  });
  $app.querySelector('.help-tip .ht-x')?.addEventListener('click', (ev) => {
    localStorage.setItem(HELP_TIP_KEY, '1');
    ev.target.closest('.help-tip').remove();
  });
  $app.querySelectorAll('details.venue').forEach((d) => {
    d.addEventListener('toggle', () => { if (d.open) openVenues.add(d.dataset.key); else openVenues.delete(d.dataset.key); rememberVenues(); });
  });
  // 重賞は開く人が多いので、先にデータを取っておく
  prefetch(graded.slice(0, 3).map((r) => `/api/races/${r.id}`));
}

// 開催日のタイル（今日から先の開催日を並べる。昔の日はカレンダーから）
function renderDateBar(dates, date, today) {
  if (!dates.length) return '<div class="card muted small">まだレース情報がありません</div>';
  const per = Math.max(3, Math.min(5, Math.floor((Math.min(innerWidth, 980) - 150) / 64)));
  const idx = Math.max(0, dates.findIndex((d) => d.date === date));
  // 今日以降の最初の開催日から並べる（過去の日を見ているときはその日から）
  const firstUp = dates.findIndex((d) => d.date >= today);
  const base = firstUp < 0 ? Math.max(0, dates.length - per) : firstUp;
  const start = idx < base ? idx : Math.min(Math.max(base, idx - per + 1), Math.max(base, dates.length - per));
  const shown = dates.slice(start, start + per);
  const prev = dates[idx - 1]?.date;
  const next = dates[idx + 1]?.date;
  const past = date < today && firstUp >= 0;
  const tile = (d) => {
    const x = new Date(`${d.date}T12:00:00+09:00`);
    const wd = x.getDay();
    const g = d.top?.grade;
    return `<a class="day ${d.date === date ? 'on' : ''} ${d.date === today ? 'today' : ''} ${d.date < today ? 'past' : ''} ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''}" href="#/d/${d.date}" ${d.date === date ? 'aria-current="date"' : ''} aria-label="${x.getMonth() + 1}月${x.getDate()}日${g ? ` ${esc(g)}あり` : ''}">
      <span class="wd">${d.date === today ? '今日' : WEEK[wd]}</span>
      <b><small>${x.getMonth() + 1}/</small>${x.getDate()}</b>
      ${g ? `<i class="day-g ${esc(g)}">${esc(g)}</i>` : ''}
    </a>`;
  };
  return `<nav class="datebar" id="dates" aria-label="開催日">
    <a class="day-arrow ${prev ? '' : 'off'}" ${prev ? `href="#/d/${prev}"` : 'aria-disabled="true"'} aria-label="前の開催日">‹</a>
    <div class="days" style="--n:${shown.length}">${shown.map(tile).join('')}</div>
    <a class="day-arrow ${next ? '' : 'off'}" ${next ? `href="#/d/${next}"` : 'aria-disabled="true"'} aria-label="次の開催日">›</a>
    <button type="button" class="day-cal" id="day-cal" aria-label="カレンダーで日付を選ぶ"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
  </nav>
  ${past ? `<a class="past-note" href="#/d/${dates[firstUp].date}"><span>過去の開催日（${fmtDate(date)}）を表示中</span><b>最新の開催へ ›</b></a>` : ''}`;
}

// 開催日のカレンダー（レースがある日を押せる。過去の日は予想・コメントがあったレースだけ残っています）
function openCalendar(dates, date, today) {
  const by = new Map(dates.map((d) => [d.date, d]));
  let ym = date.slice(0, 7);
  const minYm = (dates[0]?.date || today).slice(0, 7);
  const maxYm = (dates.at(-1)?.date || today).slice(0, 7);
  const d = document.createElement('div');
  d.className = 'dlg';
  const shiftYm = (v, n) => { const [y, m] = v.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`; };
  const draw = () => {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<span class="cal-d empty"></span>');
    for (let k = 1; k <= n; k++) {
      const ds = `${ym}-${String(k).padStart(2, '0')}`;
      const x = by.get(ds);
      const wd = (first + k - 1) % 7;
      const cls = `cal-d ${x ? 'has' : ''} ${ds === date ? 'on' : ''} ${ds === today ? 'today' : ''} ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''}`;
      cells.push(x ? `<a class="${cls}" href="#/d/${ds}" aria-label="${m}月${k}日 ${x.count}レース${x.top ? ` ${esc(x.top.grade)} ${esc(x.top.name)}` : ''}"><b>${k}</b>${x.top ? `<i class="day-g ${esc(x.top.grade)}">${esc(x.top.grade)}</i>` : '<i class="cal-dot"></i>'}</a>` : `<span class="${cls}"><b>${k}</b></span>`);
    }
    const gs = dates.filter((x) => x.date.startsWith(ym) && x.top && gradeRank(x.top.grade) <= 1);
    d.innerHTML = `<div class="dlg-back"></div><div class="dlg-box cal-box" role="dialog" aria-modal="true" aria-label="開催日のカレンダー">
      <div class="cal-head"><button type="button" class="cal-nav" data-m="-1" ${ym <= minYm ? 'disabled' : ''} aria-label="前の月">‹</button><b>${y}年${m}月</b><button type="button" class="cal-nav" data-m="1" ${ym >= maxYm ? 'disabled' : ''} aria-label="次の月">›</button></div>
      <div class="cal-grid">${WEEK.map((w, i) => `<span class="cal-w ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}${cells.join('')}</div>
      ${gs.length ? `<ul class="cal-g">${gs.map((x) => `<li><a href="#/d/${x.date}"><span>${Number(x.date.slice(8))}日</span>${grade(x.top.grade)}<b class="one">${esc(x.top.name)}</b></a></li>`).join('')}</ul>` : ''}
      <p class="hint">色の付いた日にレースがあります。終わった開催は、だれかが予想・コメントしたレースだけ残っています。</p>
      <div class="dlg-btns">${date !== today ? `<a class="btn" href="#/">今日へ</a>` : ''}<button type="button" class="btn primary" data-v="1">閉じる</button></div></div>`;
  };
  draw();
  document.body.appendChild(d);
  d.addEventListener('click', (ev) => {
    const nav = ev.target.closest('[data-m]');
    if (nav) { ym = shiftYm(ym, Number(nav.dataset.m)); draw(); return; }
    if (ev.target.closest('a') || ev.target.closest('[data-v]') || ev.target.classList.contains('dlg-back')) d.remove();
  });
}

// 1行に収める見出しの文字幅（全角=1・半角=0.55）。CSS で文字の大きさを決めるのに使う
function fitLen(text) {
  let n = 0;
  for (const ch of String(text || '')) n += /[\x20-\x7e｡-ﾟ]/.test(ch) ? 0.55 : 1;
  return Math.max(4, Math.round(n * 10) / 10);
}

function featureCard(r) {
  const foot = r.hasResult
    ? `<span class="one">1着 <b>${esc(r.winner || '')}</b></span>${r.topPay ? `<span class="f-pay">3連単 ${payHtml(r.topPay)}</span>` : ''}`
    : `<span class="f-count">${r.postAt ? countdown(r.postAt) : ''}</span>${r.favorite ? `<span class="one">1番人気 <b>${esc(r.favorite)}</b></span>` : ''}`;
  return `<a class="feature g-${esc(r.grade)}" href="#/r/${r.id}">
    <div class="f-top"><span class="f-grade">${esc(r.grade)}</span><span class="one">${esc(r.venue)}${r.raceNo}R　${esc(r.startTime || '')}発走　${esc(r.course || '')}</span></div>
    <div class="f-name" style="--len:${fitLen(r.name)}"><span class="one">${esc(r.name)}</span></div>
    <div class="f-foot">${foot}</div>
    <div class="f-cta"><span class="one">${r.predictionCount ? `${r.predictionCount}人が予想中` : 'まだ誰も予想していません'}</span>
      <span class="f-btn">${r.hasResult ? '結果を見る' : r.mine ? '予想を見直す' : '予想する'} →</span></div>
  </a>`;
}

// この先の大レース（有馬記念など、日付バーより先のもの）
function aheadCard(r, today) {
  const x = new Date(`${r.date}T12:00:00+09:00`);
  const days = Math.round((x - new Date(`${today}T12:00:00+09:00`)) / 86400000);
  return `<a class="ahead-card g-${esc(r.grade)}" href="#/r/${r.id}">
    <div class="ah-date"><b>${x.getMonth() + 1}/${x.getDate()}</b><span>(${WEEK[x.getDay()]})</span><i>あと${days}日</i></div>
    <div class="ah-main">
      <div class="ah-name">${grade(r.grade)}${esc(r.name)}</div>
      <div class="ah-meta">${esc(r.venue || '')}${r.raceNo}R${r.course ? `・${esc(r.course)}` : ''}${r.headcount ? `・${r.drawFixed ? '' : '登録'}${r.headcount}頭` : ''}</div>
    </div>
    <div class="ah-side ${r.mine ? 'mine' : ''}">${r.mine ? '予想済' : r.predictionCount ? `<b>${r.predictionCount}</b>人` : '予想する'}</div>
  </a>`;
}

function raceItem(r) {
  const side = r.hasResult
    ? `<span class="pay ${payTier(r.topPay)}">${r.topPay ? yen(r.topPay) : '確定'}</span><small>${r.topPay ? '3連単' : ''}</small>`
    : `<b>${r.predictionCount}</b><small>人が予想</small>`;
  const meta = r.hasResult && r.winner
    ? `1着 ${esc(r.winner)}`
    : `${esc(r.startTime || '')}　${esc(r.course || '')}${r.headcount ? `　${r.headcount}頭` : ''}`;
  return `<a class="race-item ${gradeRank(r.grade) <= 3 ? `ri-${esc(r.grade)}` : ''}" href="#/r/${r.id}">
    <div class="race-no ${r.mine ? 'mine' : ''}" ${r.mine ? 'title="予想済み"' : ''}>${r.raceNo}R</div>
    <div class="ri-main"><div class="race-name">${grade(r.grade)}${esc(r.name)}</div><div class="race-meta">${meta}</div></div>
    <div class="ri-side">${side}</div>
  </a>`;
}

// ---------- レース詳細 ----------
const MARK_ORDER = ['◎', '○', '▲', '△', '☆', '✓'];

const TAB_ICONS = {
  card: '<path d="M4 5h16M4 10h16M4 15h16M4 20h10"/>',
  all: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.2c3 .2 5 2.5 5 5.8"/>',
  result: '<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4v1.5A3.5 3.5 0 0 0 7.5 11M17 6h3v1.5a3.5 3.5 0 0 1-3.5 3.5M12 14v4M8.5 20.5h7"/>',
  data: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  talk: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"/>',
};
const tabBtn = (key, label, icon, count) => `<button data-tab="${key}">
  <span class="tab-ico"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${count ? `<span class="cnt">${count}</span>` : ''}</span>
  <span class="tab-label">${label}</span></button>`;

// 予想オッズかどうか（結果が出たあとは本当のオッズなので「予想」と出さない）
const isYoso = (race) => race.oddsKind === 'yoso' && !race.result?.order?.length;
const oddsAtText = (race) => (race.oddsUpdatedAt ? `${isYoso(race) ? '予想オッズ' : 'オッズ'} ${fmtDateTime(race.oddsUpdatedAt)}更新` : 'オッズはまだ取得していません');

async function renderRace(id, tab) {
  setNav('home');
  const seq = routeSeq;
  const data = await load(`/api/races/${id}`);
  // 同じ日・同じ競馬場の前後のレース
  const sameDay = data.sameDay || (await load(`/api/races?date=${data.race.date}`)).races;
  if (seq !== routeSeq) return; // 読み込み中に別の画面へ移った
  const sameVenue = sameDay.filter((r) => r.venue === data.race.venue).sort((a, b) => a.raceNo - b.raceNo);
  const pos = sameVenue.findIndex((r) => r.id === id);
  const prevRace = sameVenue[pos - 1];
  const nextRace = sameVenue[pos + 1];
  const { race, started } = data;
  document.getElementById('page-title').textContent = `${race.venue}${race.raceNo}R`;
  const mine = data.predictions.find((p) => p.user.id === state.me.id);
  const draft = {
    marks: { ...(mine?.marks || {}) },
    tickets: (mine?.tickets || []).map(({ type, mode, kind, axis, multi, cols, amount }) => ({ type, mode, ...(kind ? { kind } : {}), ...(axis ? { axis } : {}), ...(multi ? { multi } : {}), cols, amount })),
    comment: mine?.comment || '',
    confidence: mine?.confidence || null,
  };
  state.savedOnce = !!mine;
  // 保存済みの中身（印を付けて外しただけなら「未保存」にしない）
  state.savedSnap = draftSnap(draft);
  const locked = started && !state.me.isAdmin;
  tab ||= race.result?.confirmed ? 'result' : 'card';

  const entries = race.entries || [];
  const status = race.result?.confirmed
    ? '<span class="status closed">確定</span>'
    : started ? '<span class="status closed">発走済み・結果待ち</span>'
      : race.postAt ? `<span class="status">${countdown(race.postAt)}（${fmtDateTime(race.postAt)}締切）</span>` : '';

  $app.innerHTML = `
    <nav class="subnav" aria-label="レースの移動">
      <a class="back-pill" href="#/d/${race.date}"><span aria-hidden="true">‹</span>${fmtDate(race.date)} ${esc(race.venue)}</a>
      <span class="race-step">
        ${prevRace ? `<a href="#/r/${prevRace.id}" aria-label="前のレース">‹ ${prevRace.raceNo}R</a>` : '<span class="off">‹</span>'}
        <b>${race.raceNo}R</b>
        ${nextRace ? `<a href="#/r/${nextRace.id}" aria-label="次のレース">${nextRace.raceNo}R ›</a>` : '<span class="off">›</span>'}
      </span>
    </nav>
    <div class="card race-head hero ${gradeRank(race.grade) <= 3 ? `hero-${esc(race.grade)}` : ''}">
      <span class="src-links"><a class="src-link" href="${esc(race.sourceUrl)}" target="_blank" rel="noopener">netkeiba ↗</a>${(() => { const j = jraLink(race, started); return `<button type="button" class="src-link" data-jra-action="${esc(j.action)}" data-jra-cname="${esc(j.cname)}">JRA ↗</button>`; })()}</span>
      ${race.grade ? `<span class="hero-grade">${esc(race.grade)}</span>` : ''}<h1><small>${esc(race.venue)}${race.raceNo}R</small>${esc(race.name)}</h1>
      <div class="facts">${[race.startTime && `${race.startTime}発走`, race.course, race.headcount && `${race.headcount}頭`, (race.weather || race.baba) && [race.weather, race.baba && `馬場${race.baba}`].filter(Boolean).join('・')].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</div>
      ${race.conditions ? `<div class="sub small">${esc(race.conditions)}</div>` : ''}
      ${videoLinks(race, started)}
      <div class="hero-acts">${status}
      ${slipBtnHtml(mine?.tickets?.length)}
      ${entries.length && !isDrawFixed(entries) ? '<span class="status predraw">枠順未確定・出走予定馬</span>' : ''}</div>
      ${entries.length && !race.result?.confirmed && !started ? `<div class="odds-bar"><span class="odds-at" id="odds-at">${oddsAtText(race)}</span><button class="odds-refresh" id="odds-refresh" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>オッズ更新</button></div>`
        : race.oddsUpdatedAt && !race.result?.confirmed ? `<span class="odds-at">オッズ ${fmtDateTime(race.oddsUpdatedAt)}更新</span>` : ''}
    </div>
    <div class="tabs" id="tabs" style="--n:${3 + (race.result?.order?.length ? 1 : 0) + (entries.length ? 1 : 0)}">
      ${tabBtn('card', '出馬表', TAB_ICONS.card)}
      ${entries.length ? tabBtn('data', 'データ', TAB_ICONS.data) : ''}
      ${tabBtn('all', 'みんな', TAB_ICONS.all, data.predictions.length + data.hiddenCount)}
      ${race.result?.order?.length ? tabBtn('result', '結果', TAB_ICONS.result) : ''}
      ${tabBtn('talk', 'コメント', TAB_ICONS.talk, data.comments.length)}
    </div>
    <div id="pane"></div>`;

  const panes = {
    card: () => paneCard(data, draft, locked),
    all: () => paneAll(data),
    data: () => paneData(data),
    result: () => paneResult(data),
    talk: () => paneTalk(data),
  };
  let curTab = tab;
  const show = (t) => {
    if (!panes[t]) t = 'card';
    curTab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    panes[t]();
    nav.set(`#/r/${id}/${t}`);
  };
  document.getElementById('tabs').onclick = (ev) => { const t = ev.target.closest('[data-tab]')?.dataset.tab; if (t) show(t); };
  show(tab);

  // オッズ更新: 書きかけの印・買い目はそのままで、オッズだけ差し替える
  bindSlipBtn(data);
  document.getElementById('odds-refresh')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    try {
      const r = await withBusy(btn, () => api(`/api/races/${id}/odds`, { method: 'POST' }));
      const fresh = await api(`/api/races/${id}`, { quiet: true });
      if (isDrawFixed(fresh.race.entries || []) !== isDrawFixed(entries) || (fresh.race.entries || []).length !== entries.length) {
        // 枠順が決まった・出走馬が変わったときは描き直す
        if (state.dirty && !(await askConfirm('出馬表が更新されました。保存していない印・買い目は消えますが、読み込み直しますか？', '読み込み直す'))) return;
        route();
        return;
      }
      const byKey = new Map(fresh.race.entries.map((e) => [entryKey(e), e]));
      for (const e of entries) {
        const f = byKey.get(entryKey(e));
        if (f) { e.odds = f.odds; e.ninki = f.ninki; }
      }
      race.oddsUpdatedAt = fresh.race.oddsUpdatedAt;
      race.oddsKind = fresh.race.oddsKind;
      const at = document.getElementById('odds-at');
      if (at) at.textContent = oddsAtText(race);
      if (curTab === 'card') show('card');
      toast(r.message || 'オッズを更新しました');
    } catch (e) {
      toast(e.message);
    }
  });

  // 前後のレースへすぐ移れるように、先にデータを取っておく
  prefetch([nextRace, prevRace].filter(Boolean).map((r) => `/api/races/${r.id}`));

  if (!entries.length && tab === 'card') {
    document.getElementById('pane').insertAdjacentHTML('afterbegin', '<div class="notice">出馬表がまだ取得されていません。出走馬が決まると自動で表示されます。</div>');
  }
}

// 近走の着順を小さな札で（左が前走）
function rankClass(p) {
  if (p.rank == null) return 'fx';
  return p.rank <= 3 ? `f${p.rank}` : p.rank <= 5 ? 'f4' : 'f9';
}
function formChips(past, max = 5) {
  if (!past?.length) return '<span class="form none">近走なし</span>';
  return `<span class="form" aria-label="近走の着順 ${past.map((p) => p.rankText || '-').join('、')}">${past.slice(0, max).map((p) => `<i class="${rankClass(p)}">${p.rank ?? esc((p.rankText || '-').slice(0, 1))}</i>`).join('')}</span>`;
}
function pastDate(d) {
  const [y, m, day] = d.split('-');
  return `${y === state.info.today.slice(0, 4) ? '' : `${y.slice(2)}/`}${Number(m)}/${Number(day)}`;
}
// netkeiba の詳しいページへのリンク
const NK = {
  horse: (id) => `https://db.netkeiba.com/horse/${encodeURIComponent(id)}/`,
  pedigree: (id) => `https://db.netkeiba.com/horse/ped/${encodeURIComponent(id)}/`,
  race: (id) => `https://db.netkeiba.com/race/${encodeURIComponent(id)}/`,
  search: 'https://db.netkeiba.com/?pid=horse_top',
};
// YouTube の検索へ（JRA 公式チャンネルは重賞の映像を上げている。条件戦は日付・場・R で探す）
const YT = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
const GENERIC_RACE = /(新馬|未勝利|勝クラス|オープン|以上|歳)$/;
const isNamedRace = (name) => !!name && !GENERIC_RACE.test(name.replace(/\s/g, ''));
function raceVideoQuery({ date, venue, name, raceNo }) {
  const [y, m, d] = (date || '').split('-');
  if (isNamedRace(name)) return `${y || ''} ${name}`.trim();
  return `${y ? `${y}年${Number(m)}月${Number(d)}日` : ''} ${venue || ''}${raceNo ? `${raceNo}R` : ''} ${name || ''}`.trim();
}
const ytLink = (q, text, cls = '') => `<a class="yt ${cls}" href="${esc(YT(q))}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.5v9l7.5-4.5z"/></svg>${text}</a>`;

const ext = (href, text, cls = '') => `<a class="ext ${cls}" href="${esc(href)}" target="_blank" rel="noopener">${text}<span aria-hidden="true">↗</span></a>`;

// レースの映像: このレース（発走後）・昨年の同じレース・過去の同じレース
function videoLinks(race, started) {
  const y = Number((race.date || '').slice(0, 4));
  const links = [];
  if (started || race.result?.confirmed) links.push(ytLink(raceVideoQuery(race), 'このレースの映像'));
  if (isNamedRace(race.name) && y) {
    links.push(ytLink(`${y - 1} ${race.name}`, `${y - 1}年の${race.name}`));
    links.push(ytLink(`${race.name} JRA`, '過去の映像を探す'));
  }
  return links.length ? `<div class="vid-links">${links.join('')}</div>` : '';
}

// 騎手: 減量の印（▲△☆◇★）や空白を除いて同じ人か比べる
// 騎手名をくらべやすく（減量の印・空白・「M.」「Ｃ．」などの頭文字を落とす）。出馬表の名前は短く切られている
const jockeyKey = (s) => String(s || '').replace(/[▲△☆◇★\s　]/g, '').replace(/^[A-Za-zＡ-Ｚａ-ｚ]+[.．・]?(?=[^A-Za-zＡ-Ｚａ-ｚ.．・])/, '').replace(/[.．・]/g, '');
const sameJockey = (a, b) => { const x = jockeyKey(a); const y = jockeyKey(b); return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x) || (Math.min(x.length, y.length) >= 2 && (x.includes(y) || y.includes(x)))); };
const jockeyChanged = (e) => !!(e.jockey && e.past?.[0]?.jockey && !sameJockey(e.jockey, e.past[0].jockey));

function jockeyPanel(e) {
  if (!e.jockey) return '';
  const rides = (e.past || []).filter((p) => sameJockey(p.jockey, e.jockey));
  const wins = rides.filter((p) => p.rank === 1).length;
  const top3 = rides.filter((p) => p.rank && p.rank <= 3).length;
  const record = e.past?.length
    ? (rides.length ? `この馬では近${e.past.length}走中 ${rides.length}回騎乗（${wins}勝・3着内${top3}回）` : `この馬には近${e.past.length}走で初騎乗`)
    : '';
  const changed = jockeyChanged(e);
  return `<div class="jk">
    <span class="jk-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="3.2"/><path d="M5 21c.5-4.2 3.3-7 7-7s6.5 2.8 7 7"/><path d="M8.5 5.6C9.3 3.9 10.6 3 12 3s2.7.9 3.5 2.6"/></svg></span>
    <div class="jk-main">
      <div class="jk-name"><b>${esc(e.jockeyFull || e.jockey)}</b>${changed ? `<span class="tag-chg">乗り替わり</span><small>前走 ${esc(e.past[0].jockey)}</small>` : ''}</div>
      ${record ? `<small>${record}</small>` : ''}
    </div>
    <div class="jk-links">${e.jockeyId ? ext(`https://db.netkeiba.com/jockey/${encodeURIComponent(e.jockeyId)}/`, '騎手の成績') : ''}${ytLink(`${jockeyKey(e.jockeyFull || e.jockey)} 騎手`, '騎手の映像')}</div>
  </div>`;
}

function horseLinks(e) {
  return `<div class="pr-links">${e.horseId
    ? `${ext(NK.horse(e.horseId), '全成績・プロフィール')}${ext(NK.pedigree(e.horseId), '血統')}`
    : ext(NK.search, 'netkeiba で馬を探す')}${e.name ? ytLink(`${e.name} 競馬`, 'この馬の映像') : ''}</div>`;
}

function pastPanel(past, e, who = '') {
  if (!past?.length) return `<div class="hr-past">${who}${jockeyPanel(e)}<p class="muted small">近走のデータがありません（初出走、またはまだ取得していません）。</p>${horseLinks(e)}</div>`;
  return `<div class="hr-past">${who}${jockeyPanel(e)}${past.map((p, i) => `
    <div class="pr">
      <span class="pr-rank ${rankClass(p)}"><b>${esc(p.rankText || '-')}</b>${p.rank ? '<small>着</small>' : ''}</span>
      <div class="pr-body">
        <div class="pr-l1"><span class="pr-when">${i === 0 ? '前走' : `${i + 1}走前`}</span>${p.raceId ? `<a class="one race-link" href="${esc(NK.race(p.raceId))}" target="_blank" rel="noopener">${esc(p.race)}</a>` : `<b class="one">${esc(p.race)}</b>`}${p.grade ? grade(p.grade) : ''}${p.date ? ytLink(raceVideoQuery({ date: p.date, venue: p.venue, name: p.race, raceNo: p.raceId ? Number(p.raceId.slice(-2)) : null }), '映像', 'sm') : ''}</div>
        <div class="pr-meta">${[
          `${pastDate(p.date)} ${esc(p.venue)}`, esc(p.course), p.baba && esc(p.baba),
          `${p.headcount ?? '-'}頭${p.umaban ?? '-'}番`, p.ninki && `<b>${p.ninki}人気</b>`, esc(`${p.jockey}${p.weight ? ` ${p.weight}` : ''}`),
        ].filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</div>
        <div class="pr-meta">${[
          p.time && `<b>${esc(p.time)}</b>`, p.last3f && `上がり<b>${esc(p.last3f)}</b>`, p.passage && `通過 ${esc(p.passage)}`, p.bodyWeight && esc(p.bodyWeight),
          p.winner && `${p.rank === 1 ? '2着' : '1着'} ${esc(p.winner)}${p.margin ? `（${esc(p.margin)}）` : ''}`,
        ].filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</div>
      </div>
    </div>`).join('')}${horseLinks(e)}</div>`;
}

const MARK_CLASS = { '◎': 'm1', '○': 'm2', '▲': 'm3', '△': 'm4', '☆': 'm5', '✓': 'm6' };
const mk = (m) => (m ? `<span class="mk ${MARK_CLASS[m] || ''}">${m}</span>` : '');

// みんなの印を、重ねた小さな丸で（強い印から最大3つ。残りは +N）
//   ai: AI の印（AI のぶんは s から引いて、黒い縁の丸で同じ列に入れる）。aiHidden なら AI のぶんは出さない
function summaryMarks(s, ai = null, aiHidden = false) {
  const cnt = { ...(s || {}) };
  if (ai && cnt[ai]) cnt[ai] -= 1;
  const all = MARK_ORDER.flatMap((m) => [...(ai === m && !aiHidden ? [{ m, ai: true }] : []), ...Array(Math.max(cnt[m] || 0, 0)).fill({ m })]);
  if (!all.length) return '';
  const shown = all.slice(0, 3);
  const rest = all.length - shown.length;
  const label = all.map((x) => (x.ai ? `AI${x.m}` : x.m)).join(' ');
  return `<span class="crowd" title="みんなの印 ${label}" aria-label="みんなの印 ${label}">${shown.map((x) => (x.ai ? mk(x.m).replace('class="mk ', 'class="mk is-ai ') : mk(x.m))).join('')}${rest > 0 ? `<em>+${rest}</em>` : ''}</span>`;
}

// 誰がどの印を付けたか（近走を開いたときに出す）
function whoMarked(preds, k) {
  const list = (preds || []).filter((p) => p.marks?.[k]).map((p) => ({ m: p.marks[k], name: p.user?.bot ? 'AI' : p.user?.name || '?' }))
    .sort((a, b) => MARK_ORDER.indexOf(a.m) - MARK_ORDER.indexOf(b.m));
  if (!list.length) return '';
  return `<div class="who-marks"><span class="muted small">みんなの印</span>${list.map((x) => `<span class="wm">${mk(x.m)}${esc(x.name)}</span>`).join('')}</div>`;
}

const BET_HINT = {
  tansho: '1着', fukusho: '3着以内', wakuren: '1・2着の枠', umaren: '1・2着',
  wide: '3着内に2頭', umatan: '1着→2着', sanrenpuku: '1〜3着', sanrentan: '1→2→3着',
};

// 払戻の目安（単勝オッズからの推定）
const approxYen = (n) => (n >= 100000 ? `${Math.round(n / 10000).toLocaleString('ja-JP')}万円` : n >= 10000 ? `${(Math.round(n / 1000) / 10).toFixed(1)}万円` : `${n.toLocaleString('ja-JP')}円`);
function estRange(t, entries) {
  const e = estimatePayout(t, entries);
  if (!e) return null;
  return { ...e, text: e.hitMin === e.hitMax ? `約${approxYen(e.hitMin)}` : `約${approxYen(e.hitMin)}〜${approxYen(e.hitMax)}` };
}

// 買い目の組み合わせを短く（券種はバッジで出すので省く）
function ticketShort(t) {
  const def = BET_TYPES[t.type];
  const j = (c) => c.join(',');
  if (t.mode === 'box') return `BOX ${j(t.cols[0] || [])}`;
  if (t.kind === 'nagashi') return `${isMulti(t) ? 'マルチ ' : ''}軸${t.cols.slice(0, t.axis || 1).map((c) => c[0]).join(def.ordered && !isMulti(t) ? '→' : ',')} → ${j(t.cols.at(-1) || [])}`;
  if (t.cols.every((c) => c.length === 1)) return t.cols.map((c) => c[0]).join(def.ordered ? '→' : '-');
  return t.cols.map(j).join(' / ');
}

// 買い目に含まれる馬の名前（列ごと）
function ticketNames(t, entries) {
  if (BET_TYPES[t.type]?.frame) return '';
  const name = (n) => `${n}${entries.find((e) => e.umaban === n)?.name || ''}`;
  if (t.kind === 'nagashi') {
    const axis = t.cols.slice(0, t.axis || 1).map((c) => name(c[0])).join(BET_TYPES[t.type]?.ordered && !isMulti(t) ? '→' : '・');
    const text = `軸 ${axis} → 相手 ${(t.cols.at(-1) || []).map(name).join('・')}`;
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  }
  const cols = t.cols.map((c) => c.map(name).join('・'));
  const text = cols.join(BET_TYPES[t.type]?.ordered && t.mode !== 'box' ? ' → ' : ' ／ ');
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

// 買い目ぜんたいのまとめ（合計・券種ごと・使っている馬・当たったときの目安）
function ticketOverview(tickets, entries, { draftTicket = null } = {}) {
  const list = draftTicket ? [...tickets, draftTicket] : tickets;
  const live = list.filter((t) => expandTicket(t).length);
  if (!live.length) return '<p class="ov-empty">まだ買い目がありません</p>';
  const pts = live.reduce((s, t) => s + expandTicket(t).length, 0);
  const total = live.reduce((s, t) => s + expandTicket(t).length * t.amount, 0);
  const byType = {};
  for (const t of live) {
    const b = (byType[t.type] ||= { n: 0, pts: 0, yen: 0 });
    b.n++; b.pts += expandTicket(t).length; b.yen += expandTicket(t).length * t.amount;
  }
  const horses = {};
  for (const t of live) {
    if (BET_TYPES[t.type]?.frame) continue;
    for (const n of new Set(t.cols.flat())) horses[n] = (horses[n] || 0) + 1;
  }
  const est = live.map((t) => estRange(t, entries)).filter(Boolean);
  const lo = est.length ? Math.min(...est.map((e) => e.hitMin)) : 0;
  const hi = est.length ? Math.max(...est.map((e) => e.hitMax)) : 0;
  const order = Object.keys(BET_TYPES);
  return `<div class="ov">
    <div class="ov-total"><span>${live.length}件・${pts}点</span><b>${yen(total)}</b></div>
    <div class="ov-types">${Object.entries(byType).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([k, b]) => `<span class="ov-type"><span class="bt bt-${k}">${BET_TYPES[k].label}</span><span class="num">${b.pts}点 ${yen(b.yen)}</span></span>`).join('')}</div>
    ${Object.keys(horses).length ? `<div class="ov-horses"><small>使っている馬（数字は入っている買い目の件数）</small><div>${Object.entries(horses).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([n, c]) => {
      const e = entries.find((x) => x.umaban === Number(n));
      return `<span class="ov-h"><span class="uma w${e?.waku ?? ''}">${n}</span><span class="ov-hn">${esc(e?.name || '')}</span>${c > 1 ? `<em>×${c}</em>` : ''}</span>`;
    }).join('')}</div></div>` : ''}
    ${est.length ? `<div class="ov-est"><span>当たったときの払戻の目安</span><b>約${approxYen(lo)}〜${approxYen(hi)}</b></div>` : ''}
  </div>`;
}

// 買い目をタップしたときの詳細（列ごとの馬と、全部の組み合わせ）
function ticketDetail(t, entries) {
  const def = BET_TYPES[t.type];
  const { kind, cols } = slipCols(t);
  const nameOf = (n) => (def.frame ? `${n}枠` : entries.find((e) => e.umaban === n)?.name || '');
  const wakuOf = (n) => (def.frame ? n : entries.find((e) => e.umaban === n)?.waku ?? '');
  const key = (c) => (def.ordered ? c : [...c].sort((a, b) => a - b)).join('-');
  const hit = new Set((t.hits || []).map((h) => key(h.combo)));
  const combos = expandTicket(t);
  const MAX = 120;
  return `<div class="t-detail">
    <div class="td-kind">${def.label}・${kind}</div>
    ${cols.map((c) => `<div class="td-col"><span class="td-lab">${esc(c.label)}</span><div class="td-horses">${c.nums.map((n) => `<span class="td-h"><span class="uma w${wakuOf(n)}">${n}</span><span>${esc(nameOf(n))}</span></span>`).join('')}</div></div>`).join('')}
    <div class="td-combos"><small>組み合わせ ${combos.length}点${combos.length > MAX ? `（最初の${MAX}点）` : ''}</small>
      <div>${combos.slice(0, MAX).map((c) => `<span class="td-c ${hit.has(key(c)) ? 'hit' : ''}">${c.join(def.ordered ? '→' : '-')}</span>`).join('')}</div></div>
  </div>`;
}
document.addEventListener('click', (ev) => {
  const li = ev.target.closest('.tk-tap');
  if (!li || ev.target.closest('button, a, input, textarea')) return;
  li.classList.toggle('open');
  li.setAttribute('aria-expanded', li.classList.contains('open'));
});
document.addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList?.contains('tk-tap')) { ev.preventDefault(); ev.target.click(); }
});

// 予想の自信度（★1〜5）
const CONF_NOTE = { 1: '遊びで', 2: 'ちょっと自信', 3: 'まあまあ自信', 4: 'かなり自信', 5: '鉄板！' };
const confStars = (n) => `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`;

const AI_HIDE_KEY = 'keiba-board-hide-ai';
// 予想の中身をくらべるための文字列（印の順番は関係なし）
const draftSnap = (d) => JSON.stringify([Object.entries(d.marks || {}).sort(), (d.tickets || []).map((t) => [t.type, t.mode, t.cols, t.amount, !!t.multi]), String(d.comment || '').trim(), d.confidence || null]);
function paneCard(data, draft, locked) {
  const { race, markSummary } = data;
  const entries = race.entries || [];
  const pane = document.getElementById('pane');
  const uniq = state.info.uniqueMarks;

  // 近走を開いている馬（レースごと）
  const openPast = (state.openPast ||= {})[race.id] ||= new Set();
  // 並び順（馬番順 / 人気順）
  const sortBy = state.entrySort || 'umaban';
  const fixed = isDrawFixed(entries);
  const list = [...entries].sort((a, b) => (sortBy === 'ninki'
    ? (a.scratched - b.scratched) || (a.ninki || 99) - (b.ninki || 99)
    : (a.umaban ?? 99) - (b.umaban ?? 99)));
  // 人気の強さ（単勝オッズの逆数を1番人気=100%として）
  const best = Math.max(...entries.filter((e) => e.odds > 0).map((e) => 1 / e.odds), 0);
  const support = (e) => (e.odds > 0 && best ? Math.max(4, Math.round((100 / e.odds) / (100 * best) * 100)) : 0);
  // AI予想の印（参考）。隠す設定もできる
  const aiPred = data.predictions?.find((p) => p.user?.bot);
  const hideAi = localStorage.getItem(AI_HIDE_KEY) === '1';
  const aiLine = aiPred ? `<div class="ai-line ${hideAi ? 'off' : ''}">
      <span class="badge ai">AI</span>
      ${hideAi ? '<span class="ai-txt muted">AI予想の印を隠しています</span>'
        : `<span class="ai-txt"><span class="ai-marks">${Object.entries(aiPred.marks || {}).sort((a, b) => MARK_ORDER.indexOf(a[1]) - MARK_ORDER.indexOf(b[1])).map(([n, m]) => `${mk(m)}<b>${esc(n)}</b>`).join('')}</span>${aiPred.comment ? `<small class="one">${esc(aiPred.comment)}</small>` : ''}</span>`}
      <button type="button" class="ai-toggle" id="ai-toggle">${hideAi ? '表示' : '隠す'}</button>
    </div>` : '';

  const rows = list.map((e) => {
    const k = entryKey(e);
    const sm = summaryMarks(markSummary[k], aiPred?.marks?.[k] || null, hideAi);
    const pop = e.ninki && e.ninki <= 3 ? `pop pop${e.ninki}` : 'pop';
    return `
    <div class="hr ${e.scratched ? 'scratched' : ''} ${draft.marks[k] ? 'marked' : ''} ${openPast.has(k) ? 'open' : ''}" data-row="${esc(k)}" tabindex="0" role="button" aria-expanded="${openPast.has(k)}" aria-label="${esc(e.name)}の近走を${openPast.has(k) ? '閉じる' : '見る'}">
      ${e.umaban != null ? `<div class="hr-num w${e.waku}"><span class="hr-waku">${e.waku ?? ''}枠</span><b>${e.umaban}</b></div>` : '<div class="hr-num w0 tbd"><span class="hr-waku">枠順</span><b>未定</b></div>'}
      <div class="hr-main">
        <div class="hr-name"><span class="one">${esc(e.name)}</span>${e.scratched ? '<span class="tag-x">取消</span>' : ''}</div>
        <div class="hr-sub one">${esc(e.sexAge)}・${e.weight ?? '-'}kg・<b>${esc(e.jockeyFull || e.jockey)}</b>${jockeyChanged(e) ? '<span class="tag-chg sm" title="前走と騎手が違う">替</span>' : ''}<span class="hide-sm">・${esc(e.trainer)}・${esc(e.bodyWeight || '')}</span></div>
        <div class="hr-foot ${sm ? 'has-crowd' : ''}">${formChips(e.past, sm ? 4 : 5)}${sm}</div>
      </div>
      ${!fixed && e.odds == null ? '' : `<div class="hr-odds"><b>${fmtOdds(e.odds)}</b><span class="${pop}">${e.ninki ? `${e.ninki}人気` : '—'}</span><span class="bar"><i style="width:${support(e)}%"></i></span></div>`}
      <button class="mark-btn ${MARK_CLASS[draft.marks[k]] || ''}" data-key="${esc(k)}" ${locked || e.scratched ? 'disabled' : ''} aria-label="${esc(e.name)}の印">${draft.marks[k] || ''}</button>
    </div>
    ${openPast.has(k) ? pastPanel(e.past, e, whoMarked(data.predictions, k)) : ''}`;
  }).join('');

  pane.innerHTML = `
    ${entries.length ? `<div class="card entry-card ${fixed ? '' : 'predraw'} ${entries.some((e) => e.odds) ? '' : 'no-odds'}">
      <div class="entry-head">
        <div><b>${fixed ? '出走' : '出走予定'} ${entries.filter((e) => !e.scratched).length}頭</b>${isYoso(race) && entries.some((e) => e.odds) ? '<span class="tag-yoso" title="発売前のnetkeibaの予想オッズ">予想オッズ</span>' : ''}<span class="legend">${MARK_ORDER.map(mk).join('')}</span></div>
        <div class="seg" role="group" aria-label="並び順">
          <button data-sort="umaban" class="${sortBy === 'umaban' ? 'on' : ''}">馬番順</button>
          <button data-sort="ninki" class="${sortBy === 'ninki' ? 'on' : ''}">人気順</button>
        </div>
      </div>
      ${fixed ? '' : `<div class="predraw-note"><b>枠順が決まる前の出走予定馬です</b>印はもう付けられます。枠順が決まると、付けた印はそのまま馬番に引き継がれます。買い目は枠順確定後に作れます。${race.entrySource === 'jra' ? `<span class="src-note">JRA公式「特別レース登録馬」より${race.entryNote ? `（${esc(race.entryNote)}）` : ''}。登録馬は出走できる頭数より多いことがあり、騎手は出馬表が出てから入ります。</span>` : ''}</div>`}
      ${aiLine}
      <div class="hr-list">${rows}</div>
      <p class="hint">右の丸をタップすると印が ${MARK_ORDER.join('→')}→なし と変わります（${uniq.join('')}は1頭ずつ）。馬の行をタップすると近5走と、誰がどの印を付けたかが開きます。着順の横の小さい丸がみんなの印です（黒い縁は AI）。バーは単勝オッズから見た人気の強さです。<button type="button" class="help-link inline" data-help="marks">印の意味</button></p>
    </div>` : ''}
    <div class="card">
      <h2>🎫 買い目</h2>
      <div id="ticket-ov"></div>
      <ul class="ticket-list" id="tickets"></ul>
      ${locked ? '' : '<div id="builder"></div>'}
      ${(state.info?.apiVersion || 0) >= 8 ? `<div class="conf-field"><span>自信度</span><div class="conf-stars" role="radiogroup" aria-label="自信度">${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${draft.confidence === n}" aria-label="自信度${n}" data-conf="${n}" class="${(draft.confidence || 0) >= n ? 'on' : ''}" ${locked ? 'disabled' : ''}>★</button>`).join('')}</div><small id="conf-note">${CONF_NOTE[draft.confidence] || 'タップで設定'}</small></div>` : ''}
      <label class="field"><span>見解・コメント</span><textarea id="comment" maxlength="1000" ${locked ? 'disabled' : ''} placeholder="狙い、展開予想など">${esc(draft.comment)}</textarea></label>
      ${locked ? '<p class="muted small">発走時刻を過ぎたので変更できません。</p>' : '<p class="muted small t-total" id="grand"></p>'}
    </div>
    ${locked ? '' : `<div class="save-dock ${state.dirty ? "" : "hide"}" id="save-dock">
      <div class="sd-info"><b id="sd-state"></b><small id="sd-sum"></small></div>
      <button class="btn primary big" id="save">保存する</button>
    </div>`}`;

  // 画面の下の「予想を保存」の帯: 印・買い目・コメントをまとめて保存する
  function updateDock() {
    const st = document.getElementById('sd-state');
    if (!st) return;
    const nMarks = Object.keys(draft.marks).length;
    const nPts = draft.tickets.reduce((s, t) => s + expandTicket(t).length, 0);
    const total = draft.tickets.reduce((s, t) => s + expandTicket(t).length * t.amount, 0);
    // どこが未保存かを出す（買い目は追加・修正・削除したときに自動で保存される）
    let what = '';
    if (state.dirty) {
      try {
        const [m0, t0, c0, f0] = JSON.parse(state.savedSnap || '[]');
        const [m1, t1, c1, f1] = JSON.parse(draftSnap(draft));
        what = [JSON.stringify(m0) !== JSON.stringify(m1) && '印', JSON.stringify(t0) !== JSON.stringify(t1) && '買い目', c0 !== c1 && 'コメント', (f0 ?? null) !== (f1 ?? null) && '自信度'].filter(Boolean).join('・');
      } catch { /* 表示だけなので無視 */ }
    }
    st.textContent = state.dirty ? `● ${what || '変更'}がまだ保存されていません` : state.savedOnce ? '✓ 保存済み' : 'まだ保存していません';
    st.className = state.dirty ? 'dirty' : state.savedOnce ? 'saved' : '';
    document.getElementById('save-dock')?.classList.toggle('hide', !state.dirty);
    document.getElementById('sd-sum').textContent = `印 ${nMarks}頭${nPts ? `・買い目 ${nPts}点 ${yen(total)}` : ''}・コメント${(document.getElementById('comment')?.value || draft.comment).trim() ? 'あり' : 'なし'}`;
  }
  function markDirty() {
    draft.comment = document.getElementById('comment')?.value ?? draft.comment;
    state.dirty = draftSnap(draft) !== state.savedSnap;
    updateDock();
  }

  pane.querySelectorAll('.hr[data-row]').forEach((row) => {
    const toggle = (ev) => {
      if (ev.target.closest('.mark-btn')) return;
      const n = row.dataset.row;
      if (openPast.has(n)) openPast.delete(n); else openPast.add(n);
      draft.comment = document.getElementById('comment')?.value ?? draft.comment;
      const y = window.scrollY;
      paneCard(data, draft, locked);
      window.scrollTo(0, y);
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === row) { ev.preventDefault(); toggle(ev); } });
  });
  pane.querySelector('#ai-toggle')?.addEventListener('click', () => {
    localStorage.setItem(AI_HIDE_KEY, localStorage.getItem(AI_HIDE_KEY) === '1' ? '0' : '1');
    draft.comment = document.getElementById('comment')?.value ?? draft.comment;
    paneCard(data, draft, locked);
  });
  pane.querySelectorAll('[data-sort]').forEach((x) => {
    x.onclick = () => {
      draft.comment = document.getElementById('comment')?.value ?? draft.comment;
      state.entrySort = x.dataset.sort;
      paneCard(data, draft, locked);
    };
  });
  pane.querySelectorAll('.mark-btn').forEach((btn) => {
    btn.onclick = () => {
      const n = btn.dataset.key;
      let i = MARK_ORDER.indexOf(draft.marks[n]);
      // 次の印へ（◎○▲が他の馬で使われていたら飛ばす）
      for (;;) {
        i++;
        const next = MARK_ORDER[i];
        if (!next) { delete draft.marks[n]; break; }
        const usedElsewhere = uniq.includes(next) && Object.entries(draft.marks).some(([k, m]) => m === next && k !== n);
        if (!usedElsewhere) { draft.marks[n] = next; break; }
      }
      btn.textContent = draft.marks[n] || '';
      btn.className = `mark-btn ${MARK_CLASS[draft.marks[n]] || ''}`;
      btn.closest('.hr')?.classList.toggle('marked', !!draft.marks[n]);
      markDirty();
      renderBuilder();
    };
  });

  const renderTickets = () => {
    const ul = document.getElementById('tickets');
    ul.innerHTML = draft.tickets.length ? draft.tickets.map((t, i) => {
      const pts = expandTicket(t).length;
      return `<li class="tk-tap" tabindex="0" role="button" aria-expanded="false"><span class="bt bt-${t.type}">${BET_TYPES[t.type].label}</span>
        <div class="t-main"><b class="one">${esc(ticketShort(t))}</b><div class="t-names">${esc(ticketNames(t, entries))}</div></div>
        <span class="t-side"><span class="num">${pts}点×${t.amount}円</span><i class="t-more" aria-hidden="true">詳しく</i></span>
        ${ticketDetail(t, entries)}
        ${(() => { const e = estRange(t, entries); return e ? `<div class="t-est" title="当たったときの払戻の目安"><span>当たれば</span><b>${e.text}</b></div>` : ''; })()}
        ${locked ? '' : `<div class="t-acts"><button class="btn small" data-edit="${i}">修正</button><button class="btn small danger-text" data-del="${i}">削除</button></div>`}</li>`;
    }).join('') : '<li class="empty">まだ買い目がありません。下の「＋ 買い目を追加」から作れます。</li>';
    const ov = document.getElementById('ticket-ov');
    if (ov) ov.innerHTML = draft.tickets.length > 1 ? ticketOverview(draft.tickets, entries) : '';
    ul.querySelectorAll('[data-edit]').forEach((x) => { x.onclick = () => openEditor(Number(x.dataset.edit)); });
    ul.querySelectorAll('[data-del]').forEach((x) => {
      x.onclick = async () => {
        const i = Number(x.dataset.del);
        const t = draft.tickets[i];
        if (!t || !(await askConfirm(`${BET_TYPES[t.type].label} ${ticketShort(t)}（${yen(expandTicket(t).length * t.amount)}）を削除しますか？`, '削除する'))) return;
        draft.tickets.splice(i, 1);
        markDirty();
        renderTickets();
        saveNow('買い目を削除しました');
      };
    });
    const total = draft.tickets.reduce((s, t) => s + expandTicket(t).length * t.amount, 0);
    const g = document.getElementById('grand');
    if (g) g.innerHTML = draft.tickets.length ? `買い目の合計 <b>${yen(total)}</b>` : '';
    updateDock();
  };

  // 買い目を組み立てる（JRA の投票画面のように1ステップずつ）
  function renderBuilder() {
    const el = document.getElementById('builder');
    if (!el) return;
    el.innerHTML = `<button class="btn accent big add-open" id="open-wizard" ${fixed ? '' : 'disabled'}>＋ 買い目を追加</button>
      ${entries.length && !fixed ? '<p class="muted small center">買い目は枠順が決まってから作れます</p>' : ''}`;
    el.querySelector('#open-wizard').onclick = () => openEditor(null);
  }
  // 買い目の追加・修正。決定したらその場で予想ごと保存する
  function openEditor(index) {
    openWizard(entries, draft, (t) => {
      if (index == null) draft.tickets.push(t); else draft.tickets[index] = t;
      markDirty();
      renderTickets();
      saveNow(index == null ? '買い目を追加して保存しました' : '買い目を修正して保存しました');
    }, isYoso(race) ? 'yoso' : 'live', index);
  }

  renderTickets();
  renderBuilder();
  document.getElementById('comment')?.addEventListener('input', () => markDirty());
  pane.querySelectorAll('[data-conf]').forEach((b) => {
    b.onclick = () => {
      const n = Number(b.dataset.conf);
      draft.confidence = draft.confidence === n ? null : n; // 同じ星をもう一度で解除
      pane.querySelectorAll('[data-conf]').forEach((x) => { const k = Number(x.dataset.conf); x.classList.toggle('on', (draft.confidence || 0) >= k); x.setAttribute('aria-checked', String(draft.confidence === k)); });
      const note = document.getElementById('conf-note');
      if (note) note.textContent = CONF_NOTE[draft.confidence] || 'タップで設定';
      markDirty();
    };
  });
  // 印・買い目・コメントをまとめて保存する（買い目を触ったときは自動で、印・コメントは下の帯のボタンで）
  async function saveNow(done, btn = null) {
    draft.comment = document.getElementById('comment')?.value ?? draft.comment;
    const snap = draftSnap(draft);
    try {
      await withBusy(btn, () => withPopup('保存しています…', () => api(`/api/races/${race.id}/prediction`, { method: 'PUT', body: draft }), done));
      state.savedOnce = true;
      state.savedSnap = snap;
      syncMine(data, draft);
      state.dirty = draftSnap(draft) !== state.savedSnap;
      updateDock();
      return true;
    } catch (e) {
      toast(`保存できませんでした: ${e.message}`);
      return false;
    }
  }
  const save = document.getElementById('save');
  if (save) {
    save.onclick = async () => {
      const seq = routeSeq;
      if (await saveNow('予想（印・買い目・コメント）を保存しました', save) && seq === routeSeq) nav.go(`#/r/${race.id}/all`);
    };
  }
}

// ---------- 買い目ウィザード ----------
const METHODS = {
  normal: { label: '通常', hint: '1頭ずつ選ぶ' },
  nagashi: { label: 'ながし', hint: '軸から相手へ' },
  box: { label: 'ボックス', hint: '選んだ馬の全組み合わせ' },
  formation: { label: 'フォーメーション', hint: '着順ごとに複数選ぶ' },
};

function openWizard(entries, draft, onAdd, oddsKind, editIndex = null) {
  const w = { step: 0, type: null, method: null, sel: { p0: [], p1: [], p2: [], axis: [], partners: [], box: [] }, amount: 100, cart: false, multi: false };
  const editing = editIndex != null ? draft.tickets[editIndex] : null;
  // ほかの買い目（修正中のものは除く）
  const others = draft.tickets.filter((_, i) => i !== editIndex);
  const sheet = document.createElement('div');
  sheet.className = 'sheet-back';
  sheet.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${editing ? '買い目を修正' : '買い目を追加'}"></div>`;
  document.body.appendChild(sheet);
  document.body.classList.add('lock');
  const box = sheet.firstElementChild;
  const close = () => { sheet.remove(); document.body.classList.remove('lock'); document.removeEventListener('keydown', onKey); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  sheet.addEventListener('click', (ev) => { if (ev.target === sheet) close(); });

  const def = () => BET_TYPES[w.type];
  const posName = (i) => (def().ordered ? `${i + 1}着` : `${i + 1}頭目`);
  const maxAxis = () => (def().picks === 3 && (!def().ordered || w.multi) ? 2 : 1);
  // マルチ: 馬単・3連単のながし（古い GAS は保存できないので出さない）
  const canMulti = () => !!(w.type && def().ordered && def().picks > 1 && w.method === 'nagashi' && (state.info?.apiVersion || 0) >= 7);

  // 今の券種と方式で必要なステップ
  function steps() {
    const list = [{ id: 'type', label: '券種' }];
    if (!w.type) return [...list, { id: 'dummy', label: '馬' }, { id: 'amount', label: '金額' }];
    const k = def().picks;
    if (k === 1) list.push({ id: 'p0', label: '馬', multi: true });
    else {
      list.push({ id: 'method', label: '方式' });
      if (w.method === 'normal') for (let i = 0; i < k; i++) list.push({ id: `p${i}`, label: posName(i), multi: false });
      if (w.method === 'formation') for (let i = 0; i < k; i++) list.push({ id: `p${i}`, label: posName(i), multi: true });
      if (w.method === 'nagashi') list.push({ id: 'axis', label: def().ordered && !w.multi ? '1着(軸)' : '軸', multi: maxAxis() > 1, max: maxAxis() }, { id: 'partners', label: '相手', multi: true });
      if (w.method === 'box') list.push({ id: 'box', label: '馬', multi: true });
      if (!w.method) list.push({ id: 'dummy', label: '馬' });
    }
    list.push({ id: 'amount', label: '金額' });
    return list;
  }

  function ticket() {
    if (!w.type) return null;
    const k = def().picks;
    const S = w.sel;
    let t;
    if (k === 1) t = { mode: 'form', cols: [S.p0] };
    else if (w.method === 'box') t = { mode: 'box', kind: 'box', cols: [S.box] };
    else if (w.method === 'nagashi') {
      const a = S.axis;
      const cols = k === 2 ? [[a[0]], S.partners] : a.length === 2 ? [[a[0]], [a[1]], S.partners] : [[a[0]], S.partners, S.partners];
      t = { mode: 'form', kind: 'nagashi', axis: a.length, cols, ...(w.multi && canMulti() ? { multi: true } : {}) };
    } else if (w.method) t = { mode: 'form', kind: w.method, cols: [S.p0, S.p1, S.p2].slice(0, k) };
    else return null;
    if (t.cols.some((c) => !c.length || c.includes(undefined))) return { ...t, type: w.type, amount: w.amount, points: 0 };
    const full = { ...t, type: w.type, amount: w.amount, cols: t.cols.map((c) => [...c].sort((x, y) => x - y)) };
    if (w.method === 'normal') full.cols = t.cols.map((c) => [...c]);
    return { ...full, points: expandTicket(full).length };
  }

  // 修正: 保存済みの買い目から選択を戻して、金額のステップから始める
  if (editing) {
    const t = editing;
    w.type = t.type;
    w.amount = t.amount;
    const c = t.cols.map((x) => [...x]);
    if (def().picks === 1) w.sel.p0 = c[0];
    else if (t.mode === 'box') { w.method = 'box'; w.sel.box = c[0]; }
    else if (t.kind === 'nagashi') { w.method = 'nagashi'; w.multi = !!t.multi; w.sel.axis = c.slice(0, t.axis || 1).map((x) => x[0]); w.sel.partners = c.at(-1); }
    else if (t.kind === 'normal' || (!t.kind && c.every((x) => x.length === 1))) { w.method = 'normal'; c.forEach((x, i) => { w.sel[`p${i}`] = x; }); }
    else { w.method = 'formation'; c.forEach((x, i) => { w.sel[`p${i}`] = x; }); }
    w.step = steps().length - 1;
  }

  // 選択肢の行（馬、枠連なら枠）
  function rows() {
    if (def().frame) {
      return [...new Set(entries.map((e) => e.waku))].filter(Boolean).sort((x, y) => x - y)
        .map((f) => ({ n: f, waku: f, label: f, name: `${f}枠`, sub: entries.filter((e) => e.waku === f).map((e) => `${e.umaban}${e.name}`).join('・') }));
    }
    return entries.filter((e) => !e.scratched).map((e) => ({ n: e.umaban, waku: e.waku, label: e.umaban, name: e.name, sub: `${e.sexAge} ${e.jockey}`, odds: e.odds, ninki: e.ninki, mark: draft.marks[e.umaban] }));
  }

  // 他のステップで選んだ馬（通常は同じ馬を選べない、相手は軸を除く）
  function blocked(stepId) {
    if (w.method === 'normal') return ['p0', 'p1', 'p2'].filter((x) => x !== stepId).flatMap((x) => w.sel[x]);
    if (stepId === 'partners') return w.sel.axis;
    return [];
  }

  function valid(st) {
    if (st.id === 'type') return !!w.type;
    if (st.id === 'method') return !!w.method;
    if (st.id === 'box') return w.sel.box.length >= (def().frame ? 1 : def().picks);
    if (st.id === 'amount') return (ticket()?.points || 0) > 0;
    if (w.sel[st.id]) return w.sel[st.id].length > 0;
    return false;
  }

  function render() {
    const list = steps();
    const st = list[w.step];
    const t = ticket();
    const pts = t?.points || 0;
    let body = '';

    if (st.id === 'type') {
      body = `<p class="w-q">どの券種を買いますか？</p>
        <div class="bet-types big">${Object.entries(BET_TYPES).map(([k, d]) => `
          <button data-type="${k}" class="bt-tile bt-${k} ${w.type === k ? 'on' : ''}" aria-pressed="${w.type === k}"><b>${d.label}</b><small>${BET_HINT[k]}</small></button>`).join('')}</div>
        <button type="button" class="help-link" data-help="bets">？ 券種のちがい</button>`;
    } else if (st.id === 'method') {
      const opts = Object.entries(METHODS);
      body = `<p class="w-q">${def().label}の買い方を選んでください</p>
        <div class="methods">${opts.map(([k, m]) => `<button data-method="${k}" class="method ${w.method === k ? 'on' : ''}" aria-pressed="${w.method === k}">
          <b>${m.label}</b><small>${k === 'nagashi' ? (def().ordered ? `1着を軸に相手へ${(state.info?.apiVersion || 0) >= 7 ? '（マルチも可）' : ''}` : `軸${maxAxis() > 1 ? '1〜2頭' : '1頭'}から相手へ`) : m.hint}</small></button>`).join('')}</div>
        <button type="button" class="help-link" data-help="ways">？ 買い方のちがい</button>`;
    } else if (st.id === 'amount') {
      const names = ticketNames(t, entries);
      body = `<p class="w-q">1点あたりの金額</p>
        <div class="amount-big">
          <button data-step="-100" aria-label="100円減らす">−</button>
          <label><input type="number" id="w-amount" min="100" step="100" value="${w.amount}" inputmode="numeric"><span>円</span></label>
          <button data-step="100" aria-label="100円増やす">＋</button>
        </div>
        <div class="quick">${[100, 200, 500, 1000, 3000, 5000].map((v) => `<button class="chip ${w.amount === v ? 'on' : ''}" data-amt="${v}">${v.toLocaleString()}円</button>`).join('')}</div>
        <div class="w-summary">
          <div><span class="bt bt-${w.type}">${def().label}</span><b>${esc(ticketShort(t))}</b></div>
          ${names ? `<div class="t-names">${esc(names)}</div>` : ''}
          <div class="w-total"><span>${pts}点 × ${w.amount.toLocaleString()}円</span><b>${yen(pts * w.amount)}</b></div>
          ${(() => {
            const e = t && pts ? estRange(t, entries) : null;
            if (!e) return '';
            const pct = e.hitProb * 100;
            return `<div class="w-est"><span>当たったら</span><b>${e.text}</b></div>
              <div class="w-est-sub">${oddsKind === 'yoso' ? '予想オッズ' : '単勝オッズ'}からの目安です（実際の払戻とは違います）。当たる見込み ${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%${e.hitMax < pts * w.amount ? '・<b class="minus">当たっても買った金額を下回る組み合わせがあります</b>' : ''}</div>`;
          })()}
        </div>`;
    } else {
      const sel = w.sel[st.id];
      const ng = blocked(st.id);
      const marked = rows().filter((r) => r.mark && !ng.includes(r.n));
      const q = st.id === 'axis' ? `${w.multi ? '' : def().ordered ? '1着の' : ''}軸にする馬を選んでください${st.max > 1 ? '（1〜2頭）' : ''}`
        : st.id === 'partners' ? '相手の馬を選んでください（複数可）'
          : st.id === 'box' ? `ボックスにする${def().frame ? '枠' : '馬'}を選んでください（${def().frame ? 1 : def().picks}頭以上）`
            : `${st.label}の${def().frame ? '枠' : '馬'}を選んでください${st.multi ? '（複数可）' : ''}`;
      const multiRow = (st.id === 'axis' || st.id === 'partners') && canMulti()
        ? `<button type="button" class="w-multi ${w.multi ? 'on' : ''}" id="w-multi" role="switch" aria-checked="${w.multi}">
            <span class="sw" aria-hidden="true"></span>
            <span class="wm-text"><b>マルチ</b><small>${w.multi ? '軸がどの着順でも当たります' : `オフ: 軸は${def().picks === 3 && w.sel.axis.length === 2 ? '1着・2着' : '1着'}に固定`}</small></span>
            <span class="wm-x">${def().picks === 2 ? '点数×2' : w.sel.axis.length === 2 ? '点数×6' : '点数×3'}</span></button>`
        : '';
      body = `${multiRow}<div class="w-qrow"><p class="w-q">${q}</p>
          ${st.multi && marked.length ? `<button class="btn small" id="w-marks">印の馬</button>` : ''}
          ${st.multi && st.id !== 'axis' ? `<button class="btn small" id="w-all">${sel.length ? '解除' : '全部'}</button>` : ''}</div>
        <div class="pick-list">${rows().map((r) => {
          const on = sel.includes(r.n);
          const dis = ng.includes(r.n);
          return `<button class="pick-row ${on ? 'on' : ''}" data-n="${r.n}" ${dis ? 'disabled' : ''} aria-pressed="${on}">
            <span class="uma w${r.waku}">${r.label}</span>
            <span class="pr-main"><span class="pr-name">${r.mark ? mk(r.mark) : ''}${esc(r.name)}</span><span class="pr-sub">${esc(r.sub)}</span></span>
            ${r.odds != null ? `<span class="pr-odds"><b>${fmtOdds(r.odds)}</b><small>${r.ninki ? `${r.ninki}人気` : ''}</small></span>` : ''}
            <span class="pr-check ${st.multi ? '' : 'radio'}"></span>
          </button>`;
        }).join('')}</div>`;
    }

    const last = w.step === list.length - 1;
    // 同じステップ内の選択では、スクロール位置をそのまま保つ
    const sameStep = box.dataset.step === `${w.step}:${st.id}`;
    const keepTop = sameStep ? box.querySelector('.sheet-body')?.scrollTop ?? 0 : 0;
    box.dataset.step = `${w.step}:${st.id}`;
    box.innerHTML = `
      <div class="sheet-head">
        <button class="icon-btn" id="w-close" aria-label="閉じる">×</button>
        <b>${editing ? '買い目を修正' : '買い目を追加'}</b>
        <span class="w-pts">${w.type && st.id !== 'type' ? `${def().label} ${pts}点` : ''}</span>
      </div>
      <ol class="w-steps">${list.map((x, i) => `<li class="${i === w.step ? 'now' : i < w.step ? 'done' : ''}">${esc(x.label)}</li>`).join('')}</ol>
      ${(() => {
        const cur = pts ? (({ points, ...x }) => x)(t) : null;
        const all = cur ? [...others, cur] : others;
        if (!all.length) return '';
        const n = all.reduce((s, x) => s + expandTicket(x).length, 0);
        const sum = all.reduce((s, x) => s + expandTicket(x).length * x.amount, 0);
        return `<button class="w-cart-bar ${w.cart ? 'open' : ''}" id="w-cart" aria-expanded="${w.cart}"><span>🎫 買い目ぜんたい${cur ? '（作成中を含む）' : ''}</span><b>${all.length}件・${n}点 ${yen(sum)}</b><i aria-hidden="true">${w.cart ? '▴' : '▾'}</i></button>
          ${w.cart ? `<div class="w-cart">${ticketOverview(all, entries)}
            <ul class="w-cart-list">${all.map((x) => `<li class="${x === cur ? 'cur' : ''}"><span class="bt bt-${x.type}">${BET_TYPES[x.type].label}</span><b class="one">${esc(ticketShort(x))}</b><span class="num">${expandTicket(x).length}点 ${yen(expandTicket(x).length * x.amount)}</span>${x === cur ? '<em>作成中</em>' : ''}</li>`).join('')}</ul></div>` : ''}`;
      })()}
      <div class="sheet-body">${body}</div>
      <div class="sheet-foot">
        <button class="btn" id="w-back">${w.step === 0 ? 'やめる' : '← 戻る'}</button>
        <button class="btn ${last ? 'accent' : 'primary'} grow" id="w-next" ${valid(st) ? '' : 'disabled'}>${last ? `${editing ? '修正して保存' : '追加して保存'}（${yen(pts * w.amount)}）` : '次へ →'}</button>
      </div>`;
    box.querySelector('.sheet-body').scrollTop = keepTop;

    const go = (d) => { w.step += d; render(); };
    box.querySelector('#w-close').onclick = close;
    box.querySelector('#w-cart')?.addEventListener('click', () => { w.cart = !w.cart; render(); });
    box.querySelector('#w-back').onclick = () => (w.step === 0 ? close() : go(-1));
    box.querySelector('#w-next').onclick = () => {
      if (!last) return go(1);
      const out = ticket();
      delete out.points;
      onAdd(out);
      close();
    };
    box.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        if (w.type !== b.dataset.type) { w.type = b.dataset.type; w.multi = false; w.method = BET_TYPES[w.type].picks === 1 ? null : w.method; Object.keys(w.sel).forEach((k) => { w.sel[k] = []; }); }
        render();
      };
    });
    box.querySelectorAll('[data-method]').forEach((b) => {
      b.onclick = () => { if (w.method !== b.dataset.method) { w.method = b.dataset.method; w.multi = false; Object.keys(w.sel).forEach((k) => { w.sel[k] = []; }); } render(); };
    });
    box.querySelector('#w-multi')?.addEventListener('click', () => {
      w.multi = !w.multi;
      // マルチをやめたら、3連単の軸は1頭まで（1着固定）
      if (!w.multi && w.sel.axis.length > maxAxis()) w.sel.axis = w.sel.axis.slice(0, maxAxis());
      render();
    });
    box.querySelectorAll('.pick-row').forEach((b) => {
      b.onclick = () => {
        const n = Number(b.dataset.n);
        const sel = w.sel[st.id];
        const i = sel.indexOf(n);
        if (!st.multi) w.sel[st.id] = i >= 0 ? [] : [n];
        else if (i >= 0) sel.splice(i, 1);
        else if (!st.max || sel.length < st.max) sel.push(n);
        else { sel.shift(); sel.push(n); }
        render();
      };
    });
    const ng = st.id ? blocked(st.id) : [];
    box.querySelector('#w-marks')?.addEventListener('click', () => { w.sel[st.id] = rows().filter((r) => r.mark && !ng.includes(r.n)).map((r) => r.n); render(); });
    box.querySelector('#w-all')?.addEventListener('click', () => { w.sel[st.id] = w.sel[st.id].length ? [] : rows().filter((r) => !ng.includes(r.n)).map((r) => r.n); render(); });
    const setAmount = (v) => { w.amount = Math.min(100000, Math.max(100, Math.round(Number(v) / 100) * 100 || 100)); render(); };
    box.querySelector('#w-amount')?.addEventListener('change', (ev) => setAmount(ev.target.value));
    box.querySelectorAll('[data-step]').forEach((b) => { b.onclick = () => setAmount(w.amount + Number(b.dataset.step)); });
    box.querySelectorAll('[data-amt]').forEach((b) => { b.onclick = () => setAmount(b.dataset.amt); });
  }
  render();
}

const MARK_POINT = { '◎': 5, '○': 4, '▲': 3, '△': 2, '☆': 1, '✓': 1 };
const AVATAR_COLORS = ['#ffd23f', '#3fa9f5', '#ff4f8b', '#12b76a', '#9b6bff', '#ff9f1c'];
const PROFILE_COLORS = ['#ffd23f', '#3fa9f5', '#ff4f8b', '#12b76a', '#9b6bff', '#ff9f1c', '#00b8d9', '#e8590c', '#495057'];
// 色: メンバーが選んだ色、無ければ ID から決まる色。引数はメンバー（{ id か userId, color }）か ID
const avatarColor = (x = '') => {
  if (x && typeof x === 'object') { if (x.color) return x.color; x = x.id || x.userId || ''; }
  return AVATAR_COLORS[[...String(x)].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length];
};

function paneAll(data) {
  const { race } = data;
  const entryOf = (n) => race.entries?.find((e) => entryKey(e) === String(n));
  const rankOf = (n) => race.result?.order?.find((o) => o.umaban === Number(n))?.rank;
  const rankChip = (n) => { const r = rankOf(n); return r ? `<em class="rank r${Math.min(r, 4)}">${r}着</em>` : ''; };
  const uma = (n) => { const e = entryOf(n); return e?.umaban != null ? `<span class="uma w${e.waku ?? ''}">${e.umaban}</span>` : '<span class="uma w0 tbd">未</span>'; };
  const pane = document.getElementById('pane');
  const settled = data.predictions.some((p) => p.settled);
  const preds = [...data.predictions].sort((a, b) => (settled ? (b.ret - b.invest) - (a.ret - a.invest) : 0)
    || (a.user?.id === state.me.id ? -1 : b.user?.id === state.me.id ? 1 : 0)
    || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  // みんなの評価（印を点数にして合計）
  const score = {};
  for (const p of data.predictions) {
    for (const [n, m] of Object.entries(p.marks || {})) {
      score[n] ||= { n, pt: 0, marks: [] };
      score[n].pt += MARK_POINT[m] || 0;
      score[n].marks.push({ m, who: p.user?.name || '' });
    }
  }
  const top = Object.values(score).sort((a, b) => b.pt - a.pt).slice(0, 5);
  // 逆張り: 仲間の評価の順位と、本当の人気のずれ
  const ninkiOf = (n) => race.result?.order?.find((o) => o.umaban === Number(n))?.ninki ?? entryOf(n)?.ninki ?? null;
  const contraTag = (n, crowd) => {
    const nk = ninkiOf(n);
    if (!nk) return '';
    const gap = nk - crowd;
    return `<span class="nk-chip ${gap >= 3 && nk >= 5 ? 'contra' : ''}" title="本当の人気">${nk}人気${gap >= 3 && nk >= 5 ? '・逆張り' : ''}</span>`;
  };
  const contraList = top.filter((x, i) => { const nk = ninkiOf(x.n); return nk && nk >= 5 && nk - (i + 1) >= 3; });
  const maxPt = top[0]?.pt || 1;
  const totalInvest = data.predictions.reduce((s2, p) => s2 + (p.invest || 0), 0);
  const totalRet = data.predictions.reduce((s2, p) => s2 + (p.ret || 0), 0);
  const hitters = data.predictions.filter((p) => p.settled && p.ret > 0).length;

  const summary = top.length ? `
    <section class="card consensus">
      <div class="cs-head"><h2>みんなの評価</h2>
        <span class="cs-stats">${data.predictions.length}人${settled ? `・的中${hitters}人・払戻計 ${yen(totalRet)}` : totalInvest ? `・購入計 ${yen(totalInvest)}` : ''}</span></div>
      <ol class="cs-list">${top.map((x, i) => `
        <li class="${i === 0 ? 'first' : ''}">
          <span class="cs-no">${i + 1}</span>
          ${uma(x.n)}
          <span class="cs-main">
            <span class="cs-name"><b class="one">${esc(entryOf(x.n)?.name || '')}</b></span>
            <span class="cs-sub"><span class="cs-bar"><i style="width:${Math.round((x.pt / maxPt) * 100)}%"></i></span>${rankChip(x.n)}${contraTag(x.n, i + 1)}</span>
          </span>
          <span class="cs-marks">${x.marks.sort((a, b) => MARK_ORDER.indexOf(a.m) - MARK_ORDER.indexOf(b.m)).map((y) => `<span title="${esc(y.who)}">${mk(y.m)}</span>`).join('')}</span>
          <b class="cs-pt">${x.pt}<small>pt</small></b>
        </li>`).join('')}</ol>
      ${contraList.length ? `<p class="contra-note"><b>逆張り指数</b>仲間は推しているのに世間では人気薄: ${contraList.map((x) => `${esc(entryOf(x.n)?.name || '')}（${ninkiOf(x.n)}人気）`).join('、')}</p>` : ''}
      <p class="hint">◎5・○4・▲3・△2・☆✓1 で合計した点数です。右の「○人気」は本当の人気で、仲間の評価より3つ以上人気が低い馬に「逆張り」と付きます。</p>
    </section>` : '';

  const cards = preds.map((p) => {
    const marks = Object.entries(p.marks || {}).sort((a, b) => MARK_ORDER.indexOf(a[1]) - MARK_ORDER.indexOf(b[1]));
    const profit = p.settled ? p.ret - p.invest : null;
    const mine = p.user?.id === state.me.id;
    const hit = p.settled && p.ret > 0;
    const maxPay = Math.max(0, ...p.tickets.flatMap((t) => (t.hits || []).map((h) => h.pay)));
    return `<article class="card member ${mine ? 'mine' : ''} ${hit ? 'hit' : ''}">
      <header class="m-head">
        <a class="m-avatar" href="#/u/${p.user?.id}" style="background:${avatarColor(p.user)}" aria-label="${esc(p.user?.name)}さんのページ">${esc((p.user?.name || '?').slice(0, 1))}</a>
        <span class="m-who"><b class="one"><a class="who-link" href="#/u/${p.user?.id}">${esc(p.user?.name)}</a>${p.user?.bot ? '<span class="badge ai">AI</span>' : ''}${mine ? '<span class="you">あなた</span>' : ''}</b><small>${fmtDateTime(p.updatedAt)} 更新${p.confidence ? `<span class="conf" title="自信度 ${p.confidence}/5">自信 ${confStars(p.confidence)}</span>` : ''}</small></span>
        ${hit ? `<span class="stamp ${payTier(maxPay)}">的中</span>` : ''}
        <span class="m-money">${p.settled && p.tickets.length
          ? `<b class="${profit > 0 ? 'plus' : profit < 0 ? 'minus' : ''}">${profit > 0 ? '+' : ''}${yen(profit)}</b><small>払戻 ${yen(p.ret)} / ${yen(p.invest)}</small>`
          : p.tickets.length ? `<b>${yen(p.invest)}</b><small>${p.tickets.reduce((s2, t) => s2 + (t.points || 0), 0)}点</small>` : '<small>買い目なし</small>'}</span>
      </header>
      ${marks.length ? `<ul class="m-marks">${marks.map(([n, m]) => `<li>${mk(m)}${uma(n)}<span class="one">${esc(entryOf(n)?.name || '')}</span>${rankChip(n)}</li>`).join('')}</ul>` : ''}
      ${p.tickets.length ? `<ul class="ticket-list">${p.tickets.map((t) => `<li class="tk-tap ${t.ret > 0 ? 'hit' : ''}" tabindex="0" role="button" aria-expanded="false"><span class="bt bt-${t.type}">${BET_TYPES[t.type].label}</span>
        <div class="t-main"><b class="one">${esc(ticketShort(t))}</b><div class="t-names">${esc(ticketNames(t, race.entries || []))}</div></div>
        <span class="t-side"><span class="num">${t.points}点×${t.amount}円</span>${t.ret > 0 ? `<span class="pay ${payTier(Math.max(...t.hits.map((h) => h.pay)))}">${yen(t.ret)}</span>` : ''}<i class="t-more" aria-hidden="true">詳しく</i></span>
        ${ticketDetail(t, race.entries || [])}</li>`).join('')}</ul>` : ''}
      ${p.comment ? `<blockquote class="m-comment">${esc(p.comment)}</blockquote>` : ''}
      <footer class="m-foot">${p.key ? reactBar('pred', p.key, p.reactions) : ''}${p.settled && p.tickets.length ? `<button type="button" class="m-share" data-share="${esc(p.key || '')}">画像で共有</button>` : ''}</footer>
    </article>`;
  }).join('');

  pane.innerHTML = `
    ${data.hiddenCount ? `<div class="locked"><span class="lock-ico" aria-hidden="true"></span><div><b>あと${data.hiddenCount}人の予想は非公開</b><small>自分の予想を保存するか、発走時刻になると見られます。</small></div>
      ${data.started ? '' : '<button class="btn primary small" id="go-card">予想する</button>'}</div>` : ''}
    ${summary}
    ${aiNote(data)}
    ${cards || '<div class="card muted">まだ見られる予想がありません。</div>'}`;
  pane.querySelector('#go-card')?.addEventListener('click', () => document.querySelector('#tabs [data-tab="card"]').click());
  pane.querySelectorAll('[data-share]').forEach((b) => {
    b.onclick = () => { const p = data.predictions.find((x) => x.key === b.dataset.share); if (p) shareCard(p, race); };
  });
}

// スマホで開いているか（外のサイトはスマホ版へ飛ばす）
const isPhone = () => /iPhone|iPod|Android.+Mobile|Mobile.+Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && window.innerWidth < 600);
// netkeiba のスマホ版の URL（race.netkeiba.com → race.sp.netkeiba.com、db.netkeiba.com → db.sp.netkeiba.com）
//   （GAS 版は「//」を含む正規表現が使えないので、文字列の置き換えで）
const spNetkeiba = (url) => String(url).replace('race.netkeiba.com/', 'race.sp.netkeiba.com/').replace('db.netkeiba.com/', 'db.sp.netkeiba.com/');
// 外への netkeiba のリンクは、スマホなら押した瞬間にスマホ版へ書き換える
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('a[href*="netkeiba.com/"]');
  if (a && isPhone()) a.href = spNetkeiba(a.href);
}, true);

// JRA 公式のページ。JRA のページは URL では開けず（エラー013）、cname を POST で送って開く。
//   結果が出たら「レース結果」、枠順確定後は「出馬表」、確定前は「特別レース登録馬」（分かればそのレースの頁）
//   スマホ版（sp.jra.jp）はページの見た目（CSS）が読めず崩れるので、いつも www.jra.go.jp
//   そのレースのページが分かっていればそこへ（サーバーが JRA の一覧から覚えておく）
function jraLink(race, started) {
  const base = 'https://www.jra.go.jp/JRADB/';
  if (race.result?.order?.length || started) return race.jraResult ? { action: `${base}accessS.html`, cname: race.jraResult } : { action: `${base}accessS.html`, cname: 'pw01sli00/AF' };
  if (isDrawFixed(race.entries)) return race.jraCard ? { action: `${base}accessD.html`, cname: race.jraCard } : { action: `${base}accessD.html`, cname: 'pw01dli00/F3' };
  return { action: `${base}accessT.html`, cname: race.jraCname || 'pw03trl00/29' };
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-jra-action]');
  if (!b) return;
  const f = document.createElement('form');
  f.method = 'post';
  f.action = b.dataset.jraAction;
  f.target = '_blank';
  f.acceptCharset = 'Shift_JIS';
  const i = document.createElement('input');
  i.type = 'hidden';
  i.name = 'cname';
  i.value = b.dataset.jraCname;
  f.appendChild(i);
  document.body.appendChild(f);
  f.submit();
  f.remove();
});

// AI予想がまだ無いときの案内
function aiNote(data) {
  const { race } = data;
  if (!state.info?.ai || data.started || data.predictions.some((p) => p.user?.bot)) return '';
  const tomorrow = new Date(Date.parse(`${state.info.today}T12:00:00+09:00`) + 86400000).toISOString().slice(0, 10);
  if (!isDrawFixed(race.entries) || race.date > tomorrow) {
    return '<p class="ai-note"><span class="badge ai">AI</span><span><i>AI予想は、</i><i>枠順が決まったあと</i><b>レースの前日</b><i>から出ます。</i></span></p>';
  }
  return '<p class="ai-note"><span class="badge ai">AI</span><span><i>AI予想はオッズが出しだい、</i><i>ここと出馬表に出ます。</i></span></p>';
}

// ---------- 的中・大外れの共有カード（画像） ----------
function shareCard(p, race) {
  const W = 1080;
  const H = 1350;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const profit = p.ret - p.invest;
  const hit = p.ret > 0;
  const font = (size, weight = 800) => `${weight} ${size}px "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif`;
  const grad = g.createLinearGradient(0, 0, W, H);
  if (hit) { grad.addColorStop(0, '#ffe066'); grad.addColorStop(0.5, '#ffc233'); grad.addColorStop(1, '#ff9f1c'); } else { grad.addColorStop(0, '#2f3e46'); grad.addColorStop(1, '#14213d'); }
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  // 飾りの丸
  g.fillStyle = 'rgba(255,255,255,.12)';
  g.beginPath(); g.arc(W - 120, 160, 260, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(120, H - 120, 200, 0, Math.PI * 2); g.fill();
  const ink = hit ? '#2b1d00' : '#ffffff';
  const sub = hit ? 'rgba(43,29,0,.7)' : 'rgba(255,255,255,.75)';
  const fit = (text, max, size, weight) => { let sz = size; g.font = font(sz, weight); while (g.measureText(text).width > max && sz > 20) { sz -= 2; g.font = font(sz, weight); } return sz; };
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = sub; g.font = font(34, 700); g.fillText('競馬予想ボード', 80, 110);
  g.fillStyle = ink; g.font = font(40, 800);
  g.fillText(`${fmtDate(race.date)} ${race.venue}${race.raceNo}R`, 80, 200);
  const title = `${race.grade ? `${race.grade} ` : ''}${race.name || ''}`;
  fit(title, W - 160, 72); g.fillText(title, 80, 290);
  // 大きな結果
  g.textAlign = 'center';
  g.fillStyle = ink; g.font = font(hit ? 150 : 130, 900);
  g.fillText(hit ? '的中！' : 'ハズレ…', W / 2, 520);
  g.font = font(110, 900);
  g.fillText(`${profit > 0 ? '+' : ''}${profit.toLocaleString('ja-JP')}円`, W / 2, 660);
  g.fillStyle = sub; g.font = font(38, 700);
  g.fillText(`払戻 ${p.ret.toLocaleString('ja-JP')}円 ／ 購入 ${p.invest.toLocaleString('ja-JP')}円`, W / 2, 730);
  // 買い目
  g.textAlign = 'left';
  let y = 830;
  for (const t of p.tickets.slice(0, 5)) {
    const won = t.ret > 0;
    g.fillStyle = won ? (hit ? 'rgba(255,255,255,.75)' : 'rgba(255,210,63,.25)') : (hit ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.08)');
    g.beginPath(); g.roundRect(80, y - 56, W - 160, 80, 20); g.fill();
    g.fillStyle = ink; g.font = font(36, 800);
    const label = `${BET_TYPES[t.type]?.label || ''}  ${ticketShort(t)}`;
    fit(label, W - 460, 36); g.fillText(label, 110, y);
    g.textAlign = 'right'; g.font = font(36, 800);
    g.fillText(won ? `${t.ret.toLocaleString('ja-JP')}円` : `${(t.points * t.amount).toLocaleString('ja-JP')}円`, W - 110, y);
    g.textAlign = 'left';
    y += 100;
  }
  if (p.tickets.length > 5) { g.fillStyle = sub; g.font = font(30, 700); g.fillText(`ほか${p.tickets.length - 5}件`, 110, y - 20); }
  // 印（上位3つ）と着順
  const marks = Object.entries(p.marks || {}).sort((a, b) => MARK_ORDER.indexOf(a[1]) - MARK_ORDER.indexOf(b[1])).slice(0, 3);
  if (marks.length && y < H - 260) {
    y += 20;
    g.fillStyle = sub; g.font = font(30, 700); g.fillText('印', 80, y); y += 60;
    for (const [n, m] of marks) {
      const e = race.entries?.find((x) => entryKey(x) === String(n));
      const rk = race.result?.order?.find((o) => o.umaban === Number(n))?.rank;
      g.fillStyle = ink; g.font = font(40, 800);
      const line = `${m}  ${e?.umaban ?? ''} ${e?.name || ''}`;
      fit(line, W - 360, 40); g.fillText(line, 110, y);
      if (rk) { g.textAlign = 'right'; g.font = font(40, 900); g.fillText(`${rk}着`, W - 110, y); g.textAlign = 'left'; }
      y += 64;
      if (y > H - 170) break;
    }
  }
  // 名前
  g.fillStyle = ink; g.font = font(44, 800); g.textAlign = 'right';
  g.fillText(`${p.user?.name || ''}の予想`, W - 80, H - 80);
  const url = cv.toDataURL('image/png');
  const fname = `keiba-${race.id}-${hit ? 'hit' : 'miss'}.png`;
  showSheet('共有カード', `<img class="share-img" src="${url}" alt="${esc(race.name)}の${hit ? '的中' : '結果'}カード">
    <p class="hint">画像を長押しすると保存・共有できます。</p>
    <div class="share-btns"><button type="button" class="btn primary" id="share-go">共有する</button><a class="btn" download="${fname}" href="${url}">画像を保存</a></div>`);
  document.getElementById('share-go').onclick = async () => {
    try {
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], fname, { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: `${race.venue}${race.raceNo}R ${race.name} ${hit ? `的中 ${p.ret.toLocaleString('ja-JP')}円！` : 'ハズレ…'}` });
      else toast('この画面からは共有できません。画像を長押しして保存してください');
    } catch (e) { if (e.name !== 'AbortError') toast('共有できませんでした。画像を長押しして保存してください'); }
  };
}

const PAY_LABEL = { tansho: '単勝', fukusho: '複勝', wakuren: '枠連', umaren: '馬連', wide: 'ワイド', umatan: '馬単', sanrenpuku: '3連複', sanrentan: '3連単' };

// ---------- データ（展開予想・コース経験・持ち時計・ローテ・相手関係・過去10年の傾向） ----------
// 近5走（netkeiba の馬柱）と、G1 は JRA の過去の成績から、画面側で計算する
const pSurf = (c) => (c || '').charAt(0); // 芝 / ダ / 障
const pDist = (c) => Number((/(\d{3,4})/.exec(c || '') || [])[1]) || null;
const raceSurf = (race) => (race.surface === 'ダート' ? 'ダ' : race.surface === '障害' ? '障' : race.surface ? '芝' : pSurf(race.course));
const raceDist = (race) => race.distance || pDist(race.course);
const STYLE_NAMES = ['逃げ', '先行', '差し', '追込'];
// 脚質: 近走の最初のコーナーの位置（何番手か ÷ 頭数）から
function horseStyle(past = []) {
  const runs = past.filter((r) => r.passage && r.headcount > 1).map((r) => {
    const first = Number(r.passage.split('-')[0]);
    const ratio = (first - 1) / (r.headcount - 1);
    return { first, ratio, k: first === 1 ? 0 : ratio <= 0.34 ? 1 : ratio <= 0.67 ? 2 : 3 };
  }).filter((x) => Number.isFinite(x.ratio));
  if (!runs.length) return null;
  const cnt = [0, 0, 0, 0];
  runs.forEach((r, i) => { cnt[r.k] += i === 0 ? 1.2 : 1; }); // 近いレースを少し重く
  const k = cnt.indexOf(Math.max(...cnt));
  const avg = runs.reduce((s, r) => s + r.ratio, 0) / runs.length;
  return { k, name: STYLE_NAMES[k], avg, leads: runs.filter((r) => r.first === 1).length, n: runs.length };
}
const recCount = (runs) => {
  const c = [0, 0, 0, 0];
  for (const r of runs) { if (r.rank == null) continue; c[Math.min(r.rank, 4) - 1]++; }
  return c;
};
const recText = (c) => `${c[0]}-${c[1]}-${c[2]}-${c[3]}`;
function horseInsight(e, race) {
  const past = (e.past || []).filter((r) => r && r.date);
  const surf = raceSurf(race);
  const dist = raceDist(race);
  const same = past.filter((r) => pSurf(r.course) === surf);
  const course = past.filter((r) => r.venue === race.venue && pSurf(r.course) === surf && pDist(r.course) === dist);
  const venue = past.filter((r) => r.venue === race.venue);
  const near = same.filter((r) => dist && pDist(r.course) && Math.abs(pDist(r.course) - dist) <= 200);
  const sec = (t) => { const m = /(\d):(\d{2}\.\d)/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const timed = same.filter((r) => pDist(r.course) === dist && sec(r.time));
  const best = timed.sort((a, b) => sec(a.time) - sec(b.time))[0] || null;
  const l3 = same.map((r) => Number(r.last3f)).filter((x) => x > 0);
  const last = past[0];
  const days = last ? Math.round((Date.parse(race.date) - Date.parse(last.date)) / 86400e3) : null;
  const weeks = days != null ? Math.max(0, Math.round(days / 7) - 1) : null;
  const ld = last && pDist(last.course);
  const ranks = past.slice(0, 3).map((r) => r.rank).filter((x) => x != null);
  const trend = ranks.length >= 2 ? (ranks[0] < ranks[ranks.length - 1] ? 'up' : ranks[0] > ranks[ranks.length - 1] ? 'down' : 'flat') : null;
  return {
    style: horseStyle(past),
    course: { runs: course.length, rec: recCount(course) },
    venue: { runs: venue.length, rec: recCount(venue) },
    near: { runs: near.length, rec: recCount(near) },
    best, bestL3: l3.length ? Math.min(...l3) : null,
    days, weeks, distDiff: ld && dist ? dist - ld : null,
    body: last?.bodyWeight || '', trend, ranks, n: past.length,
  };
}
// 展開予想: 逃げ・先行の頭数からペースの目安
function paceGuess(list) {
  const nige = list.filter((x) => x.ins.style && (x.ins.style.k === 0 || x.ins.style.leads >= 2));
  const senko = list.filter((x) => x.ins.style?.k === 1);
  const nm = (xs) => xs.map((x) => `${x.e.umaban ?? ''}${x.e.name}`).join('・');
  if (!list.some((x) => x.ins.style)) return null;
  if (nige.length >= 3 || (nige.length >= 2 && senko.length >= 4)) return { tone: 'high', title: 'ハイペース気味', text: `逃げたい馬が${nige.length}頭（${nm(nige)}）。前が競り合って、差し・追込が届きやすい流れの目安です。` };
  if (nige.length === 0) return { tone: 'slow', title: 'スローペース気味', text: 'はっきりした逃げ馬がいません。前に行ける馬（先行）がそのまま残りやすい流れの目安です。' };
  if (nige.length === 1) return { tone: 'mid', title: nige.length === 1 && senko.length <= 2 ? '単騎逃げでスロー気味' : 'ミドルペース', text: `逃げ馬は${nm(nige)}の1頭。${senko.length <= 2 ? 'すんなり逃げられれば、ペースは落ち着きそうです。' : '先行馬が多いので、ある程度は流れそうです。'}` };
  return { tone: 'mid', title: 'ミドルペース', text: `逃げたい馬が2頭（${nm(nige)}）。極端な流れにはなりにくい目安です。` };
}
// 相手関係: 近5走で同じレースを走った出走馬どうしの先着・後着
function headToHead(entries) {
  const byRace = new Map();
  for (const e of entries) {
    for (const r of e.past || []) {
      if (!r?.raceId || r.rank == null) continue;
      if (!byRace.has(r.raceId)) byRace.set(r.raceId, []);
      byRace.get(r.raceId).push({ e, rank: r.rank, race: r.race, date: r.date });
    }
  }
  const pairs = new Map();
  for (const list of byRace.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        let [a, b] = [list[i], list[j]];
        if (entryKey(a.e) > entryKey(b.e)) [a, b] = [b, a];
        const key = `${entryKey(a.e)}|${entryKey(b.e)}`;
        const p = pairs.get(key) || { a: a.e, b: b.e, aw: 0, bw: 0, races: [] };
        if (a.rank < b.rank) p.aw++; else if (b.rank < a.rank) p.bw++;
        p.races.push({ race: a.race, date: a.date, ar: a.rank, br: b.rank });
        pairs.set(key, p);
      }
    }
  }
  return [...pairs.values()].sort((x, y) => y.races.length - x.races.length || Math.abs(y.aw - y.bw) - Math.abs(x.aw - x.bw));
}
// 過去10年の傾向（JRA の過去の成績の行: [着順, 枠, 馬番, 馬名, 性齢, 人気, 上り, 4角]）
function trendStats(trend) {
  const years = Object.entries(trend?.years || {}).sort((a, b) => b[0] - a[0]);
  const rows = years.flatMap(([y, v]) => v.rows.map(([rank, waku, umaban, name, sexAge, ninki, l3, corner]) => ({ y, rank, waku, umaban, name, sexAge, ninki, l3, corner, n: v.rows.length })));
  const agg = (keyOf, keys) => keys.map((k) => {
    const rs = rows.filter((r) => keyOf(r) === k);
    const c = [1, 2, 3].map((p) => rs.filter((r) => r.rank === p).length);
    return { k, c, runs: rs.length, top3: rs.length ? (c[0] + c[1] + c[2]) / rs.length : 0 };
  }).filter((x) => x.runs);
  const ageOf = (r) => { const a = Number((/(\d+)/.exec(r.sexAge || '') || [])[1]); return a >= 7 ? '7歳以上' : a ? `${a}歳` : null; };
  const popOf = (r) => (!r.ninki ? null : r.ninki <= 3 ? `${r.ninki}番人気` : r.ninki <= 6 ? '4〜6番人気' : r.ninki <= 9 ? '7〜9番人気' : '10番人気以下');
  const posOf = (r) => (r.corner == null ? null : r.corner === 1 ? '先頭' : r.corner <= 4 ? '2〜4番手' : r.corner <= Math.ceil(r.n * 0.6) ? '中団' : '後方');
  const sexOf = (r) => (/^牝/.test(r.sexAge) ? '牝馬' : /^せん|^セ/.test(r.sexAge) ? 'せん馬' : /^牡/.test(r.sexAge) ? '牡馬' : null);
  return {
    nYears: years.length,
    cornerYears: years.filter(([, v]) => v.rows.some((r) => r[7] != null)).length,
    waku: agg((r) => r.waku, [1, 2, 3, 4, 5, 6, 7, 8]),
    inOut: agg((r) => (r.waku == null ? null : r.waku <= 4 ? '内枠（1〜4枠）' : '外枠（5〜8枠）'), ['内枠（1〜4枠）', '外枠（5〜8枠）']),
    uma: agg((r) => r.umaban, Array.from({ length: 18 }, (_, i) => i + 1)),
    wakuYears: years.filter(([, v]) => v.rows.some((r) => r[1] != null)).length,
    pop: agg(popOf, ['1番人気', '2番人気', '3番人気', '4〜6番人気', '7〜9番人気', '10番人気以下']),
    age: agg(ageOf, ['3歳', '4歳', '5歳', '6歳', '7歳以上']),
    sex: agg(sexOf, ['牡馬', '牝馬', 'せん馬']),
    pos: agg(posOf, ['先頭', '2〜4番手', '中団', '後方']),
    winners: years.map(([y, v]) => ({ y, top: [1, 2, 3].map((p) => v.rows.find((r) => r[0] === p)).filter(Boolean).map((r) => ({ name: r[3], ninki: r[5], waku: r[1], sexAge: r[4] })) })),
    ageOf, popOf, sexOf,
  };
}
const rate = (x) => `${Math.round(x * 100)}%`;
function trendTable(title, list, label = (k) => k) {
  const max = Math.max(...list.map((x) => x.top3), 0.01);
  return `<div class="tr-block"><h3>${title}</h3><table class="tr-table"><thead><tr><th></th><th>1着</th><th>2着</th><th>3着</th><th>出走</th><th>3着内率</th></tr></thead><tbody>
    ${list.map((x) => `<tr><th>${label(x.k)}</th><td>${x.c[0]}</td><td>${x.c[1]}</td><td>${x.c[2]}</td><td>${x.runs}</td><td class="tr-bar"><span style="--w:${Math.round((x.top3 / max) * 100)}%"></span><b>${rate(x.top3)}</b></td></tr>`).join('')}
  </tbody></table></div>`;
}

function paneData(data) {
  const { race } = data;
  const pane = document.getElementById('pane');
  const entries = (race.entries || []).filter((e) => !e.scratched);
  if (!entries.length) { pane.innerHTML = '<div class="card"><p class="muted">出走馬が決まるとデータが見られます。</p></div>'; return; }
  const list = entries.map((e) => ({ e, ins: horseInsight(e, race) }));
  const uma = (e) => (e.umaban != null ? `<span class="uma w${e.waku ?? ''}">${e.umaban}</span>` : '<span class="uma w0 tbd">未</span>');
  const hk = (e) => `data-horse="${esc(entryKey(e))}"`;
  const surf = raceSurf(race);
  const dist = raceDist(race);
  const courseName = `${race.venue}${surf === 'ダ' ? 'ダート' : surf === '障' ? '障害' : '芝'}${dist || ''}m`;
  const hasPast = list.some((x) => x.ins.n);

  // 1. 展開予想（隊列図）
  const pace = paceGuess(list);
  const cols = STYLE_NAMES.map((name, k) => ({ name, xs: list.filter((x) => x.ins.style?.k === k).sort((a, b) => a.ins.style.avg - b.ins.style.avg) }));
  const unknown = list.filter((x) => !x.ins.style);
  const paceCard = `<div class="card">
    <h2>🏇 展開予想</h2>
    ${pace ? `<div class="pace pace-${pace.tone}"><b>${pace.title}</b><span>${esc(pace.text)}</span></div>` : ''}
    <div class="formation" aria-label="隊列の目安（左が前）">
      <div class="fm-lanes">${cols.map((c, k) => `<div class="fm-lane"><div class="fm-head st${k}">${c.name}<small>${c.xs.length}頭</small></div>
        <div class="fm-list">${c.xs.map((x) => `<span class="fm-h" ${hk(x.e)} role="button" tabindex="0">${uma(x.e)}<span>${esc(x.e.name)}</span></span>`).join('') || '<span class="fm-none">―</span>'}</div></div>`).join('')}</div>
      <div class="fm-dir"><span>↑ 前（先頭）</span><span>↓ 後ろ</span></div>
      ${unknown.length ? `<p class="hint">近走の通過順が無い馬: ${unknown.map((x) => esc(x.e.name)).join('・')}</p>` : ''}
    </div>
    <p class="hint">近5走の最初のコーナーの位置から出した脚質の目安です。当日の枠や騎手の作戦で変わります。</p>
  </div>`;

  // 2〜4. 馬ごとのデータ
  const bestL3 = [...list].filter((x) => x.ins.bestL3).sort((a, b) => a.ins.bestL3 - b.ins.bestL3);
  const l3Rank = new Map(bestL3.slice(0, 3).map((x, i) => [x, i + 1]));
  const timed = [...list].filter((x) => x.ins.best).sort((a, b) => a.ins.best.time.localeCompare(b.ins.best.time));
  const tRank = new Map(timed.slice(0, 3).map((x, i) => [x, i + 1]));
  const rot = (ins) => (ins.weeks == null ? '' : ins.weeks === 0 ? '連闘' : ins.days > 180 ? `休み明け（${Math.round(ins.days / 30)}か月）` : `中${ins.weeks}週`);
  const dd = (d) => (d == null ? '' : d > 0 ? `距離延長 +${d}m` : d < 0 ? `距離短縮 ${d}m` : '同じ距離');
  const trendIco = { up: '<span class="tr-up" title="上り調子">↗</span>', down: '<span class="tr-down" title="下り気味">↘</span>', flat: '<span class="tr-flat">→</span>' };
  const horseCard = `<div class="card">
    <h2>📋 馬ごとのデータ</h2>
    <p class="muted small">今回: ${esc(courseName)}・成績は近5走のうち（1着-2着-3着-4着以下）</p>
    <div class="hd-list">${list.map((x) => {
      const { ins, e } = x;
      const chips = [
        ins.style && `<span class="hd-chip st${ins.style.k}">${ins.style.name}</span>`,
        l3Rank.get(x) === 1 && '<span class="hd-chip gold">末脚No.1</span>',
        l3Rank.get(x) > 1 && `<span class="hd-chip">上がり${l3Rank.get(x)}位</span>`,
        tRank.get(x) === 1 && '<span class="hd-chip gold">持ち時計No.1</span>',
        ins.course.runs && `<span class="hd-chip good">同コース ${recText(ins.course.rec)}</span>`,
      ].filter(Boolean).join('');
      const sum = [ins.venue.runs ? `${race.venue} ${recText(ins.venue.rec)}` : `${race.venue}初`, rot(ins), ins.bestL3 && `上がり${ins.bestL3.toFixed(1)}`].filter(Boolean).join('・');
      x.chips = chips;
      x.grid = `<dl class="hd-grid">
          <div><dt>${esc(race.venue)}</dt><dd>${ins.venue.runs ? recText(ins.venue.rec) : '経験なし'}</dd></div>
          <div><dt>${surf}${dist ? `${dist}±200m` : ''}</dt><dd>${ins.near.runs ? recText(ins.near.rec) : '経験なし'}</dd></div>
          <div><dt>持ち時計</dt><dd>${ins.best ? `${esc(ins.best.time)}<small>${esc(ins.best.venue)}</small>` : '―'}</dd></div>
          <div><dt>最速上がり</dt><dd>${ins.bestL3 ? ins.bestL3.toFixed(1) : '―'}</dd></div>
          <div><dt>ローテ</dt><dd>${rot(ins) || '―'}${ins.distDiff != null ? `<small>${dd(ins.distDiff)}</small>` : ''}</dd></div>
          <div><dt>前走の馬体重</dt><dd>${esc(ins.body) || '―'}</dd></div>
        </dl>`;
      return `<div class="hd-row ${ins.style ? `st${ins.style.k}` : ""}" ${hk(e)} tabindex="0" role="button" aria-label="${esc(e.name)}の詳細を見る">
        <div class="hd-top">${uma(e)}<b class="one">${esc(e.name)}</b>${ins.trend ? trendIco[ins.trend] : ''}<span class="hd-ranks">${ins.ranks.map((r) => `<em class="rk r${Math.min(r, 4)}">${r}</em>`).join('')}</span><i class="hd-go" aria-hidden="true">›</i></div>
        <div class="hd-chips">${chips}<span class="hd-sum">${esc(sum)}</span></div>
      </div>`;
    }).join('')}</div>
    <p class="hint">持ち時計は今回と同じ${surf === 'ダ' ? 'ダート' : '芝'}${dist || ''}mでの最速タイム、最速上がりは同じ${surf === 'ダ' ? 'ダート' : '芝'}での上がり3ハロンの最速です。矢印は近3走の着順の流れです。馬をタップすると、詳しいデータと近5走が見られます。</p>
  </div>`;

  // 5. 相手関係
  const h2h = headToHead(entries);
  const h2hCard = `<div class="card">
    <h2>⚔️ 相手関係</h2>
    ${h2h.length ? `<ul class="h2h">${h2h.slice(0, 15).map((p) => {
      const lead = p.aw === p.bw ? null : p.aw > p.bw ? 'a' : 'b';
      return `<li><div class="h2h-top"><span class="h2h-h ${lead === 'a' ? 'win' : ''}" ${hk(p.a)} role="button" tabindex="0">${uma(p.a)}<span class="one">${esc(p.a.name)}</span></span>
        <b class="h2h-score">${p.aw}<small>-</small>${p.bw}</b>
        <span class="h2h-h ${lead === 'b' ? 'win' : ''}" ${hk(p.b)} role="button" tabindex="0">${uma(p.b)}<span class="one">${esc(p.b.name)}</span></span></div>
        <div class="h2h-races">${p.races.map((r) => `<span>${esc(r.race)}（${r.date.slice(2, 7).replace('-', '/')}）${r.ar}着・${r.br}着</span>`).join('')}</div></li>`;
    }).join('')}</ul>` : `<p class="muted small">${hasPast ? '近5走で、今回の出走馬どうしが同じレースを走ったことはありません。' : '近5走のデータがまだありません。'}</p>`}
    <p class="hint">近5走で同じレースを走ったときに、どちらが先着したかの数です。</p>
  </div>`;

  // 6. 過去10年の傾向（G1）
  let trendCard = '';
  if (race.trend) {
    const t = trendStats(race.trend);
    const fit = list.map((x) => {
      const e = x.e;
      const g = (arr, k) => arr.find((y) => y.k === k);
      const parts = [
        e.waku != null && g(t.waku, e.waku) && ['枠', `${e.waku}枠`, g(t.waku, e.waku).top3],
        t.ageOf({ sexAge: e.sexAge }) && g(t.age, t.ageOf({ sexAge: e.sexAge })) && ['年齢', t.ageOf({ sexAge: e.sexAge }), g(t.age, t.ageOf({ sexAge: e.sexAge })).top3],
        e.ninki && g(t.pop, t.popOf({ ninki: e.ninki })) && ['人気', t.popOf({ ninki: e.ninki }), g(t.pop, t.popOf({ ninki: e.ninki })).top3],
      ].filter(Boolean);
      const score = parts.length ? parts.reduce((s, p) => s + p[2], 0) / parts.length : 0;
      return { x, parts, score };
    }).filter((f) => f.parts.length).sort((a, b) => b.score - a.score);
    trendCard = `<div class="card trend-card">
      <h2>📈 過去${t.nYears}年の傾向</h2>
      <p class="muted small">JRA の過去の${esc(race.name)}の結果から集計（${t.winners.at(-1)?.y}〜${t.winners[0]?.y}年）</p>
      ${t.waku.length ? (() => {
        const mx = Math.max(...t.waku.map((w) => w.top3), 0.01);
        const mine = new Map();
        for (const x of list) if (x.e.waku != null) mine.set(x.e.waku, [...(mine.get(x.e.waku) || []), x.e]);
        return `<div class="tr-block"><h3>枠ごとの成績（${t.wakuYears}年分）</h3>
        <div class="wk-strip">${t.waku.map((w) => `<div class="wk"><span class="wk-bar"><i class="w${w.k}" style="height:${Math.max(6, Math.round((w.top3 / mx) * 100))}%"></i></span><b>${rate(w.top3)}</b><span class="uma w${w.k}">${w.k}</span><small>${w.c[0]}勝</small>
          ${mine.get(w.k) ? `<span class="wk-now">${mine.get(w.k).map((e) => `<em ${hk(e)} role="button" tabindex="0">${e.umaban}</em>`).join('')}</span>` : ''}</div>`).join('')}</div>
        <p class="wk-note">棒の高さ＝3着内率。${list.some((x) => x.e.waku != null) ? '下の数字は今年その枠に入った馬番です（タップで詳細）。' : ''}${t.inOut.length === 2 ? ` 内枠 ${rate(t.inOut[0].top3)}（${t.inOut[0].c[0]}勝）・外枠 ${rate(t.inOut[1].top3)}（${t.inOut[1].c[0]}勝）` : ''}</p></div>`;
      })() : ''}
      ${fit.length ? `<div class="tr-block"><h3>今年の出走馬と傾向（3着内率の平均）</h3><ul class="tr-fit">${fit.slice(0, 8).map((f) => `<li ${hk(f.x.e)} role="button" tabindex="0">${uma(f.x.e)}<b class="one">${esc(f.x.e.name)}</b><span class="tr-parts">${f.parts.map((p) => `<span>${p[1]} ${rate(p[2])}</span>`).join('')}</span><em>${rate(f.score)}</em></li>`).join('')}</ul></div>` : ''}
      ${trendTable('枠番別の内訳', t.waku, (k) => `<span class="uma w${k}">${k}</span>`)}
      <details class="tr-more"><summary>馬番・人気・年齢・性別・4コーナー・歴代の結果を見る</summary>
      ${trendTable('馬番別', t.uma, (k) => `${k}番`)}
      ${trendTable('人気別', t.pop)}
      ${trendTable('年齢別', t.age)}
      ${t.sex.length > 1 ? trendTable('性別', t.sex) : ''}
      ${t.pos.length ? trendTable(`4コーナーの位置（${t.cornerYears}年分）`, t.pos) : ''}
      <div class="tr-block"><h3>歴代の1〜3着</h3><ul class="tr-winners">${t.winners.map((w) => `<li><b>${w.y}</b><span>${w.top.map((r, i) => `<span class="tw tw${i + 1}">${i + 1}着 ${esc(r.name)}<small>${r.ninki ? `${r.ninki}人気` : ''}</small></span>`).join('')}</span></li>`).join('')}</ul></div>
      </details>
      <p class="hint">過去の結果を数えただけの参考データです。年によって出走メンバーや馬場が違います。</p>
    </div>`;
  } else if (race.grade === 'G1') {
    trendCard = '<div class="card"><h2>📈 過去20年の傾向</h2><p class="muted small">JRA の過去の成績を取り込み中です。しばらくすると表示されます（GAS の自動取得で少しずつ集めます）。</p></div>';
  }

  // 見たいものだけ出す（縦に長くならないように小さなタブで切り替え）
  const subs = [
    { k: 'horse', label: '各馬', ico: '📋', html: horseCard },
    { k: 'pace', label: '展開', ico: '🏇', html: paceCard },
    trendCard && { k: 'trend', label: '傾向', ico: '📈', html: trendCard },
    { k: 'h2h', label: '相手関係', ico: '⚔️', html: h2hCard, n: h2h.length },
  ].filter(Boolean);
  let cur = subs.find((x) => x.k === state.dataTab) || subs[0];
  const draw = () => {
    pane.innerHTML = `<div class="data-sub" role="tablist" aria-label="データの種類">${subs.map((x) => `<button type="button" role="tab" aria-selected="${x === cur}" class="${x === cur ? 'on' : ''}" data-sub="${x.k}"><span aria-hidden="true">${x.ico}</span>${x.label}${x.n ? `<small>${x.n}</small>` : ''}</button>`).join('')}</div>
      <div class="data-body">${cur.html}</div>`;
  };
  draw();
  // 馬の詳細（データ＋近5走・リンク）
  const byKey = new Map(list.map((x) => [entryKey(x.e), x]));
  const openHorse = (k) => {
    const x = byKey.get(k);
    if (!x) return;
    const e = x.e;
    const d = document.createElement('div');
    d.className = 'hs-dlg';
    d.innerHTML = `<div class="hs-back"></div><div class="hs-sheet" role="dialog" aria-modal="true" aria-label="${esc(e.name)}の詳細">
      <div class="hs-top w${e.waku ?? 0}">
        <span class="hs-num">${e.umaban != null ? `<small>${e.waku}枠</small><b>${e.umaban}</b>` : '<small>枠順</small><b>未定</b>'}</span>
        <span class="hs-title"><b class="one">${esc(e.name)}</b><small class="one">${esc([e.sexAge, e.weight != null && `${e.weight}kg`, e.jockeyFull || e.jockey, e.trainer].filter(Boolean).join('・'))}</small></span>
        <button type="button" class="hs-x" aria-label="閉じる">×</button>
      </div>
      <div class="hs-body">
        ${x.chips ? `<div class="hd-chips hs-chips">${x.chips}</div>` : ''}
        <section class="hs-sec"><h3>今回の条件でのデータ</h3>${x.grid || ''}</section>
        <section class="hs-sec"><h3>近5走</h3>${pastPanel(e.past, e, whoMarked(data.predictions, entryKey(e)))}</section>
      </div></div>`;
    document.body.appendChild(d);
    document.documentElement.classList.add('no-scroll');
    const close = () => { d.remove(); document.documentElement.classList.remove('no-scroll'); };
    d.querySelector('.hs-back').onclick = close;
    d.querySelector('.hs-x').onclick = close;
    d.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') close(); });
    d.querySelector('.hs-x').focus();
  };
  pane.onclick = (ev) => {
    if (!pane.querySelector('.data-sub')) return;
    const b = ev.target.closest('[data-sub]');
    if (b) { cur = subs.find((x) => x.k === b.dataset.sub) || cur; state.dataTab = cur.k; draw(); return; }
    const h = ev.target.closest('[data-horse]');
    if (h && !ev.target.closest('a')) openHorse(h.dataset.horse);
  };
  pane.onkeydown = (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('[data-horse]') && pane.querySelector('.data-sub')) { ev.preventDefault(); openHorse(ev.target.dataset.horse); }
  };
}

function paneResult(data) {
  const r = data.race.result;
  const pane = document.getElementById('pane');
  const ordered = (t) => t === 'umatan' || t === 'sanrentan';
  const wakuOf = (n) => r.order.find((o) => o.umaban === n)?.waku || data.race.entries?.find((e) => e.umaban === n)?.waku || '';
  pane.innerHTML = `
    <div class="card table-scroll"><h2>着順</h2>
      <table class="list"><thead><tr><th>着</th><th>番</th><th>馬名</th><th class="hide-sm">騎手</th><th>タイム</th><th class="hide-sm">着差</th><th>人気</th><th style="text-align:right">単勝</th></tr></thead>
      <tbody>${r.order.map((o) => `<tr><td><em class="rank r${Math.min(o.rank || 4, 4)}">${esc(o.rankText || o.rank)}</em></td><td><span class="uma w${o.waku}">${o.umaban}</span></td><td class="horse">${(() => { const h = data.race.entries?.find((x) => x.umaban === o.umaban)?.horseId; return h ? `<a class="horse-link" href="${esc(NK.horse(h))}" target="_blank" rel="noopener">${esc(o.name)}</a>` : esc(o.name); })()}</td>
        <td class="hide-sm small">${esc(o.jockey || '')}</td><td class="num small">${esc(o.time || '')}</td><td class="hide-sm small">${esc(o.margin || '')}</td>
        <td class="num">${o.ninki ?? ''}</td><td class="num" style="text-align:right">${o.odds ?? ''}</td></tr>`).join('')}</tbody></table>
      ${r.source === 'jra' ? '<p class="hint">JRA公式の結果ページから取得しました。</p>' : ''}
    </div>
    ${Object.keys(r.payouts || {}).length ? `<div class="card"><h2>払戻</h2>
      <div class="payouts">${Object.entries(r.payouts).map(([t, list]) => `
        <div class="pay-row bt-${t} ${list.some((p) => p.pay >= 10000) ? 'is-man' : ''}">
          <span class="bt">${PAY_LABEL[t]}</span>
          <div class="pay-list">${list.map((p) => `<div class="pay-item">
            <span class="combo">${p.combo.map((n) => `<span class="uma w${t === 'wakuren' ? n : wakuOf(n)}">${n}</span>`).join(`<i>${ordered(t) ? '→' : '-'}</i>`)}</span>
            <span class="pay-amt">${payHtml(p.pay)}</span>
            <span class="muted small">${p.ninki ? `${p.ninki}人気` : ''}</span></div>`).join('')}</div>
        </div>`).join('')}</div>
      <p class="hint pay-legend"><span class="pay p2">1,000円〜</span><span class="pay p3">5,000円〜</span><span class="pay p4">10,000円〜（万馬券）</span></p>
    </div>` : '<div class="notice">払戻はまだ確定していません。</div>'}`;
}

const TALK_TAGS = ['パドック', '返し馬', '馬場', 'オッズ', '感想'];

function paneTalk(data) {
  const pane = document.getElementById('pane');
  const { race } = data;
  const me = state.me.id;
  const post = race.postAt ? Date.parse(race.postAt) : null;
  const list = [...data.comments].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const jst = (iso, o) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', ...o });
  const hm = (iso) => jst(iso, { hour: 'numeric', minute: '2-digit' });
  const md = (iso) => jst(iso, { month: 'numeric', day: 'numeric', weekday: 'short' });

  let html = '';
  let prevUser = null; let prevDay = null; let passedPost = false;
  for (const c of list) {
    const t = Date.parse(c.createdAt);
    const day = md(c.createdAt);
    if (day !== prevDay) { html += `<li class="tk-sep"><span>${day}</span></li>`; prevDay = day; prevUser = null; }
    if (post && !passedPost && t >= post) { html += '<li class="tk-sep post"><span>発走</span></li>'; passedPost = true; prevUser = null; }
    const mine = c.userId === me;
    const cont = prevUser === c.userId;
    const m = /^【(.+?)】\s*/.exec(c.text);
    const text = m ? c.text.slice(m[0].length) : c.text;
    html += `<li class="tk ${mine ? 'mine' : ''} ${cont ? 'cont' : ''}">
      ${mine ? '' : `<a class="tk-av" href="#/u/${c.userId}" style="background:${avatarColor(c.user || c.userId)}" aria-label="${esc(c.user?.name)}さんのページ">${cont ? '' : esc((c.user?.name || '?').slice(0, 1))}</a>`}
      <div class="tk-body">
        ${cont || mine ? '' : `<b class="tk-name">${esc(c.user?.name)}</b>`}
        <div class="tk-row">
          <div class="tk-bubble" ${mine || state.me.isAdmin ? 'data-can-del' : ''}>${m ? `<span class="tk-tag">${esc(m[1])}</span>` : ''}${esc(text)}</div>
          <span class="tk-meta">${mine || state.me.isAdmin ? `<button class="tk-del" data-del="${c.id}" aria-label="このコメントを削除"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button>` : ''}<time>${hm(c.createdAt)}</time></span>
        </div>
        ${reactBar('comment', c.id, c.reactions)}
      </div>
    </li>`;
    prevUser = c.userId;
  }

  pane.innerHTML = `<div class="card talk">
    ${list.length ? `<ul class="tk-list">${html}</ul>`
      : '<div class="tk-empty"><span class="tk-empty-ico" aria-hidden="true"></span><b>まだコメントがありません</b><small>パドックの気配や馬場のこと、気軽にどうぞ</small></div>'}
    <form id="cform" class="tk-form">
      <div class="tk-tags">${TALK_TAGS.map((x) => `<button type="button" data-tag="${x}">${x}</button>`).join('')}</div>
      <div class="tk-input">
        <span class="tk-tag-sel" hidden></span>
        <textarea name="text" maxlength="500" rows="1" placeholder="コメントを書く" required></textarea>
        <button class="tk-send" aria-label="送信" disabled><svg viewBox="0 0 24 24" width="20" height="20"><path d="M3 20.5 21 12 3 3.5l2.5 7L15 12l-9.5 1.5z" fill="currentColor"/></svg></button>
      </div>
    </form>
  </div>`;

  const form = document.getElementById('cform');
  const ta = form.text; const send = form.querySelector('.tk-send'); const tagSel = form.querySelector('.tk-tag-sel');
  let tag = '';
  const fit = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; send.disabled = !ta.value.trim(); };
  ta.addEventListener('input', fit);
  form.querySelectorAll('[data-tag]').forEach((b) => b.addEventListener('click', () => {
    tag = tag === b.dataset.tag ? '' : b.dataset.tag;
    form.querySelectorAll('[data-tag]').forEach((x) => x.classList.toggle('on', x.dataset.tag === tag));
    tagSel.hidden = !tag; tagSel.textContent = tag;
    ta.focus();
  }));
  // 送ったらすぐ画面に出す（サーバーへの保存は裏で。失敗したら戻す）
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const body = ta.value.trim();
    if (!body) return;
    const full = (tag ? `【${tag}】` : '') + body;
    const seq = routeSeq;
    let ul = pane.querySelector('.tk-list');
    if (!ul) { pane.querySelector('.tk-empty')?.remove(); ul = document.createElement('ul'); ul.className = 'tk-list'; form.before(ul); }
    const li = document.createElement('li');
    li.className = 'tk mine sending';
    li.innerHTML = `<div class="tk-body"><div class="tk-row"><div class="tk-bubble">${tag ? `<span class="tk-tag">${esc(tag)}</span>` : ''}${esc(body)}</div><span class="tk-meta"><time>送信中</time></span></div></div>`;
    ul.appendChild(li);
    li.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const keepTag = tag;
    ta.value = ''; fit();
    if (tag) form.querySelector(`[data-tag="${tag}"]`)?.click();
    try {
      await api(`/api/races/${race.id}/comments`, { method: 'POST', body: { text: full } });
      li.classList.remove('sending');
      li.querySelector('time').textContent = new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' });
      // 書きかけがなければ、ほかの人のコメントも入れて描き直す（位置はそのまま）
      if (seq === routeSeq && !ta.value.trim()) {
        const y = window.scrollY;
        await renderRace(race.id, 'talk');
        window.scrollTo(0, y);
      }
    } catch (e) {
      li.remove();
      if (!ta.value.trim()) { ta.value = body; fit(); if (keepTag && tag !== keepTag) form.querySelector(`[data-tag="${keepTag}"]`)?.click(); }
      toast(`送れませんでした: ${e.message}`);
    }
  };
  pane.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!await askConfirm('このコメントを削除しますか？', '削除する')) return;
      const seq = routeSeq;
      try {
        await withPopup('削除しています…', () => api(`/api/comments/${b.dataset.del}`, { method: 'DELETE' }), '削除しました');
        if (seq === routeSeq) renderRace(race.id, 'talk');
      } catch (e) { toast(e.message); }
    };
  });
}

// ---------- ランキング ----------
const RANK_SORTS = [
  ['recovery', '回収率', (r) => r.recovery ?? -1, (r) => pct(r.recovery)],
  ['profit', '収支', (r) => r.profit, (r) => `${r.profit > 0 ? '+' : ''}${yen(r.profit)}`],
  ['hitRate', '的中率', (r) => r.hitRate ?? -1, (r) => pct(r.hitRate)],
  ['honmei', '◎勝率', (r) => r.honmeiWinRate ?? -1, (r) => pct(r.honmeiWinRate)],
  ['ana', '穴馬', (r) => (r.anaHits || 0) * 1000 - (r.anaTries || 0), (r) => `${r.anaHits || 0}回`],
];
const TITLE_ICON = { ana: '🏹', roi: '👑', hon: '🎯', contra: '🌀' };
const titleBadges = (list = [], small = false) => list.map((t) => `<span class="title-badge ${small ? 'sm' : ''} t-${t.key}" title="${esc(t.label)}">${TITLE_ICON[t.key] || '🏅'}${small ? '' : esc(t.label)}</span>`).join('');

async function renderRanking(period = 'all') {
  setNav('rank');
  const today = state.info.today;
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const seq = routeSeq;
  const { rows, titles = {} } = await load(`/api/ranking?period=${encodeURIComponent(period)}`);
  if (seq !== routeSeq) return;
  const opts = [['all', '通算'], [year, `${year}年`], [month, `${Number(month.slice(5))}月`]];
  const sortKey = RANK_SORTS.some((x) => x[0] === state.rankSort) ? state.rankSort : 'recovery';
  const [, sortLabel, sortVal, sortFmt] = RANK_SORTS.find((x) => x[0] === sortKey);
  const sorted = [...rows].sort((a, b) => sortVal(b) - sortVal(a) || b.profit - a.profit);
  const me = state.me.id;
  const rp = (n) => (n == null ? '-' : `${Math.round(n)}%`);
  const av = (r, cls = '') => `<a class="r-avatar ${cls}" href="#/u/${r.userId}" style="background:${avatarColor(r)}" aria-label="${esc(r.name)}さんのページ">${esc((r.name || '?').slice(0, 1))}</a>`;
  const profitHtml = (r) => `<span class="${r.profit > 0 ? 'plus' : r.profit < 0 ? 'minus' : ''}">${r.profit > 0 ? '+' : ''}${yen(r.profit)}</span>`;

  // 表彰台（2位・1位・3位の順に並べる）
  const podium = [sorted[1], sorted[0], sorted[2]].map((r, i) => {
    if (!r) return '<div class="pd-col empty"></div>';
    const place = [2, 1, 3][i];
    return `<div class="pd-col p${place} ${r.userId === me ? 'me' : ''}">
      ${place === 1 ? '<span class="crown" aria-hidden="true"></span>' : ''}
      ${av(r)}
      <b class="pd-name one">${esc(r.name)}</b>
      <span class="pd-val">${sortFmt(r)}</span>
      <div class="pd-stand"><span>${place}</span></div>
    </div>`;
  }).join('');

  // ハイライト
  const best = rows.filter((r) => r.bestPay > 0).sort((a, b) => b.bestPay - a.bestPay)[0];
  const hitKing = rows.filter((r) => r.hitRaces > 0).sort((a, b) => b.hitRaces - a.hitRaces)[0];
  const honKing = rows.filter((r) => r.honmeiWin > 0).sort((a, b) => b.honmeiWin - a.honmeiWin || (b.honmeiWinRate ?? 0) - (a.honmeiWinRate ?? 0))[0];
  const hl = [
    best && `<a class="hl ${payTier(best.bestPay)}" href="${best.bestRace ? `#/r/${best.bestRace.id}/all` : '#/rank'}"><small>最高払戻</small><b>${yen(best.bestPay)}</b><span class="one">${esc(best.name)}${best.bestRace ? `・${esc(best.bestRace.venue)}${best.bestRace.raceNo}R` : ''}</span></a>`,
    hitKing && `<div class="hl"><small>的中数</small><b>${hitKing.hitRaces}<em>回</em></b><span class="one">${esc(hitKing.name)}</span></div>`,
    honKing && `<div class="hl"><small>◎的中</small><b>${honKing.honmeiWin}<em>回</em></b><span class="one">${esc(honKing.name)}</span></div>`,
  ].filter(Boolean);

  $app.innerHTML = `
    <div class="seg">${opts.map(([v, l]) => `<a class="${v === period ? 'on' : ''}" href="#/rank/${v}">${l}</a>`).join('')}</div>
    ${rows.length ? `
    <section class="card podium-card">
      <div class="pc-head"><h2>ランキング</h2><span>${sortLabel}順</span></div>
      <div class="podium">${podium}</div>
    </section>
    ${hl.length ? `<div class="hls">${hl.join('')}</div>` : ''}
    <section class="card">
      <div class="sort-tabs">${RANK_SORTS.map(([k, l]) => `<button class="${k === sortKey ? 'on' : ''}" data-sort="${k}">${l}</button>`).join('')}</div>
      <ol class="rk-list">${sorted.map((r, i) => `<li class="${r.userId === me ? 'me' : ''} ${i < 3 ? `t${i + 1}` : ''}">
        <span class="rk-no">${i + 1}</span>
        ${av(r)}
        <span class="rk-main">
          <span class="rk-top"><a class="one who-link" href="#/u/${r.userId}"><b>${esc(r.name)}</b></a>${r.bot ? '<span class="badge ai">AI</span>' : ''}${titleBadges(titles[r.userId], true)}${r.userId === me ? '<span class="you">あなた</span>' : ''}</span>
          <span class="rk-bar" title="回収率"><i style="width:${Math.min(100, (r.recovery ?? 0) / 2)}%"></i><s></s></span>
        </span>
        <span class="rk-val"><b>${sortFmt(r)}</b><small>${sortKey === 'profit' ? `回収 ${pct(r.recovery)}` : profitHtml(r)}</small></span>
        <span class="rk-stats"><span>${r.races}R</span><span>的中 ${rp(r.hitRate)}</span><span>◎勝 ${rp(r.honmeiWinRate)}</span>${sortKey === 'ana' ? `<span>穴 ${r.anaHits || 0}/${r.anaTries || 0}</span>` : `<span>◎複 ${rp(r.honmeiTop3Rate)}</span>`}</span>
      </li>`).join('')}</ol>
      <p class="hint">バーは回収率（縦線が100%）。回収率 = 払戻 ÷ 購入額、的中 = 買い目を入れたレースで払戻があった割合、◎勝・◎複 = ◎の馬が1着・3着以内だった割合。穴馬 = 5番人気以下に◎か☆を付けて3着以内に来た回数。称号: 🏹穴馬ハンター・👑回収王・🎯本命職人・🌀逆張り王。</p>
    </section>`
    : '<div class="card empty-rank"><b>まだランキングがありません</b><p class="muted">結果が確定したレースの予想がたまると表示されます。</p></div>'}`;
  $app.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => { state.rankSort = b.dataset.sort; renderRanking(period); }));
}

// ---------- メンバー・マイページ ----------
const THEME_KEY = 'keiba-board-theme';
// 「ダーク・ライト」を選んだら、端末の設定に合わせる CSS（prefers-color-scheme）を常に効く／効かないに切り替える
function applyTheme(t = (() => { try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; } })()) {
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; } // 別のサイトの CSS（フォント）は読めない
    for (const r of rules) {
      if (!(r instanceof CSSMediaRule)) continue;
      const orig = r.__kbMedia || (/prefers-color-scheme:\s*dark/.test(r.media.mediaText) ? r.media.mediaText : null);
      if (!orig) continue;
      r.__kbMedia = orig;
      r.media.mediaText = t === 'dark' ? 'all' : t === 'light' ? 'not all' : orig;
    }
  }
}
applyTheme();

const signedYen = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n || 0).toLocaleString('ja-JP')}円`;
const shortYen = (n) => {
  const a = Math.abs(n || 0);
  const v = a >= 10000 ? `${(a / 10000).toFixed(a >= 100000 ? 0 : 1).replace(/\.0$/, '')}万` : a.toLocaleString('ja-JP');
  return `${n > 0 ? '+' : n < 0 ? '−' : '±'}${v}`;
};
const sinceText = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}年${d.getMonth() + 1}月から参加`; };

// 月ごとの収支（0 を基準に、プラスは上・マイナスは下へ伸ばす。色だけでなく向きと符号つきの数字で区別）
function monthlyChart(monthly) {
  const max = Math.max(1, ...monthly.map((m) => Math.abs(m.profit)));
  const cols = monthly.map((m) => {
    const h = Math.round((Math.abs(m.profit) / max) * 100);
    const cls = m.profit > 0 ? 'up' : m.profit < 0 ? 'down' : 'zero';
    const label = `${Number(m.month.slice(5))}月 ${m.races ? `${signedYen(m.profit)}（${m.races}R・購入 ${yen(m.invest)}・払戻 ${yen(m.ret)}）` : '予想なし'}`;
    return `<div class="mc-col ${cls}" tabindex="0" title="${esc(label)}" aria-label="${esc(label)}">
      <div class="mc-half up">${m.profit > 0 ? `<i style="height:${h}%"></i>` : ''}</div>
      <div class="mc-half down">${m.profit < 0 ? `<i style="height:${h}%"></i>` : ''}</div>
      <b>${m.races ? shortYen(m.profit) : '—'}</b><small>${Number(m.month.slice(5))}月</small>
    </div>`;
  }).join('');
  return `<div class="mchart" role="img" aria-label="月ごとの収支">${cols}</div>`;
}

async function renderMember(id) {
  const own = id === state.me.id;
  setNav(own ? 'me' : 'member');
  const seq = routeSeq;
  const d = await load(`/api/users/${id}`);
  if (seq !== routeSeq) return;
  const u = d.user;
  document.getElementById('page-title').textContent = own ? 'マイページ' : `${u.name}さん`;
  const period = state.mpPeriod || 'all';
  const st = d.stats[period];
  const color = avatarColor(u);
  const tiles = [
    ['収支', `<span class="${st.profit > 0 ? 'plus' : st.profit < 0 ? 'minus' : ''}">${st.races ? signedYen(st.profit) : '—'}</span>`, st.races ? `購入 ${yen(st.invest)}・払戻 ${yen(st.ret)}` : '結果が出た予想はまだありません', 'wide'],
    ['回収率', pct(st.recovery), '払戻 ÷ 購入'],
    ['的中率', pct(st.hitRate), st.ticketRaces ? `${st.hitRaces}/${st.ticketRaces}レース` : ''],
    ['◎の勝率', pct(st.honmeiWinRate), st.honmei ? `${st.honmeiWin}/${st.honmei}回` : ''],
    ['◎の複勝率', pct(st.honmeiTop3Rate), st.honmei ? `${st.honmeiTop3}/${st.honmei}回` : ''],
    ['予想したレース', `${st.races}<em>R</em>`, '結果確定分'],
    ['穴馬的中', `${st.anaHits || 0}<em>回</em>`, st.anaTries ? `5番人気以下の◎☆ ${st.anaTries}回中` : '5番人気以下に◎☆で3着内'],
    ['◎の平均人気', st.honmeiAvgNinki != null ? `${st.honmeiAvgNinki}<em>番人気</em>` : '—', st.honmeiAvgNinki == null ? '' : st.honmeiAvgNinki >= 5 ? '逆張り派' : st.honmeiAvgNinki >= 3 ? 'バランス派' : '人気馬派'],
    ['最高払戻', st.bestPay ? yen(st.bestPay) : '—', st.bestRace ? `${st.bestRace.venue}${st.bestRace.raceNo}R ${st.bestRace.name}` : '', st.bestRace ? `#/r/${st.bestRace.id}/all` : ''],
  ];
  const hist = d.history.map((h) => {
    const r = h.race;
    const x = new Date(`${r.date}T12:00:00+09:00`);
    const side = h.settled
      ? (h.tickets ? `<b class="${h.ret - h.invest > 0 ? 'plus' : h.ret - h.invest < 0 ? 'minus' : ''}">${signedYen(h.ret - h.invest)}</b><small>${yen(h.invest)}→${yen(h.ret)}</small>` : '<small>印のみ</small>')
      : `<small>${h.started ? '結果待ち' : '発走前'}</small>${h.tickets ? `<small>${yen(h.invest)}</small>` : ''}`;
    const hon = h.honmei ? `<span class="mh-hon">◎ ${esc(h.honmei.name || `${h.honmei.umaban}番`)}${h.honmei.rank ? `<i class="r${Math.min(h.honmei.rank, 4)}">${h.honmei.rank}着</i>` : ''}</span>` : '<span class="mh-hon muted">◎なし</span>';
    return `<a class="mh-row" href="#/r/${r.id}/all">
      <span class="mh-date"><b>${x.getMonth() + 1}/${x.getDate()}</b><small>${esc(r.venue || '')}${r.raceNo}R</small></span>
      <span class="mh-main"><span class="mh-name one">${grade(r.grade)}${esc(r.name || '')}</span>${hon}</span>
      <span class="mh-side">${h.hit ? '<span class="stamp sm">的中</span>' : ''}${side}</span>
    </a>`;
  }).join('');

  $app.innerHTML = `
    ${own ? '' : '<a class="back-pill" href="#/members">‹ メンバー</a>'}
    <section class="card mp-head" style="--mc:${color}">
      <span class="mp-avatar" style="background:${color}">${esc(u.name.slice(0, 1))}</span>
      <div class="mp-id">
        <h1><span class="one">${esc(u.name)}</span>${u.bot ? '<span class="badge ai">AI</span>' : ''}${u.isAdmin ? '<span class="badge">管理者</span>' : ''}${own ? '<span class="you">あなた</span>' : ''}</h1>
        ${d.titles?.length ? `<div class="mp-titles">${titleBadges(d.titles)}</div>` : ''}
        <p class="mp-bio">${u.bio ? esc(u.bio) : own ? '<span class="muted">下の「設定」でひとことを書けます</span>' : ''}</p>
        <small>${[sinceText(u.since), `予想 ${d.historyTotal + d.pending}件`, `コメント ${d.comments}件`].filter(Boolean).join('・')}</small>
      </div>
    </section>
    <div class="seg mp-seg">${[['all', '全期間'], ['year', '今年'], ['month', '今月']].map(([k, l]) => `<button class="${k === period ? 'on' : ''}" data-period="${k}">${l}</button>`).join('')}</div>
    <div class="mp-tiles">${tiles.map(([k, v, sub, extra]) => {
      const tag = extra && extra.startsWith('#') ? 'a' : 'div';
      return `<${tag} class="mp-tile ${extra === 'wide' ? 'wide' : ''}" ${tag === 'a' ? `href="${extra}"` : ''}><small>${k}</small><b>${v}</b>${sub ? `<span class="one">${esc(sub).replace(/&lt;\/?em&gt;/g, '')}</span>` : ''}</${tag}>`;
    }).join('')}</div>
    <section class="card"><h2>月ごとの収支</h2>${monthlyChart(d.monthly)}
      <p class="hint">結果が確定したレースの買い目の収支です。棒にふれると購入額・払戻額が出ます。</p></section>
    ${analysisCard(d.analysis, own)}
    <section class="card"><h2>予想の履歴</h2>
      ${hist ? `<div class="mh-list">${hist}</div>` : '<p class="muted">まだ予想がありません。</p>'}
      ${d.pending ? `<p class="hint">ほかに発走前の予想が ${d.pending}件あります（発走すると見られます）。</p>` : ''}
    </section>
    ${own ? `<section class="card mp-settings"><h2>設定</h2>
      <form id="f-profile">
        <label class="field"><span>名前（ログインにも使います）</span><input name="name" maxlength="20" value="${esc(u.name)}" required></label>
        <label class="field"><span>ひとこと</span><input name="bio" maxlength="60" value="${esc(u.bio || '')}" placeholder="例: 穴党です。ダートが好き"></label>
        <div class="field"><span>アイコンの色</span><div class="swatches">${PROFILE_COLORS.map((c) => `<button type="button" class="sw ${c === (u.color || '') ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="色 ${c}"></button>`).join('')}<button type="button" class="sw auto ${u.color ? '' : 'on'}" data-color="" aria-label="おまかせ">自動</button></div></div>
        <button class="btn primary">プロフィールを保存</button>
      </form>
      <div class="mp-sep"></div>
      <form id="f-pin">
        <h3>暗証番号の変更</h3>
        <div class="row2"><label class="field"><span>今の暗証番号</span><input name="pin" type="password" inputmode="numeric" maxlength="8" autocomplete="current-password" required></label>
        <label class="field"><span>新しい暗証番号（4〜8桁）</span><input name="newPin" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" required></label></div>
        <button class="btn">暗証番号を変える</button>
      </form>
      <div class="mp-sep"></div>
      <h3>画面の色（この端末だけ）</h3>
      <div class="seg" id="theme-seg">${[['auto', '自動'], ['light', 'ライト'], ['dark', 'ダーク']].map(([k, l]) => `<button class="${k === (localStorage.getItem(THEME_KEY) || 'auto') ? 'on' : ''}" data-theme="${k}">${l}</button>`).join('')}</div>
      <div class="mp-sep"></div>
      <button class="btn" id="mp-logout">ログアウト</button>
    </section>` : ''}`;

  $app.querySelectorAll('[data-period]').forEach((b) => { b.onclick = () => { state.mpPeriod = b.dataset.period; renderMember(id); }; });
  if (!own) return;
  const fp = document.getElementById('f-profile');
  let color2 = u.color || '';
  fp.querySelectorAll('[data-color]').forEach((b) => {
    b.onclick = () => { color2 = b.dataset.color; fp.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('on', x === b)); };
  });
  fp.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await withBusy(fp.querySelector('.btn.primary'), () => withPopup('保存しています…', () => api('/api/me', { method: 'PUT', body: { name: fp.name.value, bio: fp.bio.value, color: color2 } }), 'プロフィールを保存しました'));
      const renamed = r.user.name !== state.me.name;
      state.me = { ...state.me, ...r.user };
      state.info.user = state.me;
      cache.clear();
      if (renamed) toast(`次からは「${r.user.name}」でログインしてください`);
      if (seq === routeSeq) renderMember(id);
    } catch (e) { toast(e.message); }
  };
  const fpin = document.getElementById('f-pin');
  fpin.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await withBusy(fpin.querySelector('.btn'), () => withPopup('変更しています…', () => api('/api/me', { method: 'PUT', body: { pin: fpin.pin.value, newPin: fpin.newPin.value } }), '暗証番号を変えました'));
      fpin.reset();
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('#theme-seg [data-theme]').forEach((b) => {
    b.onclick = () => {
      try { localStorage.setItem(THEME_KEY, b.dataset.theme); } catch { /* 保存できなくても今は変える */ }
      applyTheme(b.dataset.theme);
      document.querySelectorAll('#theme-seg [data-theme]').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  document.getElementById('mp-logout').onclick = () => document.getElementById('logout').click();
}

// 得意・苦手（芝ダート・距離・競馬場・券種ごとの回収率）
function analysisCard(a, own) {
  if (!a) return '';
  const groups = [['surface', '芝・ダート'], ['dist', '距離'], ['venue', '競馬場'], ['type', '券種']].filter(([k]) => a[k]?.length);
  if (!groups.length) return '';
  const row = (x) => {
    const r = x.recovery ?? 0;
    const cls = r >= 100 ? 'good' : r >= 70 ? 'mid' : 'bad';
    return `<li><span class="an-key one">${esc(x.key)}</span><span class="an-bar ${cls}"><i style="width:${Math.min(100, r / 2)}%"></i><s></s></span><b class="an-val">${pct(x.recovery)}</b><small class="an-n">${x.races}R</small></li>`;
  };
  return `<section class="card analysis"><h2>${own ? 'あなた' : 'この人'}の得意・苦手</h2>
    ${a.best || a.worst ? `<div class="an-hl">${a.best ? `<div class="an-pill good"><small>得意</small><b>${esc(a.best.key)}</b><span>回収 ${pct(a.best.recovery)}</span></div>` : ''}${a.worst ? `<div class="an-pill bad"><small>苦手</small><b>${esc(a.worst.key)}</b><span>回収 ${pct(a.worst.recovery)}</span></div>` : ''}</div>` : ''}
    ${groups.map(([k, l]) => `<h3 class="an-h">${l}</h3><ul class="an-list">${a[k].slice(0, 6).map(row).join('')}</ul>`).join('')}
    <p class="hint">結果が確定した買い目の回収率です（バーの縦線が100%）。距離は 短距離〜1400m・マイル〜1800m・中距離〜2400m・長距離それ以上。得意・苦手は3レース以上あるものから選びます。</p>
  </section>`;
}

async function renderMembers() {
  setNav('members');
  const seq = routeSeq;
  const d = await load('/api/members');
  if (seq !== routeSeq) return;
  $app.innerHTML = `
    <div class="mem-grid">${d.members.map((m) => `<a class="card mem ${m.id === state.me.id ? 'me' : ''}" href="#/u/${m.id}">
      <span class="mem-av" style="background:${avatarColor(m)}">${esc(m.name.slice(0, 1))}</span>
      <span class="mem-main">
        <b><span class="one">${esc(m.name)}</span>${m.bot ? '<span class="badge ai">AI</span>' : ''}${titleBadges(m.titles, true)}${m.isAdmin ? '<span class="badge">管理者</span>' : ''}${m.id === state.me.id ? '<span class="you">あなた</span>' : ''}</b>
        <small class="one">${m.bio ? esc(m.bio) : `予想 ${m.predictions}件`}</small>
      </span>
      <span class="mem-val">${m.races ? `<b class="${m.profit > 0 ? 'plus' : m.profit < 0 ? 'minus' : ''}">${shortYen(m.profit)}</b><small>回収 ${pct(m.recovery)}</small>` : '<small>成績なし</small>'}</span>
    </a>`).join('')}</div>
    <p class="hint">名前をタップすると、その人の収支・予想の履歴が見られます。</p>`;
}

// ---------- 使い方（初心者向け） ----------
const HELP_BETS = [
  ['単勝', 'たんしょう', '1着の馬を当てる', '1頭', 1],
  ['複勝', 'ふくしょう', '3着以内に入る馬を当てる（出走7頭以下は2着以内）', '1頭', 1],
  ['枠連', 'わくれん', '1着・2着の馬の「枠番号」の組み合わせ（順番は問わない）', '2枠', 2],
  ['馬連', 'うまれん', '1着・2着の馬の組み合わせ（順番は問わない）', '2頭', 3],
  ['ワイド', 'ワイド', '3着以内に入る2頭の組み合わせ（順番は問わない）', '2頭', 2],
  ['馬単', 'うまたん', '1着→2着を順番どおりに当てる', '2頭', 4],
  ['3連複', 'さんれんぷく', '1〜3着の3頭の組み合わせ（順番は問わない）', '3頭', 4],
  ['3連単', 'さんれんたん', '1着→2着→3着を順番どおりに当てる', '3頭', 5],
];
const HELP_MARKS = [
  ['◎', '本命', 'いちばん勝つと思う馬。1頭だけ'],
  ['○', '対抗', '本命のライバル。1頭だけ'],
  ['▲', '単穴', '勝ってもおかしくない3番手。1頭だけ'],
  ['△', '連下', '2〜3着ならありそうな馬'],
  ['☆', '穴', '人気はないけど一発ありそうな馬'],
  ['✓', '注目', '気になる・押さえておきたい馬'],
];
const HELP_WORDS = [
  ['出馬表（しゅつばひょう）', '出走する馬の一覧。枠番・馬番・騎手・斤量などが載ります。'],
  ['枠番・馬番', '馬番は1頭ずつの番号、枠番は1〜8の色分けのグループ。木〜金曜に決まります（枠順確定）。'],
  ['特別登録・出走予定馬', '大きなレースは約2週間前に出走を希望する馬が登録されます。頭数が多いときは抽選や賞金順で除外されることも。'],
  ['オッズ・人気', 'オッズは100円が何円になるかの倍率（3.5倍なら350円）。オッズが低い順に1番人気、2番人気…'],
  ['斤量（きんりょう）', '馬が背負う重さ（騎手＋道具）。重いほど不利と言われます。'],
  ['芝・ダート', 'コースの種類。芝は芝生、ダートは砂。得意不得意が分かれます。'],
  ['重賞・G1', 'G1・G2・G3 は格の高いレース（G1が最高）。L はリステッド（重賞の次の格）。'],
  ['馬場状態', '良 → 稍重 → 重 → 不良 の順に、雨などで走りにくい状態。'],
  ['乗り替わり', '前のレースと騎手が替わること。この画面では「替」と出ます。'],
  ['近5走', 'その馬の最近5レースの成績。着順・コース・タイムなどで調子を見ます。'],
  ['払戻（はらいもどし）', '当たったときに戻ってくるお金。この画面では100円あたりの金額で出ます。'],
];

const helpMarksHtml = () => `
  <div class="hp-marks">${HELP_MARKS.map(([m, n, d]) => `<div class="hp-mark"><span class="mk hp-mk ${MARK_CLASS[m]}">${m}</span><b>${n}</b><small>${d}</small></div>`).join('')}</div>
  <p class="hint">印は自分のメモ兼、みんなへの意思表示です。「みんな」タブでは全員の印を点数にして（◎5点・○4点・▲3点…）集計します。</p>`;
const helpBetsHtml = () => `
  <div class="hp-bets">${HELP_BETS.map(([n, y, d, pick, lv]) => `<div class="hp-bet"><div class="hp-bet-h"><b>${n}</b><small>${y}</small><span class="hp-stars" aria-label="むずかしさ${lv}">${'★'.repeat(lv)}<s>${'★'.repeat(5 - lv)}</s></span></div><p>${d}</p><small class="muted">選ぶもの: ${pick}</small></div>`).join('')}</div>
  <p class="hint">★が多いほど当てるのが難しいぶん、当たったときの払戻が大きくなります。最初は<b>単勝・複勝・ワイド</b>がおすすめ。</p>`;
const helpWaysHtml = () => `
  <dl class="hp-dl">
    <dt>通常</dt><dd>1点ずつ選びます。例: 馬連 3-7 → 1点。</dd>
    <dt>ながし</dt><dd>「軸」の馬を決めて、相手を何頭か選びます。例: 馬連 軸3 → 相手 1,5,7 → 3点（3-1, 3-5, 3-7）。</dd>
    <dt>ボックス</dt><dd>選んだ馬の組み合わせを全部買います。例: 3連複 1,3,5,7 ボックス → 4点。</dd>
    <dt>フォーメーション</dt><dd>着順ごとに候補を選びます。例: 3連単 1着 3 / 2着 1,5 / 3着 1,5,7 → 4点。</dd>
  </dl>
  <p class="hint">金額は1点あたり100円単位。「合計 = 点数 × 金額」です。</p>`;

function renderHelp(want) {
  setNav('help');
  localStorage.setItem(HELP_TIP_KEY, '1');
  const reveal = state.info?.reveal || 'after-own';
  const revealText = reveal === 'always'
    ? 'いつでも、みんなの予想を見られます。'
    : reveal === 'after-start'
      ? '他の人の予想は、レースの発走時刻を過ぎると見られます。'
      : '他の人の予想は、自分の予想を保存すると見られるようになります（発走後は全員見られます）。カンニング防止です。';
  const sec = (id, title, body, open = false) => `<details class="card hp-sec" id="help-${id}" ${open ? 'open' : ''}><summary><span>${title}</span><span class="chev" aria-hidden="true"></span></summary><div class="hp-body">${body}</div></details>`;
  $app.innerHTML = `
    <div class="card hp-hero">
      <h1>使い方ガイド</h1>
      <p>仲間内で競馬の予想を見せ合うためのページです。<b>本当のお金は動きません。</b>馬券は「もし買ったら」の記録で、当たり・外れと収支を自動で計算します。</p>
      <ol class="hp-steps">
        <li><b>レースを選ぶ</b><small>トップの開催日・競馬場から</small></li>
        <li><b>印を付ける</b><small>◎○▲… を馬に付ける</small></li>
        <li><b>買い目を作って保存</b><small>券種・馬・金額を順に選ぶ</small></li>
        <li><b>結果を待つ</b><small>レース後に自動で判定</small></li>
      </ol>
    </div>
    ${sec('flow', '予想のしかた', `
      <p><b>1. レースを開く</b> トップの日付バーで開催日を選び、競馬場をタップすると12レースが出ます。G1などの重賞は上に大きく出ます。</p>
      <p><b>2. 出馬表で印を付ける</b> 馬の右の丸をタップするたびに ◎→○→▲→△→☆→✓→なし と変わります。馬の行をタップすると<b>近5走・騎手・映像へのリンク</b>が開きます。</p>
      <p><b>3. 買い目を作る</b> 「買い目を追加」から、券種 → 買い方 → 馬 → 金額 の順に選びます。点数と合計金額は自動で計算されます。</p>
      <p><b>4. 保存する</b> 画面の下に出る<b>「予想を保存」</b>のバーを押すまでは保存されません。発走時刻を過ぎると変更できなくなります。</p>
      <p><b>5. 結果</b> レースが終わると払戻を自動で取り込み、当たった買い目に「的中」が付きます。</p>`, true)}
    ${sec('marks', '印（しるし）の意味', helpMarksHtml())}
    ${sec('bets', '馬券の種類（券種）', helpBetsHtml())}
    ${sec('ways', '買い方（通常・ながし・ボックス・フォーメーション）', helpWaysHtml())}
    ${sec('share', 'みんなの予想・コメント', `
      <p>レースの「みんな」タブで、メンバーの印と買い目が見られます。${revealText}</p>
      <p>「コメント」タブはレースごとの掲示板です。自分のコメントは右のゴミ箱アイコンで消せます。</p>
      <p>名前やアイコンをタップすると、その人のページ（収支・予想の履歴）が開きます。</p>
      <p><span class="badge ai">AI</span> <b>AI予想</b>もメンバーの1人として参加します。枠順が決まったら<b>レースの前日</b>から、出馬表に「AI◎」のような印、「みんな」タブに印と買い目を出します（参考なので、自分の予想を保存する前でも見られます）。前日は予想オッズ、当日は本当のオッズで出し直し、発走が近づくほどこまめに更新します。オッズ・近5走（今回と同じ芝/ダート・近い距離・馬場状態を重視）・騎手の調子から機械的に決めます。重・不良などの道悪では、道悪で好走している馬を上げます。出馬表の「隠す」で印を消せます。</p>`)}
    ${sec('rank', 'ランキング・マイページの見方', `
      <dl class="hp-dl">
        <dt>収支</dt><dd>払戻の合計 − 購入額の合計。プラスなら勝ち。</dd>
        <dt>回収率</dt><dd>払戻 ÷ 購入額。100%を超えればプラス。</dd>
        <dt>的中率</dt><dd>買い目を入れたレースのうち、払戻があったレースの割合。</dd>
        <dt>◎勝率・◎複勝率</dt><dd>本命（◎）にした馬が1着・3着以内に来た割合。見る目の指標です。</dd>
      </dl>
      <p>マイページでは月ごとの収支グラフ、予想の履歴、名前・ひとこと・色・暗証番号・表示テーマ（ライト/ダーク）の変更ができます。</p>`)}
    ${sec('early', '枠順が決まる前のレース・この先の大レース', `
      <p>G1などの大きなレースは、約2週間前から<b>出走予定馬（特別登録馬）</b>が出ます。JRA公式の「特別レース登録馬」とnetkeibaから自動で取り込み、トップの<b>「この先の大レース」</b>に出します。</p>
      <p>枠順が決まる前でも印は付けられます。枠順が決まると、付けた印はそのまま馬番に引き継がれます。買い目は枠順確定後（木〜金曜）に作れます。</p>`)}
    ${sec('install', 'スマホのホーム画面に追加する', `
      <p><b>iPhone（Safari）</b> 下の共有ボタン <span class="hp-key">□↑</span> →「ホーム画面に追加」。</p>
      <p><b>Android（Chrome）</b> 右上の <span class="hp-key">⋮</span> →「ホーム画面に追加」または「アプリをインストール」。</p>
      <p class="hint">アプリのように全画面で開けます。ログインは端末に保存されるので、次からは入力不要です。</p>`)}
    ${sec('words', '競馬用語ミニ辞典', `<dl class="hp-dl">${HELP_WORDS.map(([w, d]) => `<dt>${w}</dt><dd>${d}</dd>`).join('')}</dl>`)}
    ${sec('faq', 'こまったとき', `
      <dl class="hp-dl">
        <dt>レースが出てこない</dt><dd>出馬表は開催の2日前（木曜）ごろに出ます。大きなレースは「この先の大レース」に先に出ます。取り込みは自動で、少し時間がかかることがあります。</dd>
        <dt>予想が保存されない</dt><dd>下の「予想を保存」を押したか確認してください。発走時刻を過ぎると保存できません。</dd>
        <dt>毎回ログインが必要になる</dt><dd>Google のページ（script.google.com の URL）で開くと、iPhone などではログインが保存されません。アプリ版（GitHub Pages の URL）で開いて「ホーム画面に追加」してください。LINE の中のブラウザで開いた場合も保存されないことがあるので、Safari や Chrome で開いてください。</dd>
        <dt>暗証番号を忘れた</dt><dd>管理者に相談してください。</dd>
        <dt>画面がおかしい</dt><dd>ページを再読み込みしてください。</dd>
      </dl>`)}
    ${state.me ? '' : '<p class="center"><a class="btn primary" href="#/login">ログイン画面へ</a></p>'}`;
  if (want) {
    const el = document.getElementById(`help-${want}`);
    if (el) { el.open = true; el.scrollIntoView({ block: 'start' }); }
  }
}

// ---------- 管理 ----------
function nextSaturday(today) {
  const d = new Date(`${today}T12:00:00+09:00`);
  const add = ((6 - d.getUTCDay() + 7) % 7) || 7;
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}

async function renderAdmin() {
  setNav('admin');
  if (!state.me.isAdmin) { $app.innerHTML = '<div class="card">管理者だけが使えます。</div>'; return; }
  const seq = routeSeq;
  const s = await api('/api/admin/status');
  if (seq !== routeSeq) return;
  $app.innerHTML = `
    <div class="card"><h2>手動で取得</h2>
      ${s.fetchEnabled ? '<p class="muted small">自動取得は有効です。通常は操作不要です。</p>' : '<div class="notice">自動取得は無効です（FETCH_ENABLED=0）。</div>'}
      <form id="f-list" class="row"><input type="date" name="date" value="${state.info.today}" style="width:auto"><button class="btn">この日のレース一覧を取得</button></form>
      <form id="f-race" class="row" style="margin-top:10px"><input name="raceId" placeholder="race_id（12桁）" style="width:180px" inputmode="numeric">
        <select name="kind" style="width:auto"><option value="all">出馬表+オッズ+近5走+結果</option><option value="shutuba">出馬表</option><option value="odds">オッズ</option><option value="result">結果</option><option value="past">近5走</option></select>
        <button class="btn">取得</button></form>
    </div>
    ${window.KB_API ? `<div class="card"><h2>netkeiba の確認（出走予定馬・予想オッズ）</h2>
      <p class="muted small">netkeiba から何が返ってきているかを調べます（保存はしません）。結果をコピーして送ってください。</p>
      <form id="f-probe" class="row"><input type="date" name="date" value="${nextSaturday(state.info.today)}" style="width:auto"><button class="btn">調べる</button></form>
      <div id="probe-out"></div></div>` : ''}
    <div class="card"><h2>次に取得する予定</h2>
      <div class="log">${s.pending.map((j) => `<div>${esc(j.kind)} ${esc(j.id || j.date)}</div>`).join('') || '<span class="muted">なし</span>'}</div></div>
    <div class="card"><h2>取得ログ</h2>
      <div class="log">${s.log.map((l) => `<div class="${l.level === 'error' ? 'error' : ''}">${fmtDateTime(l.at)} ${esc(l.message)}</div>`).join('') || '<span class="muted">まだありません</span>'}</div></div>
    <div class="card"><h2>メンバー</h2>
      <ul class="comments">${s.users.map((u) => `<li class="row"><b>${esc(u.name)}</b>${u.isAdmin ? '<span class="badge">管理者</span>' : ''}<span class="spacer"></span>
        <button class="btn small" data-reset="${u.id}" data-name="${esc(u.name)}">暗証番号を再設定</button></li>`).join('')}</ul></div>`;

  const run = async (body, btn) => {
    const seq = routeSeq;
    try {
      const r = await withBusy(btn, () => withPopup('netkeiba から取得しています…（数十秒かかることがあります）', () => api('/api/admin/fetch', { method: 'POST', body })));
      toast(`✓ ${r.message}`);
      if (seq === routeSeq) renderAdmin();
    } catch (e) { toast(e.message); }
  };
  const fp = document.getElementById('f-probe');
  if (fp) fp.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = fp.querySelector('button');
    try {
      const r = await withBusy(btn, () => withPopup('netkeiba を調べています…', () => api('/api/admin/probe', { method: 'POST', body: { date: fp.date.value } })));
      const out = document.getElementById('probe-out');
      out.innerHTML = `<pre class="probe">${esc(r.report)}</pre><button class="btn small" id="probe-copy">結果をコピー</button>`;
      document.getElementById('probe-copy').onclick = async () => {
        try { await navigator.clipboard.writeText(r.report); toast('✓ コピーしました'); }
        catch (e) { const range = document.createRange(); range.selectNodeContents(out.querySelector('pre')); getSelection().removeAllRanges(); getSelection().addRange(range); toast('選択しました。コピーしてください'); }
      };
    } catch (e) { toast(e.message); }
  };
  document.getElementById('f-list').onsubmit = (ev) => { ev.preventDefault(); run({ kind: 'list', date: ev.target.date.value }, ev.target.querySelector('button')); };
  document.getElementById('f-race').onsubmit = (ev) => { ev.preventDefault(); run({ kind: ev.target.kind.value, id: ev.target.raceId.value.trim() }, ev.target.querySelector('button')); };
  $app.querySelectorAll('[data-reset]').forEach((b) => {
    b.onclick = async () => {
      const pin = await askInput(`${b.dataset.name} さんの新しい暗証番号（4〜8桁）`, { inputmode: 'numeric' });
      if (!pin) return;
      try { await api(`/api/admin/users/${b.dataset.reset}/reset-pin`, { method: 'POST', body: { pin } }); toast('再設定しました'); } catch (e) { toast(e.message); }
    };
  });
}

// タブがヘッダーの下に張り付いているかどうか（張り付いたら端まで広げて、ヘッダーとつなげる）
(() => {
  let raf = 0;
  const check = () => {
    raf = 0;
    const tabs = document.getElementById('tabs');
    if (!tabs) return;
    const top = parseFloat(getComputedStyle(tabs).top) || 0;
    tabs.classList.toggle('stuck', tabs.getBoundingClientRect().top <= top + 0.5 && window.scrollY > 0);
  };
  window.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(check); }, { passive: true });
  window.addEventListener('hashchange', () => setTimeout(check, 50));
})();


// ---------- 自分の馬券を、馬券のような見た目で（レースを見ながら横にめくる） ----------
const PAY_LABEL_SHORT = { tansho: '単勝', fukusho: '複勝', wakuren: '枠連', umaren: '馬連', wide: 'ワイド', umatan: '馬単', sanrenpuku: '3連複', sanrentan: '3連単' };
function slipCols(t) {
  const def = BET_TYPES[t.type];
  const k = def.picks;
  if (t.mode === 'box') return { kind: 'ボックス', cols: [{ label: def.frame ? '枠' : '馬番', nums: t.cols[0] || [] }] };
  if (t.kind === 'nagashi') {
    const ax = t.axis || 1;
    const m = isMulti(t);
    return { kind: m ? 'ながしマルチ' : 'ながし', cols: [...t.cols.slice(0, ax).map((c, i) => ({ label: def.ordered && !m ? `${i + 1}着` : ax > 1 ? `軸${i + 1}` : '軸', nums: c })), { label: '相手', nums: t.cols.at(-1) || [] }] };
  }
  const single = t.cols.every((c) => c.length === 1);
  const lab = (i) => (k === 1 ? (def.frame ? '枠' : '馬番') : def.ordered ? `${i + 1}着` : `${i + 1}頭目`);
  return { kind: single ? '通常' : 'フォーメーション', cols: t.cols.slice(0, k).map((c, i) => ({ label: lab(i), nums: c })) };
}
// 横長の券面（場名・回日・レース番号 / 式別・方式 / 馬番 / 各組・組数・合計 / 右端の控え）
// 配置だけを本物の馬券に寄せたアプリ独自のデザイン（公式の名前・ロゴ・地紋・QR は使わない）
const ZEN = (n) => String(n).replace(/[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
const stars = (yenText, width = 8) => `${'★'.repeat(Math.max(0, width - yenText.length))}${yenText}`;
function slipHtml(t, i, n, race, settled) {
  const def = BET_TYPES[t.type];
  const entries = race.entries || [];
  const rankOf = (u) => race.result?.order?.find((o) => o.umaban === u)?.rank;
  const { kind, cols } = slipCols(t);
  const points = t.points || expandTicket(t).length;
  const d = new Date(`${race.date}T12:00:00+09:00`);
  const kai = Number(String(race.id).slice(6, 8)) || '';
  const nichi = Number(String(race.id).slice(8, 10)) || '';
  const num = (u) => {
    const r = def.frame ? null : rankOf(u);
    const e = def.frame ? null : entries.find((x) => x.umaban === u);
    return `<span class="tk-n ${r && r <= 3 ? `in r${r}` : ''}"><b>${String(u).padStart(2, '0')}</b>${e ? `<small class="one">${esc(e.name)}</small>` : ''}${r ? `<i>${r}着</i>` : ''}</span>`;
  };
  const amt = Number(t.amount).toLocaleString('ja-JP');
  const totalTxt = (t.amount * points).toLocaleString('ja-JP');
  let mark = '';
  if (settled) mark = t.ret > 0 ? `<div class="sl-stamp hit">的中<b>${yen(t.ret)}</b></div>` : '<div class="sl-stamp miss">はずれ</div>';
  const est = !settled && estimatePayout(t, entries);
  return `<article class="slip bt-${t.type} ${settled ? (t.ret > 0 ? 'is-hit' : 'is-miss') : ''}" aria-label="${i + 1}枚目 ${esc(t.label || ticketLabel(t))}">
    <div class="tk-face">
      <div class="tk-main">
        <div class="tk-r1">
          <span class="tk-place"><b>${esc(race.venue || '')}</b><small>${kai ? `${ZEN(kai)}回${ZEN(nichi)}日` : ''}</small></span>
          <span class="tk-race"><b>${race.raceNo}</b><small>レース</small></span>
          <span class="tk-date">${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）<em class="one">${esc(race.name || '')}</em></span>
        </div>
        <div class="tk-r2"><span class="tk-bt">${PAY_LABEL_SHORT[t.type]}</span><span class="tk-kind">${kind === '通常' ? '' : kind}</span></div>
        <div class="tk-cols">${cols.map((c) => `<div class="tk-col"><span class="tk-lab">${c.label}</span><span class="tk-nums">${c.nums.map(num).join('')}</span></div>`).join('')}</div>
        <div class="tk-money">
          <span><small>${points > 1 ? '各組' : '金額'}</small><b>${stars(`${amt}円`)}</b></span>
          ${points > 1 ? `<span><small>組数</small><b>${points}</b></span>` : ''}
          <span class="tk-total"><small>合計</small><b>${stars(`${totalTxt}円`)}</b></span>
        </div>
      </div>
      <div class="tk-stub" aria-hidden="true">
        <span class="tk-brand">予想ボード</span>
        <span class="tk-pat"></span>
        <span class="tk-no">No.${String(i + 1).padStart(2, '0')}/${String(n).padStart(2, '0')}</span>
        <span class="tk-memo">記録用・非公式</span>
      </div>
      ${mark}
    </div>
    ${est ? `<p class="sl-est">当たれば 約<b>${est.hitMin === est.hitMax ? yen(est.hitMin) : `${yen(est.hitMin)}〜${yen(est.hitMax)}`}</b></p>` : ''}
  </article>`;
}
const slipBtnHtml = (n) => (n ? `<button type="button" class="slip-open" id="slip-open"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M15 5v12" stroke-dasharray="2 2"/></svg>自分の馬券を見る<b>${n}枚</b></button>` : '');
// 「自分の馬券を見る」は押したときの最新の自分の予想を開く
function bindSlipBtn(data) {
  document.getElementById('slip-open')?.addEventListener('click', () => openSlips(data.race, data.predictions.find((p) => p.user?.id === state.me.id)));
}
// 保存したら、画面が持っている自分の予想（馬券ビュー・ボタンの枚数）も新しい買い目にそろえる
function syncMine(data, draft) {
  const race = data.race;
  const payouts = race.result?.confirmed ? race.result.payouts : null;
  const tickets = draft.tickets.map((t) => {
    const j = payouts ? judgeTicket(t, payouts) : { points: expandTicket(t).length, invest: expandTicket(t).length * t.amount, ret: 0 };
    return { ...t, ...j, label: ticketLabel(t) };
  });
  let mine = data.predictions.find((p) => p.user?.id === state.me.id);
  if (!mine) { mine = { key: `${race.id}:${state.me.id}`, user: state.me, reactions: {} }; data.predictions.push(mine); }
  Object.assign(mine, {
    marks: { ...draft.marks }, comment: draft.comment, confidence: draft.confidence || null, tickets, updatedAt: new Date().toISOString(),
    invest: tickets.reduce((a, t) => a + t.invest, 0), ret: tickets.reduce((a, t) => a + t.ret, 0), settled: !!payouts && tickets.length > 0,
  });
  const acts = document.querySelector('.race-head .hero-acts');
  if (acts) {
    document.getElementById('slip-open')?.remove();
    if (tickets.length) {
      const st = acts.querySelector('.status:not(.predraw)');
      const html = slipBtnHtml(tickets.length);
      if (st) st.insertAdjacentHTML('afterend', html); else acts.insertAdjacentHTML('afterbegin', html);
      bindSlipBtn(data);
    }
  }
}
let slipWake = null;
async function keepScreenOn(on) {
  try {
    if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') slipWake = await navigator.wakeLock.request('screen');
    else if (!on && slipWake) { await slipWake.release(); slipWake = null; }
  } catch (e) { /* 対応していない端末 */ }
}
function openSlips(race, mine) {
  // 券面用の角ばったフォント（馬券の画面を開いたときだけ読み込む）
  if (!document.getElementById('slip-font')) document.head.insertAdjacentHTML('beforeend', '<link id="slip-font" rel="stylesheet" href="https://fonts.googleapis.com/css2?family=BIZ+UDGothic:wght@400;700&display=swap">');
  const tickets = mine?.tickets || [];
  if (!tickets.length) return;
  const settled = !!mine.settled;
  const total = tickets.reduce((s, t) => s + t.amount * (t.points || expandTicket(t).length), 0);
  const d = document.createElement('div');
  d.className = 'slips';
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-modal', 'true');
  d.setAttribute('aria-label', '自分の馬券');
  d.innerHTML = `
    <div class="slips-top">
      <button class="icon-btn" data-x aria-label="閉じる">×</button>
      <div class="slips-sum"><b>自分の馬券 ${tickets.length}枚</b><span>購入 ${yen(total)}${settled ? `・払戻 <b class="${mine.ret > 0 ? 'plus' : ''}">${yen(mine.ret)}</b>` : ''}</span></div>
    </div>
    <div class="slips-track">${tickets.map((t, i) => slipHtml(t, i, tickets.length, race, settled)).join('')}</div>
    <div class="slips-dots">${tickets.length > 1 ? tickets.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('') : ''}</div>
    <p class="slips-note">${'wakeLock' in navigator ? 'この画面を開いている間は、画面が暗くなりません。' : ''}${tickets.length > 1 ? '横にめくると次の馬券。' : ''}</p>`;
  document.body.appendChild(d);
  document.body.classList.add('lock');
  const track = d.querySelector('.slips-track');
  const dots = [...d.querySelectorAll('.slips-dots i')];
  track.addEventListener('scroll', () => {
    const i = Math.round(track.scrollLeft / track.clientWidth);
    dots.forEach((x, j) => x.classList.toggle('on', j === i));
  }, { passive: true });
  const onVis = () => { if (document.visibilityState === 'visible' && d.isConnected) keepScreenOn(true); };
  document.addEventListener('visibilitychange', onVis);
  const close = () => {
    d.remove();
    document.body.classList.remove('lock');
    document.removeEventListener('visibilitychange', onVis);
    document.removeEventListener('keydown', onKey);
    if (poll) clearInterval(poll);
    keepScreenOn(false);
  };
  // 発走後、結果が出るまで1分ごとに見に行き、確定したらその場で「的中」のはんこを押す
  let poll = null;
  const post = race.postAt ? Date.parse(race.postAt) : null;
  if (!settled && post) {
    poll = setInterval(async () => {
      if (!d.isConnected) { clearInterval(poll); return; }
      if (Date.now() < post || document.visibilityState !== 'visible') return;
      try {
        const fresh = await api(`/api/races/${race.id}`);
        const me2 = fresh.predictions.find((p) => p.user.id === state.me.id);
        if (!fresh.race.result?.confirmed || !me2?.settled || !d.isConnected) return;
        clearInterval(poll);
        const at = Math.round(track.scrollLeft / track.clientWidth);
        track.innerHTML = me2.tickets.map((t, i) => slipHtml(t, i, me2.tickets.length, fresh.race, true)).join('');
        track.scrollLeft = track.clientWidth * at;
        d.querySelector('.slips-sum span').innerHTML = `購入 ${yen(total)}・払戻 <b class="${me2.ret > 0 ? 'plus' : ''}">${yen(me2.ret)}</b>`;
        toast(me2.ret > 0 ? `的中！ 払戻 ${yen(me2.ret)}` : '結果が出ました');
      } catch (e) { /* 次の回にまた見る */ }
    }, 60 * 1000);
  }
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  d.querySelector('[data-x]').onclick = close;
  keepScreenOn(true);
}