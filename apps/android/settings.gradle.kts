pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        // Google's Maven Central mirror first: CI runs share rate-limited IPs, and one refused request to Maven Central fails the build (#6615).
        maven("https://maven-central.storage-download.googleapis.com/maven2")
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven("https://maven-central.storage-download.googleapis.com/maven2")
        mavenCentral()
    }
}

rootProject.name = "nuphos-android"
include(":app")
// Performance measurement only; neither ships. See README.md, "Performance benchmarks".
include(":benchmark")
include(":baselineprofile")

// Synthetic cross-UID sender is never part of a production build.
if (providers.gradleProperty("nuphosIsolatedShareFixture").orNull == "true" || providers.gradleProperty("nuphosIsolatedPersistentShareFixture").orNull == "true") include(":share-sender")

if (providers.gradleProperty("nuphosRuntimeOnDemand").orNull == "true") include(":phoneruntime")
