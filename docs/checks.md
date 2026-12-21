# Benchmarks

We tested Corona 0.7 with Chromium on a Linux server with eight virtual CPUs. Clients and servers shared the same machine. The [full results](https://github.com/pstpn/corona-ecosystem/blob/main/bench/0.7.md) include all configurations and the earlier release.

[New call tests](https://github.com/pstpn/corona-ecosystem/blob/main/bench/call-delivery.md) cover notifications, server work per room and concurrent presentations.

## Video calls

Choose a room size to compare upload, resolution and time to first media. One participant sent a moving 720p test image and synthetic audio. Every listener received both streams in all 45 trials. Each configuration ran three times. The chart shows medians and excludes server egress.

We also tried two cameras and two shared screens at once. All four streams reached a third participant. Both screens remained at 720p. With three participants they delivered about 12 frames per second. With six, they delivered 4.6 to 5.8. For fast motion, use a smaller room.

## Voice calls

All 24 voice calls delivered audio. The first two columns show median time to first media. The last column shows total audio upload from one participant in a six-person call.

| Client | Two people | Six people | Upload |
| --- | ---: | ---: | ---: |
| Corona | 211 ms | 386 ms | 124 kbit/s |
| PeerJS | 84 ms | 173 ms | 124 kbit/s |
| LiveKit | 130 ms | 198 ms | 75 kbit/s |

These measurements describe transport. We did not grade speech quality.

## Recovery

In three two-person [relay calls](relay.md), we restricted the sender to 420 kbit/s for 12 seconds, added 80 ms of delay and dropped 3% of packets. After the limit ended, the video returned to 720p in 18, 14 and 16 seconds.

## Search results

For 50 public [NanoQuora](https://huggingface.co/datasets/mteb/NanoQuoraRetrieval) queries over 5,046 records, the default related lookup took a median 0.42 ms. The two multilingual models took about 12 ms each. These figures exclude network and display time.

In a separate 24-message test, the word index recovered all 24 typos and layout errors. With [multilingual suggestions](index.md), the first five results included the intended message for 21 of 24 translated queries and 18 of 24 paraphrases.

## Shard selection

In the earlier 1,000-query MS MARCO study with related terms off, Corona returned the same number of matching documents and the same top 48 as a full scan for every test query. The [index](index.md) visited an average of 4.73 of 115 shards when trained on the text alone, or 4.61 of 108 with 9,000 additional phrases.

## Local delivery

Two runs of 1,000 messages took a median 7.6 ms from sending to a second account reading the text. Starting on an empty directory took 48 to 52 ms across two sets of 20 starts.

With a 90 ms delay on each space request, the median time from clicking a tab to the next frame dropped from 134 ms to 14 ms across 40 switches. That measures the panel opening. Older messages may still be loading.

## Reproduce the study

The [method](https://github.com/pstpn/corona-ecosystem/blob/main/bench/readme.md) describes the workloads, network settings and Linux deployment tests. The [raw measurements](https://github.com/pstpn/corona-ecosystem/blob/main/bench/measurements-0.7.json) contain aggregate statistics and trial timings. The [0.5 archive](https://github.com/pstpn/corona-ecosystem/blob/main/bench/results.md) includes the earlier shard study.
