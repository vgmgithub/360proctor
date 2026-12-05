// Shown inside the PWA when the app is opened in a plain browser (not standalone).
// Blocks pairing entirely and guides the candidate to install the PWA first.
export function InstallGuide() {
  const ua        = navigator.userAgent || '';
  const isIOS     = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);

  return (
    <section className="card install-guide">
      <div className="install-brand">
        <div className="install-brand__icon">📷</div>
        <h2>Install required</h2>
        <p className="muted small">
          The secondary camera must run as an <strong>installed app</strong>,
          not in a browser tab.
        </p>
      </div>

      <hr className="install-divider" />

      {isIOS && (
        <ol className="install-steps">
          <li><span className="install-num">1</span><span>Tap the <strong>Share</strong> button <span className="install-icon">⬆</span> at the bottom of Safari.</span></li>
          <li><span className="install-num">2</span><span>Scroll down and tap <strong>Add to Home Screen</strong> <span className="install-icon">＋</span>.</span></li>
          <li><span className="install-num">3</span><span>Tap <strong>Add</strong> in the top-right corner.</span></li>
          <li><span className="install-num">4</span><span>Open <strong>Sify 360° Proctor</strong> from your home screen.</span></li>
        </ol>
      )}

      {isAndroid && (
        <ol className="install-steps">
          <li><span className="install-num">1</span><span>Tap Chrome's menu <span className="install-icon">⋮</span> (top-right).</span></li>
          <li><span className="install-num">2</span><span>Tap <strong>Add to Home screen</strong>.</span></li>
          <li><span className="install-num">3</span><span>Tap <strong>Install</strong> in the prompt.</span></li>
          <li><span className="install-num">4</span><span>Open <strong>Sify 360° Proctor</strong> from your home screen.</span></li>
        </ol>
      )}

      {!isIOS && !isAndroid && (
        <p className="muted small">
          Open this page on your phone and install the app to your home screen.
        </p>
      )}

      <a className="btn btn--primary btn--lg install-link" href="/360poc/join/">
        View full install guide →
      </a>

      <p className="muted small" style={{ textAlign: 'center' }}>
        Already installed? Open the app from your home screen.
      </p>
    </section>
  );
}
