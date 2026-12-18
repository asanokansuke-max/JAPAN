// netkeiba（race.netkeiba.com）の JRA レース情報を取得・解析する
//
// 解析（parse*）はネットワークに触れない純粋関数にしてあるので、
// ページの構造が変わったときは test/fixtures の HTML を差し替えて直せる。

import * as cheerio from 'cheerio';
import { config } from '../config.js';
import { postAtIso } from '../time.js';

const BASE = 'https://race.netkeiba.com';

export const VENUES = {
  '01': '札幌', '02': '函館', '03': '福島', '04': '新潟', '05': '東京',
  '06': '中山', '07': '中京', '08': '京都', '09': '阪神', '10': '小倉',
};

export const urls = {
  raceList: (yyyymmdd) => `${BASE}/top/race_list_sub.html?kaisai_date=${yyyymmdd}`,
  shutuba: (id) => `${BASE}/race/shutuba.html?race_id=${id}`,
  // action=init は発売前でも予想オッズ（status: yoso）を返すことがある。update は発売中の差分用
  odds: (id, action = 'init') => `${BASE}/api/api_get_jra_odds.html?race_id=${id}&type=1&action=${action}`,
  result: (id) => `${BASE}/race/result.html?race_id=${id}`,
  past: (id) => `${BASE}/race/shutuba_past.html?race_id=${id}`,
  horse: (horseId) => `https://db.netkeiba.com/horse/${horseId}/`,
  pedigree: (horseId) => `https://db.netkeiba.com/horse/ped/${horseId}/`,
  pastRace: (raceId) => `https://db.netkeiba.com/race/${raceId}/`,
  jockey: (id) => `https://db.netkeiba.com/jockey/${id}/`,
  page: (id) => `${BASE}/race/shutuba.html?race_id=${id}`,
};

// race_id = 年(4) + 場(2) + 回(2) + 日(2) + R(2)
export function parseRaceId(id) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(id || '');
  if (!m) return null;
  return {
    id, year: m[1], venueCode: m[2], venue: VENUES[m[2]] || `場${m[2]}`,
    kai: Number(m[3]), day: Number(m[4]), raceNo: Number(m[5]),
  };
}

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const toNum = (s) => {
  const n = Number(String(s ?? '').replace(/[,円\s]/g, ''));
  return Number.isFinite(n) && String(s ?? '').trim() !== '' ? n : null;
};

function gradeFromClass(cls = '') {
  const m = /Icon_GradeType(\d+)/.exec(cls);
  if (!m) return '';
  return { 1: 'G1', 2: 'G2', 3: 'G3', 15: 'L', 16: '3勝', 17: '2勝', 18: '1勝' }[m[1]] || '';
}

function parseCourse(text) {
  const m = /(芝|ダ|障)[^\d]{0,6}(\d{3,4})m/.exec(text || '');
  if (!m) return {};
  return { surface: m[1] === 'ダ' ? 'ダート' : m[1] === '障' ? '障害' : '芝', distance: Number(m[2]), course: `${m[1]}${m[2]}m` };
}

