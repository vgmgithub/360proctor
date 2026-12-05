# kotlinx.serialization: keep generated serializers for wire DTOs.
-keepattributes *Annotation*, InnerClasses
-keepclassmembers @kotlinx.serialization.Serializable class com.sify.proctor360.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
