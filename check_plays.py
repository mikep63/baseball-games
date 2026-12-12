#!/usr/bin/env python3
"""Check the play reader against Retrosheet's own decoding of the same plays.

    python3 check_plays.py              # the newest seasons and a spread back to 1925
    python3 check_plays.py 2026 1975    # just these seasons
    python3 check_plays.py --refresh    # download the parsed files again

The English in the play-by-play is written by describePlay in static/app.js
(and its Swift port in baseball-games-ios), from the shorthand alone. Nothing
in the build tests it against the plays themselves: a misread loads without
complaint and is only wrong on the page. Two checks here do:

1. Every distinct play in retro.sqlite must read. One that the reader declines
   shows as shorthand on the page; that is honest, but after a release it
   usually means the notation grew.

2. Every runner's move must land where Retrosheet says it did. Retrosheet
   publishes its own decoding of each season, one row per play with each
   runner's position before and after (retrosheet.org/downloads/plays.html).
   For every move after the full stop -- "1X2(4E6)", "BX3(865)(E8)" -- the
   sentence says out, scored, or reached a base, and that is compared with
   where Retrosheet put the man. This is how the reader was found calling
   9,138 runners out whom an error had saved.

Runners stranded by the third out, or by a game ending, vanish from the
parsed file's bases without being out, so those are skipped rather than
counted. The parsed files are about 7 MB a season zipped and are kept under
data/parsed/, which is not in git.

Exits 1 if any play is unread or any move disagrees.
"""
import argparse
import csv
import io
import itertools
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "data", "parsed")
URL = "https://www.retrosheet.org/downloads/plays/%dplays.zip"
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"
SPREAD = [1925, 1940, 1955, 1965, 1975, 1985, 1995, 2005, 2015, 2020]
BASE = {"first": "1", "second": "2", "third": "3", "home": "H"}


def parsed_rows(year, refresh):
    """The season's parsed plays, downloaded once and read from the zip."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, "%dplays.zip" % year)
    if refresh or not os.path.exists(path):
        req = urllib.request.Request(URL % year, headers={"User-Agent": "baseball-games-checker"})
        with urllib.request.urlopen(req) as resp, open(path + ".part", "wb") as out:
            out.write(resp.read())
        os.replace(path + ".part", path)
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.endswith(".csv"))
        with z.open(name) as f:
            yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8"))


def where_runners_went(rows):
    """event -> {source base: "1"/"2"/"3"/"H"/"out"}, merged across every
    play with that shorthand; a runner whose fate can't be seen is left out."""
    seen = {}
    conflicts = set()
    prev = None
    for row in itertools.chain(rows, [None]):
        if prev is not None:
            ended = prev["outs_post"] == "3" or row is None or row["gid"] != prev["gid"]
            fate = seen.setdefault(prev["event"], {})
            for src, pid, run in (("B", prev["batter"], prev["run_b"]),
                                  ("1", prev["br1_pre"], prev["run1"]),
                                  ("2", prev["br2_pre"], prev["run2"]),
                                  ("3", prev["br3_pre"], prev["run3"])):
                if not pid:
                    continue
                if run:
                    got = "H"
                else:
                    on = [b for b in "123" if prev["br%s_post" % b] == pid]
                    got = on[0] if on else (None if ended else "out")
                if got is None:
                    continue
                if fate.setdefault(src, got) != got:
                    conflicts.add(prev["event"])
        prev = row
    for ev in conflicts:   # the same shorthand, two outcomes: nothing to test
        seen.pop(ev, None)
    return seen


def run_reader(events):
    """describePlay on every event, and describeAdvances on every move."""
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "events.json")
        with open(src, "w") as f:
            json.dump(events, f)
        out = subprocess.run([JSC, os.path.join(HERE, "check_plays.js"), "--", HERE, src],
                             capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def outcome(sentence, src):
    """What a move's sentence claims: "out", "H", or the base reached."""
    if sentence == "":
        return src                       # "3-3": stayed put
    if re.search(r"\b(out at|caught stealing)\b", sentence):
        return "out"
    if re.search(r"\b(scored|stole home)\b", sentence):
        return "H"
    m = re.search(r"\b(?:to|stole|safe at) (first|second|third)\b", sentence)
    return BASE[m.group(1)] if m else "?"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("seasons", nargs="*", type=int)
    ap.add_argument("--refresh", action="store_true", help="download the parsed files again")
    args = ap.parse_args()
    if not os.path.exists(os.path.join(HERE, "retro.sqlite")):
        sys.exit("No retro.sqlite -- run build_db.py first.")
    db = sqlite3.connect(os.path.join(HERE, "retro.sqlite"))
    last = db.execute("SELECT MAX(season) FROM game").fetchone()[0]
    seasons = args.seasons or SPREAD + [last - 2, last - 1, last]
    stored = [e for (e,) in db.execute("SELECT DISTINCT event FROM play WHERE event <> ''")]

    fates = {}
    for y in sorted(set(seasons)):
        print("reading %d's parsed plays" % y, flush=True)
        for ev, fate in where_runners_went(parsed_rows(y, args.refresh)).items():
            have = fates.setdefault(ev, {})
            if any(have.get(k, v) != v for k, v in fate.items()):
                have["conflict"] = True
            have.update(fate)

    events = sorted(set(stored) | set(fates))
    read = run_reader(events)

    unread = [e for e in stored if not read[e]["known"]]
    print("\n1. %d distinct plays in retro.sqlite, %d unread" % (len(stored), len(unread)))
    for e in unread[:20]:
        print("     " + e)

    checked = 0
    wrong = Counter()
    examples = defaultdict(list)
    for ev, fate in fates.items():
        if fate.get("conflict"):
            continue
        for move, sentence in read[ev]["moves"]:
            want = fate.get(move[:1])
            if want is None:
                continue
            checked += 1
            got = "unread" if sentence is None else outcome(sentence, move[:1])
            if got != want:
                key = "Retrosheet %s, we say %s" % (want, got)
                wrong[key] += 1
                if len(examples[key]) < 3:
                    examples[key].append("%s  (%s: %s)" % (ev, move, sentence))
    print("\n2. %d runner moves in %s checked, %d disagree"
          % (checked, ", ".join(map(str, sorted(set(seasons)))), sum(wrong.values())))
    for key, n in wrong.most_common():
        print("   %6d  %s" % (n, key))
        for x in examples[key]:
            print("           " + x)
    sys.exit(1 if unread or wrong else 0)


if __name__ == "__main__":
    main()
