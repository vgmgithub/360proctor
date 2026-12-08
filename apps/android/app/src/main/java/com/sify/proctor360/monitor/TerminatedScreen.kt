package com.sify.proctor360.monitor

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
fun TerminatedScreen(reason: String?, onRestart: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Session Terminated", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(8.dp))
        if (!reason.isNullOrBlank()) {
            Text(reason, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(16.dp))
        }
        Text(
            "Your exam session has ended. Contact the examiner if you believe this was an error.",
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(32.dp))
        Button(onClick = onRestart) { Text("⟲ Scan a new QR code") }
    }
}
