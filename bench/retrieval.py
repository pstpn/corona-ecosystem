"""Offline search study. Compare ranked row IDs without collecting search history."""

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import time
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

import duckdb
import numpy as np
import onnxruntime as rt
from tokenizers import Tokenizer

ROOT = Path(__file__).parent
FILES = {
    "minilm.onnx": "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f",
    "minilm.json": "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
    "e5.onnx": "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88",
    "e5.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
    "corpus.parquet": "4eb02499d399436d8641c1da699e09b4130f578e226c6aa6250e50889e09ff18",
    "queries.parquet": "493bf47359f588c12c2379ccef487e0145547d2139101a2f33031cf5016ae182",
    "qrels.parquet": "673e25cfc4184168e89a50ca248e51b3822f967b64500ec5589915b371a329da",
}


def elapsed(start):
    return round(1000 * (time.perf_counter() - start), 3)


def workspace():
    rows = [s.split("\t") for s in (ROOT / "queries.tsv").read_text().splitlines()]
    cases = [
        (group, line[col], {i})
        for i, line in enumerate(rows)
        for col, group in enumerate(["literal", "noisy", "paraphrase", "translation"], 1)
    ]
    return [line[0] for line in rows], cases


def quora(folder):
    with duckdb.connect() as conn:

        def load(name):
            return conn.from_parquet(str(folder / (name + ".parquet"))).fetchall()

        corpus = load("corpus")
        lookup = {str(row[0]): i for i, row in enumerate(corpus)}
        labels = {}
        for qid, doc, score in load("qrels"):
            if score > 0:
                labels.setdefault(str(qid), set()).add(lookup[str(doc)])
        cases = [("retrieval", text, labels[str(key)]) for key, text in load("queries")]
    return [row[1] for row in corpus], cases


def embedder(folder, name):
    options = rt.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    model = rt.InferenceSession(
        str(folder / (name + ".onnx")), sess_options=options, providers=["CPUExecutionProvider"]
    )
    tokenizer = Tokenizer.from_file(str(folder / (name + ".json")))
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>") or 0)
    tokenizer.enable_truncation(max_length=128)

    def encode(texts, role):
        prefix = role + ": " if name == "e5" else ""
        tokens = tokenizer.encode_batch([prefix + s for s in texts])
        ids = np.asarray([t.ids for t in tokens], dtype=np.int64)
        mask = np.asarray([t.attention_mask for t in tokens], dtype=np.int64)
        outputs = model.run(
            None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        )
        pooled = (outputs[0] * mask[:, :, None].astype(np.float32)).sum(1)
        return pooled / np.maximum(1e-8, np.linalg.norm(pooled, axis=1, keepdims=True))

    return encode


def dense(encode, texts, queries):
    encode(texts[:1], "passage")
    started = time.perf_counter()
    vectors = np.concatenate(
        [encode(texts[i : i + 16], "passage") for i in range(0, len(texts), 16)]
    )
    build = elapsed(started)
    times = []
    orders = []
    eligible = []
    for q in queries:
        started = time.perf_counter()
        scores = vectors @ encode([q], "query")[0]
        orders.append(np.argsort(-scores, kind="stable")[:48].tolist())
        times.append(elapsed(started))
        eligible.append([i for i in orders[-1] if scores[i] >= 0.42])
    return {"buildMs": build, "bytes": vectors.nbytes, **quantiles(times)}, orders, eligible


def quantiles(times):
    return {f"p{q}Ms": round(float(np.percentile(times, q)), 3) for q in (50, 95)}


def merge(sparse, dense):
    # Reciprocal rank fusion, 48 candidates per ranking. Ties use row order.
    result = []
    for a, b in zip(sparse, dense, strict=True):
        scores = {}
        for ranking in [a, b]:
            for i, doc in enumerate(ranking, 1):
                scores[doc] = scores.get(doc, 0) + 1 / (60 + i)
        result.append(sorted(scores, key=lambda d: (-scores[d], d))[:48])
    return result


def metrics(cases, ranked):
    totals = {}
    for (group, _, correct), items in zip(cases, ranked, strict=True):
        ranks = [i for i, d in enumerate(items[:10], 1) if d in correct]
        ideal = sum(1 / math.log2(i + 2) for i in range(min(len(correct), 10)))
        totals.setdefault(group, []).append(
            [
                float(1 in ranks),
                sum(i <= 5 for i in ranks) / len(correct),
                1 / ranks[0] if ranks else 0,
                sum(1 / math.log2(i + 1) for i in ranks) / ideal,
            ]
        )
    return {
        group: dict(
            zip(
                ["top1", "recall5", "mrr10", "ndcg10"],
                np.mean(rows, axis=0).round(4).tolist(),
                strict=True,
            )
        )
        for group, rows in totals.items()
    }


def study(folder, wasm, pair):
    texts, cases = pair
    queries = [s for _, s, _ in cases]
    blob = json.dumps({"documents": texts, "queries": queries}).encode()
    report = {"documents": len(texts), "queries": len(queries)}
    result = json.loads(subprocess.check_output(["node", ROOT / "retrieval.cjs", wasm], input=blob))
    report["buildMs"] = round(result["buildMs"], 3)
    for name in ["literal", "related"]:
        sparse = [q["hits"] for q in result[name]]
        report[name] = {**quantiles([q["elapsed"] for q in result[name]]), **metrics(cases, sparse)}
    for name in ["minilm", "e5"]:
        model = embedder(folder, name)
        perf, orders, eligible = dense(model, texts, queries)
        if name == "minilm" and len(texts) <= 1024:
            extended = []
            for row, candidates, query in zip(result["related"], eligible, queries, strict=True):
                count = len(set(re.findall(r"[^\W_]{2,}", query.lower())))
                primary = row["hits"]
                priority = [
                    doc
                    for i, (doc, n) in enumerate(zip(primary, row["direct"], strict=True))
                    if n >= count or (count == 1 and i == 0)
                ]
                more = [i for i in candidates if i not in priority][:5]
                extended.append(
                    (priority + more + [i for i in primary if i not in priority + more])[:48]
                )
            report["supplement"] = metrics(cases, extended)
        report[name] = {**perf, **metrics(cases, orders)}
        report[name + "RRF"] = metrics(cases, merge(sparse, orders))
        del model
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("--workspace-only", action="store_true")
    parser.add_argument("--wasm", type=Path, default=ROOT.parent / "search/index.wasm")
    args = parser.parse_args()
    for name, expected in FILES.items():
        with (args.data / name).open("rb") as stream:
            digest = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1 << 20), b""):
                digest.update(chunk)
            if digest.hexdigest() != expected:
                raise ValueError(f"Unexpected checksum for {name}")
    pairs = [("workspace", workspace())]
    if not args.workspace_only:
        pairs.append(("nanoquora", quora(args.data)))
    for key, pair in pairs:
        print(json.dumps({key: study(args.data, args.wasm, pair)}), flush=True)


if __name__ == "__main__":
    main()
