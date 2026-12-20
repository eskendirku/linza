"""Write a local JSON Lines stream for the shared feature extractor."""

import csv
import json
from pathlib import Path
from zlib import crc32

ROOT = Path(__file__).resolve().parents[1] / ".data"


def csv_rows(name):
    with (ROOT / f"{name}.csv").open(encoding="utf-8-sig", newline="") as file:
        yield from csv.DictReader(file)


def json_rows(name):
    with (ROOT / f"{name}.jsonl").open(encoding="utf-8-sig") as file:
        for line in file:
            if line.strip():
                yield json.loads(line)


def bucket(key):
    return crc32(key.strip().lower().encode("utf-8")) % 100


def partition(key):
    group = bucket(key)
    if group < 65:
        return "train"
    return "validation" if group < 82 else "test"


def records():
    for row in csv_rows("ainl-train"):
        if bucket(row["text"]) < 48:
            kind = "human" if row["label"] == "human" else "generated"
            yield "ru", "AINL-Eval", "train", kind, row["text"]
    for row in csv_rows("ainl-dev"):
        label = row["label"]
        kind = {"abstract": "human", "unknown": "unseen"}.get(label, "generated")
        split = "validation" if bucket(row["text"]) < 40 else "test"
        yield "ru", "AINL-Eval", split, kind, row["text"]

    for genre in ("scientific_texts", "essay"):
        for kind in ("human", "generated", "rewritten"):
            path = ROOT / f"ru-{genre}-{kind}.json"
            for row in json.loads(path.read_text(encoding="utf-8-sig")):
                # All variants of the same original stay together.
                split = partition(f"{genre}:{row['id']}")
                yield "ru", "Ru-hard", split, kind, row["text"]

    for name, kind in (("init", "human"), ("generation", "generated"),
                       ("polish", "rewritten"), ("fusion", "mixed")):
        for row in json_rows(f"cheat-{name}"):
            key = row["title"] or row["id"]
            if bucket(f"subset:{key}") >= 68:
                continue
            split = partition(key)
            if kind != "mixed" or split == "test":
                yield "en", "CHEAT", split, kind, row["abstract"]

    # Keep APT-Eval wholly out of fitting and threshold selection.
    for row in csv_rows("apt-original"):
        yield "en", "APT-Eval", "test", "human", row["generation"]
    for row in csv_rows("apt-edited"):
        if row["polishing_degree"] == "major":
            yield "en", "APT-Eval", "test", "rewritten", row["generation"]
        if row["polishing_degree"] == "extreme_minor":
            yield "en", "APT-Eval", "test", "lightEdit", row["generation"]


with (ROOT / "records.jsonl").open("w", encoding="utf-8", newline="\n") as file:
    for language, source, split, kind, text in records():
        if isinstance(text, str) and text.strip():
            file.write(json.dumps([language, source, split, kind, text], ensure_ascii=False) + "\n")
