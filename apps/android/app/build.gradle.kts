plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
}

android {
    namespace = "com.sify.proctor360"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.sify.proctor360"
        minSdk = 26
        targetSdk = 35
        versionCode = 8
        versionName = "1.0.2-beta"

        // Server endpoints mirror apps/web/.env.production. Override per build type below.
        buildConfigField("String", "SERVER_URL", "\"https://saasdemo.sifyitest.com\"")
        buildConfigField("String", "SOCKET_PATH", "\"/360poc/socket.io/\"")
        buildConfigField("String", "API_BASE", "\"https://saasdemo.sifyitest.com/360poc/api\"")
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // Live server — matches saasdemo.sifyitest.com/360poc/ dashboard.
            // Change to "http://192.168.1.24:4000" / "/socket.io/" for local dev server.
            buildConfigField("String", "SERVER_URL", "\"https://saasdemo.sifyitest.com\"")
            buildConfigField("String", "SOCKET_PATH", "\"/360poc/socket.io/\"")
            buildConfigField("String", "API_BASE", "\"https://saasdemo.sifyitest.com/360poc/api\"")
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    debugImplementation(libs.compose.ui.tooling)

    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)

    implementation(libs.kotlinx.serialization.json)

    // CameraX
    implementation(libs.camerax.core)
    implementation(libs.camerax.camera2)
    implementation(libs.camerax.lifecycle)
    implementation(libs.camerax.view)
    implementation(libs.camerax.video)

    // ML Kit — QR + object detection
    implementation(libs.mlkit.barcode)
    implementation(libs.mlkit.od)
    implementation(libs.mlkit.od.custom)

    // Socket.IO
    implementation(libs.socketio.client) {
        exclude(group = "org.json", module = "json")
    }

    // WorkManager
    implementation(libs.workmanager.ktx)
    implementation(libs.hilt.work)
    ksp(libs.hilt.work.compiler)

    // Navigation
    implementation(libs.navigation.compose)
    implementation(libs.hilt.navigation.compose)

    // Accompanist permissions
    implementation(libs.accompanist.permissions)

    // MediaPipe Face Landmarker (face check + angle validation)
    implementation(libs.mediapipe.tasks.vision)

    // Play Integrity (Phase 5)
    implementation(libs.play.integrity)

    // WebRTC — room camera streaming to primary dashboard
    implementation(libs.webrtc.android)

    testImplementation(libs.junit)
}
