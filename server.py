#!/usr/bin/env python3
"""Static file server + streaming Groq proxy for AramGPT.

The Groq API key is read from the .env file (or a real environment variable)
and never leaves the server. Run with: python3 server.py
"""

import json
import os
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent

# Pretty label -> Groq model ID. "automatic" uses the default and falls back
# to the smaller model if Groq rate-limits the first request.
MODELS = {
    "automatic": "openai/gpt-oss-120b",
    "gpt-oss-120b": "openai/gpt-oss-120b",
    "gpt-oss-20b": "openai/gpt-oss-20b",
    "qwen3.8-27b": "qwen/qwen3.8-27b",
}
FALLBACK_MODEL = "openai/gpt-oss-20b"
DEFAULT_MODEL = MODELS["automatic"]

MAX_HISTORY = 30
MAX_CONTENT_CHARS = 12000
MAX_BODY_BYTES = 1024 * 1024


def load_dotenv(path):
    """Tiny .env loader, no third-party packages. Existing env vars win."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return

    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


load_dotenv(ROOT / ".env")

# Read after .env so values from the file are available.
GROQ_URL = os.environ.get("GROQ_URL", "https://api.groq.com/openai/v1/chat/completions")

SYSTEM_PROMPT = ""
try:
    SYSTEM_PROMPT = (ROOT / "system-prompt.txt").read_text(encoding="utf-8")
except OSError:
    print("WARNING: system-prompt.txt is missing")


class Handler(SimpleHTTPRequestHandler):
    server_version = "AramGPT/1.0"

    # Never let the static handler expose .env, the server code, or git data.
    def send_head(self):
        path = urlsplit(self.path).path
        parts = [part for part in path.split("/") if part]
        if any(part == ".env" or part.startswith(".env.") or part == ".git" or
               part == "server.py" or part == "__pycache__" for part in parts):
            self.send_error(404, "Not Found")
            return None
        return super().send_head()

    def log_message(self, fmt, *args):
        # Keep the console readable; still log real errors via send_error.
        pass

    def end_headers(self):
        # Static files must never stick in the browser cache, otherwise edits
        # to index.html/app.js/styles.css look like "the old version".
        has_cache = any(
            line.lower().startswith(b"cache-control:")
            for line in getattr(self, "_headers_buffer", [])
        )
        if not has_cache:
            self.send_header("Cache-Control", "no-store")
            self.send_header("Pragma", "no-cache")
        super().end_headers()

    def _json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/health":
            self._json(200, {
                "ok": bool(os.environ.get("GROQ_API_KEY", "").strip()),
                "models": list(MODELS),
            })
            return
        super().do_GET()

    def do_POST(self):
        if urlsplit(self.path).path != "/api/chat":
            self.send_error(404, "Not Found")
            return

        length = int(self.headers.get("Content-Length") or 0)
        if not length or length > MAX_BODY_BYTES:
            self._json(400, {"error": {"message": "Invalid request size"}})
            return

        try:
            payload = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            self._json(400, {"error": {"message": "Invalid JSON body"}})
            return

        messages = self._clean_messages(payload.get("messages"))
        if not messages:
            self._json(400, {"error": {"message": "No messages to send"}})
            return

        api_key = os.environ.get("GROQ_API_KEY", "").strip()
        if not api_key:
            self._json(500, {
                "error": {"message": "GROQ_API_KEY is not set. Add it to .env and restart the server."}
            })
            return

        chosen = str(payload.get("model") or "automatic").lower()
        model = MODELS.get(chosen, DEFAULT_MODEL)
        fallback = FALLBACK_MODEL if chosen == "automatic" else None

        try:
            upstream = self._open_stream(messages, model, api_key)
        except HTTPError as error:
            self._error_detail(error)
            if fallback and error.code in (403, 429):
                try:
                    upstream = self._open_stream(messages, fallback, api_key)
                except HTTPError as retry_error:
                    self._report_upstream_error(retry_error)
                    return
                except URLError as retry_error:
                    self._json(502, {"error": {"message": "Groq is unreachable: " + str(retry_error.reason)}})
                    return
            else:
                self._report_upstream_error(error)
                return
        except URLError as error:
            self._json(502, {"error": {"message": "Groq is unreachable: " + str(error.reason)}})
            return

        self._relay(upstream)

    @staticmethod
    def _clean_messages(raw):
        if not isinstance(raw, list):
            return []
        cleaned = []
        for item in raw[-MAX_HISTORY:]:
            if not isinstance(item, dict):
                continue
            role = item.get("role")
            content = item.get("content")
            if role not in ("user", "assistant") or not isinstance(content, str):
                continue
            content = content.strip()[:MAX_CONTENT_CHARS]
            if content:
                cleaned.append({"role": role, "content": content})
        return cleaned

    @staticmethod
    def _open_stream(messages, model, api_key):
        body = json.dumps({
            "model": model,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}] + messages,
            "temperature": 0.5,
            "max_completion_tokens": 2048,
            "stream": True,
        }).encode("utf-8")
        request = Request(GROQ_URL, data=body, method="POST", headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "User-Agent": "AramGPT/1.0 (https://github.com/AramCZdev/AramGPT)",
            "Accept-Encoding": "identity",
        })
        return urlopen(request, timeout=60)

    @staticmethod
    def _error_detail(error):
        # HTTPError bodies can only be read once, so cache the parsed detail.
        cached = getattr(error, "_aramgpt_detail", None)
        if cached is not None:
            return cached

        raw = b""
        try:
            raw = error.read()
        except Exception:
            pass
        text = raw.decode("utf-8", "replace").strip()

        # Cloudflare replies with an HTML block page instead of a JSON error.
        lowered = text.lower()
        if ("<!doctype html" in lowered or "<html" in lowered) and "cloudflare" in lowered:
            error._aramgpt_cloudflare = True
            title = re.search(r"<title[^>]*>(.*?)</title>", text, re.IGNORECASE | re.DOTALL)
            title_text = re.sub(r"\s+", " ", title.group(1)).strip() if title else "Access denied"
            error._aramgpt_detail = "Cloudflare: " + title_text[:200]
            return error._aramgpt_detail

        error._aramgpt_cloudflare = False
        try:
            body = json.loads(text)
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict):
                message = err.get("message") or err.get("type") or str(err)
            else:
                message = err or str(body)
            detail = str(message)[:500]
        except Exception:
            detail = text[:500] or ("HTTP " + str(error.code))

        error._aramgpt_detail = detail
        return detail

    def _report_upstream_error(self, error):
        detail = self._error_detail(error)
        headers = error.headers or {}
        request_id = headers.get("x-request-id")
        cf_ray = headers.get("cf-ray")

        if error.code == 403 and getattr(error, "_aramgpt_cloudflare", False):
            message = ("Cloudflare is blocking this server before the request reaches Groq. "
                       "This is usually a network/region restriction, not a model permission problem. " +
                       detail.rstrip(". ") + ". Try a different network/host, or check Groq availability in your region.")
        elif error.code == 401:
            message = "The GROQ_API_KEY in .env was rejected by Groq."
        elif error.code == 403:
            message = ("Groq 403: this key/project cannot use the selected model. " + detail +
                       " Check Settings → Limits in the Groq console (org and project model permissions).")
        elif error.code == 429:
            message = "Groq is rate-limiting right now. Try again in a minute."
        else:
            message = "Groq " + str(error.code) + ": " + detail

        if request_id:
            message += " [request id: " + request_id + "]"
        if cf_ray:
            message += " [cf-ray: " + cf_ray + "]"

        self._json(502 if error.code >= 500 else error.code, {"error": {"message": message}})

    def _relay(self, upstream):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        try:
            with upstream:
                for line in upstream:
                    self.wfile.write(line)
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass  # the user hit stop or closed the tab
        except OSError as error:
            # Headers are already sent, so surface the failure as an SSE error.
            try:
                event = "data: " + json.dumps({"error": {"message": "Stream interrupted: " + str(error)}}) + "\n\n"
                self.wfile.write(event.encode("utf-8"))
                self.wfile.flush()
            except OSError:
                pass


if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    handler = partial(Handler, directory=str(ROOT))
    server = ThreadingHTTPServer((host, port), handler)
    key_state = "set" if os.environ.get("GROQ_API_KEY", "").strip() else "MISSING (add it to .env)"
    print("AramGPT running at http://{}:{}  |  GROQ_API_KEY: {}".format(host, port, key_state))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()
