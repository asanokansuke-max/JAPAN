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

async function renderHome(date) {
  setNav('home');
  const { dates } = await api('/api/dates');
  const today = state.info.today;
  if (!date) {
    date = dates.find((d) => d.date >= today)?.date || dates.at(-1)?.date || today;
  }
  const { races } = await api(`/api/races?date=${date}`);
  const venues = [...new Set(races.map((r) => r.venue))];
  const graded = races.filter((r) => gradeRank(r.grade) <= 3).sort((a, b) => gradeRank(a.grade) - gradeRank(b.grade) || a.raceNo - b.raceNo);

  const dateChips = dates.slice(-30).map((d) => `<a class="chip ${d.date === date ? 'on' : ''} ${d.date === today ? 'today' : ''}" href="#/d/${d.date}">${fmtDate(d.date)}${d.top ? ` <span class="grade ${esc(d.top.grade)}">${esc(d.top.grade)}</span>` : ''}</a>`).join('');
  $app.innerHTML = `
    <div class="chips" id="dates">${dateChips || '<span class="muted small">まだレース情報がありません</span>'}</div>
    ${races.length ? '' : `<div class="card muted">${fmtDate(date)} のレースはまだ取得されていません。出馬表は通常、開催の2日前（木曜）ごろに出ます。${state.me.isAdmin ? '<br><a href="#/admin">管理画面</a>から手動で取得もできます。' : ''}</div>`}
    ${graded.length ? `<div class="features">${graded.map(featureCard).join('')}</div>` : ''}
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
  document.querySelector('#dates .on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  $app.querySelectorAll('details.venue').forEach((d) => {
    d.addEventListener('toggle', () => { if (d.open) openVenues.add(d.dataset.key); else openVenues.delete(d.dataset.key); rememberVenues(); });
  });
}

function featureCard(r) {
  const foot = r.hasResult
    ? `<span>1着 <b>${esc(r.winner || '')}</b></span>${r.topPay ? `<span class="f-pay">3連単 ${payHtml(r.topPay)}</span>` : ''}`
    : `<span class="f-count">${r.postAt ? countdown(r.postAt) : ''}</span>${r.favorite ? `<span>1番人気 <b>${esc(r.favorite)}</b></span>` : ''}`;
  return `<a class="feature g-${esc(r.grade)}" href="#/r/${r.id}">
    <div class="f-top"><span class="f-grade">${esc(r.grade)}</span><span>${esc(r.venue)}${r.raceNo}R ・ ${esc(r.startTime || '')}発走 ・ ${esc(r.course || '')}${r.headcount ? ` ${r.headcount}頭` : ''}</span></div>
    <div class="f-name">${esc(r.name)}</div>
    <div class="f-foot">${foot}</div>
    <div class="f-cta"><span>${r.predictionCount ? `${r.predictionCount}人が予想中` : 'まだ誰も予想していません'}</span>
      <span class="f-btn">${r.hasResult ? '結果を見る' : r.mine ? '予想を見直す' : '予想する'} →</span></div>
  </a>`;
}

function raceItem(r) {
  const badges = [];
  if (r.mine) badges.push('<span class="badge mine">予想済</span>');
  if (r.predictionCount) badges.push(`<span class="badge">${r.predictionCount}人</span>`);
  if (r.hasResult && r.topPay) badges.push(`<span class="badge pay-badge ${payTier(r.topPay)}">${yen(r.topPay)}</span>`);
  else if (r.hasResult) badges.push('<span class="badge done">確定</span>');
  return `<a class="race-item ${gradeRank(r.grade) <= 3 ? `ri-${esc(r.grade)}` : ''}" href="#/r/${r.id}">
    <div class="race-no">${r.raceNo}R</div>
    <div>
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
      : race.postAt ? `<span class="status">${countdown(race.postAt)}（${fmtDateTime(race.postAt)}締切）</span>` : '';

  $app.innerHTML = `
    <div class="card race-head hero ${gradeRank(race.grade) <= 3 ? `hero-${esc(race.grade)}` : ''}">
      <div class="row"><a href="#/d/${race.date}" class="back">← ${fmtDate(race.date)} ${esc(race.venue)}</a><span class="spacer"></span>
        <a class="back" href="${esc(race.sourceUrl)}" target="_blank" rel="noopener">元のページ ↗</a></div>
      ${race.grade ? `<span class="hero-grade">${esc(race.grade)}</span>` : ''}<h1><small>${esc(race.venue)}${race.raceNo}R</small>${esc(race.name)}</h1>
      <div class="sub">${[race.startTime && `${race.startTime}発走`, race.course, race.headcount && `${race.headcount}頭`, race.weather && `天候:${race.weather}`, race.baba && `馬場:${race.baba}`].filter(Boolean).map(esc).join(' ／ ')}</div>
      ${race.conditions ? `<div class="sub small">${esc(race.conditions)}</div>` : ''}
      ${status}
      ${race.oddsUpdatedAt ? `<div class="muted small">オッズ更新 ${fmtDateTime(race.oddsUpdatedAt)}</div>` : ''}
    </div>
    <div class="tabs" id="tabs" style="--n:${race.result?.order?.length ? 4 : 3}">
      <button data-tab="card">出馬表</button>
      <button data-tab="all">みんな<span class="cnt">${data.predictions.length + data.hiddenCount}</span></button>
      ${race.result?.order?.length ? '<button data-tab="result">結果</button>' : ''}
      <button data-tab="talk">コメント<span class="cnt">${data.comments.length}</span></button>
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
  document.getElementById('tabs').onclick = (ev) => { const t = ev.target.closest('[data-tab]')?.dataset.tab; if (t) show(t); };
  show(tab);

  if (!entries.length && tab === 'card') {
    document.getElementById('pane').insertAdjacentHTML('afterbegin', '<div class="notice">出馬表がまだ取得されていません。出走馬が決まると自動で表示されます。</div>');
  }
}

const MARK_CLASS = { '◎': 'm1', '○': 'm2', '▲': 'm3', '△': 'm4', '☆': 'm5', '✓': 'm6' };
const mk = (m) => (m ? `<span class="mk ${MARK_CLASS[m] || ''}">${m}</span>` : '');

function summaryMarks(s) {
  if (!s) return '';
  return MARK_ORDER.filter((m) => s[m]).map((m) => `<span class="sm">${mk(m)}<b>${s[m]}</b></span>`).join('');
}

const BET_HINT = {
  tansho: '1着', fukusho: '3着以内', wakuren: '1・2着の枠', umaren: '1・2着',
  wide: '3着内に2頭', umatan: '1着→2着', sanrenpuku: '1〜3着', sanrentan: '1→2→3着',
};

// 買い目に含まれる馬の名前（列ごと）
function ticketNames(t, entries) {
  if (BET_TYPES[t.type]?.frame) return '';
  const name = (n) => `${n}${entries.find((e) => e.umaban === n)?.name || ''}`;
  const cols = t.cols.map((c) => c.map(name).join('・'));
  const text = cols.join(BET_TYPES[t.type]?.ordered && t.mode !== 'box' ? ' → ' : ' ／ ');
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function paneCard(data, draft, locked) {
  const { race, markSummary } = data;
  const entries = race.entries || [];
  const pane = document.getElementById('pane');
  const uniq = state.info.uniqueMarks;

  const rows = entries.map((e) => `
    <tr class="${e.scratched ? 'scratched' : ''} ${e.ninki === 1 ? 'pop1' : ''}">
      <td><span class="uma w${e.waku}">${e.umaban}</span></td>
      <td><div class="horse">${esc(e.name)}</div><div class="jockey">${esc(e.sexAge)} ${e.weight ?? ''} ${esc(e.jockey)}<span class="hide-sm"> ／ ${esc(e.trainer)} ／ ${esc(e.bodyWeight || '')}</span></div></td>
      <td class="num odds">${e.odds ?? '-'}${e.ninki ? `<div class="ninki">${e.ninki}人気</div>` : ''}</td>
      <td class="summary-marks">${summaryMarks(markSummary[e.umaban])}</td>
      <td><button class="mark-btn ${MARK_CLASS[draft.marks[e.umaban]] || ''}" data-umaban="${e.umaban}" ${locked || e.scratched ? 'disabled' : ''} aria-label="${e.umaban}番の印">${draft.marks[e.umaban] || ''}</button></td>
    </tr>`).join('');

  pane.innerHTML = `
    ${entries.length ? `<div class="card flush">
      <table class="list entries">
        <thead><tr><th>馬番</th><th>馬名・騎手</th><th class="r">単勝</th><th>みんな</th><th class="c">印</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="hint">印をタップ → ${MARK_ORDER.map(mk).join('')} → なし（${uniq.map(mk).join('')} は1頭ずつ）</p>
    </div>` : ''}
    <div class="card">
      <h2>🎫 買い目</h2>
      <ul class="ticket-list" id="tickets"></ul>
      ${locked ? '' : '<div id="builder"></div>'}
      <label class="field"><span>見解・コメント</span><textarea id="comment" maxlength="1000" ${locked ? 'disabled' : ''} placeholder="狙い、展開予想など">${esc(draft.comment)}</textarea></label>
      ${locked ? '<p class="muted small">発走時刻を過ぎたので変更できません。</p>' : '<div class="save-bar"><span class="total" id="grand"></span><button class="btn primary big" id="save">予想を保存</button></div>'}
    </div>`;

  pane.querySelectorAll('.mark-btn').forEach((btn) => {
    btn.onclick = () => {
      const n = btn.dataset.umaban;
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
      renderBuilder();
    };
  });

  const renderTickets = () => {
    const ul = document.getElementById('tickets');
    ul.innerHTML = draft.tickets.length ? draft.tickets.map((t, i) => {
      const pts = expandTicket(t).length;
      return `<li><div class="t-main"><span class="bt bt-${t.type}">${BET_TYPES[t.type].label}</span><b>${esc(ticketLabel(t).replace(/^\S+\s/, ''))}</b>
        <div class="t-names">${esc(ticketNames(t, entries))}</div></div>
        <span class="num small">${pts}点×${t.amount}円</span>
        ${locked ? '' : `<button class="icon-btn" data-del="${i}" aria-label="削除">×</button>`}</li>`;
    }).join('') : '<li class="empty">まだ買い目がありません。下で券種と馬を選んで追加してください。</li>';
    ul.querySelectorAll('[data-del]').forEach((x) => { x.onclick = () => { draft.tickets.splice(Number(x.dataset.del), 1); renderTickets(); }; });
    const total = draft.tickets.reduce((s, t) => s + expandTicket(t).length * t.amount, 0);
    const g = document.getElementById('grand');
    if (g) g.innerHTML = `合計 <b>${yen(total)}</b>`;
  };

  // 買い目を組み立てる
  const b = { type: 'umaren', mode: 'form', cols: [[], [], []], amount: 100 };
  function renderBuilder() {
    const el = document.getElementById('builder');
    if (!el) return;
    const def = BET_TYPES[b.type];
    const isFrame = !!def.frame;
    // 行: 馬（枠連は枠）
    const rowsData = isFrame
      ? [...new Set(entries.map((e) => e.waku))].filter(Boolean).sort((x, y) => x - y)
        .map((w) => ({ n: w, waku: w, label: `${w}枠`, name: entries.filter((e) => e.waku === w).map((e) => e.name).join('・'), odds: '' }))
      : entries.filter((e) => !e.scratched).map((e) => ({ n: e.umaban, waku: e.waku, label: e.umaban, name: e.name, odds: e.odds ?? '', mark: draft.marks[e.umaban] }));
    const mode = def.picks === 1 ? 'form' : b.mode;
    const colCount = mode === 'box' ? 1 : def.picks;
    const colNames = mode === 'box' ? ['選ぶ'] : def.picks === 1 ? ['選ぶ'] : def.ordered ? ['1着', '2着', '3着'] : ['1頭目', '2頭目', '3頭目'];
    const t = { type: b.type, mode, cols: b.cols.slice(0, colCount), amount: b.amount };
    const pts = expandTicket(t).length;
    const hasMarks = !isFrame && Object.keys(draft.marks).length > 0;

    el.innerHTML = `<div class="builder">
      <div class="bet-types" role="radiogroup" aria-label="券種">${Object.entries(BET_TYPES).map(([k, d]) => `
        <button role="radio" aria-checked="${k === b.type}" data-v="${k}" class="bt-tile bt-${k} ${k === b.type ? 'on' : ''}"><b>${d.label}</b><small>${BET_HINT[k]}</small></button>`).join('')}</div>
      ${def.picks > 1 ? `<div class="switch" id="b-mode">
        <button data-v="form" class="${mode === 'form' ? 'on' : ''}">通常・流し<small>フォーメーション</small></button>
        <button data-v="box" class="${mode === 'box' ? 'on' : ''}">ボックス<small>全組み合わせ</small></button></div>
        <p class="hint">${mode === 'box' ? '選んだ馬の組み合わせをすべて買います。' : `列ごとに馬を選びます。各列1頭なら通常、${colNames[0]}を1頭にして他を複数にすれば流しです。`}</p>` : ''}
      <div class="pick-table" style="--cols:${colCount}">
        <div class="ph">${isFrame ? '枠' : '馬番'}</div><div class="ph">${isFrame ? '馬' : '馬名'}</div><div class="ph r">${isFrame ? '' : '単勝'}</div>
        ${colNames.slice(0, colCount).map((c, ci) => `<div class="ph c col-head c${ci}">${c}
          <span class="col-acts">${hasMarks ? `<button data-fill="${ci}" title="印の馬を選ぶ">印</button>` : ''}<button data-all="${ci}" title="全部">全</button></span></div>`).join('')}
        ${rowsData.map((r) => `
          <div class="pc"><span class="uma w${r.waku}">${r.label}</span></div>
          <div class="pc pname">${r.mark ? mk(r.mark) : ''}<span>${esc(r.name)}</span></div>
          <div class="pc r num small">${r.odds}</div>
          ${Array.from({ length: colCount }, (_, ci) => `<div class="pc c"><button class="pick c${ci} ${b.cols[ci].includes(r.n) ? 'on' : ''}" data-col="${ci}" data-n="${r.n}" aria-pressed="${b.cols[ci].includes(r.n)}" aria-label="${r.label} ${colNames[ci]}"></button></div>`).join('')}`).join('')}
      </div>
      <div class="amount">
        <span class="small muted">1点</span>
        <div class="stepper"><button data-step="-100" aria-label="100円減らす">−</button><input type="number" id="b-amount" min="100" step="100" value="${b.amount}" inputmode="numeric"><span>円</span><button data-step="100" aria-label="100円増やす">＋</button></div>
        ${[100, 500, 1000].map((v) => `<button class="chip ${b.amount === v ? 'on' : ''}" data-amt="${v}">${v}</button>`).join('')}
      </div>
      <div class="add-bar">
        <div><span class="pts">${pts}</span>点 <b>${yen(pts * b.amount)}</b></div>
        <button class="btn accent" id="b-add" ${pts ? '' : 'disabled'}>＋ 買い目に追加</button>
      </div></div>`;

    el.querySelector('.bet-types').onclick = (ev) => { const v = ev.target.closest('[data-v]')?.dataset.v; if (v) { b.type = v; b.cols = [[], [], []]; renderBuilder(); } };
    el.querySelector('#b-mode')?.addEventListener('click', (ev) => { const v = ev.target.dataset.v; if (v) { b.mode = v; renderBuilder(); } });
    el.querySelectorAll('.pick').forEach((x) => {
      x.onclick = () => {
        const col = b.cols[Number(x.dataset.col)];
        const n = Number(x.dataset.n);
        const i = col.indexOf(n);
        if (i >= 0) col.splice(i, 1); else col.push(n);
        col.sort((p, q) => p - q);
        renderBuilder();
      };
    });
    el.querySelectorAll('[data-fill]').forEach((x) => {
      x.onclick = () => {
        b.cols[Number(x.dataset.fill)] = rowsData.filter((r) => r.mark).map((r) => r.n);
        renderBuilder();
      };
    });
    el.querySelectorAll('[data-all]').forEach((x) => {
      x.onclick = () => {
        const ci = Number(x.dataset.all);
        b.cols[ci] = b.cols[ci].length === rowsData.length ? [] : rowsData.map((r) => r.n);
        renderBuilder();
      };
    });
    const setAmount = (v) => { b.amount = Math.min(100000, Math.max(100, Math.round(Number(v) / 100) * 100 || 100)); renderBuilder(); };
    el.querySelector('#b-amount').onchange = (ev) => setAmount(ev.target.value);
    el.querySelectorAll('[data-step]').forEach((x) => { x.onclick = () => setAmount(b.amount + Number(x.dataset.step)); });
    el.querySelectorAll('[data-amt]').forEach((x) => { x.onclick = () => setAmount(x.dataset.amt); });
    el.querySelector('#b-add').onclick = () => {
      draft.tickets.push({ ...t, cols: t.cols.map((c) => [...c]) });
      b.cols = [[], [], []];
      renderBuilder();
      renderTickets();
      toast('買い目に追加しました（保存を忘れずに）');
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
        <div class="pred-head"><span class="avatar">${esc((p.user?.name || '?').slice(0, 1))}</span><span class="pred-name">${esc(p.user?.name)}</span>
          ${p.settled && p.tickets.length ? `<span class="num ${profit > 0 ? 'plus' : 'minus'}">${profit > 0 ? '+' : ''}${yen(profit)}</span><span class="muted small">（払戻 ${yen(p.ret)} / ${yen(p.invest)}）</span>` : p.tickets.length ? `<span class="muted small">${yen(p.invest)}</span>` : ''}
          <span class="spacer"></span><span class="muted small">${fmtDateTime(p.updatedAt)}</span></div>
        <div class="pred-marks">${marks.map(([n, m]) => `<span>${mk(m)}<b class="num">${n}</b> ${esc(nameOf(n))}${rankOf(n) ? ` <em class="rank r${Math.min(rankOf(n), 4)}">${rankOf(n)}着</em>` : ''}</span>`).join('')}</div>
        ${p.tickets.length ? `<ul class="ticket-list">${p.tickets.map((t) => `<li class="${t.ret > 0 ? 'hit' : ''}"><div class="t-main"><span class="bt bt-${t.type}">${BET_TYPES[t.type].label}</span><b>${esc(t.label.replace(/^\S+\s/, ''))}</b>
          <div class="t-names">${esc(ticketNames(t, race.entries || []))}</div></div>
          <span class="num small">${t.points}点×${t.amount}円${t.ret > 0 ? ` → <span class="pay ${payTier(Math.max(...t.hits.map((h) => h.pay)))}">${yen(t.ret)}</span>` : ''}</span></li>`).join('')}</ul>` : ''}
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
  const wakuOf = (n) => r.order.find((o) => o.umaban === n)?.waku || data.race.entries?.find((e) => e.umaban === n)?.waku || '';
  pane.innerHTML = `
    <div class="card table-scroll"><h2>着順</h2>
      <table class="list"><thead><tr><th>着</th><th>番</th><th>馬名</th><th class="hide-sm">騎手</th><th>タイム</th><th class="hide-sm">着差</th><th>人気</th><th style="text-align:right">単勝</th></tr></thead>
      <tbody>${r.order.map((o) => `<tr><td><em class="rank r${Math.min(o.rank || 4, 4)}">${esc(o.rankText || o.rank)}</em></td><td><span class="uma w${o.waku}">${o.umaban}</span></td><td class="horse">${esc(o.name)}</td>
        <td class="hide-sm small">${esc(o.jockey || '')}</td><td class="num small">${esc(o.time || '')}</td><td class="hide-sm small">${esc(o.margin || '')}</td>
        <td class="num">${o.ninki ?? ''}</td><td class="num" style="text-align:right">${o.odds ?? ''}</td></tr>`).join('')}</tbody></table>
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
      <tbody>${rows.map((r, i) => `<tr><td class="medal">${['🥇', '🥈', '🥉'][i] || i + 1}</td><td><b>${esc(r.name)}</b>${r.bestRace ? `<div class="muted small">最高 ${yen(r.bestPay)}（<a href="#/r/${r.bestRace.id}">${esc(r.bestRace.venue)}${r.bestRace.raceNo}R</a>）</div>` : ''}</td>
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
