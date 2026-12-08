package com.sify.proctor360.shared

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/*
 * Kotlin mirror of packages/shared/src/types.ts (web v3.5.42).
 * Only payloads the SECONDARY device sends or receives are mirrored.
 * Keep field names identical to the TypeScript — they are the JSON wire format.
 * When types.ts changes, update this file in the same commit.
 */

@Serializable
enum class DeviceRole { @SerialName("primary") PRIMARY, @SerialName("secondary") SECONDARY, @SerialName("proctor") PROCTOR }

@Serializable
enum class UnpairReason {
    @SerialName("network_drop") NETWORK_DROP,
    @SerialName("battery") BATTERY,
    @SerialName("phone_restart") PHONE_RESTART,
    @SerialName("camera_issue") CAMERA_ISSUE,
    @SerialName("other") OTHER,
}

// ExamFlagType is generated from packages/shared/flags.json — see ExamFlags.kt.

// ── Health ──────────────────────────────────────────────────────────────────
@Serializable data class HealthPingPayload(val ts: Long, val from: String)
@Serializable data class HealthPongPayload(val serverTs: Long, val echoedFrom: String)

// ── Session / pairing ───────────────────────────────────────────────────────
@Serializable data class SessionJoinPayload(val token: String)
@Serializable data class SessionPairedPayload(val sessionId: String, val pairedAt: Long)
@Serializable data class SessionUnpairedPayload(val sessionId: String, val reason: String)
@Serializable data class RepairPayload(val sessionId: String, val reason: UnpairReason, val notes: String? = null)
@Serializable data class SessionClosedPayload(
    val sessionId: String,
    val reason: String,
    val flagType: ExamFlagType,
    val flagCount: Int,
)

// ── WebRTC signalling ───────────────────────────────────────────────────────
@Serializable data class RtcSdpInit(val type: String, val sdp: String? = null)
@Serializable data class RtcIceCandidateInit(
    val candidate: String? = null,
    val sdpMid: String? = null,
    val sdpMLineIndex: Int? = null,
    val usernameFragment: String? = null,
)
@Serializable data class RtcOfferPayload(val sessionId: String, val sdp: RtcSdpInit)
@Serializable data class RtcAnswerPayload(val sessionId: String, val sdp: RtcSdpInit)
@Serializable data class RtcIcePayload(val sessionId: String, val candidate: RtcIceCandidateInit?)
@Serializable data class RtcRestartRequestPayload(val sessionId: String)

// ── Scan-gated flow ─────────────────────────────────────────────────────────
@Serializable data class ScanRequestPayload(val sessionId: String)
@Serializable data class ScanOkPayload(val sessionId: String)
@Serializable data class ScanIssue(val label: String, val confidence: Double, val source: String)
@Serializable data class ScanIssuesPayload(val sessionId: String, val issues: List<ScanIssue>, val frames: List<String>)
@Serializable data class ScanHeadingPayload(val sessionId: String, val heading: Double)

@Serializable
data class FaceAlertPayload(
    val sessionId: String,
    val faceCount: Int,
    /** "no_face" | "facing_phone" | "ok" */
    val hint: String? = null,
    val angleWarn: Boolean? = null,
    val examActive: Boolean? = null,
)

// ── Monitoring advisories ───────────────────────────────────────────────────
@Serializable data class LookingAwayPayload(val sessionId: String, val active: Boolean, val direction: String? = null)
@Serializable data class RoomPausedPayload(val sessionId: String, val active: Boolean)
@Serializable data class PhoneMovedPayload(val sessionId: String, val headingDelta: Double)
/** network: "good" | "weak" | "offline" */
@Serializable data class DeviceStatusPayload(val sessionId: String, val batteryPct: Int, val charging: Boolean, val network: String)

// ── Exam flags ──────────────────────────────────────────────────────────────
@Serializable
data class ExamFlagPayload(
    val sessionId: String,
    val flagType: ExamFlagType,
    val source: String,
    val threshold: Int,
    val ts: Long,
)

@Serializable
data class ExamFlagAckPayload(
    val sessionId: String,
    val flagType: ExamFlagType,
    val count: Int,
    val threshold: Int,
    val remaining: Int,
)

/*
 * Not mirrored: RecordingChunkPayload / RoomScanPayload carry binary buffers.
 * The Android app will upload via HTTP (WorkManager) as the web scan has since
 * v3.5.4 — see plan.md Phase 2/3.
 */
