'use strict';
// One-page WebWii: this file only handles keyboard keybinds.
// The game itself is run by src/bootstrap.js on this same page.
const $ = (id) => document.getElementById(id);
const log = (m) => { window.__webwiiLog?.add('info', m); };
if ($('coi')) $('coi').textContent = 'isolation: ' + (window.crossOriginIsolated ? 'yes' : 'no (reloads itself on static hosts)');
// gpu26: build banner -- header badge (static HTML) + this log line +
// FPS readout, so a screenshot/log proves which build is running and
// a stale server on 8410 can't masquerade as the new build.
log('[build] WebWii build gpu63 (Space also A; SMG speed: perf syncs to adapter, queue2/direct/timedrift, speed=1)');
// ---------- keybinds (Web3DS pattern: click -> press key, swap, reset, persist) ----------
const GROUPS = [
  ['Wii Remote', [['wiimote_up','D-Pad Up','ArrowUp'],['wiimote_down','D-Pad Down','ArrowDown'],
    ['wiimote_left','D-Pad Left','ArrowLeft'],['wiimote_right','D-Pad Right','ArrowRight'],
    ['wiimote_a','A','KeyX'],['wiimote_a_click','A (also)','MouseLeft'],['wiimote_a_space','A (also)','Space'],['wiimote_b','B (trigger)','KeyZ'],['wiimote_1','1','Digit1'],
    ['wiimote_2','2','Digit2'],['wiimote_plus','+','Equal'],['wiimote_minus','−','Minus'],
    ['wiimote_home','Home','KeyH'],['wiimote_shake','Shake','Space'],
    ['wiimote_shake_up','Shake Up','KeyI'],['wiimote_shake_down','Shake Down','KeyK'],
    ['wiimote_shake_left','Shake Left','KeyJ'],['wiimote_shake_right','Shake Right','KeyL'],
    ['wiimote_shake_forward','Shake Forward','KeyU'],['wiimote_shake_back','Shake Back','KeyO']]],
  ['Nunchuk', [['nunchuk_up','Stick Up','KeyW'],['nunchuk_down','Stick Down','KeyS'],
    ['nunchuk_left','Stick Left','KeyA'],['nunchuk_right','Stick Right','KeyD'],
    ['nunchuk_c','C button','KeyC'],['nunchuk_z','Z button','ShiftLeft'],
    ['nunchuk_shake','Shake Nunchuk','KeyV'],['nunchuk_tilt_left','Tilt Left','KeyQ'],
    ['nunchuk_tilt_right','Tilt Right','KeyE']]],
  ['Hotkeys', [['save_state','Save state (slot 1)','F2'],['load_state','Load state (slot 1)','F4'],
    ['toggle_orientation','Remote: horizontal / vertical','KeyT'],
    ['swap_shake_target','Shake: Wii Remote / Nunchuk','KeyN'],
    ['reverse_nunchuk','Reverse Nunchuk stick','KeyM']]],
];
const DEFAULTS = {}; for (const [, items] of GROUPS) for (const [id, , code] of items) DEFAULTS[id] = code;
const KEY_STORE = 'webwii:v1:keybinds';
let binds = { ...DEFAULTS };
try { Object.assign(binds, JSON.parse(localStorage.getItem(KEY_STORE) || '{}')); } catch {}
const saveBinds = () => localStorage.setItem(KEY_STORE, JSON.stringify(binds));
const PRETTY_SPECIAL = { MouseLeft:'🖱 Click', ArrowUp:'↑', ArrowDown:'↓', ArrowLeft:'←', ArrowRight:'→', Space:'Space',
  Equal:'=', Minus:'-', ShiftLeft:'Shift', ShiftRight:'Shift', Enter:'Enter', Escape:'Esc', Backspace:'⌫' };
