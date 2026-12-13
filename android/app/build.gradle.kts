plugins {
    id("com.android.application")
}

android {
    namespace = "net.flyingtomato.handset"
    compileSdk = 34

    defaultConfig {
        applicationId = "net.flyingtomato.handset"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.01"
    }

    buildFeatures {
        buildConfig = true
    }

    flavorDimensions += "desk"
    productFlavors {
        create("phone") {
            dimension = "desk"
            isDefault = true
        }
        create("seed") {
            dimension = "desk"
            applicationId = "net.flyingtomato.seed"
            resValue("string", "app_name", "Flying Tomato Seed")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    // Plain-JVM tests for the bridge's wire rules (./gradlew testPhoneDebugUnitTest). org.json is stubbed in
    // android.jar for unit tests, so the real one is added for them only.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
