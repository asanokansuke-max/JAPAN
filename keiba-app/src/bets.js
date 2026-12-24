// 馬券の種類・買い目の展開・的中判定

// サーバー（GAS）側の機能の版。サーバーの API を増やしたら 1 つ上げる。
// 画面側は /api/me の apiVersion がこれより小さければ「GAS の更新が必要」と出す。
export const API_VERSION = 8;

export const BET_TYPES = {
  tansho:     { label: '単勝',  picks: 1, ordered: true },
  fukusho:    { label: '複勝',  picks: 1, ordered: true },
  wakuren:    { label: '枠連',  picks: 2, ordered: false, frame: true },
  umaren:     { label: '馬連',  picks: 2, ordered: false },
  wide:       { label: 'ワイド', picks: 2, ordered: false },
  umatan:     { label: '馬単',  picks: 2, ordered: true },
  sanrenpuku: { label: '3連複', picks: 3, ordered: false },
  sanrentan:  { label: '3連単', picks: 3, ordered: true },
};

/** 予想の自信度（1〜5。無ければ null） */
export const normalizeConfidence = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null; };

export const MARKS = ['◎', '○', '▲', '△', '☆', '✓'];
// ◎○▲ は1頭ずつ、それ以外は何頭でも
export const UNIQUE_MARKS = ['◎', '○', '▲'];

function comboKey(type, combo) {
  const def = BET_TYPES[type];
  const c = def.ordered ? combo : [...combo].sort((a, b) => a - b);
  return c.join('-');
}

function permutations(arr, k) {
  if (k === 0) return [[]];
  const out = [];
  arr.forEach((x, i) => {
    const rest = arr.filter((_, j) => j !== i);
    for (const p of permutations(rest, k - 1)) out.push([x, ...p]);
  });
  return out;
}

function combinations(arr, k) {
  if (k === 0) return [[]];
  const out = [];
  arr.forEach((x, i) => {
    for (const c of combinations(arr.slice(i + 1), k - 1)) out.push([x, ...c]);
  });
  return out;
}

/**
 * 買い目を1点ずつの組み合わせに展開する。
 * ticket = { type, mode: 'form' | 'box', cols: [[1,2],[3],[4,5]], amount }
 *  - form: 1列目×2列目×3列目（フォーメーション。1頭ずつなら通常、軸1頭なら流し）
 *  - box : cols[0] の馬のボックス
 *  - multi: true（馬単・3連単のながし）: 軸がどの着順でも当たるように、組み合わせの並べ替えも全部買う
 */
/** マルチが効く買い目か（馬単・3連単のながしだけ） */
export function isMulti(t) {
  return !!(t?.multi && t.mode !== 'box' && t.kind === 'nagashi' && BET_TYPES[t.type]?.ordered && BET_TYPES[t.type].picks > 1);
}

export function expandTicket(ticket) {
  const def = BET_TYPES[ticket.type];
  if (!def) return [];
  const k = def.picks;
  const seen = new Map();
  let raw = [];
  if (ticket.mode === 'box') {
    const pool = [...new Set((ticket.cols?.[0] || []).map(Number))].sort((a, b) => a - b);
    raw = def.ordered ? permutations(pool, k) : combinations(pool, k);
    if (def.frame) for (const f of pool) raw.push([f, f]); // 枠連のゾロ目
  } else {
    const cols = (ticket.cols || []).slice(0, k).map((c) => [...new Set((c || []).map(Number))]);
    if (cols.length < k) return [];
    raw = [[]];
    for (const col of cols) {
      const next = [];
      for (const r of raw) for (const x of col) next.push([...r, x]);
      raw = next;
    }
    raw = raw.filter((c) => def.frame || new Set(c).size === c.length);
    if (isMulti(ticket)) raw = raw.flatMap((c) => permutations(c, c.length));
  }
  for (const c of raw) {
    if (c.some((n) => !Number.isInteger(n) || n < 1 || n > 18)) continue;
    const key = comboKey(ticket.type, c);
    if (!seen.has(key)) seen.set(key, def.ordered ? c : [...c].sort((a, b) => a - b));
  }
  return [...seen.values()];
}

