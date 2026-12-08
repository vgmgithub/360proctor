package com.sify.proctor360.webrtc

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.sify.proctor360.shared.SocketEvents
import dagger.hilt.android.qualifiers.ApplicationContext
import io.socket.client.Socket
import org.json.JSONObject
import org.webrtc.Camera2Enumerator
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import javax.inject.Inject
import javax.inject.Singleton

/**
 * WebRTC secondary-side — mirrors apps/web/src/App.tsx secondary flow.
 *
 * Camera strategy (two phases to avoid Camera2 conflict with CameraX):
 *   Phase 1 — during ScanScreen: CameraX holds back camera; we receive NV21 frames
 *              via feedNV21() → PushVideoCapturer.
 *   Phase 2 — after scan passes: ScanScreen releases back camera; we open it
 *              ourselves via Camera2Enumerator (call startOwnCamera()).
 */
@Singleton
class WebRtcManager @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    private val TAG = "WebRtcManager"
    private val main = Handler(Looper.getMainLooper())

    val eglBase: EglBase = EglBase.create()

    private var factory: PeerConnectionFactory? = null
    private var pc: PeerConnection? = null
    private var videoCapturer: VideoCapturer? = null
    private var pushCapturer: PushVideoCapturer? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var sessionId: String = ""

    private var pendingOfferPayload: JSONObject? = null
    private var sigSocket: Socket? = null

    private val iceServers = listOf(
        PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer(),
        PeerConnection.IceServer.builder("stun:stun1.l.google.com:19302").createIceServer(),
        PeerConnection.IceServer.builder("stun:stun.cloudflare.com:3478").createIceServer(),
    )

    // ── Init ──────────────────────────────────────────────────────────────────

    /**
     * Safe to call again on every re-pair (socket reconnects re-send
     * session:paired): listeners and the factory are created only once.
     */
    fun init(socket: Socket, sid: String) {
        sessionId = sid
        if (sigSocket !== socket) {
            sigSocket = socket
            registerSocketListeners(socket)
        }
        main.post { if (factory == null) initOnMain() }
    }

    private var remoteFingerprint: String? = null

    private fun fingerprintOf(sdp: String): String? =
        sdp.lineSequence().firstOrNull { it.startsWith("a=fingerprint:") }

    private fun initOnMain() {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context)
                .setEnableInternalTracer(false)
                .createInitializationOptions()
        )
        factory = PeerConnectionFactory.builder()
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .createPeerConnectionFactory()

        // Phase 1: use PushVideoCapturer — no camera opened here
        setupPushCapturer()
        createPeerConnection()

        pendingOfferPayload?.let { payload ->
            pendingOfferPayload = null
            sigSocket?.let { handleOffer(it, payload) }
        }
    }

    private fun setupPushCapturer() {
        val f = factory ?: return
        val capturer = PushVideoCapturer()
        pushCapturer = capturer
        videoCapturer = capturer

        val surfaceHelper = SurfaceTextureHelper.create("PushCaptureThread", eglBase.eglBaseContext)
        val source = f.createVideoSource(false)
        videoSource = source
        capturer.initialize(surfaceHelper, context, source.capturerObserver)
        capturer.startCapture(1280, 720, 30)

        videoTrack = f.createVideoTrack("ARDAMSv0", source).apply { setEnabled(true) }
        Log.d(TAG, "push capturer ready")
    }

    /**
     * Phase 1 → Phase 2 transition.
     * Call this when the scan screen completes and CameraX has released the back camera.
     * We switch from push frames to Camera2Enumerator so the back camera stream
     * continues through face-check and exam monitoring.
     */
    fun startOwnCamera() {
        // Small delay so the scan screen has time to fully unbind CameraX
        main.postDelayed({
            runCatching { switchToOwnCamera() }
                .onFailure { Log.e(TAG, "startOwnCamera failed", it) }
        }, 600)
    }

    private fun switchToOwnCamera() {
        val f = factory ?: return
        // Stop push capturer
        pushCapturer?.stopCapture()
        pushCapturer?.dispose()
        pushCapturer = null
        videoSource?.dispose()
        videoTrack?.dispose()

        // Open back camera via Camera2Enumerator
        val enumerator = Camera2Enumerator(context)
        val deviceName = enumerator.deviceNames
            .firstOrNull { enumerator.isBackFacing(it) }
            ?: enumerator.deviceNames.firstOrNull()
            ?: run { Log.e(TAG, "no camera found"); return }

        val capturer = enumerator.createCapturer(deviceName, null)
            ?: run { Log.e(TAG, "createCapturer failed"); return }
        videoCapturer = capturer

        val surfaceHelper = SurfaceTextureHelper.create("Camera2Thread", eglBase.eglBaseContext)
        val source = f.createVideoSource(false)
        videoSource = source
        capturer.initialize(surfaceHelper, context, source.capturerObserver)
        capturer.startCapture(1280, 720, 30)

        val track = f.createVideoTrack("ARDAMSv0", source).apply { setEnabled(true) }
        videoTrack = track

        // Replace track in peer connection
        pc?.let { peerConn ->
            val senders = peerConn.senders
            val videoSender = senders.firstOrNull { it.track()?.kind() == "video" }
            if (videoSender != null) {
                videoSender.setTrack(track, true)
                Log.d(TAG, "video track replaced in PC")
            } else {
                peerConn.addTrack(track, listOf("ARDAMSs0"))
                Log.d(TAG, "video track added to PC (no existing sender)")
            }
        }
        Log.d(TAG, "own camera started: $deviceName")
    }

    // ── Frame feed (Phase 1) ──────────────────────────────────────────────────

    /**
     * Push a NV21 frame from CameraX into the WebRTC video source.
     * Call this from ScanScreen's ImageAnalysis callback.
     */
    fun feedNV21(nv21: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
        pushCapturer?.pushNV21(nv21, width, height, rotationDegrees)
    }

    /**
     * Samples the outgoing video. Calls back with true when the upload is
     * bandwidth-limited or the uplink estimate is very low, false when healthy,
     * null when there is no video connection to judge yet.
     */
    fun sampleUplinkWeak(onResult: (Boolean?) -> Unit) {
        val peer = pc ?: return onResult(null)
        peer.getStats { report ->
            var sawVideo = false
            var weak = false
            for (s in report.statsMap.values) {
                val m = s.members
                when (s.type) {
                    "outbound-rtp" -> if (m["kind"] == "video") {
                        sawVideo = true
                        if (m["qualityLimitationReason"] == "bandwidth") weak = true
                    }
                    "candidate-pair" -> if (m["nominated"] == true && m["state"] == "succeeded") {
                        val bps = (m["availableOutgoingBitrate"] as? Number)?.toDouble()
                        if (bps != null && bps < MIN_UPLINK_BPS) weak = true
                    }
                }
            }
            onResult(if (sawVideo) weak else null)
        }
    }

    // ── Socket listeners ──────────────────────────────────────────────────────

    private fun registerSocketListeners(socket: Socket) {
        socket.on(SocketEvents.RTC_OFFER) { args ->
            val payload = args.firstOrNull() as? JSONObject ?: return@on
            Log.d(TAG, "rtc:offer received")
            main.post {
                if (pc == null) {
                    pendingOfferPayload = payload
                } else {
                    handleOffer(socket, payload)
                }
            }
        }
        socket.on(SocketEvents.RTC_ICE) { args ->
            val payload = args.firstOrNull() as? JSONObject ?: return@on
            val candidateObj = payload.optJSONObject("candidate") ?: return@on
            main.post {
                val candidate = IceCandidate(
                    candidateObj.optString("sdpMid"),
                    candidateObj.optInt("sdpMLineIndex"),
                    candidateObj.optString("candidate"),
                )
                pc?.addIceCandidate(candidate)
            }
        }
    }

    private fun handleOffer(socket: Socket, payload: JSONObject) {
        val sdpObj = payload.optJSONObject("sdp") ?: return
        val sdpType = sdpObj.optString("type", "offer")
        val sdpString = sdpObj.optString("sdp")
        // A different DTLS fingerprint means the laptop built a brand-new peer
        // connection (after a phone rejoin or page reload): start ours afresh.
        val fp = fingerprintOf(sdpString)
        if (remoteFingerprint != null && fp != remoteFingerprint) {
            Log.d(TAG, "new remote peer — recreating PeerConnection")
            pc?.close()
            pc = null
            createPeerConnection()
        }
        remoteFingerprint = fp
        val peerConn = pc ?: return
        val offer = SessionDescription(SessionDescription.Type.fromCanonicalForm(sdpType), sdpString)

        peerConn.setRemoteDescription(object : SdpObserver {
            override fun onSetSuccess() {
                peerConn.createAnswer(object : SdpObserver {
                    override fun onCreateSuccess(answer: SessionDescription) {
                        peerConn.setLocalDescription(object : SdpObserver {
                            override fun onSetSuccess() {
                                val answerPayload = JSONObject()
                                    .put("sessionId", sessionId)
                                    .put("sdp", JSONObject()
                                        .put("type", answer.type.canonicalForm())
                                        .put("sdp", answer.description))
                                socket.emit(SocketEvents.RTC_ANSWER, answerPayload)
                                Log.d(TAG, "rtc:answer emitted")
                            }
                            override fun onSetFailure(e: String) { Log.e(TAG, "setLocal: $e") }
                            override fun onCreateSuccess(s: SessionDescription) {}
                            override fun onCreateFailure(e: String) {}
                        }, answer)
                    }
                    override fun onCreateFailure(e: String) { Log.e(TAG, "createAnswer: $e") }
                    override fun onSetSuccess() {}
                    override fun onSetFailure(e: String) {}
                }, MediaConstraints())
            }
            override fun onSetFailure(e: String) { Log.e(TAG, "setRemote: $e") }
            override fun onCreateSuccess(s: SessionDescription) {}
            override fun onCreateFailure(e: String) {}
        }, offer)
    }

    // ── PeerConnection ────────────────────────────────────────────────────────

    private fun createPeerConnection() {
        val f = factory ?: return
        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        pc = f.createPeerConnection(rtcConfig, pcObserver) ?: run {
            Log.e(TAG, "createPeerConnection returned null"); return
        }
        videoTrack?.let { track ->
            pc?.addTrack(track, listOf("ARDAMSs0"))
            Log.d(TAG, "video track added to PC")
        }
    }

    private val pcObserver = object : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            val payload = JSONObject()
                .put("sessionId", sessionId)
                .put("candidate", JSONObject()
                    .put("candidate", candidate.sdp)
                    .put("sdpMid", candidate.sdpMid)
                    .put("sdpMLineIndex", candidate.sdpMLineIndex))
            sigSocket?.emit(SocketEvents.RTC_ICE, payload)
        }
        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            Log.d(TAG, "connection: $state")
            if (state == PeerConnection.PeerConnectionState.FAILED) {
                sigSocket?.emit(SocketEvents.RTC_RESTART_REQUEST,
                    JSONObject().put("sessionId", sessionId))
                Log.d(TAG, "rtc:restartRequest emitted")
            }
        }
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) { Log.d(TAG, "ice: $s") }
        override fun onSignalingChange(s: PeerConnection.SignalingState) {}
        override fun onIceConnectionReceivingChange(b: Boolean) {}
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
        override fun onAddStream(stream: MediaStream) {}
        override fun onRemoveStream(stream: MediaStream) {}
        override fun onDataChannel(dc: DataChannel) {}
        override fun onRenegotiationNeeded() {}
        override fun onAddTrack(r: RtpReceiver, streams: Array<out MediaStream>) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
    }

    // ── Cleanup ───────────────────────────────────────────────────────────────

    fun close() {
        main.post {
            runCatching { videoCapturer?.stopCapture() }
            pushCapturer?.dispose()
            videoCapturer?.dispose()
            videoTrack?.dispose()
            videoSource?.dispose()
            pc?.close()
            pc = null
            factory?.dispose()
            factory = null
            pushCapturer = null
            videoCapturer = null
            pendingOfferPayload = null
            sigSocket = null
            remoteFingerprint = null
            Log.d(TAG, "closed")
        }
    }

    companion object {
        /** Below this estimated upload rate the room video visibly freezes. */
        private const val MIN_UPLINK_BPS = 250_000.0
    }
}
