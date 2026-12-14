// 一覧画面用の要約（サーバーとプレビューで共用）

const GRADE_RANK = { G1: 1, G2: 2, G3: 3, L: 4 };

export function summarizeRace(r, preds, userId, commentCount = 0) {
  const pay = r.result?.payouts?.sanrentan?.[0]?.pay ?? null;
  return {
    id: r.id, date: r.date, venue: r.venue, kai: r.kai, day: r.day, raceNo: r.raceNo, name: r.name, grade: r.grade,
    course: r.course, startTime: r.startTime, postAt: r.postAt, headcount: r.headcount,
    hasEntries: !!(r.entries?.length || r.hasEntries), hasResult: !!r.result?.confirmed,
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