// ---------- 開催日のレース一覧 ----------
export function parseRaceList(html, date) {
  const $ = cheerio.load(html);
  const races = new Map();

  $('li.RaceList_DataItem, li[class*="RaceList_DataItem"]').each((_, li) => {
    const $li = $(li);
    const href = $li.find('a[href*="race_id="]').first().attr('href') || '';
    const id = (/race_id=(\d{12})/.exec(href) || [])[1];
    const info = parseRaceId(id);
    if (!info) return;
    const long = clean($li.find('.RaceList_ItemLong').text());
    const time = (/(\d{1,2}:\d{2})/.exec(clean($li.find('.RaceList_Itemtime').text())) || [])[1] || '';
    const headcount = toNum((/(\d+)頭/.exec(clean($li.find('.RaceList_Itemnumber').text())) || [])[1]);
    const gradeEl = $li.find('[class*="Icon_GradeType"]').first();
    races.set(id, {
      ...info,
      date,
      name: clean($li.find('.ItemTitle').first().text()) || `${info.raceNo}R`,
      grade: gradeFromClass(gradeEl.attr('class')),
      startTime: time,
      postAt: postAtIso(date, time),
      headcount,
      ...parseCourse(long),
    });
  });

  // 構造が変わっていても race_id だけは拾っておく
  if (races.size === 0) {
    $('a[href*="race_id="]').each((_, a) => {
      const id = (/race_id=(\d{12})/.exec($(a).attr('href') || '') || [])[1];
      const info = parseRaceId(id);
      if (info && !races.has(id)) races.set(id, { ...info, date, name: `${info.raceNo}R` });
    });
  }
  return [...races.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// 騎手名: 出馬表の文字は3〜4文字に切られる（デムーロ→デムー）ので、リンクの title の方が長ければそちらを使う
function jockeyName($td) {
  const text = clean($td.text());
  const title = clean($td.find('a').first().attr('title') || '');
  const mark = (/^[▲△☆◇★]/.exec(text) || [''])[0]; // 減量騎手の印は残す
  return title && title.length > text.replace(/^[▲△☆◇★]/, '').length ? `${mark}${title}` : text;
}

// 騎手のページの ID（https://db.netkeiba.com/jockey/result/recent/01126/ など）
const jockeyIdOf = (href) => (/\/jockey\/(?:result\/(?:recent\/)?)?(\w{4,6})\b/.exec(href || '') || [])[1] || undefined;

// ---------- 出馬表 ----------
export function parseShutuba(html, id) {
  const $ = cheerio.load(html);
  const info = parseRaceId(id) || { id };
  const nameEl = $('.RaceName').first();
  const data1 = clean($('.RaceData01').first().text());
  const data2 = clean($('.RaceData02').first().text());
  const time = (/(\d{1,2}:\d{2})\s*発走/.exec(data1) || [])[1] || '';
  const dateHref = $('#RaceList_DateList .Active a, dd.Active a').first().attr('href') || '';
  const d = (/kaisai_date=(\d{4})(\d{2})(\d{2})/.exec(dateHref) || []);
  const date = d[1] ? `${d[1]}-${d[2]}-${d[3]}` : undefined;

  // オッズの列: 発売前は見出しが「予想オッズ」（枠順確定前でも馬名ごとに出る）
  let oddsCol = -1;
  let oddsHead = '';
  $('tr.Header, thead tr').each((_, tr) => {
    if (oddsCol >= 0) return;
    let col = 0;
    $(tr).find('th, td').each((__, th) => {
      const t = clean($(th).text());
      if (oddsCol < 0 && /オッズ/.test(t)) { oddsCol = col; oddsHead = t; }
      col += Number($(th).attr('colspan')) || 1;
    });
  });
  const yoso = /予想/.test(oddsHead);
  const cellAt = ($tr, index) => {
    let col = 0;
    let hit = null;
    $tr.children('td, th').each((_, td) => {
      if (hit) return;
      const span = Number($(td).attr('colspan')) || 1;
      if (index >= col && index < col + span) hit = $(td);
      col += span;
    });
    return hit;
  };
  const oddsOf = ($tr) => {
    let v = toNum(clean($tr.find('.Popular span, td.Popular').first().text()));
    if ((v == null || v <= 0) && oddsCol >= 0) v = toNum(clean(cellAt($tr, oddsCol)?.text()));
    return v != null && v > 0 ? v : null;
  };
  // オッズ欄の <span id="odds-1_8">: オッズAPIの馬の番号（枠順確定前は仮の番号、確定後は馬番）
  const oddsKeyOf = ($tr) => toNum((/odds-1_(\d+)/.exec($tr.find('[id^="odds-1_"]').first().attr('id') || '') || [])[1]) ?? undefined;

  const entries = [];
  $('tr.HorseList').each((_, tr) => {
    const $tr = $(tr);
    const tds = $tr.find('td');
    const byClass = (re) => tds.filter((_, td) => re.test($(td).attr('class') || '')).first();
    // Waku1 のような番号付きクラスだけでなく、Waku / Waku Txt_C も対象にする。
    const wakuTd = byClass(/\bWaku\d*\b/);
    const umabanTd = byClass(/\bUmaban\d*\b/);
    const wakuClassNo = /\bWaku(\d+)\b/.exec(wakuTd.attr('class') || '');
    const waku = toNum(clean(wakuTd.text())) ?? (wakuClassNo ? Number(wakuClassNo[1]) : null);
    const umaban = toNum(clean(umabanTd.text()));
    const name = clean($tr.find('.HorseName a').first().text() || $tr.find('.HorseName').first().text());
    if (!name) return;
    const barei = $tr.find('td.Barei').first();
    const odds = oddsOf($tr);
    const horseHref = $tr.find('.HorseName a, a[href*="/horse/"]').first().attr('href') || '';
    entries.push({
      waku, umaban, name,
      horseId: (/\/horse\/(\w+)/.exec(horseHref) || [])[1],
      sexAge: clean(barei.text()),
      weight: toNum(clean(barei.next('td').text())),
      jockey: jockeyName($tr.find('td.Jockey')),
      jockeyId: jockeyIdOf($tr.find('td.Jockey a').first().attr('href')),
      trainer: clean($tr.find('td.Trainer').text()).replace(/^(美浦|栗東|地方|海外)\s*/, ''),
      bodyWeight: clean($tr.find('td.Weight').text()),
      odds,
      oddsKey: oddsKeyOf($tr),
      ninki: toNum(clean($tr.find('.Popular_Ninki, td.Popular_Ninki').first().text())),
      scratched: /Cancel/.test($tr.attr('class') || '') || /取消|除外/.test($tr.text()),
    });
  });

  // 枠順確定前の「登録馬」表などで HorseList の行が無いとき：馬へのリンクがある行を拾う
  if (!entries.length) {
    const seen = new Set();
    $('tr').each((_, tr) => {
      const $tr = $(tr);
      const a = $tr.find('a[href*="/horse/"]').first();
      const name = clean(a.text());
      const horseId = (/\/horse\/(\w+)/.exec(a.attr('href') || '') || [])[1];
      if (!name || seen.has(horseId || name)) return;
      seen.add(horseId || name);
      const text = clean($tr.text());
      entries.push({
        waku: null, umaban: null, name, horseId,
        sexAge: (/([牡牝セ騸])\s*(\d{1,2})/.exec(text) || []).slice(1).join('') || '',
        weight: null,
        jockey: clean($tr.find('a[href*="/jockey/"]').first().text()),
        jockeyId: jockeyIdOf($tr.find('a[href*="/jockey/"]').first().attr('href')),
        trainer: clean($tr.find('a[href*="/trainer/"]').first().text()),
        bodyWeight: '', odds: oddsOf($tr), oddsKey: oddsKeyOf($tr), ninki: null, scratched: /取消|除外|回避/.test(text),
      });
    });
  }

  // 人気が出ていない（予想オッズなど）ときは、オッズの低い順に数える
  if (entries.some((e) => e.odds) && !entries.some((e) => e.ninki)) {
    [...entries].filter((e) => e.odds && !e.scratched).sort((a, b) => a.odds - b.odds).forEach((e, i) => { e.ninki = i + 1; });
  }

  return {
    ...info,
    date,
    oddsKind: entries.some((e) => e.odds) ? (yoso ? 'yoso' : 'live') : undefined,
    name: clean(nameEl.clone().children('span').remove().end().text()) || undefined,
    grade: gradeFromClass($('.RaceName [class*="Icon_GradeType"]').first().attr('class')) || undefined,
    startTime: time || undefined,
    postAt: date && time ? postAtIso(date, time) : undefined,
    weather: (/天候\s*[:：]\s*([^\s/]+)/.exec(data1) || [])[1],
    baba: (/馬場\s*[:：]\s*([^\s/]+)/.exec(data1) || [])[1],
    conditions: data2 || undefined,
    ...parseCourse(data1),
    headcount: entries.length || undefined,
    entries,
  };
}

// ---------- 単勝オッズ（JSON API） ----------
export function parseOdds(json) {
  let obj = json;
  if (typeof json === 'string') {
    try { obj = JSON.parse(json); } catch (e) { return null; } // 発売前などで JSON 以外が返ることがある
  }
  const o = obj?.data?.odds;
  const win = o?.['1'] || o?.[1] || o?.b1 || o?.tan;
  if (!win || typeof win !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(win)) {
    const umaban = Number(k);
    const arr = Array.isArray(v) ? v : [];
    const odds = toNum(arr[0]);
    out[umaban] = { odds: odds && odds > 0 ? odds : null, ninki: toNum(arr[2]) };
  }
  return { status: obj.status, odds: out };
}

// ---------- 結果と払戻 ----------
const PAYOUT_TYPES = {
  単勝: 'tansho', 複勝: 'fukusho', 枠連: 'wakuren', 馬連: 'umaren', ワイド: 'wide',
  馬単: 'umatan', '3連複': 'sanrenpuku', '三連複': 'sanrenpuku', '3連単': 'sanrentan', '三連単': 'sanrentan',
};
const PICKS = { tansho: 1, fukusho: 1, wakuren: 2, umaren: 2, wide: 2, umatan: 2, sanrenpuku: 3, sanrentan: 3 };

function splitBr($, el) {
  const html = $(el).html() || '';
  return html.split(/<br\s*\/?>/i).map((h) => clean(cheerio.load(`<div>${h}</div>`, null, false).root().text())).filter(Boolean);
}

// 1つのセルに複数の値（<br> 区切り、または <span> が複数）が入っているとき、値ごとに分ける
function cellValues($, el) {
  const spans = $(el).find('span').map((_, s) => clean($(s).text())).get().filter(Boolean);
  const byBr = splitBr($, el);
  return spans.length > byBr.length ? spans : byBr;
}

export function parseResult(html) {
  const $ = cheerio.load(html);
  const table = $('#All_Result_Table').length ? $('#All_Result_Table') : $('table.RaceTable01').first();
  const headers = table.find('tr').first().find('th, td').map((_, th) => clean($(th).text())).get();
  const col = (label) => headers.findIndex((h) => h.replace(/\s/g, '').startsWith(label));
  const idx = {
    rank: col('着順'), waku: col('枠'), umaban: col('馬番'), name: col('馬名'), time: col('タイム'),
    margin: col('着差'), ninki: col('人気'), odds: col('単勝'), last3f: col('後3F'), jockey: col('騎手'),
  };

  const order = [];
  table.find('tr').slice(1).each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 4) return;
    const cell = (i) => (i >= 0 ? clean($(tds[i]).text()) : '');
    const rankText = cell(idx.rank);
    const umaban = toNum(cell(idx.umaban));
    if (!umaban) return;
    order.push({
      rank: toNum(rankText), rankText, waku: toNum(cell(idx.waku)), umaban,
      name: cell(idx.name), jockey: cell(idx.jockey), time: cell(idx.time), margin: cell(idx.margin),
      ninki: toNum(cell(idx.ninki)), odds: toNum(cell(idx.odds)), last3f: cell(idx.last3f),
    });
  });

  const payouts = {};
  $('.Payout_Detail_Table tr, table.pay_table_01 tr').each((_, tr) => {
    const $tr = $(tr);
    const label = clean($tr.find('th').first().text()).replace(/\s/g, '');
    const type = PAYOUT_TYPES[label];
    if (!type) return;
    const k = PICKS[type];
    const resultTd = $tr.find('td.Result, td').first();
    const pays = cellValues($, $tr.find('td.Payout').length ? $tr.find('td.Payout') : $tr.find('td').eq(1)).map(toNum).filter((n) => n);
    const ninkis = cellValues($, $tr.find('td.Ninki').length ? $tr.find('td.Ninki') : $tr.find('td').eq(2)).map((s) => toNum((/(\d+)/.exec(s) || [])[1]));

    // 馬番の組み合わせ: <ul>/<div> ごと、なければ <br> ごと、なければ数字を k 個ずつ
    let groups = resultTd.children('ul, div').map((_, g) => [clean($(g).text()).match(/\d+/g) || []]).get();
    if (groups.length !== pays.length) groups = splitBr($, resultTd).map((s) => s.match(/\d+/g) || []);
    if (groups.length !== pays.length || groups.some((g) => g.length !== k)) {
      const nums = resultTd.find('span').length
        ? resultTd.find('span').map((_, s) => clean($(s).text())).get().filter((s) => /^\d+$/.test(s))
        : clean(resultTd.text()).match(/\d+/g) || [];
      groups = [];
      for (let i = 0; i + k <= nums.length; i += k) groups.push(nums.slice(i, i + k));
    }
    payouts[type] = (payouts[type] || []).concat(
      pays.map((pay, i) => ({ combo: (groups[i] || []).map(Number), pay, ninki: ninkis[i] ?? null }))
        .filter((p) => p.combo.length === k),
    );
  });

  return { order, payouts, confirmed: order.length > 0 && Object.keys(payouts).length > 0 };
}

