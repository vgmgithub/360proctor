package com.sify.proctor360.integrity

import android.content.Context
import android.util.Log
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.suspendCancellableCoroutine
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

/**
 * Phase 5 — Play Integrity.
 * Wraps the Play Integrity API to produce a token that the server verifies on session:join.
 *
 * The token request will fail on sideloaded / emulator builds (Play services needed).
 * [requestToken] returns null on failure so the join still proceeds; the server
 * treats a missing token as an integrity warning, not a hard block.
 */
@Singleton
class IntegrityManager @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    private val manager by lazy { IntegrityManagerFactory.create(context) }

    /**
     * @param nonce A unique per-request value — use the sessionId (URL-safe Base64, ≤500 bytes).
     * @return The integrity token, or null if Play services are unavailable.
     */
    suspend fun requestToken(nonce: String): String? = try {
        suspendCancellableCoroutine { cont ->
            val request = IntegrityTokenRequest.builder()
                .setNonce(nonce)
                .build()
            manager.requestIntegrityToken(request)
                .addOnSuccessListener { res ->
                    Log.d(TAG, "integrity token obtained")
                    cont.resume(res.token())
                }
                .addOnFailureListener { e ->
                    Log.w(TAG, "integrity token unavailable: ${e.message}")
                    cont.resume(null)
                }
        }
    } catch (e: Exception) {
        Log.w(TAG, "integrity error: ${e.message}")
        null
    }

    companion object { private const val TAG = "IntegrityManager" }
}
