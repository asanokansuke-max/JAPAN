// AI予想（参考）: 単勝オッズと近5走から馬に点を付け、印と買い目を作る
// 仲間の1人「AI予想」として、発走の少し前に予想を出す。
import { normalizeTicket } from './bets.js';
export const AI_USER = { id: 'ai', name: 'AI予想', bot: true, isAdmin: false, color: '#495057', bio: 'オッズと近5走から機械的に予想します（参考）' };

// 近走の着順を点に（前走ほど重く）。着順が無いレースは飛ばす
function formScore(past) {
  const runs = (past || []).filter((p) => p.rank != null).slice(0, 5);
  if (!runs.length) return null;
  const w = [1, 0.8, 0.6, 0.45, 0.35];
  let s = 0;
  let t = 0;
  runs.forEach((p, i) => {
    const heads = p.headcount || 16;
    s += w[i] * (1 - (Math.min(p.rank, heads) - 1) / Math.max(1, heads - 1));
    t += w[i];
  });
  return s / t; // 0（いつも最下位）〜1（いつも1着）
}

/** entries → { marks, tickets, comment, scores } 。オッズが無い馬が多ければ null */
export function aiPredict(entries) {
  const live = (entries || []).filter((e) => !e.scratched && e.umaban != null);
  const withOdds = live.filter((e) => e.odds > 0);
  if (live.length < 5 || withOdds.length < live.length * 0.8) return null;
  const worst = Math.max(...withOdds.map((e) => e.odds));
  const inv = live.map((e) => 1 / (e.odds > 0 ? e.odds : worst * 1.5));
  const sum = inv.reduce((a, b) => a + b, 0);
  const scored = live.map((e, i) => {
    const market = inv[i] / sum; // 市場の評価（勝つ確率）
    const form = formScore(e.past);
    // 近走が良いのに人気が無い馬を少し上げる（近走が無ければ市場の評価だけ）
    const score = Math.log(market) + (form == null ? 0 : (form - 0.5) * 1.2);
    return { e, market, form, score };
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
  const why = top.form != null && top.form > 0.7 ? '近走の成績が安定' : top.market > 0.3 ? '人気どおりの実力' : 'オッズと近走のバランス';
  return {
    marks, tickets,
    comment: `◎${top.e.umaban} ${top.e.name}（${why}）${ana ? `。☆は${ana.e.umaban} ${ana.e.name}` : ''}`,
  };
}
