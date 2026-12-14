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
  odds: (id) => `${BASE}/api/api_get_jra_odds.html?race_id=${id}&type=1&action=update`,
  result: (id) => `${BASE}/race/result.html?race_id=${id}`,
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

  const entries = [];
  $('tr.HorseList').each((_, tr) => {
    const $tr = $(tr);
    const tds = $tr.find('td');
    const byClass = (re) => tds.filter((_, td) => re.test($(td).attr('class') || '')).first();
    const waku = toNum(clean(byClass(/^Waku\d|\bWaku\d/).text()));
    const umaban = toNum(clean(byClass(/Umaban/).text()));
    const name = clean($tr.find('.HorseName a').first().text() || $tr.find('.HorseName').first().text());
    if (!name) return;
    const barei = $tr.find('td.Barei').first();
    const odds = toNum(clean($tr.find('.Popular span, td.Popular').first().text()));
    entries.push({
      waku, umaban, name,
      sexAge: clean(barei.text()),
      weight: toNum(clean(barei.next('td').text())),
      jockey: clean($tr.find('td.Jockey').text()),
      trainer: clean($tr.find('td.Trainer').text()).replace(/^(美浦|栗東|地方|海外)\s*/, ''),
      bodyWeight: clean($tr.find('td.Weight').text()),
      odds,
      ninki: toNum(clean($tr.find('.Popular_Ninki, td.Popular_Ninki').first().text())),
      scratched: /Cancel/.test($tr.attr('class') || '') || /取消|除外/.test($tr.text()),
    });
  });

  return {
    ...info,
    date,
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
  const obj = typeof json === 'string' ? JSON.parse(json) : json;
  const win = obj?.data?.odds?.['1'] || obj?.data?.odds?.[1];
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
  async result(id) {
    return parseResult(await fetchText(urls.result(id)));
  },
};
