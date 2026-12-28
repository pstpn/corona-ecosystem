# Performance tests

[Call invitations, signaling and multi-screen tests](call-delivery.md)

[0.7 results](0.7.md) · [0.7 counters](measurements-0.7.json) · [0.5 archive](results.md) · [Guide](../docs/checks.md) · [Результаты на русском](../docs/ru/checks.md)

These tests answer three questions. How quickly does a call deliver media, how much traffic does it send, and how much work does search save? All services and browser profiles are disposable. No Corona user data, microphone or camera is required.

## Reproduce the 0.7 study

Use the dependency and test-chart commands in **Environment** below. Use tag `v0.6.0` for the older client and download the matching portable server. Set `CORONA_BEFORE_ROOT` to that source tree, `CORONA_BEFORE` to the older binary, and `PREVIOUS_CORONA_BINARY` to the same executable for navigation.

```sh
export ROUNDS=3 SECONDS_PER_TRIAL=8
CLIENTS=Before,Corona,Saver,PeerJS,LiveKit ROOMS=2,4,6 OUTPUT="$LAB/camera.json" node bench/calls.cjs
CLIENTS=Before,Corona,PeerJS,LiveKit ROOMS=2,6 AUDIO_ONLY=1 OUTPUT="$LAB/audio.json" node bench/calls.cjs
CLIENTS=Before,Corona ROOMS=2 IMPAIR=1 SECONDS_PER_TRIAL=48 OUTPUT="$LAB/recovery.json" node bench/calls.cjs
node bench/report.cjs "$LAB" --calls
node bench/navigation.cjs
node bench/server.cjs
```

With the same chart, run `FULL_CALL=1 SHARE_SECONDS=8 node tests/calls.cjs` three times. For the relay runs, replace `FULL_CALL=1` with `RELAY=1`, then repeat with `TCP_ONLY=1`. Each **Presentations** record contains the counters from a receiving client. The [hosted test](../tests/hosted.cjs) uses a private HTTPS endpoint, a temporary setup file and synthetic users. Both browser tests use the root Playwright dependency.

### Multilingual retrieval

Use a separate directory for the data. The [study](retrieval.py) verifies the SHA-256 digest of each input and runs offline. It needs Python 3.12 with `numpy==2.2.6`, `onnxruntime==1.22.1`, `tokenizers==0.21.4` and `duckdb==1.4.4`.

