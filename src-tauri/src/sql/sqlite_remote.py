import json
import pathlib
import sqlite3
import sys
import time


def cell(value):
    if value is None:
        return None
    if isinstance(value, bytes):
        return f"[BLOB · {len(value)} bytes]"
    text = str(value).encode("utf-8")
    if len(text) > 8192:
        return text[:8192].decode("utf-8", "ignore") + "…"
    return text.decode("utf-8")


def execute(request):
    path = pathlib.Path(request["path"]).expanduser().absolute()
    read_only = request["read_only"]
    mode = "ro" if read_only else "rw"
    deadline = time.monotonic() + 45
    with sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=3, isolation_level=None) as connection:
        connection.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
        connection.set_authorizer(
            lambda action, *_: sqlite3.SQLITE_DENY
            if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH)
            else sqlite3.SQLITE_OK
        )
        cursor = connection.execute(request["sql"])
        columns = [{"name": item[0], "dataType": None} for item in cursor.description or ()]
        rows = []
        truncated = False
        bytes_used = 0
        for row in cursor:
            if len(rows) < request["limit"] and bytes_used < 12 * 1024 * 1024:
                cells = [cell(value) for value in row]
                bytes_used += len(json.dumps(cells, ensure_ascii=False).encode("utf-8"))
                rows.append(cells)
            else:
                truncated = True
                if read_only:
                    break
        return {
            "columns": columns, "rows": rows,
            "affected": None if cursor.rowcount < 0 else cursor.rowcount,
            "truncated": truncated,
        }


try:
    print(json.dumps(execute(json.load(sys.stdin)), ensure_ascii=False))
except (OSError, sqlite3.Error, ValueError) as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
