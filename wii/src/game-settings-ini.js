// Per-game Dolphin GameSettings INIs, written into the core user dir
// (/dolphin-user/GameSettings/<id>.ini) before BootDisc so Dolphin's
// GameConfigLoader applies them for that title.
//
// Why this exists: the wasm core does NOT bundle Dolphin's Sys/GameSettings
// (verified: no GameSettings in the core JS), so upstream's required
// per-game settings never applied. Super Mario Galaxy is the known case:
// upstream RMG.ini requires CPU EFB access (pull-star / background EFB
// reads) + deferred invalidation + arbitrary mipmap detection. Without
// EFB access the background 3D layer does not render on the GPU path.
// FastDepthCalc is also disabled for SMG: fast depth is a precision hack
// and SMG's far background sits at the depth extremes where it breaks.

export const GAME_SETTINGS_INI = {
  // Super Mario Galaxy (all regions share upstream RMG.ini)
  RMGE01: "smg", RMGP01: "smg", RMGJ01: "smg", RMGK01: "smg",
};

const INI_BODIES = {
  smg: [
    "# Super Mario Galaxy - upstream RMG.ini + fast-depth off (WebWii)",
    "[Video_Hacks]",
    "EFBAccessEnable = True",
    "EFBAccessDeferInvalidation = True",
    // Background renders through a fullscreen EFB copy; deferred
    // copies can present it stale/empty, so copy immediately.
    "DeferEFBCopies = False",
    "[Video_Settings]",
    "FastDepthCalc = False",
    "[Video_Enhancements]",
    "ArbitraryMipmapDetection = True",
    "",
  ].join("\n"),
};

/** INI body for a game id, or null when the title needs none. */
export function gameSettingsIni(gameId) {
  if (!gameId) return null;
  const key = GAME_SETTINGS_INI[String(gameId).toUpperCase()];
  return key ? INI_BODIES[key] : null;
}

/** User-dir path Dolphin's GameConfigLoader reads for this title. */
export function gameSettingsIniPath(gameId) {
  return `/dolphin-user/GameSettings/${String(gameId).toUpperCase()}.ini`;
}
