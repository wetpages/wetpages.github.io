// Smooth-motion frame interpolation + picture-quality output sizing.
// Rendering stays low/fast; presentation is separate: frames are blended
// between unique game frames at display rate and upscaled to a high-res
// output canvas with quality filtering/sharpening in the presenter shader.

export function blendFrames(prev, next, alpha, out) {
  const a = Math.min(1, Math.max(0, Number(alpha) || 0));
  const len = Math.min(prev?.length || 0, next?.length || 0);
  const dst = out && out.length >= len ? out : new Uint8Array(len);
  if (a <= 0) { dst.set(prev.subarray(0, len)); return dst; }
  if (a >= 1) { dst.set(next.subarray(0, len)); return dst; }
  const ia = 1 - a;
  for (let i = 0; i < len; i += 1) {
    dst[i] = prev[i] * ia + next[i] * a;
  }
  return dst;
}

export function interpolationAlpha(now, pairStartedAt, durationMs) {
  const d = Math.min(120, Math.max(16, Number(durationMs) || 33));
  return Math.min(1, Math.max(0, (now - pairStartedAt) / d));
}

export function normalizePictureQuality(value) {
  const v = String(value || "").toLowerCase();
  return v === "smooth" || v === "pixel" ? v : "sharp";
}

// Output (display) size is independent of render size: sharp/smooth present
// at 2x the frame (capped), pixel presents 1:1. Sharpen amount for shader.
export function pictureOutput(frameWidth, frameHeight, quality) {
  const q = normalizePictureQuality(quality);
  if (q === "pixel") {
    return { width: frameWidth, height: frameHeight, sharpen: 0, contrast: 1, saturation: 1, filter: "nearest" };
  }
  const scale = Math.min(2, 1920 / Math.max(1, frameWidth));
  return {
    width: Math.round(frameWidth * scale),
    height: Math.round(frameHeight * scale),
    // 0.55 unsharp over a linear 2x upscale still looked dead/soft;
    // stronger sharpen + a little contrast/saturation for a live picture.
    sharpen: q === "sharp" ? 1.15 : 0,
    contrast: q === "sharp" ? 1.10 : 1,
    saturation: q === "sharp" ? 1.15 : 1,
    filter: "linear",
  };
}
