# Corona 0.5 measurements

[Current study for Corona 0.7](0.7.md)

[How to reproduce](readme.md) · [Trial data](measurements.json) · [Interactive results](https://ecorona.space/#en/checks/video) · [На русском](https://ecorona.space/#ru/checks/video)

Chrome clients shared a single Apple M3 Pro. A synthetic publisher sent a camera chart and microphone to receiving clients. We tested the shipped call logic, the [earlier 0.5 build](https://github.com/pstpn/corona-ecosystem/commit/d0ebd103636563492a6bb2cee1a7cdad225bf027), PeerJS and LiveKit. The network was local. These figures do not predict performance on a specific carrier, computer or phone.

## Video

A trial counts as complete when every listener receives audio and decodes video within 18 seconds, then keeps receiving media through the sampling window. The table shows medians of completed runs. The last column sums encoder milliseconds per wall-clock second on the publishing device. Frame size is the final observed value.

| People | Client | Done | Start, ms | Video, kbit/s | Frame | FPS | Encode, ms/s |
| ---: | --- | ---: | ---: | ---: | --- | ---: | ---: |
| 2 | Baseline | 5/5 | 398 | 576 | 240×135 | 19.5 | 43.8 |
| 2 | Corona | 5/5 | 256 | 1,340 | 1280×720 | 24.1 | 101.8 |
| 2 | Data saver | 4/5 | 261 | 301 | 480×270 | 14.0 | 40.7 |
| 2 | PeerJS | 5/5 | 251 | 1,096 | 640×360 | 24.0 | 72.3 |
| 2 | LiveKit | 5/5 | 314 | 1,337 | 1280×720 | 24.0 | 94.2 |
| 4 | Baseline | 5/5 | 279 | 1,634 | 640×360 | 18.1 | 211.6 |
| 4 | Corona | 5/5 | 277 | 1,622 | 640×360 | 18.0 | 209.0 |
| 4 | Data saver | 5/5 | 281 | 900 | 480×270 | 14.0 | 128.9 |
| 4 | PeerJS | 5/5 | 286 | 3,304 | 640×360 | 24.0 | 196.0 |
| 4 | LiveKit | 5/5 | 266 | 1,342 | 1280×720 | 24.0 | 87.1 |
| 6 | Baseline | 5/5 | 294 | 2,295 | 640×360 | 18.0 | 318.4 |
| 6 | Corona | 4/5 | 302 | 2,307 | 640×360 | 18.0 | 320.7 |
| 6 | Data saver | 5/5 | 247 | 950 | 480×270 | 14.0 | 209.4 |
| 6 | PeerJS | 5/5 | 317 | 5,497 | 640×360 | 24.0 | 293.6 |
| 6 | LiveKit | 5/5 | 273 | 1,340 | 1280×720 | 24.0 | 75.8 |

**Two people.** The baseline often shrank the image when the encoder reached its configured limit. Corona now checks the path and the encoder separately. The camera kept 720p in all five two-person trials. This used more uplink and encoder time than the baseline. Data saver kept the upload near 300 kbit/s at a smaller frame size.

**Six people.** PeerJS sent five streams at its default settings. Corona reduced the request to 360p at 18 fps per subscriber. The [LiveKit SFU](https://docs.livekit.io/reference/internals/livekit-sfu/) accepted one stream and forwarded it to listeners. LiveKit used the least publisher bandwidth of the three automatic configurations and delivered larger frames. Its server’s outbound bandwidth is outside this measurement.

**Incomplete trials.** Two of 75 attempts reached the deadline. They were Corona with six people in round 2 and Data saver with two in round 3. The first runner closed a browser context without waiting for the server to acknowledge departure. This can leave stale presence, but we did not capture enough detail to establish the cause of those two timeouts. We retained the failed trial numbers.

After adding a departure check, [30 rapid joins](rejoin.cjs) delivered audio and at least two decoded frames to every receiver. This is a separate regression test with reused accounts. Its results do not replace the two incomplete trials.

### Repeating the two affected room sizes

We repeated the two- and six-person video cases with the same ten-second observation window. The runner waited for the leave response and checked that the server roster was empty before opening the next room. All 20 attempts delivered media. Each value below is the time to first media at all receivers in milliseconds, rounded to the nearest millisecond in run order.

| People | Mode | 1 | 2 | 3 | 4 | 5 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 2 | Corona | 265 | 259 | 325 | 324 | 255 |
| 2 | Data saver | 260 | 261 | 262 | 259 | 255 |
| 6 | Corona | 235 | 314 | 305 | 312 | 389 |
| 6 | Data saver | 247 | 234 | 233 | 307 | 235 |

This follow-up checks repeatability. It is separate from the 75-trial comparison and does not establish a general failure rate.

## Audio only

Audio arrival means received RTP bytes. It excludes speaker output and the listener’s perception. Opus encoder and redundancy settings can differ between clients.

| People | Client | Done | Start, ms | Audio, kbit/s | Jitter, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 2 | Baseline | 5/5 | 117 | 24.9 | 0.0 |
| 2 | Corona | 5/5 | 114 | 24.3 | 0.0 |
| 2 | PeerJS | 5/5 | 106 | 24.8 | 0.0 |
| 2 | LiveKit | 5/5 | 171 | 76.1 | 1.0 |
| 6 | Baseline | 5/5 | 176 | 123.3 | 0.4 |
| 6 | Corona | 5/5 | 239 | 122.9 | 0.8 |
| 6 | PeerJS | 5/5 | 112 | 122.0 | 0.8 |
| 6 | LiveKit | 5/5 | 200 | 76.4 | 0.6 |

Two-person audio arrived at about the same time as the baseline. In the six-person trials the updated client took longer to reach every receiver. The browser samples begin after setup and have a 32 ms polling interval. The test did not score sound quality.

## Recovery

One two-person call used a closed local [TURN relay](../docs/relay.md). The publisher’s outgoing route dropped to 420 kbit/s for 12 seconds with 80 ms added delay, 3% seeded loss and queue overflow. We sampled frame size every second. Recovery lists the three observations after the restriction ended. Freezes and concealment are medians over each entire 48-second observation window.

| Client | Done | Return to 720p, s | Frozen video, s | Concealed audio |
| --- | ---: | --- | ---: | ---: |
| Baseline | 3/3 | 26 / 22 / none | 1.70 | 2.12% |
| Corona | 3/3 | 16 / 10 / 16 | 1.83 | 1.89% |

In this sample, full resolution returned sooner in all three pairs. Median video freeze time increased from 1.70 to 1.83 seconds. Median audio concealment fell from 2.12% to 1.89%. With three runs and changing packet sequences these differences are descriptive, not evidence that the effect will hold on another network.

The sender now checks for headroom above the current video budget. This lets it raise quality in steps even when the browser’s bandwidth estimate is still below the full-rate target. The test stresses one sender and one route. It does not cover changing networks mid-call or simultaneous publishing by every participant.

## Search

The local [MS MARCO](https://huggingface.co/datasets/microsoft/ms_marco) sample contained 19,979 passages and 1,000 held-out queries. Each system ran five times. Build and query times are in milliseconds. MRR@10 measures how early a selected passage appeared within the first ten hits.

| Engine | Build | Median | p95 | p99 | Hit@1 | Hit@10 | MRR@10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Corona | 634 | 0.175 | 0.442 | 0.545 | 53.9% | 86.5% | 0.665 |
| Corona + phrases | 606 | 0.177 | 0.445 | 0.542 | 53.9% | 86.5% | 0.665 |
| MiniSearch | 544 | 7.596 | 20.229 | 31.095 | 51.2% | 81.1% | 0.625 |
| FlexSearch | 218 | 0.676 | 1.146 | 1.348 | 37.0% | 58.8% | 0.449 |
| Baseline | 647 | 3.129 | 6.253 | 7.605 | 53.9% | 86.5% | 0.665 |

The optimized Rust index keeps frequencies in posting lists and accumulates scores only for terms in the query. A partial selection keeps the best 48 candidates before sorting. The earlier engine rescanned every matching document and sorted the entire candidate set.

The additional 9,000 phrases changed shard placement and reduced shard visits. They left ranking unchanged with related matches off. FlexSearch built its index faster. MiniSearch and FlexSearch use different matching policies. Small or multilingual group archives can produce a different ranking and cost profile.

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

An [earlier 0.5 packaging run](readme.md#deployment-timing) used an ARM64 Linux VM with three virtual CPUs and 3 GiB of memory. Base images were already present. DNS setup and public certificate issuance were excluded.

| Operation | Time | Runs |
| --- | ---: | ---: |
| First build | 32 s | 1 |
| Cached build | 163 ms | 3 |
| Start both services over HTTPS | 3.36 s | 1 |
| Restart behind the proxy | 214 ms | 3 |
| Restart with systemd | 55 ms | 5 |

Repeated measurements show the median.
