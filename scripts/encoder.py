"""Local, stateless text encoder. Read only the pinned model and a private Unix socket."""

import argparse
import hashlib
import json
import os
import signal
import socketserver
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

import numpy as np
import onnxruntime as rt
from tokenizers import Tokenizer

FILES = {
    "minilm.onnx": "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f",
    "minilm.json": "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
}


def load(folder):
    for name, expected in FILES.items():
        digest = hashlib.sha256()
        with (folder / name).open("rb") as stream:
            for chunk in iter(lambda: stream.read(1 << 20), b""):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise ValueError(f"Unexpected checksum for {name}")
    options = rt.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    model = rt.InferenceSession(
        str(folder / "minilm.onnx"), sess_options=options, providers=["CPUExecutionProvider"]
    )
    tokenizer = Tokenizer.from_file(str(folder / "minilm.json"))
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>") or 0)
    tokenizer.enable_truncation(max_length=128)

    def encode(texts):
        tokens = tokenizer.encode_batch(texts)
        ids = np.asarray([t.ids for t in tokens], dtype=np.int64)
        mask = np.asarray([t.attention_mask for t in tokens], dtype=np.int64)
        states = model.run(
            None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        )[0]
        pooled = (states * mask[:, :, None].astype(np.float32)).sum(1)
        return pooled / np.maximum(1e-8, np.linalg.norm(pooled, axis=1, keepdims=True))

    return encode


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(4)
        try:
            raw = self.rfile.readline(65536)
            if not raw.endswith(b"\n"):
                return
            texts = json.loads(raw)
            if not isinstance(texts, list) or not 1 <= len(texts) <= 8:
                return
            if any(not isinstance(s, str) or len(s.encode()) > 1024 for s in texts):
                return
            self.wfile.write(self.server.encode(texts).astype("<f4").tobytes())
        except (ValueError, OSError):
            return


def stop(_signum, _frame):
    raise SystemExit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", type=Path)
    parser.add_argument("socket", type=Path)
    args = parser.parse_args()
    folder = args.socket.parent
    if (
        not args.socket.is_absolute()
        or folder.stat().st_uid != os.geteuid()
        or folder.stat().st_mode & 0o077
    ):
        raise SystemExit("Use an absolute socket path in a private directory you own (mode 0700).")
    os.umask(0o077)
    encode = load(args.models)
    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        server.encode = encode
        signal.signal(signal.SIGTERM, stop)
        try:
            print("Local encoder ready", flush=True)
            server.serve_forever()
        finally:
            args.socket.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
