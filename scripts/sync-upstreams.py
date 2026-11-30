#!/usr/bin/env python3
"""Backfill already-captured Token Harbor keys into the gateway ingest API.

Reads keys from a local sqlite database (accounts.db, column api_key) or a
plain text file (thk_... or email:password:thk_...), dedupes them, and POSTs
them in batches to {GATEWAY_URL}/api/ingest/upstreams. The call is idempotent:
keys are matched on the exact api_key, and re-sent keys only refresh their
label/base_url/quota_check_url without flipping is_active.

Examples:
    # Dry run against the local defaults, no network traffic
    python3 scripts/sync-upstreams.py --dry-run

    # Push every account from a dump to the gateway, 50 keys per request
    python3 scripts/sync-upstreams.py --db accounts.db \
        --url https://gateway.example.com \
        --secret "$GATEWAY_INGEST_SECRET" --batch 50
"""

import argparse
import http.client
import json
import os
import pathlib
import sqlite3
import sys
import urllib.error
import urllib.request

INGEST_PATH = "/api/ingest/upstreams"
TIMEOUT = 30
MAX_KEYS = 500  # the route rejects bigger batches


def usage_error(message):
    print(f"usage: sync-upstreams.py [--url URL] [--secret SECRET] "
          "[--db PATH | --file PATH] [--base-url URL] [--batch N] "
          "[--limit N] [--dry-run]", file=sys.stderr)
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(2)


def parse_args(argv):
    p = argparse.ArgumentParser(
        prog="sync-upstreams.py",
        description="Push captured Token Harbor keys into the gateway ingest API.",
    )
    p.add_argument("--url", default=os.environ.get("GATEWAY_URL", ""),
                   help="gateway base URL (default: $GATEWAY_URL)")
    p.add_argument("--secret", default=os.environ.get("GATEWAY_INGEST_SECRET", ""),
                   help="ingest secret (default: $GATEWAY_INGEST_SECRET)")
    p.add_argument("--db", default=None,
                   help="sqlite file with an accounts.api_key column "
                        "(default: accounts.db if it exists)")
    p.add_argument("--file", default=None,
                   help="text file of keys or email:password:key lines "
                        "(default: accounts.txt when no db exists)")
    p.add_argument("--base-url", default=None,
                   help="upstream base URL (default: $GATEWAY_UPSTREAM_BASE_URL "
                        "or $NINE_URL + /v1)")
    p.add_argument("--batch", type=int, default=100,
                   help="keys per request (default: 100)")
    p.add_argument("--limit", type=int, default=0,
                   help="send at most N keys, 0 = all (default: 0)")
    p.add_argument("--dry-run", action="store_true",
                   help="show the plan and the first three keys, send nothing")
    return p.parse_args(argv)


def read_db(path):
    if not os.path.isfile(path):
        usage_error(f"database not found: {path}")
    uri = pathlib.Path(path).resolve().as_uri() + "?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True)
    except sqlite3.Error as exc:
        raise SystemExit(f"error: cannot open {path}: {exc}")
    try:
        rows = con.execute(
            "SELECT api_key FROM accounts "
            "WHERE api_key IS NOT NULL AND TRIM(api_key) <> ''"
        ).fetchall()
    except sqlite3.Error as exc:
        raise SystemExit(f"error: cannot read {path}: {exc}")
    finally:
        con.close()
    return [str(row[0]) for row in rows]


def read_file(path):
    if not os.path.isfile(path):
        usage_error(f"file not found: {path}")
    keys = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                # "thk_..." or "email:password:thk_..." -> last field
                keys.append(line.rsplit(":", 1)[-1].strip())
    except OSError as exc:
        raise SystemExit(f"error: cannot read {path}: {exc}")
    return keys


def collect(db_arg, file_arg):
    raw = []
    sources = []
    if db_arg is not None:
        raw.extend(read_db(db_arg))
        sources.append(db_arg)
    if file_arg is not None:
        raw.extend(read_file(file_arg))
        sources.append(file_arg)
    if db_arg is None and file_arg is None:
        if os.path.isfile("accounts.db"):
            raw.extend(read_db("accounts.db"))
            sources.append("accounts.db")
        elif os.path.isfile("accounts.txt"):
            raw.extend(read_file("accounts.txt"))
            sources.append("accounts.txt")
        else:
            usage_error("no source found: accounts.db and accounts.txt both missing")

    seen = set()
    keys = []
    for key in raw:
        key = key.strip()
        if not key or key in seen:
            continue
        seen.add(key)
        keys.append(key)
    return keys, sources


