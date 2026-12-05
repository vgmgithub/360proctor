package com.sify.proctor360

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.sify.proctor360.config.AppConfig
import com.sify.proctor360.ui.HomeScreen
import com.sify.proctor360.ui.ProctorTheme
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

/**
 * Single-activity host. Phase 0 shows a shell screen only; navigation between
 * pairing → scan → face check → monitoring is added in Phases 1–3 (plan.md).
 */
@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    @Inject lateinit var config: AppConfig

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            ProctorTheme {
                HomeScreen(config = config)
            }
        }
    }
}
