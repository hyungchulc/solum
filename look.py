import json, os, re, subprocess, sys, time, urllib.request
copy, sha, repo, token = sys.argv[1], os.environ["GITHUB_SHA"], os.environ["GITHUB_REPOSITORY"], os.environ["TOKEN"]
def post(text):
    body = json.dumps({"state": "pending", "context": f"now/{copy}", "description": text[:138]}).encode()
    for _ in range(3):
        try: urllib.request.urlopen(urllib.request.Request(f"https://api.github.com/repos/{repo}/statuses/{sha}", body, {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}), timeout=20).read(); return
        except Exception as error: print("not said:", error, flush=True); time.sleep(1)
os.chdir("native/managed-launch")
out = subprocess.run("cargo test --locked --no-run 2>&1", shell=True, capture_output=True, text=True).stdout
programs = re.findall(r"\((\S*target/debug/deps/\S+)\)", out)
tests = []
for program in programs:
    listed = subprocess.run([os.path.join(os.getcwd(), program), "--list"], capture_output=True, text=True).stdout
    ignored = subprocess.run([os.path.join(os.getcwd(), program), "--list", "--ignored"], capture_output=True, text=True).stdout
    tests += [(program, name) for name in re.findall(r"^(\S+): test$", listed, re.M) if name + ": test" not in ignored]
post(f"{len(programs)} programs, {len(tests)} tests")
began, round = time.time(), 0
while time.time() - began < 420:
    round += 1
    if copy in "12":
        # As CI does it: all at the same time.
        for program in programs:
            post(f"round {round} all of {program.split('/')[-1]}")
            subprocess.run([program], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        for program, name in tests:
            post(f"round {round} {program.split('/')[-1].split('-')[0]} {name}")
            subprocess.run([program, "--exact", name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
post(f"over after {round} rounds")
