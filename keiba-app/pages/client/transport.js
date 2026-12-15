// GitHub Pages 版の通信: GAS の Web アプリ（doPost）に fetch で送る。
// text/plain で送ると「事前確認（preflight）」が要らず、GAS の返事はどこからでも読める。
import { installKbApi } from '../../gas/client/kb-api.js';

installKbApi(async (req) => {
  const res = await fetch(window.KB_GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: req,
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
});
