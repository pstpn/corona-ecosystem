# Multilingual search on Linux

This optional helper adds suggestions across languages. It uses [multilingual MiniLM](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) on the same host as Corona. The default [word index](index.md) needs only the server.

## Start the encoder

These commands target Linux x86-64 with AVX2, Python 3.12, venv and curl. Start at the repository root as the same unprivileged user who runs Corona. Allow about 130 MB for the model and tokenizer, plus Python dependencies.

```sh
lab="$HOME/.local/share/corona-search"
install -d -m 700 "$lab" "$lab/run"
python3 -m venv "$lab/venv"
"$lab/venv/bin/pip" install --only-binary=:all: \
  numpy==2.2.6 onnxruntime==1.22.1 tokenizers==0.21.4
base=https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42
curl -fL "$base/onnx/model_quint8_avx2.onnx" -o "$lab/minilm.onnx"
curl -fL "$base/tokenizer.json" -o "$lab/minilm.json"
"$lab/venv/bin/python" scripts/encoder.py "$lab" "$lab/run/encoder.sock"
```

Wait for `Local encoder ready`. The process checks both SHA-256 digests before loading the model, accepts only local socket requests and keeps no query log. Keep the process running.

## Try it in a temporary group

In another terminal, start a [local build](build.md) from the same directory.

```sh
export CORONA_VECTOR_SOCKET="$HOME/.local/share/corona-search/run/encoder.sock"
./build/corona -demo
```

Open the local link, enter the demo and send “Bring two lanterns” to a channel. Open Search and enter `Возьмите два фонаря`. Leave **Related matches** on. Results appear as the background index fills.

## Enable it on a server

Set `CORONA_VECTOR_SOCKET` to the absolute path of the socket in the server environment and restart Corona. Run the helper under the same account. Keep the parent directory private and the socket accessible only to its owner. Remove the variable and restart Corona to turn it off.

The encoder receives query text and excerpts of the space’s messages, files and events. It receives no account credentials. Vectors are cached in memory per space. A restart clears the cache. Use only a helper you trust.

A search response reports the encoder state in `coverage.vectors`. The possible values are `off`, `indexing`, `ready` and `unavailable`. If the socket is missing, too permissive or slow, Corona still returns word matches.