// ---------- 近5走（馬柱） ----------
const BABA = { 良: '良', 稍: '稍重', 稍重: '稍重', 重: '重', 不: '不良', 不良: '不良' };

// 過去1走ぶんのセルを読む。クラス名に頼りすぎず、文字の並びから拾う
export function parsePastCell($, td) {
  const $td = $(td);
  const part = (cls) => clean($td.find(cls).first().text());
  const all = clean($td.text());
  if (!all || /^(休養|-+)$/.test(all)) return null;
  const d1 = part('.Data01') || all;
  const date = (/(\d{4})[./](\d{1,2})[./](\d{1,2})/.exec(d1) || []);
  if (!date[1]) return null;
  const venue = (/\d{4}[./]\d{1,2}[./]\d{1,2}\s*([^\s\d]+)/.exec(d1) || [])[1] || '';
  const numText = clean($td.find('.Data01 .Num, .Num').first().text());
  const rankText = numText || (/(\d{1,2}|中止|除外|取消|失格)\s*$/.exec(d1) || [])[1] || '';
  const d3 = part('.Data03') || all;
  const d5 = part('.Data05') || all;
  const d6 = part('.Data06') || all;
  const d7 = part('.Data07');
  const course = /(芝|ダ|障)\s*(\d{3,4})/.exec(d5);
  const babaKey = (/(?:^|\s|\d)(良|稍重|稍|重|不良|不)(?:\s|$)/.exec(d5) || [])[1];
  const raceEl = $td.find('.Data02').first();
  const raceHref = $td.find('.Data02 a, a[href*="race"]').first().attr('href') || '';
  return {
    raceId: (/(?:race_id=|\/race\/)(\d{12})/.exec(raceHref) || [])[1] || '',
    date: `${date[1]}-${date[2].padStart(2, '0')}-${date[3].padStart(2, '0')}`,
    venue,
    race: clean(raceEl.find('a').first().text() || raceEl.text()) || '',
    grade: gradeFromClass(raceEl.find('[class*="Icon_GradeType"]').attr('class')) || '',
    rank: /^\d+$/.test(rankText) ? Number(rankText) : null,
    rankText,
    headcount: toNum((/(\d+)頭/.exec(d3) || [])[1]),
    umaban: toNum((/(\d+)番/.exec(d3) || [])[1]),
    ninki: toNum((/(\d+)人/.exec(d3) || [])[1]),
    jockey: (/\d+人\s+(\S+)/.exec(d3) || [])[1] || '',
    weight: toNum((/(\d{2}(?:\.\d)?)\s*$/.exec(d3) || [])[1]),
    course: course ? `${course[1]}${course[2]}` : '',
    time: (/(\d:\d{2}\.\d)/.exec(d5) || [])[1] || '',
    baba: babaKey ? BABA[babaKey] : '',
    passage: (/(\d{1,2}(?:-\d{1,2})+)/.exec(d6) || [])[1] || '',
    last3f: (/\((\d{2}\.\d)\)/.exec(d6) || [])[1] || '',
    bodyWeight: (/(\d{3}\([+-]?\d+\))/.exec(d6) || [])[1] || '',
    winner: d7 ? d7.replace(/\s*\([^)]*\)\s*$/, '') : '',
    margin: d7 ? (/\(([^)]*)\)\s*$/.exec(d7) || [])[1] || '' : '',
  };
}

