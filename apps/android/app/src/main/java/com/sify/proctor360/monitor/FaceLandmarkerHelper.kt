package com.sify.proctor360.monitor

import android.content.Context
import android.graphics.Bitmap
import android.graphics.RectF
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker.FaceLandmarkerOptions
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarkerResult
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Wraps MediaPipe FaceLandmarker for per-frame face pose analysis.
 * Returns [FacePose] — the signals used by the angle check and face-check logic.
 *
 * MediaPipe model asset `face_landmarker.task` must be bundled in assets/.
 */
class FaceLandmarkerHelper(context: Context) : AutoCloseable {

    private val landmarker: FaceLandmarker

    init {
        val baseOptions = BaseOptions.builder()
            .setModelAssetPath("models/face_landmarker.task")
            .build()
        val opts = FaceLandmarkerOptions.builder()
            .setBaseOptions(baseOptions)
            .setRunningMode(RunningMode.IMAGE)
            .setNumFaces(1)
            .setOutputFaceBlendshapes(false)
            .setOutputFacialTransformationMatrixes(true)
            .build()
        landmarker = FaceLandmarker.createFromOptions(context, opts)
    }

    /**
     * Analyse a single bitmap. Returns null when no face is detected.
     * [rotationDegrees] from ImageProxy.imageInfo.rotationDegrees.
     */
    fun detect(bitmap: Bitmap): FacePose? {
        val mpImage = BitmapImageBuilder(bitmap).build()
        val result: FaceLandmarkerResult = landmarker.detect(mpImage)
        if (result.faceLandmarks().isEmpty()) return null

        val landmarks = result.faceLandmarks()[0]
        val matrix = result.facialTransformationMatrixes().orElse(null)?.firstOrNull()

        // Extract yaw from the 4×4 facial transformation matrix (column-major).
        // matrix[2] = R[0][2] = sin(yaw) for the standard Euler decomposition.
        val yaw = matrix?.let { m ->
            // Rotation matrix: [R00 R10 R20 R01 R11 R21 R02 R12 R22 ...]
            // Yaw = atan2(R10, R00) but we only need sign+magnitude approximation.
            // MediaPipe uses row-major 4×4: index = row*4+col
            // R[0][2] = m[2] ≈ sin(yaw)
            m[2].toDouble()
        }

        // eyeRatio: inter-eye span ÷ face-box width — matches the web's eyeRatio signal.
        // Left eye outer = landmark 33, right eye outer = landmark 263.
        val faceBox = landmarks.boundingBox()
        val eyeRatio = if (faceBox != null) {
            val leftEye = landmarks[33]
            val rightEye = landmarks[263]
            val eyeSpan = sqrt(
                ((rightEye.x() - leftEye.x()).toDouble().let { it * it } +
                    (rightEye.y() - leftEye.y()).toDouble().let { it * it })
            ).toFloat()
            val faceWidth = abs(faceBox.right - faceBox.left)
            if (faceWidth > 0f) eyeSpan / faceWidth else null
        } else null

        return FacePose(yaw = yaw, eyeRatio = eyeRatio)
    }

    override fun close() = landmarker.close()
}

data class FacePose(
    /** Approx sin(yaw) from the MediaPipe transformation matrix; null if unavailable. */
    val yaw: Double?,
    /** Inter-eye span ÷ face-box width; large when frontal, small in profile. */
    val eyeRatio: Float?,
)

// Extension — bounding box from NormalizedLandmark list (MediaPipe normalises to [0,1]).
private fun List<com.google.mediapipe.tasks.components.containers.NormalizedLandmark>.boundingBox(): RectF? {
    if (isEmpty()) return null
    var minX = Float.MAX_VALUE; var minY = Float.MAX_VALUE
    var maxX = Float.MIN_VALUE; var maxY = Float.MIN_VALUE
    forEach { lm ->
        if (lm.x() < minX) minX = lm.x()
        if (lm.y() < minY) minY = lm.y()
        if (lm.x() > maxX) maxX = lm.x()
        if (lm.y() > maxY) maxY = lm.y()
    }
    return RectF(minX, minY, maxX, maxY)
}
