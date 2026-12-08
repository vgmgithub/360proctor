package com.sify.proctor360.pairing

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel

@Composable
fun PairingScreen(
    onPaired: (sessionId: String, token: String, stage: String) -> Unit,
    viewModel: PairingViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    var pairParams by remember { mutableStateOf<PairParams?>(null) }
    var saved by remember { mutableStateOf(viewModel.savedSession()) }

    when {
        pairParams == null && saved != null -> {
            val s = saved!!
            Column(
                Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Unfinished exam session", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
                Text(
                    "This phone was in session ${s.sessionId.take(8)}… at the ${stageLabel(s.stage)} step. " +
                        "Resume to continue without rescanning the room.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(Modifier.height(24.dp))
                Button(onClick = {
                    pairParams = PairParams(s.sessionId, s.token)
                    viewModel.resume(s)
                }) { Text("🔁 Resume session") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = {
                    viewModel.discardSaved()
                    saved = null
                }) { Text("Scan a new QR code") }
            }
        }

        pairParams == null -> {
            // Show QR scanner until a valid code is scanned
            QrScanScreen { params ->
                pairParams = params
                viewModel.pair(params.sessionId, params.token)
            }
        }

        state is PairingState.Connecting -> {
            StatusCard("Connecting to server…")
        }

        state is PairingState.Paired -> {
            val p = state as PairingState.Paired
            LaunchedEffect(p.sessionId) {
                onPaired(p.sessionId, p.token, p.stage)
            }
            StatusCard(if (p.stage == "scan") "Paired! Starting scan…" else "Reconnected! Resuming…")
        }

        state is PairingState.Error -> {
            val msg = (state as PairingState.Error).message
            Column(
                Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Connection error", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
                Text(msg, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(24.dp))
                Button(onClick = {
                    viewModel.reset()
                    pairParams = null
                    saved = null
                }) { Text("Scan a new QR code") }
            }
        }

        state is PairingState.Terminated -> {
            Column(
                Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Session Terminated", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(24.dp))
                Button(onClick = {
                    viewModel.reset()
                    pairParams = null
                    saved = null
                }) { Text("⟲ Scan a new QR code") }
            }
        }

        else -> StatusCard("Waiting…")
    }
}

private fun stageLabel(stage: String) = when (stage) {
    SessionStore.STAGE_EXAM -> "exam"
    SessionStore.STAGE_FACE_CHECK -> "face check"
    else -> "room scan"
}

@Composable
private fun StatusCard(message: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator()
            Spacer(Modifier.height(16.dp))
            Text(message)
        }
    }
}
