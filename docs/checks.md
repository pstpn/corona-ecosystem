# Benchmarks

These measurements come from a controlled study of Corona 0.5. We ran the clients and server on one Apple M3 Pro with 18 GiB of memory. Use the results to understand trade-offs. Latency on your connection will differ.

## Video calls

One person sent a moving 720p test image and synthetic audio. The other participants listened. Select a group size to compare the sender’s total video traffic and the time until every receiver got audio and decoded a frame.

We ran five trials per configuration. The chart reports medians of completed runs. PeerJS connects devices directly. LiveKit forwards media through a server. Corona connects each pair of devices. The figures exclude protocol overhead and traffic sent by the server.

In the full study, 73 of 75 trials received media within 18 seconds. One six-person Corona call and one two-person Data saver call timed out. The cause remains unknown. See the [complete results](https://github.com/pstpn/corona-ecosystem/blob/main/bench/results.md#video) for the baseline and follow-up trials.

## Voice calls

With cameras off, every receiver got audio in all 40 trials. Startup time is the median across five runs. The last column shows the sender’s total audio traffic with six participants.

| Client | Two people | Six people | Upload |
| --- | ---: | ---: | ---: |
| Corona | 114 ms | 239 ms | 123 kbit/s |
| PeerJS | 106 ms | 112 ms | 122 kbit/s |
| LiveKit | 171 ms | 200 ms | 76 kbit/s |

The tests measured transport. They do not tell us how clear a voice sounded.

## Recovery

In three two-person [relay calls](relay.md), we restricted the sender to 420 kbit/s for 12 seconds, added 80 ms of delay and dropped 3% of packets at random. After the limit ended, Corona delivered a 720p frame again in 16, 10 and 16 seconds.

## Search results

We ran 1,000 queries against 19,979 passages from [MS MARCO](https://huggingface.co/datasets/microsoft/ms_marco) in Node.js. The first ten results contained a selected passage for 86.5% of the queries. The median lookup took 0.18 ms after the index was built. These timings exclude the network and screen rendering.

## Shard selection

With related terms off, Corona returned the same number of matching documents and the same top 48 as a full scan for every test query. The [index](index.md) visited an average of 4.73 of 115 shards when trained on the text alone, or 4.61 of 108 with 9,000 additional phrases.

## Local delivery

We timed 1,000 messages from the sender’s request until a second account retrieved the matching text. The median was 0.56 ms and the 95th percentile was 0.89 ms. Both clients and the server ran on the same machine.

## Reproduce the study

The [method](https://github.com/pstpn/corona-ecosystem/blob/main/bench/readme.md) describes the workloads, network settings and Linux deployment tests. The [raw measurements](https://github.com/pstpn/corona-ecosystem/blob/main/bench/measurements.json) contain aggregate statistics and trial timings. The [comparison tables](https://github.com/pstpn/corona-ecosystem/blob/main/bench/results.md) include unsuccessful attempts.
