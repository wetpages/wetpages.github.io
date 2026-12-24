import { lookupGameProfile, readGameId } from "./game-profiles.js";
import { BlackScreenDetector, blackScreenError } from "./black-screen.js";
import { rotateAccelForOrientation, shakeAccel } from "./controller.js";
import { createSaveSlots } from "./save-slots.js";
import { AudioController } from "./audio.js";
import { EmulatorHost } from "./core-host.js";
import { DIAG_MODES } from "./diag-modes.js";
import { BUILD_ID, BUILD_LABEL } from "./build-info.js";
import { startMainThreadProfiler } from "./main-profiler.js";
import { createCausalTelemetry, deepMerge } from "./causal-telemetry.js";
import {
  CONTROL_LABELS,
  formatControlLabel,
  gamepadInputsEqual,
  inputStateFromPressed,
  mergePressedSets,
  readGamepadInput,
  resolveKeyboardButton,
  selectPreferredGamepad,
  updatePressedSet
} from "./input.js";
import {
  buildPlayablePresetHref,
  buildSettingsHref,
  describeSettings,
  readSettingsFromSearch
} from "./settings.js";
import {
  requestedWgpuRendererWorkerProbe,
  shouldShowIntentionalBlankWgpuNotice
} from "./wgpu-replay-diagnostics.js";

const elements = {
  panelToggle: document.querySelector("#panelToggle"),
  controlPanel: document.querySelector("#controlPanel"),
  volumeDial: document.querySelector("#volumeDial"),
  aspectSelect: document.querySelector("#aspectSelect"),
  autoProfile: document.querySelector("#settingAutoProfile"),
  lcdTitle: document.querySelector("#lcdTitle"),
  lcdMeta: document.querySelector("#lcdMeta"),
  adapterStatus: document.querySelector("#adapterStatus"),
  audioStatus: document.querySelector("#audioStatus"),
  bootApploader: document.querySelector("#bootApploader"),
  bootBlocker: document.querySelector("#bootBlocker"),
  bootDol: document.querySelector("#bootDol"),
  bootEntry: document.querySelector("#bootEntry"),
  bootFst: document.querySelector("#bootFst"),
  bootImage: document.querySelector("#bootImage"),
  bootStatus: document.querySelector("#bootStatus"),
  blankProbeNotice: document.querySelector("#blankProbeNotice"),
  controlGrid: document.querySelector("#controlGrid"),
  coreLabel: document.querySelector("#coreLabel"),
  coreMode: document.querySelector("#coreMode"),
  debugPanel: document.querySelector("#debugPanel"),
  debugToggle: document.querySelector("#debugToggle"),
  dropBadge: document.querySelector("#dropBadge"),
  dropZone: document.querySelector("#dropZone"),
  frameCounter: document.querySelector("#frameCounter"),
  fullscreenButton: document.querySelector("#fullscreenButton"),
  fpsCounter: document.querySelector("#fpsCounter"),
  visualFpsCounter: document.querySelector("#visualFpsCounter"),
  gameSpeedCounter: document.querySelector("#gameSpeedCounter"),
  coreTicks: document.querySelector("#coreTicks"),
  coreFpsCounter: document.querySelector("#coreFpsCounter"),
  presentationGapCounter: document.querySelector("#presentationGapCounter"),
  presentationLagCounter: document.querySelector("#presentationLagCounter"),
  ppcPc: document.querySelector("#ppcPc"),
  cpuCoreName: document.querySelector("#cpuCoreName"),
  ppcWasmJit: document.querySelector("#ppcWasmJit"),
  ppcWasmHelperStats: document.querySelector("#ppcWasmHelperStats"),
  frameProfileStats: document.querySelector("#frameProfileStats"),
  uiFpsCounter: document.querySelector("#uiFpsCounter"),
  gameSize: document.querySelector("#gameSize"),
  gameTitle: document.querySelector("#gameTitle"),
  hudFps: document.querySelector("#hudFps"),
  hudJit: document.querySelector("#hudJit"),
  hudLatency: document.querySelector("#hudLatency"),
  hudResolution: document.querySelector("#hudResolution"),
  hudSpeed: document.querySelector("#hudSpeed"),
  hudVisualFps: document.querySelector("#hudVisualFps"),
  hudCoreFps: document.querySelector("#hudCoreFps"),
  hudFrame: document.querySelector("#hudFrame"),
  hudGlSwap: document.querySelector("#hudGlSwap"),
  hudMode: document.querySelector("#hudMode"),
  hudWatchdog: document.querySelector("#hudWatchdog"),
  hudGap: document.querySelector("#hudGap"),
  hudGlError: document.querySelector("#hudGlError"),
  hudDraw: document.querySelector("#hudDraw"),
  hudNz: document.querySelector("#hudNz"),
  hudUnderDrop: document.querySelector("#hudUnderDrop"),
  hudQueue: document.querySelector("#hudQueue"),
  hudJitCache: document.querySelector("#hudJitCache"),
  hudRunloop: document.querySelector("#hudRunloop"),
  hudWgx: document.querySelector("#hudWgx"),
  hudStatus: document.querySelector("#hudStatus"),
  fpsBig: document.querySelector("#fpsBig"),
  fpsBigValue: document.querySelector("#fpsBigValue"),
  fpsBigSpeed: document.querySelector("#fpsBigSpeed"),
  fpsFs: document.querySelector("#fpsFs"),
  fpsFsValue: document.querySelector("#fpsFsValue"),
  fpsFsSpeed: document.querySelector("#fpsFsSpeed"),
  fpsBigPresent: document.querySelector("#fpsBigPresent"),
  smoothPacingToggle: document.querySelector("#smoothPacingToggle"),
  smoothMotionToggle: document.querySelector("#smoothMotionToggle"),
  pictureQualitySelect: document.querySelector("#pictureQualitySelect"),
  resModeSelect: document.querySelector("#resModeSelect"),
  resTargetSelect: document.querySelector("#resTargetSelect"),
  resReadout: document.querySelector("#resReadout"),
  fpsToggle: document.querySelector("#fpsToggle"),
  inputSource: document.querySelector("#inputSource"),
  loadButton: document.querySelector("#loadButton"),
  dlStateButton: document.querySelector("#dlStateButton"),
  ulStateInput: document.querySelector("#ulStateInput"),
  mountNote: document.querySelector("#mountNote"),
  muteButton: document.querySelector("#muteButton"),
  overlayToggle: document.querySelector("#overlayToggle"),
  resetButton: document.querySelector("#resetButton"),
  romInput: document.querySelector("#romInput"),
  rootEntryList: document.querySelector("#rootEntryList"),
  runButton: document.querySelector("#runButton"),
  saveButton: document.querySelector("#saveButton"),
  screen: document.querySelector("#screen"),
  screenHud: document.querySelector("#screenHud"),
  settingCore: document.querySelector("#settingCore"),
  settingCpu: document.querySelector("#settingCpu"),
  settingFastSw: document.querySelector("#settingFastSw"),
  settingForceJit: document.querySelector("#settingForceJit"),
  settingJitTier: document.querySelector("#settingJitTier"),
  settingOglProxy: document.querySelector("#settingOglProxy"),
  settingPacing: document.querySelector("#settingPacing"),
  settingPresentHold: document.querySelector("#settingPresentHold"),
  settingSteadyTimer: document.querySelector("#settingSteadyTimer"),
  settingMetrics: document.querySelector("#settingMetrics"),
  settingPresenter: document.querySelector("#settingPresenter"),
  settingQueue: document.querySelector("#settingQueue"),
  settingResolution: document.querySelector("#settingResolution"),
  settingSpeed: document.querySelector("#settingSpeed"),
  settingVideo: document.querySelector("#settingVideo"),
  settingWasmJit: document.querySelector("#settingWasmJit"),
  settingsApplyButton: document.querySelector("#settingsApplyButton"),
  settingsForm: document.querySelector("#settingsForm"),
  settingsPresetButton: document.querySelector("#settingsPresetButton"),
  settingsSummary: document.querySelector("#settingsSummary"),
  statusPill: document.querySelector("#statusPill")
};

const DEBUG_PREF_KEY = "wasm-dolphin.debug-open";
const OSD_PREF_KEY = "wasm-dolphin.osd-visible";

const keyboardPressed = new Set();
let touchPressed = new Set();
let gamepadPressed = new Set();
let gamepadInputState = null;
let lastGamepadInput = null;
let combinedPressed = new Set();
let lastFrameInfo = null;
let lastCausalTelemetry = null;
let lastCausalTelemetryCapturedAt = -1;
let currentSettings = readSettingsFromSearch(window.location.search);
const requestedWgpuProbe = requestedWgpuRendererWorkerProbe(window.location.search);

if (elements.blankProbeNotice && shouldShowIntentionalBlankWgpuNotice(window.location.search)) {
  elements.blankProbeNotice.hidden = false;
  elements.blankProbeNotice.textContent =
    `Intentional blank diagnostic: ${requestedWgpuProbe}. Remove wgpurenderprobe to render game output.`;
}

