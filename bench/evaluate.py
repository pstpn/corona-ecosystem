"""Compare exact term routing with the same-size MD5 baseline on a local corpus."""

import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

from corpus import read_rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pairs", type=Path)
    parser.add_argument("--train", type=int, default=9000)
    parser.add_argument("--test", type=int, default=1000)
    parser.add_argument("--source", choices=("queries", "content"), default="queries")
    args = parser.parse_args()
    queries, docs = {}, {}
    total = args.train + args.test
    if min(args.train, args.test) < 1:
        parser.error("Counts must be positive.")
    for row in read_rows(args.pairs, ["query", "doc_id", "doc_text"]):
        query = " ".join(row["query"].split())
        if query not in queries and len(queries) >= total:
            break
        queries[query] = True
        docs[row["doc_id"]] = " ".join(row["doc_text"].split())
    if len(queries) < total:
        raise ValueError("Not enough unique queries for this split.")
    keys = list(queries)
    training = keys[: args.train] if args.source == "queries" else []
    evaluation = keys[args.train :]
    file = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)
        program = path / "measure.rs"
        program.write_text(
            (file.parent / "search/lib.rs").read_text() + "\n" + (file / "routing.rs").read_text()
        )
        subprocess.run(
            ["rustc", "--edition=2021", "-O", str(program), "-o", str(path / "measure")], check=True
        )
        payload = (
            "\n".join([str(len(training)), str(len(docs)), *training, *docs.values(), *evaluation])
            + "\n"
        )
        run = subprocess.run(
            [str(path / "measure")], input=payload, text=True, capture_output=True, check=True
        )
        lines = run.stdout.splitlines()
        shards, terms, sets, replicas, max_shard, rows = map(int, lines[0].split())
        assert len(lines) == len(evaluation) + 1
        counts = []
        for line in lines[1:]:
            probes, matched, words = line.split("\t")
            baseline = len(
                {
                    int.from_bytes(hashlib.md5(w.encode(), usedforsecurity=False).digest(), "big")
                    % shards
                    for w in words.split()
                }
            )
            counts.append((int(probes), baseline, int(matched)))
        denom = len(counts)
        fan = sum(v[0] for v in counts)
        base = sum(v[1] for v in counts)
        report = {
            "training_source": args.source,
            "training_queries": len(training),
            "documents": len(docs),
            "holdout_queries": denom,
            "graph_sets": sets,
            "terms": terms,
            "shards": shards,
            "routed_mean": fan / denom,
            "hash_mean": base / denom,
            "percent_fewer": round(100 * (base - fan) / base, 2) if base else None,
            "fewer": sum(a < b for a, b, _ in counts),
            "same": sum(a == b for a, b, _ in counts),
            "more": sum(a > b for a, b, _ in counts),
            "document_references": replicas,
            "largest_shard": max_shard,
            "term_placements": rows,
            "reference_count_and_top48_checks": denom,
            "empty_queries": sum(c == 0 for _, _, c in counts),
        }
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
