package com.sify.proctor360.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.sify.proctor360.R

/**
 * Foreground service with foregroundServiceType="camera".
 * Keeps the camera + socket alive when the screen is off or the user switches apps.
 * Phases 2–3 logic (camera acquisition, socket) moves into this service; for Phase 1
 * it just establishes the notification channel and foreground state so the OS won't
 * kill the process during the exam.
 */
class ExamForegroundService : Service() {

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, buildNotification())
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        super.onDestroy()
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    private fun buildNotification(): Notification {
        ensureChannel()
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("360° Proctoring Active")
            .setContentText("Exam monitoring is running")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Exam Proctoring",
                NotificationManager.IMPORTANCE_LOW,
            ).apply { description = "Keeps the proctoring session alive" }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    companion object {
        const val CHANNEL_ID = "proctor360_exam"
        const val NOTIFICATION_ID = 1
    }
}
