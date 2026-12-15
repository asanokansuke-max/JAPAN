// JRA 公式サイト（www.jra.go.jp）の「特別レース登録馬」を読む
//  - 特別レース（○○特別・ステークス・重賞）の登録馬が、おおむね2週間先まで載る
//  - ページは POST /JRADB/accessT.html に cname=... を送って取る。文字コードは Shift_JIS
//  - レースページの cname（pw03tde00 + 場2 + 回2 + 日2 + R2 + YYYYMMDD / チェックサム）は
//    netkeiba の race_id（YYYY + 場 + 回 + 日 + R）にそのまま置き換えられる
//  - 馬のリンク（pw01dud10 + 10桁）は netkeiba の馬IDと同じ番号
import * as cheerio from 'cheerio';
import { VENUES } from './netkeiba.js';

export const JRA_BASE = 'https://www.jra.go.jp';
export const jraUrls = {
  entry: `${JRA_BASE}/JRADB/accessT.html`,
  // 「特別レース登録馬」のレース選択ページ
  entryIndexCname: 'pw03trl00/29',
  top: `${JRA_BASE}/`,
  // 「出馬表」「レース結果」の開催選択ページ
  cardIndexCname: 'pw01dli00/F3',
  resultIndexCname: 'pw01sli00/AF',
};

// cname ごとに送り先が違う（出馬表 D・結果 S・登録馬 T・オッズ O）
export function jraAccessUrl(cname) {
  const k = /^pw01d/.test(cname) ? 'D' : /^pw01s/.test(cname) ? 'S' : /^pw15o/.test(cname) ? 'O' : 'T';
  return `${JRA_BASE}/JRADB/access${k}.html`;
}

// 出馬表・結果のページにある cname を拾う
//   開催日ごと: pw01drl10 / pw01srl10 + 場2 + 年4 + 回2 + 日2 + YYYYMMDD / CS
//   レースごと: pw01dde10 / pw01sde10 + 場2 + 年4 + 回2 + 日2 + R2 + YYYYMMDD / CS（→ netkeiba の race_id）
export function parseJraLinks(html) {
  const days = [];
  const cards = {}; // 出馬表（pw01dde）
  const results = {}; // レース結果（pw01sde）
  for (const m of String(html).matchAll(/pw01[ds]rl10(\d{2})(\d{4})(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})\/[0-9A-F]{2}/g)) {
    const c = m[0];
    if (!days.some((d) => d.cname === c)) days.push({ cname: c, date: `${m[5]}-${m[6]}-${m[7]}` });
  }
  for (const m of String(html).matchAll(/pw01([ds])de10(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})\d{8}\/[0-9A-F]{2}/g)) {
    (m[1] === 'd' ? cards : results)[`${m[3]}${m[2]}${m[4]}${m[5]}${m[6]}`] = m[0];
  }
  return { days, cards, results };
}

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const RACE_CNAME = /pw03tde00(\d{2})(\d{2})(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})\/[0-9A-F]{2}/;

function gradeOf($img) {
  const src = $img.attr('src') || '';
  const m = /icon_grade_(?:s_)?(j?g[123]|listed)/i.exec(src);
  if (!m) return '';
  const g = m[1].toLowerCase();
  if (g === 'listed') return 'L';
  return g.startsWith('j') ? `J・${g.slice(1).toUpperCase()}` : g.toUpperCase();
}

/** トップページから「特別レース登録馬」の cname を拾う（チェックサムが変わったとき用） */
export function findEntryIndexCname(html) {
  const m = /doAction\(\s*'\/JRADB\/accessT\.html'\s*,\s*'(pw03trl00\/[0-9A-F]{2})'/.exec(html || '');
  return m ? m[1] : null;
}

/** 特別レース登録馬の一覧 → [{ id, date, raceNo, venue, cname, name, grade }] */
export function parseJraEntryIndex(html) {
  const $ = cheerio.load(html || '');
  const out = [];
  const seen = new Set();
  $('a[onclick*="pw03tde00"]').each((_, a) => {
    const $a = $(a);
    const m = RACE_CNAME.exec($a.attr('onclick') || '');
    if (!m) return;
    const [cname, venueCode, kai, day, raceNo, y, mo, d] = m;
    const id = `${y}${venueCode}${kai}${day}${raceNo}`;
    if (seen.has(id)) return;
    seen.add(id);
    const name = clean($a.clone().children().remove().end().text());
    out.push({
      id, date: `${y}-${mo}-${d}`, raceNo: Number(raceNo), venue: VENUES[venueCode] || '', cname,
      name: name || undefined, grade: gradeOf($a.find('.grade_icon img').first()) || undefined,
    });
  });
  return out;
}

/** 特別レース登録馬のレースページ → 出走予定馬（枠順前） */
export function parseJraEntryRace(html, id) {
  const $ = cheerio.load(html || '');
  const dateText = clean($('.date_line .cell.date').first().text());
  const dm = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(dateText);
  const date = dm ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}` : undefined;
  const $name = $('.race_title .race_name').first();
  const courseText = clean($('.race_title .cell.course').first().text());
  const cm = /([\d,]{3,6})\s*メートル\s*（\s*(芝|ダート|障害)/.exec(courseText);
  const surface = cm ? cm[2] : undefined;
  const distance = cm ? Number(cm[1].replace(/,/g, '')) : undefined;
  const cls = [clean($('.race_title .cell.category').first().text()), clean($('.race_title .cell.class').first().text())].filter(Boolean).join(' ');
  const rule = [clean($('.race_title .cell.rule').first().text()), clean($('.race_title .cell.weight').first().text())].filter(Boolean).join(' ');

  const entries = [];
  const seen = new Set();
  $('td.horse').each((_, td) => {
    const $td = $(td);
    const a = $td.find('a').first();
    const name = clean(a.text() || $td.text());
    const horseId = (/pw01dud10(\d{10})/.exec(a.attr('href') || '') || [])[1];
    if (!name || seen.has(horseId || name)) return;
    seen.add(horseId || name);
    const w = Number(clean($td.siblings('td.weight').first().text()));
    entries.push({
      waku: null, umaban: null, name, horseId,
      sexAge: '', weight: Number.isFinite(w) && w > 0 ? w : null,
      jockey: '', jockeyId: undefined, trainer: '', bodyWeight: '',
      odds: null, ninki: null, scratched: false,
    });
  });

  const nums = $('.entry_num').map((_, p) => clean($(p).text())).get();
  return {
    id, date,
    name: clean($name.clone().children().remove().end().text()) || undefined,
    grade: gradeOf($name.find('.grade_icon img').first()) || undefined,
    surface, distance,
    course: cm ? `${surface === 'ダート' ? 'ダ' : surface === '障害' ? '障' : '芝'}${distance}m` : undefined,
    conditions: [cls, rule].filter(Boolean).join(' / ') || undefined,
    entryNote: nums.join(' ・ ') || undefined,
    headcount: entries.length || undefined,
    entries,
  };
}
