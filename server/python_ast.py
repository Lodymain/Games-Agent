"""Parse Python source without executing it and emit a compact JSON summary."""

import ast
import json
import sys

MAX_SYMBOLS = 80


def line_count(source):
    return len(source.splitlines()) if source else 0


def symbol(kind, name, node):
    return {
        "kind": kind,
        "name": str(name)[:160],
        "line": getattr(node, "lineno", 0) or 0,
    }


def parse(source):
    stats = {
        "lines": line_count(source),
        "characters": len(source),
        "functions": 0,
        "classes": 0,
        "imports": 0,
        "statements": 0,
    }
    symbols = []
    try:
        tree = ast.parse(source, filename="source.py")
    except SyntaxError as error:
        return {
            "valid": False,
            "stats": stats,
            "symbols": [],
            "diagnostics": [{
                "line": error.lineno or 1,
                "column": error.offset or 1,
                "message": str(error.msg or "Invalid Python syntax")[:300],
            }],
        }
    except (ValueError, RecursionError):
        return {
            "valid": False,
            "stats": stats,
            "symbols": [],
            "diagnostics": [{
                "line": 1,
                "column": 1,
                "message": "The Python source could not be parsed safely.",
            }],
        }

    for node in ast.walk(tree):
        if isinstance(node, ast.stmt):
            stats["statements"] += 1
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            stats["functions"] += 1
            if len(symbols) < MAX_SYMBOLS:
                kind = "async_function" if isinstance(node, ast.AsyncFunctionDef) else "function"
                symbols.append(symbol(kind, node.name, node))
        elif isinstance(node, ast.ClassDef):
            stats["classes"] += 1
            if len(symbols) < MAX_SYMBOLS:
                symbols.append(symbol("class", node.name, node))
        elif isinstance(node, ast.Import):
            for alias in node.names:
                stats["imports"] += 1
                if len(symbols) < MAX_SYMBOLS:
                    symbols.append(symbol("import", alias.name, node))
        elif isinstance(node, ast.ImportFrom):
            module = "." * node.level + (node.module or "")
            stats["imports"] += 1
            if len(symbols) < MAX_SYMBOLS:
                symbols.append(symbol("import", module or "<relative>", node))

    return {
        "valid": True,
        "stats": stats,
        "symbols": symbols,
        "diagnostics": [],
    }


def main():
    source = sys.stdin.read()
    json.dump(parse(source), sys.stdout, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