// 返す形: { 馬番 または h:馬ID または n:馬名 → { name, horseId, past } }（枠順確定前は馬番が無い）
export function parsePast(html) {
  const $ = cheerio.load(html);
  const out = {};
  let rows = $('tr.HorseList');
  if (!rows.length) rows = $('tr').filter((_, tr) => $(tr).find('a[href*="/horse/"]').length > 0 && $(tr).find('td[class*="Past"], td.Rest').length > 0);
  rows.each((_, tr) => {
    const $tr = $(tr);
    const tds = $tr.find('td');
    const umabanTd = tds.filter((_, td) => /Umaban/.test($(td).attr('class') || '')).first();
    let umaban = toNum(clean(umabanTd.text()));
    if (!umaban) {
      // 枠・馬番の順に数字だけのセルが並ぶ
      const nums = tds.slice(0, 3).map((_, td) => clean($(td).text())).get().filter((t) => /^\d{1,2}$/.test(t));
      umaban = toNum(nums[1] ?? nums[0]);
    }
    const name = clean($tr.find('.Horse02 a, .Horse02, a[href*="/horse/"]').first().text());
    const horseId = (/\/horse\/(\w+)/.exec($tr.find('a[href*="/horse/"]').first().attr('href') || '') || [])[1];
    const key = umaban || (horseId ? `h:${horseId}` : name ? `n:${name}` : null);
    if (!key) return;
    const runs = $tr.find('td.Past, td.Rest, td[class*="Past"]').map((_, td) => parsePastCell($, td)).get().filter(Boolean).slice(0, 5);
    out[key] = { name, horseId, past: runs };
  });
  return out;
}

