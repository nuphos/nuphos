# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Keep line numbers so release stack traces and benchmark traces point at source lines, with the
# file name hidden. R8's mapping file (outputs/mapping/<variant>/mapping.txt) resolves the rest.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
# WorkManager (pulled in by Glance) creates these by reflection on their no-arg constructors: its
# Room database when the app starts, and the input merger before every worker, such as the one
# that draws the Bot widgets. Their own rules keep the classes but not the constructors, so R8
# would remove them.
-keep class * extends androidx.room.RoomDatabase {
    <init>();
}
-keep class * extends androidx.work.InputMerger {
    <init>();
}
# The desktop's WebRTC viewer (gomobile, apps/android/rtcview): its native half finds these classes,
# methods and fields by name over JNI, including the Listener methods the app implements.
-keep class go.** { *; }
-keep class ai.nuphos.android.rtcview.** { *; }