const audio = new AudioController();
// Exposed for the validator: lets it unmute programmatically and tap the
// AudioContext via an AnalyserNode to check that audio is actually being
// produced during gameplay (Phase C of the smoothness/audio validator).
window.__audio = audio;
const host = new EmulatorHost({
  canvas: elements.screen,
  onFrame: handleFrame,
  onStatus: setStatus,
  onMode: setMode
});
audio.setSource((frames) => host.mixAudio(frames));
audio.setTransportBridge((config) => host.configureAudioWorklet(config));
// §28cx: expose the host so the main-thread profiler can read the existing
// >20ms stall counters (rAF loop vs worker→main message handler). LoAF's
// 50ms floor is blind to the 33-50ms band that actually starves the audio
// pump; these counters cover >20ms and attribute it to JS vs non-JS.
window.__host = host;

// Validator/dev hook: fetch a Dolphin .sav by URL and State::LoadAs it
// through the active adapter (worker → core LoadStateFile). Returns the
// worker response ({loaded, rc, beforeState, afterState}) so callers
// can tell a successful load from a build/version rejection.
window.__loadStateFile = async (url) => {
  try {
    const res = await fetch(url);
    if (!res.ok) return { loaded: false, error: `fetch ${res.status}` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    const a = host.adapter;
    if (!a || typeof a.loadStateFile !== "function")
      return { loaded: false, error: "adapter has no loadStateFile" };
    return await a.loadStateFile(bytes);
  } catch (e) {
    return { loaded: false, error: String(e?.message || e) };
  }
};

// Capture a version-matched save state from THIS build; returns it
// base64-encoded so the validator can persist it (Playwright evaluate
// can't return an ArrayBuffer). Chunked to avoid call-stack limits.
window.__saveStateFile = async () => {
  try {
    const a = host.adapter;
    if (!a || typeof a.saveStateFile !== "function")
      return { saved: false, error: "adapter has no saveStateFile" };
    const r = await a.saveStateFile();
    if (!r || !r.bytes) return { saved: false, error: r?.error || "no bytes" };
    const u8 = new Uint8Array(r.bytes);
    let bin = "";
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH)
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return { saved: r.saved, size: r.size, b64: btoa(bin) };
  } catch (e) {
    return { saved: false, error: String(e?.message || e) };
  }
};

