package com.sify.proctor360.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.sify.proctor360.config.AppConfig
import com.sify.proctor360.shared.SocketEvents

/** Phase 0 shell: proves the build, DI and generated wire contract are wired up. */
@Composable
fun HomeScreen(config: AppConfig) {
    Scaffold { padding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(padding).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("Sify 360° Proctor", style = MaterialTheme.typography.headlineSmall)
            Text("Secondary device · ${config.appVersion}", style = MaterialTheme.typography.bodyMedium)
            Text("Server: ${config.serverUrl}", style = MaterialTheme.typography.bodySmall)
            Text(
                "Wire contract: ${SocketEvents.ALL.size} events (${SocketEvents.SESSION_JOIN} …)",
                style = MaterialTheme.typography.bodySmall,
            )
            Text(
                "Pairing arrives in Phase 1.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.outline,
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun HomeScreenPreview() {
    ProctorTheme {
        HomeScreen(AppConfig("https://example.test", "/socket.io/", "https://example.test/api", "preview"))
    }
}
