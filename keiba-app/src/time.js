// 日本時間の扱い（サーバーのタイムゾーンに依存しない）
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});

export function jstParts(d = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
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

export const compactDate = (dateStr) => dateStr.replaceAll('-', '');
