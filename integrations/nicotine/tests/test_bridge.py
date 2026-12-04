"""Run: python -m unittest discover -s integrations/nicotine/tests -p test_*.py"""
from concurrent.futures import ThreadPoolExecutor
import http.client
import importlib.util
import json
from pathlib import Path
import queue
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch


def load_bridge():
    # Protocol tests do not need Nicotine or a Soulseek account.
    modules = {
        "pynicotine": types.SimpleNamespace(__version__="3.3.11"),
        "pynicotine.config": types.SimpleNamespace(config=None),
        "pynicotine.core": types.SimpleNamespace(core=None),
        "pynicotine.events": types.SimpleNamespace(events=types.SimpleNamespace(invoke_main_thread=lambda callback: callback())),
        "pynicotine.logfacility": types.SimpleNamespace(log=types.SimpleNamespace(add=lambda *_args: None)),
        "pynicotine.pluginsystem": types.SimpleNamespace(BasePlugin=object),
    }
    spec = importlib.util.spec_from_file_location("feishin_test_bridge", Path(__file__).parents[1] / "feishin_discovery" / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, modules):
        spec.loader.exec_module(module)
    return module


bridge_module = load_bridge()
ALBUM = {"groupId": "bb4a574d-ccad-4036-9ad4-81f9f3dace47", "releaseId": "a20a64dd-7c09-40f3-aa35-3b99a44ae207", "artist": "Artist", "title": "Album", "year": 2013}


class Adapter:
    def __init__(self):
        self.wishes = []
        self.additions = 0
        self.fail_save = False

    def terms(self):
        return tuple(self.wishes)

    def contains(self, query):
        return query in self.wishes

    def add(self, query):
        self.additions += 1
        self.wishes.append(query)

    def confirm_saved(self, query):
        if self.fail_save:
            raise bridge_module.BridgeError("Save failed")


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.adapter = Adapter()
        self.callbacks = queue.Queue()
        self.worker = threading.Thread(target=self.run_main, daemon=True)
        self.worker.start()
        self.bridge = bridge_module.Bridge(self.directory.name, self.callbacks.put, self.adapter)
        self.bridge.start()

    def run_main(self):
        while True:
            callback = self.callbacks.get()
            if callback is None:
                return
            callback()

    def tearDown(self):
        self.bridge.stop()
        self.callbacks.put(None)
        self.worker.join(1)
        self.directory.cleanup()

    def request(self, path="/wishlist", data=ALBUM, headers=None, raw=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.bridge.server.server_port, timeout=10)
        actual_headers = {"Authorization": "Bearer " + self.bridge.token, "Content-Type": "application/json"}
        actual_headers.update(headers or {})
        connection.request("POST" if data is not None else "GET", path, body=raw or (json.dumps(data) if data is not None else None), headers=actual_headers)
        response = connection.getresponse()
        body = json.loads(response.read())
        connection.close()
        return response.status, body

    def test_add_duplicate_concurrent_and_restart(self):
        with ThreadPoolExecutor(max_workers=6) as executor:
            results = list(executor.map(lambda _: self.request(), range(6)))
        self.assertEqual(sum(body["status"] == "added" for status, body in results), 1)
        self.assertTrue(all(status == 200 for status, body in results))
        self.assertEqual(self.adapter.additions, 1)
        saved = json.loads(self.bridge.metadata_path.read_text())
        self.assertEqual(saved["albums"][ALBUM["groupId"]]["query"], "Artist Album 2013")
        self.bridge.stop()
        self.bridge = bridge_module.Bridge(self.directory.name, self.callbacks.put, self.adapter)
        self.bridge.start()
        self.assertEqual(self.request("/wishlist/status")[1]["status"], "already-wishlisted")

    def test_removed_wish_is_not_reported_as_present(self):
        self.request()
        self.adapter.wishes.clear()
        self.assertEqual(self.request("/wishlist/status")[1]["status"], "not-wishlisted")

    def test_equivalent_term_is_preserved(self):
        self.adapter.wishes.append("ARTIST  Album 2013")
        status, result = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(result["query"], "ARTIST  Album 2013")
        self.assertEqual(self.adapter.additions, 0)

    def test_same_group_is_idempotent_across_editions(self):
        self.request()
        changed = {**ALBUM, "title": "Album Deluxe", "year": 2014}
        self.assertEqual(self.request(data=changed)[1]["status"], "already-wishlisted")
        self.assertEqual(self.adapter.additions, 1)

    def test_security(self):
        for headers in ({"Origin": "https://example.com"}, {"Host": "evil.test"}, {"Authorization": "Bearer wrong"}, {"Origin": "null"}):
            self.assertEqual(self.request(headers=headers)[0], 403)
        self.assertEqual(self.request(raw="x" * 5000)[0], 413)
        self.assertEqual(self.request(raw="{")[0], 400)
        self.assertEqual(self.request(data={**ALBUM, "artist": "a\nmalicious"})[0], 400)
        self.assertEqual(self.request(data={**ALBUM, "groupId": "bad"})[0], 400)
        self.assertEqual(self.adapter.additions, 0)

    def test_save_failure_never_reports_success(self):
        self.adapter.fail_save = True
        self.assertEqual(self.request()[0], 503)
        self.adapter.fail_save = False
        self.assertEqual(self.request()[1]["status"], "already-wishlisted")
        self.assertEqual(self.adapter.additions, 1)

    def test_real_adapter_retries_nicotine_config_api_after_failed_save(self):
        file = Path(self.directory.name) / "nicotine-config"
        state = {"writable": False, "writes": 0}

        def write_configuration():
            state["writes"] += 1
            if state["writable"]:
                file.write_text("[server]\nautosearch = ['Artist Album 2013']\n", encoding="utf-8")

        config = types.SimpleNamespace(config_file_path=str(file), write_configuration=write_configuration)
        with patch.object(bridge_module, "config", config):
            with self.assertRaises(bridge_module.BridgeError):
                bridge_module.WishlistAdapter.confirm_saved("Artist Album 2013")
            state["writable"] = True
            bridge_module.WishlistAdapter.confirm_saved("Artist Album 2013")
            self.assertEqual(state["writes"], 2)

    def test_timed_out_queued_addition_is_cancelled(self):
        delayed = []
        self.bridge.invoke = delayed.append
        with patch.object(bridge_module, "OPERATION_TIMEOUT", 0.02):
            self.assertEqual(self.request()[0], 504)
        delayed[0]()
        self.assertEqual(self.adapter.additions, 0)

    def test_shutdown_removes_descriptor_and_stops_listener(self):
        self.bridge.stop()
        self.assertFalse(self.bridge.descriptor_path.exists())
        with self.assertRaises(OSError):
            self.request(data=None, path="/health")

    def test_damaged_descriptor_does_not_interrupt_shutdown(self):
        self.bridge.descriptor_path.write_text("damaged", encoding="utf-8")
        self.bridge.stop()
        self.assertFalse(self.bridge.thread.is_alive())
        self.assertEqual(self.bridge.descriptor_path.read_text(), "damaged")

    def test_corrupt_metadata_is_preserved(self):
        self.bridge.stop()
        self.bridge.metadata_path.write_text("broken", encoding="utf-8")
        with self.assertRaises(bridge_module.BridgeError):
            bridge_module.Bridge(self.directory.name)
        self.assertEqual(self.bridge.metadata_path.read_text(), "broken")


if __name__ == "__main__":
    unittest.main()
