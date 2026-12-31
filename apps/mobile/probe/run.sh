#!/bin/bash
# run.sh <ios|android>: the whole way of a person, with pictures.
set -u
system=$1; out=$PWD/probe-out; mkdir -p "$out"; failed=0
order() { curl -s "http://127.0.0.1:9500/$1"; }
flow() { echo "== $1"; printf 'appId: dev.solum.phone\n---\n%s\n' "$(sed -E 's/- takeScreenshot: (.*)/- takeScreenshot: {path: "\1", optional: true}/' <<< "$2")" > "/tmp/$1.yaml"; (cd "$out" && maestro test "/tmp/$1.yaml") || { echo "FLOW FAILED: $1"; failed=1; }; }
open() { if [ "$system" = ios ]; then xcrun simctl openurl booted "$1"; else adb shell "am start -W -a android.intent.action.VIEW -d '$1' dev.solum.phone"; fi; }
restart() { if [ "$system" = ios ]; then xcrun simctl terminate booted dev.solum.phone 2> /dev/null; xcrun simctl launch booted dev.solum.phone > /dev/null; else adb shell am force-stop dev.solum.phone; adb shell am start -W dev.solum.phone/.MainActivity > /dev/null; fi; sleep 2; }
restart
open "$(order code)"
flow 2-pair '- runFlow:
    when:
      visible: "Open"
    commands:
      - tapOn: "Open"
- extendedWaitUntil: {visible: "Go on only if.*", timeout: 15000}
- tapOn: "Connect"
- extendedWaitUntil: {visible: "Does your computer show the same number.*", timeout: 15000}'
echo "allowed: $(order allow)"
flow 3-lists '- extendedWaitUntil: {visible: "Water the garden", timeout: 20000}
- takeScreenshot: b1-due
- tapOn: "Water the garden"
- scrollUntilVisible: {element: ".*Flight to Oslo"}
- takeScreenshot: b2-ahead'
sleep 2; echo "tasks: $(order tasks)"
restart
flow 4-remind '- extendedWaitUntil: {visible: "Settings", timeout: 20000}
- tapOn: "Settings"
- scrollUntilVisible: {element: "Tell me on this phone"}
- takeScreenshot: b3-settings
- tapOn: "Tell me on this phone"
- runFlow:
    when:
      visible: "Allow"
    commands:
      - tapOn: "Allow"
- extendedWaitUntil: {visible: "Turn off", timeout: 10000}
- takeScreenshot: b4-on'
echo "rings at $(order soon)"; restart; sleep 6
if [ "$system" = ios ]; then xcrun simctl launch booted com.apple.Preferences > /dev/null; else adb shell input keyevent KEYCODE_HOME; adb shell dumpsys alarm | grep -A4 "dev.solum.phone" | head -12; fi
if [ "$system" = ios ]; then for i in $(seq 1 24); do sleep 5; xcrun simctl io booted screenshot "/tmp/ring.png" > /dev/null 2>&1; [ $(( i % 2 )) = 0 ] && cp /tmp/ring.png "$out/b5-ring-$i.png"; done; else sleep 110; fi
if [ "$system" = android ]; then adb shell cmd statusbar expand-notifications; sleep 2; fi
flow 5-rings '- takeScreenshot: b5-rings
- runFlow:
    when:
      visible: "Done"
    commands:
      - tapOn: "Done"'
