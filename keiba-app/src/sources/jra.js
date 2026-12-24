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
  for (const m of String(html).matchAll(/pw01[ds]rl\d\d(\d{2})(\d{4})(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})\/[0-9A-F]{2}/g)) {
    const c = m[0];
    if (!days.some((d) => d.cname === c)) days.push({ cname: c, date: `${m[5]}-${m[6]}-${m[7]}` });
  }
  for (const m of String(html).matchAll(/pw01([ds])de\d\d(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})\d{8}\/[0-9A-F]{2}/g)) {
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

// ---------- レース結果（pw01sde10…）----------
// netkeiba の parseResult と同じ形 { order, payouts, confirmed } を返す
const JRA_PAYOUT = {
  単勝: 'tansho', 複勝: 'fukusho', 枠連: 'wakuren', 馬連: 'umaren', ワイド: 'wide',
  馬単: 'umatan', '3連複': 'sanrenpuku', '3連単': 'sanrentan',
};
const JRA_PICKS = { tansho: 1, fukusho: 1, wakuren: 2, umaren: 2, wide: 2, umatan: 2, sanrenpuku: 3, sanrentan: 3 };
const num = (s) => { const n = Number(String(s || '').replace(/[,，\s円]/g, '')); return Number.isFinite(n) && String(s || '').trim() !== '' ? n : null; };
// 全角数字 → 半角
const half = (s) => String(s || '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

export function parseJraResult(html) {
  const $ = cheerio.load(html || '');
  const order = [];
  $('table tbody tr').each((_, tr) => {
    const $tr = $(tr);
    const $place = $tr.children('td.place');
    if (!$place.length) return;
    const umaban = num(clean($tr.children('td.num').text()));
    if (!umaban) return;
    const rankText = clean($place.text());
    const wm = /枠(\d)/.exec($tr.children('td.waku').find('img').attr('alt') || '');
    order.push({
      rank: /^\d+$/.test(rankText) ? Number(rankText) : null, rankText,
      waku: wm ? Number(wm[1]) : null, umaban,
      name: clean($tr.children('td.horse').find('a').first().text() || $tr.children('td.horse').text()),
      jockey: clean($tr.children('td.jockey').text()), time: clean($tr.children('td.time').text()),
      margin: half(clean($tr.children('td.margin').text())),
      ninki: num(clean($tr.children('td.pop').text())), odds: null,
      last3f: clean($tr.children('td.f_time').text()),
    });
  });

  const payouts = {};
  $('.refund_area dl').each((_, dl) => {
    const $dl = $(dl);
    const type = JRA_PAYOUT[clean($dl.children('dt').text()).replace(/\s/g, '')];
    if (!type) return;
    const k = JRA_PICKS[type];
    $dl.find('.line').each((__, line) => {
      const $l = $(line);
      const combo = (clean($l.find('.num').first().text()).match(/\d+/g) || []).map(Number);
      const pay = num(clean($l.find('.yen').first().text()));
      const ninki = num((/(\d+)/.exec(clean($l.find('.pop').first().text())) || [])[1]);
      if (combo.length === k && pay) (payouts[type] ||= []).push({ combo, pay, ninki });
    });
  });

  // 単勝の払戻から1着馬の単勝オッズは分かる
  for (const p of payouts.tansho || []) {
    const o = order.find((x) => x.umaban === p.combo[0]);
    if (o) o.odds = p.pay / 100;
  }
  return { order, payouts, confirmed: order.length > 0 && Object.keys(payouts).length > 0 };
}

// ---------- JRA「過去のGⅠ成績」（/datafile/seiseki/g1/<コード>/result/<コード><年>.html） ----------
// G1 ごとのページのコード。netkeiba のレース名から引く（古い名前・略し方も拾う）
export const JRA_G1_CODES = [
  ['arima', /有馬記念/], ['hopeful', /ホープフル/], ['afs', /朝日杯/], ['hjf', /阪神ジュベナイル|阪神JF/],
  ['jcd', /チャンピオンズC|チャンピオンズカップ|ジャパンCダート|ジャパンカップダート/], ['jc', /ジャパンC|ジャパンカップ/],
  ['mile', /マイルCS|マイルチャンピオンシップ/], ['eliza', /エリザベス女王杯/], ['akiten', /天皇賞.?秋/], ['kikka', /菊花賞/],
  ['shuka', /秋華賞/], ['sprint', /スプリンターズ/], ['takara', /宝塚記念/], ['yasuda', /安田記念/], ['derby', /日本ダービー|東京優駿/],
  ['oaks', /オークス|優駿牝馬/], ['victoria', /ヴィクトリアマイル/], ['nmc', /NHKマイル/], ['haruten', /天皇賞.?春/],
  ['satsuki', /皐月賞/], ['ouka', /桜花賞/], ['osaka', /大阪杯/], ['takamatsu', /高松宮記念/], ['feb', /フェブラリー/],
  ['daishogai', /中山大障害/], ['ngj', /中山グランドジャンプ|中山GJ/],
];
export const jraG1Code = (name) => (JRA_G1_CODES.find(([, re]) => re.test(name || '')) || [])[0] || null;
export const jraG1Url = (code, year) => `${JRA_BASE}/datafile/seiseki/g1/${code}/result/${code}${year}.html`;

/**
 * 過去のGⅠの結果ページを読む。年によってページの作りが違うので、見出しの名前で列を探す。
 * 返り値 { date, rows: [{ rank, waku, umaban, name, sexAge, ninki, last3f, corner }] }（読めなければ rows は空）
 * corner は4コーナーの通過順（2018年以降のページだけ）
 */
export function parseJraG1Past(html) {
  const $ = cheerio.load(html || '');
  const text = clean($('body').text());
  const dm = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(text);
  const date = dm ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}` : null;
  let rows = [];
  $('table').each((_, table) => {
    if (rows.length) return;
    const $t = $(table);
    // 見出しの行（「着順」がある行）。入れ子の表は除く
    const $head = $t.find('tr').filter((__, tr) => $(tr).closest('table')[0] === table && /着順/.test(clean($(tr).children('th, td').first().text()))).first();
    if (!$head.length) return;
    const col = {};
    let i = 0;
    $head.children('th, td').each((__, c) => {
      const label = clean($(c).text()).replace(/\s/g, '');
      const span = Number($(c).attr('colspan')) || 1;
      if (/^着順/.test(label)) col.rank = i;
      else if (label === '枠') col.waku = i;
      else if (label === '馬番') col.umaban = i;
      else if (label === '馬名') col.name = i;
      else if (label === '性齢') col.sexAge = i;
      else if (/人気/.test(label)) col.ninki = i;
      else if (/上り/.test(label)) col.last3f = i;
      else if (/コーナー/.test(label)) col.corner = i;
      i += span;
    });
    if (col.rank == null || col.umaban == null) return;
    const out = [];
    $t.find('tr').each((__, tr) => {
      if ($(tr).closest('table')[0] !== table || tr === $head[0]) return;
      const cells = [];
      $(tr).children('td').each((___, td) => { const span = Number($(td).attr('colspan')) || 1; for (let k = 0; k < span; k++) cells.push($(td)); });
      const at = (k) => (k == null ? null : cells[k]);
      const umaban = num(clean(at(col.umaban)?.text()));
      if (!umaban) return;
      const rankText = clean(at(col.rank)?.text());
      const wakuCell = at(col.waku);
      const wm = /(\d)/.exec(wakuCell?.find('img').attr('alt') || '') || /(\d)/.exec(clean(wakuCell?.text()));
      const $name = at(col.name)?.clone();
      $name?.find('.icon, img').remove();
      const corners = col.corner != null ? at(col.corner)?.find('li').map((____, li) => num(clean($(li).text()))).get().filter(Boolean) : [];
      out.push({
        rank: /^\d+$/.test(rankText) ? Number(rankText) : null,
        waku: wm ? Number(wm[1]) : null,
        umaban,
        name: clean($name?.text()),
        sexAge: half(clean(at(col.sexAge)?.text())),
        ninki: num(clean(at(col.ninki)?.text())),
        last3f: clean(at(col.last3f)?.text()) || '',
        corner: corners?.length ? corners.at(-1) : null,
      });
    });
    rows = out;
  });
  // 古い年のページは枠の欄が無いので、馬番と頭数から決める（JRA の枠の決め方: 外の枠から2頭・3頭になる）
  if (rows.length && rows.some((r) => r.waku == null)) {
    const n = Math.max(...rows.map((r) => r.umaban));
    for (const r of rows) if (r.waku == null) r.waku = wakuOf(r.umaban, n);
  }
  return { date, rows };
}

/** 馬番 → 枠番（頭数 n のとき）。8頭以下は馬番と同じ */
export function wakuOf(umaban, n) {
  if (!umaban || !n) return null;
  if (n <= 8) return umaban;
  const base = Math.floor(n / 8);
  const extra = n % 8;
  let at = 0;
  for (let w = 1; w <= 8; w++) {
    at += base + (w > 8 - extra ? 1 : 0);
    if (umaban <= at) return w;
  }
  return 8;
}

/**
 * JRA 公式の「出馬表」（POST /JRADB/accessD.html cname=pw01dde…）を読む。
 * 枠順が決まると、枠・馬番・騎手・斤量が載る（netkeiba より早いことがある）。
 * レース名・コースなどは「特別レース登録馬」と同じ作りなので parseJraEntryRace を使う。
 */
export function parseJraCard(html, id) {
  const base = parseJraEntryRace(html, id);
  const $ = cheerio.load(html || '');
  const entries = [];
  $('table tbody tr').each((_, tr) => {
    const $tr = $(tr);
    const $horse = $tr.children('td.horse');
    if (!$horse.length) return;
    const a = $horse.find('.name a').first().length ? $horse.find('.name a').first() : $horse.find('a').first();
    const name = clean(a.text());
    if (!name) return;
    const wm = /枠(\d)/.exec($tr.children('td.waku').find('img').attr('alt') || '');
    const $num = $tr.children('td.num').clone();
    $num.find('span, img').remove();
    const umaban = num(clean($num.text()));
    const $j = $tr.children('td.jockey');
    const sexAge = half((clean($j.find('.age').first().text()).split('/')[0] || '').trim());
    const w = Number((clean($j.find('.weight').first().text()).match(/\d+(?:\.\d)?/) || [])[0]);
    const rowText = clean($tr.text());
    entries.push({
      waku: wm ? Number(wm[1]) : null, umaban: umaban || null, name,
      horseId: (/pw01dud\d{2}(\d{10})/.exec(a.attr('href') || '') || [])[1],
      sexAge, weight: Number.isFinite(w) && w > 0 ? w : null,
      jockey: clean($j.find('p.jockey').first().text()), jockeyId: undefined, trainer: clean($horse.find('.trainer a').first().text()), bodyWeight: '',
      odds: null, ninki: null, scratched: /出走取消|競走除外|取消/.test(rowText),
    });
  });
  return { ...base, entries, headcount: entries.filter((e) => !e.scratched).length || undefined };
}
