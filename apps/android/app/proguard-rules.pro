# kotlinx.serialization: keep generated serializers for wire DTOs.
-keepattributes *Annotation*, InnerClasses
-keepclassmembers @kotlinx.serialization.Serializable class com.sify.proctor360.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}

# Socket.IO Java client — reflection-heavy
-keep class io.socket.** { *; }
-keep class okio.** { *; }

# OkHttp
-dontwarn okhttp3.**
-keep class okhttp3.** { *; }

# ML Kit
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.** { *; }
