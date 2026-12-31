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
[ "$system" = ios ] && xcrun simctl privacy booted grant microphone dev.solum.phone
look() { xcrun simctl io booted screenshot "$out/$1.png" > /dev/null 2>&1; }
flow 2-pair '- runFlow:
    when:
      visible: "Open"
    commands:
      - tapOn: "Open"
- extendedWaitUntil: {visible: "Go on only if.*", timeout: 15000}
- repeat:
    times: 4
    while:
      notVisible: "Does your computer show the same number.*"
    commands:
      - tapOn: {text: "Connect", optional: true}
      - extendedWaitUntil: {visible: "Does your computer show the same number.*|Your computer cannot be reached.*", timeout: 45000}
- assertVisible: "Does your computer show the same number.*"'
echo "allowed: $(order allow)"
flow 3-due '- extendedWaitUntil: {visible: "Water the garden", timeout: 60000}'
order reads
# What the app says when it ends by itself.
crashes() { sleep 6; ls -t ~/Library/Logs/DiagnosticReports/ 2> /dev/null | grep -i solum | head -3 | while read -r f; do echo "CRASH $f"; python3 - "$HOME/Library/Logs/DiagnosticReports/$f" <<'PY'
import json,sys
head,_,body=open(sys.argv[1]).read().partition("\n")
r=json.loads(body); print(r.get("exception"),r.get("termination"),str(r.get("asi"))[:1500])
t=[t for t in r["threads"] if t.get("triggered")][0]
for f in t["frames"][:22]: print("  ",r["usedImages"][f["imageIndex"]].get("name"),f.get("symbol"))
PY
done; }
since=$(date "+%Y-%m-%d %H:%M:%S")
for what in Records Speak; do
  restart; sleep 6
  (for i in $(seq 1 25); do look "$what-$i"; sleep 2; done) & 
  flow "press-$what" "- tapOn: {text: \"$what.*\", retryTapIfNoChange: false}"
  wait; echo "pid after $what: $(xcrun simctl spawn booted launchctl list | grep dev.solum)"; crashes
done
xcrun simctl spawn booted log show --start "$since" --predicate 'process == "Solum" AND (messageType == error OR messageType == fault OR subsystem == "com.facebook.react.log")' --style compact 2> /dev/null | grep -v "nw_\|CFNetwork\|boringssl" | tail -60 | cut -c1-400
IFS=$'\n'; for p in $(find "$out" "$HOME/.maestro/tests" -name "*.png" | sort); do
  name=$(basename "$p" .png | tr -cd 'A-Za-z0-9.-'); small=/tmp/$name.jpg
  if [ "$system" = ios ]; then sips -Z 760 -s format jpeg -s formatOptions 45 "$p" --out "$small" > /dev/null; else convert "$p" -resize x760 -quality 45 "$small"; fi
  echo "PIC $name $(base64 < "$small" | tr -d '\n')"
done
exit $failed
