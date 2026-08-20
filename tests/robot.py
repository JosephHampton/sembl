#!/usr/bin/env python3
# robot.py — end-to-end test driving a LIVE arc instance in the tmux window
# "arc" via injected SGR mouse + keys. Creates its own throwaway nodes on
# the far right, verifies connect / edge-label / select / group-delete, and
# removes everything it created. Never touches pre-existing content, never
# types free text unless the title bar confirms the expected input mode.
#
#   python3 tests/robot.py

import json, subprocess, sys, time
from pathlib import Path

import os
SOCK = os.environ.get("ARC_ROBOT_SOCK", "/private/tmp/tmux-501/default")
TARGET = os.environ.get("ARC_ROBOT_TARGET", "sembl")
SCENE = Path(os.environ.get("ARC_ROBOT_SCENE", Path(__file__).resolve().parent.parent / "scene.json"))

def tmux(*a):
    subprocess.run(["tmux", "-S", SOCK, *a], check=False)

def raw(seq):
    h = [f"{b:02x}" for b in ("\x1b" + seq).encode()]
    tmux("send-keys", "-t", TARGET, "-H", *h)

def key(s):
    tmux("send-keys", "-t", TARGET, "-l", s)

def click(x, y):
    raw(f"[<0;{x};{y}M"); time.sleep(0.12)
    raw(f"[<0;{x};{y}m"); time.sleep(0.3)

def dblclick(x, y):
    raw(f"[<0;{x};{y}M"); time.sleep(0.06)
    raw(f"[<0;{x};{y}m"); time.sleep(0.09)
    raw(f"[<0;{x};{y}M"); time.sleep(0.06)
    raw(f"[<0;{x};{y}m"); time.sleep(1.2)

def drop(x, y):
    raw("[<0;8;4M"); time.sleep(0.3)          # press palette slot 0
    raw(f"[<32;{x};{y}M"); time.sleep(0.3)    # drag
    raw(f"[<0;{x};{y}m"); time.sleep(2.5)     # release + settle render

def scene():
    return json.loads(SCENE.read_text())

def title():
    out = subprocess.run(["tmux", "-S", SOCK, "capture-pane", "-p", "-t", TARGET],
                         capture_output=True, text=True).stdout
    return out.split("\n")[0]

def die(msg):
    print(f"FAIL: {msg}")
    sys.exit(1)

# screen coords for a world cell (view assumed r=0 c=0 z=1; palette 22 wide)
scol = lambda wc: wc + 23
srow = lambda wr: wr + 2

# deterministic start: esc to normal mode, 0 to reset view/zoom
raw("")  # lone ESC byte
time.sleep(0.5)
key("0"); time.sleep(2)
if "arc  " not in title() and "z" in title(): die(f"could not reach normal mode/view (title: {title()[:40]!r})")

pre = scene()
pre_nodes = {n["id"] for n in pre["nodes"]}
pre_edges = len(pre["edges"])

# 1. two throwaway nodes far right
drop(170, 8)
drop(170, 26)
s = scene()
mine = [n for n in s["nodes"] if n["id"] not in pre_nodes]
if len(mine) != 2: die(f"expected 2 new nodes, got {len(mine)}")
A, B = mine
print(f"PASS drop: {A['id']} at ({A['r']},{A['c']}), {B['id']} at ({B['r']},{B['c']})")

# 2. connect A -> B
key("c"); time.sleep(0.8)
if "connect" not in title(): die("connect mode did not open")
click(scol(A["c"] + 3), srow(A["r"] + 1)); time.sleep(1.2)
click(scol(B["c"] + 3), srow(B["r"] + 1)); time.sleep(1.5)
key("c"); time.sleep(0.8)
s = scene()
edge = [e for e in s["edges"] if e["from"] == A["id"] and e["to"] == B["id"]]
if not edge: die(f"edge {A['id']}->{B['id']} missing; edges={s['edges']}")
print(f"PASS connect: {A['id']} -> {B['id']}")

# 3. label the edge (double-click its vertical mid segment)
mx = scol((A["c"] + B["c"]) // 2 + 4)
my = srow((A["r"] + B["r"]) // 2 + 2)
dblclick(mx, my)
if "label" not in title(): die(f"edge label editor did not open (title: {title()[:50]!r})")
key("sql"); time.sleep(0.4)
tmux("send-keys", "-t", TARGET, "Enter"); time.sleep(2)
s = scene()
edge = [e for e in s["edges"] if e["from"] == A["id"] and e["to"] == B["id"]]
if not edge or edge[0].get("label") != "sql": die(f"edge label not saved: {edge}")
print("PASS edge label: 'sql'")

# 4. free text: t, click, type, verify, delete via x-mode
pre_texts = len(scene().get("texts", []))
key("t"); time.sleep(0.8)
if "text" not in title(): die("text mode did not open")
click(200, 15); time.sleep(0.8)
if "label" not in title(): die(f"text editor did not open (title: {title()[:50]!r})")
key("db tier"); time.sleep(0.4)
tmux("send-keys", "-t", TARGET, "Enter"); time.sleep(2)
s = scene()
if not s.get("texts") or s["texts"][-1]["text"] != "db tier": die(f"text not saved: {s.get('texts')}")
tpos = s["texts"][-1]
print(f"PASS text: 'db tier' at ({tpos['r']},{tpos['c']})")

# 4b. click the text to focus it, '+' twice = font size 16 -> 22
click(scol(tpos["c"] + 1), srow(tpos["r"])); time.sleep(0.8)
key("+"); time.sleep(1.2)
key("+"); time.sleep(1.2)
s = scene()
if s["texts"][-1].get("size") != 22: die(f"text resize failed: {s['texts'][-1]}")
print("PASS text size: 16 -> 22 via '+'")
key("x"); time.sleep(0.8)
click(scol(tpos["c"] + 1), srow(tpos["r"])); time.sleep(1.5)
key("x"); time.sleep(0.8)
if len(scene().get("texts", [])) != pre_texts: die("text delete failed")
print("PASS text delete")

# 5. select both, group-delete
key("s"); time.sleep(0.8)
if "select" not in title(): die("select mode did not open")
click(scol(A["c"] + 3), srow(A["r"] + 1)); time.sleep(1.0)
click(scol(B["c"] + 3), srow(B["r"] + 1)); time.sleep(1.0)
key("x"); time.sleep(2)
key("s"); time.sleep(0.8)
s = scene()
left = [n for n in s["nodes"] if n["id"] in (A["id"], B["id"])]
dangling = [e for e in s["edges"] if e["from"] in (A["id"], B["id"]) or e["to"] in (A["id"], B["id"])]
if left or dangling: die(f"group delete incomplete: nodes={left} edges={dangling}")
if len(s["edges"]) != pre_edges or {n["id"] for n in s["nodes"]} != pre_nodes:
    die("pre-existing content changed!")
print("PASS select + group delete; pre-existing content untouched")
print("ALL PASS")