// One-call: capture a version-matched state and download it as a
// .sav file from the browser. Run window.__downloadSaveState() in the
// devtools console while in the battle scene. The downloaded file is
// loadable by this exact build via the validator's SAVE_STATE_URL.
window.__downloadSaveState = async (name) => {
  try {
    const a = host.adapter;
    if (!a || typeof a.saveStateFile !== "function")
      return { saved: false, error: "adapter has no saveStateFile" };
    const r = await a.saveStateFile();
    if (!r || !r.bytes) return { saved: false, error: r?.error || "no bytes" };
    const blob = new Blob([r.bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name || "battle-state.sav";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { saved: true, size: r.size, file: link.download };
  } catch (e) {
    return { saved: false, error: String(e?.message || e) };
  }
};

// Reload a state already in the worker FS (round-trip proof).
window.__loadStateFileFs = async (fsPath) => {
  try {
    const a = host.adapter;
    if (!a || typeof a.loadStateFileFromFs !== "function")
      return { loaded: false, error: "adapter has no loadStateFileFromFs" };
    return await a.loadStateFileFromFs(fsPath || "/savestate_out.sav");
  } catch (e) {
    return { loaded: false, error: String(e?.message || e) };
  }
};

const saveSlots = createSaveSlots({
  container: document.querySelector("#saveSlots"),
  getGameId: () => host.game?.gameId || null,
  captureState: async () => {
    const a = host.adapter;
    if (!a || typeof a.saveStateFile !== "function") return { error: "start a game first" };
    return a.saveStateFile();
  },
  loadState: async (bytes) => {
    const a = host.adapter;
    if (!a || typeof a.loadStateFile !== "function") return { loaded: false, error: "start a game first" };
    return a.loadStateFile(bytes);
  },
  onStatus: (m, e) => { setStatus(m, e); window.__webwiiLog?.add(e ? "error" : "info", `[save] ${m}`); }
});
window.__saveSlots = saveSlots;
// In-game saves (Wii NAND): auto-sync every 10s in the worker, plus on
// tab hide / page unload here, so a reload never loses game progress.
const syncNandNow = reason => { try { host.adapter?.syncNand?.(reason); } catch {} };
document.addEventListener("visibilitychange", () => { if (document.hidden) syncNandNow("tab hidden"); });
addEventListener("pagehide", () => syncNandNow("page closing"));
document.querySelector("#exportNandBtn")?.addEventListener("click", async () => {
  const a = host.adapter;
  if (!a?.exportNand) { setStatus("Start a game first, then export in-game saves.", "warn"); return; }
  const r = await a.exportNand();
  if (!r.exported) { setStatus("Export failed: " + (r.error || "?"), "error"); return; }
  const url = URL.createObjectURL(new Blob([r.bytes], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url; link.download = "webwii-in-game-saves.webwii-saves"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  setStatus(`Exported ${r.fileCount} in-game save file(s).`, "ok");
});
const importNandInput = document.querySelector("#importNandInput");
document.querySelector("#importNandBtn")?.addEventListener("click", () => importNandInput?.click());
importNandInput?.addEventListener("change", async () => {
  const f = importNandInput.files[0]; importNandInput.value = "";
  if (!f) return;
  const a = host.adapter;
  if (!a?.importNand) { setStatus("Start a game first, then import in-game saves.", "warn"); return; }
  if (!confirm("Import in-game saves? This replaces matching save files in this browser.")) return;
  const r = await a.importNand(new Uint8Array(await f.arrayBuffer()));
  setStatus(r.imported ? `Imported ${r.fileCount} save file(s) — reload the game to use them.` : "Import failed: " + (r.error || "?"), r.imported ? "ok" : "error");
});
document.addEventListener("keydown", (event) => {
  if (event.repeat || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
  if (event.code === "F2") { event.preventDefault(); saveSlots.saveSelected(); }
  else if (event.code === "F4") { event.preventDefault(); saveSlots.loadSelected(); }
});
renderControlGrid();
wireSettings();
wireDiagnostics();
wirePanelToggle();
wireVolumeDial();
wireAspectSelect();
wireScreenFit();
wireFileMounting();
wireTransport();
wireKeyboard();
wireTouchControls();
wireGamepadPolling();

// §28cx main-thread profiler — activates only with ?mainprof=1. Diagnoses
// what eats main-thread time (LoAF script attribution) and whether the audio
// pump's setInterval is being starved, the suspected cause of real-Chrome
// audio underruns the worker-only probe can't see.
startMainThreadProfiler();

host
  .init()
  .then(runSmokeScenario)
  .catch((error) => {
    setStatus(error.message, "error");
  });

// Freeze watchdog: if frames stop advancing while a game should be
// running, say so in the log + banner instead of a silent frozen screen
// (e.g. Wii strap-warning screen where the core stops).
const watchdog = {
  armed: false, lastFrame: -1, lastAdvanceAt: 0, warned: false, startedAt: 0,
  arm() { this.armed = true; this.warned = false; this.lastFrame = -1;
          this.lastAdvanceAt = performance.now(); this.startedAt = performance.now(); },
  disarm() { this.armed = false; },
  tick(info) {
    if (!this.armed) return;
    const frame = Number(info.frame) || 0;
    if (frame !== this.lastFrame) {
      this.lastFrame = frame;
      this.lastAdvanceAt = performance.now();
      if (this.warned) {
        this.warned = false;
        window.__webwiiLog?.add("info", "[watchdog] Frames moving again (frame " + frame + ").");
        window.__webwiiLog?.hideBanner();
      }
    }
  }
};
setInterval(() => {
  const info = lastFrameInfo;
  const fps = info ? Math.round(Number(info.presentationFps ?? info.fps) || 0) : 0;
  const speed = info ? Math.round(Number(info.gameSpeed) || 0) : 0;
  window.__webwiiLog?.setState(
    !watchdog.armed ? "no game loaded yet"
    : info?.running ? `running · frame ${info.frame ?? 0} · ${fps} fps · ${speed}% speed`
    : "paused / loading…");
  if (!watchdog.armed || watchdog.warned || !info?.running) return;
  const stillMs = performance.now() - watchdog.lastAdvanceAt;
  // Grace period after picking a disc (core load + boot can take seconds).
  if (performance.now() - watchdog.startedAt < 15000) return;
  if (stillMs > 4000) {
    watchdog.warned = true;
    const msg = `[watchdog] No new frames for ${(stillMs / 1000).toFixed(0)}s ` +
      `(stuck at frame ${watchdog.lastFrame}, ${fps} fps, ${speed}% speed). ` +
      "The game/core has frozen or crashed — often the Wii strap-warning screen, " +
      "which waits for a Wii Remote the core can't hear yet.";
    window.__webwiiLog?.add("error", msg);
    window.__webwiiLog?.showBanner("🧊 The game froze (no new frames). " +
      "Tap 📋 Copy log below and paste it in chat so we can see where it stopped.");
    setStatus("Game froze — copy the log below", "error");
  }
}, 1000);

const blackScreen = new BlackScreenDetector();
function handleFrame(info) {
  watchdog.tick(info);
  if (blackScreen.update(info, host.videoBackend)) {
    // Always GPU, just print the error -- no software fallback, no reload.
    const msg = blackScreenError(info, host.videoBackend);
    setStatus(msg, "error");
    window.__webwiiLog?.showBanner("⬛ " + msg + " Tap 📋 Copy log below and paste it in chat.");
  }
  if (
    info.causalTelemetry &&
    info.causalTelemetry.capturedAtMs !== lastCausalTelemetryCapturedAt
  ) {
    lastCausalTelemetry = createCausalTelemetry(deepMerge(info.causalTelemetry, {
      audio: audio.causalTelemetry()
    }));
    lastCausalTelemetryCapturedAt = info.causalTelemetry.capturedAtMs;
  }
  if (lastCausalTelemetry) info.causalTelemetry = lastCausalTelemetry;
  lastFrameInfo = info;
  // Expose to the validator. Reading via window is cheaper than DOM
  // querySelector + textContent parsing and preserves structured
  // numeric fields (histogram array, stddev) without round-tripping
  // through human-readable strings.
  window.__lastFrameInfo = info;
  window.__causalTelemetry = info.causalTelemetry || null;
  // gpu48: HUD = dozens of DOM writes + regex parses; 4x/s is plenty for
  // a counter and stops it competing with the core on the main thread.
  const _hudNow = performance.now();
  if (_hudNow - (handleFrame._lastHudAt || 0) >= 250) {
    handleFrame._lastHudAt = _hudNow;
    updateScreenHud(info);
    updateRuntimeControls(info);
  }

  if (!elements.debugPanel.hidden) {
    updateDebugMetrics(info);
  }
}

function updateRuntimeControls(info) {
  elements.coreMode.textContent = info.mode === "dolphin" ? "Dolphin" : "Demo";
  setTransportGlyph(elements.runButton, info.running ? GLYPH.pause : GLYPH.play,
                    info.running ? "Pause" : "Run",
                    info.running ? "Pause emulation" : "Resume emulation");
  elements.statusPill.classList.toggle("paused", !info.running);
  audio.update(info.buttonMask, info.running);
  setTransportGlyph(elements.muteButton,
                    /unmut/i.test(audio.label()) ? GLYPH.sound : GLYPH.muted,
                    audio.label(), "Mute or unmute audio");
}

function updateDebugMetrics(info) {
  elements.frameCounter.textContent = String(info.frame);
  elements.fpsCounter.textContent = String(info.fps);
  if (elements.visualFpsCounter) {
    elements.visualFpsCounter.textContent =
      info.visualChangeFps == null ? "n/a" : String(info.visualChangeFps);
  }
  if (elements.gameSpeedCounter) {
    elements.gameSpeedCounter.textContent = `${Math.max(0, Number(info.gameSpeed) || 0)}%`;
  }
  elements.uiFpsCounter.textContent = String(info.uiFps ?? info.fps);
  if (elements.coreFpsCounter) {
    elements.coreFpsCounter.textContent = String(info.coreFps ?? info.fps);
  }
  if (elements.presentationGapCounter) {
    const p95Gap = Number(info.presentationP95IntervalMs) || 0;
    const maxGap = Number(info.presentationMaxIntervalMs) || 0;
    const longFrames = Number(info.presentationLongFrameCount) || 0;
    const formattedP95 = p95Gap.toFixed(p95Gap >= 10 ? 0 : 1);
    const formattedMax = maxGap.toFixed(maxGap >= 10 ? 0 : 1);
    elements.presentationGapCounter.textContent = `${formattedP95} p95 / ${formattedMax} max / ${longFrames}`;
  }
  if (elements.presentationLagCounter) {
    const frameLag = Math.max(0, Number(info.presentationFrameLag) || 0);
    const queueAge = Math.max(0, Number(info.presentationQueueAgeMs) || 0);
    elements.presentationLagCounter.textContent =
      `${frameLag.toFixed(0)}f / ${queueAge.toFixed(queueAge >= 10 ? 0 : 1)} ms`;
  }
  if (elements.audioStatus) {
    elements.audioStatus.textContent = audio.stats || audio.label();
  }
  elements.coreTicks.textContent = formatLargeInteger(info.coreTicks || 0);
  elements.ppcPc.textContent = formatHex(info.ppcPc || 0) || "-";
  elements.cpuCoreName.textContent = info.cpuCoreName || "-";
  elements.ppcWasmJit.textContent = `${formatLargeInteger(info.ppcWasmBlockRunCount || 0)} / ${formatLargeInteger(info.ppcWasmBlockCompileCount || 0)}`;
  elements.ppcWasmHelperStats.textContent = info.ppcWasmHelperStats || "-";
  if (elements.frameProfileStats) {
    elements.frameProfileStats.textContent = info.frameProfileStats || "-";
  }
}

function setStatus(message, tone = "") {
  elements.statusPill.textContent = message;
  elements.statusPill.classList.toggle("error", tone === "error");
  window.__webwiiLog?.add(tone === "error" ? "error" : "info", "[status] " + message);
  if (tone === "error") {
    window.__webwiiLog?.showBanner("💥 " + message +
      " — tap 📋 Copy log below and paste it in chat.");
  }
}

function setMode(message) {
  elements.coreLabel.textContent = message;
  elements.adapterStatus.textContent = message.includes("Dolphin") ? "Detected" : "Fallback";
}

function wireTransport() {
  elements.runButton.addEventListener("click", () => {
    if (lastFrameInfo?.running) {
      watchdog.disarm();
      host.pause();
      setStatus("Paused");
      host.publishFrame();
    } else {
      setStatus("Running");
      host.start();
    }
  });

  elements.resetButton.addEventListener("click", () => {
    watchdog.arm();
    window.__webwiiLog?.hideBanner();
    host.reset();
    setStatus("Reset");
  });

  // Save/Load transport buttons act on the selected slot (real core
  // saveStateFile/loadStateFile path via save-slots.js; old slot path
  // in the discio core was stubbed).
  elements.saveButton.addEventListener("click", () => saveSlots.saveSelected());
  elements.loadButton.addEventListener("click", () => saveSlots.loadSelected());

  // Working save-state path (the slot Save/Load above are stubbed in
  // the discio core): DL State captures a version-matched .sav via
  // SaveStateFile and downloads it; UL State loads a .sav via
  // LoadStateFile. Both go through the real State::SaveToFileSync /
  // State::LoadAs path that §24 made functional.
  elements.dlStateButton.addEventListener("click", async () => {
    const btn = elements.dlStateButton;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Saving…";
    setStatus("Capturing save state… (a few seconds)");
    try {
      const r = await window.__downloadSaveState("battle-state.sav");
      setStatus(
        r && r.saved
          ? `Save state downloaded (${r.size} B) — battle-state.sav`
          : `Save state failed: ${r?.error || "unknown"}`,
        r && r.saved ? undefined : "error");
    } catch (e) {
      setStatus(`Save state failed: ${e?.message || e}`, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  elements.ulStateInput.addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setStatus(`Loading save state ${file.name}…`);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const a = host.adapter;
      if (!a || typeof a.loadStateFile !== "function") {
        setStatus("Upload state: adapter has no loadStateFile", "error");
        return;
      }
      const r = await a.loadStateFile(bytes);
      setStatus(
        r && r.loaded
          ? `Save state loaded (${r.afterState || "running"})`
          : `Save state load failed (rc=${r?.rc ?? "?"}${
              r?.error ? " " + r.error : ""})`,
        r && r.loaded ? undefined : "error");
    } catch (e) {
      setStatus(`Upload state failed: ${e?.message || e}`, "error");
    }
  });

  elements.muteButton.addEventListener("click", async () => {
    const muted = !audio.muted;
    host.setAudioMuted(muted);
    await audio.setMuted(muted);
    setTransportGlyph(elements.muteButton,
                      /unmut/i.test(audio.label()) ? GLYPH.sound : GLYPH.muted,
                      audio.label(), "Mute or unmute audio");
  });

  elements.fullscreenButton.addEventListener("click", async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await elements.dropZone.requestFullscreen();
    }
  });
}

function wireSettings() {
  populateSettingsForm(currentSettings);
  updateSettingsSummary();

  elements.settingsForm.addEventListener("change", () => {
    currentSettings = collectSettingsForm();
    updateSettingsSummary();
  });

  elements.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const nextHref = buildSettingsHref(window.location.href, collectSettingsForm());
    window.location.assign(nextHref);
  });

  elements.settingsPresetButton.addEventListener("click", () => {
    window.location.assign(buildPlayablePresetHref(window.location.href));
  });
}

function wireDiagnostics() {
  let debugOpen = false;
  let osdVisible = true;
  try {
    debugOpen = localStorage.getItem(DEBUG_PREF_KEY) === "1";
    osdVisible = localStorage.getItem(OSD_PREF_KEY) !== "0";
  } catch {}

  setDebugOpen(debugOpen);
  setOverlayVisible(osdVisible);

  elements.debugToggle.addEventListener("click", () => {
    setDebugOpen(elements.debugPanel.hidden);
  });

  elements.overlayToggle.addEventListener("click", () => {
    setOverlayVisible(elements.screenHud.hidden);
  });

  // FPS counter beside the game (+ tiny fullscreen corner): on by default.
  let fpsBigVisible = true;
  try { fpsBigVisible = localStorage.getItem("webwii:v1:fps-counter") !== "0"; } catch {}
  const applyFpsBig = (visible) => {
    if (elements.fpsBig) elements.fpsBig.hidden = !visible;
    if (elements.fpsFs) elements.fpsFs.hidden = !visible;
    if (elements.fpsToggle) elements.fpsToggle.checked = visible;
    try { localStorage.setItem("webwii:v1:fps-counter", visible ? "1" : "0"); } catch {}
  };
  applyFpsBig(fpsBigVisible);
  elements.fpsToggle?.addEventListener("change", () => applyFpsBig(elements.fpsToggle.checked));
  // Smooth pacing toggle: persisted, applies on reload (pacing baked at core load).
  let smoothPacing = true;
  try { smoothPacing = localStorage.getItem("webwii:v1:smooth-pacing") === "1"; } catch {} // gpu51 default tick
  if (elements.smoothPacingToggle) elements.smoothPacingToggle.checked = smoothPacing;
  // Smooth motion + picture quality: separate from render speed, persisted,
  // applied via URL params on reload (baked at core load like pacing).
  let smoothMotion = true, pictureQuality = "sharp";
  try {
    smoothMotion = localStorage.getItem("webwii:v1:smooth-motion") === "1"; // gpu51 default off
    pictureQuality = localStorage.getItem("webwii:v1:picture-quality") || "sharp";
  } catch {}
  if (elements.smoothMotionToggle) elements.smoothMotionToggle.checked = smoothMotion;
  if (elements.pictureQualitySelect) elements.pictureQualitySelect.value = pictureQuality;
  const applySmoothPicture = () => {
    try {
      localStorage.setItem("webwii:v1:smooth-motion", elements.smoothMotionToggle.checked ? "1" : "0");
      localStorage.setItem("webwii:v1:picture-quality", elements.pictureQualitySelect.value);
    } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set("smoothmotion", elements.smoothMotionToggle.checked ? "1" : "0");
    url.searchParams.set("picture", elements.pictureQualitySelect.value);
    window.location.href = url.toString();
  };
  elements.smoothMotionToggle?.addEventListener("change", applySmoothPicture);
  elements.pictureQualitySelect?.addEventListener("change", applySmoothPicture);
  // Dynamic resolution controls: live, no reload.
  if (elements.resModeSelect) elements.resModeSelect.value = host.resolutionMode || "auto";
  if (elements.resTargetSelect) elements.resTargetSelect.value = String(host.resolutionTargetFps || 30);
  const applyResMode = () => {
    host.setResolutionMode(elements.resModeSelect.value, Number(elements.resTargetSelect.value));
    window.__webwiiLog?.add("info", `[dynres] mode=${host.resolutionMode} target=${host.resolutionTargetFps} FPS`);
  };
  elements.resModeSelect?.addEventListener("change", applyResMode);
  elements.resTargetSelect?.addEventListener("change", applyResMode);
  elements.smoothPacingToggle?.addEventListener("change", () => {
    try { localStorage.setItem("webwii:v1:smooth-pacing", elements.smoothPacingToggle.checked ? "1" : "0"); } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set("pacing", elements.smoothPacingToggle.checked ? "smooth" : "tick");
    window.location.href = url.toString();
  });
}

function populateSettingsForm(settings) {
  elements.settingCore.value = settings.core;
  elements.settingVideo.value = settings.video;
  elements.settingResolution.value = settings.present;
  elements.settingSpeed.value = settings.speed;
  elements.settingCpu.value = settings.cpu;
  elements.settingPresenter.value = settings.presenter;
  elements.settingPacing.value = settings.pacing;
  elements.settingPresentHold.value = settings.presenthold;
  elements.settingSteadyTimer.checked = settings.steadytimer === "1";
  elements.settingOglProxy.value = settings.oglproxy;
  elements.settingQueue.value = settings.queue;
  elements.settingFastSw.value = settings.fastsw;
  elements.settingJitTier.value = settings.jittier;
  elements.settingWasmJit.checked = settings.wasmjit === "1";
  elements.settingForceJit.checked = settings.forcejit === "1";
  elements.settingMetrics.checked = settings.metrics === "1";
}

function collectSettingsForm() {
  return {
    core: elements.settingCore.value,
    video: elements.settingVideo.value,
    present: elements.settingResolution.value,
    speed: elements.settingSpeed.value,
    cpu: elements.settingCpu.value,
    presenter: elements.settingPresenter.value,
    pacing: elements.settingPacing.value,
    presenthold: elements.settingPresentHold.value,
    steadytimer: elements.settingSteadyTimer.checked ? "1" : "0",
    oglproxy: elements.settingOglProxy.value,
    queue: elements.settingQueue.value,
    fastsw: elements.settingFastSw.value,
    wasmjit: elements.settingWasmJit.checked ? "1" : "0",
    jittier: elements.settingJitTier.value,
    forcejit: elements.settingForceJit.checked ? "1" : "0",
    metrics: elements.settingMetrics.checked ? "1" : "0"
  };
}

function updateSettingsSummary() {
  elements.settingsSummary.textContent = describeSettings(currentSettings);
}

function setDebugOpen(open) {
  elements.debugPanel.hidden = !open;
  elements.debugToggle.setAttribute("aria-expanded", String(open));
  elements.debugToggle.classList.toggle("active", open);
  elements.debugToggle.textContent = open ? "DBG on" : "DBG";
  try { localStorage.setItem(DEBUG_PREF_KEY, open ? "1" : "0"); } catch {}
  if (open && lastFrameInfo) {
    updateDebugMetrics(lastFrameInfo);
  }
  setAutoScreenshotEnabled(open);
}

// Auto-screenshot: when DBG is on, snapshot the visible canvas every 3s and
// download as a PNG. State is attached to globalThis directly without a
// const/let intermediate so the function works regardless of where
// setDebugOpen is called from during module init (lexical declarations
// hit TDZ if accessed before their source line during the same module
// evaluation pass).
function setAutoScreenshotEnabled(enabled) {
  const state = (globalThis.__autoScreenshotState ??= { timer: null, count: 0 });
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (!enabled) return;
  state.count = 0;
  state.timer = setInterval(captureCanvasSnapshot, 3000);
}

function captureCanvasSnapshot() {
  try {
    const canvas = document.querySelector("#screen");
    if (!canvas) return;
    // Render the visible canvas into an offscreen 2D canvas first so we can
    // turn the result into a PNG even if the original is a transferred
    // OffscreenCanvas placeholder (which has no .toDataURL of its own).
    const cw = canvas.clientWidth || canvas.width || 320;
    const ch = canvas.clientHeight || canvas.height || 240;
    const snap = document.createElement("canvas");
    snap.width = cw;
    snap.height = ch;
    const ctx = snap.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.drawImage(canvas, 0, 0, cw, ch);
    const dataUrl = snap.toDataURL("image/png");
    const state = (globalThis.__autoScreenshotState ??= { timer: null, count: 0 });
    state.count += 1;
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `wasm-dolphin-${ts}-shot${String(state.count).padStart(3, "0")}.png`;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (err) {
    console.warn("[auto-screenshot] failed:", err);
  }
}

function setOverlayVisible(visible) {
  elements.screenHud.hidden = !visible;
  elements.overlayToggle.setAttribute("aria-pressed", String(visible));
  elements.overlayToggle.classList.toggle("active", visible);
  elements.overlayToggle.textContent = visible ? "FPS on" : "FPS";
  try { localStorage.setItem(OSD_PREF_KEY, visible ? "1" : "0"); } catch {}
}


// Transport buttons are icons, so state changes swap the glyph and the
// accessible name. Writing textContent would delete the icon markup and leave
// a bare word inside a 44px key. Code points are numeric to keep this ASCII.
const GLYPH = {
  pause: String.fromCodePoint(0x23F8),
  play: String.fromCodePoint(0x25B6),
  muted: String.fromCodePoint(0x1F507),
  sound: String.fromCodePoint(0x1F50A)
};

function setTransportGlyph(button, glyph, label, tip) {
  if (!button) return;
  const span = button.querySelector(".glyph");
  if (span) span.textContent = glyph;
  else button.textContent = glyph;
  button.setAttribute("aria-label", label);
  if (tip) button.setAttribute("data-tip", tip);
}

// Hide the entire side panel, not just the settings block. The game identity
// it used to carry now lives on the LCD strip in the bezel, so nothing is lost
// when it is hidden and the screen gets the width back.
//
// localStorage can throw (private windows, blocked site data) and must never
// stop the page loading, hence the guards at both ends.
function wirePanelToggle() {
  const toggle = elements.panelToggle;
  const panel = elements.controlPanel;
  if (!toggle || !panel) return;
  const apply = (open) => {
    panel.hidden = !open;
    document.body.classList.toggle("panel-hidden", !open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Hide side panel" : "Show side panel");
    toggle.classList.toggle("active", open);
  };
  let open = true;
  try { open = localStorage.getItem("wasmDolphinPanelOpen") !== "0"; } catch {}
  apply(open);
  toggle.addEventListener("click", () => {
    open = !open;
    apply(open);
    try { localStorage.setItem("wasmDolphinPanelOpen", open ? "1" : "0"); } catch {}
  });
}

// The dial is a range input under a drawn face: real keyboard and screen-reader
// behaviour for free, with the knob rotation driven off its value.
function wireVolumeDial() {
  const dial = elements.volumeDial;
  if (!dial) return;
  const face = dial.parentElement?.querySelector(".dial-face");
  const apply = () => {
    const pct = Number(dial.value) / 100;
    // -135deg (silent) to +135deg (full), the usual travel for a physical pot.
    if (face) face.style.setProperty("--angle", `${-135 + pct * 270}deg`);
    dial.parentElement?.setAttribute("data-tip", `Volume ${dial.value}%`);
  };
  dial.addEventListener("input", () => {
    audio.setVolume(Number(dial.value) / 100);
    apply();
    setTransportGlyph(elements.muteButton,
                      /unmut/i.test(audio.label()) ? GLYPH.sound : GLYPH.muted,
                      audio.label(), "Mute or unmute audio");
  });
  apply();
}

// Mirror the game identity onto the bezel LCD.
function updateLcd(title, meta) {
  if (elements.lcdTitle) elements.lcdTitle.textContent = (title || "NO DISC").toUpperCase();
  if (elements.lcdMeta) elements.lcdMeta.textContent = (meta || "").toUpperCase();
}

// Screen aspect. The ratio is published as two CSS custom properties rather
// than a single "4 / 3" string so the fullscreen rule can do arithmetic with
// it -- fitting the picture to the real display instead of assuming 16:9.
function wireAspectSelect() {
  const select = elements.aspectSelect;
  if (!select) return;
  const apply = (value) => {
    const [w, h] = String(value).split(":");
    const root = document.documentElement;
    root.style.setProperty("--aspect-w", String(Number(w) || 4));
    root.style.setProperty("--aspect-h", String(Number(h) || 3));
  };
  let saved = null;
  try { saved = localStorage.getItem("wasmDolphinAspectV2"); } catch {}
  if (saved && [...select.options].some((o) => o.value === saved)) select.value = saved;
  apply(select.value);
  select.addEventListener("change", () => {
    apply(select.value);
    try { localStorage.setItem("wasmDolphinAspectV2", select.value); } catch {}
  });
}


// The CRT fits itself with a CSS min() against the available height, but that
// needs to know how much vertical space the non-picture chrome takes -- the
// page header, the LCD strip, the footer and the paddings. That was a magic
// 210px, which overflowed by a few pixels in short windows because the real
// value changes with the layout. Measure it instead and publish it as
// --crt-chrome; the CSS keeps doing the fitting.
function wireScreenFit() {
  const set = elements.dropZone;
  const viewport = document.querySelector(".screen-viewport");
  if (!set || !viewport) return;

  let lastChrome = -1;
  const measure = () => {
    if (document.fullscreenElement) return;  // fullscreen has its own rule
    const setBox = set.getBoundingClientRect();
    const vpBox = viewport.getBoundingClientRect();
    // Everything above the console, plus the console's own non-picture parts,
    // plus the gap left below it.
    const above = setBox.top + window.scrollY;
    const withinSet = setBox.height - vpBox.height;
    const chrome = Math.max(0, Math.round(above + withinSet + 24));
    // Writing this property resizes the console, which retriggers the
    // ResizeObserver. Only write on a real change, or the two feed each other
    // forever.
    if (Math.abs(chrome - lastChrome) <= 1) return;
    lastChrome = chrome;
    document.documentElement.style.setProperty("--crt-chrome", `${chrome}px`);
  };

  measure();
  window.addEventListener("resize", measure, { passive: true });
  document.addEventListener("fullscreenchange", measure);
  // The panel toggle and aspect changes both reflow the console.
  if (window.ResizeObserver) new ResizeObserver(measure).observe(set);
}

function wireFileMounting() {
  elements.romInput.addEventListener("change", async (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) {
      await mountFile(file);
    }
  });

  for (const eventName of ["dragenter", "dragover"]) {
    elements.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropZone.classList.add("dragging");
      elements.dropBadge.textContent = "Release";
    });
  }

  for (const eventName of ["dragleave", "drop"]) {
    elements.dropZone.addEventListener(eventName, () => {
      elements.dropZone.classList.remove("dragging");
      elements.dropBadge.textContent = "Drop disc";
    });
  }

  elements.dropZone.addEventListener("drop", async (event) => {
    event.preventDefault();
    const [file] = event.dataTransfer.files;
    if (file) {
      await mountFile(file);
    }
  });
}

function updateScreenHud(info) {
  elements.hudFps.textContent = formatMetricNumber(info.presentationFps ?? info.fps);
  elements.hudVisualFps.textContent =
    info.visualChangeFps == null ? "n/a" : formatMetricNumber(info.visualChangeFps);
  elements.hudSpeed.textContent = `${Math.max(0, Number(info.gameSpeed) || 0)}%`;
  // gpu29: visualChangeFps is unsampled (=0) on the GPU path, so the HUD
  // read 0.0 forever and dynamic resolution never dropped (lag at Max).
  // Fall back to presentation FPS for both display and dynres feed.
  const dynFps = info.visualChangeFps > 0 ? info.visualChangeFps : (info.presentationFps ?? info.fps);
  if (elements.fpsBigValue) elements.fpsBigValue.textContent = formatMetricNumber(dynFps);
  if (elements.fpsBigPresent) elements.fpsBigPresent.textContent = formatMetricNumber(info.presentationFps ?? info.fps);
  if (elements.fpsBigSpeed) elements.fpsBigSpeed.textContent = `${Math.max(0, Number(info.gameSpeed) || 0)}%`;
  if (elements.fpsFsValue) elements.fpsFsValue.textContent = formatMetricNumber(dynFps);
  if (elements.fpsFsSpeed) elements.fpsFsSpeed.textContent = `${Math.max(0, Number(info.gameSpeed) || 0)}%`;
  host.updateDynamicResolution?.(dynFps); // gpu29: was visualChangeFps=0 on GPU -> dynres stuck at Max
  if (elements.resReadout) elements.resReadout.textContent =
    `render ${Math.round(640 * (host.presentationScale || 1))}×${Math.round(480 * (host.presentationScale || 1))} (${host.resolutionMode || "auto"}, fastsw=${host.fastSoftwareRaster}, ${host.videoBackend || ""}, ${BUILD_LABEL})`;
  elements.hudLatency.textContent = formatPresentationLag(info);
  elements.hudJit.textContent = parseJitState(info);
  elements.hudResolution.textContent = parsePresentationResolution(info);

  // Diagnostic fields parsed out of the worker's helper-stats string.
  const helper = String(info.ppcWasmHelperStats || "");
  elements.hudCoreFps.textContent = `${Math.max(0, Number(info.coreFps) || 0)}`;
  elements.hudFrame.textContent = `${info.frame ?? 0}`;

  const oglSwap = /\bogl_swap:(\d+)/.exec(helper)?.[1] ?? "0";
  elements.hudGlSwap.textContent = oglSwap;

  const present = /present\s+(\w+)\s+signal:(\w+)\s+mode:(\w+)/.exec(helper);
  if (present) {
    elements.hudMode.textContent = `${present[1]}/${present[3]}`;
  } else {
    elements.hudMode.textContent = "-";
  }

  const wd = /\bwd:(\d+)\/(\d+)/.exec(helper);
  elements.hudWatchdog.textContent = wd ? `${wd[1]}/${wd[2]}` : "0/0";

  const p95 = Number(info.presentationP95IntervalMs) || 0;
  const maxGap = Number(info.presentationMaxIntervalMs) || 0;
  elements.hudGap.textContent = `${Math.round(p95)}/${Math.round(maxGap)}`;

  const glerr = Number(info.oglGlError) || 0;
  elements.hudGlError.textContent = `0x${glerr.toString(16)}`;

  // §28v: richer diagnostic badges parsed from the worker helper
  // string so screenshots carry render/JIT health at a glance.
  const prim = /\bprim:(\d+)/.exec(helper)?.[1] ?? "0";
  const draw = /\bdraw:(\d+)/.exec(helper)?.[1] ?? "0";
  elements.hudDraw.textContent = `${prim}/${draw}`;

  const nz = /\bnz:(\d+)/.exec(helper)?.[1];
  elements.hudNz.textContent = nz == null ? "n/a" : nz;

  const under = /\bunderrun:(\d+)/.exec(helper)?.[1] ?? "0";
  const drop = /\bdrop:(\d+)/.exec(helper)?.[1] ?? "0";
  elements.hudUnderDrop.textContent = `${under}/${drop}`;

  const q = /\bqueue:(\d+)\/(\d+)/.exec(helper);
  const sig = /\bsignal:(\w+)/.exec(helper)?.[1] ?? "?";
  elements.hudQueue.textContent = q ? `${q[1]}/${q[2]}:${sig}` : `-:${sig}`;

  const jitc = /\bjitc:(\d+)\/(\d+)/.exec(helper);
  elements.hudJitCache.textContent = jitc ? `${jitc[1]}/${jitc[2]}` : "0/0";

  // §28cn per-slice CPU pthread profiler: avg/max/runOnlyMax wall time per
  // CoreTiming slice. max > 16000us = blew one 60Hz frame; runOnlyMax
  // separated from max so we can see whether the spike was compile-burst
  // or pure-emulation cost.
  const runloop = /\brunloop:(\d+)slices\/avg(\d+)us\/max(\d+)us\/runOnlyMax(\d+)us/.exec(helper);
  if (elements.hudRunloop) {
    elements.hudRunloop.textContent = runloop
      ? `${runloop[2]}/${runloop[3]}/${runloop[4]}`
      : "-/-/-";
  }

  const wgx = /\bwgx:d(\d+)\/mp(\d+)\/mb(\d+)\/sk(\d+)/.exec(helper);
  elements.hudWgx.textContent = wgx
    ? `d${wgx[1]} mp${wgx[2]} mb${wgx[3]} sk${wgx[4]}`
    : "-";

  if (elements.statusPill && elements.hudStatus) {
    const txt = elements.statusPill.textContent || "";
    elements.hudStatus.textContent = txt.length > 80 ? txt.slice(0, 77) + "..." : txt;
  }
}


// Pick the renderer from measured per-game results before the core loads.
//
// The id is read straight from the disc file rather than from the mounted core,
// because by the time the core can report it the backend is already fixed --
// changing it then would mean a restart, and the file selection is gone.
//
// Only applies when the user has not chosen a renderer explicitly, either by
// URL flag or in the settings panel. A measured default is a good guess, not a
// reason to override someone who has already decided.
async function applyGameProfile(file) {
  if (!elements.autoProfile?.checked) return;
  const videoExplicit = new URLSearchParams(window.location.search).has("video");
  let gameId = null;
  try {
    gameId = await readGameId(file);
  } catch {
    return;  // unreadable header is not a reason to fail the mount
  }
  const profile = lookupGameProfile(gameId);
  if (!profile) return;
  const backend = profile.renderer === "hardware" ? "WebGPU-Real" : "Software Renderer";
  const switched = videoExplicit ? false : host.applyVideoBackend(backend);
  const perf = host.applyPerfProfile?.(profile);
  if (perf) {
    if (elements.settingFastSw) elements.settingFastSw.value = String(host.fastSoftwareRaster);
    if (elements.settingResolution) elements.settingResolution.value = host.presentationScale <= 0.25 ? "0.25" : host.presentationScale <= 0.5 ? "half" : String(host.presentationScale);
    window.__webwiiLog?.add("info", `[perf] ${gameId} aggressive profile: fastsw=${host.fastSoftwareRaster} present=${host.presentationScale} oc=${host.cpuOverclock} jitwarmup=${host.ppcWasmJitWarmupFrames} tier=${host.ppcWasmJitTier}. renderer=${profile.renderer} (gpu54 Shubin defaults full res; ?video=software overrides)`);
  }
  if (switched || perf) {
    setStatus(`${gameId}: ${profile.renderer} renderer (${profile.why})`);
  }
}

let mountState = "idle"; // idle | mounting | mounted -- never double-mount the core
async function mountFile(file) {
  const lg = window.__webwiiLog;
  if (mountState === "mounting") {
    lg?.add("warn", `[disc] Still loading the previous game — ignoring "${file.name}". Wait for it to start.`);
    return;
  }
  if (mountState === "mounted") {
    // Dolphin core cannot mount a second disc over a running one (SYSCONF/
    // WiiRoot/IOS/Emu-Thread errors, freeze). Clean restart = reload page.
    const restart = window.confirm(
      "A game is already running.\n\nOK = restart the emulator (page reloads, then pick the game again)\nCancel = keep playing the current game");
    if (!restart) {
      lg?.add("warn", `[disc] Kept current game; ignored "${file.name}" (no double-mount).`);
      setStatus("Kept current game — new disc ignored. Pick again and choose Restart to switch.");
      return;
    }
    try { sessionStorage.setItem("webwii:pending-disc", file.name); } catch {}
    lg?.add("info", "[disc] Restarting emulator cleanly to switch games…");
    window.location.reload();
    return;
  }
  mountState = "mounting";
  lg?.hideBanner();
  lg?.add("info", `[disc] Picked "${file.name}" (${formatBytes(file.size)}). Loading core + disc…`);
  watchdog.arm();
  try {
    await applyGameProfile(file); lg?.add("info", `[boot] video=${host.videoBackend} jitwarmup=${host.ppcWasmJitWarmupFrames} tier=${host.ppcWasmJitTier} fastsw=${host.fastSoftwareRaster} oc=${host.cpuOverclock} pacing=${host.presentationPacing} present=${host.presentationScale} queue=${host.presentationQueueSize} speed=${host.emulationSpeed} timedrift=${host.correctTimeDrift} (gpu63)`);
    const game = await host.mountFile(file);
    lg?.add("info", `[disc] Mounted: ${game.name || file.name}` +
      (game.gameId ? ` · id ${game.gameId}` : "") +
      (game.platform ? ` · ${game.platform}` : "") +
      (game.region ? ` · ${game.region}` : ""));
    if (game.platform === "Wii" || /^[RS]/.test(game.gameId || "")) {
      lg?.add("info", "[wii] Wii game — at the strap-warning screen press X (Wii Remote A) or A on your controller.");
    }
    // Auto-unmute on disc boot. AudioController defaults to muted because
    // the AudioContext can only be created after a user gesture; the disc
    // mount click is the user gesture, so unmute here so audio actually
    // plays. Users can still mute via the button.
    if (audio.muted) {
      await audio.setMuted(false);
      setTransportGlyph(elements.muteButton,
                        /unmut/i.test(audio.label()) ? GLYPH.sound : GLYPH.muted,
                        audio.label(), "Mute or unmute audio");
    }
    host.setAudioMuted(audio.muted);
    syncGameInfo(game);
    host.start();
    mountState = "mounted";
    // Calibration: Wii pointer starts dead center; click the game to
    // pointer-lock the mouse there (Esc unlocks). See controller-panel.
    window.__webwiiCenterPointer?.();
    lg?.add("info", "[pointer] centered — click the game to lock the mouse in the middle (Esc unlocks).");
    saveSlots.refresh();
    lg?.add("info", "[disc] Game started. Watching frames — if it freezes, this log will say so.");
  } catch (error) {
    mountState = "idle";
    watchdog.disarm();
    lg?.add("error", "[disc] Load failed: " + (error?.stack || error?.message || error));
    setStatus("Could not load that game: " + error.message, "error");
  }
}

function syncGameInfo(game) {
  elements.gameTitle.textContent = game.name;
  elements.gameSize.textContent = game.size ? formatBytes(game.size) : "No file";
  const coreDetail = [game.gameId, game.platform, game.region].filter(Boolean).join(" / ");
  // Feed the bezel LCD the same identity, so hiding the side panel loses
  // nothing. Size sits next to the id/platform/region the panel showed.
  updateLcd(game.name, [coreDetail, game.size ? formatBytes(game.size) : ""]
    .filter(Boolean).join("  ·  "));
  elements.mountNote.textContent =
    host.mode === "dolphin"
      ? `${game.core || "Dolphin core"} active${coreDetail ? `: ${coreDetail}` : ""}`
      : "Demo WASM core active";
  syncBootInfo(game);
}

function syncBootInfo(game) {
  const mounted = host.mode === "dolphin" && game?.gameId;
  elements.bootStatus.textContent = mounted ? `${game.rootEntryCount ?? 0} root` : "No disc";
  elements.bootApploader.textContent = mounted
    ? [formatBytesMaybe(game.apploaderSize), game.apploaderDate].filter(Boolean).join(" / ")
    : "-";
  elements.bootDol.textContent = mounted ? formatOffsetSize(game.bootDolOffset, game.bootDolSize) : "-";
  elements.bootFst.textContent = mounted ? formatOffsetSize(game.fstOffset, game.fstSize) : "-";
  elements.bootImage.textContent = mounted ? formatImageSizes(game.rawSize, game.dataSize) : "-";
  elements.bootEntry.textContent = mounted ? formatHex(game.bootProbe?.dol?.entryPoint) || "-" : "-";
  elements.bootBlocker.textContent = mounted
    ? [game.bootProbe?.blocker, game.coreStatus].filter(Boolean).join(" / ") || "Boot probe unavailable"
    : "No boot attempt";
  renderRootEntries(mounted ? game.rootEntries ?? [] : []);
}

function renderRootEntries(entries) {
  elements.rootEntryList.replaceChildren();

  if (entries.length === 0) {
    const empty = document.createElement("span");
    empty.className = "root-entry-empty";
    empty.textContent = "No root entries";
    elements.rootEntryList.append(empty);
    return;
  }

  for (const entry of entries.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "root-entry";

    const name = document.createElement("span");
    name.textContent = entry.path || entry.name || "/";

    const size = document.createElement("strong");
    size.textContent = entry.directory ? "dir" : formatBytesMaybe(entry.size);

    row.append(name, size);
    elements.rootEntryList.append(row);
  }
}

function wireKeyboard() {
  document.addEventListener("keydown", (event) => {
    if (event.repeat) {
      return;
    }

    const button = resolveKeyboardButton(event.code);
    if (!button) {
      return;
    }

    event.preventDefault();
    const nextKeyboard = updatePressedSet(keyboardPressed, button, true);
    keyboardPressed.clear();
    for (const pressed of nextKeyboard) keyboardPressed.add(pressed);
    syncInput("Keyboard");
  });

  document.addEventListener("keyup", (event) => {
    const button = resolveKeyboardButton(event.code);
    if (!button) {
      return;
    }

    event.preventDefault();
    keyboardPressed.delete(button);
    syncInput("Keyboard");
  });

  window.addEventListener("blur", () => {
    if (keyboardPressed.size) {
      keyboardPressed.clear();
      syncInput(gamepadPressed.size ? "Gamepad" : touchPressed.size ? "Touch" : "Keyboard");
    }
  });
}

function wireTouchControls() {
  const touchButtons = document.querySelectorAll("[data-touch-button]");
  for (const button of touchButtons) {
    const control = button.dataset.touchButton;
    const press = (event) => {
      event.preventDefault();
      touchPressed = updatePressedSet(touchPressed, control, true);
      syncInput("Touch");
    };
    const release = (event) => {
      event.preventDefault();
      touchPressed = updatePressedSet(touchPressed, control, false);
      syncInput("Touch");
    };

    button.addEventListener("pointerdown", press);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("pointerleave", release);
  }
}

function wireGamepadPolling() {
  // §28cj diagnostic + escape-hatch modes. URL params:
  //   ?nogamepad=1     — skip gamepad polling entirely; keyboard-only play
  //   ?gamepaddebug=1  — per-frame console dump + sticky on-page HUD of
  //                      every navigator.getGamepads() entry (id, mapping,
  //                      axes, pressed buttons). Use to attribute phantom
  //                      inputs when split-deadzone tuning isn't enough.
  const params = new URLSearchParams(window.location.search);
  if (params.get("nogamepad") === "1") {
    console.log("[gamepad] disabled via ?nogamepad=1 — keyboard/touch only this session");
    return;
  }
  const debugGamepad = params.get("gamepaddebug") === "1";
  const legacyGamepadPoll = params.get("legacygamepadpoll") === "1";
  let _gpLastLog = 0;
  let _gpHud = null;
  if (debugGamepad) {
    _gpHud = document.createElement("pre");
    _gpHud.id = "gamepad-debug-hud";
    Object.assign(_gpHud.style, {
      position: "fixed",
      top: "8px",
      right: "8px",
      maxWidth: "560px",
      maxHeight: "60vh",
      overflow: "auto",
      padding: "8px 10px",
      background: "rgba(0,0,0,0.85)",
      color: "#0f0",
      font: "11px/1.3 ui-monospace,Menlo,Consolas,monospace",
      zIndex: 99999,
      pointerEvents: "none",
      whiteSpace: "pre",
      border: "1px solid #0f0",
      borderRadius: "4px"
    });
    _gpHud.textContent = "[gamepad-debug] waiting for first poll…";
    document.body.appendChild(_gpHud);
  }

  // Poll on a 2ms interval rather than rAF. The Gamepad API has no event
  // model so we must poll, but rAF caps the cadence at the display refresh
  // rate (~16.7ms), which adds a worst-case full-frame of latency to every
  // gamepad input. setInterval at 2ms cuts that floor to ~2ms.
  const poll = () => {
    const pads = navigator.getGamepads?.() ?? [];
    // §28ck device selection. `pads.find(Boolean)` (the old code) picked
    // index [0] regardless of whether it was a real controller or a
    // phantom HID device with empty mapping and axes stuck at extremes
    // (e.g. Xbox accessory at Product 0x03c3 with all axes pinned to -1).
    // Prefer pads with W3C `mapping === "standard"` — those are real
    // controllers whose button/axis indexes match our STANDARD_GAMEPAD_*
    // assumptions. Fall back to first non-null only if no standard pad
    // is present. Among multiple standard pads, the one with the highest
    // button count usually wins (Xbox Wireless = 17, generic = fewer).
    const firstPad = selectPreferredGamepad(pads);

    if (debugGamepad) {
      const now = performance.now();
      if (now - _gpLastLog > 250) {
        _gpLastLog = now;
        const lines = [`[gamepad-debug] pads.length=${pads.length} t=${(now/1000).toFixed(1)}s`];
        let anyPad = false;
        for (let i = 0; i < pads.length; i++) {
          const p = pads[i];
          if (!p) { lines.push(`  [${i}] null`); continue; }
          anyPad = true;
          const axes = (p.axes || []).map((a, j) => `a${j}=${a.toFixed(3)}`).join(" ");
          const pressedBtns = [];
          for (let b = 0; b < (p.buttons || []).length; b++) {
            const btn = p.buttons[b];
            if (btn?.pressed || (btn?.value ?? 0) > 0.05) {
              pressedBtns.push(`b${b}=${(btn.value ?? (btn.pressed ? 1 : 0)).toFixed(2)}`);
            }
          }
          lines.push(`  [${i}] id="${p.id}"`);
          lines.push(`      mapping=${p.mapping || "?"} connected=${p.connected} buttons=${(p.buttons||[]).length} axes=${(p.axes||[]).length}`);
          lines.push(`      ${axes}`);
          lines.push(`      pressed:[${pressedBtns.join(" ") || "(none)"}]`);
        }
        if (!anyPad) lines.push("  (no gamepad detected yet — press a button on the controller to wake the API)");
        const text = lines.join("\n");
        if (_gpHud) _gpHud.textContent = text;
        // Also log once per second to console for copy-paste convenience.
        if (now - (_gpLastLog - 250) > 1000 || _gpLastLog < 1500) {
          // eslint-disable-next-line no-console
          console.log(text);
        }
      }
    }

    const nextGamepadInput = firstPad ? readGamepadInput(firstPad) : null;
    if (!legacyGamepadPoll && gamepadInputsEqual(lastGamepadInput, nextGamepadInput)) {
      return;
    }

    lastGamepadInput = nextGamepadInput;
    gamepadPressed = nextGamepadInput?.pressed ?? new Set();
    gamepadInputState = nextGamepadInput?.state ?? null;

    if (gamepadPressed.size > 0) {
      syncInput("Gamepad");
    } else {
      syncInput(elements.inputSource.textContent === "Gamepad" ? "Keyboard" : elements.inputSource.textContent);
    }
  };

  // gpu48: 2ms poll = 500 getGamepads()/s even with no pad (upstream
  // polls per frame). Adaptive: 8ms with a pad, 250ms without.
  const pollLoop = () => { poll(); setTimeout(pollLoop, lastGamepadInput ? 8 : 250); };
  pollLoop();
}

function syncInput(source) {
  combinedPressed = mergePressedSets(keyboardPressed, touchPressed, gamepadPressed);
  host.setInputState(inputStateFromPressed(combinedPressed, gamepadInputState));
  elements.inputSource.textContent = source;

  for (const chip of elements.controlGrid.children) {
    chip.classList.toggle("active", combinedPressed.has(chip.dataset.control) ||
      (window.__webwiiWiimote?.pressed?.has?.(chip.dataset.control) ?? false));
  }
}

// Phase 4: send Wii Remote state to the core every frame-ish.
// Buttons bitmask must match SetWiimoteState in dolphin_web_discio.cpp.
const WIIMOTE_BITS = { A: 1, B: 2, "1": 4, "2": 8, PLUS: 16, MINUS: 32, HOME: 64,
  D_UP: 128, D_DOWN: 256, D_LEFT: 512, D_RIGHT: 1024, SHAKE: 2048 };
let shakePhase = 0;
let lastWiimoteButtons = 0;
setInterval(() => {
  const wm = window.__webwiiWiimote;
  if (!wm || !host.setWiimoteState) return;
  let buttons = 0;
  for (const b of wm.pressed || []) buttons |= WIIMOTE_BITS[b] || 0;
  if (buttons !== lastWiimoteButtons) {
    lastWiimoteButtons = buttons;
    window.__webwiiLog?.add("info",
      `[wiimote] buttons sent to core: ${[...(wm.pressed || [])].join(" ") || "(none)"}`);
  }
  const pointerVisible = wm.pointer?.visible;
  // Tilt -> accel (milli-g). Shake = alternating accel spike.
  let accelX = Math.round((wm.tilt?.x || 0) * 1000);
  let accelY = Math.round((wm.tilt?.y || 0) * 1000);
  let accelZ = 1000;
  const ncPre = window.__webwiiNunchuk;
  if (wm.shake || wm.shakeDirs?.size || ncPre?.shake || ncPre?.shakeDirs?.size) shakePhase ^= 1;
  if (wm.shake) {
    accelX += shakePhase ? 2500 : -2500;
    accelZ = shakePhase ? 2500 : -500;
  }
  if (wm.shakeDirs?.size) {
    const s = shakeAccel(wm.shakeDirs, shakePhase);
    accelX += s.x; accelY += s.y; accelZ += s.z;
  }
  // Horizontal/sideways: rotate gravity+tilt+shake into remote axes.
  ({ x: accelX, y: accelY, z: accelZ } =
    rotateAccelForOrientation({ x: accelX, y: accelY, z: accelZ }, wm.orientation));
  // gpu55: Shubin core takes pointer via cStick (direct screen coords),
  // NOT IR camera coords — mirroring X reversed left/right (gpu54 report).
  const cam = pointerVisible ? wm.pointer : null;
  const nc = window.__webwiiNunchuk;
  // gpu48: dedupe unchanged wiimote/nunchuk sends (was 62 postMessages/s
  // forever); shake/pointer changes still send immediately, 100ms heartbeat.
  const _wmKey = [buttons, pointerVisible ? Math.round(wm.pointer.x*1023) : -1,
    pointerVisible ? Math.round(wm.pointer.y*767) : -1, accelX, accelY, accelZ,
    nc ? Math.round((nc.stickX||0)*1000) : 0, nc ? Math.round((nc.stickY||0)*1000) : 0,
    nc ? (nc.c?1:0)|(nc.z?2:0) : 0, nc?.shake||nc?.shakeDirs?.size ? shakePhase : -1, nc ? Math.round((nc.tiltX||0)*1000) : 0].join(",");
  const _wmNow = performance.now();
  if (_wmKey === setInterval._lastWmKey && _wmNow - (setInterval._lastWmAt||0) < 100) return;
  setInterval._lastWmKey = _wmKey; setInterval._lastWmAt = _wmNow;
  // gpu51: single combined send (was setNunchukState + setWiimoteState =
  // two adapter postMessages per cycle).
  const ncState = nc ? {
    stickX: Math.round((nc.stickX || 0) * 1000),
    stickY: Math.round((nc.stickY || 0) * 1000),
    buttons: (nc.c ? 1 : 0) | (nc.z ? 2 : 0),
    accelX: Math.round((nc.tiltX || 0) * 1000), accelY: 0, accelZ: 1000
  } : null;
  if (ncState && (nc.shake || nc.shakeDirs?.size)) {
    if (nc.shake) { ncState.accelX += shakePhase ? 2500 : -2500; ncState.accelZ = shakePhase ? 2500 : -500; }
    if (nc.shakeDirs?.size) { const s = shakeAccel(nc.shakeDirs, shakePhase);
      ncState.accelX += s.x; ncState.accelY += s.y; ncState.accelZ += s.z; }
  }
  host.setRemoteState({
    buttons,
    pointerX: cam ? Math.round(cam.x * 1023) : -1,
    pointerY: cam ? Math.round(cam.y * 767) : -1,
    accelX, accelY, accelZ
  }, ncState);
}, 16);

function renderControlGrid() {
  const fragment = document.createDocumentFragment();

  for (const label of ["A","B","1","2","PLUS","MINUS","HOME","D_UP","D_DOWN","D_LEFT","D_RIGHT","SHAKE"]) {
    const chip = document.createElement("span");
    chip.className = "control-chip";
    chip.dataset.control = label;
    chip.textContent = formatControlLabel(label);
    fragment.append(chip);
  }

  elements.controlGrid.append(fragment);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatBytesMaybe(bytes) {
  return Number.isFinite(bytes) && bytes >= 0 ? formatBytes(bytes) : "";
}

function formatHex(value) {
  return Number.isFinite(value) && value >= 0 ? `0x${Math.trunc(value).toString(16).toUpperCase()}` : "";
}

function formatLargeInteger(value) {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString("en-US") : "0";
}

function formatMetricNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "0";
  }

  return numeric >= 10 ? String(Math.round(numeric)) : numeric.toFixed(1);
}

