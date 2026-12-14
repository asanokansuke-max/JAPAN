// 設定（環境変数で上書きできる）
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  root,
  port: num(process.env.PORT, 3000),
  dataDir: process.env.DATA_DIR || path.join(root, 'data'),
  // 仲間だけが登録できるようにする合言葉（初回登録のときだけ聞かれる）
  groupPasscode: process.env.GROUP_PASSCODE || '',
  // 管理者にする名前（カンマ区切り）。未指定なら最初に登録した人が管理者
  adminNames: (process.env.ADMIN_NAMES || '').split(',').map((s) => s.trim()).filter(Boolean),
  // 他の人の予想を見せるタイミング: after-own（自分が予想を登録したら）/ after-post（発走後）/ always
  reveal: process.env.REVEAL || 'after-own',
  // 自動取得
  fetchEnabled: process.env.FETCH_ENABLED !== '0',
  fetchDelayMs: num(process.env.FETCH_DELAY_MS, 1500), // リクエストの間隔（相手サーバーへの配慮）
  oddsIntervalMin: num(process.env.ODDS_INTERVAL_MIN, 10), // 発走3時間前からのオッズ更新間隔
  maxRequestsPerTick: num(process.env.MAX_REQUESTS_PER_TICK, 20),
  userAgent: process.env.FETCH_USER_AGENT || 'keiba-yosou-app/0.1 (private, low-frequency)',
};
