package com.sify.proctor360.ui

import androidx.lifecycle.ViewModel
import com.sify.proctor360.pairing.SessionStore
import com.sify.proctor360.pairing.SocketManager
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.StateFlow
import javax.inject.Inject

@HiltViewModel
class ConnectionViewModel @Inject constructor(
    private val socketManager: SocketManager,
    private val sessionStore: SessionStore,
) : ViewModel() {
    val connected: StateFlow<Boolean> = socketManager.connected
    val sessionId: String get() = socketManager.currentSessionId

    /** Remember how far the candidate got, so a reopened app resumes there. */
    fun saveStage(stage: String) = sessionStore.saveStage(stage)
    fun clearSession() = sessionStore.clear()
}
