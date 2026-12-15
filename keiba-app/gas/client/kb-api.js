// 画面の api() が使う通信の共通部分。send(要求の JSON 文字列) → 返事の文字列 を渡して作る。
//  - GAS の画面では google.script.run、GitHub Pages の画面では fetch で GAS に送る。
const KEY = 'keiba-board-token';
const store = {
  get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* 保存できない端末 */ } },
  del() { try { localStorage.removeItem(KEY); } catch (e) { /* 同上 */ } },
};

export function installKbApi(send) {
  const diag = (window.__kb ||= {});
  window.KB_API = async (method, path, body) => {
    diag.sent = (diag.sent || 0) + 1;
    diag.last = `${method} ${path}`;
    let res;
    try {
      const text = await send(JSON.stringify({ method, path, body: body || null, token: store.get() }));
      diag.got = (diag.got || 0) + 1;
      try { res = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { res = { status: 500, data: { error: `サーバーの返事が読めません: ${String(text).slice(0, 200)}` } }; }
    } catch (e) {
      diag.failed = String((e && e.message) || e);
      return { status: 500, data: { error: '通信に失敗しました。電波の良いところでもう一度お試しください' } };
    }
    if (res?.data?.token) store.set(res.data.token);
    if (path === '/api/logout' || (res?.status === 401 && path !== '/api/login')) store.del();
    return res;
  };
}
