# Nicotine+ discovery integration

The native plugin in `integrations/nicotine/feishin_discovery` is verified against the installed Windows Nicotine+ 3.3.11 executable. It starts its own lightweight HTTP listener when Nicotine+ enables the plugin; no terminal, service, extra Python installation, or companion process is needed. It shuts the listener down when disabled or when Nicotine+ exits. Music discovery remains usable without Nicotine+.

## Setup

1. Copy the entire `feishin_discovery` directory (containing `__init__.py` and `PLUGININFO`) into `%APPDATA%\nicotine\plugins\`.
2. In Nicotine+ Preferences → Plugins, enable **Feishin Discovery**. If it is not listed, reopen Preferences or restart Nicotine+ after copying it.
3. Open an external album in Feishin Discover and choose **Add Album to Nicotine+ Wishlist**.

Do not overwrite an existing plugin directory without backing it up. Installation does not require changing Nicotine+'s configuration file manually. Nicotine+ must be open with the plugin enabled. Soulseek may be offline: the confirmed entry is saved locally and Nicotine+ searches it when connected according to the server's wishlist interval. Adding a wish does not automatically download files.

Feishin uses the default Windows Nicotine+ user-data location. A custom `--user-data` profile is supported by the plugin itself, but the production Feishin client currently discovers only `%APPDATA%\nicotine\feishin-discovery-bridge.json`.

## Architecture and confirmation

Only Electron's main process reads the bridge descriptor. Its bearer token is never sent to the renderer. The descriptor contains an ephemeral localhost port, a random token, a process ID, the Nicotine+ version, and protocol version 1. It is replaced atomically and removed on clean shutdown. A restart creates a new token.

The listener binds exclusively to `127.0.0.1`; it rejects every Origin header and any Host other than its exact loopback address and port. It provides no CORS permissions. Feishin disables proxy use and redirects. The API allows authenticated `GET /health`, `POST /wishlist/status`, and `POST /wishlist` only. Album payloads contain MusicBrainz `groupId`, `releaseId`, `artist`, `title`, and optional numeric `year`; bodies are capped at 4096 bytes and concurrency at eight connections. Requests and main-thread operations have bounded timeouts.

HTTP handlers schedule wishlist operations through Nicotine+'s `events.invoke_main_thread`, so wishlist state changes remain on its main thread. A timed-out operation that has not started is cancelled; an operation already underway may finish, and retrying reconciles its outcome safely. The compatibility adapter uses `core.search.add_wish`, `is_wish`, and the existing wishlist term collection. It verifies Nicotine+'s saved configuration read-only before reporting success. If an earlier save failed, retry calls Nicotine+'s own save API and verifies the file again; it never writes the live configuration directly.

The metadata file `feishin-discovery-wishlist.json` in Nicotine+'s user-data directory links release-group IDs to album metadata and exact wishlist queries. It is written atomically before additions as a recoverable intent record. Status always reconciles with the actual wishlist; metadata alone never means success. Requests for different editions of the same release group remain idempotent. Existing equivalent queries are detected by Unicode normalization, whitespace normalization, and case-insensitive comparison, preserving their original spelling. Removing a wish in Nicotine+ makes Feishin report it absent on its next status request.

## Troubleshooting and rollback

- **Open Nicotine+ and enable the plugin:** Nicotine+ is closed, the plugin is disabled, or its descriptor is missing. Enable it and retry.
- **Did not confirm / timeout:** Retry after checking Nicotine+; retry is idempotent. If the session is stale, restart Nicotine+.
- **Not saved:** Check Nicotine+'s user-data/configuration directory permissions and free disk space, then retry. The UI deliberately does not report success for an entry that exists only in memory.
- **Metadata cannot be loaded:** Preserve the damaged metadata file and restore a known valid backup. The plugin fails safely rather than silently discarding mappings. Existing Nicotine+ wishes remain intact.
- **Version compatibility:** Review Nicotine+'s adapter APIs and rerun the installed-runtime harness after upgrading Nicotine+. Unexpected failures log a sanitized exception type to Nicotine+'s log.

For rollback, disable Feishin Discovery in Nicotine+ Preferences, restore the previous Feishin build, and retain the metadata file as a backup. Disabling or removing the plugin does not delete existing wishlist searches or music.

## Verification

From the Feishin source directory:

```powershell
python -m unittest discover -s integrations/nicotine/tests -p test_*.py -v
node --test integrations/nicotine/tests/test_wishlist_client.cjs
python integrations/nicotine/tests/live_installed.py --work-dir C:\path\inside\workspace\nicotine-tests
```

The installed-runtime harness starts `C:\Program Files\Nicotine+\Nicotine+-debug.exe` with a new alternate config and user-data directory, disables auto-connect, uses no Soulseek credentials, and never touches the user's live profile. A test-only plugin schedules removal, temporary save suppression/recovery, and clean shutdown through the real main loop. It verifies concurrent idempotence, actual saved wishlist state, authentication/Origin/Host rejection, restart persistence, token rotation, wishlist removal reconciliation, failed persistence and recovered retry, and listener shutdown. Reports and logs remain in the selected test directory. Only processes created by the harness may be terminated on failure.
