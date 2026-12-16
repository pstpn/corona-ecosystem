# Tests and measurements

We used disposable groups on an Apple M3 Pro with 18 GiB of memory. All clients and servers ran on one Mac. See the [method](https://github.com/pstpn/corona-ecosystem/blob/main/bench/README.md) and [recorded trials](https://github.com/pstpn/corona-ecosystem/blob/main/bench/measurements.json). A [comparison table](https://github.com/pstpn/corona-ecosystem/blob/main/bench/Results.md) is available on GitHub.

## Video calls

One person sends a moving 720p test chart and synthetic audio. Everyone else listens. We attempted five Chrome calls per configuration. The chart uses medians of completed runs. Startup ends when every receiver has audio bytes and a decoded video frame.

[PeerJS](https://peerjs.com/client/getting-started) sets up direct calls. [LiveKit](https://docs.livekit.io/reference/internals/livekit-sfu/) forwards one publication through a server. Corona connects every pair. The chart counts the publisher’s video payload. It excludes server egress and network overhead.

In 73 of 75 trials every receiver got media within 18 seconds. One six-person Corona trial and one two-person Data saver trial timed out. A separate test with explicit room cleanup then delivered media on 30 of 30 rapid rejoins. The cause of the two timeouts remains unconfirmed.

Frame dimensions are the final observation. They tell you how many pixels arrived, not how clear they looked. For controls and settings, see [Calls](Calls.md).

## Voice calls

With no camera, the timer stops at the first audio bytes on every receiver. Times are in milliseconds. Upload is the sender’s total audio payload in a six-person call.

| Client | Two | Six | kbit/s |
| --- | ---: | ---: | ---: |
| Corona | 114 | 239 | 122.9 |
| PeerJS | 106 | 112 | 122.0 |
| LiveKit | 171 | 200 | 76.4 |

Clients can use different Opus settings. These figures measure traffic and startup. They cannot establish speech intelligibility.

## Recovery after congestion

We limited a two-person [TURN call](Relay.md) to a 420 kbit/s uplink for 12 seconds, added 80 ms of delay and introduced 3% random loss plus queue drops.

We checked resolution once per second. The table shows how many seconds passed after removing the limit before a receiver got a 720p frame. The observation window ended 32 seconds after the link returned to normal.

| Build | Three runs |
| --- | --- |
| Corona | 16, 10, 16 |
| Previous | 26, 22, not reached |

The previous build is [the 0.5 baseline](https://github.com/pstpn/corona-ecosystem/commit/d0ebd103636563492a6bb2cee1a7cdad225bf027). An actual network changes throughout a call. Three trials cannot predict performance on a mobile connection.

## Search speed and ranking

We ran 1,000 held-out queries against 19,979 passages from [MS MARCO v2.1](https://huggingface.co/datasets/microsoft/ms_marco). The table shows index construction and warm query times in milliseconds. Hit@10 is the share of queries with a selected passage among the first ten hits.

| Engine | Build | Median | p95 | Hit@10 |
| --- | ---: | ---: | ---: | ---: |
| Corona | 634 | 0.18 | 0.44 | 86.5% |
| Previous build | 647 | 3.13 | 6.25 | 86.5% |
| MiniSearch | 544 | 7.60 | 20.23 | 81.1% |
| FlexSearch | 218 | 0.68 | 1.15 | 58.8% |

The measurements cover five runs in Node.js. They exclude HTTP and rendering. Corona ranks matching postings and sorts only the first 48 hits. The libraries differ in how they treat prefixes and partial matches. See the [engine settings](https://github.com/pstpn/corona-ecosystem/blob/main/bench/README.md#search).

## Shard visits

We tested the [index](Index.md) with content alone, then with 9,000 separate training phrases. With expansion off, both matched exhaustive search on candidate counts and the first 48 results for every held-out query.

| Mean per query | Content | Phrases |
| --- | ---: | ---: |
| Shards in the index | 115 | 108 |
| Shards visited | 4.733 | 4.609 |
| Same-size hash partition | 4.961 | 5.001 |
| Reduction in visits | 4.60% | 7.84% |

These percentages describe shard visits. They do not measure query speed.

## Everyday operations

Times are in milliseconds. A message travels from the sender’s request through the notification stream to the recipient’s download. The test verifies both the message ID and text.

| Operation | Runs | Median | p95 |
| --- | ---: | ---: | ---: |
| First start | 20 | 19.58 | 20.07 |
| Restart | 20 | 16.77 | 18.52 |
| Message delivery | 1000 | 0.56 | 0.89 |
| Upload 1 MiB | 30 | 4.62 | 5.61 |
| Download 1 MiB | 30 | 0.86 | 1.23 |
| Event response | 30 | 0.39 | 1.24 |

The file test checks every byte after the download. Startup includes the first successful readiness check. The OS caches were warm.

## Linux deployment

An [earlier 0.5 packaging run](https://github.com/pstpn/corona-ecosystem/blob/main/bench/README.md#deployment-timing) used an ARM64 Linux VM with three virtual CPUs and 3 GiB of memory. Base images were already present. DNS setup and public certificate issuance were excluded.

| Operation | Time | Runs |
| --- | ---: | ---: |
| First build | 32 s | 1 |
| Cached build | 163 ms | 3 |
| Start both services over HTTPS | 3.36 s | 1 |
| Restart behind the proxy | 214 ms | 3 |
| Restart with systemd | 55 ms | 5 |

Repeated measurements show the median.

## Run the checks

Use Go 1.26 and Node.js 22. Browser checks require Playwright with Chromium, Firefox and WebKit. Set `CHROME_CHANNEL=chrome` to use Chrome.

```sh
bash scripts/check.sh
bash scripts/check.sh --browsers
go test -race -count=1 ./...
```

## Reproduce the search test

Install Rust, Python and PyArrow. Supply a local Parquet file of query and passage pairs as described in the [benchmark instructions](https://github.com/pstpn/corona-ecosystem/blob/main/bench/README.md#search).

```sh
python3 tests/evaluate.py /path/to/pairs.parquet --source content
python3 tests/evaluate.py /path/to/pairs.parquet --source queries
```

## Coverage

- **Upgrade** checks a 0.4 data set, active sessions, messages, file contents, events, calls, search, invitations and restore.
- **Calls** cover six participants, 15 connections, screen sharing, input changes, ICE restart, relayed calls and track cleanup.
- **Integrations** cover access, expiry, revocation, signatures and duplicate delivery.
- **Mobile** covers the simulator and emulator. Battery and cellular performance still need field tests.
