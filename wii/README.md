# WebWii — Wii-only UI (Dolphin core + VEX V5 controller setup)
Browser Wii emulator. Core+host: wasm-dolphin prebuilt
(Dolphin to WebAssembly, GPLv2+, see LICENSE/CREDITS.md/SOURCE.txt),
integrated 2026-12-21 with Jaspy's approval. Not pushed anywhere.

Run: right-click start-webwii.ps1 -> Run with PowerShell, or `node server.mjs`
-> http://127.0.0.1:8410 -> pick/drop a Wii disc image you own
(.iso/.rvz/.wbfs/.wad/.dol/.elf). Desktop Chrome + WebGPU required.
Audio, fullscreen, real save states (.sav download/upload).
**Wii Remote input can't reach the core yet** — Wii discs boot/run, but
remote-only screens (e.g. strap warning) won't accept input until the
core rebuild lands (see phase4/). No games/BIOS/keys bundled.

## Wii-only UI (2026-12-21)
- No GameCube presentation: badge/subtitle, pad mini-list, calibration
  labels and keyboard binds are Wii Remote only (A/B/1/2/+/-/D-pad/Home/
  shake, mouse pointer, pad tilt).
- VEX V5 / any gamepad press-to-map calibration now maps to Wii Remote
  buttons and feeds the frontend layer (`window.__webwiiWiimote`),
  persisted in localStorage (`webwii:v1:wiimote-padmap`; an older
  calibration's A/B/D-pad indices migrate over). Keyboard binds follow
  the same Wii Remote buttons. Ready to hand to the core when its
  Wii Remote export lands; until then it does not affect the game.
- Core disc loading is unchanged: the host's internal pad input IDs in
  `src/input.js` are untouched (hidden, not presented), so nothing that
  booted before breaks.

## Restyle (2026-12-21)
- Same look as Web3DS (shared `webwii.css`: dark panels, badges, blue accent).
  1-2-3 steps, one big pick-a-game button, Wii Remote diagram with live
  key labels beside the game window, log + controls in panels below.
