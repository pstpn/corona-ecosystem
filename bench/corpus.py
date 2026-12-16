"""Stream benchmark rows without adding any runtime dependency to Corona."""

import json


def read_rows(path, columns):
    if path.suffix.lower() == ".parquet":
        try:
            import pyarrow.parquet as pq
        except ModuleNotFoundError as err:
            raise SystemExit(
                "Parquet input needs PyArrow. Install it in a virtual environment "
                "or pass a .jsonl file instead."
            ) from err
        with pq.ParquetFile(path) as source:
            for batch in source.iter_batches(batch_size=4000, columns=columns):
                yield from batch.to_pylist()
        return
    if path.suffix.lower() != ".jsonl":
        raise SystemExit("Choose a .jsonl or .parquet file.")
    with path.open(encoding="utf-8") as source:
        for index, line in enumerate(source, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as err:
                raise ValueError(f"{path.name}, line {index} contains invalid JSON") from err
            if not isinstance(row, dict) or not all(col in row for col in columns):
                raise ValueError(f"{path.name}, line {index} requires {', '.join(columns)}")
            yield row
