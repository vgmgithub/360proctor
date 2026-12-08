package com.sify.proctor360.scan

import android.content.Context
import android.graphics.Bitmap
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.util.Base64
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sify.proctor360.config.AppConfig
import com.sify.proctor360.pairing.SocketManager
import com.sify.proctor360.shared.SocketEvents
import com.sify.proctor360.webrtc.WebRtcManager
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import javax.inject.Inject

sealed class ScanUiState {
    object Waiting : ScanUiState()
    object ReadyToScan : ScanUiState()
    data class Scanning(val elapsed: Int, val total: Int = 10) : ScanUiState()
    object Uploading : ScanUiState()
    /** On-device scan passed; waiting for server AI check result */
    object AiCheck : ScanUiState()
    data class Issues(val issues: List<ScanIssueUi>) : ScanUiState()
    object Passed : ScanUiState()
    data class Error(val message: String) : ScanUiState()
    /** session:closed received — navigate to terminated screen */
    object Terminated : ScanUiState()
}

data class ScanIssueUi(val label: String, val confidence: Float, val source: String)

@HiltViewModel
class ScanViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val socketManager: SocketManager,
    private val config: AppConfig,
    private val webRtcManager: WebRtcManager,
) : ViewModel() {

    private val _state = MutableStateFlow<ScanUiState>(ScanUiState.Waiting)
    val state: StateFlow<ScanUiState> = _state.asStateFlow()

    // Set by the caller after pairing
    var sessionId: String = ""

    // Sensor
    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private val headingBins = HeadingBinTracker()
    private var currentHeading: Double? = null
    private var sensorAvailable = false

    private val sensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val rot = FloatArray(9)
            SensorManager.getRotationMatrixFromVector(rot, event.values)
            val orientation = FloatArray(3)
            SensorManager.getOrientation(rot, orientation)
            // orientation[0] = azimuth in radians → degrees
            val azimuth = Math.toDegrees(orientation[0].toDouble())
            val heading = (azimuth + 360) % 360
            currentHeading = heading
            headingBins.record(heading)
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    // Detection accumulators
    private val threats = ThreatAccumulator()
    private val sceneTracker = SceneDiversityTracker()
    private val screenTracker = ScreenObjectTracker()
    private var multiLaptopFrames = 0  // frames where ≥2 laptops seen simultaneously

    // Provided by the UI's CameraX analysis callback
    private var latestAnalysis: ((callback: (List<DetectedObject>, Bitmap) -> Unit) -> Unit)? = null

    fun setAnalysisProvider(provider: (callback: (List<DetectedObject>, Bitmap) -> Unit) -> Unit) {
        latestAnalysis = provider
    }

    /** Push a NV21 frame from CameraX into WebRTC (Phase 1 camera sharing). */
    fun feedNV21(nv21: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
        webRtcManager.feedNV21(nv21, width, height, rotationDegrees)
        if (lightMeter.onFrame(nv21, width, height)) {
            val dark = lightMeter.dark
            _tooDark.value = dark
            socketManager.current?.emit(
                SocketEvents.SESSION_LIGHTING,
                JSONObject().put("sessionId", sessionId).put("source", "secondary")
                    .put("dark", dark).put("luma", lightMeter.luma),
            )
        }
    }

    // ── Low light ─────────────────────────────────────────────────────────────
    private val lightMeter = LightMeter()
    private val _tooDark = MutableStateFlow(false)
    /** True while the camera has been too dark for a reliable room scan. */
    val tooDark: StateFlow<Boolean> = _tooDark.asStateFlow()

    // ── Socket signals ──────────────────────────────────────────────────────

    fun listenForScanRequest() {
        val socket = socketManager.current ?: return
        socket.on(SocketEvents.SESSION_SCAN_REQUEST) { _ ->
            Log.d(TAG, "scan request received")
            if (_state.value is ScanUiState.Waiting || _state.value is ScanUiState.Issues) {
                _state.value = ScanUiState.ReadyToScan
            }
        }
        // Server AI check result — advance from AiCheck state
        socket.on(SocketEvents.SESSION_SCAN_OK) { _ ->
            Log.d(TAG, "session:scanOk — AI check passed")
            if (_state.value is ScanUiState.AiCheck) {
                // Keep PushVideoCapturer alive — FaceCheckScreen will push front-camera NV21.
                _state.value = ScanUiState.Passed
            }
        }
        socket.on(SocketEvents.SESSION_SCAN_ISSUES) { args ->
            Log.d(TAG, "session:scanIssues — AI check found issues")
            if (_state.value is ScanUiState.AiCheck) {
                val obj = args.firstOrNull() as? org.json.JSONObject
                val issuesArr = obj?.optJSONArray("issues")
                val issues = mutableListOf<ScanIssueUi>()
                if (issuesArr != null) {
                    for (i in 0 until issuesArr.length()) {
                        val item = issuesArr.optJSONObject(i) ?: continue
                        issues.add(ScanIssueUi(
                            label = item.optString("label", "Issue detected"),
                            confidence = item.optDouble("confidence", 0.8).toFloat(),
                            source = item.optString("source", "ai"),
                        ))
                    }
                }
                if (issues.isEmpty()) issues.add(ScanIssueUi("AI check found an issue", 0.8f, "ai"))
                _state.value = ScanUiState.Issues(issues)
            }
        }
        socket.on(SocketEvents.SESSION_CLOSED) { _ ->
            _state.value = ScanUiState.Terminated
        }
    }

    /** Called from Issues screen: wait for proctor to send a new session:scanRequest. */
    fun retryScan() {
        _state.value = ScanUiState.Waiting
    }

    /** Called from Error screen (upload failure): go straight to ReadyToScan. */
    fun retryFromError() {
        _state.value = ScanUiState.ReadyToScan
    }

    // ── Scan lifecycle ──────────────────────────────────────────────────────

    fun startScan() {
        if (_state.value !is ScanUiState.ReadyToScan) return
        resetAccumulators()
        startSensor()
        viewModelScope.launch { runScan() }
    }

    private fun resetAccumulators() {
        threats.reset()
        sceneTracker.reset()
        screenTracker.reset()
        headingBins.reset()
        multiLaptopFrames = 0
        currentHeading = null
    }

    private fun startSensor() {
        sensorAvailable = rotationSensor != null
        if (sensorAvailable) {
            sensorManager.registerListener(sensorListener, rotationSensor, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    private fun stopSensor() = sensorManager.unregisterListener(sensorListener)

    private suspend fun runScan() {
        _state.value = ScanUiState.Scanning(0)
        val startMs = System.currentTimeMillis()
        var lastHeadingEmit = 0L
        var tick = 0

        while (true) {
            val elapsed = System.currentTimeMillis() - startMs
            if (elapsed >= ScanConstants.SCAN_DURATION_MS) break
            _state.value = ScanUiState.Scanning((elapsed / 1000).toInt())

            // Emit heading to primary at ~8 Hz
            if (currentHeading != null && elapsed - lastHeadingEmit >= ScanConstants.HEADING_EMIT_INTERVAL_MS) {
                emitHeading(currentHeading!!)
                lastHeadingEmit = elapsed
            }

            // Analyse current camera frame
            runDetectionCycle(tick)
            tick++
            delay(ScanConstants.DETECT_INTERVAL_MS)
        }

        stopSensor()
        finishScan()
    }

    private fun runDetectionCycle(tick: Int) {
        val provider = latestAnalysis ?: return
        provider { objects, bitmap ->
            val heading = currentHeading

            // Scene diversity
            val sig = frameSignature(bitmap)
            sceneTracker.addFrame(sig)

            // Per-class threshold filtering
            val persons = objects.filter {
                ScanConstants.LABEL_PERSON.contains(it.label.lowercase()) && it.score >= ScanConstants.SCORE_PERSON
            }.let { distinctObjects(it) }

            val phones = objects.filter {
                ScanConstants.LABEL_PHONE.contains(it.label.lowercase()) && it.score >= ScanConstants.SCORE_CELL_PHONE
            }

            val screens = objects.filter {
                ScanConstants.LABEL_SCREEN.any { lbl -> it.label.lowercase().contains(lbl) } &&
                    it.score >= ScanConstants.SCORE_SCREEN
            }.let { distinctObjects(it) }

            val laptops = objects.filter {
                ScanConstants.LABEL_LAPTOP.any { lbl -> it.label.lowercase().contains(lbl) } &&
                    it.score >= ScanConstants.SCORE_LAPTOP_LENIENT
            }

            // Debug: log every distinct label seen so we can tune detection
            if (objects.isNotEmpty()) {
                val labels = objects.map { "${it.label}(${(it.score * 100).toInt()}%)" }
                Log.v(TAG, "detected: $labels")
            }

            // Record threats
            if (persons.isNotEmpty()) threats.record("person", persons.maxOf { it.score }, persons.size, bitmap)
            if (phones.isNotEmpty()) threats.record("cell phone", phones.maxOf { it.score }, phones.size, bitmap)
            // Layer 1: simultaneous multi-screen (includes laptops)
            if (screens.size >= 2) threats.record("multiple_screens", screens.maxOf { it.score }, screens.size, bitmap)
            // Extra laptop check: 2+ laptops visible at the same time
            if (laptops.size >= 2) multiLaptopFrames++

            // Screen object tracker (Layer 3 — sensor-less)
            screenTracker.update(screens, heading, bitmap)
        }
    }

    private fun finishScan() {
        val rotationPassed = !sensorAvailable || headingBins.passed
        val scenePassed = sceneTracker.passed

        if (!rotationPassed) {
            _state.value = ScanUiState.Error("Full turn not completed. Please rotate the phone slowly through a full 360°.")
            return
        }
        if (!scenePassed) {
            _state.value = ScanUiState.Error("Room not adequately shown — keep panning across the room.")
            return
        }

        evaluateAndComplete()
    }

    private fun emitHeading(deg: Double) {
        val socket = socketManager.current ?: return
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("heading", deg)
        socket.emit(SocketEvents.SESSION_SCAN_HEADING, payload)
    }

    // ── On-device evaluation ────────────────────────────────────────────────

    private fun evaluateAndComplete() {
        val persistent = threats.persistent()
        val sensorlessTracks = screenTracker.solidTracks()
        val extraLaptop = multiLaptopFrames >= ScanConstants.MULTI_LAPTOP_MIN_FRAMES

        // Build structured issues list
        val issueJsons = mutableListOf<JSONObject>()
        val issueUis = mutableListOf<ScanIssueUi>()
        for (t in persistent) {
            val label = when {
                t.label == "person" -> "Someone else is in the room"
                t.label == "cell phone" -> "Mobile phone detected in room"
                t.label == "multiple_screens" -> "${t.peakCount} screen/device(s) detected simultaneously"
                else -> t.label
            }
            issueJsons.add(JSONObject().put("label", label).put("confidence", t.score.toDouble()).put("source", "secondary"))
            issueUis.add(ScanIssueUi(label = label, confidence = t.score, source = "secondary"))
        }
        // Extra laptop: 2+ laptops visible in the same frame (persistent)
        if (extraLaptop && persistent.none { it.label == "multiple_screens" }) {
            val label = "Multiple laptop/screen devices detected — please remove any extra device and retry"
            issueJsons.add(JSONObject().put("label", label).put("confidence", 0.90).put("source", "secondary"))
            issueUis.add(ScanIssueUi(label = label, confidence = 0.90f, source = "secondary"))
        }
        if (sensorlessTracks.size >= 2 && persistent.none { it.label == "multiple_screens" } && !extraLaptop) {
            val label = "Screen detected at ${sensorlessTracks.size} separate moments — possible extra device (review)"
            issueJsons.add(JSONObject().put("label", label).put("confidence", 0.70).put("source", "secondary"))
            issueUis.add(ScanIssueUi(label = label, confidence = 0.70f, source = "secondary"))
        }

        // Collect evidence frames as base64 JPEG (up to 3) for proctor review
        val frames = mutableListOf<String>()
        for (t in persistent.take(3)) {
            t.evidenceBitmap?.let { bmp ->
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 60, out)
                frames.add(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
            }
        }

        // Notify server via socket — it saves the JSON and relays ROOM_SCAN_DONE to the primary dashboard
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("via", "android")
            .put("clientType", "android")
            .put("rotation_coverage_deg", headingBins.coverageDeg)
            .put("distinct_scenes", sceneTracker.distinctScenes)
            .put("issues", JSONArray(issueJsons.map { it }))
            .put("frames", JSONArray(frames))
        socketManager.current?.emit(SocketEvents.ROOM_SCAN_DONE, payload)
        Log.d(TAG, "ROOM_SCAN_DONE emitted via socket: ${issueUis.size} issues")

        if (issueUis.isEmpty()) {
            // Device scan passed — wait for server AI check (SESSION_SCAN_OK).
            // Show AiCheck loader; a 25 s timeout advances to Passed if the server is slow.
            _state.value = ScanUiState.AiCheck
            viewModelScope.launch {
                delay(25_000)
                if (_state.value is ScanUiState.AiCheck) {
                    Log.d(TAG, "AI check timeout — advancing to Passed")
                    _state.value = ScanUiState.Passed
                }
            }
        } else {
            _state.value = ScanUiState.Issues(issueUis)
        }

        // HTTP trigger so the primary web dashboard advances from '360 scan' → 'processing'.
        // The existing /recordings/:sessionId/scan endpoint (live on current server) emits
        // ROOM_SCAN_DONE to the session room after saving — this works without a server restart.
        // The socket emit above is the proper path once the server is restarted.
        viewModelScope.launch { triggerScanComplete() }
    }

    private suspend fun triggerScanComplete() {
        runCatching {
            withContext(Dispatchers.IO) {
                // Try the Android-specific endpoint first (available after server restart).
                // Fall back to the generic /scan endpoint (always live) which accepts a
                // non-empty body and emits ROOM_SCAN_DONE to the session room regardless.
                val endpoints = listOf(
                    "${config.apiBase}/recordings/$sessionId/scan-android",
                    "${config.apiBase}/recordings/$sessionId/scan",
                )
                for (url in endpoints) {
                    val conn = URL(url).openConnection() as HttpURLConnection
                    conn.requestMethod = "POST"
                    conn.setRequestProperty("Content-Type", "application/octet-stream")
                    conn.connectTimeout = 5_000
                    conn.readTimeout   = 5_000
                    conn.doOutput = true
                    conn.outputStream.write(ByteArray(1))  // 1-byte body — satisfies server's non-empty check
                    conn.outputStream.flush()
                    val code = conn.responseCode
                    conn.disconnect()
                    Log.d(TAG, "scan trigger HTTP $code url=$url")
                    if (code in 200..299) return@withContext  // success — stop trying
                }
            }
        }.onFailure { e -> Log.w(TAG, "scan trigger failed", e) }
    }

    override fun onCleared() {
        super.onCleared()
        stopSensor()
    }

    companion object {
        private const val TAG = "ScanViewModel"
    }
}