const pretty = (c) => PRETTY_SPECIAL[c] || c.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num');
function renderDiagramLabels() {
  for (const el of document.querySelectorAll('[data-bind-label]')) {
    const code = binds[el.dataset.bindLabel];
    if (code) el.textContent = pretty(code);
  }
}
let listening = null;
const setListening = (v) => { listening = v; window.__webwiiListeningBind = !!v; };
function renderKeys() {
  $('keys').innerHTML = GROUPS.map(([name, items]) =>
    `<h3>${name}</h3>` + items.map(([id, label]) =>
      `<div class="keyrow"><span>${label}</span><button class="keybtn" data-id="${id}">${listening === id ? 'press a key…' : pretty(binds[id])}</button></div>`).join('')
  ).join('');
  for (const btn of document.querySelectorAll('.keybtn')) btn.onclick = () => { setListening(btn.dataset.id); renderKeys(); };
  renderDiagramLabels();
}
renderKeys();
$('resetKeys').onclick = () => { binds = { ...DEFAULTS }; saveBinds(); renderKeys(); log('Keybinds reset to defaults.'); };
const pressed = new Set();
document.addEventListener('keydown', (e) => {
  if (listening) {
    e.preventDefault();
    if (e.code !== 'Escape') {
      const grp = GROUPS.find(([,items]) => items.some(([id]) => id === listening))?.[1].map(([id]) => id) || [];
      const other = grp.find(id => id !== listening && binds[id] === e.code);
      if (other) binds[other] = binds[listening]; // swap conflicts
      binds[listening] = e.code; saveBinds();
    }
    setListening(null); renderKeys(); return;
  }
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
  for (const id of Object.keys(binds).filter(k => binds[k] === e.code)) {
    e.preventDefault(); pressed.add(id); setPressed(id, true);
  }
});
document.addEventListener('keyup', (e) => {
  for (const id of Object.keys(binds).filter(k => binds[k] === e.code)) {
    pressed.delete(id); setPressed(id, false);
  }
});
function setPressed(id, on) {
  for (const el of document.querySelectorAll(`[data-id="${id}"],[data-bind-label="${id}"]`))
    el.classList.toggle('pressed', on);
  for (const el of document.querySelectorAll('[data-diagram-id]'))
    if (el.dataset.diagramId.split(' ').includes(id)) el.classList.toggle('pressed', on);
}


// gpu56: Clear all data (saves/settings/caches) with confirm, then reload.
$('clearAllDataBtn')?.addEventListener('click', async () => {
  if (!confirm('Clear ALL WebWii data?\n\nThis deletes save states, in-game saves, settings, keybinds, JIT cache and site caches in this browser. It cannot be undone.\n\nExport your saves first if you want to keep them.')) return;
  if (!confirm('Really delete everything? Last chance!')) return;
  const btn = $('clearAllDataBtn'); btn.disabled = true; btn.textContent = '🗑 Clearing…';
  try { localStorage.clear(); } catch {}
  try { sessionStorage.clear(); } catch {}
  // IndexedDB: every database for this origin + known names (older browsers)
  const known = ['webwii-states','webwii-nand','wasm-dolphin-save-states','dolphin-jit-cache'];
  let names = known;
  try { const dbs = await indexedDB.databases(); names = [...new Set([...known, ...dbs.map(d=>d.name).filter(Boolean)])]; } catch {}
  await Promise.all(names.map(n => new Promise(res => {
    const r = indexedDB.deleteDatabase(n);
    r.onsuccess = r.onerror = r.onblocked = () => res();
    setTimeout(res, 3000);
  })));
  try { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); } catch {}
  try { const regs = await navigator.serviceWorker?.getRegistrations(); await Promise.all((regs||[]).map(r => r.unregister())); } catch {}
  try { const root = await navigator.storage?.getDirectory?.(); if (root) for await (const name of root.keys()) await root.removeEntry(name, {recursive:true}).catch(()=>{}); } catch {}
  log('[clear-data] all data cleared, reloading');
  location.reload();
});
