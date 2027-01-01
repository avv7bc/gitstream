import json
import os
import pathlib
import select
import sqlite3
import sys
import tempfile
import time
from contextlib import closing

try:
    args = json.loads(sys.stdin.buffer.readline())
    src = pathlib.Path(args["source"]).expanduser().absolute()
    dst = pathlib.Path(args["destination"]).expanduser().absolute()
    deadline = time.monotonic() + 900

    def progress(_status, _remaining, _total):
        if time.monotonic() > deadline or select.select([sys.stdin], [], [], 0)[0]:
            raise OSError("Backup interrupted")

    with tempfile.NamedTemporaryFile(dir=dst.parent) as temp:
        with closing(sqlite3.connect(src.as_uri() + "?mode=ro", uri=True)) as input_db:
            with closing(sqlite3.connect(temp.name)) as output_db:
                input_db.backup(output_db, pages=200, progress=progress)
                if output_db.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                    raise sqlite3.DatabaseError("Could not normalize the SQLite archive journal")
                result = output_db.execute("PRAGMA quick_check").fetchone()[0]
                if result != "ok":
                    raise sqlite3.DatabaseError(result)
        os.fsync(temp.fileno())
        os.link(temp.name, dst)
    print(json.dumps({"columns": [], "rows": [], "affected": None, "truncated": False}))
except (OSError, sqlite3.Error, ValueError) as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
