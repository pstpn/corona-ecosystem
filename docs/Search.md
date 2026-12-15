# Search a space

On the web, press **⌘ K** or **Ctrl K**, or select the magnifying glass. On a phone, open search from the current space. A query like `moonrise` in the sample group finds a chat, a file and an event. Filter by type, then open a match to go to its source. Use the arrow keys and Return in the web search panel.

Search covers the current space or direct conversation. Another group’s activity is out of scope even for a member of both. Direct words and matching prefixes come first. Leave **Related matches** on to include messages, files and events connected by vocabulary used together here. Related-only matches are marked. The associations can be noisy in small groups.

## Index and ranking

The Rust code in `search/lib.rs` runs as WebAssembly inside the Go process through [wazero](https://wazero.io/). The server supplies each space with its own in-memory index. Queries and vectors stay on the host. There is no model download, external embedding service or query history table.

This is an adaptation of semantic term sharding for a small, single-host service. Shards are logical posting lists within one process. It uses sparse term vectors and observed co-occurrences. It cannot infer an arbitrary synonym absent from local evidence.

1. Tokenize Unicode letters and digits, lowercase them and count their occurrences. Terms need at least two characters and can be up to 128 bytes long. Text is collected from messages and authors, channel names, member names and handles, event details, filenames and supported text attachments.
2. Build a term graph from distinct sets of alphabetic terms. Default windows span nine terms and advance by six. Alternatively, supply representative phrases. Edges use positive normalized pointwise mutual information (NPMI), discounted when support is low. The graph stops growing at about 60,000 sets or 380,000 edges.
3. Merge strongly related terms first. Pack groups using a document budget of a quarter of the corpus, with a minimum of six. A single frequent term may exceed that limit. Each term can have one extra placement in a related shard if the capacity check allows it.
4. Greedily choose the shard with the greatest remaining inverse-document-frequency weight. Break ties by lower shard ID. Continue until all candidate terms are covered. Deduplicate document IDs before scoring.
5. Score with a BM25-style term score and a sparse TF-IDF cosine component. Related mode expands the query with downweighted graph neighbors. People and channels always require a direct term or prefix. The response includes up to 48 results, a total and coverage information.

## Limits and operation

- Queries allow 180 characters. The first 32 eligible terms are used. An unknown prefix of three or more characters expands to at most 24 words.
- A space indexes the newest 30,000 records or roughly 8 MiB of input, whichever comes first. The server reports `coverage.limited` on truncation. It reads up to 32 KiB from each eligible `.txt`, `.md`, `.csv`, `.json`, `.rst`, `.tsv`, `.log`, `.ics` and `.vtt` attachment. Other files are searchable by metadata.
- Four spaces can be cached at once. The first lookup after a content change, eviction or restart builds a fresh index. Requests to this in-process engine are serialized. Large or unusual vocabularies can hit the memory or time limit. Hosts can still retrieve original content through the ordinary product APIs.
- To use a curated vocabulary, put one representative phrase per line in `<data>/search/<numeric-space-id>.txt` and restart the server. Use UTF-8. The reader takes the first 512 KiB, skips empty or oversized lines and uses only terms in the space. With valid lines present, these phrases supply the graph instead of content windows. The phrases are private server configuration. Avoid including confidential query logs.
- The portable `search/index.wasm` is checked in. To rebuild with Rust and its `wasm32-unknown-unknown` target, run `bash scripts/index.sh` followed by `go build -trimpath -o corona .`. There is no Rust runtime to install on clients.

## Measuring query routing

A local test used the first 10,000 distinct normalized queries in a set of MS MARCO pairs with 19,979 unique documents and 50,718 terms. The final 1,000 queries were held out. The phrase run used the first 9,000 queries to construct the graph. The default run used document windows only. Both indexed the same document collection. No dataset or query text is bundled.

| Graph source | Shards | Mean shards read | Same-size MD5 baseline | Reduction | Fewer / equal / more probes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Content windows | 115 | 4.887 | 4.961 | 1.49% | 155 / 746 / 99 |
| Representative queries | 118 | 4.675 | 5.040 | 7.24% | 309 / 647 / 44 |

For each run, the control assigns each known query term to its MD5 hash modulo that run’s shard count. The comparison counts distinct shards touched. These percentages describe routing work only. They imply neither a matching latency improvement nor higher judged relevance. The largest shard held 17,264 document references in each run, illustrating the frequent-term exception. Total document references across shards were 635,434 and 646,991 respectively.

For all 1,000 held-out queries in each run, routed candidate counts and ordered top 48 IDs matched an exhaustive scan scored by the same formula. The control checks known terms only, without prefix expansion or related matches. It does not evaluate human relevance labels.

To repeat on local Parquet pairs with columns `query`, `doc_id` and `doc_text`, install Python 3, PyArrow and Rust, then run the following from the source root.

```sh
python3 tests/evaluate.py /path/to/pairs.parquet --source content
python3 tests/evaluate.py /path/to/pairs.parquet --source queries
go test -run TestSearch -bench Search -benchmem
```

The evaluation compiles a temporary native Rust harness with the production indexing code. Go integration tests exercise the embedded WebAssembly module.
