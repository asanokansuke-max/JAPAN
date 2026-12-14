// GAS 版の通信: 画面の api() を google.script.run に置き換える
const KEY = 'keiba-board-token';
const store = {
  get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* 保存できない端末 */ } },
  del() { try { localStorage.removeItem(KEY); } catch (e) { /* 同上 */ } },
};

const diag = (window.__kb ||= {});

window.KB_API = (method, path, body) => new Promise((resolve) => {
  diag.sent = (diag.sent || 0) + 1;
  diag.last = `${method} ${path}`;
  google.script.run
    .withSuccessHandler((text) => {
      diag.got = (diag.got || 0) + 1;
      let res;
      try { res = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { res = { status: 500, data: { error: `サーバーの返事が読めません: ${String(text).slice(0, 200)}` } }; }
      if (res?.data?.token) store.set(res.data.token);
      if (path === '/api/logout' || (res?.status === 401 && path !== '/api/login')) store.del();
      resolve(res);
    })
    .withFailureHandler((e) => { diag.failed = String((e && e.message) || e); resolve({ status: 500, data: { error: (e && e.message) || '通信に失敗しました。電波の良いところでもう一度お試しください' } }); })
    .api(JSON.stringify({ method, path, body: body || null, token: store.get() }));
});
