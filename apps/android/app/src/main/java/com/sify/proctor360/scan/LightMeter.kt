package com.sify.proctor360.scan

/**
 * Low-light detector fed with NV21 frames. Averages the brightness (Y) plane on a
 * sparse grid, then applies a time-based sustain and hysteresis so a passing
 * shadow does not flicker the warning.
 */
class LightMeter(
    private val darkBelow: Int = ScanConstants.LOW_LIGHT_LUMA,
    private val okAbove: Int = ScanConstants.LOW_LIGHT_RECOVER_LUMA,
    private val sustainMs: Long = ScanConstants.LOW_LIGHT_SUSTAIN_MS,
) {
    @Volatile var dark = false; private set
    @Volatile var luma = 255; private set
    private var smoothed = -1f
    private var sinceMs = 0L

    /** Returns true when the dark/ok verdict changed. */
    fun onFrame(nv21: ByteArray, width: Int, height: Int, nowMs: Long = System.currentTimeMillis()): Boolean {
        val pixels = width * height
        if (pixels <= 0 || nv21.size < pixels) return false
        var sum = 0L; var n = 0
        val step = 16
        var y = 0
        while (y < height) {
            var i = y * width
            val end = i + width
            while (i < end) { sum += nv21[i].toInt() and 0xFF; n++; i += step }
            y += step
        }
        if (n == 0) return false
        val mean = sum.toFloat() / n
        smoothed = if (smoothed < 0) mean else smoothed * 0.8f + mean * 0.2f
        luma = smoothed.toInt()
        val wantDark = if (dark) luma < okAbove else luma < darkBelow
        if (wantDark == dark) { sinceMs = 0L; return false }
        if (sinceMs == 0L) sinceMs = nowMs
        if (nowMs - sinceMs < sustainMs) return false
        dark = wantDark; sinceMs = 0L
        return true
    }
}
