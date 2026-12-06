"""Public catalogue ratings, available as a final JSON document or a progressive stream."""
import asyncio
import json
import sys
import time
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ratings_sources"))
from rating_service.services.catalog_ratings import ratings

# Cache completed public lookups only. Each process is bounded independently.
_cache = OrderedDict()
_lock = Lock()
_transient = {"blocked", "timeout", "network_error", "parse_error"}


def lifetime(payload):
    if not any(row.get("rating") is not None for row in payload.get("ratings", [])):
        return 0
    return 60 if _transient.intersection(payload["statuses"].values()) else 3600


def cached(key):
    with _lock:
        record = _cache.get(key)
        if record and record[0] > time.monotonic():
            _cache.move_to_end(key)
            return record[1], max(0, int(record[0] - time.monotonic()))
        _cache.pop(key, None)
        return None, 0


def remember(key, payload):
    ttl = lifetime(payload)
    with _lock:
        _cache.pop(key, None)
        if ttl:
            _cache[key] = (time.monotonic() + ttl, payload)
            if len(_cache) > 256:
                _cache.popitem(last=False)
    return ttl


def encode(payload):
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()


class handler(BaseHTTPRequestHandler):
    def document(self, payload, status=200, ttl=0):
        data = encode(payload)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", f"public, s-maxage={ttl}" if ttl else "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def event(self, payload):
        self.wfile.write(encode(payload) + b"\n")
        self.wfile.flush()

    def do_GET(self):
        params = parse_qs(urlsplit(self.path).query)
        query = params.get("q", [""])[0].strip()
        author = params.get("author", [""])[0].strip()
        if not (0 < len(query) <= 80 and len(author) <= 160 and all(ch.isprintable() for ch in query + author)):
            return self.document({"error": "검색어를 확인해 주세요."}, 400)
        key = (query, author)
        if "fresh" not in params:
            previous, ttl = cached(key)
            if previous is not None:
                return self.document(previous, ttl=ttl)
        if params.get("stream") == ["1"]:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-transform")
            self.end_headers()
            try:
                def update(platform, row, status):
                    self.event({"platform": platform, "row": row, "status": status})
                timings = {}
                payload = asyncio.run(ratings(query, author, on_result=update, timings=timings))
                remember(key, payload)
                self.event({"done": payload, "timing": timings})
            except ConnectionError:
                pass
            except Exception:
                self.event({"error": "평점 조회를 마치지 못했어요."})
            return
        try:
            payload = asyncio.run(ratings(query, author))
        except Exception:
            return self.document({"error": "평점 조회를 마치지 못했어요."}, 502)
        self.document(payload, ttl=remember(key, payload))


if __name__ == "__main__":
    from http.server import ThreadingHTTPServer
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    print(server.server_port, flush=True)
    server.serve_forever()