| Source revision | File to save | Local filename |
| --- | --- | --- |
| [Multilingual MiniLM](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/tree/e8f8c211226b894fcb81acc59f3b34ba3efd5f42) | `onnx/model_quint8_avx2.onnx`, `tokenizer.json` | `minilm.onnx`, `minilm.json` |
| [Multilingual E5 small](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3) | `onnx/model_qint8_avx512_vnni.onnx`, `tokenizer.json` | `e5.onnx`, `e5.json` |
| [NanoQuora](https://huggingface.co/datasets/mteb/NanoQuoraRetrieval/tree/3ee153e5710da83a7f35df0cb1db4a0ad036072a) | `train-00000-of-00001.parquet` under `corpus`, `queries`, `qrels` | `corpus.parquet`, `queries.parquet`, `qrels.parquet` |

```sh
python3 bench/retrieval.py "$LAB/data"
python3 bench/retrieval.py "$LAB/data" --wasm "$CORONA_BEFORE_ROOT/search/index.wasm"
```

The bilingual example uses 24 messages and 96 queries. The standalone model runs embed the entire corpus with mean pooling and normalized cosine similarity. E5 receives query and passage prefixes. Results include model execution and ranking time after warmup. The `supplement` rows reproduce the bounded server merge on the small fixture.

## Environment

The reference run used an Apple M3 Pro with 11 CPU cores and 18 GiB of memory, macOS 27.0.1, Chrome 158.0.8127.108, Node 22.23.5 and Go 1.26.4. The dependency versions are in [package-lock.json](package-lock.json). Use a machine with Go, Node, Chrome and FFmpeg. For the comparison server, use [LiveKit 1.14.0](https://github.com/livekit/livekit/releases/tag/v1.14.0).

The comparison uses the [PeerJS browser library](https://peerjs.com/client/getting-started), the [LiveKit server](https://docs.livekit.io/transport/self-hosting/local/) and browser [sender settings](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpSender/setParameters). The camera controller requests [audio priority](https://www.w3.org/TR/webrtc-priority/) where available.

Run the commands below from the repository root in a POSIX shell. Use a private, empty directory for results. The camera fixture needs about 160 MiB.

```sh
mkdir -p build
export LAB="$(mktemp -d)"
export CHROME_CHANNEL=chrome
export CAMERA_CHART="$LAB/chart.y4m"
export CORONA_BINARY="$PWD/build/corona"
export LIVEKIT_SERVER="$(command -v livekit-server)"
npm ci --prefix bench --ignore-scripts
CGO_ENABLED=0 go build -trimpath -o "$CORONA_BINARY" .
ffmpeg -v error -f lavfi -i testsrc2=size=1280x720:rate=24:duration=5 \
  -pix_fmt yuv420p -f yuv4mpegpipe "$CAMERA_CHART"
```

`Before` refers to [the pre-tuning 0.5 build](https://github.com/pstpn/corona-ecosystem/commit/d0ebd103636563492a6bb2cee1a7cdad225bf027). To include it in the comparison, export its tree without changing the current checkout.

```sh
export CORONA_BEFORE_ROOT="$LAB/previous"
export CORONA_BEFORE="$LAB/previous-server"
mkdir "$CORONA_BEFORE_ROOT"
git archive d0ebd103636563492a6bb2cee1a7cdad225bf027 | tar -xf - -C "$CORONA_BEFORE_ROOT"
(cd "$CORONA_BEFORE_ROOT" && CGO_ENABLED=0 go build -trimpath -o "$CORONA_BEFORE" .)
```

## Calls

One publisher sends a synthetic microphone and, in video trials, a looping 720p test chart. All other participants listen. The client libraries, accounts and receiving clients are ready before the clock starts. Publishing includes media acquisition. We poll for inbound audio bytes and the first decoded video frame on every receiver. This gives a 32 ms polling interval plus the cost of reading statistics. It excludes page load, login and permission prompts.

The script waits another 2.2 seconds, then measures ten seconds of media. It rotates the client order across five rounds. Each trial starts a fresh room. If any receiving client has no media after 18 seconds, the trial fails. The runner records the failed trial and returns a nonzero exit code after the matrix finishes. Medians use completed trials only. The results list failed trial numbers separately. Audio uses Opus and video uses VP8 in the measured runs. No public STUN service is configured.

| Client | Configuration |
| --- | --- |
| Corona | All participants maintain a connection to one another. Each sender adapts per recipient. |
| Saver | Same topology, with Data saver enabled |
| [PeerJS 1.5.5](https://peerjs.com/client/getting-started) | One direct call from the publisher to each receiver, default video encoding |
| [LiveKit 2.26.3](https://docs.livekit.io/reference/internals/livekit-sfu/) | One publication to a local forwarding server, simulcast off, 1.35 Mbit/s at 24 fps requested |

```sh
CLIENTS=Before,Corona,PeerJS,LiveKit,Saver ROOMS=2,4,6 ROUNDS=5 \
  SECONDS_PER_TRIAL=10 OUTPUT="$LAB/calls-final.json" node bench/calls.cjs
AUDIO_ONLY=1 CLIENTS=Before,Corona,PeerJS,LiveKit ROOMS=2,6 ROUNDS=5 \
  SECONDS_PER_TRIAL=10 OUTPUT="$LAB/voice-final.json" node bench/calls.cjs
```

Repeat the original two- and six-person Corona configurations with the departure check enabled.

```sh
CLIENTS=Corona,Saver ROOMS=2,6 ROUNDS=5 SECONDS_PER_TRIAL=10 \
  OUTPUT="$LAB/connection-check.json" node bench/calls.cjs
```

Use `REJOIN_ROUNDS=30 node bench/rejoin.cjs` to stress room cleanup with the same six accounts. It alternates automatic mode and Data saver, waits for media at every listener, then checks the server roster after leaving.

Bitrates are RTP payload bytes per second summed across the publisher’s connections. Wire overhead and LiveKit’s server egress are excluded. Frame rate is the mean of receiver frame deltas. Resolution is the final observation. Encode time sums browser encoder time per second across senders on the publishing device. It is not a CPU utilization percentage. Connection counts include both ends when both are browser clients.

Use the [WebRTC statistics definitions](https://www.w3.org/TR/webrtc-stats/) to interpret jitter, loss, freezes and concealed audio samples. Frame dimensions alone cannot establish subjective picture quality. The topologies and quality settings differ. A single-machine result cannot predict Wi-Fi, WAN, mobile power use or a room with six active cameras.

### A disrupted uplink

```sh
IMPAIR=1 CLIENTS=Before,Corona ROOMS=2 ROUNDS=3 \
  SECONDS_PER_TRIAL=48 OUTPUT="$LAB/weak-main.json" node bench/calls.cjs
```

This test forces both clients through the built-in TURN relay over UDP on loopback. From second 4 through second 16, [network.cjs](network.cjs) limits the publisher to 420 kbit/s, adds 80 ms one-way delay and drops a seeded 3% of packets. The queue discards packets when the wait exceeds 140 ms. The return path and HTTP signaling remain unconstrained.

Recovery counts whole seconds from the end of shaping to the first observed decoded 720p frame size. A missing recovery is reported as `null`. Packet patterns change with encoding rate, so a fixed seed does not force identical loss counts. Review individual traces for the transition, not just the median.

## Search

The quick check uses Python 3.10 or later, Node.js and Rust. The example contains four synthetic documents. These commands exercise the code and do not produce representative timing or relevance measurements.

```sh
npm ci --prefix bench --ignore-scripts
python3 bench/evaluate.py bench/example.jsonl --train 2 --test 2
python3 bench/search.py bench/example.jsonl --train 2 --test 2 --rounds 1
```

Each line in [example.jsonl](example.jsonl) is a query paired with a document. The Boolean `is_selected` identifies a relevant document. Group records by query. The scripts use the first `--train` distinct queries for training and the next `--test` for evaluation.

### Reproduce the passage study

PyArrow reads the original Parquet files in batches. Only this input format needs it. For a Parquet run, create a private environment outside the repository.

```sh
python3 -m venv "$LAB/venv"
. "$LAB/venv/bin/activate"
python -m pip install pyarrow
```

Supply [MS MARCO v2.1](https://huggingface.co/datasets/microsoft/ms_marco) training Parquet files in dataset order or a local extract with `query`, `doc_id`, `doc_text` and `is_selected`. Keep the corpus private and follow its terms of use.

```sh
python3 bench/search.py --rounds 5 /path/to/pairs.parquet > "$LAB/search-main.json"
python3 bench/evaluate.py /path/to/pairs.parquet --source content > "$LAB/routing-content.json"
python3 bench/evaluate.py /path/to/pairs.parquet --source queries > "$LAB/routing-queries.json"
```

For the engine comparison alone, pass `--raw` before the raw Parquet paths. Keep at most two distinct passages per query, selected passages first. Skip queries with no selected passage. Normalize to lowercase Latin and Cyrillic alphanumeric runs. Deduplicate passages by content. The first 9,000 unique queries can supply term associations. The next 1,000 are evaluation queries. All variants index the same 19,979 passages, including the passages for evaluation queries.

- **Corona** uses the shipped Rust WebAssembly module, sparse cosine similarity and a BM25-style lexical score. Related hits are disabled. Unmatched terms can still match a prefix.
- **[MiniSearch 7.2.0](https://github.com/lucaong/minisearch)** uses one field, OR matching, no prefix expansion and no fuzzy matching. It ranks the matching set before we retain 48 IDs.
- **[FlexSearch 0.8.212](https://github.com/nextapps-de/flexsearch)** uses strict tokens, suggestions for partial multiword matches, a 48-result limit and no result cache.

Each round builds a fresh index, warms it with 100 queries from the training split, then times 1,000 synchronous lookups. The script rotates the order of the engines and the query sequence. The WebAssembly module is compiled before timing. Building the index includes copying documents into module memory. Search timing includes input encoding and result ID extraction. Percentiles use nearest ranks across the five rounds. The HTTP server, page layout and file reads are outside these intervals.

Hit@10 counts queries for which at least one selected passage appeared in the first ten hits. MRR@10 averages the reciprocal of the first such rank, with zero for a miss. Unmarked material may also be relevant. Different ranking and prefix policies affect these results. This is a local subset experiment, separate from the official MS MARCO leaderboard.

The two Rust routing checks use the same split, with and without training phrases. They compare candidate counts and the first 48 IDs to an exhaustive pass. A same-size MD5 partition is the reference for shard visits only. Fewer visits do not establish lower latency or better ranking.

## Local server

```sh
node bench/server.cjs > "$LAB/server-main.json"
node bench/report.cjs "$LAB" > "$LAB/measurements.json"
```

Start time goes from process creation to a successful `/readyz` response. Twenty runs use a fresh directory and twenty restart the same directory immediately. Caches remain warm. For each file operation, the sender uploads 1 MiB and a second account downloads and verifies it. For each event, the second account responds and the organizer reads back the result. The test discards the first four iterations.

The message test times a POST, receipt of its server-sent event by a second account, and the second account’s GET of that message. It verifies IDs and text. It runs 1,000 times after ten warmups. All server measurements use unencrypted loopback HTTP. Use a representative remote network before setting capacity targets.

## Deployment timing

The deployment figures in the guide came from an earlier 0.5 packaging run, separate from the desktop HTTP tests. The Linux guest used ARM64, three virtual CPUs, 3 GiB of memory, Docker Compose, Caddy and systemd. The base images were present. The first build still included compilation.

Use an isolated host and a disposable installation from [Deployment](../docs/server.md). The reference HTTPS check used a local hostname and a private test CA inside that guest. It did not require a change to the development Mac’s trust store.

| Operation | Measured interval |
| --- | --- |
| First build | One uncached application build with base images present |
| Cached build | Three successive `docker compose build corona` commands with unchanged input |
| Launch | `docker compose up -d --wait` through the first successful HTTPS `/readyz` |
| Proxy restart | Three restarts of the Corona container, each through the first successful HTTPS `/readyz` |
| systemd | Five service restarts, each through the first successful `corona check` |

The repeated tests used a monotonic clock and retried readiness every 40 ms. Process startup, command overhead and readiness polling are included. DNS propagation and public certificate issuance vary by provider and were left out.
