'use strict';
/* WebWii visible log: captures console + page errors from the very start
   (loaded in <head>, before the emulator module) and shows them in an
   always-visible panel with a big Copy log button. Worker status/errors
   reach here via setStatus()/console in src/app.js and the adapter. */
(function () {
  var MAX = 600;
  var lines = [];        // {t, level, msg, count}
  var startedAt = Date.now();
  var stateText = 'not started yet';

  function stamp() {
    var s = ((Date.now() - startedAt) / 1000).toFixed(1);
    return '+' + s + 's';
  }
  function fmtArg(a) {
    if (a instanceof Error) return a.stack || (a.name + ': ' + a.message);
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }
  function add(level, msg) {
    msg = String(msg == null ? '' : msg).trim();
    if (!msg) return;
    var last = lines[lines.length - 1];
    if (last && last.level === level && last.msg === msg) { last.count++; scheduleRender(); return; }
    lines.push({ t: stamp(), level: level, msg: msg, count: 1 });
    if (lines.length > MAX) lines.splice(0, lines.length - MAX);
    scheduleRender();
  }
  function text() {
    var head = [
      'WebWii log — ' + new Date().toISOString(),
      'page: ' + location.href,
      'browser: ' + navigator.userAgent,
      'crossOriginIsolated: ' + !!window.crossOriginIsolated +
        ' · WebGPU: ' + !!navigator.gpu +
        ' · SharedArrayBuffer: ' + (typeof SharedArrayBuffer !== 'undefined'),
      'state: ' + stateText,
      '---'
    ];
    return head.concat(lines.map(function (l) {
      return '[' + l.t + '] ' + l.level.toUpperCase() + ' ' + l.msg +
        (l.count > 1 ? '  (x' + l.count + ')' : '');
    })).join('\n');
  }

  var view = null, stateEl = null, banner = null;
  // gpu51: render() rebuilds up to 600 lines + forces layout (scrollHeight).
  // Worker status floods made that a main-thread tax Shubin's page doesn't
  // pay. Batch to 4x/s; copy text() always reads the full lines array.
  var renderTimer = null, lastRenderAt = 0;
  function scheduleRender() {
    if (renderTimer) return;
    var wait = Math.max(0, 250 - (Date.now() - lastRenderAt));
    renderTimer = setTimeout(function () { renderTimer = null; render(); }, wait);
  }
  function render() {
    lastRenderAt = Date.now();
    if (!view) return;
    var nearBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 60;
    view.textContent = lines.map(function (l) {
      return '[' + l.t + '] ' + l.msg + (l.count > 1 ? '  (x' + l.count + ')' : '');
    }).join('\n');
    // colour the newest error/warn lines via a class on the whole view is
    // too blunt; keep plain text (copyable) and rely on the banner.
    if (nearBottom) view.scrollTop = view.scrollHeight;
    if (stateEl) stateEl.textContent = stateText;
  }
  function showBanner(msg) {
    if (!banner) return;
    banner.hidden = false;
    banner.textContent = msg;
  }
  function hideBanner() { if (banner) banner.hidden = true; }

  function wire() {
    view = document.getElementById('logView');
    stateEl = document.getElementById('logState');
    banner = document.getElementById('crashBanner');
    var copyBtn = document.getElementById('copyLogBtn');
    var clearBtn = document.getElementById('clearLogBtn');
    if (copyBtn) copyBtn.addEventListener('click', async function () {
      var t = text();
      var ok = false;
      try { await navigator.clipboard.writeText(t); ok = true; } catch (e) {}
      if (!ok) { // fallback: select the log text for manual Ctrl+C
        var ta = document.createElement('textarea');
        ta.value = t; document.body.appendChild(ta);
        ta.select();
        try { ok = document.execCommand('copy'); } catch (e) {}
        ta.remove();
      }
      copyBtn.textContent = ok ? '✅ Copied! Paste it in chat' : 'Copy failed — select the log text manually';
      setTimeout(function () { copyBtn.textContent = '📋 Copy log'; }, 3000);
    });
    if (clearBtn) clearBtn.addEventListener('click', function () {
      lines = []; hideBanner(); add('info', 'Log cleared.');
    });
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  // Capture console (keep original behaviour too).
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      var msg = Array.prototype.map.call(arguments, fmtArg).join(' ');
      add(level === 'debug' ? 'log' : level, msg);
      orig.apply(null, arguments);
    };
  });
  window.addEventListener('error', function (e) {
    var where = e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : '';
    add('error', 'PAGE ERROR: ' + (e.message || 'unknown') + where);
    showBanner('💥 Something crashed: ' + (e.message || 'unknown error') +
      ' — tap 📋 Copy log below and paste it in chat.');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    add('error', 'UNHANDLED PROMISE: ' + fmtArg(r));
    showBanner('💥 Something crashed: ' + (r && r.message ? r.message : String(r)) +
      ' — tap 📋 Copy log below and paste it in chat.');
  });

  window.__webwiiLog = {
    add: add,
    text: text,
    lines: function () { return lines.slice(); },
    setState: function (s) { stateText = s; if (stateEl) stateEl.textContent = s; }, // gpu51: no full log rebuild per second
    showBanner: showBanner,
    hideBanner: hideBanner
  };
  add('info', 'WebWii page loaded. Pick a game to start — everything that happens will show here.');
  if (!window.crossOriginIsolated)
    add('warn', 'Not cross-origin isolated yet (the page reloads itself once on static hosts; the local server sets the headers directly).');
  if (!navigator.gpu)
    add('warn', 'No WebGPU in this browser — software renderer only. Desktop Chrome works best.');
})();
