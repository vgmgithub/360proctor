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
    onPaired: (sessionId: String, token: String) -> Unit,
    viewModel: PairingViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    var pairParams by remember { mutableStateOf<PairParams?>(null) }

    when {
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
            val sid = (state as PairingState.Paired).sessionId
            LaunchedEffect(sid) {
                onPaired(sid, pairParams!!.token)
            }
            StatusCard("Paired! Starting scan…")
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
                }) { Text("⟲ Scan a new QR code") }
            }
        }

        else -> StatusCard("Waiting…")
    }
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
