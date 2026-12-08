package com.sify.proctor360.webrtc

import android.content.Context
import org.webrtc.CapturerObserver
import org.webrtc.NV21Buffer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoFrame

/**
 * A VideoCapturer backed by frames pushed from outside (CameraX ImageAnalysis).
 * Avoids opening a second Camera2 session that conflicts with CameraX.
 */
class PushVideoCapturer : VideoCapturer {

    @Volatile private var observer: CapturerObserver? = null
    @Volatile private var running = false

    override fun initialize(
        surfaceTextureHelper: SurfaceTextureHelper?,
        context: Context,
        capturerObserver: CapturerObserver,
    ) {
        observer = capturerObserver
    }

    override fun startCapture(width: Int, height: Int, framerate: Int) { running = true }
    override fun stopCapture() { running = false }
    override fun changeCaptureFormat(width: Int, height: Int, framerate: Int) {}
    override fun dispose() { observer = null; running = false }
    override fun isScreencast(): Boolean = false

    fun pushNV21(nv21: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
        if (!running) return
        val obs = observer ?: return
        val buffer = NV21Buffer(nv21, width, height, null)
        val frame = VideoFrame(buffer, rotationDegrees, System.nanoTime())
        obs.onFrameCaptured(frame)
        frame.release()
    }
}
