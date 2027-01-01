"""Isolated, in-memory SQLite JSON bridge. Submitted SQL never opens a database file."""

import base64
import json
import math
import sqlite3
import sys

MAX_OPERATIONS = 100
MAX_SQL_CHARACTERS = 10000
MAX_PARAMS = 100
MAX_ROWS = 100


class BridgeError(Exception):
    def __init__(self, message, code="SQLITE_INVALID_REQUEST"):
        super().__init__(message)
        self.code = code


def authorizer(action, arg1, arg2, database, source):
    # The connection is always :memory:. Deny operations that could escape it.
    denied = {
        getattr(sqlite3, "SQLITE_ATTACH", object()),
        getattr(sqlite3, "SQLITE_DETACH", object()),
        getattr(sqlite3, "SQLITE_PRAGMA", object()),
    }
    if action in denied:
        return sqlite3.SQLITE_DENY
    if action == getattr(sqlite3, "SQLITE_FUNCTION", object()):
        function_name = (arg2 or arg1 or "").lower()
        if function_name in {"load_extension", "readfile", "writefile", "edit", "shell"}:
            return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def json_value(value):
    if isinstance(value, bytes):
        return {"$blob": base64.b64encode(value).decode("ascii")}
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    return value


def validate_operation(operation, index):
    if not isinstance(operation, dict) or not isinstance(operation.get("sql"), str):
        raise BridgeError(f"operations[{index}].sql must be a string.")
    sql = operation["sql"]
    if not sql.strip():
        raise BridgeError(f"operations[{index}].sql must not be empty.")
    if len(sql) > MAX_SQL_CHARACTERS:
        raise BridgeError(f"operations[{index}].sql is too large.")
    params = operation.get("params", [])
    if not isinstance(params, list) or len(params) > MAX_PARAMS:
        raise BridgeError(f"operations[{index}].params must be an array with at most {MAX_PARAMS} items.")
    if any(isinstance(value, (dict, list)) for value in params):
        raise BridgeError(f"operations[{index}].params must contain scalar values.")
    return sql, params


def run(request):
    if not isinstance(request, dict) or not isinstance(request.get("operations"), list):
        raise BridgeError("operations must be an array.")
    operations = request["operations"]
    if not operations or len(operations) > MAX_OPERATIONS:
        raise BridgeError(f"operations must contain between 1 and {MAX_OPERATIONS} items.")

    connection = sqlite3.connect(":memory:", isolation_level=None)
    connection.set_authorizer(authorizer)
    results = []
    try:
        for index, operation in enumerate(operations):
            sql, params = validate_operation(operation, index)
            try:
                cursor = connection.execute(sql, params)
                if cursor.description:
                    rows = cursor.fetchmany(MAX_ROWS + 1)
                    truncated = len(rows) > MAX_ROWS
                    rows = rows[:MAX_ROWS]
                    results.append({
                        "index": index,
                        "columns": [column[0] for column in cursor.description],
                        "rows": [[json_value(value) for value in row] for row in rows],
                        "rowCount": len(rows),
                        "truncated": truncated,
                    })
                else:
                    results.append({
                        "index": index,
                        "rowCount": max(cursor.rowcount, 0),
                        "lastInsertRowid": cursor.lastrowid,
                        "truncated": False,
                    })
            except sqlite3.Error as error:
                raise BridgeError(f"SQLite operation {index} failed: {type(error).__name__}.", "SQLITE_EXECUTION_FAILED") from error
    finally:
        connection.close()
    return {
        "ok": True,
        "database": "sqlite-memory",
        "statementCount": len(operations),
        "results": results,
        "persistent": False,
    }


def main():
    try:
        request = json.load(sys.stdin)
        result = run(request)
        sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
    except BridgeError as error:
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": error.code, "message": str(error)}}, separators=(",", ":")))
        sys.exit(2)
    except (json.JSONDecodeError, UnicodeDecodeError):
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": "SQLITE_INVALID_JSON", "message": "Request must be valid JSON."}}, separators=(",", ":")))
        sys.exit(2)
    except Exception:
        # Do not expose paths, SQL text, parameters, or local error details.
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": "SQLITE_BRIDGE_FAILED", "message": "SQLite bridge failed."}}, separators=(",", ":")))
        sys.exit(2)


if __name__ == "__main__":
    main()
