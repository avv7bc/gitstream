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
    return str(value)


def execute(request):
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

    if mode == "rwc" and connection.execute("PRAGMA page_count").fetchone()[0] == 0:
        connection.executescript("BEGIN IMMEDIATE; COMMIT;")
    connection.set_progress_handler(interrupted, 1000)
    connection.set_authorizer(authorize)
    cursor = connection.execute(request["sql"])
    columns = [{"name": item[0], "dataType": None} for item in cursor.description or ()]
    if request.get("export"):
        print(json.dumps([col["name"] for col in columns], ensure_ascii=False))
        for row in cursor:
            print(json.dumps([cell(value) for value in row], ensure_ascii=False))
        return None
    rows = []
    truncated = False
    bytes_used = 0
    for row in cursor:
        if len(rows) < request["limit"] and bytes_used < 12 * 1024 * 1024:
            cells = [cell(value) for value in row]
            bytes_used += len(json.dumps(cells, ensure_ascii=False).encode("utf-8"))
            if bytes_used <= 12 * 1024 * 1024:
                rows.append(cells)
            else:
                truncated = True
        else:
            truncated = True
            if not writes:
                break
    return {
        "columns": columns, "rows": rows,
        "affected": None if cursor.rowcount < 0 else cursor.rowcount,
        "truncated": truncated,
    }

connection = None
while True:
    line = sys.stdin.buffer.readline()
    if not line:
        break
    request = json.loads(line)
    persistent = request.get("persistent", False)
    try:
        if connection is None:
            path = pathlib.Path(request["path"]).expanduser().absolute()
            connection = sqlite3.connect(path.as_uri() + "?mode=" + request["mode"], uri=True,
                                         timeout=3, isolation_level=None)
        result = execute(request)
        print(json.dumps(result, ensure_ascii=False))
    except (OSError, sqlite3.Error, ValueError) as error:
        if not persistent:
            print(str(error), file=sys.stderr)
            sys.exit(1)
        print(json.dumps({"error": str(error)}))
    if not persistent:
        break
if connection is not None:
    connection.close()
