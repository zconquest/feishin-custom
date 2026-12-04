"""Feishin bridge. Compatibility target: Nicotine+ 3.3.11 (GPL-3.0-or-later)."""

import ast
import configparser
from concurrent.futures import Future, TimeoutError
from http.server import BaseHTTPRequestHandler, HTTPServer
import hmac
import json
import os
from pathlib import Path
import secrets
from socketserver import ThreadingMixIn
import tempfile
import threading
import unicodedata
import uuid

from pynicotine import __version__
from pynicotine.config import config
from pynicotine.core import core
from pynicotine.events import events
from pynicotine.logfacility import log
from pynicotine.pluginsystem import BasePlugin

MAX_BODY = 4096
OPERATION_TIMEOUT = 6


class BridgeError(Exception):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


def normalized(value):
    return " ".join(unicodedata.normalize("NFKC", value).split())


def album_request(value):
    if not isinstance(value, dict) or set(value) - {"groupId", "releaseId", "artist", "title", "year"}:
        raise BridgeError("Invalid album payload.", 400)
    result = {}
    for key in ("groupId", "releaseId"):
        try:
            raw = value[key]
            parsed = str(uuid.UUID(raw))
            if not isinstance(raw, str) or raw.lower() != parsed:
                raise ValueError()
            result[key] = parsed
        except (ValueError, TypeError, KeyError, AttributeError):
            raise BridgeError("A valid MusicBrainz release and release group are required.", 400) from None
    for key in ("artist", "title"):
        raw = value.get(key)
        if (not isinstance(raw, str) or not raw.strip() or len(raw) > 200
                or any(unicodedata.category(char).startswith("C") for char in raw)):
            raise BridgeError("Artist and album must be non-empty text under 200 characters.", 400)
        result[key] = normalized(raw)
    year = value.get("year")
    if year is not None:
        if type(year) is not int or not 1000 <= year <= 9999:
            raise BridgeError("Invalid album year.", 400)
        result["year"] = year
    return result


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=path.name + ".", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class WishlistAdapter:
    """Keep Nicotine's internal wishlist and config representation in one place."""

    @staticmethod
    def terms():
        terms = config.sections["server"]["autosearch"]
        if not isinstance(terms, list) or not all(isinstance(term, str) for term in terms):
            raise BridgeError("This Nicotine+ version has an unsupported wishlist representation.")
        return tuple(terms)

    @staticmethod
    def contains(query):
        return core.search.is_wish(query)

    @staticmethod
    def add(query):
        core.search.add_wish(query)
        if not core.search.is_wish(query):
            raise BridgeError("Nicotine+ did not confirm the wishlist entry. Retry the request.")

    @staticmethod
    def confirm_saved(query):
        # add_wish/write_configuration return None, including on write errors.
        # Verify the saved file read-only before reporting durable success.
        def present_on_disk():
            parser = configparser.ConfigParser(strict=False, interpolation=None)
            try:
                with open(config.config_file_path, encoding="utf-8") as handle:
                    parser.read_file(handle)
                saved = ast.literal_eval(parser.get("server", "autosearch"))
                return isinstance(saved, list) and query in saved
            except (OSError, ValueError, SyntaxError, configparser.Error):
                return False

        if present_on_disk():
            return
        # An earlier add may have updated memory while the disk was unwritable.
        # Retry through Nicotine's API rather than editing its configuration.
        config.write_configuration()
        if present_on_disk():
            return
        raise BridgeError("Wishlist entry is present in memory but was not saved by Nicotine+. Check disk permissions and retry.")


