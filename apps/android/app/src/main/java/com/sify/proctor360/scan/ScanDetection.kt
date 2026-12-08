package com.sify.proctor360.scan

import android.graphics.Bitmap
import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.min

/** One detected object from an ML Kit analysis cycle. */
data class DetectedObject(
    val label: String,
    val score: Float,
    val box: RectF,
)

/** One recorded threat (a persistent detection after confidence filter). */
data class ScanThreat(
    val label: String,
    val score: Float,       // highest confidence across cycles
    val source: String,     // "secondary" always (Android phone)
    val peakCount: Int,
    val evidenceBitmap: Bitmap? = null,
)

/** Heading-bin coverage tracker.  Distinct 10° bins visited — oscillation never double-counts. */
class HeadingBinTracker {
    private val visited = mutableSetOf<Int>()

    fun record(headingDeg: Double) {
        val bin = ((headingDeg % 360 + 360) % 360 / ScanConstants.HEADING_BIN_DEG).toInt()
        visited.add(bin)
    }

    val coverageDeg: Double get() = visited.size * ScanConstants.HEADING_BIN_DEG
    val passed: Boolean get() = coverageDeg >= ScanConstants.MIN_ROTATION_DEG
    fun reset() = visited.clear()
}

/** Angular difference in [0, 180]. */
fun angularDiff(a: Double, b: Double): Double {
    val d = abs(a - b) % 360.0
    return if (d > 180.0) 360.0 - d else d
}

/** Intersection-over-union of two rects (normalised coordinates). */
fun iou(a: RectF, b: RectF): Float {
    val interLeft = maxOf(a.left, b.left)
    val interTop = maxOf(a.top, b.top)
    val interRight = minOf(a.right, b.right)
    val interBottom = minOf(a.bottom, b.bottom)
    if (interRight <= interLeft || interBottom <= interTop) return 0f
    val inter = (interRight - interLeft) * (interBottom - interTop)
    val areaA = (a.right - a.left) * (a.bottom - a.top)
    val areaB = (b.right - b.left) * (b.bottom - b.top)
    return inter / (areaA + areaB - inter)
}

/** Fraction of `inner` area covered by `outer`. */
fun containment(inner: RectF, outer: RectF): Float {
    val interLeft = maxOf(inner.left, outer.left)
    val interTop = maxOf(inner.top, outer.top)
    val interRight = minOf(inner.right, outer.right)
    val interBottom = minOf(inner.bottom, outer.bottom)
    if (interRight <= interLeft || interBottom <= interTop) return 0f
    val inter = (interRight - interLeft) * (interBottom - interTop)
    val areaInner = (inner.right - inner.left) * (inner.bottom - inner.top)
    return if (areaInner == 0f) 0f else inter / areaInner
}

/** De-duplicate overlapping boxes (merge if IoU > 0.55 or containment > 0.80). */
fun distinctObjects(objects: List<DetectedObject>): List<DetectedObject> {
    val kept = mutableListOf<DetectedObject>()
    for (obj in objects) {
        val merge = kept.any { k ->
            k.label == obj.label &&
                (iou(k.box, obj.box) > 0.55f ||
                    containment(obj.box, k.box) > 0.80f ||
                    containment(k.box, obj.box) > 0.80f)
        }
        if (!merge) kept.add(obj)
    }
    return kept
}

// ── Scene diversity ──────────────────────────────────────────────────────────

/** 16×12 mean-luma signature of a bitmap. */
fun frameSignature(bmp: Bitmap): FloatArray {
    val w = ScanConstants.SCENE_GRID_W
    val h = ScanConstants.SCENE_GRID_H
    val sig = FloatArray(w * h)
    val scaled = Bitmap.createScaledBitmap(bmp, w, h, false)
    for (y in 0 until h) {
        for (x in 0 until w) {
            val px = scaled.getPixel(x, y)
            val r = (px shr 16 and 0xFF) / 255f
            val g = (px shr 8 and 0xFF) / 255f
            val b = (px and 0xFF) / 255f
            sig[y * w + x] = 0.299f * r + 0.587f * g + 0.114f * b
        }
    }
    if (scaled != bmp) scaled.recycle()
    return sig
}

/** Mean absolute luminance difference between two signatures. */
fun signatureDistance(a: FloatArray, b: FloatArray): Float {
    var sum = 0f
    for (i in a.indices) sum += abs(a[i] - b[i])
    return sum / a.size
}

class SceneDiversityTracker {
    private val keyframes = mutableListOf<FloatArray>()
    var sampleCount = 0; private set

