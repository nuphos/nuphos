import javax.inject.Inject
import org.gradle.process.ExecOperations

plugins {
    id("com.google.gms.google-services") version "4.6.0" apply false
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.androidx.baselineprofile)
}

// Firebase is optional for contributor/fixture builds. Release builds must supply configuration.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")

val releaseVersionCode = providers.gradleProperty("nuphosVersionCode").orElse("1").get()
val releaseVersionName = providers.gradleProperty("nuphosVersionName").orElse("1.0").get()
val debugApiBaseUrl = providers.gradleProperty("nuphosDebugApiBaseUrl").orElse("https://api.nuphos.ai").get()
require(debugApiBaseUrl == "https://api.nuphos.ai" || debugApiBaseUrl.matches(Regex("http://127\\.0\\.0\\.1:[0-9]{1,5}")))
require(debugApiBaseUrl == "https://api.nuphos.ai" || debugApiBaseUrl.substringAfterLast(':').toInt() in 1..65535)
val debugPushBaseUrl = providers.gradleProperty("nuphosDebugPushBaseUrl").orElse(debugApiBaseUrl).get()
require(debugPushBaseUrl == "https://api.nuphos.ai" || debugPushBaseUrl.matches(Regex("http://127\\.0\\.0\\.1:[0-9]{1,5}"))) {
    "Debug push endpoint must be the production API or an adb-reversed loopback address"
}
require(debugPushBaseUrl == "https://api.nuphos.ai" || debugPushBaseUrl.substringAfterLast(':').toInt() in 1..65535)
require(releaseVersionCode.matches(Regex("[1-9][0-9]{0,9}")) &&
    (releaseVersionCode.toLongOrNull() ?: Long.MAX_VALUE) <= 2100000000L) {
    "nuphosVersionCode must be an integer from 1 to 2100000000 without leading zeros"
}
require(releaseVersionName.matches(Regex("[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}"))) {
    "nuphosVersionName must contain 1-64 filename-safe characters"
}

// Packages the phone runtime (#6349) and turns it on (#6328), in debug builds only.
val runtimeExecutables = providers.gradleProperty("nuphosRuntimeExecutables").orNull == "true"

val runtimeOnDemand = providers.gradleProperty("nuphosRuntimeOnDemand").orNull == "true"
require(!runtimeOnDemand || runtimeExecutables) { "On-demand delivery requires -PnuphosRuntimeExecutables=true" }

val enabledIsolationFlags = providers.gradlePropertiesPrefixedBy("nuphosIsolated").get()
    .filterValues { it == "true" }.keys
require(enabledIsolationFlags.size <= 1) {
    "Enable only one isolated fixture flag: ${enabledIsolationFlags.sorted().joinToString()}"
}

