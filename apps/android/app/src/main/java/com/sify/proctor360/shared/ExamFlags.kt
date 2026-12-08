// GENERATED from packages/shared/flags.json by scripts/gen-flags.mjs — do not edit; run `npm run gen:shared`.
package com.sify.proctor360.shared

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class ExamFlagType(val wire: String, val label: String, val defaultThreshold: Int) {
    @SerialName("no_face") NO_FACE("no_face", "No Face", 5),
    @SerialName("multi_face") MULTI_FACE("multi_face", "Multiple People", 5),
    @SerialName("mobile_detected") MOBILE_DETECTED("mobile_detected", "Mobile Detected", 5),
    @SerialName("laptop_detected") LAPTOP_DETECTED("laptop_detected", "Extra Device", 5),
    @SerialName("tab_switch") TAB_SWITCH("tab_switch", "Tab Switch", 3),
    @SerialName("looking_away") LOOKING_AWAY("looking_away", "Looking Away", 5),
    @SerialName("app_backgrounded") APP_BACKGROUNDED("app_backgrounded", "Phone App Left", 3),
    @SerialName("pin_exited") PIN_EXITED("pin_exited", "Screen Pin Exited", 3),
    @SerialName("call_received") CALL_RECEIVED("call_received", "Call Received", 2),
    @SerialName("call_answered") CALL_ANSWERED("call_answered", "Call Answered", 2),
    @SerialName("screen_off_attempt") SCREEN_OFF_ATTEMPT("screen_off_attempt", "Phone Screen Off", 3),
    @SerialName("phone_moved") PHONE_MOVED("phone_moved", "Phone Moved", 3),
    ;

    companion object {
        fun fromWire(wire: String): ExamFlagType? = entries.firstOrNull { it.wire == wire }
    }
}
