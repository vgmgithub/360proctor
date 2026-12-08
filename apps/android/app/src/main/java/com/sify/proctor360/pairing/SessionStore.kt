package com.sify.proctor360.pairing

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Remembers the current pairing so the candidate can rejoin the same session
 * after the app is closed or crashes, without rescanning the room.
 * Cleared when the session ends or the candidate scans a new QR code.
 */
@Singleton
class SessionStore @Inject constructor(@ApplicationContext context: Context) {

    data class Saved(val sessionId: String, val token: String, val stage: String)

    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    fun savePairing(sessionId: String, token: String) {
        if (prefs.getString(K_SID, null) == sessionId) return  // keep the stage on re-pair
        prefs.edit().putString(K_SID, sessionId).putString(K_TOKEN, token)
            .putString(K_STAGE, STAGE_SCAN).putLong(K_AT, System.currentTimeMillis()).apply()
    }

    fun saveStage(stage: String) {
        if (prefs.getString(K_SID, null) == null) return
        prefs.edit().putString(K_STAGE, stage).putLong(K_AT, System.currentTimeMillis()).apply()
    }

    /** The saved session, if any and younger than the server's 24 h token life. */
    fun load(): Saved? {
        val sid = prefs.getString(K_SID, null) ?: return null
        val token = prefs.getString(K_TOKEN, null) ?: return null
        if (System.currentTimeMillis() - prefs.getLong(K_AT, 0) > MAX_AGE_MS) { clear(); return null }
        return Saved(sid, token, prefs.getString(K_STAGE, STAGE_SCAN) ?: STAGE_SCAN)
    }

    fun clear() = prefs.edit().clear().apply()

    companion object {
        const val STAGE_SCAN = "scan"
        const val STAGE_FACE_CHECK = "face_check"
        const val STAGE_EXAM = "exam"
        private const val K_SID = "sid"
        private const val K_TOKEN = "token"
        private const val K_STAGE = "stage"
        private const val K_AT = "at"
        private const val MAX_AGE_MS = 12L * 60 * 60 * 1000
    }
}
