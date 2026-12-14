import { expandTicket, ticketLabel, BET_TYPES } from '/lib/bets.js';

const $app = document.getElementById('app');
const state = { me: null, info: null, venue: null };

// ---------- 共通 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const yen = (n) => (n == null ? '-' : `${Number(n).toLocaleString('ja-JP')}円`);
const pct = (n) => (n == null ? '-' : `${n}%`);
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const fmtDate = (d) => {
  const x = new Date(`${d}T12:00:00+09:00`);
  return `${x.getMonth() + 1}/${x.getDate()}(${WEEK[x.getDay()]})`;
};
const fmtDateTime = (iso) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const grade = (g) => (g ? `<span class="grade ${esc(g)}">${esc(g)}</span>` : '');

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2500);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/login')) { location.hash = '#/login'; throw new Error(data.error); }
  if (!res.ok) { const e = new Error(data.error || `エラー (${res.status})`); e.data = data; throw e; }
  return data;
}

function setNav(name) {
  document.getElementById('nav').hidden = !state.me;
  document.getElementById('nav-admin').hidden = !state.me?.isAdmin;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

document.getElementById('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  state.me = null;
  location.hash = '#/login';
};

// ---------- ルーター ----------
async function route() {
  const hash = location.hash.slice(1) || '/';
  const parts = hash.split('/').filter(Boolean);
  try {
    if (!state.info) {
      state.info = await api('/api/me');
      state.me = state.info.user;
    }
    if (!state.me && parts[0] !== 'login') { location.hash = '#/login'; return; }
    if (parts[0] === 'login') return renderLogin();
    if (parts[0] === 'r') return renderRace(parts[1], parts[2]);
    if (parts[0] === 'rank') return renderRanking(parts[1]);
    if (parts[0] === 'admin') return renderAdmin();
    return renderHome(parts[0] === 'd' ? parts[1] : null);
  } catch (e) {
    if (e.message) $app.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });
route();

// ---------- ログイン ----------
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
  </form>`;
  document.getElementById('login').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    try {
      const r = await api('/api/login', { method: 'POST', body: Object.fromEntries(f) });
      state.me = r.user;
      state.info.user = r.user;
      location.hash = '#/';
    } catch (e) {
      document.getElementById('err').textContent = e.message;
    }
  };
}

// ---------- 開催日・レース一覧 ----------
async function renderHome(date) {
  setNav('home');
  const { dates } = await api('/api/dates');
  const today = state.info.today;
  if (!date) {
    date = dates.find((d) => d.date >= today)?.date || dates.at(-1)?.date || today;
  }
  const { races } = await api(`/api/races?date=${date}`);
  const venues = [...new Set(races.map((r) => r.venue))];

  const dateChips = dates.slice(-30).map((d) => `<a class="chip ${d.date === date ? 'on' : ''} ${d.date === today ? 'today' : ''}" href="#/d/${d.date}">${fmtDate(d.date)}</a>`).join('');
  $app.innerHTML = `
    <div class="chips" id="dates">${dateChips || '<span class="muted small">まだレース情報がありません</span>'}</div>
    ${races.length ? '' : `<div class="card muted">${fmtDate(date)} のレースはまだ取得されていません。出馬表は通常、開催の2日前（木曜）ごろに出ます。${state.me.isAdmin ? '<br><a href="#/admin">管理画面</a>から手動で取得もできます。' : ''}</div>`}
    ${venues.map((v) => `
      <section class="card venue">
        <h2>${esc(v)} <span class="muted small">${fmtDate(date)}</span></h2>
        <div class="races">
          ${races.filter((r) => r.venue === v).map(raceItem).join('')}
        </div>
      </section>`).join('')}`;
  document.querySelector('#dates .on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

function raceItem(r) {
  const badges = [];
  if (r.mine) badges.push('<span class="badge mine">予想済</span>');
  if (r.predictionCount) badges.push(`<span class="badge">${r.predictionCount}人</span>`);
  if (r.hasResult) badges.push('<span class="badge done">確定</span>');
  return `<a class="race-item" href="#/r/${r.id}">
    <div class="race-no">${r.raceNo}R</div>
    <div style="min-width:0">
      <div class="race-name">${grade(r.grade)}${esc(r.name)}</div>
      <div class="race-meta">${esc(r.startTime || '')} ${esc(r.course || '')}${r.headcount ? ` ${r.headcount}頭` : ''}${r.winner ? ` ／ 1着 ${esc(r.winner)}` : ''}</div>
    </div>
    <div class="badges">${badges.join('')}</div>
  </a>`;
}

// ---------- レース詳細 ----------
const MARK_ORDER = ['◎', '○', '▲', '△', '☆', '✓'];

async function renderRace(id, tab) {
  setNav('home');
  const data = await api(`/api/races/${id}`);
  const { race, started } = data;
  const mine = data.predictions.find((p) => p.user.id === state.me.id);
  const draft = {
    marks: { ...(mine?.marks || {}) },
    tickets: (mine?.tickets || []).map(({ type, mode, cols, amount }) => ({ type, mode, cols, amount })),
    comment: mine?.comment || '',
  };
  const locked = started && !state.me.isAdmin;
  tab ||= race.result?.confirmed ? 'result' : 'card';

  const entries = race.entries || [];
  const status = race.result?.confirmed
    ? '<span class="status closed">確定</span>'
    : started ? '<span class="status closed">発走済み・結果待ち</span>'
      : race.postAt ? `<span class="status">締切 ${fmtDateTime(race.postAt)}（発走時刻）</span>` : '';

  $app.innerHTML = `
    <div class="card race-head">
      <div class="row"><a href="#/d/${race.date}" class="muted small">← ${fmtDate(race.date)} ${esc(race.venue)}</a><span class="spacer"></span>
        <a class="muted small" href="${esc(race.sourceUrl)}" target="_blank" rel="noopener">元のページ ↗</a></div>
      <h1>${esc(race.venue)}${race.raceNo}R ${grade(race.grade)}${esc(race.name)}</h1>
      <div class="sub">${[race.startTime && `${race.startTime}発走`, race.course, race.headcount && `${race.headcount}頭`, race.weather && `天候:${race.weather}`, race.baba && `馬場:${race.baba}`].filter(Boolean).map(esc).join(' ／ ')}</div>
      ${race.conditions ? `<div class="sub small">${esc(race.conditions)}</div>` : ''}
      ${status}
      ${race.oddsUpdatedAt ? `<div class="muted small">オッズ更新 ${fmtDateTime(race.oddsUpdatedAt)}</div>` : ''}
    </div>
    <div class="tabs" id="tabs">
      <button data-tab="card">出馬表・予想</button>
      <button data-tab="all">みんなの予想 (${data.predictions.length + data.hiddenCount})</button>
      ${race.result?.order?.length ? '<button data-tab="result">結果</button>' : ''}
      <button data-tab="talk">コメント (${data.comments.length})</button>
    </div>
    <div id="pane"></div>`;

  const panes = {
    card: () => paneCard(data, draft, locked),
    all: () => paneAll(data),
    result: () => paneResult(data),
    talk: () => paneTalk(data),
  };
  const show = (t) => {
    if (!panes[t]) t = 'card';
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    panes[t]();
    history.replaceState(null, '', `#/r/${id}/${t}`);
  };
  document.getElementById('tabs').onclick = (ev) => { if (ev.target.dataset.tab) show(ev.target.dataset.tab); };
  show(tab);

  if (!entries.length && tab === 'card') {
    document.getElementById('pane').insertAdjacentHTML('afterbegin', '<div class="notice">出馬表がまだ取得されていません。出走馬が決まると自動で表示されます。</div>');
  }
}

