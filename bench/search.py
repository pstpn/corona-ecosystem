"""Run local search comparisons. Only aggregate values leave the child process."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess

import pyarrow.parquet as pq


def normalize(value):
    return " ".join(re.findall(r"[a-zа-яё0-9]+", str(value).lower()))


def source_rows(files, raw):
    for filename in files:
        columns = ["query", "passages"] if raw else ["query", "doc_id", "doc_text", "is_selected"]
        source = pq.ParquetFile(filename)
        for batch in source.iter_batches(batch_size=4000, columns=columns):
            for row in batch.to_pylist():
                if not raw:
                    yield row["query"], row["doc_id"], row["doc_text"], row["is_selected"]
                    continue
                q = normalize(row["query"])
                p = row["passages"]
                if not q or not p or not any(p["is_selected"]):
                    continue
                items = zip(p["passage_text"], p["is_selected"])
                seen = set()
                for text, flag in sorted(items, key=lambda pair: -int(pair[1])):
                    body = normalize(text)
                    if not body or body in seen:
                        continue
                    seen.add(body)
                    key = hashlib.md5(body.encode(), usedforsecurity=False).hexdigest()
                    yield q, key, body, bool(flag)
                    if len(seen) == 2:
                        break


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--raw", action="store_true", help="MS MARCO v2.1 train parquet in dataset order")
    parser.add_argument("--train", type=int, default=9000)
    parser.add_argument("--test", type=int, default=1000)
    parser.add_argument("--rounds", type=int, default=3)
    args = parser.parse_args()
    total = args.train + args.test
    if min(args.train, args.test, args.rounds) < 1:
        parser.error("Counts must be positive.")
    labels, documents, positions = {}, [], {}
    for q, key, body, selected in source_rows(args.files, args.raw):
        q = " ".join(q.split())
        if q not in labels and len(labels) >= total:
            break
        if key not in positions:
            positions[key] = len(documents)
            documents.append(" ".join(body.split()))
        targets = labels.setdefault(q, set())
        if selected:
            targets.add(positions[key])
    if len(labels) != total:
        raise ValueError("Insufficient unique queries for this split.")
    keys = list(labels)
    payload = dict(documents=documents, training=keys[:args.train],
                   queries=[[q, sorted(labels[q])] for q in keys[args.train:]], rounds=args.rounds)
    js = Path(__file__).with_suffix(".cjs")
    subprocess.run(["node", "--expose-gc", str(js)], input=json.dumps(payload), text=True, check=True)


if __name__ == "__main__":
    main()
