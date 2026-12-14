// 手動取得・動作確認用: サーバーを起動せずに取得を試す
//   npm run fetch -- list 2026-12-20        … その日のレース一覧
//   npm run fetch -- race 202609050611      … 出馬表・オッズ・結果
//   npm run fetch -- tick                    … 自動取得を1回分実行
import { load, flush, getDb } from './store.js';
import * as scheduler from './scheduler.js';
import { todayJst } from './time.js';

const [cmd, arg] = process.argv.slice(2);
load();
try {
  if (cmd === 'list') {
    const n = await scheduler.fetchRaceList(arg || todayJst());
    console.log(`${n} 件のレースを取得しました`);
  } else if (cmd === 'race') {
    await scheduler.fetchShutuba(arg);
    await scheduler.fetchOdds(arg).catch((e) => console.log('オッズ:', e.message));
    await scheduler.fetchPast(arg).catch((e) => console.log('近5走:', e.message));
    await scheduler.fetchResult(arg).catch((e) => console.log('結果:', e.message));
    const r = getDb().races[arg];
    console.log(`${r.venue}${r.raceNo}R ${r.name} ${r.course || ''} 出走 ${r.entries?.length || 0}頭 結果:${r.result?.confirmed ? '確定' : 'なし'}`);
    for (const e of r.entries || []) console.log(`  ${e.waku} ${String(e.umaban).padStart(2)} ${e.name} ${e.jockey} ${e.odds ?? '-'}  近走 ${(e.past || []).map((p) => p.rankText || '-').join('-')}`);
  } else if (cmd === 'tick') {
    console.log('予定:', scheduler.planJobs().slice(0, 20));
    await scheduler.tick();
    console.log(getDb().meta.fetchLog.slice(0, 10));
  } else {
    console.log('使い方: npm run fetch -- list YYYY-MM-DD | race <race_id> | tick');
  }
} catch (e) {
  console.error('取得に失敗しました:', e.message);
  process.exitCode = 1;
}
flush();
