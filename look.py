import json, os, re, subprocess, sys, time, urllib.request
copy, sha, repo, token = sys.argv[1], os.environ["GITHUB_SHA"], os.environ["GITHUB_REPOSITORY"], os.environ["TOKEN"]
def post(text):
    body = json.dumps({"state": "pending", "context": f"now/{copy}", "description": text[:138]}).encode()
    for _ in range(3):
        try: urllib.request.urlopen(urllib.request.Request(f"https://api.github.com/repos/{repo}/statuses/{sha}", body, {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}), timeout=20).read(); return
        except Exception as error: print("not said:", error, flush=True); time.sleep(1)
os.chdir("native/managed-launch")
out = subprocess.run("cargo test --locked --no-run 2>&1", shell=True, capture_output=True, text=True).stdout
programs = re.findall(r"\((\S*target/debug/\S+)\)", out)
tests = []
for program in programs:
    listed = subprocess.run([os.path.join(os.getcwd(), program), "--list"], capture_output=True, text=True).stdout
    ignored = subprocess.run([os.path.join(os.getcwd(), program), "--list", "--ignored"], capture_output=True, text=True).stdout
    tests += [(program, name) for name in re.findall(r"^(\S+): test$", listed, re.M) if name + ": test" not in ignored]
post(f"{len(programs)} programs, {len(tests)} tests")
program = next(p for p in programs if "/earlier-" in p)
skip = {"1": ["never_ends"], "2": ["kills_one"], "3": ["ends_a_service"], "4": [], "5": ["never_ends", "kills_one"]}[copy]
words = [word for name in skip for word in ("--skip", name)]
import threading
state = {"since": time.time(), "round": 0}
def watch():
    while True:
        time.sleep(10)
        if time.time() - state["since"] > 25:
            post(f"HANGS without {skip} round {state['round']}: " + open("/tmp/out.txt").read()[-90:].replace("\n", "|")); time.sleep(20)
threading.Thread(target=watch, daemon=True).start()
began, round = time.time(), 0
while time.time() - began < 200:
    round += 1; state.update(since=time.time(), round=round)
    if round % 10 == 1: post(f"round {round} without {skip}")
    with open("/tmp/out.txt", "w") as out: subprocess.run([program, *words], stdin=subprocess.DEVNULL, stdout=out, stderr=out)
post(f"over after {round} rounds without {skip}")
