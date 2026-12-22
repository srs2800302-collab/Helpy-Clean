plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    buildFeatures { resValues = true }
    // Qualification can compile its test APK against the exact LocalTest release.
    testBuildType = providers.gradleProperty("helpyAndroidTestBuildType").orElse("debug").get()
    namespace = "org.helpy.helpy_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion
    flavorDimensions += "environment"
    productFlavors {
        create("production") {
            dimension = "environment"
            resValue("string", "helpy_firebase_app_id", providers.gradleProperty("helpyFirebaseAppId").orElse("").get())
            resValue("string", "helpy_firebase_project_id", providers.gradleProperty("helpyFirebaseProjectId").orElse("").get())
            resValue("string", "helpy_firebase_api_key", providers.gradleProperty("helpyFirebaseApiKey").orElse("").get())
            resValue("string", "helpy_firebase_sender_id", providers.gradleProperty("helpyFirebaseSenderId").orElse("").get())
        }
        create("localTest") {
            dimension = "environment"
            applicationIdSuffix = ".localtest"
            signingConfig = signingConfigs.getByName("debug")
            testInstrumentationRunner = "org.helpy.helpy_mobile.NotificationQualification"
            // Only the LocalTest flavor exposes native code to the instrumentation APK.
            proguardFile("proguard-localtest-qualification.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "org.helpy.helpy_mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

}

dependencies {
    "productionImplementation"("com.google.firebase:firebase-messaging:24.1.1")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
