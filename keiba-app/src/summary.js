// 一覧画面用の要約（サーバーとプレビューで共用）
import { addDays } from './time.js';

const GRADE_RANK = { G1: 1, G2: 2, G3: 3, L: 4 };

export function summarizeRace(r, preds, userId, commentCount = 0) {
  const pay = r.result?.payouts?.sanrentan?.[0]?.pay ?? null;
  return {
    id: r.id, date: r.date, venue: r.venue, kai: r.kai, day: r.day, raceNo: r.raceNo, name: r.name, grade: r.grade,
    course: r.course, startTime: r.startTime, postAt: r.postAt, headcount: r.headcount,
    hasEntries: !!(r.entries?.length || r.hasEntries), drawFixed: r.drawFixed !== false, hasResult: !!r.result?.confirmed,
    winner: r.result?.order?.find((o) => o.rank === 1)?.name || null,
    topPay: pay,
    favorite: r.entries?.find((e) => e.ninki === 1)?.name || r.favorite || null,
    predictionCount: preds.length, mine: preds.some((p) => p.userId === userId),
    comments: commentCount,
  };
}

// 開催日ごとのレース数と、いちばん格の高い重賞
export function summarizeDates(races) {
  const by = {};
  for (const r of races) {
    if (!r.date) continue;
    const d = (by[r.date] ||= { date: r.date, count: 0, top: null });
    d.count++;
    if (GRADE_RANK[r.grade] && (!d.top || GRADE_RANK[r.grade] < GRADE_RANK[d.top.grade])) d.top = { grade: r.grade, name: r.name };
  }
  return Object.values(by).sort((a, b) => a.date.localeCompare(b.date));
}

export const gradeRank = (g) => GRADE_RANK[g] || 9;

// トップ画面のデータ: 日付バー（1週間先まで）・選んだ日のレース・この先の大レース（別枠）
// summarize(r) はレースを一覧用に要約する関数
export function buildHome(all, qDate, today, summarize) {
  const weekEnd = addDays(today, 6);
  const dates = summarizeDates(all.filter((r) => r.date && r.date <= weekEnd));
  const date = String(qDate || dates.find((d) => d.date >= today)?.date || dates.at(-1)?.date || today);
  const races = all.filter((r) => r.date === date).sort((a, b) => a.id.localeCompare(b.id)).map(summarize);
  // G1 はこの先すべて、G2・G3 は1週間より先のもの（登録馬が出ているレースだけ）
  const ahead = all
    .filter((r) => r.date > today && r.date !== date && (r.entries?.length || r.hasEntries)
      && (r.grade === 'G1' || (r.date > weekEnd && gradeRank(r.grade) <= 3)))
    .sort((a, b) => a.date.localeCompare(b.date) || gradeRank(a.grade) - gradeRank(b.grade) || a.id.localeCompare(b.id))
    .slice(0, 8)
    .map(summarize);
  return { dates, date, races, ahead };
}