android {
    namespace = "ai.nuphos.android"
    compileSdk = 37

    defaultConfig {
        applicationId = "ai.nuphos.android"
        minSdk = 33
        targetSdk = 36
        versionCode = releaseVersionCode.toInt()
        versionName = releaseVersionName

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        testInstrumentationRunnerArguments["listener"] = "ai.nuphos.android.FreshLaunchLists,ai.nuphos.android.OnboardingOffInTests"
        manifestPlaceholders["contentInputFixtureAuthority"] = "ai.nuphos.content-input-fixture"
        buildConfigField("String", "PUSH_BASE_URL", "\"https://api.nuphos.ai\"")
        buildConfigField("String", "API_BASE_URL", "\"https://api.nuphos.ai\"")
        buildConfigField("boolean", "PHONE_RUNTIME", "false")
    }

    buildTypes {
        debug {
            if (providers.gradleProperty("nuphosIsolatedPersistentShareFixture").orNull == "true") {
                applicationIdSuffix = ".sharepersist1359"
                manifestPlaceholders["contentInputFixtureAuthority"] = "ai.nuphos.sharepersist1359.test.contentinput"
            }
            if (providers.gradleProperty("nuphosIsolatedShareFixture").orNull == "true") {
                applicationIdSuffix = ".shareinput1355"
                manifestPlaceholders["contentInputFixtureAuthority"] = "ai.nuphos.shareinput1355.test.contentinput"
            }
            buildConfigField("String", "PUSH_BASE_URL", "\"$debugPushBaseUrl\"")
            buildConfigField("String", "API_BASE_URL", "\"$debugApiBaseUrl\"")
            buildConfigField("boolean", "PHONE_RUNTIME", runtimeExecutables.toString())
        }
        release {
            buildConfigField("boolean", "PHONE_RUNTIME", "false")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // Lists the values-<locale> languages in system settings, as Desktop's languages.
    androidResources {
        generateLocaleConfig = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
    if (runtimeOnDemand) {
        dynamicFeatures += ":phoneruntime"
        // The opt-in debug bundle includes only the architecture with pinned native executables.
        defaultConfig.ndk.abiFilters += "arm64-v8a"
    }
    sourceSets {
        getByName("main").kotlin.srcDir(if (runtimeOnDemand) "src/onDemand/java" else "src/bundled/java")
        getByName("test").kotlin.srcDir("src/testSupport/java")
        getByName("androidTest").kotlin.srcDir("src/testSupport/java")
    }
    if (runtimeExecutables) {
        // The runtime execs these files from nativeLibraryDir, so they must be extracted at install (#6349).
        packaging.jniLibs.useLegacyPackaging = true
    }
}

// Compose compiler metrics and reports (-PnuphosComposeMetrics=true), under build/compose-metrics and
// build/compose-reports: which composables are skippable or restartable, and which classes are stable.
if (providers.gradleProperty("nuphosComposeMetrics").orNull == "true") {
    composeCompiler {
        metricsDestination = layout.buildDirectory.dir("compose-metrics")
        reportsDestination = layout.buildDirectory.dir("compose-reports")
    }
}

/**
 * The measurable builds. The Baseline Profile plugin adds two release-derived build types to this module:
 * `nonMinifiedRelease`, which :baselineprofile runs to record profiles, and `benchmarkRelease`, the
 * release build (R8, shrinking, not debuggable) signed with the debug key that :benchmark measures.
 * Both install beside a store build under their own application id, and both carry the synthetic
 * conversation fixture from src/benchmarkFixture, which no shipping build type sees.
 */
androidComponents.finalizeDsl { extension ->
    for (name in listOf("benchmarkRelease", "nonMinifiedRelease")) {
        extension.buildTypes.getByName(name) {
            applicationIdSuffix = ".benchmark"
            buildConfigField("boolean", "PHONE_RUNTIME", "false")
        }
        extension.sourceSets.getByName(name) {
            kotlin.srcDir("src/benchmarkFixture/java")
            kotlin.srcDir("../benchmark-shared/java")
            manifest.srcFile("src/benchmarkFixture/AndroidManifest.xml")
        }
    }
}

/**
 * Phone runtime executables (#6349), only with -PnuphosRuntimeExecutables=true. Writes the files pinned in
 * runtime/executables.json, each checked against its sha256, as `<abi>/lib*.so`. Nothing binary is committed.
 */
abstract class FetchRuntimeExecutables @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val manifest: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val script: RegularFileProperty
    @get:Input abstract val localDir: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun fetch() {
        val args = mutableListOf(script.get().asFile.path, "--manifest", manifest.get().asFile.path,
            "--out", outputDir.get().dir("arm64-v8a").asFile.path)
        if (localDir.get().isNotEmpty()) args += listOf("--local-dir", localDir.get())
        exec.exec { commandLine(listOf("python3", "-I") + args) }
    }
}

/**
 * The phone runtime's JavaScript (#6349), as `phone/bundle.zip` in the assets: runtime/phone/bundle.mjs
 * builds it, and NUPHOS_PHONE_BUNDLE points at the result. Only with -PnuphosRuntimeExecutables=true.
 */
abstract class StagePhoneBundle : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val bundle: RegularFileProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun stage() {
        val target = outputDir.get().dir("phone").asFile
        target.deleteRecursively()
        target.mkdirs()
        bundle.get().asFile.copyTo(target.resolve("bundle.zip"))
    }
}

/**
 * The desktop's WebRTC viewer (#7696): the Go package in ../rtcview, bound by gomobile into an AAR with
 * every ABI. Needs Go; gomobile and gobind are the versions its go.mod pins, and the NDK is the newest
 * under the SDK unless ANDROID_NDK_HOME names one.
 */
abstract class BindRtcView @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val source: DirectoryProperty
    @get:Input abstract val sdk: Property<String>
    @get:OutputFile abstract val aar: RegularFileProperty
    @get:Internal abstract val tools: DirectoryProperty

    @TaskAction
    fun bind() {
        val bin = tools.get().asFile.apply { mkdirs() }
        val module = source.get().asFile
        exec.exec { workingDir = module; commandLine("go", "build", "-o", bin.path, "golang.org/x/mobile/cmd/gomobile", "golang.org/x/mobile/cmd/gobind") }
        exec.exec {
            workingDir = module
            environment("PATH", bin.path + File.pathSeparator + System.getenv("PATH"))
            environment("ANDROID_HOME", sdk.get())
            // -checklinkname=0: Pion's network interface listing links to a standard library internal.
            commandLine(bin.resolve("gomobile").path, "bind", "-target=android", "-androidapi=33", "-javapkg=ai.nuphos.android",
                "-trimpath", "-ldflags=-s -w -checklinkname=0", "-o", aar.get().asFile.path, ".")
        }
    }
}

