package com.sify.proctor360.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val SifyBlue = Color(0xFF0B3D91)

@Composable
fun ProctorTheme(content: @Composable () -> Unit) {
    val colors = if (isSystemInDarkTheme()) {
        darkColorScheme(primary = Color(0xFF8AB4F8))
    } else {
        lightColorScheme(primary = SifyBlue)
    }
    MaterialTheme(colorScheme = colors, content = content)
}