// ---------- 取得 ----------
function decode(buf, contentType = '') {
  let charset = (/charset=([\w-]+)/i.exec(contentType) || [])[1];
  if (!charset) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 2048));
    charset = (/charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
  }
  try {
    return new TextDecoder(charset.toLowerCase()).decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

export async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': config.userAgent, 'Accept-Language': 'ja' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return decode(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-type') || '');
}

export const source = {
  name: 'netkeiba',
  async raceList(date) {
    return parseRaceList(await fetchText(urls.raceList(date.replaceAll('-', ''))), date);
  },
  async shutuba(id) {
    return parseShutuba(await fetchText(urls.shutuba(id)), id);
  },
  async odds(id) {
    return parseOdds(await fetchText(urls.odds(id)));
  },
  async past(id) {
    return parsePast(await fetchText(urls.past(id)));
  },
  async result(id) {
    return parseResult(await fetchText(urls.result(id)));
  },
};

// ---------- 一覧に出ていない先の開催の race_id を推測する ----------
// 枠順確定前は netkeiba のレース一覧にまだ載らないことがあるので、
// 直近の開催（場・回・日目）から「次の開催日」の race_id を作る。
// 土日だけを数えるので、祝日開催や回の切り替わりでは外れることがある（外れた id は出馬表が空なので捨てる）。
const isWeekend = (date) => { const w = new Date(`${date}T12:00:00+09:00`).getUTCDay(); return w === 0 || w === 6; };

