package com.sify.proctor360.shared

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WireContractTest {

    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

    @Test
    fun eventNamesAreUnique() {
        assertEquals(SocketEvents.ALL.size, SocketEvents.ALL.toSet().size)
    }

    @Test
    fun pairingEventsMatchServer() {
        assertEquals("session:join", SocketEvents.SESSION_JOIN)
        assertEquals("session:paired", SocketEvents.SESSION_PAIRED)
        assertEquals("rtc:offer", SocketEvents.RTC_OFFER)
    }

    @Test
    fun examFlagSerializesWithWireNames() {
        val out = json.encodeToString(
            ExamFlagPayload("s1", ExamFlagType.NO_FACE, "secondary", 5, 1L),
        )
        assertTrue(out, out.contains("\"flagType\":\"no_face\""))
    }

    @Test
    fun everyFlagRoundTripsByWireName() {
        for (type in ExamFlagType.entries) {
            assertEquals(type, ExamFlagType.fromWire(type.wire))
            val out = json.encodeToString(ExamFlagPayload("s1", type, "secondary", type.defaultThreshold, 1L))
            assertTrue(out, out.contains("\"flagType\":\"${type.wire}\""))
        }
    }

    @Test
    fun lockdownFlagsAreKnownToTheSharedList() {
        for (wire in listOf("app_backgrounded", "pin_exited", "call_received", "call_answered", "screen_off_attempt")) {
            assertTrue(wire, ExamFlagType.fromWire(wire) != null)
        }
    }

    @Test
    fun faceAlertParsesWithMissingOptionals() {
        val p = json.decodeFromString<FaceAlertPayload>("""{"sessionId":"s1","faceCount":1,"extra":true}""")
        assertEquals(null, p.hint)
        assertEquals(1, p.faceCount)
    }
}
