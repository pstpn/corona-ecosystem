import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// The ordinary self-hosted build has no Google runtime dependencies.
val withPush = providers.gradleProperty("coronaPush").orNull == "true"
val coronaVersion = Properties().apply {
    rootDir.resolve("../release/version.properties").inputStream().use { load(it) }
}

android {
    namespace = "org.pstpn.corona"
    compileSdk = 37
    defaultConfig {
        applicationId = "org.pstpn.corona"
        minSdk = 26
        targetSdk = 37
        versionCode = coronaVersion.getProperty("CORONA_BUILD").toInt()
        versionName = coronaVersion.getProperty("CORONA_VERSION")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    androidResources.noCompress.add("wav")
    sourceSets.getByName("main") {
        assets.directories.add("../../web/assets/tones")
        assets.directories.add("../../web/speech")
        kotlin.directories.add(if (withPush) "src/push/kotlin" else "src/local/kotlin")
        if (withPush) res.directories.add("src/push/res")
    }
    if (withPush) {
        for (variant in listOf("debug", "release")) {
            sourceSets.getByName(variant).manifest.srcFile("src/push/AndroidManifest.xml")
        }
    }
}

dependencies {
    if (withPush) implementation("com.google.firebase:firebase-messaging:26.0.3")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")

    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.compose.ui:ui:1.12.0")
    implementation("androidx.compose.foundation:foundation:1.12.0")
    implementation("androidx.compose.material3:material3:1.5.0")
    implementation("androidx.compose.material:material-icons-core:1.7.8")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.4")
}
