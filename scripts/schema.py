"""Read the checked-in schema in an empty in-memory database for the offline guide."""

import argparse
import json
import sqlite3
from contextlib import closing
from itertools import groupby
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def describe(sql):
    def pragma(operation, table):
        return db.execute(f"SELECT * FROM pragma_{operation}(?)", (table,)).fetchall()

    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript(sql)
        tables = {}
        for (name,) in db.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ):
            columns = pragma("table_info", name)
            fields = [[c["name"], c["type"], c["pk"], c["notnull"]] for c in columns]
            unique = [
                [c["name"] for c in pragma("index_info", index["name"])]
                for index in pragma("index_list", name)
                if index["unique"] and index["origin"] != "pk"
            ]
            refs = []
            rows = sorted(pragma("foreign_key_list", name), key=lambda r: (r["id"], r["seq"]))
            for _, group in groupby(rows, key=lambda row: row["id"]):
                keys = list(group)
                target = keys[0]["table"]
                primary = [
                    c["name"]
                    for c in sorted(pragma("table_info", target), key=lambda r: r["pk"])
                    if c["pk"]
                ]
                refs.append(
                    {
                        "from": [k["from"] for k in keys],
                        "table": target,
                        "to": [k["to"] or primary[k["seq"]] for k in keys],
                        "delete": keys[0]["on_delete"],
                    }
                )
            tables[name] = {
                "columns": fields,
                "unique": sorted(unique),
                "foreign": sorted(refs, key=lambda r: r["from"]),
            }
        return {"version": db.execute("PRAGMA user_version").fetchone()[0], "tables": tables}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    model = describe((ROOT / "schema.sql").read_text(encoding="utf-8"))
    path = ROOT / "manual/schema.json"
    if args.check:
        if model != json.loads(path.read_text(encoding="utf-8")):
            raise SystemExit("Run python3 scripts/schema.py to refresh the database reference.")
    else:
        path.write_text(json.dumps(model, indent=2) + "\n", encoding="utf-8")
    print(f"SQLite schema {model['version']} · {len(model['tables'])} tables")


if __name__ == "__main__":
    main()
