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
