"""Persistent SQLite-backed memory, knowledge graph, extraction, and snapshots.

The database path is supplied only by the trusted runtime environment. Database
paths and connection strings are rejected in tool arguments; never store secrets.
"""

import difflib
import json
import math
import os
import re
import sqlite3
import sys
import unicodedata
import uuid
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

MAX_TEXT = 200000
MAX_ITEMS = 500
MAX_METADATA = 20000
DEFAULT_NAMESPACE = "default"
STOP_WORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "is", "it",
    "of", "on", "or", "that", "the", "this", "to", "with", "o", "os", "as", "de", "da",
    "do", "das", "dos", "e", "em", "para", "com", "um", "uma", "uns", "umas", "que", "se",
}
SYNONYM_GROUPS = [
    {"database", "sql", "sqlite", "postgresql", "base", "dados", "banco"},
    {"memory", "memoria", "record", "registo", "informacao"},
    {"web", "website", "site", "pagina", "page"},
    {"audio", "sound", "som"},
    {"image", "picture", "imagem", "foto"},
    {"code", "program", "programa", "source", "codigo"},
    {"test", "tests", "teste", "testes"},
    {"agent", "agente", "assistant", "assistente"},
]
TECHNOLOGIES = [
    "SQLite", "PostgreSQL", "Python", "TypeScript", "JavaScript", "Rust", "XZARVON",
    "MCP", "API", "JSON", "HTML", "CSS", "React", "Node.js", "Docker", "Git",
]


class BridgeError(Exception):
    def __init__(self, message, code="MEMORY_INVALID_REQUEST"):
        super().__init__(message)
        self.code = code


def fail(message, code="MEMORY_INVALID_REQUEST"):
    raise BridgeError(message, code)


def clean_text(value, label="text", allow_empty=False):
    if not isinstance(value, str) or (not allow_empty and not value.strip()):
        fail(f"{label} must be a non-empty string.")
    if len(value) > MAX_TEXT:
        fail(f"{label} must be {MAX_TEXT} characters or fewer.")
    return value


def clean_namespace(value):
    if value is None:
        value = DEFAULT_NAMESPACE
    if not isinstance(value, str) or not value.strip() or len(value) > 100:
        fail("namespace must be a non-empty string of at most 100 characters.")
    return value.strip()


def clean_id(value, label="id"):
    value = clean_text(value, label)
    if len(value) > 120 or not re.fullmatch(r"[A-Za-z0-9_.:-]+", value):
        fail(f"{label} contains invalid characters.")
    return value


def integer_in_range(value, minimum, maximum):
    return not isinstance(value, bool) and isinstance(value, int) and minimum <= value <= maximum


def clean_metadata(value):
    if value is None:
        return {}
    if not isinstance(value, dict):
        fail("metadata must be an object.")
    try:
        encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError):
        fail("metadata must contain JSON values.")
    if len(encoded) > MAX_METADATA:
        fail("metadata is too large.")
    return value


