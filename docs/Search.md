# Search a space

Press **⌘ K** or **Ctrl K**, or select the magnifying glass. Search stays within the open group or direct chat. Choose a result to open the original item.

## Find a match

Type at least three characters to match a word prefix. Russian е and ё are treated alike.

Turn on **Related matches** to include likely typos and words that occur together. Exact matches come first. Small groups may have too little text for reliable suggestions.

## Search this guide

Use **/** to focus the search bar. The guide searches the current language, including API endpoints, on this device. It works offline and falls back to substring matching when WebAssembly is unavailable.

## Build the index

The server runs the Rust index in WebAssembly. A shard groups terms that share documents.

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

## Know the limits

| Resource | Limit |
| --- | --- |
| Space | 30,000 records or about 8 MiB of input |
| Text attachment | First 32 KiB |
| Pictures and PDFs | Metadata only |
| Index cache | Four spaces, two concurrent builds |

Corona flags partial indexes. Very common terms can exceed the normal shard size. See [verification](Checks.md) for a comparison with exhaustive search.
