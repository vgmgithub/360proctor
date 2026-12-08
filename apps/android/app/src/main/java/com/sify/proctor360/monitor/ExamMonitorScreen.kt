package com.sify.proctor360.monitor

import android.Manifest
import android.graphics.Bitmap
import android.graphics.RectF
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
import com.google.mlkit.vision.objects.defaults.ObjectDetectorOptions
import com.sify.proctor360.scan.toBitmap
import com.sify.proctor360.scan.toNV21
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

@OptIn(ExperimentalPermissionsApi::class, ExperimentalGetImage::class)
@Composable
fun ExamMonitorScreen(
    sessionId: String,
    onTerminated: (reason: String?) -> Unit,
    viewModel: ExamMonitorViewModel = hiltViewModel(),
) {
    val cameraPermission = rememberPermissionState(Manifest.permission.CAMERA)
    val uiState by viewModel.state.collectAsState()

    LaunchedEffect(sessionId) {
        viewModel.sessionId = sessionId
        viewModel.listenForExamEvents()
        viewModel.startMonitoring()
    }

    LaunchedEffect(uiState) { viewModel.onAlertsMaybeChanged(uiState) }

    LaunchedEffect(uiState.terminated) {
        if (uiState.terminated) onTerminated(uiState.terminationReason)
    }

    DisposableEffect(Unit) {
        onDispose { viewModel.stopMonitoring() }
    }

    if (!cameraPermission.status.isGranted) {
        LaunchedEffect(Unit) { cameraPermission.launchPermissionRequest() }
    }

    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    val latestBitmap = remember { AtomicReference<Bitmap?>(null) }

    // ML Kit object detector for multi-person + phone/laptop detection
    val detector = remember {
        ObjectDetection.getClient(
            ObjectDetectorOptions.Builder()
                .setDetectorMode(ObjectDetectorOptions.STREAM_MODE)
                .enableMultipleObjects()
                .enableClassification()
                .build()
        )
    }

    LaunchedEffect(Unit) {
        viewModel.setFrameProvider { latestBitmap.get() }
    }

    Box(Modifier.fillMaxSize()) {
        AndroidView(
            factory = { ctx ->
                val pv = PreviewView(ctx)
                val future = ProcessCameraProvider.getInstance(ctx)
                future.addListener({
                    val provider = future.get()
                    val preview = Preview.Builder().build().also { it.setSurfaceProvider(pv.surfaceProvider) }
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                    analysis.setAnalyzer(executor) { proxy ->
                        val img = proxy.image
                        if (img != null) {
                            val rot = proxy.imageInfo.rotationDegrees
                            // Push front-camera NV21 to WebRTC (proctor sees student's face)
                            viewModel.feedNV21(img.toNV21(), img.width, img.height, rot)
                            val bmp = img.toBitmap(rot)
                            latestBitmap.set(bmp)
                            // Object detection for multi-person + device signals
                            val mpImage = InputImage.fromMediaImage(img, rot)
                            detector.process(mpImage)
                                .addOnSuccessListener { objects ->
                                    val parsed = objects.flatMap { obj ->
                                        obj.labels.map { label ->
                                            label.text.lowercase() to
                                                (label.confidence to obj.boundingBox.let { r ->
                                                    RectF(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), r.bottom.toFloat())
                                                })
                                        }
                                    }
                                    viewModel.onObjectsDetected(parsed)
                                }
                                .addOnCompleteListener { proxy.close() }
                        } else {
                            proxy.close()
                        }
                    }
                    provider.unbindAll()
                    provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysis)
                }, ContextCompat.getMainExecutor(ctx))
                pv
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Status bar: "Exam monitoring active"
        Box(
            Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .background(Color(0xCC000000))
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Text(
                "🔴 Exam monitoring active",
                color = Color.White,
                style = MaterialTheme.typography.labelMedium,
            )
        }

        // Alert banners — stacked below the top bar
        Column(
            Modifier
                .align(Alignment.TopCenter)
                .padding(top = 48.dp)
                .fillMaxWidth(),
        ) {
            if (uiState.showFacingPhoneBanner) {
                AlertBanner("📱 Don't look at the secondary device — watch the primary screen and take the exam", Color(0xFFF57C00))
            }
            if (uiState.lowBattery) {
                AlertBanner("🔋 Battery ${uiState.batteryPct}% — plug in the charger", Color(0xFFFFA000))
            }
            if (uiState.network == "weak") {
                AlertBanner("📶 Weak network — move closer to Wi-Fi", Color(0xFFFFA000))
            } else if (uiState.network == "offline") {
                AlertBanner("📶 No network — reconnecting…", Color(0xFFD32F2F))
            }
            if (uiState.showPhoneMovedBanner) {
                AlertBanner("📳 Phone moved — violation recorded. Keep the phone still.", Color(0xFFD32F2F))
            }
            if (uiState.roomPaused) {
                AlertBanner("⚠ Camera feed paused — stay in front of the camera", Color(0xFFFFA000))
            }
            if (uiState.showNoFaceBanner) {
                AlertBanner("⚠ Face not visible — make sure your face is visible to this camera", Color(0xFFD32F2F))
            }
            if (uiState.showMultiFaceBanner) {
                AlertBanner("⚠ Multiple people detected — only the candidate should be in the room", Color(0xFFD32F2F))
            }
            if (uiState.showPhoneBanner) {
                AlertBanner("⚠ Mobile phone detected — remove any extra phone from the room", Color(0xFFD32F2F))
            }
            if (uiState.showLaptopBanner) {
                AlertBanner("⚠ Extra screen detected — only the exam computer is allowed", Color(0xFFD32F2F))
            }
            if (uiState.lookingAway) {
                AlertBanner(
                    "👀 Face the laptop — ${uiState.lookingAwayDirection?.let { "looking $it" } ?: "looking away"}",
                    Color(0xFF0288D1),
                )
            }
            if (uiState.angleWarn) {
                AlertBanner("📐 Camera angle changed — reposition the phone", Color(0xFFFFA000))
            }
            if (uiState.showCallBanner) {
                AlertBanner("📞 Incoming call detected — calls are not permitted during the exam", Color(0xFFD32F2F))
            }
            if (uiState.showPinExitBanner) {
                AlertBanner("🔓 Screen pinning exited — the proctor has been notified", Color(0xFFD32F2F))
            }
            if (uiState.showBgBanner) {
                AlertBanner("⚠ App moved to background — return to the exam app immediately", Color(0xFFE65100))
            }
        }

        // Room scan passed badge (bottom)
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Color(0x99000000))
                .padding(12.dp),
        ) {
            Text(
                "✅ Room scan passed · Front camera active",
                color = Color.White,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.align(Alignment.Center),
            )
        }
    }
}

@Composable
private fun AlertBanner(text: String, bgColor: Color) {
    Box(
        Modifier
            .fillMaxWidth()
            .background(bgColor)
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Text(text, color = Color.White, style = MaterialTheme.typography.bodyMedium)
    }
}
