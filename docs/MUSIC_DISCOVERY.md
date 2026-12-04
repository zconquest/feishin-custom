# Music discovery and Nicotine+ wishlist

This customization extends the existing Feishin 1.17.0 Windows installation. It retains the word-lyrics bridge, Aesthetics lyric styles, compact footer, and independently configured side visualizers. Keep the earlier lyric engine installation: `resources/word-lyrics-runtime.json` still references it.

## Architecture

- Renderer: `features/discovery` uses Feishin's router, shared components, React Query and existing authenticated library controller. External releases remain separate from playable library `Album`/`Song` objects.
- Electron preload: a narrow `window.api.discovery` API. No arbitrary URL, filesystem, token, or HTTP proxy is exposed.
- Electron main: MusicBrainz requests, normalized metadata, a shared rate queue, disk cache, and an authenticated local Nicotine+ client. Only the application's top-level local renderer can invoke these methods; remote-control pages cannot.
- Nicotine+: the `feishin_discovery` native plugin owns an authenticated HTTP endpoint on an ephemeral `127.0.0.1` port. It starts and stops with the plugin. Wishlist operations are scheduled on Nicotine+'s main thread through a small compatibility adapter.

No service, Python console, Soulseek credential in Feishin, network listener in Feishin, or additional npm dependency is required. Desktop discovery is independent of Nicotine+ availability. The web and remote builds retain their existing features; the local integration is available in the desktop build.

## Metadata and matching

MusicBrainz is the primary catalog. Official releases are browsed with complete pagination and deduplicated by release-group ID, retaining albums, EPs, singles, live releases and compilations. The unofficial toggle includes other statuses. Editions are selected explicitly; their own medium and tracklists determine availability. Missing/incomplete metadata is reported instead of treating an empty tracklist as complete.

Artist MBIDs take priority. Search results show distinguishing metadata; select the correct identity when a local artist lacks an ID. A same-name local artist with an incompatible identifier must not merge automatically. Collaborations keep their credited artist IDs.

On the normal artist page, an existing artist MBID enables availability lookup across all local artist rows carrying that exact MBID, including differently named aliases. If the page has no MBID and the user selects an external identity, its explicit local artist context remains restricted to that row to avoid merging ambiguous names.

Library candidates come through Feishin's existing Navidrome API. Matching uses release, release-group, release-track and recording IDs, then conservative normalized metadata with position/duration checks. Identified edition conflicts take priority over title similarity. Tracks are consumed once, so one local song cannot satisfy repeated external tracks. Unknown or pending checks are distinct from a confirmed missing state. Availability describes the selected edition, and library playback uses only matched local songs or normal local album links.

Cover Art Archive images use release-group/release identifiers, with an accessible missing-art fallback. The catalog is as complete as the upstream data; unknown releases cannot be invented. The recent-release feed and search results are bounded selections, while artist discographies and edition lists are fully paginated.

MusicBrainz calls identify `Feishin-Discovery/1.17.0`, are serialized with at least 1.1 seconds between starts, and have bounded retries/timeouts. Successful complete responses are cached under the Feishin profile's `discovery-cache`. Cached/stale results are labeled; a failed incomplete pagination result is never stored as a complete discography. The cache is bounded and written atomically.

## Nicotine+ setup

Supported and tested adapter target: Nicotine+ **3.3.11**. Copy the complete `integrations/nicotine/feishin_discovery` directory into `%APPDATA%\nicotine\plugins\feishin_discovery`, or use the provided installer. Enable **Feishin Discovery** in Nicotine+'s plugin preferences. The installer never edits the live Nicotine+ configuration. Existing plugins and settings are preserved; enablement remains managed by Nicotine+ itself.

The plugin creates `%APPDATA%\nicotine\feishin-discovery-bridge.json` containing a fresh token and port, and `feishin-discovery-wishlist.json` linking album MBIDs to saved query terms. Feishin main reads the fixed descriptor path. Treat these as private local configuration; do not publish them. All Origin headers are rejected, Host and bearer authentication are checked, payloads and concurrency are bounded, and the listener binds only to loopback.

Opening an album never adds a wish. **Add Album to Nicotine+ Wishlist** sends artist, album, year and identifiers. Nicotine+'s real `core.search.add_wish` saves the query; the plugin checks both `is_wish` and the persisted configuration before confirming. The interface shows **Already Wishlisted** only after confirmation. A disconnected Soulseek session can save wishlist terms; searches run after connecting.

Requests are idempotent by release-group ID. Existing equivalent normalized query terms are reused. Stored metadata is reconciled with the real wishlist on every status check, so deleting a wish in Nicotine+ makes it available to add again. A timeout may leave a completed operation; retrying safely rechecks the actual wish. The metadata file is not itself proof of success.

## Use

Open **Discover**, search for an artist or album, select the correct artist, and browse the discography. Filter by release type, date or library availability. Local artist pages also expose the external discography. Recent artists persist locally. Open an album, choose an edition, inspect per-track availability, and play matched local tracks using Feishin. Unavailable tracks have no playback action. Wishlist the album explicitly if desired.

