// Web3DS GLSL diagnostics + targeted shader rewrites (2026-12-19).
//
// Why: on Jaspy's AMD Radeon 840M (Chrome ANGLE/D3D11) some Azahar PICA
// shaders fail to compile/link with empty driver logs. The crash is fixed
// (worker null-guards), but the affected draws are missing/wrong. This module
// (a) fingerprints every shader the core submits so a failure report names the
// exact GLSL features involved, and (b) applies small, semantics-preserving
// rewrites for constructs ANGLE/D3D11 on AMD is known to reject while
// SwiftShader/other drivers accept them. Core binary untouched; rewrites
// happen in the worker's shaderSource interception.
//
// Fixes:
//  - 'precise'   : strip the `precise` qualifier. It is GLSL ES 3.10 /
//                  desktop GLSL, NOT GLSL ES 3.00 (WebGL2) — ANGLE rejects
//                  it, some drivers silently accept. Dropping it only loses
//                  a rounding guarantee, never changes the math written.
//  - 'texoffset' : textureOffset/textureLodOffset require a CONSTANT offset
//                  in GLSL ES; a computed offset is rejected by ANGLE.
//                  Rewrite to texture()/textureLod() with the UV shifted by
//                  offset/textureSize (exact except wrap-mode edge cases).
//                  texelFetchOffset -> texelFetch(coord+offset) is exact.
//  - 'samplerparam': inline helpers that take a sampler as a function
//                  parameter (Azahar's FetchLut(sampler2D lut, int idx)) by
//                  cloning the helper per sampler argument. Legal GLSL ES
//                  3.00, but ANGLE/D3D11 translation of opaque-type
//                  parameters is a known AMD failure mode — and this is the
//                  top suspect in the actual failing Mario Party fragment
//                  shader captured 2026-12-19 (#a15f9b68, empty driver log).
//                  Round 3: diag2 proved the definition alone is rejected
//                  even when never called (this shader variant doesn't use
//                  LUTs, so there were no call sites to specialize and the
//                  definition survived). Unused sampler-param definitions
//                  are now removed outright.
//  - 'fragdepth' : redeclare `layout(depth_any) out float gl_FragDepth;`
//                  when the shader writes gl_FragDepth. Valid ES 3.00 and
//                  semantics-preserving (depth_any is the default mode).
//                  Round 4: REMOVED from defaults — diag3's report showed
//                  several shaders healing only with raw source or with
//                  fragdepthdrop, i.e. this redeclaration itself appears
//                  to be rejected by Jaspy's ANGLE/D3D11 driver. It stays
//                  as a late probe rung / ?glslfix=fragdepth opt-in.
//  - 'vecindex'  : constant-indexing a vec3/vec4 UBO member (tex_lod_bias[1])
//                  rewritten to swizzle (.y). Exact equivalent; dynamic
//                  vector indexing is another ANGLE/D3D11 trouble spot.
//  - 'fma'       : drop `#define fma(a,b,c) ...` macro shadowing the ES 3.00
//                  built-in fma(). Probe-only tier (rounding can differ in
//                  the last ulp — more accurate, not identical).
//  - 'probe'     : not a rewrite — tells the worker to self-heal: on a
//                  compile/link failure, test-compile progressively stronger
//                  rewrite sets on scratch shaders and swap in the first
//                  that compiles (cached by source hash).
//  - 'gather'    : emulate textureGather() on plain sampler2D with four
//                  texelFetch() calls (clamp-to-edge instead of the
//                  sampler's wrap mode). textureGather on AMD/D3D11 via
//                  ANGLE has a history of driver bugs; shadow samplers are
//                  left alone (comparison gathers can't be emulated this
//                  way). Opt-in (?glslfix=gather) because edge texels can
//                  differ when the sampler wraps.
//
// Round 4 rungs (diag3: probe healed many shaders, but fragment #a15f9b68
// exhausted every variant; its main() uses almost none of the huge fs_data
// UBO it declares — LightSrc light_src[8] struct array, ivec4 LUT offsets,
// tex_border_color, 3 unused LUT samplers, 5 unused varyings):
//  - 'uboprune'  : unused UBO members with a 16-byte-multiple std140
//                  footprint (arrays, struct arrays, vec4s) become vec4
//                  padding of exactly the same size, so every other
//                  member's offset is unchanged; struct declarations left
//                  unreferenced are removed. The cbuffer the translator
//                  sees shrinks to what the shader actually reads.
//  - 'stripdecls': remove unused sampler/plain uniform declarations and
//                  (fragment shaders) unused `in` varyings.
//  - 'precisionfix': normalize the duplicated #if GL_ES precision header
//                  to one precision statement per type.
//  - 'dynindex'  : dynamic indexing into a UBO array (light_src[i],
//                  const_color[i]) becomes a generated select helper with
//                  constant indices — dynamic cbuffer indexing is a
//                  classic ANGLE/D3D11 failure.
//  - 'texlod'    : textureLod(s, uv, lod) -> texture(s, uv) (implicit
//                  mip selection; also drops getLod/textureSize uses).
//  - 'texturesize': remaining textureSize(s, lod) -> ivec2(256) constant.
//                  Max rung only; changes LOD math where still used.
//
// Round 5 (diag4: #a15f9b68/#077b4d9b/#986316c9 still exhausted every
// rung). Every ladder variant of #a15f9b68 was compile-checked locally
// (Mesa GLSL): all are valid GLSL, so the AMD rejection is real, not a
// rewrite bug — except the fragdepth rung, whose layout(depth_any)
// redeclaration Mesa also rejects, confirming it stays out of defaults.
// Mesa also warned our generated names contained '__' (reserved in GLSL);
// clone/overload names now use '_w3_' instead. Guaranteed-progress
// last-resort rungs after the cumulative ladder:
//  - 'minimalmain': keep all declarations, replace main() with a trivial
//                  texture(tex0)*primary_color output (fallbacks by what's
//                  declared), strip now-unused helpers. Wrong-ish shading
//                  beats missing draws. Healed = no warning bar.
//  - 'noubo'      : rebuild a tiny fragment shader from scratch — version,
//                  precision, only the in/uniform/out declarations the
//                  minimal main needs, no UBO/struct/helpers at all.
//                  Isolates whether the declaration block itself is what
//                  the driver rejects; almost nothing left to reject.
// Also round 5: with the default fix set the worker now submits the RAW
// source first and only rewrites on compile failure (probe ladder rung 2
// is the old default set). diag4 showed raw compiling where defaults
// failed; a raw shader that compiles is semantically exact, so this can
// only reduce failures, at zero cost when raw works.
//
// Default set: precise + texoffset + samplerparam + vecindex + probe
// (self-healing retry). ?glslfix=none disables all (incl. probe),
// ?glslfix=gather adds gather, ?glslfix=all enables everything.

export const DEFAULT_GLSL_FIXES = ['precise', 'texoffset', 'samplerparam', 'vecindex', 'probe'];
export const ALL_GLSL_FIXES = [...DEFAULT_GLSL_FIXES, 'gather', 'fma', 'stripunused',
  'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod',
  'overloadrename', 'fragdepth', 'fragdepthdrop', 'texturesize',
  'minimalmain', 'noubo', 'vertexminimal'];

