import { useEffect, useRef, useState, useCallback } from 'react';
import jsQR from 'jsqr';
import type { CamState } from '../lib/types.js';

// Parse the pairing params (sid + tok) out of a scanned/typed QR payload.
// The QR encodes the full secondary URL: `…/360poc/?sid=<id>&tok=<token>`.
// Returns the ready-to-emit token (URLSearchParams already percent-decodes it once;
// the token is base64url so no further decoding is needed).
function parsePairParams(decoded: string): { sid: string; tok: string } | null {
  let sid: string | null = null;
  let tok: string | null = null;
  try {
    const u = new URL(decoded);
    sid = u.searchParams.get('sid');
    tok = u.searchParams.get('tok');
  } catch {
    // Not a full URL — try to read a bare query string (e.g. "sid=…&tok=…").
    const q = decoded.includes('?') ? decoded.slice(decoded.indexOf('?') + 1) : decoded;
    const p = new URLSearchParams(q);
    sid = p.get('sid');
    tok = p.get('tok');
  }
  return sid && tok ? { sid, tok } : null;
}

// In-app QR scanner shown on the secondary device when it is opened WITHOUT a
// `?sid&tok` URL (i.e. the candidate opened the PWA directly instead of via an
// external camera app). Opens the rear camera, decodes the exam QR on the primary
// screen, and hands the parsed pairing params back to SecondaryView.
export function QrScanGate({ onResult }: { onResult: (p: { sid: string; tok: string }) => void }) {
  const videoRef  = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef    = useRef<number | null>(null);
  const doneRef   = useRef(false);
  const [camState, setCamState] = useState<CamState>('idle');
  const [stream,   setStream]   = useState<MediaStream | null>(null);
  const [hint,     setHint]     = useState('');

  const stop = useCallback(() => {
    if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setCamState('no_https'); return; }
    setCamState('requesting');
    setHint('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = s;
      setStream(s);          // attaching to <video> + starting the scan loop happens in the effect below
      setCamState('active');
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') setCamState('denied');
      else if (name === 'NotSupportedError' || name === 'SecurityError')  setCamState('no_https');
      else setCamState('error');
    }
  }, []);

  // Attach the stream to the <video> and run the decode loop once the element is mounted.
  useEffect(() => {
    const video = videoRef.current;
    if (!stream || !video) return;
    video.srcObject = stream;
    video.play().catch(() => {});

    const tick = () => {
      if (doneRef.current) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
        const canvas = canvasRef.current ?? (canvasRef.current = document.createElement('canvas'));
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const result = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (result?.data) {
            const parsed = parsePairParams(result.data);
            if (parsed) {
              doneRef.current = true;
              stop();
              onResult(parsed);
              return;
            }
            setHint('That QR isn’t an exam code — point at the QR on your exam screen.');
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => { if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; } };
  }, [stream, onResult, stop]);

  // Start the camera on mount; fully tear down on unmount.
  useEffect(() => {
    start();
    return () => { doneRef.current = true; stop(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="card card--center">
      <h2>Scan exam QR code</h2>
      <p className="muted small">Point your phone at the QR code shown on your exam screen.</p>

      {(camState === 'idle' || camState === 'requesting') && <p className="muted">Starting camera…</p>}

      {camState === 'active' && (
        <>
          <div className="qr-scan">
            <video ref={videoRef} autoPlay playsInline muted className="camera-preview" />
            <div className="qr-frame" />
          </div>
          {hint && <p className="muted small qr-hint">{hint}</p>}
        </>
      )}

      {camState === 'denied' && (
        <div className="cam-error">
          <h2>Camera permission denied</h2>
          <p className="muted">Open Settings → Camera → Allow, then retry.</p>
          <button className="btn btn--primary" onClick={start}>Retry</button>
        </div>
      )}
      {(camState === 'no_https' || camState === 'error') && (
        <div className="cam-error">
          <h2>Camera unavailable</h2>
          <p className="muted">Check HTTPS and camera permissions.</p>
          <button className="btn btn--primary" onClick={start}>Retry</button>
        </div>
      )}
    </section>
  );
}