def post_batch(endpoint, secret, keys, base_url):
    body = {"keys": keys}
    if base_url:
        body["base_url"] = base_url
    try:
        # Request construction can raise ValueError (schemeless URL), so it
        # lives inside the caller's error handling too.
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers={
                "content-type": "application/json",
                "x-ingest-secret": secret,
            },
        )
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, exc.read()
        except http.client.HTTPException:
            return exc.code, b""


def main(argv=None):
    args = parse_args(argv)

    url = args.url.strip()
    secret = args.secret.strip()
    if args.batch <= 0:
        usage_error("--batch must be greater than 0")
    batch_size = min(args.batch, MAX_KEYS)
    if args.batch > MAX_KEYS:
        print(f"note: --batch {args.batch} exceeds the {MAX_KEYS}-key cap; "
              f"using {MAX_KEYS}")
    # A dry run sends nothing, so it does not need a URL or a secret.
    if not args.dry_run:
        if not url:
            usage_error("--url is empty (pass --url or set $GATEWAY_URL)")
        if not secret:
            usage_error("--secret is empty (pass --secret or set "
                        "$GATEWAY_INGEST_SECRET)")

    base_url = args.base_url
    if base_url is None:
        base_url = os.environ.get("GATEWAY_UPSTREAM_BASE_URL", "").strip()
        if not base_url:
            nine_url = os.environ.get("NINE_URL", "").strip().rstrip("/")
            base_url = nine_url + "/v1" if nine_url else ""
    base_url = base_url.strip()

    keys, sources = collect(args.db, args.file)
    if args.limit and args.limit > 0:
        keys = keys[:args.limit]

    if not keys:
        print("no keys found; nothing to send")
        return 0

    batch_size = min(args.batch, MAX_KEYS)
    batches = [keys[i:i + batch_size] for i in range(0, len(keys), batch_size)]
    total = len(batches)

    print(f"source: {', '.join(sources)}")
    print(f"keys: {len(keys)} in {total} batch(es) of up to {batch_size}")
    if url:
        print(f"endpoint: {url.rstrip('/')}{INGEST_PATH}")
    print(f"base_url: {base_url or '(gateway default)'}")

    if args.dry_run:
        print("dry run: no requests sent")
        print(f"would send {len(keys)} key(s) in {total} batch(es)")
        print("first keys:")
        for key in keys[:3]:
            print(f"  {key}")
        return 0

    endpoint = url.rstrip("/") + INGEST_PATH
    inserted = 0
    updated = 0
    failed = 0

    for index, batch in enumerate(batches, start=1):
        try:
            status, raw = post_batch(endpoint, secret, batch, base_url)
        except (urllib.error.URLError, OSError, ValueError,
                http.client.HTTPException) as exc:
            reason = getattr(exc, "reason", exc)
            print(f"batch {index}/{total}: FAILED {type(exc).__name__}: {reason}")
            failed += 1
            continue

        try:
            reply = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            reply = None

        # Any 2xx means the server accepted the write; a non-JSON body (proxy
        # HTML) only costs the per-batch counters.
        if 200 <= status < 300:
            if not isinstance(reply, dict):
                print(f"batch {index}/{total}: HTTP {status} (unparsed body)")
                continue
            batch_inserted = reply.get("inserted", 0)
            batch_updated = reply.get("updated", 0)
            inserted += batch_inserted if isinstance(batch_inserted, int) else 0
            updated += batch_updated if isinstance(batch_updated, int) else 0
            print(f"batch {index}/{total}: HTTP {status} "
                  f"inserted={batch_inserted} updated={batch_updated}")
            continue

        failed += 1
        detail = ""
        if isinstance(reply, dict):
            detail = reply.get("error") or reply.get("message") or ""
        if not detail:
            text = raw.decode("utf-8", "replace").strip()
            detail = text[:200]
        print(f"batch {index}/{total}: HTTP {status} FAILED"
              + (f": {detail}" if detail else ""))

    print(f"summary: {len(keys)} key(s), {total - failed}/{total} batch(es) ok, "
          f"inserted={inserted} updated={updated}, failed={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