export function guessRaceIds(races, targetDate, { maxGapDays = 9, raceNos = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] } = {}) {
  if (!isWeekend(targetDate)) return [];
  // 場ごとに、target より前で一番新しい開催日
  const last = new Map();
  for (const r of races) {
    const info = parseRaceId(r.id);
    if (!info || !r.date || r.date >= targetDate) continue;
    const cur = last.get(info.venueCode);
    if (!cur || r.date > cur.date || (r.date === cur.date && info.day > cur.day)) last.set(info.venueCode, { date: r.date, year: info.year, kai: info.kai, day: info.day });
  }
  const ids = [];
  for (const [venue, l] of last) {
    const gap = (new Date(`${targetDate}T12:00:00+09:00`) - new Date(`${l.date}T12:00:00+09:00`)) / 86400000;
    if (gap < 1 || gap > maxGapDays) continue;
    let n = 0;
    for (let i = 1; i <= gap; i++) {
      const d = new Date(`${l.date}T12:00:00+09:00`);
      d.setUTCDate(d.getUTCDate() + i);
      const ds = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      if (isWeekend(ds)) n++;
    }
    const day = l.day + n;
    if (day > 12) continue;
    const year = targetDate.slice(0, 4) === l.year ? l.year : null;
    if (!year) continue;
    for (const no of raceNos) ids.push(`${year}${venue}${String(l.kai).padStart(2, '0')}${String(day).padStart(2, '0')}${String(no).padStart(2, '0')}`);
  }
  return ids.sort();
}

