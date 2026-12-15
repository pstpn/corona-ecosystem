# Verification

The 0.5 tests use disposable groups and synthetic media. The measurements below describe one local test environment.

## Run the checks

Use Go 1.26 and Node.js 22. Browser checks require Playwright with Chromium, Firefox and WebKit. Set `CHROME_CHANNEL=chrome` to use Chrome.

```sh
bash scripts/check.sh
bash scripts/check.sh --browsers
go test -race -count=1 ./...
```

To rebuild the search index, install the Rust `wasm32-unknown-unknown` target and run `bash scripts/index.sh`.

## Search routing

The test covered 19,979 MS MARCO documents and 1,000 held-out queries. A second run added 9,000 separate training phrases.

With query expansion off, both configurations matched exhaustive search on candidate counts and the top 48 results for every query.

| Metric | Content | Phrases |
| --- | ---: | ---: |
| Shards | 115 | 108 |
| Mean visits | 4.733 | 4.609 |
| Hash baseline | 4.961 | 5.001 |
| Fewer visits | 4.60% | 7.84% |

The baseline uses the same shard count. These figures measure shard visits only. Latency and relevance require separate tests.

## Reproduce the search test

Install PyArrow and supply a local file of query and document pairs. Training data is excluded from the repository.

```sh
python3 tests/evaluate.py /path/to/pairs.parquet --source content
python3 tests/evaluate.py /path/to/pairs.parquet --source queries
```

## Linux deployment

An ARM64 Linux VM used three virtual CPUs and 3 GiB of memory. Base images were already present. DNS setup and public certificate issuance were excluded.

| Operation | Time | Runs |
| --- | ---: | ---: |
| First build | 32 s | 1 |
| Cached build | 163 ms | 3 |
| Start both services over HTTPS | 3.36 s | 1 |
| Restart behind the proxy | 214 ms | 3 |
| Restart with systemd | 55 ms | 5 |

Repeated measurements show the median.

## Coverage

- **Upgrade** checks a 0.4 data set, active sessions, messages, file contents, events, calls, search, invitations and restore.
- **Calls** cover six peers with 15 connections, screen sharing, data saver and cleanup.
- **Integrations** cover access, expiry, revocation, signatures and duplicate delivery.
- **Mobile** covers the simulator and emulator. Cellular performance needs a field test.