function summaryMarks(s) {
  if (!s) return '';
  return MARK_ORDER.filter((m) => s[m]).map((m) => `${m}${s[m]}`).join(' ');
}

function paneCard(data, draft, locked) {
  const { race, markSummary } = data;
  const entries = race.entries || [];
  const pane = document.getElementById('pane');
  const uniq = state.info.uniqueMarks;

  const rows = entries.map((e) => `
    <tr class="${e.scratched ? 'scratched' : ''} ${e.ninki === 1 ? 'pop1' : ''}">
      <td><span class="waku w${e.waku}">${e.waku ?? ''}</span></td>
      <td class="num" style="font-weight:700">${e.umaban}</td>
      <td><div class="horse">${esc(e.name)}</div><div class="jockey">${esc(e.sexAge)} ${e.weight ?? ''} ${esc(e.jockey)}<span class="hide-sm"> ／ ${esc(e.trainer)}</span></div></td>
      <td class="hide-sm small">${esc(e.bodyWeight || '')}</td>
      <td class="num odds" style="text-align:right">${e.odds ?? '-'}<div class="small muted">${e.ninki ? `${e.ninki}人気` : ''}</div></td>
      <td class="summary-marks">${summaryMarks(markSummary[e.umaban])}</td>
      <td><button class="mark-btn ${draft.marks[e.umaban] ? 'set' : ''}" data-umaban="${e.umaban}" ${locked || e.scratched ? 'disabled' : ''}>${draft.marks[e.umaban] || ''}</button></td>
    </tr>`).join('');

  pane.innerHTML = `
    ${entries.length ? `<div class="card table-scroll">
      <table class="list">
        <thead><tr><th>枠</th><th>番</th><th>馬名・騎手</th><th class="hide-sm">馬体重</th><th style="text-align:right">単勝</th><th>みんな</th><th>印</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="muted small" style="margin:8px 0 0">「印」をタップすると ◎→○→▲→△→☆→✓→なし の順に変わります（◎○▲は1頭ずつ）。</p>
    </div>` : ''}
    <div class="card">
      <h2>買い目</h2>
      <ul class="ticket-list" id="tickets"></ul>
      ${locked ? '' : '<div id="builder"></div>'}
      <label class="field"><span>見解・コメント</span><textarea id="comment" maxlength="1000" ${locked ? 'disabled' : ''} placeholder="狙い、展開予想など">${esc(draft.comment)}</textarea></label>
      ${locked ? '<p class="muted small">発走時刻を過ぎたので変更できません。</p>' : '<div class="row"><span class="total" id="grand"></span><span class="spacer"></span><button class="btn primary" id="save">予想を保存</button></div>'}
    </div>`;

  pane.querySelectorAll('.mark-btn').forEach((b) => {
    b.onclick = () => {
      const n = b.dataset.umaban;
      const cur = draft.marks[n];
      let i = MARK_ORDER.indexOf(cur);
      // 次の印へ（◎○▲が他の馬で使われていたら飛ばす）
      for (;;) {
        i++;
        const next = MARK_ORDER[i];
        if (!next) { delete draft.marks[n]; break; }
        const usedElsewhere = uniq.includes(next) && Object.entries(draft.marks).some(([k, m]) => m === next && k !== n);
        if (!usedElsewhere) { draft.marks[n] = next; break; }
      }
      b.textContent = draft.marks[n] || '';
      b.classList.toggle('set', !!draft.marks[n]);
      renderBuilder();
    };
  });

  const renderTickets = () => {
    const ul = document.getElementById('tickets');
    ul.innerHTML = draft.tickets.length ? draft.tickets.map((t, i) => {
      const pts = expandTicket(t).length;
      return `<li><span>${esc(ticketLabel(t))}</span><span class="spacer"></span><span class="num small">${pts}点×${t.amount}円</span>
        ${locked ? '' : `<button class="btn small" data-del="${i}">削除</button>`}</li>`;
    }).join('') : '<li class="muted small">まだ買い目がありません</li>';
    ul.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => { draft.tickets.splice(Number(b.dataset.del), 1); renderTickets(); }; });
    const total = draft.tickets.reduce((s, t) => s + expandTicket(t).length * t.amount, 0);
    const g = document.getElementById('grand');
    if (g) g.textContent = `合計 ${yen(total)}`;
  };

  // 買い目を組み立てる
  const b = { type: 'umaren', mode: 'form', cols: [[], [], []], amount: 100 };
  function renderBuilder() {
    const el = document.getElementById('builder');
    if (!el) return;
    const def = BET_TYPES[b.type];
    const isFrame = !!def.frame;
    const numbers = isFrame
      ? [...new Set(entries.map((e) => e.waku))].filter(Boolean).sort((x, y) => x - y)
      : entries.filter((e) => !e.scratched).map((e) => e.umaban);
    const markOf = (n) => (isFrame ? '' : draft.marks[n] || '');
    const colCount = b.mode === 'box' || def.picks === 1 ? 1 : def.picks;
    const colNames = b.mode === 'box' ? ['ボックス'] : def.picks === 1 ? ['馬番'] : def.ordered ? ['1着', '2着', '3着'] : ['1頭目', '2頭目', '3頭目'];
    const t = { type: b.type, mode: def.picks === 1 ? 'form' : b.mode, cols: b.cols.slice(0, colCount), amount: b.amount };
    const pts = expandTicket(t).length;

    el.innerHTML = `<div class="builder">
      <div class="segment" id="b-type">${Object.entries(BET_TYPES).map(([k, d]) => `<button data-v="${k}" class="${k === b.type ? 'on' : ''}">${d.label}</button>`).join('')}</div>
      ${def.picks > 1 ? `<div style="margin-top:8px" class="segment" id="b-mode">
        <button data-v="form" class="${b.mode === 'form' ? 'on' : ''}">通常・流し・フォーメーション</button>
        <button data-v="box" class="${b.mode === 'box' ? 'on' : ''}">ボックス</button></div>` : ''}
      ${Array.from({ length: colCount }, (_, ci) => `
        <div class="col-label">${colNames[ci]}${isFrame ? '（枠番）' : ''}
          ${!isFrame && Object.keys(draft.marks).length ? `<button class="btn small" data-fill="${ci}">印の馬</button>` : ''}
          <button class="btn small" data-clear="${ci}">クリア</button></div>
        <div class="nums" data-col="${ci}">${numbers.map((n) => `<button data-n="${n}" class="${b.cols[ci].includes(n) ? 'on' : ''}">${n}${markOf(n) ? `<small>${markOf(n)}</small>` : ''}</button>`).join('')}</div>`).join('')}
      <div class="row" style="margin-top:10px">
        <label class="row small">1点 <input type="number" id="b-amount" min="100" step="100" value="${b.amount}" style="width:100px"> 円</label>
        <span class="spacer"></span>
        <span class="num">${pts}点 ${yen(pts * b.amount)}</span>
        <button class="btn primary small" id="b-add" ${pts ? '' : 'disabled'}>追加</button>
      </div></div>`;

    el.querySelector('#b-type').onclick = (ev) => { const v = ev.target.dataset.v; if (v) { b.type = v; b.cols = [[], [], []]; renderBuilder(); } };
    el.querySelector('#b-mode')?.addEventListener('click', (ev) => { const v = ev.target.dataset.v; if (v) { b.mode = v; renderBuilder(); } });
    el.querySelectorAll('.nums').forEach((box) => {
      box.onclick = (ev) => {
        const btn = ev.target.closest('button');
        if (!btn) return;
        const ci = Number(box.dataset.col);
        const n = Number(btn.dataset.n);
        const col = b.cols[ci];
        const i = col.indexOf(n);
        if (i >= 0) col.splice(i, 1); else col.push(n);
        col.sort((x, y) => x - y);
        renderBuilder();
      };
    });
    el.querySelectorAll('[data-fill]').forEach((x) => {
      x.onclick = () => {
        b.cols[Number(x.dataset.fill)] = Object.keys(draft.marks).map(Number).filter((n) => numbers.includes(n)).sort((p, q) => p - q);
        renderBuilder();
      };
    });
    el.querySelectorAll('[data-clear]').forEach((x) => { x.onclick = () => { b.cols[Number(x.dataset.clear)] = []; renderBuilder(); }; });
    el.querySelector('#b-amount').onchange = (ev) => { b.amount = Math.max(100, Math.round(Number(ev.target.value) / 100) * 100 || 100); renderBuilder(); };
    el.querySelector('#b-add').onclick = () => {
      draft.tickets.push({ ...t, cols: t.cols.map((c) => [...c]) });
      b.cols = [[], [], []];
      renderBuilder();
      renderTickets();
    };
  }

  renderTickets();
  renderBuilder();
  const save = document.getElementById('save');
  if (save) {
    save.onclick = async () => {
      draft.comment = document.getElementById('comment').value;
      save.disabled = true;
      try {
        await api(`/api/races/${race.id}/prediction`, { method: 'PUT', body: draft });
        toast('予想を保存しました');
        renderRace(race.id, 'all');
      } catch (e) {
        toast(e.message);
      } finally {
        save.disabled = false;
      }
    };
  }
}

