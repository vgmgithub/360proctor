package com.sify.proctor360

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.sify.proctor360.lockdown.LockdownManager
import com.sify.proctor360.ui.ProctorNavGraph
import com.sify.proctor360.ui.ProctorTheme
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    @Inject lateinit var lockdownManager: LockdownManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Keep screen on — the proctoring session must never go dark mid-exam.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        enableEdgeToEdge()
        setContent {
            ProctorTheme {
                ProctorNavGraph()
            }
        }
    }

    override fun onStart() {
        super.onStart()
        // Provide the Activity reference so LockdownManager can call startLockTask / stopLockTask
        lockdownManager.attachActivity(this)
    }

    override fun onStop() {
        super.onStop()
        lockdownManager.detachActivity()
    }
}