export function normalizeTicket(t) {
  const def = BET_TYPES[t?.type];
  if (!def) throw new Error('馬券の種類が正しくありません');
  const mode = t.mode === 'box' ? 'box' : 'form';
  const cols = (Array.isArray(t.cols) ? t.cols : [])
    .slice(0, mode === 'box' ? 1 : def.picks)
    .map((c) => [...new Set((Array.isArray(c) ? c : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 18))].sort((a, b) => a - b));
  const amount = Number(t.amount);
  if (!(Number.isInteger(amount) && amount % 100 === 0 && amount >= 100 && amount <= 1000000)) throw new Error('金額は100円単位で入力してください');
  const ticket = { type: t.type, mode, cols, amount };
  // 画面での買い方（表示用）。ながしは軸の頭数も持つ
  if (['normal', 'nagashi', 'formation', 'box'].includes(t.kind)) ticket.kind = t.kind;
  if (ticket.kind === 'nagashi') ticket.axis = t.axis === 2 ? 2 : 1;
  if (t.multi && isMulti({ ...ticket, multi: true })) ticket.multi = true;
  const points = expandTicket(ticket).length;
  if (points === 0) throw new Error(`${def.label}の買い目が組めません（馬の選び方を確認してください）`);
  if (points > 1000) throw new Error('1つの買い目は1000点までです');
  return { ...ticket, points };
}

/**
 * 払戻（payouts[type] = [{ combo:[..], pay: 100円あたりの払戻 }]）と照合する。
 * 返り値 { points, invest, ret, hits:[{combo, pay}] }
 */
export function judgeTicket(ticket, payouts) {
  const combos = expandTicket(ticket);
  const invest = combos.length * ticket.amount;
  const list = payouts?.[ticket.type] || [];
  const hits = [];
  let ret = 0;
  for (const c of combos) {
    const key = comboKey(ticket.type, c);
    for (const p of list) {
      if (comboKey(ticket.type, p.combo) === key) {
        hits.push({ combo: c, pay: p.pay });
        ret += Math.round((p.pay * ticket.amount) / 100);
      }
    }
  }
  return { points: combos.length, invest, ret, hits };
}

export function ticketLabel(t) {
  const def = BET_TYPES[t.type];
  if (!def) return '';
  const fmt = (c) => c.join(',');
  if (t.mode === 'box') return `${def.label} ボックス ${fmt(t.cols[0] || [])}`;
  if (t.kind === 'nagashi') {
    const axis = t.cols.slice(0, t.axis || 1).map((c) => c[0]);
    return `${def.label} ながし${isMulti(t) ? 'マルチ' : ''} 軸${axis.join(isMulti(t) ? ',' : def.ordered ? '→' : ',')} 相手${fmt(t.cols.at(-1) || [])}`;
  }
  if (t.cols.every((c) => c.length === 1)) return `${def.label} ${t.cols.map((c) => c[0]).join(def.ordered ? '→' : '-')}`;
  return `${def.label} フォーメーション ${t.cols.map(fmt).join(' / ')}`;
}

// ---------- 枠順確定前の出走予定馬 ----------
// 枠順が決まるまでは馬番が無いので、印は馬ごとの鍵（h:馬ID または n:馬名）で持つ。
// 枠順が決まったら migrateMarks で馬番に付け替える。

/** 印を付けるときの鍵（馬番があれば馬番、なければ馬ID・馬名） */
export function entryKey(e) {
  if (e.umaban != null) return String(e.umaban);
  return e.horseId ? `h:${e.horseId}` : `n:${e.name}`;
}

/** 全頭の枠番・馬番が決まっているか */
export function isDrawFixed(entries) {
  return !!entries?.length && entries.every((e) => e.waku != null && e.umaban != null);
}

/** 枠順確定前の鍵で付けた印を、今の出馬表の鍵に付け替える */
export function migrateMarks(marks, entries = []) {
  const fixed = isDrawFixed(entries);
  const out = {};
  for (const [k, m] of Object.entries(marks || {})) {
    if (/^\d+$/.test(k)) { out[k] = m; continue; }
    const id = k.slice(2);
    const e = k.startsWith('h:') ? entries.find((x) => x.horseId === id) : entries.find((x) => x.name === id);
    if (e) {
      const key = entryKey(e);
      if (!(key in out)) out[key] = m;
    } else if (!fixed) {
      out[k] = m; // まだ出馬表に無いだけかもしれないので残す
    }
  }
  return out;
}

