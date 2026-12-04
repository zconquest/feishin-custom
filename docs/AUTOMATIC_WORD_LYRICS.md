# Automatic NetEase word lyrics

Lyric Visual automatically searches NetEase when the current track has no saved custom word timing or selected word cues. No Find or Save action is required. The existing **Fetch lyrics from the internet** setting controls online acquisition. Ordinary lyric views do not initiate this lookup.

## Selection and accuracy

The renderer reuses the existing trusted, bounded main-process NetEase search and YRC retrieval APIs. It considers at most twenty results in provider order and downloads the first result that passes all metadata checks. It does not download every candidate when a recording has no word timing.

- Normalize Unicode accents, punctuation and case in titles and artist credits.
- Require the same title and compatible lead artist. A guest artist cannot replace the local lead, and loose substring matches are rejected.
- Keep recording labels such as Live, Remix, Acoustic and Instrumental significant. Explicit featured-artist title suffixes may differ when the underlying title matches.
- Require duration agreement within 2%, with a 3-second minimum and 8-second maximum allowance.
- Accept actual native word cues only, with timestamps bounded by the local track duration plus three seconds. Untimed lines retain the provider's line timing.

These checks identify a plausible recording; they do not prove perceptual alignment of every word. Incorrect or insufficient metadata can cause a conservative rejection. Existing lyrics remain displayed while the lookup runs or when it fails. Use Word timing for manual provider selection, import or local generation when needed.

## Precedence and storage

Saved custom word lyrics, existing selected word cues, explicit lyric overrides and the user's Remove action take precedence. Automatic results affect the visual presentation only; normal lyrics and manual records are not overwritten.

Automatic cache entries live in the existing IndexedDB store under `automatic-netease-word-lyrics:v1:[serverId,songId]`, separate from `word-lyrics:v1` manual records. The cache checks the current title, artists and duration fingerprint and validates stored recording metadata again. Successes are reused for thirty days; misses and provider failures have a five-minute cooldown. No background polling is added.

Offsets for automatic lyrics start at zero and are saved with that source. They do not inherit or overwrite line-lyric offsets. **Clear local word timing** also records a per-song automatic suppression marker. Atomic updates preserve this marker even if a search is finishing. **Retry automatic NetEase** clears that suppression and retries. Explicit Save in the existing dialog promotes the displayed candidate to a manual word-timing record.

React Query deduplicates active lookups. Song changes and unmounts abort the owned NetEase request and prevent cancelled results from being persisted. Public requests send the song title and artist to the fixed NetEase host; audio, server credentials and local paths are not submitted.

## Build and recovery

Source branch: `codex/auto-netease-word-lyrics`, based on the existing customized 1.17.0 tree. No new dependency, service, main/preload API or Python runtime change is required.

Run `node scripts/check-auto-netease-word-lyrics.mjs`, the existing lyric/visualizer regression scripts, renderer type checking and scoped lint/format checks, then `pnpm run build:electron`. The automatic feature is renderer-only. Package against the explicitly verified installed baseline with `node scripts/package-discovery.cjs <new-delivery> <new-staging> <baseline-sha256> renderer`.

The delivery under the 10-16-2026 task's `outputs/auto-netease-word-lyrics` contains a source checkpoint and the preceding artist/discovery archive (`1F37BD8559C6AC108579CF4C93A9B678A0C115F42A18D2830128E564083AE35C`). Its guarded installer requires Feishin fully closed, backs up the profile and replaces only the verified application archive. Rollback preserves the profile and custom lyrics. Keep the existing word-alignment engine and Nicotine+ plugin installations in place.