function paneAll(data) {
  const { race } = data;
  const nameOf = (n) => race.entries?.find((e) => e.umaban === Number(n))?.name || '';
  const rankOf = (n) => race.result?.order?.find((o) => o.umaban === Number(n))?.rank;
  const pane = document.getElementById('pane');
  const preds = [...data.predictions].sort((a, b) => (b.ret ?? 0) - (a.ret ?? 0));
  pane.innerHTML = `<div class="card">
    ${data.hiddenCount ? `<div class="notice">ほかに ${data.hiddenCount} 人が予想しています。あなたが予想を保存するか、発走時刻になると見られます。</div>` : ''}
    ${preds.length ? preds.map((p) => {
      const marks = Object.entries(p.marks || {}).sort((a, b) => MARK_ORDER.indexOf(a[1]) - MARK_ORDER.indexOf(b[1]));
      const profit = p.settled ? p.ret - p.invest : null;
      return `<div class="pred">
        <div class="pred-head"><span class="pred-name">${esc(p.user?.name)}</span>
          ${p.settled && p.tickets.length ? `<span class="num ${profit > 0 ? 'plus' : 'minus'}">${profit > 0 ? '+' : ''}${yen(profit)}</span><span class="muted small">（払戻 ${yen(p.ret)} / ${yen(p.invest)}）</span>` : p.tickets.length ? `<span class="muted small">${yen(p.invest)}</span>` : ''}
          <span class="spacer"></span><span class="muted small">${fmtDateTime(p.updatedAt)}</span></div>
        <div class="pred-marks">${marks.map(([n, m]) => `<span>${m} ${n} ${esc(nameOf(n))}${rankOf(n) ? ` <b>(${rankOf(n)}着)</b>` : ''}</span>`).join('')}</div>
        ${p.tickets.length ? `<ul class="ticket-list">${p.tickets.map((t) => `<li class="${t.ret > 0 ? 'hit' : ''}"><span>${esc(t.label)}</span><span class="spacer"></span>
          <span class="num small">${t.points}点×${t.amount}円${t.ret > 0 ? ` → <b>${yen(t.ret)}</b>` : ''}</span></li>`).join('')}</ul>` : ''}
        ${p.comment ? `<div class="comment-text">${esc(p.comment)}</div>` : ''}
      </div>`;
    }).join('') : '<p class="muted">まだ見られる予想がありません。</p>'}
  </div>`;
}

