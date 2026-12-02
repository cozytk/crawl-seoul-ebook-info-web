"""Expose the book-crawling site's public catalogue ratings without its private history."""
import asyncio
import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ratings_sources"))
from rating_service.services.crawler_service import crawl_all_stream


async def ratings(query):
    statuses = {}
    def record_status(item):
        statuses[item["platform"]] = item["status"]
    rows = [row async for row in crawl_all_stream(query, on_status=record_status)]
    return {"ratings": rows, "statuses": statuses}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        query = parse_qs(urlsplit(self.path).query).get("q", [""])[0].strip()
        valid = 0 < len(query) <= 80 and all(ch.isprintable() for ch in query)
        status = 200 if valid else 400
        try:
            payload = asyncio.run(ratings(query)) if valid else {"error": "검색어를 확인해 주세요."}
        except Exception:
            status, payload = 502, {"error": "평점 조회를 마치지 못했어요."}
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400" if status == 200 and payload.get("ratings") else "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

if __name__ == "__main__":
    from http.server import ThreadingHTTPServer
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    print(server.server_port, flush=True)
    server.serve_forever()
