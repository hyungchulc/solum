#!/bin/bash
# run.sh <ios|android>: the whole way of a person, with pictures.
set -u
system=$1; out=$PWD/probe-out; mkdir -p "$out"; failed=0
order() { curl -s "http://127.0.0.1:9500/$1"; }
flow() { echo "== $1"; printf 'appId: dev.solum.phone\n---\n%s\n' "$(sed -E 's/- takeScreenshot: (.*)/- takeScreenshot: {path: "\1", optional: true}/' <<< "$2")" > "/tmp/$1.yaml"; (cd "$out" && maestro test "/tmp/$1.yaml") || { echo "FLOW FAILED: $1"; failed=1; }; }
open() { if [ "$system" = ios ]; then xcrun simctl openurl booted "$1"; else adb shell "am start -W -a android.intent.action.VIEW -d '$1' dev.solum.phone"; fi; }
restart() { if [ "$system" = ios ]; then xcrun simctl terminate booted dev.solum.phone 2> /dev/null; xcrun simctl launch booted dev.solum.phone > /dev/null; else adb shell am force-stop dev.solum.phone; adb shell am start -W dev.solum.phone/.MainActivity > /dev/null; fi; sleep 2; }
restart
flow 1-start '- extendedWaitUntil: {visible: "Connect your computer", timeout: 20000}
- assertVisible: "Connect your computer"
- takeScreenshot: 1-start
- tapOn: {id: "note"}
- inputText: "Before pairing #early"
- takeScreenshot: 1b-typed
- tapOn: "Save"
- scrollUntilVisible: {element: "Waiting on this phone: 1"}
- takeScreenshot: 2-waiting
- scrollUntilVisible: {element: {id: "note"}, direction: UP}
- tapOn: {id: "note"}
- inputText: "Half a sentence"'
open "$(order code)"
flow 2-pair '- runFlow:
    when:
      visible: "Open"
    commands:
      - tapOn: "Open"
- extendedWaitUntil: {visible: "Go on only if.*", timeout: 15000}
- takeScreenshot: 3-link
- tapOn: "Connect"
- extendedWaitUntil: {visible: "Does your computer show the same number.*", timeout: 15000}
- takeScreenshot: 4-number'
echo "allowed: $(order allow)"
flow 3-due '- assertVisible: "Half a sentence"
- extendedWaitUntil: {visible: "Water the garden.*", timeout: 20000}
- takeScreenshot: 5a-paired
- scrollUntilVisible: {element: "Send the parcel.*"}
- assertVisible: "Today"
- takeScreenshot: 5-due'
echo "notes: $(order notes)"
order off; restart
flow 4-offline '- extendedWaitUntil: {visible: "Half a sentence", timeout: 20000}
- tapOn: {id: "note"}
- eraseText
- inputText: "In a tunnel #train"
- tapOn: "Save"
- scrollUntilVisible: {element: "Waiting on this phone: 1"}
- extendedWaitUntil: {visible: "Your computer cannot be reached.*", timeout: 40000}
- takeScreenshot: 6-offline'
restart
flow 4b-restart '- scrollUntilVisible: {element: "In a tunnel"}'
order on
restart
flow 5-back '- extendedWaitUntil: {visible: "Settings", timeout: 30000}
- extendedWaitUntil: {notVisible: "Waiting on this phone.*", timeout: 30000}
- takeScreenshot: 7-back'
echo "notes: $(order notes)"
if [ "$system" = android ]; then
  adb shell "am start -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.SUBJECT 'A page about herons' --es android.intent.extra.TEXT 'https://birds.example/heron' dev.solum.phone"
else
  xcrun simctl openurl booted "$PAGE"; sleep 8
  printf 'appId: com.apple.mobilesafari\n---\n- tapOn: {point: "89%%,70%%"}\n- takeScreenshot: 8a-safari\n- tapOn: {point: "85%%,93%%"}\n- takeScreenshot: 8b-menu\n- tapOn: {text: "Share.*", optional: true}\n- takeScreenshot: 8c-sheet\n- tapOn: {text: "Solum", optional: true}\n- tapOn: {text: "More", optional: true}\n- takeScreenshot: 8d-more\n- tapOn: {text: "Solum", optional: true}\n' > /tmp/share.yaml
  (cd "$out" && maestro test /tmp/share.yaml)
fi
flow 6-share '- extendedWaitUntil: {visible: "Save in Solum", timeout: 15000}
- takeScreenshot: 8-share
- tapOn: "Save"
- extendedWaitUntil: {notVisible: "Save in Solum", timeout: 10000}'
sleep 3; echo "notes: $(order notes)"
order end; echo
restart
flow 7-ended '- extendedWaitUntil: {visible: "This computer does not let.*", timeout: 20000}
- assertNotVisible: "Water the garden.*"
- takeScreenshot: 9-ended'
if [ "$system" = ios ]; then
  xcrun simctl ui booted appearance dark; xcrun simctl ui booted content_size accessibility-extra-large
  xcrun simctl terminate booted dev.solum.phone; device=$(xcrun simctl list devices booted -j | grep -o '"udid" : "[^"]*"' | head -1 | cut -d'"' -f4)
  xcrun simctl spawn booted defaults write "Apple Global Domain" AppleLanguages -array ko-KR; xcrun simctl spawn booted defaults write "Apple Global Domain" AppleLocale ko_KR
  xcrun simctl shutdown "$device"; xcrun simctl boot "$device"; xcrun simctl bootstatus "$device" | tail -1
  xcrun simctl launch booted dev.solum.phone; sleep 8; xcrun simctl io booted screenshot "$out/10-ko-dark-large.png"
else
  adb shell cmd uimode night yes; adb shell settings put system font_scale 1.8; adb shell am force-stop dev.solum.phone
  adb shell cmd locale set-app-locales dev.solum.phone --locales ko-KR; adb shell am start -W dev.solum.phone/.MainActivity; sleep 6; adb exec-out screencap -p > "$out/10-ko-dark-large.png"
  adb logcat -d | grep -iE "solum_device_|solum_pair_|In a tunnel|herons" | head -5
fi
IFS=$'\n'; for p in $(find "$out" "$HOME/.maestro/tests" -name "*.png" | sort); do
  name=$(basename "$p" .png | tr -cd 'A-Za-z0-9.-'); small=/tmp/$name.jpg
  if [ "$system" = ios ]; then sips -Z 760 -s format jpeg -s formatOptions 45 "$p" --out "$small" > /dev/null; else convert "$p" -resize x760 -quality 45 "$small"; fi
  echo "PIC $name $(base64 < "$small" | tr -d '\n')"
done
exit $failed
