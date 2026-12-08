package com.sify.proctor360.monitor

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.content.ContextCompat
import android.graphics.Bitmap
import android.graphics.RectF
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sify.proctor360.lockdown.LockdownManager
import com.sify.proctor360.pairing.SocketManager
import com.sify.proctor360.shared.ExamFlagType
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

// ── UI State ──────────────────────────────────────────────────────────────────

data class ExamMonitorUiState(
    val active: Boolean = true,
    val terminated: Boolean = false,
    val terminationReason: String? = null,
    // Active banners shown to the candidate
    val showNoFaceBanner: Boolean = false,
    val showMultiFaceBanner: Boolean = false,
    val showPhoneBanner: Boolean = false,
    val showLaptopBanner: Boolean = false,
    val lookingAway: Boolean = false,
    val lookingAwayDirection: String? = null,
    val angleWarn: Boolean = false,
    val roomPaused: Boolean = false,
    // Phase 4 — Lockdown banners
    val showCallBanner: Boolean = false,
    val showPinExitBanner: Boolean = false,
    val showBgBanner: Boolean = false,
    // Phone motion + gaze guidance
    val showPhoneMovedBanner: Boolean = false,
    val showFacingPhoneBanner: Boolean = false,
    // Laptop camera cannot see the face (sent by the laptop)
    val laptopNoFace: Boolean = false,
    // Device health
    val batteryPct: Int = 100,
    val charging: Boolean = true,
    val network: String = "good",
) {
    val lowBattery: Boolean get() = batteryPct <= MonitorConstants.LOW_BATTERY_PCT && !charging
    val weakNetwork: Boolean get() = network != "good"

    /** Alerts that should buzz the phone when they first appear (not no_face). */
    fun alertKeys(): Set<String> = buildSet {
        if (showMultiFaceBanner) add("multi"); if (showPhoneBanner) add("phone")
        if (showLaptopBanner) add("laptop");         if (angleWarn) add("angle"); if (showCallBanner) add("call")
        if (showPinExitBanner) add("pin"); if (showBgBanner) add("bg")
        if (showPhoneMovedBanner) add("moved"); if (showFacingPhoneBanner) add("facing")
        if (laptopNoFace) add("laptopNoFace"); if (lowBattery) add("battery"); if (weakNetwork) add("network")
    }
}

// ── Detection helpers ─────────────────────────────────────────────────────────

private fun iou(a: RectF, b: RectF): Float {
    val interLeft  = maxOf(a.left,   b.left)
    val interTop   = maxOf(a.top,    b.top)
    val interRight = minOf(a.right,  b.right)
    val interBot   = minOf(a.bottom, b.bottom)
    if (interRight <= interLeft || interBot <= interTop) return 0f
    val inter  = (interRight - interLeft) * (interBot - interTop)
    val areaA  = (a.right - a.left) * (a.bottom - a.top)
    val areaB  = (b.right - b.left) * (b.bottom - b.top)
    return inter / (areaA + areaB - inter)
}

private fun containment(inner: RectF, outer: RectF): Float {
    val iL = maxOf(inner.left, outer.left); val iT = maxOf(inner.top, outer.top)
    val iR = minOf(inner.right, outer.right); val iB = minOf(inner.bottom, outer.bottom)
    if (iR <= iL || iB <= iT) return 0f
    val inter = (iR - iL) * (iB - iT)
    val area  = (inner.right - inner.left) * (inner.bottom - inner.top)
    return if (area == 0f) 0f else inter / area
}

private data class Box(val score: Float, val rect: RectF)

private fun deduplicatedPersonCount(boxes: List<Box>): Int {
    val kept = mutableListOf<Box>()
    for (b in boxes) {
        val merge = kept.any { k ->
            iou(k.rect, b.rect) > MonitorConstants.PERSON_MERGE_IOU ||
                containment(b.rect, k.rect) > MonitorConstants.PERSON_MERGE_CONTAIN ||
                containment(k.rect, b.rect) > MonitorConstants.PERSON_MERGE_CONTAIN
        }
        if (!merge) kept.add(b)
    }
    return kept.size
}