val bindRtcView = tasks.register<BindRtcView>("bindRtcView") {
    source.set(rootProject.layout.projectDirectory.dir("rtcview"))
    sdk.set(androidComponents.sdkComponents.sdkDirectory.map { it.asFile.path })
    aar.set(layout.buildDirectory.file("rtcview/rtcview.aar"))
    tools.set(layout.buildDirectory.dir("rtcview/bin"))
}

if (runtimeExecutables) {
    androidComponents.onVariants { variant ->
        if (variant.buildType != "debug") {
            // Fails only this variant's build, so a debug build in the same invocation still runs.
            val refuse = tasks.register("refuse${variant.name.replaceFirstChar(Char::uppercase)}RuntimeExecutables") {
                doLast { throw GradleException("Runtime executables are debug-only for now; build ${variant.name} without -PnuphosRuntimeExecutables=true") }
            }
            tasks.matching { it.name == "pre${variant.name.replaceFirstChar(Char::uppercase)}Build" }.configureEach { dependsOn(refuse) }
            return@onVariants
        }
        val fetch = tasks.register<FetchRuntimeExecutables>("fetch${variant.name.replaceFirstChar(Char::uppercase)}RuntimeExecutables") {
            manifest.set(rootProject.layout.projectDirectory.file("runtime/executables.json"))
            script.set(rootProject.layout.projectDirectory.file("scripts/fetch_runtime_executables.py"))
            localDir.set(providers.environmentVariable("NUPHOS_RUNTIME_LOCAL_DIR").orElse(""))
        }
        if (runtimeOnDemand) {
            fetch.configure { outputDir.set(rootProject.layout.buildDirectory.dir("phone-executables")) }
        } else {
            variant.sources.jniLibs?.addGeneratedSourceDirectory(fetch, FetchRuntimeExecutables::outputDir)
        }
        val phoneBundle = tasks.register<StagePhoneBundle>("stage${variant.name.replaceFirstChar(Char::uppercase)}PhoneBundle") {
            bundle.fileProvider(providers.environmentVariable("NUPHOS_PHONE_BUNDLE").map { File(it) }
                .orElse(providers.provider { error("Set NUPHOS_PHONE_BUNDLE to the zip runtime/phone/bundle.mjs builds") }))
        }
        variant.sources.assets?.addGeneratedSourceDirectory(phoneBundle, StagePhoneBundle::outputDir)
    }
}

