package com.sify.proctor360.monitor

import android.content.Context
import android.graphics.Bitmap
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sify.proctor360.pairing.SocketManager
import com.sify.proctor360.shared.SocketEvents
import com.sify.proctor360.webrtc.WebRtcManager
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import javax.inject.Inject
import kotlin.math.abs

// ── State ────────────────────────────────────────────────────────────────────

sealed class FaceCheckState {
    data class Checking(
        val personStreak: Int = 0,
        val angleVerdict: AngleVerdict = AngleVerdict.UNKNOWN,
        val angleVerified: Boolean = false,
        val angleGaveUp: Boolean = false,
        val sameAngeSecs: Int = 0,
    ) : FaceCheckState()
    data class Ready(val angleVerified: Boolean) : FaceCheckState()
    /** Primary started exam or user tapped Proceed */
    object Proceed : FaceCheckState()
    /** session:closed received mid face-check */
    object Terminated : FaceCheckState()
    /** Primary requested a re-scan (AI check found issues) — navigate back to scan screen */
    object RescanRequested : FaceCheckState()
}

enum class AngleVerdict { UNKNOWN, SAME_ANGLE, DIFFERENT_ANGLE }

@HiltViewModel
class FaceCheckViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    val socketManager: SocketManager,
    private val webRtcManager: WebRtcManager,
) : ViewModel() {

    private val _state = MutableStateFlow<FaceCheckState>(
        FaceCheckState.Checking()
    )
    val state: StateFlow<FaceCheckState> = _state.asStateFlow()

    private val _debugInfo = MutableStateFlow("")
    val debugInfo: StateFlow<String> = _debugInfo.asStateFlow()

    // Set to true when primary confirms exam has started (session:faceAlert examActive=true)
    private var examStartedByPrimary = false

    var sessionId: String = ""

    // MediaPipe
    private val faceLandmarker by lazy { FaceLandmarkerHelper(context) }

    // Frame provider from the UI
    private var latestFrame: (() -> Bitmap?)? = null
    fun setFrameProvider(provider: () -> Bitmap?) { latestFrame = provider }

    /** Push front-camera NV21 frames from CameraX into the WebRTC stream. */
    fun feedNV21(nv21: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
        webRtcManager.feedNV21(nv21, width, height, rotationDegrees)
    }

    // Angle check state
    private val angleSamples = ArrayDeque<Boolean>()   // true = different angle
    private var angleOk: Boolean? = null
    private var angleVerified = false
    private var angleGaveUp = false
    private var sameAngleStartMs = 0L
    private var angleConfirmStartMs = 0L
    private var lastAngleCheckMs = 0L

    // Person presence streak
    private var personStreak = 0

    // Foreground heading baseline for phone-moved detection
    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val rotSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private var examHeadingBaseline: Double? = null
    private var lastPhoneMovedMs = 0L
    private var currentHeading = 0.0

    private val sensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val rot = FloatArray(9)
            SensorManager.getRotationMatrixFromVector(rot, event.values)
            val ori = FloatArray(3)
            SensorManager.getOrientation(rot, ori)
            currentHeading = (Math.toDegrees(ori[0].toDouble()) + 360) % 360
            checkPhoneMoved()
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    private var loopJob: Job? = null

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    fun startChecking() {
        sensorManager.registerListener(sensorListener, rotSensor, SensorManager.SENSOR_DELAY_GAME)
        loopJob = viewModelScope.launch { detectionLoop() }
        // Wire exam-start + session:closed listeners as soon as screen is active
        socketManager.current?.let { listenForExamEvents(it) }
    }

    fun proceed() {
        _state.value = FaceCheckState.Proceed
    }

    /** Listen for primary-side events that drive navigation mid face-check. */
    fun listenForExamEvents(socket: io.socket.client.Socket) {
        socket.on(com.sify.proctor360.shared.SocketEvents.SESSION_FACE_ALERT) { args ->
            val obj = args.firstOrNull() as? org.json.JSONObject ?: return@on
            val examActive = obj.optBoolean("examActive", false)
            if (examActive && !examStartedByPrimary) {
                examStartedByPrimary = true
                _state.value = FaceCheckState.Proceed
            }
        }
        // Primary's AI check found issues → proctor clicked "Retry 360° Scan"
        socket.on(com.sify.proctor360.shared.SocketEvents.SESSION_SCAN_REQUEST) { _ ->
            Log.d(TAG, "SESSION_SCAN_REQUEST received on face-check — navigating back to scan")
            _state.value = FaceCheckState.RescanRequested
        }
        socket.on(com.sify.proctor360.shared.SocketEvents.SESSION_CLOSED) { _ ->
            _state.value = FaceCheckState.Terminated
        }
    }

    // ── Detection loop (1 Hz tick) ────────────────────────────────────────────

    private suspend fun detectionLoop() {
        while (true) {
            val nowMs = System.currentTimeMillis()
            val frame = latestFrame?.invoke()

            if (frame != null) {
                val pose = try { faceLandmarker.detect(frame) } catch (e: Exception) { null }
                val personPresent = pose != null   // any face = person present for face-check

                // ── Person streak ──────────────────────────────────────────
                if (personPresent) personStreak = (personStreak + 1).coerceAtMost(MonitorConstants.FACE_STREAK_REQ)
                else personStreak = 0

                // ── Angle check (every ANGLE_SAMPLE_INTERVAL_MS) ──────────
                if (nowMs - lastAngleCheckMs >= MonitorConstants.ANGLE_SAMPLE_INTERVAL_MS) {
                    lastAngleCheckMs = nowMs
                    sampleAngle(pose, nowMs)
                }

                // ── Debug info (debug builds only) ─────────────────────────
                _debugInfo.value = buildString {
                    append("face:${if (personPresent) "✓" else "✗"} streak:$personStreak/${MonitorConstants.FACE_STREAK_REQ}\n")
                    if (pose != null) {
                        append("eyeRatio:${pose.eyeRatio?.let { "%.2f".format(it) } ?: "null"}\n")
                    }
                    append("angle:${when(angleOk){true->"diff";false->"same";null->"?"}}")
                    if (currentHeading != 0.0) append(" hdg:${currentHeading.toInt()}°")
                }

                // ── Emit face alert to primary ─────────────────────────────
                emitFaceAlert(personStreak > 0)
            }

            // ── Timeout fallbacks ──────────────────────────────────────────
            applyTimeouts(nowMs)

            // ── Emit session:scanHeading style phone moved if baseline set ─
            // (baseline is captured when exam starts, see ExamMonitorViewModel)

            publishState()
            delay(1_000L)
        }
    }

    private fun sampleAngle(pose: FacePose?, nowMs: Long) {
        // Android secondary only has one camera — it sends its own eyeRatio to the primary
        // so the PRIMARY can compare. For the face-check gate here, we apply the advisory:
        // if the pose is non-frontal (eyeRatio < FRONTAL_EYE_RATIO) → different angle (pass).
        val sampleDifferent: Boolean = when {
            pose == null -> true  // face can't be landmarked → steep profile → different angle
            pose.eyeRatio == null -> true
            pose.eyeRatio < MonitorConstants.FRONTAL_EYE_RATIO -> true   // profile = different angle
            else -> {
                // Face looks frontal in phone view → same angle as laptop (phone co-located)
                // Emit eyeRatio over socket so primary can do the gap check; local verdict = same angle
                emitEyeRatio(pose.eyeRatio)
                false
            }
        }

        angleSamples.addLast(sampleDifferent)
        if (angleSamples.size > MonitorConstants.ANGLE_SAMPLE_WINDOW) angleSamples.removeFirst()

        if (angleSamples.size >= MonitorConstants.ANGLE_MIN_SAMPLES) {
            val trueCount = angleSamples.count { it }
            val newOk = trueCount * 2 >= angleSamples.size
            if (newOk && angleOk != true) {
                // Fast recovery: clear buffer, restart
                angleSamples.clear()
                sameAngleStartMs = 0L
            }
            if (!newOk && angleOk != false) {
                // Blocking started
                sameAngleStartMs = nowMs
            }
            angleOk = newOk
            if (newOk) { angleVerified = true; angleGaveUp = false }
        }

        if (angleConfirmStartMs == 0L) angleConfirmStartMs = nowMs
    }

    private fun applyTimeouts(nowMs: Long) {
        // 9 s: null verdict → stop blocking
        if (angleOk == null && angleConfirmStartMs > 0 &&
            nowMs - angleConfirmStartMs >= MonitorConstants.ANGLE_CONFIRM_TIMEOUT_MS
        ) {
            angleOk = true
            // angleVerified stays false (honesty layer)
        }
        // 25 s: same-angle block → give up and allow proceed
        if (angleOk == false && sameAngleStartMs > 0 &&
            nowMs - sameAngleStartMs >= MonitorConstants.ANGLE_SAME_TIMEOUT_MS
        ) {
            angleGaveUp = true
            angleOk = true
            // angleVerified = false (honesty layer)
        }
    }

    private fun publishState() {
        // Never overwrite terminal/navigation states set from outside the loop
        val current = _state.value
        if (current is FaceCheckState.Proceed ||
            current is FaceCheckState.Terminated ||
            current is FaceCheckState.RescanRequested) return

        val streak = personStreak
        val personReady = streak >= MonitorConstants.FACE_STREAK_REQ
        val angleAllowsProceed = angleOk == true || angleGaveUp

        _state.value = if (personReady && angleAllowsProceed) {
            FaceCheckState.Ready(angleVerified = angleVerified)
        } else {
            FaceCheckState.Checking(
                personStreak = streak,
                angleVerdict = when (angleOk) {
                    true -> AngleVerdict.DIFFERENT_ANGLE
                    false -> AngleVerdict.SAME_ANGLE
                    null -> AngleVerdict.UNKNOWN
                },
                angleVerified = angleVerified,
                angleGaveUp = angleGaveUp,
                sameAngeSecs = if (sameAngleStartMs > 0L)
                    ((System.currentTimeMillis() - sameAngleStartMs) / 1000).toInt() else 0,
            )
        }
    }

    // ── Socket signals ────────────────────────────────────────────────────────

    private var lastFaceAlertHint: String? = null

    private fun emitFaceAlert(present: Boolean) {
        val hint = if (present) "ok" else "no_face"
        if (hint == lastFaceAlertHint) return
        lastFaceAlertHint = hint
        val socket = socketManager.current ?: return
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("faceCount", if (present) 1 else 0)
            .put("hint", hint)
            .put("examActive", false)
        socket.emit(SocketEvents.SESSION_FACE_ALERT, payload)
    }

    private fun emitEyeRatio(ratio: Float) {
        val socket = socketManager.current ?: return
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("faceCount", 1)
            .put("hint", "ok")
            .put("examActive", false)
            // eyeRatio is used by the primary for the angle gap check;
            // it rides as an extra field — the existing FaceAlertPayload already supports extras
            .put("eyeRatio", ratio)
        socket.emit(SocketEvents.SESSION_FACE_ALERT, payload)
    }

    // ── Phone moved (IMU) — also used during exam ─────────────────────────────

    fun captureHeadingBaseline() {
        examHeadingBaseline = currentHeading
        Log.d(TAG, "heading baseline captured: $currentHeading°")
    }

    private fun checkPhoneMoved() {
        val baseline = examHeadingBaseline ?: return
        val diff = angularDiff(currentHeading, baseline)
        if (diff < MonitorConstants.PHONE_MOVED_THRESHOLD_DEG) return
        val now = System.currentTimeMillis()
        if (now - lastPhoneMovedMs < MonitorConstants.PHONE_MOVED_DEBOUNCE_MS) return
        lastPhoneMovedMs = now
        examHeadingBaseline = currentHeading  // update baseline to new position
        emitPhoneMoved(diff)
        // Reset angle check state (v3.5.41 rule)
        angleSamples.clear()
        angleOk = null
        angleVerified = false
        angleGaveUp = false
        lastAngleCheckMs = 0L
        Log.d(TAG, "phone moved Δ=${diff.toInt()}°, angle check reset")
    }

    private fun emitPhoneMoved(delta: Double) {
        val socket = socketManager.current ?: return
        socket.emit(
            SocketEvents.SESSION_PHONE_MOVED,
            JSONObject().put("sessionId", sessionId).put("headingDelta", delta),
        )
    }

    private fun angularDiff(a: Double, b: Double): Double {
        val d = abs(a - b) % 360.0
        return if (d > 180.0) 360.0 - d else d
    }

    override fun onCleared() {
        super.onCleared()
        loopJob?.cancel()
        sensorManager.unregisterListener(sensorListener)
        runCatching { faceLandmarker.close() }
    }

    companion object { private const val TAG = "FaceCheckViewModel" }
}