sleep 5; echo "tasks: $(order tasks)"
[ "$system" = android ] && adb shell cmd statusbar collapse
restart
flow 6-chat '- extendedWaitUntil: {visible: "Chat", timeout: 20000}
- tapOn: "Chat"
- extendedWaitUntil: {visible: ".*answers here.*", timeout: 20000}
- takeScreenshot: b6-chat
- tapOn: {id: "question"}
- inputText: "What is a heron?"
- takeScreenshot: b7-typed
- tapOn: "Send message"
- extendedWaitUntil: {visible: "Herons", timeout: 20000}
- takeScreenshot: b8-writes
- extendedWaitUntil: {visible: ".*bent neck.*", timeout: 20000}
- extendedWaitUntil: {notVisible: "Stop", timeout: 20000}
- takeScreenshot: b9-done'
echo "chat: $(order chat)"
if [ "$system" = ios ]; then xcrun simctl addmedia booted "$out/b9-done.png" 2> /dev/null || xcrun simctl addmedia booted assets/icon.png; else adb push assets/icon.png /sdcard/Pictures/heron.png > /dev/null; adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/heron.png > /dev/null; adb shell content call --uri content://media --method scan_volume --arg external_primary > /dev/null; fi
restart
flow 7-photo '- extendedWaitUntil: {visible: "Add photos", timeout: 20000}
- tapOn: "Add photos"'
sleep 4
if [ "$system" = android ]; then
  # The picker belongs to the system, and there Maestro sees nothing.
  touch() { adb shell uiautomator dump /sdcard/ui.xml > /dev/null; adb exec-out cat /sdcard/ui.xml | tr '>' '\n' | grep -E "$1" | head -1 | sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/' | { read -r a b c d; echo "touch $1: $a $b $c $d"; adb shell input tap $(((a + c) / 2)) $(((b + d) / 2)); }; sleep 2; }
  adb exec-out screencap -p > "$out/c1-picker.png"; touch 'content-desc="(Photo|Media)[^"]*"'; adb exec-out screencap -p > "$out/c2-chosen.png"; touch '(text|content-desc)="(Add|Done)'; sleep 3
else flow 7b-pick '- takeScreenshot: c1-picker
- tapOn: {id: "PXGGridLayout-Info", index: 0, optional: true}
- tapOn: {point: "17%,48%", optional: true}
- takeScreenshot: c2-chosen
- tapOn: {point: "93%,15%"}'; fi
sleep 3
flow 7c-send '- takeScreenshot: c3-back
- tapOn: {id: "note"}
- inputText: "At the lake #trip"
- tapOn: "Save"'
sleep 6; echo "notes: $(order notes)"
if [ "$system" = ios ]; then xcrun simctl io booted screenshot "$out/c4-sent.png"; else adb exec-out screencap -p > "$out/c4-sent.png"; adb logcat -d | grep -E "ReactNativeJS|AndroidRuntime" | tail -20; fi
restart
flow 8-speak '- extendedWaitUntil: {visible: "Speak.*", timeout: 20000}
- tapOn: "Speak.*"
- runFlow:
    when:
      visible: "While using the app|Allow|OK"
    commands:
      - tapOn: "While using the app|Allow|OK"
- extendedWaitUntil: {visible: "Recording: 0:0[2-9]", timeout: 20000}
- takeScreenshot: d1-records
- tapOn: "Stop and save"
- extendedWaitUntil: {visible: "Saved on.*", timeout: 15000}
- takeScreenshot: d2-saved'
sleep 5; echo "notes: $(order notes)"
left() { if [ "$system" = android ]; then adb root > /dev/null; sleep 3; adb wait-for-device; adb shell "cd /data/data/dev.solum.phone && find cache/ImagePicker cache/Audio cache/ExpoAudio files/waiting -type f; echo end"; else (cd "$(xcrun simctl get_app_container booted dev.solum.phone data)" && find Library/Caches/ImagePicker Library/Caches/ExpoAudio Documents/waiting -type f; echo end); fi 2>&1; }
echo "left: $(left)"
echo "$(order reads)"
restart
flow 9-find '- extendedWaitUntil: {visible: "Records", timeout: 20000}
- tapOn: "Records"
- extendedWaitUntil: {visible: ".*Herons.*", timeout: 20000}
- takeScreenshot: e1-list
- tapOn: {id: "find"}
- inputText: "grey"
- extendedWaitUntil: {notVisible: ".*Water the garden.*", timeout: 15000}
- takeScreenshot: e2-found
- tapOn: ".*Herons.*"
- extendedWaitUntil: {visible: "They are.*", timeout: 15000}
- takeScreenshot: e3-one
- tapOn: "Edit.*"
- tapOn: {id: "title"}
- eraseText
- inputText: "Herons of the lake"
- takeScreenshot: e4-edit'
order off
flow 9b-save '- scrollUntilVisible: {element: "Save"}
- tapOn: "Save"
- extendedWaitUntil: {visible: "Your change goes.*", timeout: 15000}
- takeScreenshot: e5-waits'
order on; echo "$(order other)"; restart
flow 9c-both '- extendedWaitUntil: {visible: "Records", timeout: 20000}
- tapOn: "Records"
- extendedWaitUntil: {visible: "Changed on both sides.*", timeout: 20000}
- tapOn: "Changed on both sides.*"
- extendedWaitUntil: {visible: "Take the one of this phone", timeout: 15000}
- takeScreenshot: e6-both
- tapOn: "Take the one of this phone"
- extendedWaitUntil: {notVisible: "Take the one of this phone", timeout: 15000}
- takeScreenshot: e7-chosen'
sleep 3; echo "heron: $(order heron)"
IFS=$'\n'; for p in $(find "$out" "$HOME/.maestro/tests" -name "*.png" | sort); do
  name=$(basename "$p" .png | tr -cd 'A-Za-z0-9.-'); small=/tmp/$name.jpg
  if [ "$system" = ios ]; then sips -Z 760 -s format jpeg -s formatOptions 45 "$p" --out "$small" > /dev/null; else convert "$p" -resize x760 -quality 45 "$small"; fi
  echo "PIC $name $(base64 < "$small" | tr -d '\n')"
done
exit $failed
