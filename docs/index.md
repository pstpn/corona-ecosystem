# Search index

The server runs the Rust index in WebAssembly. A shard groups terms that share documents. The [Search](search.md) chapter covers the controls in the app.

## Group terms

1. Count words that occur together in overlapping text windows or supplied phrases.
2. Weight word pairs with normalized pointwise mutual information (NPMI). Discount pairs that occur rarely.
3. Group strongly related terms. Place each group in the shard that adds the fewest unique documents within the capacity limit.

A term can appear in one additional shard. Both placements reuse its posting list.

## Route a query

Pick the shard with the greatest sum of inverse document frequencies (IDF) for unmatched query terms. Repeat until all known terms are covered.

Deduplicate candidates. Rank by a BM25-style score and cosine similarity between sparse term vectors. Return up to 48 hits.

## Add example phrases

Create `search/SPACE_ID.txt` in the data directory. Replace `SPACE_ID` with the numeric ID. Write one phrase per line and restart Corona.

The server reads up to 512 KiB. It needs no external model or stored query history.

## Search across languages

By default, the index runs entirely inside the server. An operator can add a [local multilingual encoder](https://github.com/pstpn/corona-ecosystem/blob/main/docs/encoder.md) on Linux. With **Related matches** on, a query in one language can find a message written in another.

Corona keeps matches for all the words first. It can add up to five suggestions from the first 1,024 messages, files and events ordered by date, newest first. The encoder reads the first 1,024 bytes of each entry. It uses no text from other spaces.

The first related search starts indexing in the background. Word search still works while the model loads or if the encoder is unavailable.

## Know the limits

| Resource | Limit |
| --- | --- |
| Space | 30,000 records or about 8 MiB of input |
| Text attachment | First 32 KiB |
| Pictures and PDFs | Metadata only |
| Index cache | Recent spaces, two concurrent builds |

Set `CORONA_SEARCH_INDEXES=8` or `-search-indexes 8` to cache eight spaces instead of the default four. This limits memory use, not the number of groups. Each WebAssembly module can grow to 192 MiB, plus records and optional vectors. Slots are allocated on demand. A new search reuses the oldest idle slot or waits for a busy slot. Check **Account → Server usage → Search indexes**.

Corona flags partial indexes. Very common terms can exceed the normal shard size. See [verification](checks.md) for a comparison with exhaustive search.
