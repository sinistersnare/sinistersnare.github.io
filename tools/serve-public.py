#!/usr/bin/env python3
"""Minimal local static server mirroring GitHub Pages' clean .html URL resolution.

Serves `public/` so extensionless paths like `/gart` resolve to `public/gart.html`
with 200 OK (no trailing-slash redirect), and unknown paths like `/gart/` fall back
to `public/404.html`.
"""

import http.server
import os
import sys
import urllib.parse

PUBLIC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public"))


class GitHubPagesHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def translate_path(self, path: str) -> str:
        resolved = super().translate_path(path)
        clean_path = urllib.parse.urlsplit(path).path
        if not clean_path.endswith("/") and not os.path.exists(resolved):
            html_candidate = resolved + ".html"
            if os.path.isfile(html_candidate):
                return html_candidate
        return resolved

    def send_error(self, code, message=None, explain=None):
        if code == 404:
            not_found = os.path.join(PUBLIC_DIR, "404.html")
            if os.path.isfile(not_found):
                with open(not_found, "rb") as f:
                    body = f.read()
                self.send_response(404)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)
                return
        super().send_error(code, message, explain)


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 1111
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), GitHubPagesHandler)
    print(f"Serving {PUBLIC_DIR} at http://127.0.0.1:{port} (GitHub Pages clean URLs)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
