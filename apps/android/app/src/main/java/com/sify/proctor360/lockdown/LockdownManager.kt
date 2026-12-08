package com.sify.proctor360.lockdown

import android.app.Activity
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.hilt.android.qualifiers.ApplicationContext
import java.lang.ref.WeakReference
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Phase 4 — Lockdown.
 * Detects the four escape routes and fires flag strings via [flagEmitter]:
 *   app_backgrounded, pin_exited, call_received, call_answered, screen_off_attempt.
 *
 * Screen-pinning (startLockTask / stopLockTask) is called from NavGraph because
 * it needs an Activity reference; this class owns everything else.
 */
@Singleton
class LockdownManager @Inject constructor(
    @ApplicationContext private val context: Context,
) : DefaultLifecycleObserver {

    /** Set by ExamMonitorViewModel before startListening(). Receives flag type strings. */
    var flagEmitter: ((String) -> Unit)? = null

    private var activityRef: WeakReference<Activity?> = WeakReference(null)
    private var examActive = false

    // ── Activity lifecycle (called from MainActivity.onStart/onStop) ──────────

    fun attachActivity(activity: Activity) { activityRef = WeakReference(activity) }
    fun detachActivity() { activityRef = WeakReference(null) }

    // ── Screen pinning ────────────────────────────────────────────────────────

    fun startPinning() { runCatching { activityRef.get()?.startLockTask() }.onFailure { Log.w(TAG, "startLockTask failed", it) } }
    fun stopPinning()  { runCatching { activityRef.get()?.stopLockTask()  }.onFailure { Log.w(TAG, "stopLockTask failed",  it) } }
    private var screenOffReceiver: BroadcastReceiver? = null
    private var telephonyCallback: Any? = null
    private var lastCallState = TelephonyManager.CALL_STATE_IDLE

    // ── Lifecycle (ProcessLifecycleOwner detects app → background) ────────────

    override fun onStop(owner: LifecycleOwner) {
        if (examActive) emit("app_backgrounded")
    }

    // ── Public API ────────────────────────────────────────────────────────────

    fun startListening() {
        examActive = true
        registerScreenOff()
        startCallDetection()
        ProcessLifecycleOwner.get().lifecycle.addObserver(this)
    }

    fun stopListening() {
        examActive = false
        unregisterScreenOff()
        stopCallDetection()
        ProcessLifecycleOwner.get().lifecycle.removeObserver(this)
    }

    /** Call from the monitoring loop (once per tick) to detect pin-exit. */
    fun checkPinExited() {
        if (!examActive) return
        val am = context.getSystemService(ActivityManager::class.java) ?: return
        if (am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) {
            emit("pin_exited")
        }
    }

    // ── Screen-off ────────────────────────────────────────────────────────────

    private fun registerScreenOff() {
        screenOffReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context, intent: Intent) {
                if (intent.action == Intent.ACTION_SCREEN_OFF) emit("screen_off_attempt")
            }
        }
        ContextCompat.registerReceiver(
            context,
            screenOffReceiver!!,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    private fun unregisterScreenOff() {
        screenOffReceiver?.let { runCatching { context.unregisterReceiver(it) } }
        screenOffReceiver = null
    }

    // ── Call state ────────────────────────────────────────────────────────────

    @Suppress("DEPRECATION")
    private fun startCallDetection() {
        runCatching {
            val tm = context.getSystemService(TelephonyManager::class.java) ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                    override fun onCallStateChanged(state: Int) { handleCallState(state) }
                }
                tm.registerTelephonyCallback(context.mainExecutor, cb)
                telephonyCallback = cb
            } else {
                val listener = object : PhoneStateListener() {
                    override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                        handleCallState(state)
                    }
                }
                tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
                telephonyCallback = listener
            }
        }.onFailure { Log.w(TAG, "call detection unavailable (permission denied?)", it) }
    }

    @Suppress("DEPRECATION")
    private fun stopCallDetection() {
        val tm = context.getSystemService(TelephonyManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (telephonyCallback as? TelephonyCallback)?.let { tm.unregisterTelephonyCallback(it) }
        } else {
            (telephonyCallback as? PhoneStateListener)?.let {
                tm.listen(it, PhoneStateListener.LISTEN_NONE)
            }
        }
        telephonyCallback = null
        lastCallState = TelephonyManager.CALL_STATE_IDLE
    }

    private fun handleCallState(state: Int) {
        if (!examActive) { lastCallState = state; return }
        when (state) {
            TelephonyManager.CALL_STATE_RINGING ->
                if (lastCallState == TelephonyManager.CALL_STATE_IDLE) emit("call_received")
            TelephonyManager.CALL_STATE_OFFHOOK ->
                if (lastCallState == TelephonyManager.CALL_STATE_RINGING) emit("call_answered")
        }
        lastCallState = state
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun emit(flag: String) {
        Log.d(TAG, "lockdown flag: $flag")
        flagEmitter?.invoke(flag)
    }

    companion object { private const val TAG = "LockdownManager" }
}
