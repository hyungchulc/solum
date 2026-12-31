import json, os, subprocess, sys, threading, time, urllib.request, glob
copy, sha, repo, token = sys.argv[1], os.environ["GITHUB_SHA"], os.environ["GITHUB_REPOSITORY"], os.environ["TOKEN"]
number = [0]
def post(text, n, at):
    body = json.dumps({"state": "pending", "context": f"hang/{copy}/{n:03}/{at:02}", "description": text or "-"}).encode()
    request = urllib.request.Request(f"https://api.github.com/repos/{repo}/statuses/{sha}", body, {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"})
    try: urllib.request.urlopen(request, timeout=20).read()
    except Exception as error: print("not said:", error, flush=True)
def say(text):
    number[0] += 1
    n = number[0]
    print(text, flush=True)
    text = text.replace("\n", " | ")[:1300]
    for at in range(0, max(1, len(text)), 135): threading.Thread(target=post, args=(text[at:at + 135], n, at // 135), daemon=True).start()
def ask(name, command):
    def work():
        try:
            out = subprocess.run(command, shell=True, capture_output=True, text=True)
            say(f"{name}: " + out.stdout + out.stderr)
        except Exception as error: say(f"{name}: {error}")
    threading.Thread(target=work, daemon=True).start()
os.chdir("native/managed-launch")
which = "earlier" if copy in "123" else "owned"
state = {"round": 0, "phase": "", "since": time.time()}
def runs():
    for round in range(1, 61):
        for phase, command in (("touch", f"touch tests/{which}.rs"), ("build", f"cargo test --locked --no-run --test {which}"), ("run", f"cargo test --locked --test {which}")):
            state.update(round=round, phase=phase, since=time.time())
            with open("/tmp/out.txt", "w") as out: code = subprocess.run(command, shell=True, stdout=out, stderr=out, stdin=subprocess.DEVNULL).returncode
        print("round", round, code, flush=True)
    state["phase"] = "over"
threading.Thread(target=runs, daemon=True).start()
began = time.time()
while state["phase"] != "over" and time.time() - began < 480:
    time.sleep(1)
    if time.time() - state["since"] > 45:
        say(f"HANGS {which} round {state['round']} {state['phase']}: " + open("/tmp/out.txt").read()[-700:])
        ask("echo", "echo alive")
        ask("ps", "ps -axo pid,ppid,stat,etime,ucomm | egrep 'owned|earlier|cargo|syspol|amfi|XProt'")
        time.sleep(4)
        ask("new", "cp /bin/echo /tmp/echo2; codesign -s - -f /tmp/echo2 2>&1; /tmp/echo2 new program runs")
        time.sleep(4)
        ask("sample", "for p in $(pgrep 'owned|earlier' | head -5); do echo P $p; sudo -n sample $p 1 1 2>/dev/null | egrep '^ +[0-9+!:| ]+[0-9]+ ' | tail -8 | cut -c1-100; done")
        time.sleep(15)
        ask("args", "ps -axo pid,stat,command | egrep 'owned|earlier' | cut -c1-120")
        time.sleep(15)
        say("end"); time.sleep(8)
        os._exit(1)
say(f"over: {which} {state}"); time.sleep(8)
