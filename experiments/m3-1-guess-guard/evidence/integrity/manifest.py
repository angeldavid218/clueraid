"""Writes or checks SHA-256 manifests of the work that M3.1 must leave untouched.

usage: python3 manifest.py write|check   (run from experiments/m3-1-guess-guard)
"""
import hashlib, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
SKIP_DIRS = {"target", "node_modules", "keys", ".git"}
SETS = {
    "m3_tree": ["experiments/m3-sanitize"],
    "m3_binaries": [
        "experiments/m3-sanitize/target/deploy/m3_sanitize.so",
        "experiments/m3-sanitize/target/idl/m3_sanitize.json",
        "experiments/m3-sanitize/adversary/target/deploy/m3_adversary.so",
    ],
    "earlier_experiments": ["experiments/m1-refund", "experiments/m2-forge", "spikes"],
    "docs": ["docs/architecture", "docs/milestones"],
}

def files(path):
    full = os.path.join(ROOT, path)
    if os.path.isfile(full):
        yield path
        return
    for base, dirs, names in os.walk(full):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(names):
            yield os.path.relpath(os.path.join(base, name), ROOT)

def digest(path):
    h = hashlib.sha256()
    with open(os.path.join(ROOT, path), "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def current(name):
    return {p: digest(p) for root in SETS[name] for p in files(root)}

mode = sys.argv[1]
status = 0
for name in SETS:
    out = os.path.join(HERE, f"{name}_before.sha256")
    now = current(name)
    if mode == "write":
        with open(out, "w") as f:
            for p in sorted(now):
                f.write(f"{now[p]}  {p}\n")
        print(name, len(now), "files")
    else:
        before = dict(reversed(line.rstrip("\n").split("  ", 1)) for line in open(out))
        changed = sorted(p for p in before if now.get(p) != before[p])
        added = sorted(p for p in now if p not in before)
        print(name, len(before), "files;", "changed:", changed, "added:", added)
        if changed or (added and name != "docs"):
            status = 1
sys.exit(status)
