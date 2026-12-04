"""Isolated installed-runtime test; never reads or changes the user's live profile.

python integrations/nicotine/tests/live_installed.py --work-dir <workspace test folder>
"""
import argparse
import ast
from concurrent.futures import ThreadPoolExecutor
import configparser
import http.client
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


ALBUM = {"groupId": "bb4a574d-ccad-4036-9ad4-81f9f3dace47", "releaseId": "a20a64dd-7c09-40f3-aa35-3b99a44ae207", "artist": "Feishin Integration Test", "title": "Isolated Wishlist", "year": 2026}


def request(descriptor, path, album=None, headers=None):
    connection = http.client.HTTPConnection("127.0.0.1", descriptor["port"], timeout=9)
    actual = {"Authorization": "Bearer " + descriptor["token"], "Content-Type": "application/json"}
    actual.update(headers or {})
    connection.request("POST" if album else "GET", path, json.dumps(album) if album else None, actual)
    response = connection.getresponse()
    result = (response.status, json.loads(response.read()))
    connection.close()
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", default=r"C:\Program Files\Nicotine+\Nicotine+-debug.exe")
    parser.add_argument("--work-dir", required=True)
    args = parser.parse_args()
    workspace = Path(args.work_dir).resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="installed-3.3.11-", dir=workspace))
    profile = folder / "data"
    plugins = profile / "plugins"
    plugins.mkdir(parents=True)
    shutil.copytree(Path(__file__).parents[1] / "feishin_discovery", plugins / "feishin_discovery", ignore=shutil.ignore_patterns("__pycache__"))
    control = plugins / "feishin_test_control"
    control.mkdir()
    (control / "PLUGININFO").write_text('Name = "Isolated Test Control"\nVersion = "1"\nAuthors = ["Test"]\nDescription = "Test profile only"\n')
    (control / "__init__.py").write_text('''from pathlib import Path
import json
from pynicotine.events import events
from pynicotine.pluginsystem import BasePlugin
class Plugin(BasePlugin):
    def init(self):
        self.command = Path(self.config.data_folder_path) / "test-control.json"
        self.original_write = type(self.config).write_configuration
        events.schedule(0.1, self.poll, repeat=True)
    def poll(self):
        if not self.command.exists():
            return
        command = json.loads(self.command.read_text())
        self.command.unlink()
        if command["action"] == "quit":
            self.core.quit()
        elif command["action"] == "remove":
            self.core.search.remove_wish(command["query"])
        elif command["action"] == "block-save":
            type(self.config).write_configuration = lambda _config: None
        elif command["action"] == "restore-save":
            type(self.config).write_configuration = self.original_write
        (Path(self.config.data_folder_path) / "test-control-result.json").write_text(json.dumps(command))
''')
    config_file = folder / "config"
    config_file.write_text("[server]\nauto_connect_startup = False\n[plugins]\nenable = True\nenabled = ['feishin_discovery', 'feishin_test_control']\n", encoding="utf-8")
    descriptor_file = profile / "feishin-discovery-bridge.json"
    processes = []
    logs = []

    def start():
        log = open(folder / f"run-{len(logs) + 1}.log", "wb")
        logs.append(log)
        process = subprocess.Popen([args.executable, "--config", str(config_file), "--user-data", str(profile), "--headless"], stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        processes.append(process)
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"Nicotine exited with {process.returncode}; see {log.name}")
            if descriptor_file.exists():
                descriptor = json.loads(descriptor_file.read_text())
                if descriptor["pid"] == process.pid:
                    assert request(descriptor, "/health")[0] == 200
                    assert descriptor["nicotineVersion"] == "3.3.11"
                    return process, descriptor
            time.sleep(0.1)
        raise RuntimeError(f"Plugin did not start; see {log.name}")

    def stop(process):
        (profile / "test-control.json").write_text(json.dumps({"action": "quit"}))
        assert process.wait(timeout=12) == 0
        assert not descriptor_file.exists(), "Bridge descriptor was not removed on shutdown"

    def saved_terms():
        saved = configparser.ConfigParser(interpolation=None)
        saved.read(config_file, encoding="utf-8")
        return ast.literal_eval(saved.get("server", "autosearch"))

    report = {"runtime": args.executable, "version": "3.3.11", "profile": str(profile), "checks": []}

    def command(action, **data):
        result = profile / "test-control-result.json"
        result.unlink(missing_ok=True)
        (profile / "test-control.json").write_text(json.dumps({"action": action, **data}))
        deadline = time.monotonic() + 5
        while not result.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        assert result.exists(), "Test-only runtime control did not respond"

    try:
        process, descriptor = start()
        report["checks"].append("Installed executable starts native plugin with alternate offline profile")
        assert request(descriptor, "/wishlist/status", ALBUM)[1]["status"] == "not-wishlisted"
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda _: request(descriptor, "/wishlist", ALBUM), range(5)))
        assert all(status == 200 for status, _ in results), results
        assert sum(result["status"] == "added" for _, result in results) == 1, results
        query = results[0][1]["query"]
        assert saved_terms().count(query) == 1
        report["checks"].append("Five concurrent requests create exactly one real wishlist entry; saved config readback confirms persistence")
        assert request(descriptor, "/wishlist", ALBUM, {"Origin": "https://example.com"})[0] == 403
        assert request(descriptor, "/wishlist", ALBUM, {"Authorization": "Bearer wrong"})[0] == 403
        assert request(descriptor, "/wishlist", ALBUM, {"Host": "evil.test"})[0] == 403
        report["checks"].append("Installed bridge rejects hostile Origin, Host, and authentication")
        stop(process)
        report["checks"].append("Clean installed process shutdown removes descriptor")
        process, restarted = start()
        assert descriptor["token"] != restarted["token"]
        assert request(restarted, "/wishlist/status", ALBUM)[1]["status"] == "already-wishlisted"
        report["checks"].append("Restart preserves real wishlist and metadata; session token rotates")
        command("remove", query=query)
        deadline = time.monotonic() + 5
        while query in saved_terms() and time.monotonic() < deadline:
            time.sleep(0.1)
        assert query not in saved_terms(), "Test control did not remove wishlist entry"
        assert request(restarted, "/wishlist/status", ALBUM)[1]["status"] == "not-wishlisted"
        report["checks"].append("Removal through real wishlist API overrides persisted Feishin metadata")
        command("block-save")
        assert request(restarted, "/wishlist", ALBUM)[0] == 503
        assert query not in saved_terms()
        command("restore-save")
        assert request(restarted, "/wishlist", ALBUM)[1]["status"] == "already-wishlisted"
        assert saved_terms().count(query) == 1
        report["checks"].append("Installed runtime rejects failed persistence, then retries Nicotine config API and confirms recovered save")
        stop(process)
        try:
            request(restarted, "/health")
            raise AssertionError("Stopped listener still accepted requests")
        except OSError:
            pass
        report["checks"].append("Closed Nicotine runtime leaves no bridge listener")
        report["result"] = "PASS"
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()  # Only a process created by this isolated harness.
                process.wait(timeout=10)
        for log in logs:
            log.close()
        (folder / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
