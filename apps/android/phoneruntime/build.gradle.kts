plugins {
    id("com.android.dynamic-feature")
}

android {
    namespace = "ai.nuphos.android.phoneruntime"
    compileSdk = 37
    defaultConfig { minSdk = 33 }
    packaging.jniLibs.useLegacyPackaging = true
    // Executables are already pinned. Stripping would change the verified bytes.
    packaging.jniLibs.keepDebugSymbols += "**/*.so"
    sourceSets.getByName("debug").jniLibs.srcDir(rootProject.layout.buildDirectory.dir("phone-executables").get().asFile)
}

// Reuse the hash-checked files the bundled build normally puts in the base APK.
tasks.matching { it.name == "preDebugBuild" }.configureEach { dependsOn(":app:fetchDebugRuntimeExecutables") }

dependencies {
    implementation(project(":app"))
}
