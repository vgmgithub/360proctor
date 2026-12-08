package com.sify.proctor360.pairing

import android.util.Log
import com.sify.proctor360.config.AppConfig
import com.sify.proctor360.shared.SocketEvents
import io.socket.client.IO
import io.socket.client.Socket
import io.socket.engineio.client.transports.WebSocket
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.net.URI
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Thin wrapper around the Socket.IO Java client.
 * Matches the web client in apps/web/src/socket.ts — same path, same auth.
 */
@Singleton
class SocketManager @Inject constructor(private val config: AppConfig) {

    private var socket: Socket? = null

    // Global connection state — observed by ProctorNavGraph for the disconnect overlay.
    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected.asStateFlow()

    // Remember the last token so the reconnect EVENT_CONNECT handler can re-join.
    private var lastToken: String? = null
    // Remember the session ID so the overlay can show it.
    var currentSessionId: String = ""

    fun connect(token: String): Socket {
        lastToken = token
        val opts = IO.Options.builder()
            .setPath(config.socketPath)
            .setAuth(mapOf("token" to token))
            .setTransports(arrayOf(WebSocket.NAME))
            .setReconnection(true)
            .setReconnectionAttempts(Int.MAX_VALUE)
            .setReconnectionDelay(1_000)
            .setReconnectionDelayMax(10_000)
            .build()

        return IO.socket(URI.create(config.serverUrl), opts).also { s ->
            socket = s
            s.on(Socket.EVENT_CONNECT) {
                _connected.value = true
                Log.d(TAG, "socket connected")
            }
            s.on(Socket.EVENT_DISCONNECT) {
                _connected.value = false
                Log.d(TAG, "socket disconnected")
            }
            s.connect()
        }
    }

    fun disconnect() {
        socket?.disconnect()
        socket = null
        _connected.value = false
        lastToken = null
        currentSessionId = ""
    }

    val current: Socket? get() = socket

    companion object { private const val TAG = "SocketManager" }
}

/**
 * Emit session:join with the secondary token + Phase 5 client metadata.
 * @param integrityToken Play Integrity token; null for sideloaded/emulator builds.
 * @param appVersion     BuildConfig.VERSION_NAME of this build.
 */
fun Socket.joinSession(
    token: String,
    integrityToken: String? = null,
    appVersion: String = "1.0.0",
) {
    val payload = JSONObject()
        .put("token", token)
        .put("clientType", "android")
        .put("appVersion", appVersion)
    if (integrityToken != null) payload.put("integrityToken", integrityToken)
    emit(SocketEvents.SESSION_JOIN, payload)
}
