import { useEffect, useRef, useState, useCallback } from 'react';

// ─── PWA "Check for updates" button ────────────────────────────────────────────
// Pattern adapted from C:\Apache24\htdocs\mynote (app.js → checkForUpdates +
// SW registration listeners). Uses the raw service-worker API so it works
// regardless of the build tool (vite-plugin-pwa's autoUpdate still cooperates
// — calling reg.update() triggers the same fetch + install + activate cycle).
//
//  - Icon flips from 🔄 → 🆕 when a new SW is already waiting.
//  - Tap with no waiting SW → reg.update(); reports "up to date" if nothing new.
//  - Tap with a waiting SW → postMessage SKIP_WAITING → controllerchange fires
//    → page reloads with the new bundle.
//  - In dev (no SW registered) the button no-ops with a friendly toast.
export function UpdateButton() {
  const [updateReady, setUpdateReady] = useState(false);
  const [busy,        setBusy]        = useState(false);
  const [toastMsg,    setToastMsg]    = useState<string | null>(null);
  const regRef     = useRef<ServiceWorkerRegistration | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMsg(msg);
    toastTimer.current = setTimeout(() => setToastMsg(null), 3000);
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let cancelled  = false;
    let reloaded   = false;

    const markReady = () => {
      // Only flip the badge if a controller is already serving the page — i.e.
      // the new SW is genuinely a *replacement*, not the very first install.
      if (!cancelled && navigator.serviceWorker.controller) setUpdateReady(true);
    };

    navigator.serviceWorker.getRegistration().then((reg) => {
      if (cancelled || !reg) return;
      regRef.current = reg;
      if (reg.waiting) markReady();
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed') markReady();
        });
      });
    });

    // controllerchange fires after the new SW claims the page (post-skipWaiting).
    const onCtrlChange = () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onCtrlChange);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onCtrlChange);
    };
  }, []);

  const onClick = useCallback(async () => {
    if (busy) return;
    if (!('serviceWorker' in navigator)) { showToast('Updates not supported in this browser'); return; }
    setBusy(true);
    try {
      const reg = regRef.current ?? (await navigator.serviceWorker.getRegistration()) ?? null;
      if (!reg) { showToast('Service worker not registered'); return; }
      regRef.current = reg;

      // Already waiting — apply it.
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        showToast('Applying update…');
        return; // controllerchange handler will reload
      }

      showToast('Checking for updates…');
      try { await reg.update(); }
      catch { showToast('Could not reach server — try again later'); return; }

      // If reg.update found something new, it is now installing. Wait for it.
      if (reg.installing) {
        await new Promise<void>((resolve) => {
          const sw = reg.installing!;
          const done = () => { sw.removeEventListener('statechange', onChange); resolve(); };
          const onChange = () => {
            if (sw.state === 'installed' || sw.state === 'activated' || sw.state === 'redundant') done();
          };
          sw.addEventListener('statechange', onChange);
          setTimeout(done, 8000); // safety timeout
        });
      }

      // After the install settles, re-read .waiting. TS's earlier `if (reg.waiting)`
      // branch (with return) narrowed the type at this point — bypass that by
      // bouncing through a fresh registration handle.
      const freshReg = await navigator.serviceWorker.getRegistration();
      const waitingAfter = freshReg?.waiting;
      if (waitingAfter) {
        waitingAfter.postMessage({ type: 'SKIP_WAITING' });
        showToast('Update found — applying…');
      } else {
        showToast("You're on the latest version");
      }
    } finally {
      setBusy(false);
    }
  }, [busy, showToast]);

  const title = updateReady ? 'Update available — tap to apply' : 'Check for updates';
  return (
    <>
      <button
        type="button"
        className={`update-btn ${updateReady ? 'update-btn--ready' : ''}`}
        onClick={onClick}
        disabled={busy}
        title={title}
        aria-label={title}
      >
        <span className="update-btn__icon" aria-hidden>{updateReady ? '🆕' : '🔄'}</span>
      </button>
      {toastMsg && <div className="update-toast" role="status">{toastMsg}</div>}
    </>
  );
}