const PAY_LABEL = { tansho: '単勝', fukusho: '複勝', wakuren: '枠連', umaren: '馬連', wide: 'ワイド', umatan: '馬単', sanrenpuku: '3連複', sanrentan: '3連単' };

function paneResult(data) {
  const r = data.race.result;
  const pane = document.getElementById('pane');
  const ordered = (t) => t === 'umatan' || t === 'sanrentan';
  pane.innerHTML = `
    <div class="card table-scroll"><h2>着順</h2>
      <table class="list"><thead><tr><th>着</th><th>番</th><th>馬名</th><th class="hide-sm">騎手</th><th>タイム</th><th class="hide-sm">着差</th><th>人気</th><th style="text-align:right">単勝</th></tr></thead>
      <tbody>${r.order.map((o) => `<tr><td><b>${esc(o.rankText || o.rank)}</b></td><td class="num">${o.umaban}</td><td class="horse">${esc(o.name)}</td>
        <td class="hide-sm small">${esc(o.jockey || '')}</td><td class="num small">${esc(o.time || '')}</td><td class="hide-sm small">${esc(o.margin || '')}</td>
        <td class="num">${o.ninki ?? ''}</td><td class="num" style="text-align:right">${o.odds ?? ''}</td></tr>`).join('')}</tbody></table>
    </div>
    ${Object.keys(r.payouts || {}).length ? `<div class="card"><h2>払戻</h2>
      <table class="list"><tbody>${Object.entries(r.payouts).map(([t, list]) => list.map((p, i) => `<tr>
        <td>${i === 0 ? PAY_LABEL[t] : ''}</td><td class="num">${p.combo.join(ordered(t) ? '→' : '-')}</td>
        <td class="num" style="text-align:right">${yen(p.pay)}</td><td class="muted small">${p.ninki ? `${p.ninki}人気` : ''}</td></tr>`).join('')).join('')}</tbody></table>
    </div>` : '<div class="notice">払戻はまだ確定していません。</div>'}`;
}

