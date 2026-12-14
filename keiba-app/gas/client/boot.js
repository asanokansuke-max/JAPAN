// GAS 版の起動チェック（本体より先に読む・古い書き方で）
// 10秒たっても「読み込み中」のままなら、どこで止まったかとサーバーの生の返事を画面に出す。
(function () {
  var kb = window.__kb = window.__kb || {};
  kb.errors = [];
  window.addEventListener('error', function (e) {
    kb.errors.push((e.message || 'エラー') + (e.lineno ? ' (' + e.lineno + '行目)' : ''));
  });
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function stuck() {
    var app = document.getElementById('app');
    return app && app.querySelector('.muted.center');
  }
  function show(lines) {
    var app = document.getElementById('app');
    if (!stuck() && !app.querySelector('#kb-diag')) return;
    app.innerHTML = '<div class="card" id="kb-diag"><h2>読み込みが止まっています</h2><p class="muted small">この画面をスクショして送ってください。</p>'
      + '<pre class="log" style="white-space:pre-wrap;font-size:12px">' + esc(lines.join('\n')) + '</pre>'
      + '<button class="btn primary" onclick="location.reload()">もう一度読み込む</button></div>';
  }
  setTimeout(function () {
    if (!stuck()) return;
    var lines = [
      '本体の起動: ' + (kb.started ? 'した' : 'していない'),
      'google.script.run: ' + (window.google && google.script && google.script.run ? 'ある' : '無い'),
      'サーバー呼び出し: 送信' + (kb.sent || 0) + '回 / 返事' + (kb.got || 0) + '回' + (kb.last ? '（最後: ' + kb.last + '）' : ''),
      kb.failed ? '失敗: ' + kb.failed : '',
      kb.errors.length ? '画面のエラー: ' + kb.errors.join(' / ') : '画面のエラー: なし',
      '端末: ' + navigator.userAgent,
    ].filter(Boolean);
    if (!kb.started && /EOF|end of input|Unexpected end/i.test(kb.errors.join(' '))) {
      lines.unshift('→ index.html が途中で切れています。貼り付け用ページの「コピー」で全体をコピーして、index に貼り直してください。', '');
    }
    show(lines.concat(['サーバーに直接問い合わせ中…']));
    try {
      google.script.run
        .withSuccessHandler(function (t) { show(lines.concat(['直接の返事: ' + String(t).slice(0, 400)])); })
        .withFailureHandler(function (e) { show(lines.concat(['直接の呼び出しが失敗: ' + ((e && e.message) || e)])); })
        .api(JSON.stringify({ method: 'GET', path: '/api/me', body: null, token: null }));
    } catch (e) {
      show(lines.concat(['直接の呼び出しができない: ' + e.message]));
    }
  }, 10000);
})();