// ---------- この先の開催日のメイン（11R）の race_id ----------
// 有馬記念やホープフルSのように2週間先でも登録馬が出ているレースを拾うため、
// 場・回ごとに、分かっている最後の日目の続き（同じ回の残りの日）の11Rを並べる。日付は土日を数えた見込み。
export function lookaheadIds(races, today, { span = 6, raceNo = 11, recentDays = 10, horizonDays = 21 } = {}) {
  const ymd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const base = new Date(`${today}T12:00:00+09:00`).getTime();
  const from = ymd(new Date(base - recentDays * 86400000));
  const until = ymd(new Date(base + horizonDays * 86400000));
  const last = new Map();
  const known = new Set(races.map((r) => r.id));
  for (const r of races) {
    const info = parseRaceId(r.id);
    if (!info || !r.date || r.date < from) continue;
    const key = `${info.year}${info.venueCode}${String(info.kai).padStart(2, '0')}`;
    const cur = last.get(key);
    if (!cur || info.day > cur.day) last.set(key, { day: info.day, date: r.date });
  }
  const out = [];
  for (const [key, l] of last) {
    const d = new Date(`${l.date}T12:00:00+09:00`);
    let day = l.day;
    while (day < Math.min(l.day + span, 12)) {
      d.setUTCDate(d.getUTCDate() + 1);
      const ds = ymd(d);
      if (!isWeekend(ds)) continue;
      day++;
      const id = `${key}${String(day).padStart(2, '0')}${String(raceNo).padStart(2, '0')}`;
      if (!known.has(id) && ds > today && ds <= until) out.push({ id, date: ds });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// parsePast の結果から、出馬表の1頭ぶんを探す（馬番 → 馬ID → 馬名の順。馬番は馬名も合うときだけ）
export function pastFor(data, e) {
  const byNum = e.umaban != null ? data[e.umaban] : null;
  if (byNum && (!byNum.name || byNum.name === e.name)) return byNum;
  const list = Object.values(data);
  return (e.horseId && list.find((v) => v.horseId === e.horseId)) || list.find((v) => v.name === e.name) || null;
}

// ---------- 騎手のフルネーム（db.netkeiba.com/jockey/ID/） ----------
// 見出し（h1）か <title> から名前を読む。「(英字名)」や「 | netkeiba」などは落とす
export function parseJockeyName(html) {
  const $ = cheerio.load(html);
  const pick = (t) => clean(String(t || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s*[|｜].*$/, '')
    .replace(/の(騎手)?(成績|プロフィール|データ).*$/, '')
    .replace(/騎手$/, ''));
  for (const sel of ['.db_head_name h1', '.Name h1', 'h1']) {
    const t = pick($(sel).first().text());
    if (t && t.length <= 20 && !/netkeiba|競馬/.test(t)) return t;
  }
  const t = pick($('title').text());
  return t && t.length <= 20 && !/netkeiba|競馬/.test(t) ? t : null;
}