def iso_time(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace("+00:00", "Z")


def uid(prefix):
    return f"{prefix}_{uuid.uuid4().hex}"


def fold(value):
    normalized = unicodedata.normalize("NFKD", str(value).lower())
    return "".join(character for character in normalized if not unicodedata.combining(character))


def stem(word):
    for suffix in ("ization", "isation", "amento", "idade"):
        if word.endswith(suffix) and len(word) > len(suffix) + 3:
            return word[: -len(suffix)]
    for suffix in ("ing", "ed", "es", "s"):
        if word.endswith(suffix) and len(word) > len(suffix) + 3:
            return word[: -len(suffix)]
    return word


def tokens(value):
    words = re.findall(r"[\wÀ-ÿ]+", fold(value), re.UNICODE)
    return [stem(word) for word in words if len(word) > 1 and word not in STOP_WORDS]


def expand_words(words):
    expanded = set(words)
    folded_groups = [{fold(word) for word in group} for group in SYNONYM_GROUPS]
    for group in folded_groups:
        if set(words) & group:
            expanded.update(group)
    return expanded


def semantic_score(query, text):
    query_words = set(tokens(query))
    text_words = set(tokens(text))
    if not query_words or not text_words:
        return 0.0
    expanded_query = expand_words(query_words)
    expanded_text = expand_words(text_words)
    direct = len(query_words & text_words)
    related = len(expanded_query & expanded_text)
    union = expanded_query | expanded_text
    jaccard = len(expanded_query & expanded_text) / len(union) if union else 0
    phrase_boost = 2 if fold(query).strip() in fold(text) else 0
    if not direct and not related and not phrase_boost:
        return 0.0
    sequence = difflib.SequenceMatcher(None, fold(query), fold(text[:500])).ratio()
    return round(direct * 3 + related + jaccard * 2 + phrase_boost + sequence * 0.25, 4)


def connect():
    configured = os.environ.get("XZARVON_MEMORY_DB")
    database = Path(configured) if configured else Path.cwd() / "output" / "xzarvon" / "memory.sqlite"
    try:
        database.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(str(database), timeout=5)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS memories (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                text TEXT NOT NULL,
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS memories_namespace ON memories(namespace, updated_at);
            CREATE TABLE IF NOT EXISTS snapshots (
                task_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                state TEXT NOT NULL,
                version INTEGER NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS snapshot_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT NOT NULL,
                version INTEGER NOT NULL,
                state TEXT NOT NULL,
                created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS entities (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS entities_namespace ON entities(namespace, name);
            CREATE TABLE IF NOT EXISTS relations (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                relation TEXT NOT NULL,
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL,
                FOREIGN KEY(source_id) REFERENCES entities(id) ON DELETE CASCADE,
                FOREIGN KEY(target_id) REFERENCES entities(id) ON DELETE CASCADE,
                UNIQUE(namespace, source_id, target_id, relation)
            );
            """
        )
        return connection
    except (OSError, sqlite3.Error):
        fail("The memory database could not be opened.", "MEMORY_DATABASE_UNAVAILABLE")


def parse_metadata(value):
    try:
        return json.loads(value or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}


def memory_payload(row, full=False, include_metadata=False):
    if row is None:
        return None
    payload = {
        "id": row["id"],
        "namespace": row["namespace"],
        "snippet": row["text"][:240],
        "createdAt": iso_time(row["created_at"]),
        "updatedAt": iso_time(row["updated_at"]),
    }
    if full:
        payload["text"] = row["text"]
    if full or include_metadata:
        payload["metadata"] = parse_metadata(row["metadata"])
    return payload


def get_memory(connection, memory_id, namespace=None):
    if namespace is None:
        return connection.execute("SELECT * FROM memories WHERE id = ?", (memory_id,)).fetchone()
    return connection.execute(
        "SELECT * FROM memories WHERE id = ? AND namespace = ?", (memory_id, namespace)
    ).fetchone()


def optional_namespace(args):
    return clean_namespace(args["namespace"]) if args.get("namespace") is not None else None


def put_memory(connection, args):
    text = clean_text(args.get("text"), "text")
    namespace = clean_namespace(args.get("namespace"))
    metadata = clean_metadata(args.get("metadata"))
    memory_id = clean_id(args["id"], "id") if args.get("id") is not None else uid("mem")
    existing = get_memory(connection, memory_id)
    if existing and existing["namespace"] != namespace:
        fail("Memory id already exists in another namespace.", "MEMORY_NAMESPACE_CONFLICT")
    timestamp = datetime.now(timezone.utc).timestamp()
    normalized = " ".join(text.split()).casefold()
    duplicate = connection.execute(
        "SELECT * FROM memories WHERE namespace = ? AND text = ? AND id != ? LIMIT 1",
        (namespace, normalized, memory_id),
    ).fetchone()
    # Compare normalized content in Python as well as the stored original.
    if duplicate is None:
        for row in connection.execute("SELECT * FROM memories WHERE namespace = ?", (namespace,)):
            if " ".join(row["text"].split()).casefold() == normalized and row["id"] != memory_id:
                duplicate = row
                break
    if duplicate is not None:
        return {"action": "put", "memory": memory_payload(duplicate, full=args.get("includeText") is True), "duplicate": True}
    if existing:
        connection.execute(
            "UPDATE memories SET text = ?, metadata = ?, updated_at = ? WHERE id = ?",
            (text, json.dumps(metadata, ensure_ascii=False, sort_keys=True), timestamp, memory_id),
        )
        action = "updated"
    else:
        connection.execute(
            "INSERT INTO memories(id, namespace, text, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (memory_id, namespace, text, json.dumps(metadata, ensure_ascii=False, sort_keys=True), timestamp, timestamp),
        )
        action = "put"
    connection.commit()
    return {"action": action, "memory": memory_payload(get_memory(connection, memory_id), full=args.get("includeText") is True), "duplicate": False}


def vault_action(connection, args):
    action = args.get("action", "put" if args.get("text") is not None else "list")
    if action == "put":
        return put_memory(connection, args)
    if action == "get":
        row = get_memory(connection, clean_id(args.get("id"), "id"), optional_namespace(args))
        if row is None:
            fail("Memory not found.", "MEMORY_NOT_FOUND")
        return {"action": "get", "memory": memory_payload(row, full=True)}
    if action == "list":
        namespace = clean_namespace(args.get("namespace"))
        limit = args.get("limit", 50)
        if not integer_in_range(limit, 1, 50):
            fail("limit must be an integer between 1 and 50.")
        rows = connection.execute(
            "SELECT * FROM memories WHERE namespace = ? ORDER BY updated_at DESC LIMIT ?",
            (namespace, limit),
        ).fetchall()
        return {"action": "list", "memories": [memory_payload(row) for row in rows], "count": len(rows)}
    if action == "delete":
        memory_id = clean_id(args.get("id"), "id")
        namespace = optional_namespace(args)
        if namespace is None:
            cursor = connection.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
        else:
            cursor = connection.execute("DELETE FROM memories WHERE id = ? AND namespace = ?", (memory_id, namespace))
        connection.commit()
        return {"action": "delete", "id": memory_id, "deleted": cursor.rowcount > 0}
    fail("action must be put, get, list, or delete.")


def search_action(connection, args):
    query = clean_text(args.get("query"), "query")
    namespace = clean_namespace(args.get("namespace"))
    limit = args.get("limit", 10)
    if not integer_in_range(limit, 1, 50):
        fail("limit must be an integer between 1 and 50.")
    rows = connection.execute("SELECT * FROM memories WHERE namespace = ?", (namespace,)).fetchall()
    ranked = sorted(
        ((row, semantic_score(query, row["text"])) for row in rows),
        key=lambda item: item[1],
        reverse=True,
    )
    results = [
        {**memory_payload(row, include_metadata=args.get("includeMetadata") is True), "score": score}
        for row, score in ranked[:limit] if score > 0
    ]
    return {
        "action": "search",
        "query": query,
        "results": results,
        "count": len(results),
        "method": "local hybrid keyword/synonym/vector-like heuristic; no external embedding model",
    }


def update_action(connection, args):
    memory_id = clean_id(args.get("id"), "id")
    row = get_memory(connection, memory_id, optional_namespace(args))
    if row is None:
        fail("Memory not found.", "MEMORY_NOT_FOUND")
    text = args.get("text")
    metadata = args.get("metadata")
    if text is None and metadata is None:
        fail("text or metadata is required.")
    new_text = clean_text(text, "text") if text is not None else row["text"]
    merged_metadata = parse_metadata(row["metadata"])
    if metadata is not None:
        merged_metadata.update(clean_metadata(metadata))
    normalized = " ".join(new_text.split()).casefold()
    for other in connection.execute("SELECT * FROM memories WHERE namespace = ? AND id != ?", (row["namespace"], memory_id)):
        if " ".join(other["text"].split()).casefold() == normalized:
            return {
                "action": "update",
                "memory": memory_payload(other, full=args.get("includeText") is True, include_metadata=True),
                "duplicate": True,
            }
    timestamp = datetime.now(timezone.utc).timestamp()
    connection.execute(
        "UPDATE memories SET text = ?, metadata = ?, updated_at = ? WHERE id = ?",
        (new_text, json.dumps(merged_metadata, ensure_ascii=False, sort_keys=True), timestamp, memory_id),
    )
    connection.commit()
    return {
        "action": "update",
        "memory": memory_payload(get_memory(connection, memory_id), full=args.get("includeText") is True, include_metadata=True),
        "duplicate": False,
    }


def clean_action(connection, args):
    namespace = clean_namespace(args.get("namespace"))
    max_age_days = args.get("maxAgeDays")
    if max_age_days is not None and (
        isinstance(max_age_days, bool)
        or not isinstance(max_age_days, (int, float))
        or not math.isfinite(max_age_days)
        or max_age_days < 0
    ):
        fail("maxAgeDays must be a non-negative finite number.")
    rows = connection.execute("SELECT * FROM memories WHERE namespace = ?", (namespace,)).fetchall()
    by_normalized = {}
    for row in rows:
        key = " ".join(row["text"].split()).casefold()
        by_normalized.setdefault(key, []).append(row)
    candidates = {}
    for group in by_normalized.values():
        if len(group) > 1:
            keeper = max(group, key=lambda row: row["updated_at"])
            for row in group:
                if row["id"] != keeper["id"]:
                    candidates.setdefault(row["id"], {"id": row["id"], "reasons": []})["reasons"].append("duplicate")
    now = datetime.now(timezone.utc).timestamp()
    for row in rows:
        metadata = parse_metadata(row["metadata"])
        reasons = candidates.setdefault(row["id"], {"id": row["id"], "reasons": []})["reasons"]
        if max_age_days is not None and now - row["updated_at"] > max_age_days * 86400:
            reasons.append("old")
        if metadata.get("archived") is True or (isinstance(metadata.get("importance"), (int, float)) and metadata["importance"] <= 0):
            reasons.append("irrelevant")
    candidates = [value for value in candidates.values() if value["reasons"]]
    apply = args.get("apply") is True and args.get("confirmed") is True
    removed = 0
    if apply and candidates:
        connection.executemany("DELETE FROM memories WHERE id = ?", [(item["id"],) for item in candidates])
        connection.commit()
        removed = len(candidates)
    return {
        "action": "clean",
        "candidates": candidates,
        "candidateCount": len(candidates),
        "removedCount": removed,
        "dryRun": not apply,
        "method": "exact duplicate, age, and explicit archived/non-positive-importance heuristics",
    }


def snapshot_action(connection, args):
    action = args.get("action", "put")
    if action not in {"put", "get", "list", "delete"}:
        fail("action must be put, get, list, or delete.")
    if action == "list":
        task_id = clean_id(args["taskId"], "taskId") if args.get("taskId") is not None else None
        namespace = optional_namespace(args)
    else:
        task_id = clean_id(args.get("taskId"), "taskId")
        namespace = clean_namespace(args.get("namespace")) if action == "put" else optional_namespace(args)

    if action == "put":
        if "state" not in args:
            fail("state must be a JSON value.")
        try:
            state = json.dumps(args["state"], ensure_ascii=False, sort_keys=True, allow_nan=False)
        except (TypeError, ValueError):
            fail("state must contain JSON values.")
        if len(state) > MAX_TEXT:
            fail("state is too large.")
        row = connection.execute("SELECT * FROM snapshots WHERE task_id = ?", (task_id,)).fetchone()
        if row and row["namespace"] != namespace:
            fail("Snapshot taskId already exists in another namespace.", "SNAPSHOT_NAMESPACE_CONFLICT")
        version = (row["version"] + 1) if row else 1
        timestamp = datetime.now(timezone.utc).timestamp()
        if row:
            connection.execute(
                "UPDATE snapshots SET state = ?, version = ?, updated_at = ? WHERE task_id = ? AND namespace = ?",
                (state, version, timestamp, task_id, namespace),
            )
        else:
            connection.execute(
                "INSERT INTO snapshots(task_id, namespace, state, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (task_id, namespace, state, version, timestamp, timestamp),
            )
        connection.execute(
            "INSERT INTO snapshot_versions(task_id, version, state, created_at) VALUES (?, ?, ?, ?)",
            (task_id, version, state, timestamp),
        )
        connection.commit()
        return {"action": "put", "taskId": task_id, "namespace": namespace, "version": version, "updatedAt": iso_time(timestamp)}

    if action == "list":
        conditions = []
        values = []
        if namespace is not None:
            conditions.append("namespace = ?")
            values.append(namespace)
        if task_id is not None:
            conditions.append("task_id = ?")
            values.append(task_id)
        where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
        rows = connection.execute(
            f"SELECT task_id, namespace, version, updated_at FROM snapshots{where} ORDER BY updated_at DESC LIMIT 50",
            values,
        ).fetchall()
        return {"action": "list", "snapshots": [{"taskId": row["task_id"], "namespace": row["namespace"], "version": row["version"], "updatedAt": iso_time(row["updated_at"])} for row in rows]}

    row = connection.execute("SELECT * FROM snapshots WHERE task_id = ?", (task_id,)).fetchone()
    if row is None or (namespace is not None and row["namespace"] != namespace):
        if action in {"get", "delete"}:
            if action == "get":
                fail("Snapshot not found.", "SNAPSHOT_NOT_FOUND")
            return {"action": "delete", "taskId": task_id, "deleted": False}
        fail("Snapshot not found.", "SNAPSHOT_NOT_FOUND")

    if action == "get":
        version = args.get("version")
        if version is not None:
            if isinstance(version, bool) or not isinstance(version, int) or version < 1:
                fail("version must be a positive integer.")
            historical = connection.execute(
                "SELECT * FROM snapshot_versions WHERE task_id = ? AND version = ?",
                (task_id, version),
            ).fetchone()
            if historical is None:
                fail("Snapshot version not found.", "SNAPSHOT_NOT_FOUND")
            return {
                "action": "get", "taskId": task_id, "namespace": row["namespace"],
                "version": historical["version"], "state": json.loads(historical["state"]),
                "createdAt": iso_time(historical["created_at"]),
            }
        return {
            "action": "get", "taskId": task_id, "namespace": row["namespace"],
            "version": row["version"], "state": json.loads(row["state"]), "updatedAt": iso_time(row["updated_at"]),
        }
    if action == "delete":
        connection.execute("DELETE FROM snapshot_versions WHERE task_id = ?", (task_id,))
        cursor = connection.execute("DELETE FROM snapshots WHERE task_id = ? AND namespace = ?", (task_id, row["namespace"]))
        connection.commit()
        return {"action": "delete", "taskId": task_id, "deleted": cursor.rowcount > 0}
    fail("action must be put, get, list, or delete.")


def entity_payload(row, include_metadata=False):
    payload = {
        "id": row["id"],
        "namespace": row["namespace"],
        "name": row["name"],
        "type": row["type"],
    }
    if include_metadata:
        payload["metadata"] = parse_metadata(row["metadata"])
    return payload


def upsert_entity(connection, namespace, value):
    if not isinstance(value, dict) or not isinstance(value.get("name"), str) or not value["name"].strip():
        fail("Each entity needs a name.")
    name = clean_text(value["name"], "entity.name")[:200]
    entity_type_value = value.get("type") or "topic"
    if not isinstance(entity_type_value, str):
        fail("entity.type must be a string.")
    entity_type = entity_type_value[:80]
    metadata = clean_metadata(value.get("metadata"))
    entity_id = clean_id(value["id"], "entity.id") if value.get("id") is not None else None
    if entity_id:
        row = connection.execute("SELECT * FROM entities WHERE id = ? AND namespace = ?", (entity_id, namespace)).fetchone()
        if row is None and connection.execute("SELECT 1 FROM entities WHERE id = ?", (entity_id,)).fetchone():
            fail("Entity id already exists in another namespace.", "ENTITY_NAMESPACE_CONFLICT")
        if row is None:
            duplicate = connection.execute(
                "SELECT * FROM entities WHERE namespace = ? AND name = ? COLLATE NOCASE AND type = ?",
                (namespace, name, entity_type),
            ).fetchone()
            if duplicate:
                fail("Entity id conflicts with an existing entity name and type.", "ENTITY_ID_CONFLICT")
    else:
        row = connection.execute(
            "SELECT * FROM entities WHERE namespace = ? AND name = ? COLLATE NOCASE AND type = ?",
            (namespace, name, entity_type),
        ).fetchone()
    timestamp = datetime.now(timezone.utc).timestamp()
    if row:
        merged = parse_metadata(row["metadata"])
        merged.update(metadata)
        connection.execute(
            "UPDATE entities SET name = ?, type = ?, metadata = ?, updated_at = ? WHERE id = ? AND namespace = ?",
            (name, entity_type, json.dumps(merged, ensure_ascii=False, sort_keys=True), timestamp, row["id"], namespace),
        )
        return row["id"]
    entity_id = entity_id or uid("entity")
    connection.execute(
        "INSERT INTO entities(id, namespace, name, type, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (entity_id, namespace, name, entity_type, json.dumps(metadata, ensure_ascii=False, sort_keys=True), timestamp, timestamp),
    )
    return entity_id


def resolve_entity(connection, namespace, reference):
    reference = clean_text(reference, "relation reference")[:200]
    row = connection.execute("SELECT * FROM entities WHERE id = ? AND namespace = ?", (reference, namespace)).fetchone()
    if row is None and connection.execute("SELECT 1 FROM entities WHERE id = ?", (reference,)).fetchone():
        fail("Entity reference belongs to another namespace.", "ENTITY_NAMESPACE_CONFLICT")
    if row is None:
        row = connection.execute("SELECT * FROM entities WHERE namespace = ? AND name = ? COLLATE NOCASE", (namespace, reference)).fetchone()
    if row:
        return row["id"]
    return upsert_entity(connection, namespace, {"name": reference, "type": "unknown"})


def upsert_relation(connection, namespace, value):
    if not isinstance(value, dict) or not all(isinstance(value.get(key), str) and value[key].strip() for key in ("source", "target", "relation")):
        fail("Each relation needs string source, target, and relation values.")
    source = resolve_entity(connection, namespace, value["source"])
    target = resolve_entity(connection, namespace, value["target"])
    relation = clean_text(value["relation"], "relation")[:100]
    metadata = clean_metadata(value.get("metadata"))
    row = connection.execute(
        "SELECT * FROM relations WHERE namespace = ? AND source_id = ? AND target_id = ? AND relation = ?",
        (namespace, source, target, relation),
    ).fetchone()
    if row:
        return row["id"]
    relation_id = uid("rel")
    timestamp = datetime.now(timezone.utc).timestamp()
    connection.execute(
        "INSERT INTO relations(id, namespace, source_id, target_id, relation, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (relation_id, namespace, source, target, relation, json.dumps(metadata, ensure_ascii=False, sort_keys=True), timestamp),
    )
    return relation_id


def graph_payload(connection, namespace, entity_id=None, query=None, depth=1, limit=50, include_metadata=False):
    if entity_id:
        reference = clean_text(entity_id, "entity")[:200]
        start = connection.execute("SELECT * FROM entities WHERE id = ? AND namespace = ?", (reference, namespace)).fetchone()
        if start is None:
            start = connection.execute(
                "SELECT * FROM entities WHERE namespace = ? AND name = ? COLLATE NOCASE", (namespace, reference)
            ).fetchone()
        if start is None:
            fail("Entity not found.", "ENTITY_NOT_FOUND")
        entity_id = start["id"]
        nodes = {start["id"]: start}
        edges = []
        frontier = {start["id"]}
        for _ in range(depth):
            if not frontier:
                break
            placeholders = ",".join("?" for _ in frontier)
            rows = connection.execute(
                f"SELECT * FROM relations WHERE namespace = ? AND (source_id IN ({placeholders}) OR target_id IN ({placeholders}))",
                (namespace, *frontier, *frontier),
            ).fetchall()
            next_frontier = set()
            for row in rows:
                if len(edges) >= limit:
                    break
                edges.append({"id": row["id"], "source": row["source_id"], "target": row["target_id"], "relation": row["relation"]})
                for entity_id_value in (row["source_id"], row["target_id"]):
                    if entity_id_value not in nodes:
                        entity = connection.execute(
                            "SELECT * FROM entities WHERE id = ? AND namespace = ?", (entity_id_value, namespace)
                        ).fetchone()
                        if entity:
                            nodes[entity_id_value] = entity
                            next_frontier.add(entity_id_value)
            frontier = next_frontier
        return {"nodes": [entity_payload(row, include_metadata) for row in list(nodes.values())[:limit]], "edges": edges[:limit]}
    rows = connection.execute("SELECT * FROM entities WHERE namespace = ?", (namespace,)).fetchall()
    if query:
        ranked = sorted(((row, semantic_score(query, row["name"] + " " + row["type"] + " " + row["metadata"])) for row in rows), key=lambda item: item[1], reverse=True)
        rows = [row for row, score in ranked if score > 0][:limit]
    else:
        rows = rows[:limit]
    ids = {row["id"] for row in rows}
    edge_rows = []
    if ids:
        placeholders = ",".join("?" for _ in ids)
        edge_rows = connection.execute(
            f"SELECT * FROM relations WHERE namespace = ? AND source_id IN ({placeholders}) AND target_id IN ({placeholders}) LIMIT ?",
            (namespace, *ids, *ids, limit),
        ).fetchall()
    return {
        "nodes": [entity_payload(row, include_metadata) for row in rows],
        "edges": [{"id": row["id"], "source": row["source_id"], "target": row["target_id"], "relation": row["relation"]} for row in edge_rows],
    }


def selected_graph_payload(connection, namespace, entity_ids, relations, limit=100):
    """Return only entities/edges produced by one extraction call."""
    ids = sorted(set(entity_ids))[:limit]
    if not ids:
        return {"nodes": [], "edges": []}
    placeholders = ",".join("?" for _ in ids)
    rows = connection.execute(
        f"SELECT * FROM entities WHERE namespace = ? AND id IN ({placeholders})",
        (namespace, *ids),
    ).fetchall()
    rows = sorted(rows, key=lambda row: (row["name"].casefold(), row["id"]))
    allowed = set(relations)
    edge_rows = connection.execute(
        f"SELECT * FROM relations WHERE namespace = ? AND source_id IN ({placeholders}) AND target_id IN ({placeholders})",
        (namespace, *ids, *ids),
    ).fetchall()
    edges = [
        {"id": row["id"], "source": row["source_id"], "target": row["target_id"], "relation": row["relation"]}
        for row in edge_rows
        if (row["source_id"], row["target_id"], row["relation"]) in allowed
    ][:limit]
    return {"nodes": [entity_payload(row) for row in rows], "edges": edges}


def graph_action(connection, args):
    namespace = clean_namespace(args.get("namespace"))
    action = args.get("action", "upsert" if args.get("entities") is not None or args.get("relations") is not None else "query")
    if action == "upsert":
        entities = args.get("entities", [])
        relations = args.get("relations", [])
        if not isinstance(entities, list) or not isinstance(relations, list) or len(entities) > 200 or len(relations) > 500:
            fail("entities must have at most 200 items and relations at most 500 items.")
        for entity in entities:
            upsert_entity(connection, namespace, entity)
        for relation in relations:
            upsert_relation(connection, namespace, relation)
        connection.commit()
        return {
            "action": "upsert",
            "graph": graph_payload(connection, namespace, limit=100, include_metadata=args.get("includeMetadata") is True),
        }
    if action == "query":
        entity_id = clean_text(args["entity"], "entity") if args.get("entity") is not None else None
        query = clean_text(args["query"], "query") if args.get("query") is not None else None
        depth = args.get("depth", 1)
        limit = args.get("limit", 50)
        if not integer_in_range(depth, 1, 3) or not integer_in_range(limit, 1, 100):
            fail("depth must be 1–3 and limit must be 1–100.")
        return {
            "action": "query",
            **graph_payload(
                connection, namespace, entity_id, query, depth, limit,
                include_metadata=args.get("includeMetadata") is True,
            ),
        }
    if action == "delete_entity":
        entity_id = clean_id(args.get("id"), "id")
        cursor = connection.execute("DELETE FROM entities WHERE id = ? AND namespace = ?", (entity_id, namespace))
        connection.commit()
        return {"action": "delete_entity", "id": entity_id, "deleted": cursor.rowcount > 0}
    fail("action must be upsert, query, or delete_entity.")


class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript"}:
            self.skip += 1
        elif tag in {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "section", "article"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript"} and self.skip:
            self.skip -= 1
        elif tag in {"p", "div", "li", "tr", "h1", "h2", "h3", "section", "article"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def html_text(value):
    parser = TextExtractor()
    parser.feed(value)
    parser.close()
    return " ".join("".join(parser.parts).split())


def sentences(value):
    return [part.strip() for part in re.split(r"(?:\r?\n)+|(?<=[.!?])\s+", value) if len(part.strip()) > 2]


def importance(value):
    lowered = fold(value)
    score = 1.0
    for marker in ("important", "decision", "must", "requirement", "conclusion", "fact", "importante", "decisao", "obrigatorio", "resultado"):
        if marker in lowered:
            score += 3
    score += min(len(re.findall(r"\d", value)) * 0.2, 2)
    if re.search(r"\b[A-Z][a-zÀ-ÿ]+(?:\s+[A-Z][a-zÀ-ÿ]+)+\b", value):
        score += 1
    return score


def extract_entities(value):
    found = {}
    for match in re.findall(r"https?://[^\s<>\"']+", value):
        found[match.rstrip(".,;)")] = "url"
    for match in re.findall(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", value):
        found[match] = "email"
    for match in re.findall(r"`([^`]+)`", value):
        found[match] = "code"
    for technology in TECHNOLOGIES:
        if re.search(re.escape(technology), value, re.IGNORECASE):
            found[technology] = "technology"
    ignored = {"The", "This", "Important", "Decision", "Goal", "Use", "Follow", "Return", "First", "Second", "Another", "Well", "Hello"}
    for match in re.findall(r"\b[A-Z][a-zÀ-ÿ]+(?:\s+[A-Z][a-zÀ-ÿ]+)+\b", value):
        if match not in ignored:
            found[match] = "entity"
    return [{"name": name[:200], "type": kind} for name, kind in list(found.items())[:30]]


def source_items(args):
    documents = args.get("documents", [])
    conversations = args.get("conversations", [])
    web_pages = args.get("webPages", [])
    if not all(isinstance(value, list) for value in (documents, conversations, web_pages)):
        fail("documents, conversations, and webPages must be arrays.")
    if sum(len(value) for value in (documents, conversations, web_pages)) > 50:
        fail("At most 50 input items are allowed.")
    items = []
    for index, document in enumerate(documents):
        if isinstance(document, str):
            document = {"content": document}
        if not isinstance(document, dict):
            fail("Each document must be a string or object.")
        if document.get("html") is not None:
            content = html_text(clean_text(document["html"], "document.html", allow_empty=True))
        else:
            content = clean_text(document.get("content", document.get("text", "")), "document.content", allow_empty=True)
        items.append({
            "text": content,
            "source": str(document.get("source") or document.get("url") or f"document_{index + 1}")[:300],
            "title": str(document.get("title") or "")[:200],
            "url": str(document.get("url") or "")[:500],
            "kind": "document",
        })
    for index, conversation in enumerate(conversations):
        if not isinstance(conversation, list) or len(conversation) > 200:
            fail("Each conversation must be an array with at most 200 messages.")
        messages = []
        for message in conversation:
            if not isinstance(message, dict):
                fail("Each conversation message must be an object.")
            role = message.get("role", "user")
            content = message.get("content", "")
            if not isinstance(role, str) or not isinstance(content, str):
                fail("Conversation role and content must be strings.")
            messages.append(f"{role}: {content}")
        items.append({
            "text": clean_text("\n".join(messages), "conversation.content", allow_empty=True),
            "source": f"conversation_{index + 1}", "title": "Conversation", "url": "", "kind": "conversation",
        })
    for index, page in enumerate(web_pages):
        if not isinstance(page, dict):
            fail("Each webPage must be an object.")
        if page.get("html") is not None:
            content = html_text(clean_text(page["html"], "webPage.html", allow_empty=True))
        else:
            content = clean_text(page.get("content", page.get("text", "")), "webPage.content", allow_empty=True)
        items.append({
            "text": content,
            "source": str(page.get("url") or f"web_{index + 1}")[:300],
            "title": str(page.get("title") or "")[:200],
            "url": str(page.get("url") or "")[:500],
            "kind": "web",
        })
    if not items:
        fail("At least one document, conversation, or webPage is required.")
    return items


def extract_action(connection, args):
    namespace = clean_namespace(args.get("namespace"))
    items = source_items(args)
    max_memories = args.get("maxMemories", 10)
    if isinstance(max_memories, bool) or not isinstance(max_memories, int) or not 1 <= max_memories <= 50:
        fail("maxMemories must be an integer between 1 and 50.")
    extracted = []
    graph_entities = {}
    graph_relations = set()
    for item in items:
        document_name = item["title"] or item["source"]
        document_id = upsert_entity(connection, namespace, {"name": document_name, "type": "document", "metadata": {"source": item["source"], "url": item["url"], "kind": item["kind"]}})
        graph_entities[document_id] = {"name": document_name, "type": "document"}
        parts = sentences(item["text"])
        ranked = sorted(enumerate(parts), key=lambda pair: importance(pair[1]), reverse=True)
        remaining = max(0, max_memories - len(extracted))
        selected = sorted(ranked[:remaining], key=lambda pair: pair[0])
        for _, sentence in selected:
            metadata = {"source": item["source"], "title": item["title"], "url": item["url"], "kind": item["kind"], "importance": importance(sentence)}
            result = put_memory(connection, {"text": sentence, "namespace": namespace, "metadata": metadata})
            memory = result["memory"]
            extracted.append({"id": memory["id"], "snippet": memory["snippet"], "source": item["source"], "duplicate": result["duplicate"]})
            entities = extract_entities(sentence)
            for entity in entities:
                entity_id = upsert_entity(connection, namespace, entity)
                graph_entities[entity_id] = entity
                graph_relations.add((document_id, entity_id, "mentions"))
            for left in range(len(entities)):
                for right in range(left + 1, min(len(entities), 4)):
                    left_id = upsert_entity(connection, namespace, entities[left])
                    right_id = upsert_entity(connection, namespace, entities[right])
                    graph_relations.add((left_id, right_id, "related"))
        for entity in extract_entities(item["text"]):
            entity_id = upsert_entity(connection, namespace, entity)
            graph_entities[entity_id] = entity
            graph_relations.add((document_id, entity_id, "mentions"))
    relations = sorted(graph_relations)[:500]
    for source, target, relation in relations:
        upsert_relation(connection, namespace, {"source": source, "target": target, "relation": relation})
    connection.commit()
    return {
        "action": "extract",
        "memories": extracted[:max_memories],
        "graph": selected_graph_payload(connection, namespace, graph_entities, relations, limit=100),
        "counts": {
            "memories": len(extracted), "entities": len(graph_entities), "relations": len(relations),
            "relationsTruncated": len(graph_relations) > len(relations),
            "graphTruncated": len(graph_entities) > 100 or len(relations) > 100,
        },
        "method": "local HTML/text extraction and heuristic entity/relation extraction; no network request was made",
    }


def run(request):
    if not isinstance(request, dict) or not isinstance(request.get("tool"), str) or not isinstance(request.get("args", {}), dict):
        fail("Request must contain tool and args.")
    tool = request["tool"]
    args = request.get("args", {})
    connection = connect()
    try:
        if tool == "vault":
            result = vault_action(connection, args)
        elif tool == "search":
            result = search_action(connection, args)
        elif tool == "update":
            result = update_action(connection, args)
        elif tool == "clean":
            result = clean_action(connection, args)
        elif tool == "snapshot":
            result = snapshot_action(connection, args)
        elif tool == "graph":
            result = graph_action(connection, args)
        elif tool == "extract":
            result = extract_action(connection, args)
        else:
            fail("Unknown memory tool.", "MEMORY_UNKNOWN_TOOL")
        result["ok"] = True
        return result
    finally:
        connection.close()


def main():
    try:
        request = json.load(sys.stdin)
        result = run(request)
        sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
    except BridgeError as error:
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": error.code, "message": str(error)}}, ensure_ascii=False, separators=(",", ":")))
        sys.exit(2)
    except (json.JSONDecodeError, UnicodeDecodeError):
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": "MEMORY_INVALID_JSON", "message": "Request must be valid JSON."}}, separators=(",", ":")))
        sys.exit(2)
    except (sqlite3.Error, OSError, TypeError, ValueError):
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": "MEMORY_EXECUTION_FAILED", "message": "Memory operation failed."}}, separators=(",", ":")))
        sys.exit(2)
    except Exception:
        sys.stdout.write(json.dumps({"ok": False, "error": {"code": "MEMORY_BRIDGE_FAILED", "message": "Memory bridge failed."}}, separators=(",", ":")))
        sys.exit(2)


if __name__ == "__main__":
    main()
