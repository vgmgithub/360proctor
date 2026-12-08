package com.sify.proctor360.ui

import androidx.lifecycle.ViewModel
import com.sify.proctor360.pairing.SocketManager
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.StateFlow
import javax.inject.Inject

@HiltViewModel
class ConnectionViewModel @Inject constructor(
    private val socketManager: SocketManager,
) : ViewModel() {
    val connected: StateFlow<Boolean> = socketManager.connected
    val sessionId: String get() = socketManager.currentSessionId
}
