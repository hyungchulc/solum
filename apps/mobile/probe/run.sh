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
flow 3-due '- extendedWaitUntil: {visible: "Water the garden", timeout: 30000}'
look() { xcrun simctl io booted screenshot "$out/$1.png" > /dev/null 2>&1; }
order reads
# A press right after a start, and one a while later.
for wait in 0 3 8; do for what in Records Settings Speak; do
  restart; sleep "$wait"; look "$what-$wait-a"
  flow "press-$what-$wait" "- tapOn: {text: \"$what.*\", retryTapIfNoChange: false}"
  look "$what-$wait-b"; sleep 3; look "$what-$wait-c"
done; done
restart; sleep 8
flow 8-speak '- extendedWaitUntil: {visible: "Speak.*", timeout: 20000}
- tapOn: {text: "Speak.*", retryTapIfNoChange: true}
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
echo "$(order reads)"
restart; sleep 8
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
order on; echo "$(order other)"; restart; sleep 8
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