function paneTalk(data) {
  const pane = document.getElementById('pane');
  pane.innerHTML = `<div class="card">
    <ul class="comments">${data.comments.map((c) => `<li><div class="row"><span class="who">${esc(c.user?.name)}</span>
      <span class="muted small">${fmtDateTime(c.createdAt)}</span><span class="spacer"></span>
      ${c.userId === state.me.id || state.me.isAdmin ? `<button class="btn small" data-del="${c.id}">削除</button>` : ''}</div>
      <div style="white-space:pre-wrap">${esc(c.text)}</div></li>`).join('') || '<li class="muted small">まだコメントがありません</li>'}</ul>
    <form id="cform"><textarea name="text" maxlength="500" placeholder="パドック・返し馬の気配、レースの感想など" required></textarea>
      <div class="row" style="margin-top:8px"><span class="spacer"></span><button class="btn primary">投稿</button></div></form>
  </div>`;
  document.getElementById('cform').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api(`/api/races/${data.race.id}/comments`, { method: 'POST', body: { text: ev.target.text.value } });
      renderRace(data.race.id, 'talk');
    } catch (e) { toast(e.message); }
  };
  pane.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('このコメントを削除しますか？')) return;
      await api(`/api/comments/${b.dataset.del}`, { method: 'DELETE' });
      renderRace(data.race.id, 'talk');
    };
  });
}

