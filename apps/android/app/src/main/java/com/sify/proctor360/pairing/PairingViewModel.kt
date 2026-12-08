package com.sify.proctor360.pairing

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sify.proctor360.BuildConfig
import com.sify.proctor360.integrity.IntegrityManager
import com.sify.proctor360.shared.SocketEvents
import com.sify.proctor360.webrtc.WebRtcManager
import dagger.hilt.android.lifecycle.HiltViewModel
import io.socket.client.Socket
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import javax.inject.Inject

sealed class PairingState {
    object Idle : PairingState()
    object Connecting : PairingState()
    data class Paired(val sessionId: String, val token: String, val stage: String) : PairingState()
    data class Error(val message: String) : PairingState()
    object Terminated : PairingState()
}

@HiltViewModel
class PairingViewModel @Inject constructor(
    private val socketManager: SocketManager,
    private val integrityManager: IntegrityManager,
    private val webRtcManager: WebRtcManager,
    private val sessionStore: SessionStore,
) : ViewModel() {

    private val _state = MutableStateFlow<PairingState>(PairingState.Idle)
    val state: StateFlow<PairingState> = _state.asStateFlow()

    private var socket: Socket? = null

    /** A session this phone was in before the app closed, if any. */
    fun savedSession(): SessionStore.Saved? = sessionStore.load()

    fun discardSaved() = sessionStore.clear()

    fun resume(saved: SessionStore.Saved) = pair(saved.sessionId, saved.token, saved.stage)

    fun pair(sessionId: String, token: String, resumeStage: String? = null) {
        if (_state.value is PairingState.Connecting || _state.value is PairingState.Paired) return
        _state.value = PairingState.Connecting

        viewModelScope.launch {
            // Phase 5 — request Play Integrity token (best-effort; null = not available)
            val integrityToken = integrityManager.requestToken(sessionId)
            if (integrityToken == null) {
                Log.w(TAG, "proceeding without integrity token (emulator / sideloaded build)")
            }

            val s = socketManager.connect(token)
            socket = s

            s.on(Socket.EVENT_CONNECT) {
                Log.d(TAG, "socket connected, joining session $sessionId")
                s.joinSession(token, integrityToken, BuildConfig.VERSION_NAME)
            }

            s.on(SocketEvents.SESSION_PAIRED) { args ->
                val obj = args.firstOrNull() as? JSONObject ?: return@on
                val sid = obj.optString("sessionId", sessionId)
                Log.d(TAG, "session:paired sid=$sid")
                socketManager.currentSessionId = sid
                webRtcManager.init(s, sid)
                // Socket reconnects re-pair too; only the first pairing sets the stage.
                if (_state.value !is PairingState.Paired) {
                    if (resumeStage == null) sessionStore.savePairing(sid, token)
                    _state.value = PairingState.Paired(sid, token, resumeStage ?: SessionStore.STAGE_SCAN)
                }
            }

            s.on(SocketEvents.SESSION_CLOSED) { _ ->
                Log.d(TAG, "session:closed")
                sessionStore.clear()
                _state.value = PairingState.Terminated
            }

            s.on(SocketEvents.SESSION_UNPAIRED) { _ ->
                Log.d(TAG, "session:unpaired — navigating back to re-pair")
                // Drop back to pairing screen so candidate can re-pair after a drop
                _state.value = PairingState.Error("Connection lost. Please re-scan the QR code.")
            }

            // Health check — server pings to verify secondary is alive
            s.on(SocketEvents.PING) { args ->
                val obj = args.firstOrNull() as? JSONObject
                val ts = obj?.optLong("ts") ?: System.currentTimeMillis()
                s.emit(SocketEvents.PONG, JSONObject()
                    .put("serverTs", ts)
                    .put("echoedFrom", "android"))
            }

            s.on(Socket.EVENT_CONNECT_ERROR) { args ->
                val msg = args.firstOrNull()?.toString() ?: "Connection error"
                Log.e(TAG, "connect_error: $msg")
                _state.value = PairingState.Error(msg)
            }
        }
    }

    fun reset() {
        sessionStore.clear()
        webRtcManager.close()
        socketManager.disconnect()
        socket = null
        _state.value = PairingState.Idle
    }

    override fun onCleared() {
        super.onCleared()
        // Do NOT disconnect socket or close webRtcManager here.
        // Navigation pops this ViewModel when moving to ScanScreen, but the socket
        // and WebRTC session must stay alive for the entire exam.
        // Cleanup happens via reset() on re-pair or session:closed events.
    }

    companion object {
        private const val TAG = "PairingViewModel"
    }
}
