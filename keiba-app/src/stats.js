// 予想の成績（収支・回収率・的中率・◎の成績）
import { judgeTicket } from './bets.js';

export function judgePrediction(pred, race) {
  const payouts = race?.result?.confirmed ? race.result.payouts : null;
  const tickets = (pred.tickets || []).map((t) => (payouts ? { ...t, ...judgeTicket(t, payouts) } : t));
  const invest = tickets.reduce((s, t) => s + (t.points || 0) * t.amount, 0);
  const ret = payouts ? tickets.reduce((s, t) => s + (t.ret || 0), 0) : null;
  let honmei = null;
  const honUmaban = Object.entries(pred.marks || {}).find(([, m]) => m === '◎')?.[0];
  if (honUmaban && race?.result?.order?.length) {
    const row = race.result.order.find((o) => o.umaban === Number(honUmaban));
    honmei = { umaban: Number(honUmaban), rank: row?.rank ?? null };
  }
  return { tickets, invest, ret, settled: !!payouts, honmei };
}

/** period: 'all' | 'YYYY' | 'YYYY-MM' | 'YYYY-MM-DD' */
export function ranking(db, period = 'all') {
  const rows = new Map();
  for (const u of Object.values(db.users)) {
    rows.set(u.id, {
      userId: u.id, name: u.name, color: u.color || null, races: 0, invest: 0, ret: 0, hitRaces: 0, ticketRaces: 0,
      honmei: 0, honmeiWin: 0, honmeiTop3: 0, bestPay: 0, bestRace: null,
      anaTries: 0, anaHits: 0, honmeiNinki: 0, honmeiNinkiN: 0, bot: !!u.bot,
    });
  }
  for (const p of Object.values(db.predictions)) {
    const race = db.races[p.raceId];
    if (!race?.result?.confirmed) continue;
    if (period !== 'all' && !(race.date || '').startsWith(period)) continue;
    const row = rows.get(p.userId);
    if (!row) continue;
    const j = judgePrediction(p, race);
    row.races++;
    if (j.tickets.length) {
      row.ticketRaces++;
      row.invest += j.invest;
      row.ret += j.ret;
      if (j.ret > 0) row.hitRaces++;
      if (j.ret > row.bestPay) { row.bestPay = j.ret; row.bestRace = { id: race.id, name: race.name, venue: race.venue, raceNo: race.raceNo }; }
    }
    // 穴馬: 5番人気以下に ◎ か ☆ を付けて、3着以内に来たら的中
    for (const [k, m] of Object.entries(p.marks || {})) {
      if (m !== '◎' && m !== '☆') continue;
      const o = race.result.order?.find((x) => x.umaban === Number(k));
      if (!o?.ninki) continue;
      if (m === '◎') { row.honmeiNinki += o.ninki; row.honmeiNinkiN++; }
      if (o.ninki >= 5) { row.anaTries++; if (o.rank != null && o.rank <= 3) row.anaHits++; }
    }
    if (j.honmei && j.honmei.rank != null) {
      row.honmei++;
      if (j.honmei.rank === 1) row.honmeiWin++;
      if (j.honmei.rank <= 3) row.honmeiTop3++;
    }
  }
  return [...rows.values()]
    .filter((r) => r.races > 0)
    .map((r) => ({
      ...r,
      profit: r.ret - r.invest,
      recovery: r.invest ? Math.round((r.ret / r.invest) * 1000) / 10 : null,
      hitRate: r.ticketRaces ? Math.round((r.hitRaces / r.ticketRaces) * 1000) / 10 : null,
      honmeiWinRate: r.honmei ? Math.round((r.honmeiWin / r.honmei) * 1000) / 10 : null,
      honmeiTop3Rate: r.honmei ? Math.round((r.honmeiTop3 / r.honmei) * 1000) / 10 : null,
      // ◎の平均人気（大きいほど逆張り）
      honmeiAvgNinki: r.honmeiNinkiN ? Math.round((r.honmeiNinki / r.honmeiNinkiN) * 10) / 10 : null,
    }))
    .sort((a, b) => (b.recovery ?? -1) - (a.recovery ?? -1) || b.profit - a.profit);
}

