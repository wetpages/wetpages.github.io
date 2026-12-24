// gpu19: exhaustive A/B diagnostic modes for the SMG blue-3D hunt.
// One run of the auto-cycle (2.5s per mode, big on-screen label)
// identifies the culprit: whichever label is showing when the 3D
// background appears is the answer. Modes are applied live in the
// discio worker (pipeline variants keyed by mode); "normal" restores
// shipping behaviour exactly.
export const DIAG_MODES = [
  { id: "normal", label: "0 NORMAL (baseline)", desc: "shipping behaviour" },
  { id: "kitchen", label: "1 KITCHEN SINK (everything open)", desc: "blend off + depth always + cull none + writeMask all + alpha floor" },
  { id: "constfs", label: "2 CONST MAGENTA FS (TEV bypass)", desc: "geometry test: magenta shapes = rasterises, FS/TEV is culprit" },
  { id: "blendoff", label: "3 BLEND OFF", desc: "no blending anywhere" },
  { id: "alphaoff", label: "4 ALPHA FLOOR OFF", desc: "original FS alpha (gpu15 behaviour)" },
  { id: "alphaon", label: "5 ALPHA FLOOR ON (all games)", desc: "FS alpha forced 1 on src-alpha pipelines" },
  { id: "depAlways", label: "6 DEPTH ALWAYS", desc: "nothing depth-rejected" },
  { id: "cullnone", label: "7 CULL NONE", desc: "no face culling" },
  { id: "frontflip", label: "8 FRONT FACE FLIP (winding)", desc: "frontFace ccw instead of cw" },
  { id: "writemask", label: "9 WRITE MASK ALL (RGBA)", desc: "colour+alpha writes forced on" },
  { id: "vcolor", label: "10 VERTEX COLOUR ONLY", desc: "FS returns vertex colour, ignores TEV/texture" },
  { id: "nodiscard", label: "11 NO DISCARD (alpha test off)", desc: "discard stripped from FS" },
  { id: "uvvis", label: "12 UV VISUALISE", desc: "sample replaced by UV gradient" },
  { id: "skipblend", label: "13 SKIP BLENDED DRAWS", desc: "only opaque draws render" },
  { id: "skipalways", label: "14 SKIP DEPTH-ALWAYS DRAWS", desc: "fullscreen quads dropped" },
  { id: "efbdirect", label: "15 EFB DIRECT PRESENT", desc: "present EFB, bypass XFB copy" },
  { id: "xfbpresent", label: "16 XFB PRESENT", desc: "present last XFB entry" },
  { id: "dummytint", label: "17 DUMMY TEXTURE GREEN", desc: "missing/unsupported textures glow green" },
  // gpu21: SMG save-screen asteroids flash under depth-always+write-off
  // (painter order: later sky/background draws overwrite them). Split
  // the two halves of the proven mode so one cycle tells which matters.
  { id: "depAlwaysWrite", label: "18 DEPTH ALWAYS + WRITE ON", desc: "nothing depth-rejected, depth buffer still written" },
  { id: "depAlwaysNoWrite", label: "19 DEPTH ALWAYS + WRITE OFF", desc: "gpu20 SMG behaviour: pure painter order" },
  { id: "depSelective", label: "20 DEPTH SELECTIVE (write draws keep compare)", desc: "depth-writing draws occlude properly, no-write draws always pass" },
  // gpu23: SMG best-combo A/B (gpu22 ccw flip = white bg/ghosting)
  { id: "smg23", label: "21 SMG GPU23 COMBO (cw + selective alpha)", desc: "shipping SMG profile, explicit" },
  { id: "smg23flip", label: "22 SMG GPU23 + FRONT FLIP (gpu22-like)", desc: "combo plus ccw winding A/B" },
  { id: "smg23noalpha", label: "23 SMG GPU23 NO ALPHA FLOOR", desc: "combo without selective alpha floor" },
  // gpu24: gpu23 background showed but foreground 3D vanished. The two
  // gpu23 changes that can hide foreground are isolated below: selective
  // alpha (foreground blended/no-depth-write draws keep FS alpha 0) and
  // opaque-only depthWrite (blended foreground stops writing depth).
  { id: "smg24", label: "24 SMG GPU24 FOREGROUND (alpha all + orig depthWrite)", desc: "shipping SMG profile, explicit" },
  { id: "smg24selalpha", label: "25 SMG GPU24 SELECTIVE ALPHA ONLY", desc: "gpu23 selective alpha, original depthWrite: foreground gone = alpha culprit" },
  { id: "smg24opaque", label: "26 SMG GPU24 OPAQUE-ONLY WRITE ONLY", desc: "alpha floor all, gpu23 opaque-only depthWrite: foreground gone = write culprit" },
  { id: "smg24cullnone", label: "27 SMG GPU24 + CULL NONE", desc: "gpu24 combo with culling off (foreground winding A/B)" },
  // gpu25: save-screen asteroids still missing (background+planets show).
  // Target that screen: isolate cull vs alpha-test discard vs blend state.
  { id: "smg25", label: "28 SMG GPU25 ASTEROID COMBO", desc: "shipping: cull none + alpha floor any blend + no discard" },
  { id: "smg25cull", label: "29 ASTEROID CULL NONE ONLY", desc: "gpu24 + cull none: asteroids appear = winding/cull culprit" },
  { id: "smg25alpha", label: "30 ASTEROID ALPHA ANY-BLEND ONLY", desc: "alpha floor any blend/depth state: appear = blend-state filter culprit" },
  { id: "smg25nodiscard", label: "31 ASTEROID NO DISCARD ONLY", desc: "discard stripped: appear = alpha-test culprit" },
  { id: "smg25blendoff", label: "32 ASTEROID BLEND OFF ONLY", desc: "gpu24 + blend off: appear = blending culprit" },
  // gpu26: gpu25 combo applied to EVERY draw turned the title logo
  // (2D alpha-cutout quad, depthTest off) into a white rectangle:
  // alpha floor + discard-strip made its transparent texels opaque.
  // Shipping combo is narrowed to depth-tested 3D draws; 34 keeps
  // the broad gpu25 combo for A/B (white title = reproduced).
  { id: "smg26", label: "33 SMG GPU26 NARROWED (3D only)", desc: "shipping: asteroid combo only on depth-tested draws, title/UI untouched" },
  { id: "smg26broad", label: "34 SMG GPU25 BROAD COMBO (white title)", desc: "combo on every draw: title white blob = narrowing was the fix" },
  // gpu27: gpu26 no asteroids + flashing + laggy. Normal reverts to
  // gpu21/24 best combo + MP8-style perf profile; draw-diag stats in log.
  { id: "smg27", label: "35 SMG GPU27 BEST COMBO", desc: "shipping: depth-always + orig depthWrite + alpha floor, cull/discard normal" },
  { id: "smg27seldepth", label: "36 SMG GPU27 + SELECTIVE DEPTH", desc: "writing draws keep real compare (occlusion): asteroids solid = painter order was flashing" },
  { id: "smg28", label: "38 SMG GPU28 ALPHA FLOOR FIXED", desc: "shipping: struct-output alpha floor really registers + WBFS profile/fastsw=0" },
  { id: "smg27nodt", label: "37 ASTEROID NO-DEPTH-TEST COMBO", desc: "combo only on depthTest-off draws: asteroids appear = they are 2D-state draws" },
  // gpu29: gpu28 alpha floor REALLY applied (struct fix) and 3D flashes
  // but does not show = floor-all turned blended particles/overlays into
  // opaque sheets + depth-always painter order lets sky overwrite world.
  // Shipping: selective depth (writing draws keep flipped compare) +
  // selective alpha (floor only depth-writing draws). 40/41 isolate halves.
  { id: "smg29", label: "39 SMG GPU29 SELECTIVE DEPTH+ALPHA", desc: "shipping: writing draws occlude, blended keep real alpha" },
  { id: "smg29alphaall", label: "40 GPU29 + ALPHA FLOOR ALL (gpu28 alpha)", desc: "flashing returns = alpha-all was covering 3D" },
  { id: "smg29depalways", label: "41 GPU29 + DEPTH ALWAYS (gpu28 depth)", desc: "flashing returns = painter order was covering 3D" },
  // gpu30: gpu29 partially blue + no 3D = selective DEPTH was wrong half
  // (writing world draws rejected by flipped compare again, as pre-gpu20).
  // Shipping = diag41: depth-always (proven) + selective alpha (gpu28
  // floor-all flashing sheets avoided). 43/44 isolate halves again.
  { id: "smg30", label: "42 SMG GPU30 DEPTH-ALWAYS + SELECTIVE ALPHA", desc: "shipping: proven depth, blended keep real alpha" },
  { id: "smg30seldepth", label: "43 GPU30 + SELECTIVE DEPTH (gpu29 repro)", desc: "partial blue/no 3D returns = selective depth culprit" },
  { id: "smg30alphaall", label: "44 GPU30 + ALPHA FLOOR ALL (gpu28 repro)", desc: "flashing sheets return = floor-all culprit" },
  // gpu31: Jaspy: 3D only shows in diag 8 FRONT FACE FLIP. Bake ccw
  // into SMG normal for depth-tested 3D draws only (2D/title/UI keep
  // cw = gpu22 white/ghosting fix), depth-always + selective alpha kept.
  { id: "smg31", label: "45 SMG GPU31 CCW 3D-ONLY (diag8 baked)", desc: "shipping: frontFace ccw depth-tested, cw UI, selective alpha" },
  { id: "smg31diag8", label: "46 GPU31 EXACT DIAG8 (ccw all, write off, no alpha)", desc: "proven diag8 state exactly: works here not 45 = narrowing/alpha/write culprit" },
  { id: "smg31cw", label: "47 GPU31 CW (flip off A/B)", desc: "gpu31 without flip: 3D gone = flip load-bearing" },
  // gpu32: gpu31 3D shows but sky white, ghosting, metallic transparent.
  // Sky = blended dw0 class flipped by gpu31 (front_facing lighting);
  // metallic = selective alpha flooring blended dw overlays. Shipping:
  // flip only opaque dw world, sky/blended cw, no alpha floor.
  { id: "smg32", label: "48 SMG GPU32 FLIP OPAQUE ONLY", desc: "shipping: ccw opaque depth-writing, sky/blended cw, no alpha floor" },
  { id: "smg32allflip", label: "49 GPU32 ALL-FLIP (gpu31 repro)", desc: "white sky/ghosting returns = blended flip culprit" },
  { id: "smg32alpha", label: "50 GPU32 + SELECTIVE ALPHA", desc: "metallic returns = alpha floor culprit" },
  { id: "smg32cullnone", label: "51 GPU32 + CULL NONE OPAQUE", desc: "ghosting gone = culled front faces were ghosting" },
  // gpu33: gpu32 wrong colours/metallic/bottom-half white. ccw flip
  // inverts front_facing lighting; cw+cull-swap keeps same triangles.
  { id: "smg33", label: "52 SMG GPU33 CULL-SWAP + SKY ALPHA", desc: "shipping: cw, cull swapped opaque, sky-sheet alpha floored" },
  { id: "smg33ccw", label: "53 GPU33 CCW FLIP (gpu32 repro)", desc: "metallic/wrong colours return = front_facing culprit" },
  { id: "smg33nosky", label: "54 GPU33 NO SKY ALPHA", desc: "white bottom returns = sky alpha culprit" },
  // gpu34: 10fps, asteroids (missing foreground) gone, half-white sometimes.
  { id: "smg34", label: "55 SMG GPU34 ASTEROID+PERF", desc: "shipping: cull-swap all depth-tested non-sky, present 0.25, diag tallies off normal" },
  { id: "smg34opaque", label: "56 GPU34 OPAQUE-ONLY SWAP (gpu33 repro)", desc: "asteroids gone = they are blended/dw0 draws" },
  { id: "smg34cullnone", label: "57 GPU34 + CULL NONE 3D", desc: "asteroids appear = cull-none needed" },
  // gpu35 TEST EVERYTHING: gpu34 3D yes, no bg, ghosting, metallic.
  { id: "smg35", label: "58 SMG GPU35 FRONT-SWAP+FF-INVERT+SKY", desc: "shipping guess" },
  { id: "smg35noff", label: "59 FRONT-SWAP NO FF INVERT", desc: "metallic returns = ff invert was fix" },
  { id: "smg35swapallff", label: "60 SWAP ALL + FF INVERT (gpu34+ff)", desc: "bg gone = back-swap culled sky" },
  { id: "smg35ccw", label: "61 CCW FLIP DT + BROAD SKY ALPHA", desc: "diag8 narrowed" },
  { id: "smg35cullnoneff", label: "62 CULL NONE DT + FF INVERT", desc: "ghost gone = culling" },
  { id: "smg35cullnone", label: "63 CULL NONE DT", desc: "both faces" },
  { id: "smg35origff", label: "64 ORIGINAL CULL + FF INVERT", desc: "lighting only" },
  { id: "smg35skyblendoff", label: "65 FRONT-SWAP + SKY BLEND OFF", desc: "bg appears = sky blend" },
  { id: "smg35alphaall", label: "66 FRONT-SWAP + ALPHA ALL", desc: "alpha sheets?" },
  { id: "smg35alphanone", label: "67 FRONT-SWAP NO ALPHA", desc: "bg gone = sky alpha needed" },
  { id: "smg35dwon", label: "68 FRONT-SWAP DEPTH WRITE ON", desc: "ghost gone = painter order" },
  { id: "smg35dwoff", label: "69 FRONT-SWAP DEPTH WRITE OFF", desc: "exact diag8 depth" },
  { id: "smg35seldepth", label: "70 FRONT-SWAP SELECTIVE DEPTH", desc: "real occlusion" },
  { id: "smg35skycullnone", label: "71 FRONT-SWAP SKY CULL NONE", desc: "bg appears = sky culled" },
  { id: "smg35skyblendalpha", label: "72 SKY BLEND OFF + ALPHA", desc: "sky opaque" },
  { id: "smg35wm", label: "73 FRONT-SWAP WRITE MASK ALL", desc: "alpha write" },
  { id: "smg35nodiscard", label: "74 FRONT-SWAP NO DISCARD+ALPHA", desc: "alpha-test" },
  { id: "smg35exact8sky", label: "75 EXACT DIAG8 + SKY ALPHA", desc: "ccw all write off" },
  // gpu36: Jaspy: diag 14 (skip depth-always draws) or 15 (EFB direct
  // present) flashes asteroids CORRECT colour. 14/15 share: NO smgProfile
  // overrides (original cull/frontFace/FS -- no cull-swap, no ff-invert
  // [diag64], no sky-blend-off [diag65]) + depth-always + depthWrite OFF.
  // Shipping = that base + narrowed 14 (skip first blended orig-always
  // quad after 3D) + solidified 15 (EFB hold-texture present, no flicker).
  { id: "smg36", label: "76 SMG GPU36 DIAG14+15 BAKED", desc: "shipping: original cull/FS, depth-always dw-off, skip overlay quad, EFB hold present" },
  { id: "smg36base", label: "77 GPU36 BASE ONLY (14/15 common)", desc: "no skip, no EFB hold: asteroids gone = skip/present load-bearing" },
  { id: "smg36skip", label: "78 GPU36 BASE + SKIP QUAD ONLY", desc: "diag14 narrowed, XFB present" },
  { id: "smg36efb", label: "79 GPU36 BASE + EFB HOLD ONLY", desc: "diag15 solidified, no skip" },
  // gpu40 REVERT: gpu37 clear-aware hold, gpu38 fb0 suppression +
  // complete-frame gate + pacing, gpu39 timeout -- flashing got WORSE
  // each round and gpu39 lost the asteroids. Back to gpu36 diag14/15
  // present path exactly; only gpu37 alpha `let` fix + lazy compile kept.
  { id: "smg40", label: "80 SMG GPU40 REVERT TO GPU36", desc: "shipping: diag14 skip + diag15 EFB hold, no anti-flash layers" },
  { id: "smg40base", label: "81 GPU40 BASE ONLY (14/15 common)", desc: "no skip, no EFB hold" },
  { id: "smg40skip", label: "82 GPU40 BASE + SKIP QUAD ONLY", desc: "diag14 narrowed, XFB present" },
  { id: "smg40efb", label: "83 GPU40 BASE + EFB HOLD ONLY", desc: "diag15 hold, no skip" },
  // gpu41: gpu40 still flashed. Cause: EFB-hold blit at SUBMIT_PRESENT
  // + fb0 XFB pass in same encoder; drain split submitted XFB first,
  // EFB second = alternating frames. Normal = XFB present only,
  // fb0 deferred until SUBMIT_PRESENT published, submitted once at
  // the real boundary. No hold/gate/pacing.
  { id: "smg41", label: "84 SMG GPU41 XFB-BOUNDARY PRESENT", desc: "shipping: XFB only, fb0 deferred to present boundary, skip quad" },
  { id: "smg41efb", label: "85 GPU41 + EFB HOLD (gpu40 repro)", desc: "flashing returns = EFB hold was culprit" },
  { id: "smg41nodefer", label: "86 GPU41 XFB NO DEFER", desc: "XFB only but fb0 may submit at drain boundary" },
  // gpu42: gpu41 XFB present = no flash but NO asteroids/3D. Asteroids
  // were in EFB (diag15/gpu36 hold showed them) but a covering sheet
  // hides them before the XFB copy. Diag14 (skip ALL original-depth-
  // always draws) showed them correct colour in XFB present; gpu36
  // narrowed that to first blended small quad only -- too narrow, the
  // EFB hold masked it. Shipping = full diag14 scoped to EFB pass.
  { id: "smg42", label: "87 SMG GPU42 FULL DIAG14 EFB SKIP", desc: "gpu42 repro: skip ALL orig-always EFB draws = black screen" },
  { id: "smg42narrow", label: "88 GPU42 NARROWED SKIP (gpu41 repro)", desc: "first blended quad only: asteroids gone = narrowing culprit" },
  { id: "smg42blend", label: "89 GPU42 SKIP BLENDED ALWAYS ONLY", desc: "all blended orig-always: asteroids+HUD = gentler shipping" },
  { id: "smg42after3d", label: "90 GPU42 SKIP ALWAYS AFTER 3D ONLY", desc: "orig-always after depth-tested draws: sky kept, sheet dropped" },
  // gpu43: gpu42 full skip = black screen (ate opaque sky/HUD/base).
  // Shipping narrows to blended orig-always AFTER depth-tested 3D.
  { id: "smg43", label: "91 SMG GPU43 BLENDED+AFTER3D SKIP", desc: "shipping: blended orig-always after 3D only, opaque kept" },
  { id: "smg43full", label: "92 GPU43 FULL SKIP (gpu42 repro)", desc: "all orig-always: black returns = full skip culprit" },
  { id: "smg43blend", label: "93 GPU43 SKIP BLENDED ALWAYS ONLY", desc: "blended any time: picture+asteroids = after-3D gate unneeded" },
  { id: "smg43after3d", label: "94 GPU43 SKIP ALWAYS AFTER 3D ONLY", desc: "any blend after 3D: asteroids = blended gate unneeded" },
  { id: "smg43small", label: "95 GPU43 SMALL QUAD SKIP ONLY", desc: "blended after-3D <=6 verts: HUD kept if 91 eats it" },
  { id: "smg43narrow", label: "96 GPU43 NARROWED SKIP (gpu41 repro)", desc: "first blended quad only: asteroids gone = narrowing culprit" },
  // gpu44: gpu43 flashes blue. dt gate only reset at present, so a
  // next-frame EFB clear+background drawn before present replay got
  // its blended background skipped (stale dt>0) = blue clear frames.
  // Shipping resets gate on EFB colour clear. Solid gpu41 present kept.
  { id: "smg44", label: "97 SMG GPU44 CLEAR-RESET SKIP", desc: "shipping: blended-after-3D skip, gate reset on EFB clear" },
  { id: "smg44noskip", label: "98 GPU44 NO SKIP (gpu41 solid)", desc: "no sheet skip: solid/no-flash, asteroids gone = skip needed" },
  { id: "smg44noclearreset", label: "99 GPU44 NO CLEAR RESET (gpu43 repro)", desc: "blue flash returns = stale dt gate culprit" },
  { id: "smg44small", label: "100 GPU44 SMALL QUAD + CLEAR RESET", desc: "blended after-3D <=6 verts only, gate reset on clear" },
  // gpu45: gpu44 foreground flashes, no 3D. Depth-always+write-off =
  // painter order, blended sheet overwrites asteroids; skipping the
  // sheet ate foreground. Shipping: opaque 3D writes depth, blended
  // sheet keeps flipped compare (fails behind foreground), no skip.
  { id: "smg45", label: "101 SMG GPU45 SELECTIVE SHEET DEPTH", desc: "shipping: opaque writes depth, blended sheet depth-tested, no skip" },
  { id: "smg45gpu44", label: "102 GPU45 GPU44 REPRO (skip+dw off)", desc: "foreground flash/no 3D returns = painter+skip culprit" },
  { id: "smg45skip", label: "103 GPU45 SELECTIVE + SKIP", desc: "asteroids only here = sheet is dt-off, skip still needed" },
  { id: "smg45blendalways", label: "104 GPU45 BLENDED ALWAYS (dw on opaque)", desc: "asteroids gone = sheet compare is load-bearing" },
];
export const DIAG_MODE_IDS = DIAG_MODES.map((m) => m.id);
export function normalizeDiagMode(id) {
  return DIAG_MODE_IDS.includes(id) ? id : "normal";
}
export function diagModeLabel(id) {
  return DIAG_MODES.find((m) => m.id === id)?.label || id;
}
