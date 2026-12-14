// デモ用データを作る（架空の馬・レース）。自動取得なしで画面を試すときに使う。
//   DATA_DIR=./demo-data npm run demo
//   DATA_DIR=./demo-data FETCH_ENABLED=0 npm start
// メンバー: たろう / はなこ / じろう（暗証番号はすべて 1234、たろうが管理者）
import crypto from 'node:crypto';
import { load, flush, getDb } from './store.js';
import { todayJst } from './time.js';
import { makeDemoData } from './demo-data.js';

load();
const db = getDb();
const demo = makeDemoData({ today: todayJst(), newId: () => crypto.randomBytes(8).toString('hex') });
for (const u of Object.values(demo.users)) {
  u.salt = crypto.randomBytes(16).toString('hex');
  u.pinHash = crypto.scryptSync('1234', u.salt, 32).toString('hex');
}
Object.assign(db, demo, { meta: { fetchLog: [], listFetchedAt: {} } });

flush();
console.log(`デモデータを作りました: レース ${Object.keys(db.races).length} 件、予想 ${Object.keys(db.predictions).length} 件`);
console.log('ログイン: たろう / はなこ / じろう（暗証番号 1234）');