    fun addFrame(sig: FloatArray) {
        sampleCount++
        if (keyframes.isEmpty() ||
            keyframes.all { signatureDistance(sig, it) > ScanConstants.SCENE_KEYFRAME_DIST }
        ) {
            keyframes.add(sig)
        }
    }

    val distinctScenes: Int get() = keyframes.size
    val passed: Boolean get() =
        sampleCount < ScanConstants.SCENE_MIN_SAMPLES ||
            distinctScenes >= ScanConstants.SCENE_MIN_DISTINCT

    fun reset() { keyframes.clear(); sampleCount = 0 }
}

// ── Screen object tracker ────────────────────────────────────────────────────

data class ScreenTrack(
    val id: Int,
    var lastBox: RectF,
    var lastHeading: Double?,
    var lastTick: Int,
    var hits: Int = 1,
    var evidenceBitmap: Bitmap? = null,
)

class ScreenObjectTracker {
    private val tracks = mutableListOf<ScreenTrack>()
    private var nextId = 0
    private var tick = 0

    fun update(screens: List<DetectedObject>, headingDeg: Double?, frame: Bitmap?): List<ScreenTrack> {
        tick++
        val unmatched = screens.toMutableList()

        for (track in tracks) {
            val recencyOk = (tick - track.lastTick) <= ScanConstants.TRACK_IOU_MAX_GAP_TICKS
            val candidate = unmatched.firstOrNull { obj ->
                val iouOk = recencyOk && iou(track.lastBox, obj.box) >= ScanConstants.TRACK_IOU_THRESHOLD
                val headingOk = headingDeg != null && track.lastHeading != null &&
                    angularDiff(headingDeg, track.lastHeading!!) <= ScanConstants.TRACK_HEADING_SAME_DEG
                iouOk || headingOk
            }
            if (candidate != null) {
                track.lastBox = candidate.box
                track.lastHeading = headingDeg
                track.lastTick = tick
                track.hits++
                if (track.evidenceBitmap == null && frame != null) track.evidenceBitmap = frame
                unmatched.remove(candidate)
            }
        }

        // New tracks from unmatched detections
        for (obj in unmatched) {
            val isNewByHeading = headingDeg == null ||
                tracks.isEmpty() ||
                tracks.any { t ->
                    t.lastHeading == null ||
                        angularDiff(headingDeg, t.lastHeading!!) >= ScanConstants.TRACK_HEADING_NEW_DEG
                }
            val gapOk = tracks.none { t ->
                (tick - t.lastTick) < ScanConstants.TRACK_GAP_TICKS
            }
            if (isNewByHeading || gapOk || tracks.isEmpty() || screens.size >= 2) {
                tracks.add(
                    ScreenTrack(
                        id = nextId++,
                        lastBox = obj.box,
                        lastHeading = headingDeg,
                        lastTick = tick,
                        evidenceBitmap = frame,
                    )
                )
            }
        }

        return tracks.toList()
    }

    /** Solid tracks excluding the wrap-tail window, for sensor-less verdict. */
    fun solidTracks(): List<ScreenTrack> {
        val wrapCutoff = tick - ScanConstants.TRACK_WRAP_TAIL_TICKS
        return tracks.filter { it.hits >= ScanConstants.TRACK_MIN_HITS && it.lastTick <= wrapCutoff }
    }

    val currentTick: Int get() = tick

    fun reset() { tracks.clear(); nextId = 0; tick = 0 }
}

// ── Threat accumulator ───────────────────────────────────────────────────────

/** Accumulates per-label detections across cycles then applies persistence filter. */
class ThreatAccumulator {
    private data class Entry(
        var cycles: Int = 0,
        var bestScore: Float = 0f,
        var peakCount: Int = 1,
        var evidence: Bitmap? = null,
    )

    private val map = mutableMapOf<String, Entry>()

    fun record(label: String, score: Float, count: Int = 1, evidence: Bitmap? = null) {
        val e = map.getOrPut(label) { Entry() }
        e.cycles++
        if (score > e.bestScore) e.bestScore = score
        if (count > e.peakCount) e.peakCount = count
        if (e.evidence == null) e.evidence = evidence
    }

    /** Returns threats that persisted for ≥ MIN_THREAT_CYCLES. */
    fun persistent(): List<ScanThreat> = map.entries
        .filter { it.value.cycles >= ScanConstants.MIN_THREAT_CYCLES }
        .map {
            ScanThreat(
                label = it.key,
                score = it.value.bestScore,
                source = "secondary",
                peakCount = it.value.peakCount,
                evidenceBitmap = it.value.evidence,
            )
        }

    fun reset() = map.clear()
}
