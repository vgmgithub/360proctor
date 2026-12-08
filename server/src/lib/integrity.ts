/**
 * Phase 5 — Play Integrity server-side verification.
 *
 * Requires two env vars (set in /home/sites/gopal/360/.env, never committed):
 *   PLAY_INTEGRITY_GOOGLE_API_KEY  — a Google API key with the Play Integrity API enabled
 *   PLAY_INTEGRITY_PACKAGE_NAME    — com.sify.proctor360
 *
 * If the vars are absent, verification is skipped and the join proceeds with a warning.
 * This keeps development + pilot builds working before the Play Console is configured.
 */

export interface IntegrityVerdict {
  ok: boolean;
  verdict: 'verified' | 'failed' | 'skipped';
  appRecognition?: string;
  deviceIntegrity?: string[];
  reason?: string;
}

const ENDPOINT = 'https://playintegrity.googleapis.com/v1';

export async function verifyIntegrity(
  integrityToken: string,
): Promise<IntegrityVerdict> {
  const apiKey     = process.env.PLAY_INTEGRITY_GOOGLE_API_KEY;
  const pkgName    = process.env.PLAY_INTEGRITY_PACKAGE_NAME ?? 'com.sify.proctor360';

  if (!apiKey) {
    console.warn('[integrity] PLAY_INTEGRITY_GOOGLE_API_KEY not set — skipping');
    return { ok: true, verdict: 'skipped' };
  }

  try {
    const url = `${ENDPOINT}/${pkgName}:decodeIntegrityToken?key=${apiKey}`;
    const res = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ integrity_token: integrityToken }),
    });

    if (!res.ok) {
      const body = await res.text();
      return { ok: false, verdict: 'failed', reason: `HTTP ${res.status}: ${body}` };
    }

    const data = await res.json() as {
      tokenPayloadExternal?: {
        appIntegrity?: { appRecognitionVerdict?: string };
        deviceIntegrity?: { deviceRecognitionVerdict?: string[] };
      };
    };

    const appVerdict    = data.tokenPayloadExternal?.appIntegrity?.appRecognitionVerdict;
    const deviceVerdict = data.tokenPayloadExternal?.deviceIntegrity?.deviceRecognitionVerdict ?? [];

    // Allow recognised apps (PLAY_RECOGNIZED) or unrecognised versions (sideloaded pilot builds)
    const appOk    = appVerdict === 'PLAY_RECOGNIZED' || appVerdict === 'UNRECOGNIZED_VERSION';
    const deviceOk = deviceVerdict.some(v =>
      v === 'MEETS_DEVICE_INTEGRITY' || v === 'MEETS_BASIC_INTEGRITY',
    );

    console.log(`[integrity] app=${appVerdict} device=${deviceVerdict.join(',')}`);

    return {
      ok:              appOk && deviceOk,
      verdict:         appOk && deviceOk ? 'verified' : 'failed',
      appRecognition:  appVerdict,
      deviceIntegrity: deviceVerdict,
    };
  } catch (e) {
    return {
      ok:      false,
      verdict: 'failed',
      reason:  e instanceof Error ? e.message : 'unknown error',
    };
  }
}