function formatPresentationLag(info) {
  const frameLag = Math.max(0, Number(info.presentationFrameLag) || 0);
  return `${frameLag.toFixed(0)}f`;
}

function parseJitState(info) {
  const helperStats = info.ppcWasmHelperStats || "";
  const match = /(?:^|\s)jit:([a-z0-9_-]+)/i.exec(helperStats);
  if (match) {
    return match[1] === "on" ? "JIT on" : `JIT ${match[1]}`;
  }

  if ((info.ppcWasmBlockCompileCount || 0) > 0 || (info.ppcWasmBlockRunCount || 0) > 0) {
    return "JIT active";
  }

  return currentSettings.wasmjit === "1" ? "JIT armed" : "JIT off";
}

function parsePresentationResolution(info) {
  const helperStats = info.ppcWasmHelperStats || "";
  const match = /present:(\d+x\d+)/i.exec(helperStats);
  if (match) {
    return match[1];
  }

  return `${elements.screen.width}x${elements.screen.height}`;
}

function formatOffsetSize(offset, size) {
  const parts = [formatHex(offset), formatBytesMaybe(size)].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : "-";
}

function formatImageSizes(rawSize, dataSize) {
  const raw = formatBytesMaybe(rawSize);
  const data = formatBytesMaybe(dataSize);
  return raw && data ? `${raw} / ${data}` : raw || data || "-";
}

