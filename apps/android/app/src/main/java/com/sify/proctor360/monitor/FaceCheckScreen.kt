package com.sify.proctor360.monitor

import android.Manifest
import android.graphics.Bitmap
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
import com.sify.proctor360.BuildConfig
import com.sify.proctor360.scan.toBitmap
import com.sify.proctor360.scan.toNV21
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

@OptIn(ExperimentalPermissionsApi::class, ExperimentalGetImage::class)
@Composable
fun FaceCheckScreen(
    sessionId: String,
    onProceed: () -> Unit,
    onTerminated: () -> Unit = {},
    onRescanRequested: () -> Unit = {},
    viewModel: FaceCheckViewModel = hiltViewModel(),
) {
    val cameraPermission = rememberPermissionState(Manifest.permission.CAMERA)
    val state by viewModel.state.collectAsState()
    val debugInfo by viewModel.debugInfo.collectAsState()

    LaunchedEffect(sessionId) {
        viewModel.sessionId = sessionId
        viewModel.startChecking()
    }

    LaunchedEffect(state) {
        when (state) {
            is FaceCheckState.Proceed          -> onProceed()
            is FaceCheckState.Terminated       -> onTerminated()
            is FaceCheckState.RescanRequested  -> onRescanRequested()
            else -> {}
        }
    }

    if (!cameraPermission.status.isGranted) {
        LaunchedEffect(Unit) { cameraPermission.launchPermissionRequest() }
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text("Camera permission required for face check.")
        }
        return
    }

    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    val latestBitmap = remember { AtomicReference<Bitmap?>(null) }

    LaunchedEffect(Unit) {
        viewModel.setFrameProvider { latestBitmap.get() }
    }

    Box(Modifier.fillMaxSize()) {
        // Front camera preview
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
                            // Push front-camera NV21 to WebRTC so the website sees the student's face
                            val nv21 = img.toNV21()
                            viewModel.feedNV21(nv21, img.width, img.height, rot)
                            latestBitmap.set(img.toBitmap(rot))
                        }
                        proxy.close()
                    }
                    provider.unbindAll()
                    provider.bindToLifecycle(
                        lifecycleOwner,
                        CameraSelector.DEFAULT_FRONT_CAMERA,
                        preview, analysis,
                    )
                }, ContextCompat.getMainExecutor(ctx))
                pv
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Status overlay — bottom card
        when (val s = state) {
            is FaceCheckState.Checking        -> CheckingOverlay(s, Modifier.align(Alignment.BottomCenter))
            is FaceCheckState.Ready           -> ReadyOverlay(s, Modifier.align(Alignment.BottomCenter)) { viewModel.proceed() }
            is FaceCheckState.Proceed         -> {} // navigating away
            is FaceCheckState.Terminated      -> {} // navigating away via LaunchedEffect
            is FaceCheckState.RescanRequested -> RescanOverlay(Modifier.align(Alignment.BottomCenter))
        }

        // Debug overlay — only in debug builds, top-left corner
        if (BuildConfig.DEBUG && debugInfo.isNotEmpty()) {
            Text(
                text = debugInfo,
                color = Color(0xFF00FF00),
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .background(Color.Black.copy(alpha = 0.55f))
                    .padding(6.dp),
            )
        }
    }
}

@Composable
private fun RescanOverlay(modifier: Modifier) {
    Column(
        modifier
            .fillMaxWidth()
            .background(Color(0xFF5C4033).copy(alpha = 0.90f))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("⚠ Re-scan Requested", color = Color.White, style = MaterialTheme.typography.titleMedium)
        Text(
            "The examiner found issues with the room scan. Returning to 360° scan…",
            color = Color.White.copy(alpha = 0.85f),
            style = MaterialTheme.typography.bodySmall,
        )
        CircularProgressIndicator(color = Color.White, modifier = Modifier.size(24.dp))
    }
}

@Composable
private fun CheckingOverlay(s: FaceCheckState.Checking, modifier: Modifier) {
    Column(
        modifier
            .fillMaxWidth()
            .background(Color.Black.copy(alpha = 0.72f))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("Face Check", color = Color.White, style = MaterialTheme.typography.titleMedium)

        // Person streak
        val personDone = s.personStreak >= MonitorConstants.FACE_STREAK_REQ
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (personDone) "✅" else "👤", style = MaterialTheme.typography.bodyLarge)
            Text(
                if (personDone) "Face detected"
                else "Looking for your face… (${s.personStreak}/${MonitorConstants.FACE_STREAK_REQ})",
                color = Color.White,
            )
        }

        // Camera angle
        val angleText = when (s.angleVerdict) {
            AngleVerdict.DIFFERENT_ANGLE ->
                if (s.angleVerified) "✅ Camera angle verified" else "⚠ Angle unverified — confirm 30–45° to the side"
            AngleVerdict.SAME_ANGLE -> {
                val remaining = ((MonitorConstants.ANGLE_SAME_TIMEOUT_MS / 1000) - s.sameAngeSecs).coerceAtLeast(0)
                "📐 Phone appears at the same angle as the laptop — move it to the side. (Continuing in ${remaining}s)"
            }
            AngleVerdict.UNKNOWN -> "📐 Checking camera angle…"
        }
        Text(angleText, color = Color.White.copy(alpha = 0.90f), style = MaterialTheme.typography.bodySmall)

        if (!personDone) {
            Spacer(Modifier.height(4.dp))
            Text("Sit in front of your laptop camera.", color = Color.White.copy(0.70f), style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun ReadyOverlay(s: FaceCheckState.Ready, modifier: Modifier, onProceed: () -> Unit) {
    Column(
        modifier
            .fillMaxWidth()
            .background(Color.Black.copy(alpha = 0.72f))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("✅ Face check passed!", color = Color.White, style = MaterialTheme.typography.titleMedium)
        if (s.angleVerified) {
            Text("Camera angle verified — phone correctly positioned.", color = Color.White, style = MaterialTheme.typography.bodySmall)
        } else {
            Text(
                "⚠ Angle unverified — please visually confirm phone is 30–45° to the side.",
                color = Color(0xFFFFD54F),
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Button(onClick = onProceed, modifier = Modifier.fillMaxWidth()) {
            Text("Take Exam →")
        }
    }
}
