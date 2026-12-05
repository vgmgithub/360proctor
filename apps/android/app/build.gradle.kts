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
        versionCode = 1
        versionName = "0.1.0-phase0"

        // Server endpoints mirror apps/web/.env.production. Override per build type below.
        buildConfigField("String", "SERVER_URL", "\"https://saasdemo.sifyitest.com\"")
        buildConfigField("String", "SOCKET_PATH", "\"/360poc/socket.io/\"")
        buildConfigField("String", "API_BASE", "\"https://saasdemo.sifyitest.com/360poc/api\"")
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // 10.0.2.2 = host machine from the Android emulator (local `npm run dev:server`).
            buildConfigField("String", "SERVER_URL", "\"http://10.0.2.2:4000\"")
            buildConfigField("String", "SOCKET_PATH", "\"/socket.io/\"")
            buildConfigField("String", "API_BASE", "\"http://10.0.2.2:4000/api\"")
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

    testImplementation(libs.junit)
}