/** 最近の的中（トップのお祝い用）: days 日以内に確定したレースで払戻があった予想 */
export function recentHits(db, today, { days = 3, limit = 8 } = {}) {
  const from = new Date(`${today}T12:00:00+09:00`);
  from.setUTCDate(from.getUTCDate() - days);
  const since = from.toISOString().slice(0, 10);
  const out = [];
  for (const p of Object.values(db.predictions)) {
    const race = db.races[p.raceId];
    if (!race?.result?.confirmed || !race.date || race.date < since || race.date > today) continue;
    const j = judgePrediction(p, race);
    if (!(j.ret > 0)) continue;
    const u = db.users[p.userId];
    if (!u) continue;
    // いちばん高い当たりの買い目
    let best = null;
    for (const t of j.tickets) for (const h of t.hits || []) if (!best || h.pay > best.pay) best = { type: t.type, combo: h.combo, pay: h.pay };
    out.push({
      key: `${p.raceId}:${p.userId}`,
      user: { id: u.id, name: u.name, color: u.color || null },
      race: { id: race.id, name: race.name, venue: race.venue, raceNo: race.raceNo, grade: race.grade || null, date: race.date },
      ret: j.ret, invest: j.invest, best,
    });
  }
  return out.sort((a, b) => b.race.date.localeCompare(a.race.date) || b.ret - a.ret).slice(0, limit);
}


/** 称号: 全期間のランキングから（それぞれ1人。AIはもらえない） */
export function titlesFor(rows) {
  const out = {};
  const give = (key, label, list) => { const top = list[0]; if (top) (out[top.userId] ||= []).push({ key, label }); };
  const people = rows.filter((r) => !r.bot);
  give('ana', '穴馬ハンター', people.filter((r) => r.anaHits > 0).sort((a, b) => b.anaHits - a.anaHits || a.anaTries - b.anaTries));
  give('roi', '回収王', people.filter((r) => r.ticketRaces >= 3 && r.recovery > 100).sort((a, b) => b.recovery - a.recovery));
  give('hon', '本命職人', people.filter((r) => r.honmei >= 3 && r.honmeiWinRate > 0).sort((a, b) => b.honmeiWinRate - a.honmeiWinRate));
  give('contra', '逆張り王', people.filter((r) => r.honmeiNinkiN >= 3).sort((a, b) => b.honmeiAvgNinki - a.honmeiAvgNinki));
  return out;
}

const distBand = (d) => (!d ? null : d <= 1400 ? '短距離' : d <= 1800 ? 'マイル' : d <= 2400 ? '中距離' : '長距離');

/** 得意・苦手: 確定したレースの買い目を、芝ダート・距離・競馬場・券種で分けて集計 */
export function analyzeUser(db, userId, BET_LABELS = {}) {
  const groups = { surface: {}, dist: {}, venue: {}, type: {} };
  const add = (g, key, invest, ret, hit) => {
    if (!key) return;
    const x = (groups[g][key] ||= { key, races: 0, invest: 0, ret: 0, hits: 0 });
    x.races++; x.invest += invest; x.ret += ret; if (hit) x.hits++;
  };
  for (const p of Object.values(db.predictions)) {
    if (p.userId !== userId) continue;
    const race = db.races[p.raceId];
    if (!race?.result?.confirmed) continue;
    const j = judgePrediction(p, race);
    if (!j.tickets.length) continue;
    const hit = j.ret > 0;
    add('surface', race.surface || (/^ダ/.test(race.course || '') ? 'ダート' : /^芝/.test(race.course || '') ? '芝' : null), j.invest, j.ret, hit);
    add('dist', distBand(race.distance || Number((/(\d{3,4})m/.exec(race.course || '') || [])[1])), j.invest, j.ret, hit);
    add('venue', race.venue, j.invest, j.ret, hit);
    const byType = {};
    for (const t of j.tickets) {
      const y = (byType[t.type] ||= { invest: 0, ret: 0 });
      y.invest += (t.points || 0) * t.amount; y.ret += t.ret || 0;
    }
    for (const [type, y] of Object.entries(byType)) add('type', BET_LABELS[type] || type, y.invest, y.ret, y.ret > 0);
  }
  const fin = (o) => Object.values(o).map((x) => ({ ...x, profit: x.ret - x.invest, recovery: x.invest ? Math.round((x.ret / x.invest) * 1000) / 10 : null }))
    .sort((a, b) => b.races - a.races);
  const out = { surface: fin(groups.surface), dist: fin(groups.dist), venue: fin(groups.venue), type: fin(groups.type) };
  // いちばん得意・苦手（3レース以上ある分け方の中で）
  const all = [...out.surface, ...out.dist, ...out.venue, ...out.type].filter((x) => x.races >= 3 && x.recovery != null);
  out.best = [...all].sort((a, b) => b.recovery - a.recovery)[0] || null;
  out.worst = [...all].sort((a, b) => a.recovery - b.recovery)[0] || null;
  if (out.best && out.worst && out.best.key === out.worst.key) out.worst = null;
  return out;
}
