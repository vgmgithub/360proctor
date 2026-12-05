package com.sify.proctor360.config

import com.sify.proctor360.BuildConfig
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/** Server endpoints for this build (see app/build.gradle.kts buildConfigFields). */
data class AppConfig(
    val serverUrl: String,
    val socketPath: String,
    val apiBase: String,
    val appVersion: String,
)

@Module
@InstallIn(SingletonComponent::class)
object ConfigModule {
    @Provides
    @Singleton
    fun provideAppConfig(): AppConfig = AppConfig(
        serverUrl = BuildConfig.SERVER_URL,
        socketPath = BuildConfig.SOCKET_PATH,
        apiBase = BuildConfig.API_BASE,
        appVersion = BuildConfig.VERSION_NAME,
    )
}
