// GAS 版の設定（スクリプト プロパティで変更できる）
//   GROUP_PASSCODE  初回登録の合言葉（空なら URL を知っている人は誰でも登録できる）
//   ADMIN_NAMES     管理者にする名前（カンマ区切り。空なら最初に登録した人）
//   REVEAL          after-own（既定）| after-post | always
//   FETCH_ENABLED   0 で自動取得を止める
//   AI_ENABLED      0 で「AI予想」を止める
const prop = (k, d = '') => {
  const v = PropertiesService.getScriptProperties().getProperty(k);
  return v == null ? d : v;
};

export const config = {
  get groupPasscode() { return prop('GROUP_PASSCODE'); },
  get adminNames() { return prop('ADMIN_NAMES').split(',').map((s) => s.trim()).filter(Boolean); },
  get reveal() { return prop('REVEAL', 'after-own'); },
  get fetchEnabled() { return prop('FETCH_ENABLED', '1') !== '0'; },
  // GitHub Pages のアプリ版の URL（GAS の画面からの案内に使う。空なら案内しない）
  get appUrl() { return prop('APP_URL', 'https://asanokansuke-max.github.io/keiba-board/'); },
  get aiEnabled() { return prop('AI_ENABLED', '1') !== '0'; },
  fetchDelayMs: 1000, // リクエストの間隔（相手サーバーへの配慮）
  oddsIntervalMin: 10, // 発走3時間前からのオッズ更新間隔
  maxRequestsPerTick: 25,
  tickBudgetMs: 4.5 * 60 * 1000, // 1回の実行で取得に使う時間の上限（GAS は6分で打ち切られる）
  userAgent: '',
};