class Bridge:
    def __init__(self, folder, invoke=events.invoke_main_thread, adapter=None):
        self.folder = Path(folder)
        self.descriptor_path = self.folder / "feishin-discovery-bridge.json"
        self.metadata_path = self.folder / "feishin-discovery-wishlist.json"
        self.invoke = invoke
        self.adapter = adapter or WishlistAdapter()
        self.stopped = threading.Event()
        self.token = secrets.token_urlsafe(32)
        self.entries = {}
        if self.metadata_path.exists():
            try:
                saved = json.loads(self.metadata_path.read_text(encoding="utf-8"))
                if saved.get("version") != 1 or not isinstance(saved.get("albums"), dict):
                    raise ValueError("Unsupported metadata format")
                for key, entry in saved["albums"].items():
                    if (str(uuid.UUID(key)) != key or not isinstance(entry, dict)
                            or not isinstance(entry.get("query"), str) or len(entry["query"]) > 410):
                        raise ValueError("Invalid saved wishlist metadata")
                self.entries = saved["albums"]
            except (OSError, ValueError, TypeError, AttributeError) as error:
                raise BridgeError("Wishlist metadata cannot be loaded; preserve the file and restore a valid backup.") from error
        self.server = Server(("127.0.0.1", 0), Handler)
        self.server.bridge = self
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)

    def start(self):
        self.thread.start()
        try:
            atomic_json(self.descriptor_path, {
                "version": 1, "port": self.server.server_port, "token": self.token,
                "pid": os.getpid(), "nicotineVersion": __version__,
            })
        except OSError:
            self.stop()
            raise

    def stop(self):
        if self.stopped.is_set():
            return
        self.stopped.set()
        self.server.shutdown()
        self.server.server_close()
        if self.thread.is_alive():
            self.thread.join(timeout=1)
        try:
            saved = json.loads(self.descriptor_path.read_text(encoding="utf-8"))
            if saved.get("token") == self.token:
                self.descriptor_path.unlink()
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as error:
            # A replaced or damaged descriptor must not interrupt Nicotine's
            # shutdown; retain it rather than deleting another session's file.
            log.add("Feishin Discovery could not clean up its descriptor (%s).", type(error).__name__)

    def dispatch(self, album, add):
        future = Future()

        def execute():
            if not future.set_running_or_notify_cancel():
                return
            try:
                if self.stopped.is_set():
                    raise BridgeError("Nicotine+ is shutting down. Reopen it and retry.")
                future.set_result(self.apply(album, add))
            except Exception as error:
                future.set_exception(error)

        self.invoke(execute)
        try:
            return future.result(timeout=OPERATION_TIMEOUT)
        except TimeoutError:
            future.cancel()
            raise BridgeError("Nicotine+ did not respond in time. Retry safely to check whether the album was added.", 504) from None

    def apply(self, album, add):
        # Called only on Nicotine's main thread, serializing all state changes.
        group_id = album["groupId"]
        query = normalized(f'{album["artist"]} {album["title"]}' + (f' {album["year"]}' if "year" in album else ""))
        previous = self.entries.get(group_id)
        candidates = [previous["query"], query] if previous else [query]
        terms = self.adapter.terms()
        existing = next((term for term in terms if any(
            normalized(term).casefold() == normalized(candidate).casefold() for candidate in candidates)
            and self.adapter.contains(term)), None)
        if not existing and not add:
            return {"status": "not-wishlisted", "query": query, "groupId": group_id}
        query = existing or query
        # Persist intent first. If Nicotine or the second write fails, retries
        # reconcile this intent against the actual wishlist rather than trusting it.
        updated = dict(self.entries)
        updated[group_id] = {**album, "query": query}
        atomic_json(self.metadata_path, {"version": 1, "albums": updated})
        self.entries = updated
        if not existing:
            self.adapter.add(query)
        self.adapter.confirm_saved(query)
        return {"status": "already-wishlisted" if existing else "added", "query": query, "groupId": group_id}


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    block_on_close = False
    request_queue_size = 8

    def __init__(self, *args):
        self.slots = threading.BoundedSemaphore(8)
        super().__init__(*args)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            request.close()
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "FeishinDiscovery/1"

    def setup(self):
        self.request.settimeout(3)
        super().setup()

    def log_message(self, *_args):
        pass  # Never log authentication headers or request payloads.

    def respond(self, status, value):
        body = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        bridge = self.server.bridge
        if (self.headers.get_all("Origin") or self.headers.get_all("Host") != [f"127.0.0.1:{self.server.server_port}"]
                or self.headers.get_all("Authorization") is None
                or len(self.headers.get_all("Authorization")) != 1
                or not hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {bridge.token}".encode())):
            raise BridgeError("This request is not authorized by Feishin.", 403)
        if bridge.stopped.is_set():
            raise BridgeError("Nicotine+ is shutting down.")
        return bridge

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)

    def handle_request(self, post):
        try:
            bridge = self.authorized()
            if not post and self.path == "/health":
                self.respond(200, {"version": 1, "nicotineVersion": __version__})
                return
            if not post or self.path not in ("/wishlist", "/wishlist/status"):
                raise BridgeError("Unknown endpoint.", 404)
            lengths = self.headers.get_all("Content-Length", [])
            if (self.headers.get("Transfer-Encoding") or len(lengths) != 1
                    or not lengths[0].isdigit() or not 0 < int(lengths[0]) <= MAX_BODY):
                raise BridgeError("Request body must be JSON under 4096 bytes.", 413)
            if self.headers.get_content_type() != "application/json":
                raise BridgeError("Content-Type must be application/json.", 415)
            body = self.rfile.read(int(lengths[0]))
            try:
                album = album_request(json.loads(body))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise BridgeError("Invalid JSON body.", 400) from None
            self.respond(200, bridge.dispatch(album, self.path == "/wishlist"))
        except BridgeError as error:
            self.respond(error.status, {"error": str(error)})
        except (TimeoutError, OSError):
            self.respond(503, {"error": "Nicotine+ could not read or save the request. Check disk permissions and retry safely."})
        except Exception as error:
            log.add("Feishin Discovery request failed (%s). Check plugin compatibility and restart Nicotine+.", type(error).__name__)
            self.respond(503, {"error": "Nicotine+ could not confirm the wishlist request. Check the plugin log and retry safely."})


class Plugin(BasePlugin):
    def init(self):
        self.bridge = Bridge(config.data_folder_path)
        self.bridge.start()

    def disable(self):
        if getattr(self, "bridge", None):
            self.bridge.stop()

    def unloaded_notification(self):
        self.disable()

    def shutdown_notification(self):
        self.disable()