async function runSmokeScenario() {
  const scenario = new URLSearchParams(window.location.search).get("smoke");
  if (scenario !== "melee") {
    return;
  }

  const header = new Uint8Array(0x3000);
  header.set(new TextEncoder().encode("GALE01"), 0);
  header.set([0xc2, 0x33, 0x9f, 0x3d], 0x1c);
  header.set(new TextEncoder().encode("Super Smash Bros. Melee"), 0x20);
  header.set([0x00, 0x00, 0x00, 0x01], 0x458);
  header.set(new TextEncoder().encode("2026/05/05"), 0x2440);
  writeU32BE(header, 0x420, 0x1000);
  writeU32BE(header, 0x424, 0x2800);
  writeU32BE(header, 0x428, 0x24);
  writeU32BE(header, 0x1000, 0x100);
  writeU32BE(header, 0x1048, 0x80003100);
  writeU32BE(header, 0x1090, 0x40);
  writeU32BE(header, 0x10d8, 0x80400000);
  writeU32BE(header, 0x10dc, 0x1000);
  writeU32BE(header, 0x10e0, 0x80003100);
  writeU32BE(header, 0x2454, 0x20);
  writeU32BE(header, 0x2458, 0x10);
  writeU32BE(header, 0x2800, 0x01000000);
  writeU32BE(header, 0x2804, 0);
  writeU32BE(header, 0x2808, 2);
  writeU32BE(header, 0x280c, 0);
  writeU32BE(header, 0x2810, 0x2900);
  writeU32BE(header, 0x2814, 4);
  header.set(new TextEncoder().encode("opening.bnr"), 0x2818);
  header.set(new TextEncoder().encode("BNR1"), 0x2900);

  const file = new File([header], "Super Smash Bros Melee.iso", {
    type: "application/octet-stream"
  });
  await mountFile(file);
  window.__wasmDolphinSmoke = {
    mode: host.mode,
    game: host.game
  };
}