@HiltViewModel
class ExamMonitorViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val socketManager: SocketManager,
    private val lockdownManager: LockdownManager,
    private val webRtcManager: WebRtcManager,
) : ViewModel() {

    private val _state = MutableStateFlow(ExamMonitorUiState())
    val state: StateFlow<ExamMonitorUiState> = _state.asStateFlow()

    var sessionId: String = ""

    // MediaPipe (re-use same helper)
    private val faceLandmarker by lazy { FaceLandmarkerHelper(context) }

    // Frame provider from the UI (front camera)
    private var latestFrame: (() -> Bitmap?)? = null
    fun setFrameProvider(provider: () -> Bitmap?) { latestFrame = provider }

    /** Push front-camera NV21 frames to WebRTC so the proctor dashboard sees the student. */
    fun feedNV21(nv21: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
        webRtcManager.feedNV21(nv21, width, height, rotationDegrees)
    }

    // ── Streak counters ───────────────────────────────────────────────────────
    private var noFaceStreak      = 0
    private var multiFaceStreak   = 0
    private var phoneStreak       = 0
    private var laptopStreak      = 0
    private var staleFrameTicks   = 0
    private var lastFrameHash     = -1

    // ── Flag debounce ─────────────────────────────────────────────────────────
    private data class FlagDebounce(var lastFiredMs: Long = 0L, var clearTicks: Int = 0)
    private val debounce = mutableMapOf<String, FlagDebounce>()

    // ── Socket listeners ──────────────────────────────────────────────────────
    fun listenForExamEvents() {
        val socket = socketManager.current ?: return
        socket.on(SocketEvents.SESSION_CLOSED) { args ->
            val obj = args.firstOrNull() as? JSONObject
            val flag = obj?.optString("flagType")?.let { ExamFlagType.fromWire(it) }
            val count = obj?.optInt("flagCount", 0) ?: 0
            val reason = if (flag != null)
                "${flag.label} — violation limit reached ($count/${flag.defaultThreshold})"
            else obj?.optString("reason", "terminated") ?: "terminated"
            Log.d(TAG, "session:closed reason=$reason")
            _state.value = _state.value.copy(terminated = true, terminationReason = reason)
        }
        socket.on(SocketEvents.SESSION_LOOKING_AWAY) { args ->
            val obj = args.firstOrNull() as? JSONObject ?: return@on
            val active = obj.optBoolean("active", false)
            val direction = obj.optString("direction", null)
            _state.value = _state.value.copy(lookingAway = active, lookingAwayDirection = direction)
        }
        socket.on(SocketEvents.SESSION_ROOM_PAUSED) { args ->
            val obj = args.firstOrNull() as? JSONObject ?: return@on
            val active = obj.optBoolean("active", false)
            _state.value = _state.value.copy(roomPaused = active)
        }
        // The laptop analyses this phone's video stream and tells us whether the
        // phone sits at the same angle as the laptop and whether the candidate is
        // looking at the phone instead of the primary screen.
        socket.on(SocketEvents.SESSION_FACE_ALERT) { args ->
            val obj = args.firstOrNull() as? JSONObject ?: return@on
            val warn = obj.optBoolean("angleWarn", false)
            val facingPhone = obj.optString("hint", "ok") == "facing_phone"
            val laptopNoFace = obj.optBoolean("primaryNoFace", false)
            _state.value = _state.value.copy(angleWarn = warn, showFacingPhoneBanner = facingPhone, laptopNoFace = laptopNoFace)
        }
    }

    // ── Phone motion (orientation change + shake) ─────────────────────────────

    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val rotSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)
        ?: sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private val linAccSensor = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)

    private val currentQuat = FloatArray(4)
    private var hasQuat = false
    private var baselineQuat: FloatArray? = null
    private var baselineNotBeforeMs = 0L
    private var lastPhoneMovedMs = 0L
    private var movedBannerJob: Job? = null

    private val motionListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val now = System.currentTimeMillis()
            if (now < baselineNotBeforeMs) return  // still settling (Take Exam tap / previous move)
            when (event.sensor.type) {
                Sensor.TYPE_GAME_ROTATION_VECTOR, Sensor.TYPE_ROTATION_VECTOR -> {
                    SensorManager.getQuaternionFromVector(currentQuat, event.values)
                    hasQuat = true
                    val base = baselineQuat
                    if (base == null) {
                        baselineQuat = currentQuat.copyOf()
                        return
                    }
                    val delta = quatAngleDeg(base, currentQuat)
                    if (delta >= MonitorConstants.PHONE_MOVED_THRESHOLD_DEG) onPhoneMoved(delta, "rotated")
                }
                Sensor.TYPE_LINEAR_ACCELERATION -> {
                    if (baselineQuat == null) return
                    val (x, y, z) = Triple(event.values[0], event.values[1], event.values[2])
                    val mag = kotlin.math.sqrt(x * x + y * y + z * z)
                    if (mag >= MonitorConstants.PHONE_SHAKE_ACCEL_MS2) {
                        val delta = baselineQuat?.takeIf { hasQuat }?.let { quatAngleDeg(it, currentQuat) } ?: 0.0
                        onPhoneMoved(delta, "shake")
                    }
                }
            }
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    private fun startMotionDetection() {
        baselineQuat = null
        hasQuat = false
        baselineNotBeforeMs = System.currentTimeMillis() + MonitorConstants.PHONE_MOVED_SETTLE_MS
        rotSensor?.let { sensorManager.registerListener(motionListener, it, SensorManager.SENSOR_DELAY_UI) }
        linAccSensor?.let { sensorManager.registerListener(motionListener, it, SensorManager.SENSOR_DELAY_UI) }
    }

    private fun stopMotionDetection() {
        sensorManager.unregisterListener(motionListener)
        movedBannerJob?.cancel()
    }

    private fun onPhoneMoved(delta: Double, reason: String) {
        val now = System.currentTimeMillis()
        if (now - lastPhoneMovedMs < MonitorConstants.PHONE_MOVED_DEBOUNCE_MS) return
        lastPhoneMovedMs = now
        Log.d(TAG, "phone moved ($reason) Δ=${delta.toInt()}° — asking laptop to recheck angle")
        // The new resting position becomes the baseline once the phone settles.
        baselineQuat = null
        baselineNotBeforeMs = now + MonitorConstants.PHONE_MOVED_SETTLE_MS
        // Laptop resets its angle check on this event and re-sends angleWarn.
        socketManager.current?.emit(
            SocketEvents.SESSION_PHONE_MOVED,
            JSONObject().put("sessionId", sessionId).put("headingDelta", delta),
        )
        // Moving the phone after Take Exam is a counted (red) violation.
        tryEmitFlag(ExamFlagType.PHONE_MOVED)
        _state.value = _state.value.copy(showPhoneMovedBanner = true)
        movedBannerJob?.cancel()
        movedBannerJob = viewModelScope.launch {
            delay(MonitorConstants.PHONE_MOVED_BANNER_MS)
            _state.value = _state.value.copy(showPhoneMovedBanner = false)
        }
    }

    /** Total rotation between two unit quaternions [w,x,y,z], in degrees. */
    private fun quatAngleDeg(a: FloatArray, b: FloatArray): Double {
        val dot = kotlin.math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]).coerceAtMost(1f)
        return Math.toDegrees(2.0 * kotlin.math.acos(dot.toDouble()))
    }

    // ── Exam monitoring loop ──────────────────────────────────────────────────

    private var loopJob: Job? = null

    fun startMonitoring() {
        lockdownManager.flagEmitter = { flag -> handleLockdownFlag(flag) }
        lockdownManager.startListening()
        lockdownManager.startPinning()
        startMotionDetection()
        startDeviceHealth()
        loopJob = viewModelScope.launch { monitorLoop() }
    }

    fun stopMonitoring() {
        stopDeviceHealth()
        stopMotionDetection()
        lockdownManager.stopListening()
        lockdownManager.stopPinning()
        lockdownManager.flagEmitter = null
        loopJob?.cancel()
        emitRoomPaused(false)
    }

    private fun handleLockdownFlag(flag: String) {
        val type = ExamFlagType.fromWire(flag) ?: run { Log.w(TAG, "unknown lockdown flag $flag"); return }
        when (type) {
            ExamFlagType.CALL_RECEIVED, ExamFlagType.CALL_ANSWERED -> _state.value = _state.value.copy(showCallBanner = true)
            ExamFlagType.PIN_EXITED       -> _state.value = _state.value.copy(showPinExitBanner = true)
            ExamFlagType.APP_BACKGROUNDED -> _state.value = _state.value.copy(showBgBanner = true)
            else -> {}
        }
        tryEmitFlag(type)
    }

    private suspend fun monitorLoop() {
        while (true) {
            runDetectionTick()
            lockdownManager.checkPinExited()
            delay(1_000L)
        }
    }

    private fun runDetectionTick() {
        val frame = latestFrame?.invoke()

        // Frozen-feed detection
        if (frame == null) {
            staleFrameTicks++
        } else {
            val hash = frame.hashCode()
            if (hash == lastFrameHash) staleFrameTicks++ else staleFrameTicks = 0
            lastFrameHash = hash
        }

        val feedStale = staleFrameTicks >= MonitorConstants.ROOM_STALE_TICKS
        if (feedStale) {
            emitRoomPaused(true)
            return
        }
        emitRoomPaused(false)

        if (frame == null) return

        // MediaPipe face detection (body presence via face — secondary role: body only)
        val pose = try { faceLandmarker.detect(frame) } catch (e: Exception) { null }
        val facePresent = pose != null

        // ── No-face (person absent) ───────────────────────────────────────
        if (!facePresent) noFaceStreak++ else { noFaceStreak = 0 }
        val noFaceCondition = noFaceStreak >= MonitorConstants.NO_FACE_SUSTAIN_TICKS
        _state.value = _state.value.copy(showNoFaceBanner = noFaceStreak > 0)
        if (noFaceCondition) tryEmitFlag(ExamFlagType.NO_FACE)

        // ── Multi-person: streak fed from onObjectsDetected() via ML Kit ────
        val multiPersonCondition = multiFaceStreak >= MonitorConstants.MULTI_FACE_SUSTAIN_TICKS_SEC
        _state.value = _state.value.copy(showMultiFaceBanner = multiFaceStreak > 0)
        if (multiPersonCondition) tryEmitFlag(ExamFlagType.MULTI_FACE)

        // Emit periodic face alert to primary
        emitFaceAlert(facePresent)
    }

    // Object-detector results fed from screen (for multi-person + phone/laptop)
    fun onObjectsDetected(objects: List<Pair<String, Pair<Float, RectF>>>) {
        // objects = list of (label, (score, boundingBox))
        val persons = objects.filter {
            it.first == "person" && it.second.first >= MonitorConstants.MULTI_PERSON_SCORE
        }.map { Box(it.second.first, it.second.second) }

        val personCount = deduplicatedPersonCount(persons)
        if (personCount >= 2) multiFaceStreak++ else multiFaceStreak = 0

        val phones = objects.filter {
            it.first == "cell phone" && it.second.first >= 0.55f
        }
        if (phones.isNotEmpty()) phoneStreak++ else { phoneStreak = 0 }
        _state.value = _state.value.copy(showPhoneBanner = phoneStreak > 0)
        if (phoneStreak >= 2) tryEmitFlag(ExamFlagType.MOBILE_DETECTED)

        val laptops = objects.filter {
            (it.first == "laptop" || it.first == "tv" || it.first == "monitor") &&
                it.second.first >= 0.60f
        }
        val laptopCount = laptops.size
        if (laptopCount > 1) laptopStreak++ else { laptopStreak = 0 }
        _state.value = _state.value.copy(showLaptopBanner = laptopStreak > 0)
        if (laptopStreak >= 2) tryEmitFlag(ExamFlagType.LAPTOP_DETECTED)
    }

    // ── Flag emission with debounce ───────────────────────────────────────────

    private fun tryEmitFlag(type: ExamFlagType) {
        val db = debounce.getOrPut(type.wire) { FlagDebounce() }
        val now = System.currentTimeMillis()
        if (now - db.lastFiredMs < MonitorConstants.EXAM_FLAG_DEBOUNCE_MS) return
        db.lastFiredMs = now
        db.clearTicks = 0
        emitFlag(type)
    }

    // While the socket is down, Socket.IO queues emits and sends them on reconnect,
    // so flags raised offline still reach the server (with their original ts).
    private fun emitFlag(type: ExamFlagType) {
        val socket = socketManager.current ?: return
        Log.d(TAG, "emitting exam:flag ${type.wire}")
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("flagType", type.wire)
            .put("source", "secondary")
            .put("threshold", type.defaultThreshold)
            .put("ts", System.currentTimeMillis())
        socket.emit(SocketEvents.EXAM_FLAG, payload)
    }

    private var lastFaceAlertSent: Boolean? = null

    private fun emitFaceAlert(present: Boolean) {
        if (present == lastFaceAlertSent) return
        lastFaceAlertSent = present
        val socket = socketManager.current ?: return
        socket.emit(
            SocketEvents.SESSION_FACE_ALERT,
            JSONObject()
                .put("sessionId", sessionId)
                .put("faceCount", if (present) 1 else 0)
                .put("hint", if (present) "ok" else "no_face")
                .put("examActive", true),
        )
    }

    private var lastRoomPausedState: Boolean? = null
    private fun emitRoomPaused(active: Boolean) {
        if (active == lastRoomPausedState) return
        lastRoomPausedState = active
        socketManager.current?.emit(
            SocketEvents.SESSION_ROOM_PAUSED,
            JSONObject().put("sessionId", sessionId).put("active", active),
        )
    }

    // ── Device health: battery, network, vibration ────────────────────────────

    private val batteryReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
            if (level < 0 || scale <= 0) return
            val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
            _state.value = _state.value.copy(batteryPct = level * 100 / scale, charging = charging)
            maybeSendDeviceStatus()
        }
    }

    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    @Volatile private var linkUp = true
    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { linkUp = true }
        override fun onLost(network: Network) { linkUp = false; updateNetwork(null) }
    }
    private var weakSamples = 0
    private var goodSamples = 0
    private var healthJob: Job? = null

    private fun startDeviceHealth() {
        ContextCompat.registerReceiver(context, batteryReceiver,
            IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        runCatching { connectivity?.registerDefaultNetworkCallback(netCallback) }
        healthJob = viewModelScope.launch {
            while (isActive) {
                delay(MonitorConstants.NETWORK_SAMPLE_MS)
                webRtcManager.sampleUplinkWeak { weak -> updateNetwork(weak) }
            }
        }
    }

    private fun stopDeviceHealth() {
        healthJob?.cancel()
        runCatching { context.unregisterReceiver(batteryReceiver) }
        runCatching { connectivity?.unregisterNetworkCallback(netCallback) }
    }

    /** weak: true/false from WebRTC stats, null = no link / no video to judge. */
    private fun updateNetwork(weak: Boolean?) {
        val next = when {
            !linkUp || socketManager.current?.connected() == false -> "offline"
            weak == true -> { goodSamples = 0; if (++weakSamples >= MonitorConstants.NETWORK_WEAK_SAMPLES) "weak" else return }
            weak == false -> { weakSamples = 0; if (++goodSamples >= 2) "good" else return }
            _state.value.network == "offline" -> "good"  // link back, no video yet to judge
            else -> return
        }
        if (next != _state.value.network) {
            _state.value = _state.value.copy(network = next)
            maybeSendDeviceStatus()
        }
    }

    private var lastSentStatus: Triple<Int, Boolean, String>? = null
    private fun maybeSendDeviceStatus() {
        val s = _state.value
        val key = Triple(s.batteryPct / 5, s.charging, s.network)
        if (key == lastSentStatus) return
        lastSentStatus = key
        socketManager.current?.emit(
            SocketEvents.SESSION_DEVICE_STATUS,
            JSONObject().put("sessionId", sessionId).put("batteryPct", s.batteryPct)
                .put("charging", s.charging).put("network", s.network),
        )
    }

    private val vibrator: Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        else @Suppress("DEPRECATION") context.getSystemService(Vibrator::class.java)
    private var prevAlerts = emptySet<String>()
    private var lastVibrateMs = 0L

    /** Called by the screen on every state change: buzz when a new alert appears. */
    fun onAlertsMaybeChanged(s: ExamMonitorUiState) {
        val now = s.alertKeys()
        val fresh = now - prevAlerts
        prevAlerts = now
        if (fresh.isEmpty()) return
        val t = System.currentTimeMillis()
        if (t - lastVibrateMs < MonitorConstants.VIBRATE_MIN_GAP_MS) return
        lastVibrateMs = t
        runCatching { vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 250, 120, 250), -1)) }
    }

    override fun onCleared() {
        super.onCleared()
        stopDeviceHealth()
        loopJob?.cancel()
        stopMotionDetection()
        runCatching { faceLandmarker.close() }
    }

    companion object { private const val TAG = "ExamMonitorViewModel" }
}
