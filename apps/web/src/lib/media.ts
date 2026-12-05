import type { DetectedObject } from './types.js';

export function getSupportedMimeType(): string {
  const types = [
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',      'video/webm;codecs=vp8',
    'video/webm',
  ];
  return types.find(t => MediaRecorder.isTypeSupported(t)) ?? '';
}

export function startChunkedRecorder(
  stream: MediaStream,
  onChunk: (buf: ArrayBuffer, index: number) => void,
  intervalMs = 10_000,
): MediaRecorder {
  const mimeType = getSupportedMimeType();
  const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  let idx = 0;
  rec.ondataavailable = async (e) => {
    if (e.data.size > 0) onChunk(await e.data.arrayBuffer(), idx++);
  };
  rec.start(intervalMs);
  return rec;
}

export function captureVideoFrame(video: HTMLVideoElement): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    const c = document.createElement('canvas');
    c.width  = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')?.drawImage(video, 0, 0);
    return c.toDataURL('image/jpeg', 0.75);
  } catch { return null; }
}

// Tiny grayscale scene signature for the 360°-scan diversity check (v3.5.40):
// downscale the frame to a gw×gh luminance grid (values 0..1). Cheap enough to
// run every 300 ms scan tick; compared via signatureDistance (lib/detection).
// The caller supplies a reusable canvas so no allocation happens per tick.
export function frameSignature(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  gw: number,
  gh: number,
): Float32Array | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    canvas.width  = gw;
    canvas.height = gh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, gw, gh);
    const d   = ctx.getImageData(0, 0, gw, gh).data;
    const sig = new Float32Array(gw * gh);
    for (let i = 0; i < sig.length; i++) {
      const o = i * 4;
      sig[i] = (d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114) / 255;
    }
    return sig;
  } catch { return null; }
}

export function captureVideoFrameWithBoxes(
  video: HTMLVideoElement,
  preds: DetectedObject[],
  withBoxes: boolean,
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    const c   = document.createElement('canvas');
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    c.width  = video.videoWidth;
    c.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    if (withBoxes && preds.length > 0) {
      for (const p of preds) {
        const [x, y, w, h] = p.bbox;
        const col = p.class === 'cell phone' ? '#e74c3c'
                  : p.class === 'person'      ? '#2ecc71'
                  :                             '#f39c12';
        ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = col; ctx.font = 'bold 12px monospace';
        ctx.fillText(`${p.class} ${Math.round(p.score * 100)}%`, x + 3, y + 14);
      }
    }
    return c.toDataURL('image/jpeg', 0.75);
  } catch { return null; }
}

export function drawBoxes(canvas: HTMLCanvasElement, video: HTMLVideoElement, preds: DetectedObject[]): void {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return;
  canvas.width  = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  for (const p of preds) {
    if (p.score < 0.35) continue;
    const [x, y, bw, bh] = p.bbox;
    const isThreat = ['cell phone','laptop','tv','monitor'].includes(p.class);
    const isPerson = p.class === 'person';
    ctx.strokeStyle = isThreat ? '#ef4444' : isPerson ? '#4cc9f0' : '#64748b';
    ctx.lineWidth   = isThreat ? 3 : 2;
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = isThreat ? '#ef4444' : isPerson ? '#4cc9f0' : '#64748b';
    ctx.font = 'bold 13px monospace';
    ctx.fillText(`${p.class} ${Math.round(p.score * 100)}%`, x + 2, y > 16 ? y - 4 : y + bh + 14);
  }
}