function writeU32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

// gpu19: exhaustive graphics auto-diagnostic (SMG blue-3D hunt).
// Cycles every mode 2.5s with a big yellow label; whichever label is
// showing when the 3D appears identifies the culprit in one run.
(() => {
  const btn = document.getElementById("diagCycleBtn");
  const overlay = document.getElementById("diagOverlay");
  const select = document.getElementById("diagModeSelect");
  if (select) for (const m of DIAG_MODES) {
    const o = document.createElement("option");
    o.value = m.id; o.textContent = `${m.label} — ${m.desc}`; select.appendChild(o);
  }
  let timer = null, idx = 0;
  const apply = (m) => {
    host.setDiagMode(m.id);
    if (select) select.value = m.id;
    if (overlay) {
      overlay.style.display = m.id === "normal" && !timer ? "none" : "block";
      overlay.textContent = `🔬 ${m.label}`;
    }
    window.__webwiiLog?.add("info", `[diag] ${m.label} — ${m.desc}. If 3D appears NOW, this mode is the culprit!`);
  };
  const stop = () => {
    if (timer) clearInterval(timer); timer = null; idx = 0;
    if (btn) btn.textContent = "🔬 Auto-diagnose";
    apply(DIAG_MODES[0]);
    if (overlay) overlay.style.display = "none";
  };
  btn?.addEventListener("click", () => {
    if (timer) { stop(); return; }
    if (btn) btn.textContent = "⏹ Stop diagnose";
    idx = 0; apply(DIAG_MODES[0]);
    timer = setInterval(() => {
      idx++;
      if (idx >= DIAG_MODES.length) { stop(); return; }
      apply(DIAG_MODES[idx]);
    }, 2500);
  });
  select?.addEventListener("change", () => {
    if (timer) { clearInterval(timer); timer = null; if (btn) btn.textContent = "🔬 Auto-diagnose"; }
    apply(DIAG_MODES.find((m) => m.id === select.value) || DIAG_MODES[0]);
  });
  // ?diag=<mode> deep link for single-mode A/B.
  const q = new URLSearchParams(location.search).get("diag");
  if (q && DIAG_MODES.some((m) => m.id === q)) {
    const iv = setInterval(() => {
      if (host.adapter) { clearInterval(iv); apply(DIAG_MODES.find((m) => m.id === q)); }
    }, 500);
  }
})();
