# NavigateMe

Bare React Native 0.87 app using Google Navigation for React Native. It
renders the SDK's native Google Maps turn-by-turn UI, disables Google's built-in
voice, and uses Gemini Flash plus `react-native-tts` for a custom spoken
direction agent.

## Source layout

- `App.tsx` wraps the app in `NavigationProvider`.
- `NavigationScreen.tsx` renders the full-screen `NavigationView`, Google Places
  search, navigation listeners, deduplication, and floating voice HUD.
- `useVoiceAgent.ts` implements Gemini rewriting, the 1.5-second timeout,
  raw-maneuver fallback, TTS ducking/audio focus, mute, and repeat.

The SDK's current API exposes turn-by-turn events as `onTurnByTurn`; older SDK
versions used `onNavInfo`. This project uses SDK 0.19.2 and React Native 0.87,
which require the new architecture.

## Environment

Copy `.env.example` to `.env` and fill in:

```dotenv
GOOGLE_MAPS_API_KEY=<Google Maps key for Places autocomplete>
GEMINI_API_KEY=<Gemini API key>
GEMINI_MODEL=gemini-2.5-flash
TTS_VOICE_GENDER=female
TTS_FEMALE_VOICE_ID=<optional platform voice ID>
TTS_MALE_VOICE_ID=<optional platform voice ID>
MAPS_API_KEY=<native Google Maps key>
```

`TTS_VOICE_GENDER` selects the configured male/female voice ID and pitch.
The platform voice ID is optional; leave it blank to use the platform default.
For a specific voice, use `Tts.voices()` and place the selected voice ID in the
matching environment variable.

Install dependencies and generate native projects:

```bash
npm install
npx react-native init NavigateMe --version 0.87.0
```

The native setup below is for a bare React Native project. Keep the generated
`android/` and `ios/` directories and copy the source files into the app.

## Android setup

### 1. Enable the new architecture and required build settings

In `android/gradle.properties`:

```properties
newArchEnabled=true
android.enableJetifier=true
```

In `android/app/build.gradle`:

```groovy
android {
    compileOptions {
        coreLibraryDesugaringEnabled true
    }

    defaultConfig {
        minSdkVersion 24
    }
}

dependencies {
    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs_nio:2.1.5'
}
```

The SDK requires Kotlin Gradle Plugin 2.3.0+. React Native 0.87 bundles Kotlin
2.2.0, so set `kotlinVersion=2.3.21` in `android/build.gradle` or use the SDK's
current migration guide.

### 2. Add the Maps API key

Add the Secrets Gradle Plugin in `android/build.gradle`:

```groovy
buildscript {
    dependencies {
        classpath 'com.google.android.libraries.mapsplatform.secrets-gradle-plugin:secrets-gradle-plugin:2.0.1'
    }
}
```

Apply it in `android/app/build.gradle`:

```groovy
apply plugin: 'com.google.android.libraries.mapsplatform.secrets-gradle-plugin'
apply from: project(':react-native-config').projectDir.getPath() + "/dotenv.gradle"
```

Put the native key in `android/local.properties`:

```properties
MAPS_API_KEY=YOUR_GOOGLE_MAPS_API_KEY
```

The plugin reads `MAPS_API_KEY` and supplies the manifest placeholder.

### 3. Add exact manifest permissions and key

In `android/app/src/main/AndroidManifest.xml`, merge these entries:

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
  <uses-permission android:name="android.permission.WAKE_LOCK" />

  <application ...>
    <meta-data
      android:name="com.google.android.geo.API_KEY"
      android:value="${MAPS_API_KEY}" />
  </application>
</manifest>
```

The Navigation SDK 8.1 AAR already declares the location foreground service:

```xml
<service
  android:name="com.google.android.libraries.geo.navcore.service.base.NavigationService"
  android:exported="false"
  android:foregroundServiceType="location" />
```

Do not add a second service with the same name. The SDK's manifest is merged
into the app and the `FOREGROUND_SERVICE_LOCATION` permission above permits it.
For Android 13+, request notification permission at runtime when required.

## iOS setup

### 1. Enable the new architecture

In `ios/Podfile`:

```ruby
ENV['RCT_NEW_ARCH_ENABLED'] = '1'
```

Run `cd ios && pod install`.

### 2. Add exact `Info.plist` entries

```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>NavigateMe needs your location to calculate and follow routes.</string>

<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>
<string>NavigateMe uses your location during navigation, including in the background.</string>

<key>NSLocationAlwaysUsageDescription</key>
<string>NavigateMe uses your location while navigation is active.</string>

<key>NSMotionUsageDescription</key>
<string>NavigateMe uses motion data to improve navigation accuracy.</string>

<key>UIBackgroundModes</key>
<array>
  <string>location</string>
  <string>audio</string>
</array>
```

The app requests `LOCATION_ALWAYS` via `react-native-permissions`; iOS may
present a two-step When-In-Use -> Always prompt.

### 3. Initialize the Google Maps API key

In `ios/<App>/AppDelegate.mm`, import Google Maps and initialize the native key
before the React Native delegate call:

```objc
#import <GoogleMaps/GoogleMaps.h>
#import "RNCConfig.h"

- (BOOL)application:(UIApplication *)application
    didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  NSString *mapsAPIKey = [RNCConfig envFor:@"GOOGLE_MAPS_API_KEY"];
  [GMSServices provideAPIKey:mapsAPIKey];

  return [super application:application
      didFinishLaunchingWithOptions:launchOptions];
}
```

If not using `react-native-config` in native code, replace `mapsAPIKey` with
your literal key. Do not commit a literal production key to source control.

## Run

```bash
npm run typecheck
npm start
npm run android
# or
npm run ios
```

The app must run in a bare native build. Expo Go cannot load the Navigation SDK,
Google Maps native modules, or `react-native-tts`.
