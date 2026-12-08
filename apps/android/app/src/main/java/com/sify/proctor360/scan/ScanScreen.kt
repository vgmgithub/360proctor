package com.sify.proctor360.scan

import android.Manifest
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.YuvImage
import android.media.Image
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import com.google.accompanist.permissions.ExperimentalPermissionsApi
import com.google.accompanist.permissions.isGranted
import com.google.accompanist.permissions.rememberPermissionState
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.objects.ObjectDetection
import com.google.mlkit.vision.objects.ObjectDetector
import com.google.mlkit.vision.objects.defaults.ObjectDetectorOptions
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

@OptIn(ExperimentalPermissionsApi::class, ExperimentalGetImage::class)
@Composable
fun ScanScreen(
    sessionId: String,
    autoStart: Boolean = false,
    onScanPassed: () -> Unit,
    onTerminated: () -> Unit = {},
    viewModel: ScanViewModel = hiltViewModel(),
) {
    val cameraPermission = rememberPermissionState(Manifest.permission.CAMERA)
    val state by viewModel.state.collectAsState()
    val tooDark by viewModel.tooDark.collectAsState()

    LaunchedEffect(sessionId) {
        viewModel.sessionId = sessionId
        viewModel.listenForScanRequest()
        // When navigated here from face-check due to a proctor re-scan request,
        // skip the "Waiting" state and go straight to ReadyToScan.
        if (autoStart) viewModel.retryFromError()
    }

    LaunchedEffect(Unit) {
        if (!cameraPermission.status.isGranted) cameraPermission.launchPermissionRequest()
    }

    LaunchedEffect(state) {
        when (state) {
            is ScanUiState.Passed     -> onScanPassed()
            is ScanUiState.Terminated -> onTerminated()
            else -> {}
        }
    }

    if (!cameraPermission.status.isGranted) {
        PermissionDeniedContent { cameraPermission.launchPermissionRequest() }
        return
    }

    // Object detector (ML Kit default COCO model, stream mode)
    val detector = remember {
        val options = ObjectDetectorOptions.Builder()
            .setDetectorMode(ObjectDetectorOptions.STREAM_MODE)
            .enableMultipleObjects()
            .enableClassification()
            .build()
        ObjectDetection.getClient(options)
    }

    // The latest frame + objects, shared between analysis thread and UI
    val latestResult = remember { AtomicReference<Pair<List<DetectedObject>, Bitmap>?>(null) }

    // Provide analysis access to the ViewModel
    LaunchedEffect(Unit) {
        viewModel.setAnalysisProvider { callback ->
            latestResult.get()?.let { (objects, bmp) -> callback(objects, bmp) }
        }
    }

    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }

    Box(Modifier.fillMaxSize()) {
        // Camera preview (rear camera for room scan)
        AndroidView(
            factory = { ctx ->
                val previewView = PreviewView(ctx)
                val future = ProcessCameraProvider.getInstance(ctx)
                future.addListener({
                    val provider = future.get()
                    val preview = Preview.Builder().build().also {
                        it.setSurfaceProvider(previewView.surfaceProvider)
                    }
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()

                    analysis.setAnalyzer(analysisExecutor) { proxy ->
                        val mediaImage = proxy.image
                        if (mediaImage != null) {
                            val rot = proxy.imageInfo.rotationDegrees
                            // Push NV21 to WebRTC (Phase 1 camera sharing — avoids Camera2 conflict)
                            val nv21 = mediaImage.toNV21()
                            viewModel.feedNV21(nv21, mediaImage.width, mediaImage.height, rot)

                            val bmp = mediaImage.toBitmap(rot)
                            val inputImage = InputImage.fromMediaImage(mediaImage, rot)
                            detector.process(inputImage)
                                .addOnSuccessListener { objects ->
                                    val detected = objects.flatMap { obj ->
                                        obj.labels.map { label ->
                                            DetectedObject(
                                                label = label.text.lowercase(),
                                                score = label.confidence,
                                                box = obj.boundingBox.toRectF(),
                                            )
                                        }
                                    }
                                    latestResult.set(Pair(detected, bmp))
                                }
                                .addOnCompleteListener { proxy.close() }
                        } else {
                            proxy.close()
                        }
                    }

                    provider.unbindAll()
                    provider.bindToLifecycle(
                        lifecycleOwner,
                        CameraSelector.DEFAULT_BACK_CAMERA,
                        preview,
                        analysis,
                    )
                }, ContextCompat.getMainExecutor(ctx))
                previewView
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Overlay UI based on scan state
        when (val s = state) {
            is ScanUiState.Waiting -> ScanOverlay(
                headline = "Waiting for exam to begin…",
                body = "The examiner will start the room scan.",
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.ReadyToScan -> ScanOverlay(
                headline = "Ready for 360° Room Scan",
                body = "Slowly rotate your phone to show the entire room. Keep rotating until the timer completes.",
                action = { Button(onClick = { viewModel.startScan() }) { Text("Start Room Scan") } },
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.Scanning -> ScanOverlay(
                headline = "Scanning… ${s.elapsed}/${s.total}s",
                body = "Keep rotating slowly. Show all corners of the room.",
                progress = s.elapsed / s.total.toFloat(),
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.Uploading -> ScanOverlay(
                headline = "Analysing scan…",
                body = "On-device AI is processing the room scan.",
                showSpinner = true,
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.AiCheck -> ScanOverlay(
                headline = "AI Check in progress…",
                body = "The server is verifying your room scan. Please wait.",
                showSpinner = true,
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.Issues -> IssuesContent(s.issues) { viewModel.retryScan() }

            is ScanUiState.Passed -> ScanOverlay(
                headline = "✅ Room scan passed!",
                body = "Switching to face check…",
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.Error -> ScanOverlay(
                headline = "⚠ Scan incomplete",
                body = s.message,
                action = { Button(onClick = { viewModel.retryFromError() }) { Text("Retry Scan") } },
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            is ScanUiState.Terminated -> ScanOverlay(
                headline = "Session ended",
                body = "The exam session was closed by the examiner.",
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }

        // Low light: ask the candidate to move somewhere well lit.
        if (tooDark) {
            Box(
                Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(12.dp)
                    .fillMaxWidth()
                    .background(Color(0xFFF57C00), androidx.compose.foundation.shape.RoundedCornerShape(8.dp))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                Text(
                    "💡 The room is too dark — please sit in a well-lit place or turn on a light before scanning.",
                    color = Color.White,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

@Composable
private fun ScanOverlay(
    headline: String,
    body: String,
    progress: Float? = null,
    showSpinner: Boolean = false,
    action: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier
            .fillMaxWidth()
            .background(Color.Black.copy(alpha = 0.70f))
            .padding(24.dp),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(headline, color = Color.White, style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
            Text(body, color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.bodyMedium)
            if (progress != null) {
                Spacer(Modifier.height(12.dp))
                LinearProgressIndicator(progress = progress, modifier = Modifier.fillMaxWidth())
            }
            if (showSpinner) {
                Spacer(Modifier.height(12.dp))
                CircularProgressIndicator(color = Color.White)
            }
            if (action != null) {
                Spacer(Modifier.height(16.dp))
                action()
            }
        }
    }
}

@Composable
private fun IssuesContent(issues: List<ScanIssueUi>, onRetry: () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.errorContainer)
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("⚠ Scan Issues Found", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(16.dp))
        issues.forEach { issue ->
            Card(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                Column(Modifier.padding(12.dp)) {
                    Text(issue.label, style = MaterialTheme.typography.bodyMedium)
                    Text(
                        "Confidence: ${(issue.confidence * 100).toInt()}% · ${issue.source}",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        Spacer(Modifier.height(24.dp))
        Text("Remove any prohibited items and retry the scan.", style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(16.dp))
        Button(onClick = onRetry) { Text("Retry Scan") }
    }
}

@Composable
private fun PermissionDeniedContent(onRequest: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Camera permission is required for the room scan.")
        Spacer(Modifier.height(16.dp))
        Button(onClick = onRequest) { Text("Grant permission") }
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

@ExperimentalGetImage
internal fun Image.toBitmap(rotationDegrees: Int): Bitmap {
    val yBuffer = planes[0].buffer
    val uBuffer = planes[1].buffer
    val vBuffer = planes[2].buffer
    val ySize = yBuffer.remaining()
    val uSize = uBuffer.remaining()
    val vSize = vBuffer.remaining()
    val nv21 = ByteArray(ySize + uSize + vSize)
    yBuffer.get(nv21, 0, ySize)
    vBuffer.get(nv21, ySize, vSize)
    uBuffer.get(nv21, ySize + vSize, uSize)
    val yuvImage = YuvImage(nv21, ImageFormat.NV21, width, height, null)
    val out = ByteArrayOutputStream()
    yuvImage.compressToJpeg(Rect(0, 0, width, height), 80, out)
    val raw = BitmapFactory.decodeByteArray(out.toByteArray(), 0, out.size())
    return if (rotationDegrees == 0) raw else {
        val m = Matrix().apply { postRotate(rotationDegrees.toFloat()) }
        Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true)
    }
}

private fun Rect.toRectF() = RectF(left.toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat())

/**
 * Extract NV21 bytes from a YUV_420_888 Image.
 * Uses duplicate() so the original buffer positions are not advanced —
 * ML Kit can then read the same planes without getting wrong offsets.
 */
@ExperimentalGetImage
internal fun android.media.Image.toNV21(): ByteArray {
    // duplicate() creates independent views with their own position/limit
    val yBuffer = planes[0].buffer.duplicate()
    val uBuffer = planes[1].buffer.duplicate()
    val vBuffer = planes[2].buffer.duplicate()
    val ySize = yBuffer.remaining()
    val uSize = uBuffer.remaining()
    val vSize = vBuffer.remaining()
    val nv21 = ByteArray(ySize + uSize + vSize)
    yBuffer.get(nv21, 0, ySize)
    vBuffer.get(nv21, ySize, vSize)
    uBuffer.get(nv21, ySize + vSize, uSize)
    return nv21
}
