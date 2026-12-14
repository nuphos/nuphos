plugins {
    alias(libs.plugins.android.test)
    alias(libs.plugins.androidx.baselineprofile)
}

/**
 * Macrobenchmarks for :app (Jetpack Macrobenchmark). They run on a device against the `benchmarkRelease`
 * build of the app, the release build signed with the debug key. See README.md, "Performance benchmarks".
 */
android {
    // Also the test APK's application id. It must differ from the app under test, which installs as
    // `ai.nuphos.android.benchmark`; the Kotlin package stays `ai.nuphos.android.benchmark`.
    namespace = "ai.nuphos.android.benchmark.test"
    compileSdk = 37

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        minSdk = 33
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    targetProjectPath = ":app"

    sourceSets.getByName("main").kotlin.srcDir("../benchmark-shared/java")
}

baselineProfile {
    // Runs on whatever adb sees; Macrobenchmark refuses emulators for timing anyway.
    useConnectedDevices = true
}

dependencies {
    implementation(libs.androidx.junit)
    implementation(libs.androidx.uiautomator)
    implementation(libs.androidx.benchmark.macro.junit4)
}

androidComponents {
    onVariants { variant ->
        // The app under test carries an application id suffix, so pass the real id to the tests.
        val loader = variant.artifacts.getBuiltArtifactsLoader()
        variant.instrumentationRunnerArguments.put("targetAppId", variant.testedApks.map { loader.load(it)?.applicationId })
    }
}
