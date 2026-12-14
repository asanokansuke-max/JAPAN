// 日本時間の扱い（サーバーのタイムゾーンや Intl に依存しない。日本は夏時間が無いので +9 時間で計算）
const pad = (n) => String(n).padStart(2, '0');

export function jstParts(d = new Date()) {
  const j = new Date(d.getTime() + 9 * 3600 * 1000);
  return {
    date: `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}`,
    time: `${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`,
  };
}

export const todayJst = () => jstParts().date;

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00+09:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return jstParts(d).date;
}

export function postAtIso(date, time) {
  if (!date || !/^\d{1,2}:\d{2}$/.test(time || '')) return null;
  const [h, m] = time.split(':');
  return new Date(`${date}T${h.padStart(2, '0')}:${m}:00+09:00`).toISOString();
}

export const compactDate = (dateStr) => dateStr.replace(/-/g, '');