dependencies {
    implementation(files(bindRtcView))
    if (runtimeOnDemand) implementation("com.google.android.play:feature-delivery:2.1.0")
    // Installs the baseline profile from the APK on first launch, and lets Macrobenchmark reset it.
    implementation(libs.androidx.profileinstaller)
    baselineProfile(project(":baselineprofile"))
    // Debug builds only: reports leaked activities, fragments and view models as a notification.
    debugImplementation(libs.leakcanary.android)
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-messaging")
    // Firebase Play Services transitively includes an old Fragment; ActivityResult requires >=1.3.
    implementation(libs.androidx.fragment)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material3.adaptive.navigation.suite)
    implementation("androidx.compose.material3.adaptive:adaptive-layout:1.3.0")
    implementation(libs.androidx.compose.material.icons.extended)
    implementation(libs.androidx.navigation.compose)
    // Home screen Bot widgets (#5803): RemoteViews from Compose-style code, Jetpack's supported way.
    implementation(libs.androidx.glance.appwidget)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.credentials)
    // Passkeys on Android 13, which predates the platform Credential Manager.
    implementation(libs.androidx.credentials.play.services.auth)
    implementation(libs.androidx.security.crypto)
    implementation(libs.okhttp)
    implementation(libs.coil.svg)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.tink.android)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.datetime)
    implementation(libs.markdown.renderer)
    implementation(libs.markdown.renderer.m3)
    implementation(libs.markdown.renderer.coil3)
    // Product analytics: onboarding events only (session/Analytics.kt).
    implementation(libs.posthog.android)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}

// Coroutine tests replace Dispatchers.Main; isolate test classes from leaked global state. Each
// class has its own JVM, so several can run at once.
tasks.withType<Test>().configureEach {
    forkEvery = 1
    maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(1)
    // Off a device, [ai.nuphos.android.model.Words] reads the English strings from here.
    systemProperty("nuphos.strings", file("src/main/res/values").absolutePath)
    systemProperty("nuphos.runtimeExecutables", runtimeExecutables.toString())
    inputs.dir("src/main/res").withPathSensitivity(PathSensitivity.RELATIVE)
}

// Debug builds may omit Firebase, but shipping variants must include the reviewed client config.
val verifyReleaseFirebaseConfig by tasks.registering {
    val config = layout.projectDirectory.file("google-services.json")
    inputs.files(config)
    doLast {
        check(config.asFile.isFile) { "Release requires app/google-services.json" }
    }
}
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(verifyReleaseFirebaseConfig)
}

// Release builds never run the phone runtime (#6328). The switch is a compile-time constant, so check the
// generated value before release code compiles against it.
val verifyReleasePhoneRuntimeOff by tasks.registering {
    dependsOn("generateReleaseBuildConfig")
    val config = layout.buildDirectory.file("generated/source/buildConfig/release/ai/nuphos/android/BuildConfig.java")
    inputs.files(config)
    doLast {
        check(config.get().asFile.readLines().any { it.trim() == "public static final boolean PHONE_RUNTIME = false;" }) {
            "Release builds must have the phone runtime off"
        }
    }
}
tasks.matching { it.name == "compileReleaseKotlin" }.configureEach {
    dependsOn(verifyReleasePhoneRuntimeOff)
}

// WorkManager (pulled in by Glance) creates these by reflection on their no-arg constructors, so R8
// must keep them. Without the database's, every cold start of the release build crashed; without
// the input merger's, no worker ran and the Bot widgets spun forever.
val verifyReleaseKeepsWorkManager by tasks.registering {
    dependsOn("minifyReleaseWithR8")
    val usage = layout.buildDirectory.file("outputs/mapping/release/usage.txt")
    inputs.files(usage)
    doLast {
        val lines = usage.get().asFile.readLines()
        val stripped = listOf("androidx.work.impl.WorkDatabase_Impl", "androidx.work.OverwritingInputMerger").filter { name ->
            lines.dropWhile { it != "$name:" }.drop(1).takeWhile { it.startsWith(" ") }.any { it.trim() == "public void <init>()" }
        }
        check(stripped.isEmpty()) { "R8 removed the no-arg constructor of ${stripped.joinToString()}; WorkManager cannot create it" }
    }
}
