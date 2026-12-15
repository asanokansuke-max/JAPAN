// GAS 版の通信: 画面の api() を google.script.run に置き換える
import { installKbApi } from './kb-api.js';

installKbApi((req) => new Promise((resolve, reject) => {
  google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).api(req);
}));
