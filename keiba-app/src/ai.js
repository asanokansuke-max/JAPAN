// AI予想（参考）: 単勝オッズと近5走（今回の条件に近い走りを重視）から馬に点を付け、印と買い目を作る
// 仲間の1人「AI予想」として、発走の少し前に予想を出す。
import { normalizeTicket } from './bets.js';
export const AI_USER = { id: 'ai', name: 'AI予想', bot: true, isAdmin: false, color: '#495057', bio: 'オッズと近5走（今回と同じ芝/ダート・近い距離を重視）から機械的に予想します（参考）' };

// 今回のレース条件（芝/ダート/障害 と 距離）
export function raceCond(race) {
  if (!race) return { surf: null, dist: null };
  const m = /(芝|ダ|障)\D*(\d{3,4})/.exec(race.course || '');
  const sf = race.surface || '';
  const surf = /ダ/.test(sf) ? 'ダ' : /障/.test(sf) ? '障' : /芝/.test(sf) ? '芝' : m ? m[1] : null;
  const dist = Number(race.distance) || (m ? Number(m[2]) : null) || null;
  return { surf, dist };
}

// 過去1走が今回の条件にどれだけ近いか（0.3〜1）
function similarity(p, cond) {
  const m = /(芝|ダ|障)(\d{3,4})/.exec(p.course || '');
  let s = 1;
  if (cond.surf && m) s *= m[1] === cond.surf ? 1 : 0.3;
  else if (cond.surf) s *= 0.7;
  if (cond.dist && m) {
    const d = Math.abs(Number(m[2]) - cond.dist);
    s *= d <= 100 ? 1 : d <= 300 ? 0.75 : d <= 600 ? 0.5 : 0.3;
  } else if (cond.dist) s *= 0.7;
  return s;
}

const near = (p, cond) => {
  const m = /(芝|ダ|障)(\d{3,4})/.exec(p.course || '');
  return !!m && (!cond.surf || m[1] === cond.surf) && (!cond.dist || Math.abs(Number(m[2]) - cond.dist) <= 200);
};

// 近走の着順を点に。前走ほど重く、今回と同じ芝/ダート・近い距離のレースほど重く見る。
// 似た条件の走りが少ないときは 0.5（ふつう）に寄せる
export function formScore(past, cond = {}) {
  const runs = (past || []).filter((p) => p.rank != null).slice(0, 5);
  if (!runs.length) return null;
  const w = [1, 0.8, 0.6, 0.45, 0.35];
  let s = 0;
  let t = 0;
  runs.forEach((p, i) => {
    const heads = p.headcount || 16;
    const k = w[i] * similarity(p, cond);
    s += k * (1 - (Math.min(p.rank, heads) - 1) / Math.max(1, heads - 1));
    t += k;
  });
  const raw = s / t; // 0（いつも最下位）〜1（いつも1着）
  const conf = Math.min(1, t / 1.6); // 似た条件の走りがどれだけあるか
  return 0.5 + (raw - 0.5) * conf;
}

// 今回に近い条件（同じ芝/ダート・±200m）で3着以内に来た回数
function nearHits(past, cond) {
  return (past || []).slice(0, 5).filter((p) => p.rank != null && p.rank <= 3 && near(p, cond)).length;
}

/** entries（＋レース情報）→ { marks, tickets, comment } 。オッズが無い馬が多ければ null */
export function aiPredict(entries, race) {
  const cond = raceCond(race);
  const live = (entries || []).filter((e) => !e.scratched && e.umaban != null);
  const withOdds = live.filter((e) => e.odds > 0);
  if (live.length < 5 || withOdds.length < live.length * 0.8) return null;
  const worst = Math.max(...withOdds.map((e) => e.odds));
  const inv = live.map((e) => 1 / (e.odds > 0 ? e.odds : worst * 1.5));
  const sum = inv.reduce((a, b) => a + b, 0);
  const scored = live.map((e, i) => {
    const market = inv[i] / sum; // 市場の評価（勝つ確率）
    const form = formScore(e.past, cond);
    // 近走が良いのに人気が無い馬を少し上げる（近走が無ければ市場の評価だけ）
    const score = Math.log(market) + (form == null ? 0 : (form - 0.5) * 1.2);
    return { e, market, form, score, hits: nearHits(e.past, cond) };
  }).sort((a, b) => b.score - a.score);
  const order = ['◎', '○', '▲', '△', '△'];
  const marks = {};
  scored.slice(0, order.length).forEach((x, i) => { marks[x.e.umaban] = order[i]; });
  // ☆: 6番人気以下で、いちばん点の高い馬
  const ana = scored.find((x) => !marks[x.e.umaban] && (x.e.ninki || 99) >= 6);
  if (ana) marks[ana.e.umaban] = '☆';
  const [hon, ...rest] = scored.map((x) => x.e.umaban);
  const partners = rest.slice(0, 4).sort((a, b) => a - b);
  const raw = [
    { type: 'tansho', mode: 'form', kind: 'normal', cols: [[hon]], amount: 200 },
    { type: 'umaren', mode: 'form', kind: 'nagashi', axis: 1, cols: [[hon], partners], amount: 100 },
  ];
  if (ana) raw.push({ type: 'wide', mode: 'form', kind: 'normal', cols: [[hon], [ana.e.umaban]], amount: 100 });
  const tickets = raw.map(normalizeTicket);
  const top = scored[0];
  const condText = cond.surf && cond.dist ? `${cond.surf === 'ダ' ? 'ダート' : cond.surf === '障' ? '障害' : '芝'}${cond.dist}m` : '';
  const why = condText && top.hits >= 2 ? `${condText}前後で${top.hits}回3着内`
    : top.form != null && top.form > 0.7 ? (condText ? `似た条件で好走` : '近走の成績が安定')
      : top.market > 0.3 ? '人気どおりの実力' : 'オッズと近走のバランス';
  return {
    marks, tickets,
    comment: `◎${top.e.umaban} ${top.e.name}（${why}）${ana ? `。☆は${ana.e.umaban} ${ana.e.name}${ana.hits ? `（${condText || '似た条件'}で好走あり）` : ''}` : ''}`,
  };
}