The normal artist page now has one **Discography** section in its existing album position. **All releases** is the desktop default and combines the MusicBrainz catalog with verified local albums. A fully matched local edition uses Feishin's original album card, navigation, queue and context-menu controls. Other releases open the discovery tracklist and explicit wishlist action. **My library** retains the original local search, sorting, release grouping and section playback controls. The artist's **View discography** action opens and scrolls to the combined section.

**Other local editions** keeps unverified and uncatalogued local albums accessible without falsely marking an external edition downloaded. Confirmed native cards are deduplicated by local album ID across the filtered catalog. Title, type and year filters also apply to remaining local editions; these appear only for All or Unknown availability because their external edition is unverified. A metadata failure or unresolved artist identity leaves the native library available. Artist selection remains explicit when no MusicBrainz ID is supplied.

## Build and update

The source remains based on upstream commit `5c169aca8d550032c9aa6e8e2b9f624d03d42fec`, branch `codex/music-discovery-nicotine`. Preserve the pre-discovery source archive and status inventory before changing branches. Existing custom changes were intentionally retained in the working tree.

The integrated artist-view follow-up is on `codex/artist-discography-integration`. Its delivery is under `outputs/artist-view-integration` in the 10-16-2026 task directory. That folder has its own source checkpoint, guarded installer and rollback to the preceding discovery build (`760C3E0FB01FB80961E3FAF98BE3732F7C555E4CB0E80F9B3FFCF8E1FFE5D12F`). The earlier discovery delivery and original customization rollback remain available.

From the source directory, use the pinned package manager and installed dependencies:

```powershell
pnpm run typecheck
pnpm run lint-code
pnpm run lint-styles
pnpm run build
node scripts/check-discovery-metadata.mjs
node scripts/check-discovery-availability.mjs
node scripts/check-discovery-ipc.mjs
python -m unittest discover -s integrations/nicotine/tests -p 'test_*.py'
```

Run the existing lyric/visualizer regression checks as well. `scripts/package-discovery.cjs <new-delivery-folder> <new-staging-folder>` combines the fresh builds with the verified installed runtime, preserves non-build archive entries, verifies hashes, and refuses to replace an existing delivery/staging folder. See the delivered verification report for commands actually executed and live coverage; commands above alone are not a claim of passing results.

For a renderer-only follow-up, append the explicitly verified installed archive SHA256 and `renderer` to that packaging command. This preserves every entry outside `out/renderer`, including the installed main/preload, dependencies and lyric-engine runtime configuration. Run `node scripts/check-discovery-native-album.mjs` for native-card selection, deduplication and filter regression coverage. Never reuse a baseline hash without checking the installed archive.

Upstream updates may overwrite custom builds. Rebase/reapply the discovery and lyric changes onto a matching new source version, inspect API compatibility, rebuild, and repeat tests before installation. Do not install this archive over a different version.

## Install and roll back

Keep the working installation until the separate replacement passes validation. The guarded installer verifies both archive hashes and requires Feishin to be fully closed, including its tray process. It replaces the archive atomically and leaves the profile, music files and lyric engine untouched. Do not run two Feishin instances against the same profile.

Rollback restores the backed-up custom archive with SHA-256 `6A5A6093B069F98E1558CD75620926BB54C42510F58BB386BCEF5FBFE69AA14D`. Disable Feishin Discovery in Nicotine+'s preferences to stop its listener. Plugin metadata may be retained for later reuse. Rollback does not remove songs, library data, wishes, or lyric records. Wishes are managed through Nicotine+ itself.

## Troubleshooting

- **Bridge unavailable:** open Nicotine+, enable the plugin, and retry. Restarting Nicotine+ regenerates the descriptor/token. Feishin continues discovery while it is closed.
- **Wish present but not saved:** check Nicotine+'s normal config permissions/disk space. Do not hand-edit the live config. Retry after correcting the issue.
- **Missing artwork:** metadata remains browsable; upstream artwork may not exist.
- **Catalog error/offline:** cached data is used where available and labeled stale. Retry after reconnecting. Large discographies take longer because of mandatory rate limiting.
- **Wrong identity:** return to artist selection; compare MBID, disambiguation, country and aliases. Do not force a same-title album match.
- **Availability seems conservative:** select the correct edition and check file tags. Conflicting or missing IDs can prevent a full match even when some recordings are present.
- **Plugin fails after a Nicotine+ update:** inspect the adapter against that installed version before changing it. Never silently switch to live config edits.

Primary contracts: [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API), [rate limiting](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting), and Nicotine+ [search](https://github.com/nicotine-plus/nicotine-plus/blob/3.3.11/pynicotine/search.py), [plugin lifecycle](https://github.com/nicotine-plus/nicotine-plus/blob/3.3.11/pynicotine/pluginsystem.py), [events](https://github.com/nicotine-plus/nicotine-plus/blob/3.3.11/pynicotine/events.py).