// ---------- 払戻の目安（単勝オッズからの推定） ----------
// 単勝オッズから各馬の勝つ確率を出し（Harville の考え方）、組み合わせの確率から
// 「当たったら100円あたりいくらくらいか」を見積もる。実際のオッズとはずれるので目安。
// JRA の控除率: 単勝・複勝20% / 枠連・馬連・ワイド22.5% / 馬単・3連複25% / 3連単27.5%
const TAKEOUT = { tansho: 0.2, fukusho: 0.2, wakuren: 0.225, umaren: 0.225, wide: 0.225, umatan: 0.25, sanrenpuku: 0.25, sanrentan: 0.275 };

function winProbs(entries) {
  const live = entries.filter((e) => !e.scratched && e.umaban != null);
  const withOdds = live.filter((e) => e.odds > 0);
  if (live.length < 2 || withOdds.length < live.length * 0.8) return null;
  const worst = Math.max(...withOdds.map((e) => e.odds));
  const inv = new Map(live.map((e) => [e.umaban, 1 / (e.odds > 0 ? e.odds : worst * 1.5)]));
  const sum = [...inv.values()].reduce((a, b) => a + b, 0);
  return new Map([...inv].map(([k, v]) => [k, v / sum]));
}

/**
 * 買い目の払戻の目安。単勝オッズが揃っていないときは null。
 * 返り値: { min, max } は1点あたり（100円あたり）の払戻、
 *        hitMin・hitMax は買った金額で当たったときの払戻、perCombo は組み合わせごと
 */
export function estimatePayout(ticket, entries) {
  const def = BET_TYPES[ticket.type];
  const p = def && winProbs(entries || []);
  if (!p) return null;
  const P = (n) => p.get(n) || 0;
  const horses = [...p.keys()];
  const exacta = (a, b) => (a === b ? 0 : P(a) * P(b) / Math.max(1e-9, 1 - P(a)));
  const trifecta = (a, b, c) => (a === b || b === c || a === c ? 0 : exacta(a, b) * P(c) / Math.max(1e-9, 1 - P(a) - P(b)));
  const trio = (a, b, c) => trifecta(a, b, c) + trifecta(a, c, b) + trifecta(b, a, c) + trifecta(b, c, a) + trifecta(c, a, b) + trifecta(c, b, a);
  const quinella = (a, b) => exacta(a, b) + exacta(b, a);
  const top3 = (a) => horses.reduce((s, b) => s + (b === a ? 0 : horses.reduce((t, c) => t + (c === a || c === b ? 0 : trio(a, b, c)), 0)), 0) / 2;
  const wide = (a, b) => horses.reduce((s, c) => s + (c === a || c === b ? 0 : trio(a, b, c)), 0);
  const frame = (f) => entries.filter((e) => !e.scratched && e.waku === f && p.has(e.umaban)).map((e) => e.umaban);
  const prob = (c) => {
    switch (ticket.type) {
      case 'tansho': return P(c[0]);
      case 'fukusho': return top3(c[0]);
      case 'umaren': return quinella(c[0], c[1]);
      case 'wide': return wide(c[0], c[1]);
      case 'umatan': return exacta(c[0], c[1]);
      case 'sanrenpuku': return trio(c[0], c[1], c[2]);
      case 'sanrentan': return trifecta(c[0], c[1], c[2]);
      case 'wakuren': {
        const A = frame(c[0]);
        const B = frame(c[1]);
        let s = 0;
        for (const a of A) for (const b of B) if (a !== b) s += c[0] === c[1] ? quinella(a, b) / 2 : quinella(a, b);
        return s;
      }
      default: return 0;
    }
  };
  const perCombo = expandTicket(ticket).map((combo) => {
    const pr = prob(combo);
    // 単勝は単勝オッズそのもの。ほかは確率から（最低110円）
    const odds = ticket.type === 'tansho' ? (entries.find((e) => e.umaban === combo[0])?.odds || 0) : 0;
    const pay = odds > 0 ? Math.round(odds * 100) : pr > 0 ? Math.max(110, Math.floor(((1 - TAKEOUT[ticket.type]) / pr) * 100 / 10) * 10) : null;
    return { combo, prob: pr, pay };
  }).filter((x) => x.pay);
  if (!perCombo.length) return null;
  const pays = perCombo.map((x) => x.pay);
  const unit = (Number(ticket.amount) || 100) / 100;
  const min = Math.min(...pays);
  const max = Math.max(...pays);
  // 当たる確率（どれか1つ当たる確率の目安。複勝・ワイドは重なりがあるので上限1）
  const hitProb = Math.min(1, perCombo.reduce((s, x) => s + x.prob, 0));
  return { min, max, hitMin: Math.round(min * unit), hitMax: Math.round(max * unit), hitProb, perCombo };
}