// ---------- ランキング ----------
async function renderRanking(period = 'all') {
  setNav('rank');
  const today = state.info.today;
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const { rows } = await api(`/api/ranking?period=${encodeURIComponent(period)}`);
  const opts = [['all', '通算'], [year, `${year}年`], [month, `${Number(month.slice(5))}月`]];
  $app.innerHTML = `
    <div class="chips">${opts.map(([v, l]) => `<a class="chip ${v === period ? 'on' : ''}" href="#/rank/${v}">${l}</a>`).join('')}</div>
    <div class="card table-scroll"><h2>回収率ランキング</h2>
      ${rows.length ? `<table class="list rank-table"><thead><tr><th></th><th>名前</th><th style="text-align:right">回収率</th><th style="text-align:right">収支</th>
        <th style="text-align:right">的中率</th><th style="text-align:right" class="hide-sm">◎勝率</th><th style="text-align:right" class="hide-sm">◎複勝率</th><th style="text-align:right">R数</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b>${r.bestRace ? `<div class="muted small">最高 ${yen(r.bestPay)}（<a href="#/r/${r.bestRace.id}">${esc(r.bestRace.venue)}${r.bestRace.raceNo}R</a>）</div>` : ''}</td>
        <td class="num" style="text-align:right"><b>${pct(r.recovery)}</b></td>
        <td class="num ${r.profit > 0 ? 'plus' : 'minus'}" style="text-align:right">${r.profit > 0 ? '+' : ''}${yen(r.profit)}</td>
        <td class="num" style="text-align:right">${pct(r.hitRate)}</td>
        <td class="num hide-sm" style="text-align:right">${pct(r.honmeiWinRate)}</td>
        <td class="num hide-sm" style="text-align:right">${pct(r.honmeiTop3Rate)}</td>
        <td class="num" style="text-align:right">${r.races}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">結果が確定したレースの予想がまだありません。</p>'}
      <p class="muted small">回収率 = 払戻 ÷ 購入額。的中率は買い目を入れたレースのうち払戻があった割合。◎勝率・◎複勝率は◎の馬が1着・3着以内だった割合です。</p>
    </div>`;
}

// ---------- 管理 ----------
async function renderAdmin() {
  setNav('admin');
  if (!state.me.isAdmin) { $app.innerHTML = '<div class="card">管理者だけが使えます。</div>'; return; }
  const s = await api('/api/admin/status');
  $app.innerHTML = `
    <div class="card"><h2>手動で取得</h2>
      ${s.fetchEnabled ? '<p class="muted small">自動取得は有効です。通常は操作不要です。</p>' : '<div class="notice">自動取得は無効です（FETCH_ENABLED=0）。</div>'}
      <form id="f-list" class="row"><input type="date" name="date" value="${state.info.today}" style="width:auto"><button class="btn">この日のレース一覧を取得</button></form>
      <form id="f-race" class="row" style="margin-top:10px"><input name="raceId" placeholder="race_id（12桁）" style="width:180px" inputmode="numeric">
        <select name="kind" style="width:auto"><option value="all">出馬表+オッズ+結果</option><option value="shutuba">出馬表</option><option value="odds">オッズ</option><option value="result">結果</option></select>
        <button class="btn">取得</button></form>
    </div>
    <div class="card"><h2>次に取得する予定</h2>
      <div class="log">${s.pending.map((j) => `<div>${esc(j.kind)} ${esc(j.id || j.date)}</div>`).join('') || '<span class="muted">なし</span>'}</div></div>
    <div class="card"><h2>取得ログ</h2>
      <div class="log">${s.log.map((l) => `<div class="${l.level === 'error' ? 'error' : ''}">${fmtDateTime(l.at)} ${esc(l.message)}</div>`).join('') || '<span class="muted">まだありません</span>'}</div></div>
    <div class="card"><h2>メンバー</h2>
      <ul class="comments">${s.users.map((u) => `<li class="row"><b>${esc(u.name)}</b>${u.isAdmin ? '<span class="badge">管理者</span>' : ''}<span class="spacer"></span>
        <button class="btn small" data-reset="${u.id}" data-name="${esc(u.name)}">暗証番号を再設定</button></li>`).join('')}</ul></div>`;

  const run = async (body) => {
    try { toast((await api('/api/admin/fetch', { method: 'POST', body })).message); renderAdmin(); } catch (e) { toast(e.message); }
  };
  document.getElementById('f-list').onsubmit = (ev) => { ev.preventDefault(); run({ kind: 'list', date: ev.target.date.value }); };
  document.getElementById('f-race').onsubmit = (ev) => { ev.preventDefault(); run({ kind: ev.target.kind.value, id: ev.target.raceId.value.trim() }); };
  $app.querySelectorAll('[data-reset]').forEach((b) => {
    b.onclick = async () => {
      const pin = prompt(`${b.dataset.name} さんの新しい暗証番号（4〜8桁）`);
      if (!pin) return;
      try { await api(`/api/admin/users/${b.dataset.reset}/reset-pin`, { method: 'POST', body: { pin } }); toast('再設定しました'); } catch (e) { toast(e.message); }
    };
  });
}
