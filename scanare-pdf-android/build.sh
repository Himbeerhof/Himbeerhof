#!/usr/bin/env bash
# Construiește APK-ul „Scanare PDF” fără Gradle, doar cu uneltele din Android SDK.
# Folosire: ANDROID_HOME=/cale/sdk KEYSTORE=/cale/cheie.jks KS_PASS=parola ./build.sh
# Rezultat: build/scanare-pdf.apk
set -euo pipefail
cd "$(dirname "$0")"

: "${ANDROID_HOME:?setează ANDROID_HOME}"
: "${KEYSTORE:?setează KEYSTORE (fișierul .jks cu cheia de semnare)}"
: "${KS_PASS:?setează KS_PASS}"
BT="$ANDROID_HOME/build-tools/35.0.0"
JAR="$ANDROID_HOME/platforms/android-34/android.jar"
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-1.0}"

rm -rf build && mkdir -p build/assets/www build/gen build/classes build/dex
# aplicația web, fără service worker și manifest (inutile în APK)
cp -r ../scanare-pdf/index.html ../scanare-pdf/app.js ../scanare-pdf/vendor ../scanare-pdf/icon-192.png build/assets/www/

"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -o build/unsigned.apk -I "$JAR" --manifest AndroidManifest.xml \
  -A build/assets --java build/gen --min-sdk-version 24 --target-sdk-version 34 \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" build/res.zip

javac --release 11 -XDstringConcat=inline -encoding UTF-8 -nowarn -classpath "$JAR" -d build/classes \
  $(find src build/gen -name '*.java')
"$BT/d8" --release --lib "$JAR" --min-api 24 --output build/dex $(find build/classes -name '*.class')
(cd build/dex && zip -q ../unsigned.apk classes.dex)

"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" --out build/scanare-pdf.apk build/aligned.apk
"$BT/apksigner" verify build/scanare-pdf.apk
echo "Gata: $(pwd)/build/scanare-pdf.apk"