// Progressively stronger rewrite sets the worker's compile probe tries, in
// order, when a shader fails to compile/link with the active set. Each entry
// is a full fix list; duplicates of the already-tried source are skipped by
// hash in the worker. Raw source comes FIRST (round 4): diag3 showed
// several shaders compiling raw but not with our default rewrites, and raw
// is the least destructive variant of all. Then cumulative rungs ordered
// by least visual impact; fragdepthdrop/texturesize (pixel-changing) last.
const LADDER_BASE = ['precise', 'texoffset', 'samplerparam', 'vecindex'];
const rung = (...extra) => [...LADDER_BASE, ...extra];
export const PROBE_LADDER = [
  [], // raw source, in case a rewrite itself is what the driver rejects
  rung(), // the old default set (round 5: raw is submitted first, so this
          // is now a probe rung instead of the initial submission)
  rung('gather'),
  rung('gather', 'fma'),
  rung('gather', 'fma', 'stripunused'),
  rung('gather', 'fma', 'stripunused', 'uboprune'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod', 'overloadrename', 'fragdepth'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod', 'overloadrename', 'fragdepthdrop'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod', 'overloadrename', 'fragdepthdrop', 'texturesize'),
  ['precise', 'texoffset', 'vecindex', 'gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod', 'overloadrename', 'fragdepthdrop', 'texturesize'], // keep sampler params
  // Guaranteed-progress fallbacks (round 5): simple main with declarations
  // kept, then simple main on the max-pruned declarations, then a tiny
  // rebuilt shader with no UBO/struct/helpers at all.
  rung('minimalmain'),
  rung('gather', 'fma', 'stripunused', 'uboprune', 'stripdecls', 'precisionfix', 'dynindex', 'constlod', 'texlod', 'overloadrename', 'fragdepthdrop', 'texturesize', 'minimalmain'),
  rung('minimalmain', 'noubo'),
  rung('minimalmain', 'noubo', 'vertexminimal'),
];

// Diag8: default probe ladder is SHORT. Diag7's report showed even the
// tiny noubo fallback failing with an empty log, repeated in every report
// head — the context itself was almost certainly lost/dead while probing
// (a trivial shader cannot compile on a lost context), and hammering the
// AMD driver with 17 scratch compiles per failing shader may itself crash
// the GPU process, causing context loss + next-load creation failure.
// Default: raw -> defaults -> minimalmain -> noubo -> noubo+vertexminimal.
// The full cumulative ladder only runs with ?glslfix=full.
export const PROBE_LADDER_SHORT = [
  [],
  rung(),
  rung('minimalmain'),
  rung('minimalmain', 'noubo'),
  rung('minimalmain', 'noubo', 'vertexminimal'),
];

// Short label for a ladder rung, for per-rung probe logging.
export function probeRungLabel(fixes) {
  if (!fixes.length) return 'raw';
  if (fixes.includes('vertexminimal')) return 'noubo+vertexminimal';
  if (fixes.includes('noubo')) return 'noubo';
  if (fixes.includes('minimalmain'))
    return fixes.includes('uboprune') ? 'minimalmain+pruned' : 'minimalmain';
  if (!fixes.includes('samplerparam')) return 'keep-samplerparam';
  if (fixes.length === LADDER_BASE.length) return 'defaults';
  return fixes[fixes.length - 1];
}

export function parseGlslFixes(param) {
  if (param == null || param === '') return [...DEFAULT_GLSL_FIXES];
  const p = String(param).toLowerCase();
  if (p === 'none' || p === '0' || p === 'off') return [];
  if (p === 'all' || p === '1' || p === 'on') return [...ALL_GLSL_FIXES];
  if (p === 'full') return [...DEFAULT_GLSL_FIXES, 'fullprobe'];
  const wanted = p.split(/[+,]/).map((s) => s.trim()).filter(Boolean);
  const out = [...DEFAULT_GLSL_FIXES];
  for (const w of wanted) if (ALL_GLSL_FIXES.includes(w) && !out.includes(w)) out.push(w);
  return out;
}

// FNV-1a hash, hex — enough to dedupe identical shader sources in reports.
export function hashSource(src) {
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const FEATURE_PATTERNS = [
  ['textureGather', /\btextureGather(?:Offset|Offsets)?\s*\(/g],
  ['textureOffset', /\btexture(?:Proj|Lod)?Offset\s*\(/g],
  ['texelFetch', /\btexelFetch(?:Offset)?\s*\(/g],
  ['textureLod', /\btextureLod\s*\(/g],
  ['textureGrad', /\btextureGrad\s*\(/g],
  ['textureProj', /\btextureProj\s*\(/g],
  ['textureSize', /\btextureSize\s*\(/g],
  ['textureQueryLod', /\btextureQueryLod\s*\(/g],
  ['derivatives', /\b(?:dFdx|dFdy|fwidth)\s*\(/g],
  ['gl_FragDepth', /\bgl_FragDepth\b/g],
  ['gl_ClipDistance', /\bgl_ClipDistance\b/g],
  ['gl_PointSize', /\bgl_PointSize\b/g],
  ['precise', /\bprecise\b/g],
  ['invariant', /\binvariant\b/g],
  ['fma', /\bfma\s*\(/g],
  ['bitOps', /<<|>>|\bbitCount\s*\(|\bfindMSB\s*\(|\bfindLSB\s*\(/g],
  ['uint', /\buint\b|\b\d+u\b/g],
  ['samplerParam', /\(\s*(?:in\s+)?sampler\w+\s+\w+\s*[,)]/g],
  ['samplerArray', /\buniform\s+sampler\w+\s+\w+\s*\[/g],
  ['uniformArray', /\buniform\s+(?!sampler)\w+\s+\w+\s*\[/g],
  ['struct', /\bstruct\s+\w+\s*\{/g],
  ['loops', /\bfor\s*\(/g],
  ['whileLoops', /\bwhile\s*\(/g],
  ['switch', /\bswitch\s*\(/g],
  ['dynamicIndex', /\w+\s*\[\s*[a-zA-Z_]\w*\s*(?:[+\-]\s*\d+)?\s*\]/g],
];

export function scanShader(src) {
  const lines = src.split('\n');
  const version = (src.match(/^\s*#version[^\n]*/m) || ['(no #version)'])[0].trim();
  const extensions = [...src.matchAll(/^\s*#extension[^\n]*/gm)].map((m) => m[0].trim());
  const precisions = [...src.matchAll(/^\s*precision\s+\w+\s+\w+\s*;/gm)].map((m) => m[0].trim());
  const features = {};
  for (const [name, re] of FEATURE_PATTERNS) {
    const n = (src.match(re) || []).length;
    if (n) features[name] = n;
  }
  const count = (re) => (src.match(re) || []).length;
  return {
    hash: hashSource(src),
    bytes: src.length,
    lines: lines.length,
    version,
    extensions,
    precisions,
    features,
    uniforms: count(/^\s*uniform\s+/gm),
    ins: count(/^\s*(?:layout\s*\([^)]*\)\s*)?in\s+/gm),
    outs: count(/^\s*(?:layout\s*\([^)]*\)\s*)?out\s+/gm),
    samplerDecls: [...src.matchAll(/\buniform\s+(sampler\w+)\s+(\w+)(\s*\[\s*\d*\s*\])?/g)]
      .map((m) => `${m[1]} ${m[2]}${m[3] ? '[]' : ''}`),
  };
}

export function summarizeShader(src, stage) {
  const s = scanShader(src);
  const feats = Object.entries(s.features).map(([k, v]) => `${k}x${v}`).join(' ') || 'none';
  return `${stage} #${s.hash} ${s.bytes}B/${s.lines}L ${s.version}` +
    (s.extensions.length ? ` ext=[${s.extensions.join('; ')}]` : '') +
    (s.precisions.length ? ` prec=[${s.precisions.join('; ')}]` : '') +
    ` uniforms=${s.uniforms} in=${s.ins} out=${s.outs}` +
    (s.samplerDecls.length ? ` samplers=[${s.samplerDecls.join(', ')}]` : '') +
    ` features: ${feats}`;
}

// Lines of the source most likely to explain a driver rejection: the header
// block plus every line using a suspect feature (capped).
export function suspectLines(src, max = 14) {
  const lines = src.split('\n');
  const out = [];
  const suspect = /textureGather|texture\w*Offset|texelFetch|gl_FragDepth|gl_ClipDistance|\bprecise\b|#extension|uniform\s+sampler\w+\s+\w+\s*\[|textureQueryLod|\(\s*(?:in\s+)?sampler\w+\s+\w+\s*[,)]|#define\s+fma\b/;
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (suspect.test(lines[i])) out.push(`L${i + 1}: ${lines[i].trim().slice(0, 160)}`);
  }
  return out;
}

/* ---------------- rewrites ---------------- */

// Split a call's argument list (starting just after '(') into top-level args.
// Returns { args, end } where end is the index just past the closing ')'.
function splitArgs(src, start) {
  const args = [];
  let depth = 0;
  let cur = '';
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') {
      if (depth === 0 && ch === ')') { args.push(cur.trim()); return { args, end: i + 1 }; }
      depth--;
    }
    if (ch === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  return null;
}

const isConstantOffset = (expr) =>
  /^-?\s*ivec[234]\s*\(\s*-?\d+\s*(,\s*-?\d+\s*)*\)$/.test(expr) || /^-?\d+$/.test(expr);

// Rewrite calls of fn(...) using mapFn(args) -> replacement string or null.
function rewriteCalls(src, fn, mapFn) {
  const re = new RegExp(`\\b${fn}\\s*\\(`, 'g');
  let out = '';
  let last = 0;
  let changed = 0;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length;
    const parsed = splitArgs(src, open);
    if (!parsed) break;
    const replacement = mapFn(parsed.args);
    if (replacement == null) continue;
    out += src.slice(last, m.index) + replacement;
    last = parsed.end;
    re.lastIndex = parsed.end;
    changed++;
  }
  return { source: out + src.slice(last), changed };
}

function samplerTypes(src) {
  const map = new Map();
  for (const m of src.matchAll(/\buniform\s+(sampler\w+)\s+(\w+)(\s*\[\s*\d*\s*\])?/g))
    map.set(m[2], { type: m[1], array: !!m[3] });
  return map;
}

const GATHER_HELPER = `
// Web3DS: textureGather emulation (AMD/ANGLE driver workaround, ?glslfix=gather)
vec4 web3ds_gather(sampler2D s, vec2 uv, int comp) {
  ivec2 sz = textureSize(s, 0);
  ivec2 base = ivec2(floor(uv * vec2(sz) - 0.5));
  ivec2 c00 = clamp(base, ivec2(0), sz - 1);
  ivec2 c10 = clamp(base + ivec2(1, 0), ivec2(0), sz - 1);
  ivec2 c01 = clamp(base + ivec2(0, 1), ivec2(0), sz - 1);
  ivec2 c11 = clamp(base + ivec2(1, 1), ivec2(0), sz - 1);
  return vec4(texelFetch(s, c01, 0)[comp], texelFetch(s, c11, 0)[comp],
              texelFetch(s, c10, 0)[comp], texelFetch(s, c00, 0)[comp]);
}
`;

// Insert helper code after the #version/#extension/precision header block.
function insertAfterHeader(src, code) {
  const lines = src.split('\n');
  let i = 0;
  while (i < lines.length && /^\s*(#version|#extension|#define|precision\s|layout\s*\(\s*(?:highp|mediump|lowp)\s*\))/.test(lines[i])) i++;
  lines.splice(i, 0, code);
  return lines.join('\n');
}

// --- sampler-parameter inlining -------------------------------------------
// Find function definitions whose parameter list contains sampler types and
// clone them per sampler argument at each call site, so no opaque type is
// ever a function parameter. Only call sites passing a plain sampler name or
// constant-indexed sampler-array element (tex[0]) are specialized; anything
// else keeps the original definition (and is counted as left alone).
function findFunctionDefs(src) {
  const defs = [];
  const re = /\b(\w+)\s+(\w+)\s*\(([^()]*)\)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const [, retType, name, paramText] = m;
    if (['if', 'for', 'while', 'switch', 'return'].includes(name)) continue;
    const params = paramText.trim() === '' || paramText.trim() === 'void'
      ? [] : paramText.split(',').map((p) => p.trim());
    const samplerParams = [];
    params.forEach((p, i) => {
      const sm = p.match(/^(?:in\s+)?(?:lowp\s+|mediump\s+|highp\s+)?(sampler\w+)\s+(\w+)$/);
      if (sm) samplerParams.push({ index: i, type: sm[1], name: sm[2] });
    });
    // Brace-match the body.
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length - 1; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) continue;
    defs.push({
      retType, name, params, samplerParams,
      start: m.index, end,
      body: src.slice(m.index + m[0].length, end - 1),
    });
    re.lastIndex = end;
  }
  return defs;
}

function findSamplerParamDefs(src) {
  return findFunctionDefs(src).filter((d) => d.samplerParams.length);
}

// Is `name` referenced anywhere outside its own definition span? Prototype
// declarations (ret name(params);) don't count as use — Azahar's vertex
// shader prototypes every sub_* helper whether called or not.
function functionIsUsed(src, def) {
  const outside = (src.slice(0, def.start) + src.slice(def.end))
    .replace(new RegExp(`\\b\\w+\\s+${def.name}\\s*\\([^()]*\\)\\s*;`, 'g'), '');
  return new RegExp(`\\b${def.name}\\s*\\(`).test(outside);
}

// Remove definitions (and prototypes) of functions nothing calls, iterated
// so helpers only used by other dead helpers go too. main() is never removed.
function stripUnusedFunctions(src, onlySamplerParam = false) {
  let out = src;
  let removed = 0;
  for (let pass = 0; pass < 8; pass++) {
    const defs = findFunctionDefs(out);
    const dead = defs.filter((d) => {
      if (d.name === 'main' || (onlySamplerParam && !d.samplerParams.length)) return false;
      // Overloads: sibling definitions of the same name must not count as
      // use (byteround(float/vec2/vec3/vec4) kept each other alive).
      let outside = out;
      for (const sib of defs.filter((x) => x.name === d.name).reverse())
        outside = outside.slice(0, sib.start) + outside.slice(sib.end);
      outside = outside.replace(
        new RegExp(`\\b\\w+\\s+${d.name}\\s*\\([^()]*\\)\\s*;`, 'g'), '');
      return !new RegExp(`\\b${d.name}\\s*\\(`).test(outside);
    });
    if (!dead.length) break;
    for (const def of [...dead].reverse()) {
      out = out.slice(0, def.start) + out.slice(def.end);
      out = out.replace(new RegExp(`^[^\\n]*\\b\\w+\\s+${def.name}\\s*\\([^()]*\\)\\s*;[^\\n]*\\n`, 'gm'), '');
      removed++;
    }
  }
  return { source: out, removed };
}

const isSpecializableSamplerArg = (a) => /^\w+$/.test(a.trim()) || /^\w+\s*\[\s*\d+\s*\]$/.test(a.trim());

function inlineSamplerParams(src) {
  let out = src;
  let specialized = 0;
  // Repeat: specializing one helper can expose another (our own gather
  // helper included). Bounded so a pathological shader can't loop forever.
  for (let pass = 0; pass < 4; pass++) {
    const defs = findSamplerParamDefs(out);
    if (!defs.length) break;
    let changedThisPass = false;
    // Process last definition first so earlier offsets stay valid.
    for (const def of [...defs].reverse()) {
      const clones = new Map(); // cloneName -> definition text
      let unspecialized = 0;
      const callRe = new RegExp(`\\b${def.name}\\s*\\(`, 'g');
      let rebuilt = '';
      let last = 0;
      let m;
      while ((m = callRe.exec(out))) {
        if (m.index >= def.start && m.index < def.end) continue; // the definition itself
        const parsed = splitArgs(out, m.index + m[0].length);
        if (!parsed || parsed.args.length !== def.params.length) { unspecialized++; continue; }
        const samplerArgs = def.samplerParams.map((sp) => parsed.args[sp.index].trim());
        if (!samplerArgs.every(isSpecializableSamplerArg)) { unspecialized++; continue; }
        const cloneName = `${def.name}_w3_${samplerArgs.map((a) => a.replace(/[^\w]+/g, '_')).join('_')}`;
        if (!clones.has(cloneName)) {
          let body = def.body;
          def.samplerParams.forEach((sp, k) => {
            body = body.replace(new RegExp(`\\b${sp.name}\\b`, 'g'), samplerArgs[k]);
          });
          const keptParams = def.params.filter((_, i) => !def.samplerParams.some((sp) => sp.index === i));
          clones.set(cloneName, `${def.retType} ${cloneName}(${keptParams.join(', ')}) {${body}}`);
        }
        const keptArgs = parsed.args.filter((_, i) => !def.samplerParams.some((sp) => sp.index === i));
        rebuilt += out.slice(last, m.index) + `${cloneName}(${keptArgs.join(', ')})`;
        last = parsed.end;
        callRe.lastIndex = parsed.end;
        specialized++;
        changedThisPass = true;
      }
      if (!clones.size) continue;
      out = rebuilt + out.slice(last);
      // Splice clones in where the definition was; keep the original only if
      // some call site couldn't be specialized. Re-find the definition span
      // in the rebuilt text (call rewrites may have shifted it).
      const fresh = findSamplerParamDefs(out).find((d) => d.name === def.name &&
        d.params.join(',') === def.params.join(','));
      if (fresh) {
        const replacement = [...clones.values()].join('\n') +
          (unspecialized ? '\n' + out.slice(fresh.start, fresh.end) : '');
        out = out.slice(0, fresh.start) + replacement + out.slice(fresh.end);
      } else {
        out = insertAfterHeader(out, [...clones.values()].join('\n'));
      }
    }
    if (!changedThisPass) break;
  }
  // Round 3: a sampler-param helper with no call sites (FetchLut in shader
  // variants that don't use LUTs) has nothing to specialize, and diag2
  // proved the bare definition is itself rejected. Remove unused ones.
  // (A used-but-unspecializable helper stays — removing it would break the
  // call sites; the probe ladder's stronger rungs cover that case.)
  const stripped = stripUnusedFunctions(out, true);
  return { source: stripped.source, specialized, removed: stripped.removed };
}

// --- vec-index swizzle ------------------------------------------------------
// tex_lod_bias[1] -> tex_lod_bias.y for vec2/3/4 members of uniform blocks
// (and plain vec uniforms). Only constant indices within range.
function swizzleVecIndex(src) {
  const vecMembers = new Map(); // name -> component count
  for (const m of src.matchAll(/\b(vec[234])\s+(\w+)\s*;/g))
    vecMembers.set(m[2], Number(m[1][3]));
  // Exclude arrays of vectors (const_color[6] indexing is array indexing).
  for (const m of src.matchAll(/\bvec[234]\s+(\w+)\s*\[/g)) vecMembers.delete(m[1]);
  if (!vecMembers.size) return { source: src, changed: 0 };
  let changed = 0;
  const out = src.replace(/\b(\w+)\s*\[\s*(\d+)\s*\]/g, (whole, name, idx) => {
    const n = vecMembers.get(name);
    const i = Number(idx);
    if (!n || i >= n) return whole;
    changed++;
    return `${name}.${'xyzw'[i]}`;
  });
  return { source: out, changed };
}

/* ---------------- round 4: UBO / declaration pruning ---------------- */

function parseDefines(src) {
  const map = new Map();
  for (const m of src.matchAll(/^\s*#define\s+(\w+)\s+([^\n/]+?)\s*$/gm))
    map.set(m[1], m[2].trim());
  return map;
}

// Evaluate a constant integer expression like NUM_LIGHTING_SAMPLERS / 4.
function evalIntExpr(expr, defines, depth = 0) {
  if (depth > 4) return null;
  let e = String(expr).trim();
  e = e.replace(/\b[A-Za-z_]\w*\b/g, (name) =>
    defines.has(name) ? `(${defines.get(name)})` : name);
  if (/[A-Za-z_]/.test(e) || !/^[\d\s+\-*/()]+$/.test(e)) return null;
  try {
    const v = Function(`"use strict"; return (${e});`)();
    return Number.isInteger(v) && v > 0 && v <= 4096 ? v : null;
  } catch { return null; }
}

function parseStructDefs(src) {
  const defs = [];
  const re = /\bstruct\s+(\w+)\s*\{([^}]*)\}\s*;/g;
  let m;
  while ((m = re.exec(src))) {
    defs.push({ name: m[1], start: m.index, end: m.index + m[0].length,
                members: parseMembers(m[2], parseDefines(src)) });
  }
  return defs;
}

// Members of a struct/uniform-block body: [{type, name, arraySize|null, start, end}]
// with start/end relative to the body text.
function parseMembers(body, defines) {
  const members = [];
  const re = /(?:layout\s*\([^)]*\)\s*)?(\w+)\s+(\w+)\s*(?:\[\s*([^\]]*)\])?\s*;/g;
  let m;
  while ((m = re.exec(body))) {
    members.push({
      type: m[1], name: m[2],
      arraySize: m[3] === undefined ? null : evalIntExpr(m[3], defines),
      arrayExpr: m[3],
      start: m.index, end: m.index + m[0].length,
    });
  }
  return members;
}

function findUniformBlocks(src) {
  const defines = parseDefines(src);
  const blocks = [];
  const re = /(?:layout\s*\([^)]*\)\s*)?uniform\s+(\w+)\s*\{([^}]*)\}\s*(\w+)?\s*;/g;
  let m;
  while ((m = re.exec(src))) {
    const bodyStart = m.index + m[0].indexOf('{') + 1;
    blocks.push({
      name: m[1], instance: m[3] || null,
      start: m.index, end: m.index + m[0].length,
      body: m[2], bodyStart, members: parseMembers(m[2], defines),
    });
  }
  return blocks;
}

// std140 size/alignment for the types Azahar emits. Returns null for
// anything we don't model exactly (those members are never pruned).
function std140Type(type, structs, depth = 0) {
  if (depth > 4) return null;
  if (['bool', 'int', 'uint', 'float'].includes(type)) return { align: 4, size: 4 };
  if (/^[biuv]?vec2$/.test(type)) return { align: 8, size: 8 };
  if (/^[biuv]?vec3$/.test(type)) return { align: 16, size: 12 };
  if (/^[biuv]?vec4$/.test(type)) return { align: 16, size: 16 };
  if (type === 'mat2') return { align: 16, size: 32 };
  if (type === 'mat3') return { align: 16, size: 48 };
  if (type === 'mat4') return { align: 16, size: 64 };
  const st = structs.find((d) => d.name === type);
  if (!st) return null;
  let offset = 0;
  for (const mem of st.members) {
    const t = std140Type(mem.type, structs, depth + 1);
    if (!t) return null;
    if (mem.arrayExpr !== undefined) {
      if (!mem.arraySize) return null;
      offset = Math.ceil(offset / 16) * 16 + 16 * mem.arraySize *
        (structs.some((d) => d.name === mem.type) ? Math.ceil(t.size / 16) : 1);
    } else {
      offset = Math.ceil(offset / t.align) * t.align + t.size;
    }
  }
  return { align: 16, size: Math.ceil(offset / 16) * 16 };
}

// std140 footprint of a block member if it is a whole number of vec4s
// (safe to replace with vec4 padding without moving any other member).
function prunableFootprint(member, structs) {
  const t = std140Type(member.type, structs);
  if (!t) return null;
  if (member.arrayExpr !== undefined) {
    if (!member.arraySize) return null;
    const stride = structs.some((d) => d.name === member.type)
      ? Math.ceil(t.size / 16) * 16 : 16;
    return stride * member.arraySize;
  }
  return t.size % 16 === 0 && t.align === 16 ? t.size : null;
}

const wordUsedOutside = (src, name, start, end) =>
  new RegExp(`\\b${name}\\b`).test(src.slice(0, start) + src.slice(end));

// Replace unused UBO array/struct/vec4 members with same-size vec4 padding
// and drop struct declarations that become unreferenced. Offsets of all
// surviving members are unchanged, so the core's buffer uploads stay valid.
function pruneUniformBlocks(src) {
  let out = src;
  let pruned = 0;
  // Reverse order so earlier block offsets stay valid while we edit.
  for (const block of [...findUniformBlocks(out)].reverse()) {
    const structs = parseStructDefs(out);
    // Exact std140 offsets, so an unused vec3 whose gap to the next member
    // is 16 bytes (fog_color, lighting_global_ambient) can also become
    // vec4 padding without moving anything.
    const offsets = [];
    {
      let offset = 0;
      let known = true;
      for (const mem of block.members) {
        const t = std140Type(mem.type, structs);
        if (!t || (mem.arrayExpr !== undefined && !mem.arraySize)) { known = false; break; }
        const align = mem.arrayExpr !== undefined ? 16 : t.align;
        offset = Math.ceil(offset / align) * align;
        offsets.push(offset);
        offset += mem.arrayExpr !== undefined
          ? (structs.some((d) => d.name === mem.type) ? Math.ceil(t.size / 16) * 16 : 16) * mem.arraySize
          : t.size;
      }
      if (!known) offsets.length = 0;
      else offsets.push(Math.ceil(offset / 16) * 16); // block end
    }
    let body = block.body;
    for (const [mi, mem] of [...block.members.entries()].reverse()) {
      let footprint = prunableFootprint(mem, structs);
      if (!footprint && offsets.length) {
        const t = std140Type(mem.type, structs);
        const gap = offsets[mi + 1] - offsets[mi];
        if (t && t.align === 16 && gap % 16 === 0) footprint = gap;
      }
      if (!footprint || footprint % 16 !== 0) continue;
      if (wordUsedOutside(out, mem.name, block.start, block.end)) continue;
      const n = footprint / 16;
      body = body.slice(0, mem.start) +
        `vec4 web3ds_pad_${mem.name}${n > 1 ? `[${n}]` : ''};` + body.slice(mem.end);
      pruned++;
    }
    if (body !== block.body)
      out = out.slice(0, block.bodyStart) + body + out.slice(block.bodyStart + block.body.length);
  }
  let structsRemoved = 0;
  for (const st of [...parseStructDefs(out)].reverse()) {
    if (!wordUsedOutside(out, st.name, st.start, st.end)) {
      out = out.slice(0, st.start) + out.slice(st.end);
      structsRemoved++;
    }
  }
  return { source: out, pruned, structsRemoved };
}

// Dynamic indexing into UBO arrays -> generated select helper with constant
// indices. Read-only uses only; assignments through a dynamic index stay.
function dynIndexSelect(src) {
  let out = src;
  let changed = 0;
  for (const block of [...findUniformBlocks(out)].reverse()) {
    const helpers = [];
    for (const mem of block.members) {
      if (mem.arrayExpr === undefined || !mem.arraySize || mem.arraySize > 64) continue;
      const access = block.instance ? `${block.instance}.${mem.name}` : mem.name;
      const re = new RegExp(`\\b${mem.name}\\s*\\[`, 'g');
      let rebuilt = '';
      let last = 0;
      let m;
      let used = false;
      while ((m = re.exec(out))) {
        if (m.index >= block.start && m.index < block.end) continue;
        if (block.instance && out.slice(Math.max(0, m.index - block.instance.length - 1), m.index) !== `${block.instance}.`) continue;
        const open = m.index + m[0].length;
        let depth = 1;
        let i = open;
        for (; i < out.length && depth > 0; i++) {
          if (out[i] === '[') depth++;
          else if (out[i] === ']' && --depth === 0) break;
        }
        if (depth !== 0) continue;
        const expr = out.slice(open, i).trim();
        if (/^\d+$/.test(expr)) continue; // constant index is fine
        const after = out.slice(i + 1).match(/^\s*(?:\.\w+)?\s*(\+\+|--|[-+*/%&|^]?=(?!=))/);
        if (after) continue; // lvalue: cannot select-by-value
        const start = block.instance ? m.index - block.instance.length - 1 : m.index;
        rebuilt += out.slice(last, start) + `web3ds_sel_${mem.name}(${expr})`;
        last = i + 1;
        re.lastIndex = i + 1;
        changed++;
        used = true;
      }
      if (used) {
        out = rebuilt + out.slice(last);
        const cases = Array.from({ length: mem.arraySize }, (_, k) =>
          `if (web3ds_i == ${k}) return ${access}[${k}];`).join(' ');
        helpers.push(`${mem.type} web3ds_sel_${mem.name}(int web3ds_i) { ${cases} return ${access}[${mem.arraySize - 1}]; }`);
      }
    }
    if (helpers.length) {
      // Re-find this block (replacements may have shifted it) and insert after.
      const fresh = findUniformBlocks(out).find((b) => b.name === block.name);
      if (fresh) out = out.slice(0, fresh.end) + '\n' + helpers.join('\n') + out.slice(fresh.end);
    }
  }
  return { source: out, changed };
}

// Remove unused sampler/plain uniform declarations and, in fragment
// shaders, unused `in` varyings. A name referenced anywhere else (even in
// dead code not yet stripped) keeps its declaration.
function stripUnusedDecls(src) {
  const isFragment = /\bgl_FragCoord\b|\bgl_FragDepth\b/.test(src);
  let removed = 0;
  const lines = src.split('\n').filter((line) => {
    const uni = line.match(/^\s*uniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;\s*$/);
    const vary = isFragment &&
      line.match(/^\s*(?:layout\s*\([^)]*\)\s*)?(?:(?:flat|smooth|centroid)\s+)?in\s+(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;\s*$/);
    const decl = uni || vary;
    if (!decl) return true;
    const uses = (src.match(new RegExp(`\\b${decl[2]}\\b`, 'g')) || []).length;
    if (uses > 1) return true;
    removed++;
    return false;
  });
  return { source: lines.join('\n'), removed };
}

// Normalize the duplicated preprocessor precision header Azahar emits
// (#if GL_ES / #ifdef GL_FRAGMENT_PRECISION_HIGH / #else …) to a single
// precision statement per type, keeping the first (highp) one.
function normalizePrecisionHeader(src) {
  const lines = src.split('\n');
  const seen = new Set();
  let changed = 0;
  const out = [];
  let inHeader = true;
  for (const line of lines) {
    if (inHeader) {
      const t = line.trim();
      if (t === '' || t.startsWith('#') || /^precision\s+/.test(t)) {
        if (/^#(?:if|ifdef|ifndef|else|elif|endif)\b/.test(t)) { changed++; continue; }
        const prec = t.match(/^precision\s+\w+\s+(\w+)\s*;/);
        if (prec) {
          if (seen.has(prec[1])) { changed++; continue; }
          seen.add(prec[1]);
        }
        out.push(line);
        continue;
      }
      inHeader = false;
    }
    out.push(line);
  }
  return { source: out.join('\n'), changed };
}


// Rename overloaded helpers (Azahar's byteround(float/vec2/vec3/vec4)) to
// unique names. GLSL overloads become HLSL overloads under ANGLE/D3D11 and
// are a plausible translation failure; renaming is exact when every call
// site's argument type can be inferred, otherwise the name is left alone.
function renameOverloads(src) {
  const defs = findFunctionDefs(src).filter((d) => d.name !== 'main' && d.params.length === 1);
  const byName = new Map();
  for (const d of defs) {
    const pm = d.params[0].match(/^(?:in\s+)?(?:lowp\s+|mediump\s+|highp\s+)?(\w+)\s+\w+$/);
    if (!pm) continue;
    if (!byName.has(d.name)) byName.set(d.name, []);
    byName.get(d.name).push({ def: d, paramType: pm[1] });
  }
  // Declared variable types + function return types for call-site inference.
  const varTypes = new Map();
  for (const m of src.matchAll(/\b(?:in|out|uniform)?\s*(float|vec[234]|int|ivec[234])\s+(\w+)\s*(?:\[[^\]]*\])?\s*[;=]/g))
    varTypes.set(m[2], m[1]);
  const retTypes = new Map(findFunctionDefs(src).map((d) => [d.name, d.retType]));
  const inferType = (expr) => {
    const e = expr.trim();
    let m = e.match(/^(vec[234]|float|int)\s*\(/);
    if (m) return m[1];
    m = e.match(/^clamp\s*\(\s*(vec[234])\s*\(/);
    if (m) return m[1];
    if (/^clamp\s*\(/.test(e)) {
      const inner = splitArgs(e, e.indexOf('(') + 1);
      if (inner && inner.args.length === 3) {
        const t = inferType(inner.args[0]) || inferType(inner.args[1]);
        if (t) return t;
        if (/^-?[\d.]+$/.test(inner.args[1].trim())) return 'float';
      }
      return null;
    }
    m = e.match(/^(\w+)\s*\(/);
    if (m && retTypes.has(m[1])) {
      // Only when the whole expression is the call (+ optional swizzle):
      // sampleTexUnit0().rgb + x is vec3, not the vec4 return type.
      const parsed = splitArgs(e, e.indexOf('(') + 1);
      const rest = parsed ? e.slice(parsed.end).trim() : null;
      if (rest === '') return retTypes.get(m[1]);
      const sw = rest && rest.match(/^\.([xyzwrgba]{1,4})$/);
      if (sw) return sw[1].length === 1 ? 'float' : `vec${sw[1].length}`;
      return null;
    }
    m = e.match(/^(\w+)(?:\s*\[[^\]]*\])?\s*\.([xyzwrgba]{1,4})$/);
    if (m) return m[2].length === 1 ? 'float' : `vec${m[2].length}`;
    if (/^\w+$/.test(e)) return varTypes.get(e) || null;
    if (/^-?[\d.]+$/.test(e)) return 'float';
    return null;
  };
  let out = src;
  let renamed = 0;
  for (const [name, group] of byName) {
    if (group.length < 2) continue;
    const types = new Set(group.map((g) => g.paramType));
    if (types.size !== group.length) continue;
    // Every call site must infer to one of the overload types.
    const calls = [];
    const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
    let m;
    let ok = true;
    while ((m = re.exec(out))) {
      if (group.some((g) => m.index >= g.def.start && m.index < g.def.end)) continue;
      const parsed = splitArgs(out, m.index + m[0].length);
      if (!parsed || parsed.args.length !== 1) { ok = false; break; }
      const t = inferType(parsed.args[0]);
      if (!t || !types.has(t)) { ok = false; break; }
      calls.push({ index: m.index, type: t });
    }
    if (!ok || !calls.length) continue;
    // Rename call sites (reverse), then definitions (re-found, reverse).
    for (const c of [...calls].reverse())
      out = out.slice(0, c.index) + `${name}_w3_${c.type}` + out.slice(c.index + name.length);
    const fresh = findFunctionDefs(out).filter((d) => d.name === name && d.params.length === 1);
    for (const d of [...fresh].reverse()) {
      const pm = d.params[0].match(/(\w+)\s+\w+$/);
      if (!pm) continue;
      const nameAt = out.indexOf(name, d.start);
      out = out.slice(0, nameAt) + `${name}_w3_${pm[1]}` + out.slice(nameAt + name.length);
      renamed++;
    }
  }
  return { source: out, renamed };
}

/* ---------------- round 5: guaranteed-progress fallbacks ---------------- */

// What a trivial fragment main can use, based on what's actually declared:
// prefer tex0 sampled at texcoord0, modulated by primary_color when both
// exist; fall back through primary_color, const_color[0], flat white.
function minimalMainPlan(src) {
  const outDecl = src.match(/^[^\n]*\bout\s+vec4\s+(\w+)\s*;[^\n]*$/m);
  if (!outDecl) return null; // vertex shader / no color output: leave alone
  const samplers = [...src.matchAll(/\buniform\s+sampler2D\s+(\w+)\s*;/g)].map((m) => m[1]);
  const sampler = samplers.includes('tex0') ? 'tex0' : samplers[0] || null;
  const vec2Ins = [...src.matchAll(/^\s*(?:layout\s*\([^)]*\)\s*)?(?:flat\s+|smooth\s+)?in\s+vec2\s+(\w+)\s*;/gm)]
    .map((m) => m[1]);
  const coord = vec2Ins.includes('texcoord0') ? 'texcoord0' : vec2Ins[0] || null;
  const hasPrimary = /\bin\s+vec4\s+primary_color\s*;/.test(src);
  const hasConstColor = /\bvec4\s+const_color\s*\[/.test(src);
  let expr;
  if (sampler) {
    expr = `texture(${sampler}, ${coord || 'vec2(0.5)'})`;
    if (hasPrimary) expr += ' * primary_color';
  } else if (hasPrimary) expr = 'primary_color';
  else if (hasConstColor) expr = 'const_color[0]';
  else expr = 'vec4(1.0)';
  return { outName: outDecl[1], outDecl: outDecl[0].trim(), sampler, coord,
           hasPrimary, expr };
}

// Keep every declaration; replace main() with the trivial output and strip
// helpers the new main no longer calls (dead code can still trip a strict
// translator). No gl_FragDepth, no discard.
function minimalMain(src) {
  const plan = minimalMainPlan(src);
  const main = findFunctionDefs(src).find((d) => d.name === 'main');
  if (!plan || !main) return { source: src, changed: false };
  let out = src.slice(0, main.start) +
    `void main() { ${plan.outName} = ${plan.expr}; }` + src.slice(main.end);
  out = stripUnusedFunctions(out).source;
  return { source: out, changed: true };
}

// Rebuild a tiny fragment shader from scratch: only the declarations the
// minimal main needs (copied verbatim so they still match the vertex
// shader), no UBO, no struct, no helpers. If the driver rejects even
// this, the problem is not the shader body at all.
function noUboShader(src) {
  const plan = minimalMainPlan(src);
  if (!plan) return { source: src, changed: false };
  const declLine = (re) => (src.match(re) || [])[0]?.trim();
  const lines = ['#version 300 es', 'precision highp float;', 'precision highp int;'];
  if (plan.hasPrimary && plan.expr.includes('primary_color')) {
    const d = declLine(/^[^\n]*\bin\s+vec4\s+primary_color\s*;[^\n]*$/m);
    if (d) lines.push(d);
  }
  if (plan.coord && plan.expr.includes(plan.coord)) {
    const d = declLine(new RegExp(`^[^\\n]*\\bin\\s+vec2\\s+${plan.coord}\\s*[^\\n]*$`, 'm'));
    if (d) lines.push(d);
  }
  if (plan.sampler) {
    const d = declLine(new RegExp(`^[^\\n]*\\buniform\\s+sampler2D\\s+${plan.sampler}\\s*[^\\n]*$`, 'm'));
    if (d) lines.push(d);
  }
  lines.push(plan.outDecl);
  // const_color lives in the UBO we're dropping; flat white instead.
  const expr = plan.expr.includes('const_color') ? 'vec4(1.0)' : plan.expr;
  lines.push(`void main() { ${plan.outName} = ${expr}; }`);
  return { source: lines.join('\n') + '\n', changed: true };
}

// Diag8 vertex fallback: the 45 KB decompiled PICA vertex shader may be
// what fails to compile/link even when the fragment fallback is tiny.
// Rebuild a passthrough vertex shader: copy attribute (in) and varying
// (out) declarations verbatim so locations/names still match what the
// core binds and what the fragment reads, default the varyings, and take
// gl_Position from the first vec4 attribute. Geometry will be wrong for
// draws that needed the real PICA program — but those draws were missing
// entirely, and the program at least links.
function minimalVertexShader(src) {
  if (!/\bgl_Position\b/.test(src)) return { source: src, changed: false };
  const inDecls = [...src.matchAll(/^[^\n]*\bin\s+(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;/gm)]
    .filter((m) => !/\buniform\b/.test(m[0]));
  const outDecls = [...src.matchAll(/^[^\n]*\bout\s+(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;/gm)];
  if (!inDecls.length && !outDecls.length) return { source: src, changed: false };
  const zero = { float: '0.0', vec2: 'vec2(0.0)', vec3: 'vec3(0.0)', vec4: 'vec4(0.0)',
    int: '0', ivec2: 'ivec2(0)', ivec3: 'ivec3(0)', ivec4: 'ivec4(0)',
    uint: '0u', uvec2: 'uvec2(0u)', uvec3: 'uvec3(0u)', uvec4: 'uvec4(0u)', bool: 'false' };
  const lines = ['#version 300 es', 'precision highp float;', 'precision highp int;'];
  for (const m of inDecls) lines.push(m[0].trim());
  for (const m of outDecls) lines.push(m[0].trim());
  const posAttr = inDecls.find((m) => m[1] === 'vec4');
  lines.push('void main() {');
  for (const m of outDecls) {
    const z = m[2] === 'primary_color' && m[1] === 'vec4' ? 'vec4(1.0)' : zero[m[1]];
    if (z) lines.push(`  ${m[2]} = ${z};`);
  }
  lines.push(posAttr
    ? `  gl_Position = vec4(${posAttr[2]}.xyz, 1.0);`
    : '  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);');
  lines.push('}');
  return { source: lines.join('\n') + '\n', changed: true };
}

export function rewriteShader(src, fixes) {
  const applied = [];
  let out = src;
  const want = new Set(fixes || []);

  if (want.has('precise') && /\bprecise\b/.test(out)) {
    out = out.replace(/\bprecise\s+/g, '');
    applied.push('precise');
  }

  if (want.has('precisionfix')) {
    const r = normalizePrecisionHeader(out);
    if (r.changed) { out = r.source; applied.push('precisionfix'); }
  }

  if (want.has('texoffset')) {
    let n = 0;
    // texelFetchOffset(s, coord, lod, offset) -> texelFetch(s, coord + offset, lod) [exact]
    let r = rewriteCalls(out, 'texelFetchOffset', (a) =>
      a.length === 4 ? `texelFetch(${a[0]}, (${a[1]}) + (${a[3]}), ${a[2]})` : null);
    out = r.source; n += r.changed;
    // textureOffset(s, uv, offset[, bias]) -> texture(s, uv + offset/size[, bias])
    r = rewriteCalls(out, 'textureOffset', (a) => {
      if (a.length < 3 || isConstantOffset(a[2])) return null;
      const bias = a.length > 3 ? `, ${a[3]}` : '';
      return `texture(${a[0]}, (${a[1]}) + vec2(${a[2]}) / vec2(textureSize(${a[0]}, 0))${bias})`;
    });
    out = r.source; n += r.changed;
    // textureLodOffset(s, uv, lod, offset) -> textureLod(s, uv + offset/size, lod)
    r = rewriteCalls(out, 'textureLodOffset', (a) => {
      if (a.length !== 4 || isConstantOffset(a[3])) return null;
      return `textureLod(${a[0]}, (${a[1]}) + vec2(${a[3]}) / vec2(textureSize(${a[0]}, 0)), ${a[2]})`;
    });
    out = r.source; n += r.changed;
    if (n) applied.push(`texoffset x${n}`);
  }

  if (want.has('gather') && /\btextureGather\s*\(/.test(out)) {
    const types = samplerTypes(out);
    const r = rewriteCalls(out, 'textureGather', (a) => {
      if (a.length < 2 || a.length > 3) return null;
      const name = (a[0].match(/^\w+/) || [])[0];
      const info = types.get(name);
      // Only plain sampler2D (not shadow/3D): those can't be emulated here.
      // Sampler-array elements are OK with a constant index (tex[0] — what
      // Azahar emits); a dynamic index passed as a function argument is
      // itself an ANGLE trouble spot, so leave those alone.
      if (!info || info.type !== 'sampler2D') return null;
      if (info.array && !/^\w+\s*\[\s*\d+\s*\]$/.test(a[0].trim())) return null;
      const comp = a.length === 3 ? a[2] : '0';
      return `web3ds_gather(${a[0]}, ${a[1]}, ${comp})`;
    });
    if (r.changed) {
      out = insertAfterHeader(r.source, GATHER_HELPER);
      applied.push(`gather x${r.changed}`);
    }
  }

  if (want.has('fma') && /^\s*#define\s+fma\s*\(/m.test(out)) {
    out = out.replace(/^\s*#define\s+fma\s*\([^)]*\)[^\n]*\n/m, '');
    applied.push('fma-macro');
  }

  if (want.has('vecindex')) {
    const r = swizzleVecIndex(out);
    if (r.changed) { out = r.source; applied.push(`vecindex x${r.changed}`); }
  }

  // After gather: our own web3ds_gather helper takes a sampler parameter too,
  // and gets specialized per sampler by this same pass.
  if (want.has('samplerparam')) {
    const r = inlineSamplerParams(out);
    if (r.specialized || r.removed) {
      out = r.source;
      if (r.specialized) applied.push(`samplerparam x${r.specialized}`);
      if (r.removed) applied.push(`samplerparam-removed x${r.removed}`);
    }
  }

  if (want.has('dynindex')) {
    const r = dynIndexSelect(out);
    if (r.changed) { out = r.source; applied.push(`dynindex x${r.changed}`); }
  }
  if (want.has('texlod')) {
    let n = 0;
    let r = rewriteCalls(out, 'textureLod', (a) =>
      a.length === 3 ? `texture(${a[0]}, ${a[1]})` : null);
    out = r.source; n += r.changed;
    r = rewriteCalls(out, 'textureLodOffset', (a) =>
      a.length === 4
        ? `texture(${a[0]}, (${a[1]}) + vec2(${a[3]}) / vec2(textureSize(${a[0]}, 0)))`
        : null);
    out = r.source; n += r.changed;
    if (n) applied.push(`texlod x${n}`);
  }
  if (want.has('texturesize')) {
    const types = samplerTypes(out);
    const r = rewriteCalls(out, 'textureSize', (a) => {
      const name = (a[0].match(/^\w+/) || [])[0];
      const info = types.get(name);
      return info && /^sampler2D/.test(info.type) ? 'ivec2(256, 256)' : null;
    });
    if (r.changed) { out = r.source; applied.push(`texturesize x${r.changed}`); }
  }

  // Probe-tier rungs (least visual impact first). stripunused removes every
  // uncalled helper (dead code can still trip a strict translator);
  // constlod replaces Azahar's derivative-based getLod() with a constant;
  // fragdepthdrop removes gl_FragDepth writes entirely (default depth).
  if (want.has('stripunused')) {
    const r = stripUnusedFunctions(out);
    if (r.removed) { out = r.source; applied.push(`stripunused x${r.removed}`); }
    if (/if\s*\(\s*false\s*\)\s*discard\s*;/.test(out)) {
      out = out.replace(/if\s*\(\s*false\s*\)\s*discard\s*;/g, '');
      applied.push('nodiscardfalse');
    }
  }
  if (want.has('constlod')) {
    const def = findFunctionDefs(out).find((d) => d.name === 'getLod' && /\bdFd[xy]\s*\(/.test(d.body));
    if (def) {
      out = out.slice(0, def.start) +
        `${def.retType} getLod(${def.params.join(', ')}) { return 0.0; }` +
        out.slice(def.end);
      applied.push('constlod');
    }
  }
  if (want.has('uboprune')) {
    const r = pruneUniformBlocks(out);
    if (r.pruned || r.structsRemoved) {
      out = r.source;
      if (r.pruned) applied.push(`uboprune x${r.pruned}`);
      if (r.structsRemoved) applied.push(`struct-removed x${r.structsRemoved}`);
    }
  }
  if (want.has('stripdecls')) {
    const r = stripUnusedDecls(out);
    if (r.removed) { out = r.source; applied.push(`stripdecls x${r.removed}`); }
  }
  if (want.has('overloadrename')) {
    const r = renameOverloads(out);
    if (r.renamed) { out = r.source; applied.push(`overloadrename x${r.renamed}`); }
  }
  if (want.has('fragdepthdrop') && /\bgl_FragDepth\s*=/.test(out)) {
    out = out.replace(/\bgl_FragDepth\s*=[^;]*;/g, '');
    out = out.replace(/^[^\n]*layout\s*\([^)]*depth_(?:any|greater|less|unchanged)[^\n]*(?:\n|$)/gm, '');
    applied.push('fragdepthdrop');
  }

  if (want.has('fragdepth') && /\bgl_FragDepth\s*=/.test(out) &&
      !/layout\s*\([^)]*depth_(?:any|greater|less|unchanged)/.test(out)) {
    out = insertAfterHeader(out, 'layout(depth_any) out float gl_FragDepth;');
    applied.push('fragdepth');
  }

  // Last-resort fallbacks run last, on whatever the earlier rungs produced.
  // noubo rebuilds from the current declarations, so it wins over
  // minimalmain when both are set. Diag8: minimalmain/noubo are
  // FRAGMENT-only — the real PICA vertex shader also declares
  // `out vec4 primary_color`, so the fragment plan matched it and the
  // fallback rungs corrupted the vertex shader (no gl_Position). Vertex
  // shaders get the passthrough rebuild instead, and only when asked.
  const isVertex = /\bgl_Position\b/.test(out);
  if (isVertex) {
    if (want.has('vertexminimal')) {
      const r = minimalVertexShader(out);
      if (r.changed) { out = r.source; applied.push('vertexminimal'); }
    }
  } else if (want.has('noubo')) {
    const r = noUboShader(out);
    if (r.changed) { out = r.source; applied.push('noubo'); }
  } else if (want.has('minimalmain')) {
    const r = minimalMain(out);
    if (r.changed) { out = r.source; applied.push('minimalmain'); }
  }

  return { source: out, applied };
}
