import json
import pathlib
import select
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
    mode = request["mode"]
    deadline = time.monotonic() + 45
    writes = False
    next_poll = 0

    def authorize(action, *_):
        nonlocal writes
        if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH):
            return sqlite3.SQLITE_DENY
        if action in (sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE):
            writes = True
        return sqlite3.SQLITE_OK

    def interrupted():
        nonlocal next_poll
        now = time.monotonic()
        if now < next_poll:
            return 0
        next_poll = now + 0.05
        return int(now > deadline or bool(select.select([sys.stdin], [], [], 0)[0]))

    with sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=3, isolation_level=None) as connection:
        if mode == "rwc" and connection.execute("PRAGMA page_count").fetchone()[0] == 0:
            connection.executescript("BEGIN IMMEDIATE; COMMIT;")
        connection.set_progress_handler(interrupted, 1000)
        connection.set_authorizer(authorize)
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
                if not writes:
                    break
        return {
            "columns": columns, "rows": rows,
            "affected": None if cursor.rowcount < 0 else cursor.rowcount,
            "truncated": truncated,
        }


try:
    print(json.dumps(execute(json.loads(sys.stdin.buffer.readline())), ensure_ascii=False))
except (OSError, sqlite3.Error, ValueError) as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
