# Credits
- Core + host runtime: Shubin123/dolphin_web (https://github.com/Shubin123/dolphin_web,
  https://shubin123.github.io/dolphin_web/), copied at commit
  0d907812a197904423f89cc5d9449ac315f6c341 with Jaspy's approval, based on
  dougchansan/wasm-dolphin (https://github.com/dougchansan/wasm-dolphin) and
  Dolphin (https://github.com/dolphin-emu/dolphin) cross-compiled to
  WebAssembly. GPL-2.0-or-later (see LICENSE, README.upstream.md,
  provenance-shubin/). Prebuilt core, not compiled here.
- WebWii shell/menu/UI (one-page kid-easy UI, Wii Remote/Nunchuk diagrams,
  keybinds, log panel, save slots): original, this project. Menu shims in
  src/core-host.js translate Wii Remote/Nunchuk to the copied core's
  unified input mask.
No games, BIOS, firmware, or keys are bundled.
