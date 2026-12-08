package com.sify.proctor360.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.sify.proctor360.monitor.ExamMonitorScreen
import com.sify.proctor360.monitor.FaceCheckScreen
import com.sify.proctor360.monitor.TerminatedScreen
import com.sify.proctor360.pairing.PairingScreen
import com.sify.proctor360.pairing.PairingViewModel
import com.sify.proctor360.pairing.SessionStore
import com.sify.proctor360.pairing.SocketManager
import com.sify.proctor360.scan.ScanScreen
import com.sify.proctor360.service.ExamForegroundService
import javax.inject.Inject

private object Route {
    const val PAIRING      = "pairing"
    const val SCAN         = "scan/{sessionId}?autoStart={autoStart}"
    const val FACE_CHECK   = "face_check/{sessionId}"
    const val EXAM         = "exam/{sessionId}"
    const val TERMINATED   = "terminated?reason={reason}"

    fun scan(sid: String, autoStart: Boolean = false) = "scan/$sid?autoStart=$autoStart"
    fun faceCheck(sid: String) = "face_check/$sid"
    fun exam(sid: String)      = "exam/$sid"
    fun terminated(reason: String?) = "terminated?reason=${reason ?: ""}"
}

@Composable
fun ProctorNavGraph() {
    val navController = rememberNavController()
    val context = LocalContext.current

    // Token kept here so it can be passed through the face-check → exam transition.
    var sessionToken by remember { mutableStateOf("") }

    // Global disconnect overlay — shown on any screen when socket drops
    val connVm: ConnectionViewModel = hiltViewModel()
    val connected by connVm.connected.collectAsState()
    // Only show overlay once we have been paired (sessionId is known)
    val showDisconnectOverlay = !connected && connVm.sessionId.isNotEmpty()

    Box(Modifier.fillMaxSize()) {
        NavHost(navController = navController, startDestination = Route.PAIRING) {

        // ── 1. Pairing ────────────────────────────────────────────────────────
        composable(Route.PAIRING) {
            PairingScreen(
                onPaired = { sessionId, token, stage ->
                    sessionToken = token
                    context.startForegroundService(
                        Intent(context, ExamForegroundService::class.java)
                    )
                    val dest = when (stage) {
                        SessionStore.STAGE_EXAM -> Route.exam(sessionId)
                        SessionStore.STAGE_FACE_CHECK -> Route.faceCheck(sessionId)
                        else -> Route.scan(sessionId)
                    }
                    navController.navigate(dest) {
                        popUpTo(Route.PAIRING) { inclusive = true }
                    }
                }
            )
        }

        // ── 2. 360° Room scan ─────────────────────────────────────────────────
        composable(Route.SCAN) { back ->
            val sid = back.arguments?.getString("sessionId") ?: ""
            val autoStart = back.arguments?.getString("autoStart")?.toBooleanStrictOrNull() ?: false
            ScanScreen(
                sessionId = sid,
                autoStart = autoStart,
                onScanPassed = {
                    navController.navigate(Route.faceCheck(sid)) {
                        popUpTo(Route.scan(sid)) { inclusive = true }
                    }
                },
                onTerminated = {
                    navController.navigate(Route.terminated(null)) {
                        popUpTo(0) { inclusive = true }
                    }
                },
            )
        }

        // ── 3a. Face check ────────────────────────────────────────────────────
        composable(Route.FACE_CHECK) { back ->
            val sid = back.arguments?.getString("sessionId") ?: ""
            LaunchedEffect(Unit) { connVm.saveStage(SessionStore.STAGE_FACE_CHECK) }
            FaceCheckScreen(
                sessionId = sid,
                onProceed = {
                    navController.navigate(Route.exam(sid)) {
                        popUpTo(Route.faceCheck(sid)) { inclusive = true }
                    }
                },
                onTerminated = {
                    navController.navigate(Route.terminated(null)) {
                        popUpTo(0) { inclusive = true }
                    }
                },
                onRescanRequested = {
                    // Proctor asked for a re-scan from the AI check on the primary dashboard.
                    // Navigate to a fresh ScanScreen and auto-start immediately without
                    // waiting for another SESSION_SCAN_REQUEST (we already got one here).
                    navController.navigate(Route.scan(sid, autoStart = true)) {
                        popUpTo(Route.faceCheck(sid)) { inclusive = true }
                    }
                },
            )
        }

        // ── 3b. Exam monitoring ───────────────────────────────────────────────
        composable(Route.EXAM) { back ->
            val sid = back.arguments?.getString("sessionId") ?: ""
            LaunchedEffect(Unit) { connVm.saveStage(SessionStore.STAGE_EXAM) }
            ExamMonitorScreen(
                sessionId = sid,
                onTerminated = { reason ->
                    navController.navigate(Route.terminated(reason?.let { android.net.Uri.encode(it) })) {
                        popUpTo(0) { inclusive = true }
                    }
                }
            )
        }

        // ── Terminated ────────────────────────────────────────────────────────
        composable(Route.TERMINATED) { back ->
            val reason = back.arguments?.getString("reason")?.takeIf { it.isNotBlank() }
            LaunchedEffect(Unit) { connVm.clearSession() }
            TerminatedScreen(reason = reason) {
                // Stop foreground service and go back to pairing
                context.stopService(Intent(context, ExamForegroundService::class.java))
                navController.navigate(Route.PAIRING) {
                    popUpTo(0) { inclusive = true }
                }
            }
        }
        } // end NavHost

        // ── Disconnect overlay ────────────────────────────────────────────────
        if (showDisconnectOverlay) {
            DisconnectOverlay(sessionId = connVm.sessionId)
        }

        Text(
            "v${com.sify.proctor360.BuildConfig.VERSION_NAME} (${com.sify.proctor360.BuildConfig.VERSION_CODE})",
            color = Color.White.copy(alpha = 0.6f),
            style = MaterialTheme.typography.labelSmall,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .navigationBarsPadding()
                .padding(4.dp)
                .background(Color.Black.copy(alpha = 0.4f))
                .padding(horizontal = 4.dp, vertical = 1.dp),
        )
    } // end Box
}

@Composable
private fun DisconnectOverlay(sessionId: String) {
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.80f)),
        contentAlignment = Alignment.Center,
    ) {
        Card(
            Modifier
                .fillMaxWidth(0.85f)
                .padding(16.dp),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF1E1E1E)),
        ) {
            Column(
                Modifier.padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text("📡 Connection Lost", color = Color.White, style = MaterialTheme.typography.titleMedium)
                CircularProgressIndicator(color = Color(0xFF4CAF50), modifier = Modifier.size(36.dp))
                Text(
                    "Reconnecting to the exam server…\nDo not close the app.",
                    color = Color.White.copy(alpha = 0.85f),
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (sessionId.isNotEmpty()) {
                    HorizontalDivider(color = Color.White.copy(alpha = 0.2f))
                    Text("Session ID", color = Color.White.copy(alpha = 0.6f), style = MaterialTheme.typography.labelSmall)
                    Text(
                        sessionId,
                        color = Color(0xFF80DEEA),
                        style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                    )
                    Text(
                        "If the app closes, reopen it and tap “Resume session” — no rescan needed.",
                        color = Color.White.copy(alpha = 0.55f),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
    }
}
