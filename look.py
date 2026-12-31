import json, os, subprocess, sys, threading, time, urllib.request
copy, sha, repo, token = sys.argv[1], os.environ["GITHUB_SHA"], os.environ["GITHUB_REPOSITORY"], os.environ["TOKEN"]
number = [0]
def say(text):
    number[0] += 1
    n = number[0]
    print(text, flush=True)
    for at in range(0, max(1, min(len(text), 1400)), 135):
        body = json.dumps({"state": "pending", "context": f"hang/{copy}/{n:03}/{at//135:02}", "description": text[at:at + 135].replace("\n", " | ") or "-"}).encode()
        request = urllib.request.Request(f"https://api.github.com/repos/{repo}/statuses/{sha}", body, {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"})
        try: urllib.request.urlopen(request, timeout=20).read()
        except Exception as error: print("not said:", error, flush=True)
def ask(name, command, cut=lambda text: text):
    def work():
        try:
            out = subprocess.run(command, shell=True, capture_output=True, text=True)
            say(f"{name}: " + cut(out.stdout + out.stderr))
        except Exception as error: say(f"{name}: {error}")
    threading.Thread(target=work, daemon=True).start()
os.chdir("native/managed-launch")
for round in range(1, 41):
    subprocess.run("cargo clean -p solum-managed-launch", shell=True, capture_output=True)
    out = open("/tmp/out.txt", "w")
    child = subprocess.Popen(["cargo", "test", "--locked"], stdout=out, stderr=out, stdin=subprocess.DEVNULL)
    began = time.time()
    while child.poll() is None and time.time() - began < 90: time.sleep(0.5)
    if child.poll() is not None:
        print("round", round, child.returncode, int(time.time() - began), flush=True)
        if child.returncode: say(f"round {round} failed: " + "; ".join(l for l in open("/tmp/out.txt").read().split("\n") if "FAILED" in l or "panicked" in l))
        continue
    text = open("/tmp/out.txt").read().split("Running")[-1]
    say(f"HANGS in round {round}: " + text[-900:].replace(" ... ok", "+").replace("test ", ""))
    ask("echo", "echo alive")
    ask("ps-short", "ps -axo pid,ppid,stat,etime,ucomm | egrep 'owned|earlier|cargo|sh$|syspol|amfi|XProt|sleep'")
    time.sleep(3)
    ask("pgrep", "pgrep -l 'owned|earlier'")
    ask("new-exec", "cp /bin/echo /tmp/echo2 && codesign -s - -f /tmp/echo2 2>&1; /tmp/echo2 new program runs")
    time.sleep(3)
    ask("sample", "for p in $(pgrep 'owned|earlier' | head -6); do echo P $p; sudo -n sample $p 1 1 2>/dev/null | egrep '^ +[0-9+!:| ]+[0-9]+ ' | tail -9 | cut -c1-110; done")
    time.sleep(6)
    ask("syspolicyd", "sudo -n sample syspolicyd 1 1 2>/dev/null | egrep '^ +[0-9+!:| ]+[0-9]+ ' | tail -6 | cut -c1-110")
    time.sleep(12)
    ask("ps-long", "ps -axo pid,stat,command | egrep 'owned|earlier' | cut -c1-150")
    time.sleep(15)
    say("end")
    os._exit(1)
say("no hang in 40 rounds")
