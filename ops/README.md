# Automatic recovery on the production host

The systemd timer checks the running stack about five minutes after each completed
run. Every run checks the containers, WARP health and shared network namespaces,
Lavalink's Docker health, Discord/Lavalink connectivity, the yt-cipher helper, a
live YouTube search, a metadata lookup of each canary video through the live
Lavalink, a complete decode of a canary by the production Lavalink (through the
export route portal listeners use; about one second), and the bot's report of
recent real playback failures. It also decodes five seconds of audio from
each of two known videos in an isolated Java container. It never joins a Discord
voice channel or saves audio.
The samples include a broadly available short video and a full music track;
explicit regional/private-video restrictions do not trigger plugin updates.

The decode is the expensive part (a JVM start plus two YouTube streams), so an
automatic run reuses the last decode instead only when all of this is established:

- the previous run was healthy, and this run's cheap checks all passed: services
  ready, the live search, every canary's lookup, the production Lavalink's
  canary decode, and the loaded plugin version;
- Lavalink reports exactly zero playing players;
- the bot's playback-failure report was read, is well formed, and holds no
  unhandled failure from the last 15 minutes;
- no plugin update check is due or deferred;
- the last decode passed for every canary, against the same YouTube plugin
  version and the same service containers (ID and start time); and
- it was under 30 minutes ago on both the wall clock and this boot's monotonic
  clock, the two agree within 30 seconds, and the boot ID is readable and unchanged.

Anything missing, unreadable or malformed counts as not established, so the run
decodes. That includes a playing or unknown player count, unreadable telemetry, a
clock jump or a reboot. So does any failure (every run then decodes until healthy
again), a deploy, recovery, restart or plugin change, `check`, and a due update
check. While someone listens, the decode still runs every run (about every five
minutes). An idle, unchanged stack decodes at the first run 30 minutes or more
after the last passing decode, about every 30 to 35 minutes.

A decode-only fault that starts while idle is found by that next decode. After
that, every run decodes, and alerts follow the thresholds below. A fault that fails
both canaries alerts on the second failed run (about five minutes later). A fault
that fails only one canary alerts on the third (about ten minutes later). Search,
cipher, network and service faults are seen on the next run either way. `status`
and the run line show `last_check`: `decode`, `cheap` (cheap checks only) or
`none` (the run stopped before checking, for example during a deployment).

When Docker reports Lavalink `unhealthy` (its healthcheck failed for about a minute),
the run reports `audio_service` even if its API still answers, so a wedged server
gets the same bounded, idle-only recreate as an unreachable one. When the production
Lavalink cannot decode either canary (it tries the second only after the first
fails) but the isolated probe plays them, the status is `live_audio` and it alerts
after two runs; it does not restart anything on its own. A `429` from the export
route means listeners hold both export slots: that run's live decode counts as
neither a pass nor a failure.

Every run also reads the bot's queued alerts (repeated song failures, a paused
audio source, play statistics failing to save, a nearly full library) from its
loopback `/alerts` route and posts each new one to the alerts channel once, so all
alerts arrive in one place. A missing or malformed queue (an older bot, or a bot
that is down) is skipped.

Persistent infrastructure failures allow at most two service recovery attempts in
six hours, at least thirty minutes apart. A missing WARP daemon already has a
five-second supervisor; an unhealthy WARP connection can also be repaired without
replacing its shared network namespace. Intentionally stopped containers stay
stopped. Known active players prevent service restarts. Audio source failures do
not trigger blind restarts.

The yt-cipher image has no shell for a Docker healthcheck, so the monitor checks
it over the shared namespace from the bot container. An unresponsive cipher is
restarted alone (keeping WARP's namespace) under the same idle and attempt limits.
A failed canary probe is retried once within the run. When one canary fails while
the other plays, the alert waits for three consecutive degraded runs (about fifteen
minutes); other failures still alert after two. A run where both canaries play
but a YouTube search fails (the live search through Lavalink, or the probe's own)
has the status `search`. It waits three runs like a degraded canary, and its alert
says why the search failed: no results, an error, a timeout, an HTTP error, no
connection or an unexpected response. Non-healthy run lines in the journal include
`failed_checks` (for example `live_search:timeout`, `probe_search` or
`canary_2:source`) and `failed_canaries` (track index, category, ending), so
recurring flaps can be traced to a specific check.

Paused and queued tracks also prevent recovery, even when the audio server cannot
report a player count. Infrastructure repair must pass the bot's idle check and
maintenance gate. An interrupted deployment blocks automatic recovery until its
deployment journal is resolved.

The bot also exposes recent real YouTube playback failures on its loopback-only
`/playback` endpoint. Only ten public video IDs and event timestamps are retained,
for fifteen minutes; server-reported playback progress clears a recovered video.
The monitor tests the actual failed video. If a fresh player succeeds while the
live service failed, it can restart the idle audio service under the same
cooldown and attempt limits. Each event is handled once. Failures reproduced by
the probe follow the source-update policy instead. This detects stale live-source
state that fixed, fresh-process canaries alone cannot detect. Failed final tracks
show Playback Unavailable rather than Queue Finished.

With `auto_update` enabled, official youtube-source releases and main commits are
checked every six hours and after repeated playback failures. A candidate must
be at least as recent as the current upstream commit, have a published Maven jar,
and play **two complete tracks through Discord's Opus encoder** in a separate
container using the deployed Lavalink libraries, client settings, and WARP route.
The container receives only the YouTube credentials it needs, never the bot token.
It has a memory/CPU limit, a time limit, and is removed even after a timeout.

Installation waits for no playing/paused/current/queued track and no in-flight
`/play` or `/playnext`. A short maintenance gate prevents new requests from racing
installation. The bot reconnects automatically after Lavalink restarts. The
loaded version, exact tested jar hash, search, bot connection, and two complete
tracks are checked again afterward. A failed update restores the previous
configuration; a durable journal also handles interruption. Rollback requires an
idle player and allows at most two attempts before requesting attention. Updates
are limited to two per day; failed candidates wait at least an hour before retry.

Alerts go to the configured Discord channel: one startup message, persistent
outages, recovery, installations, and rollbacks. Successful routine checks stay
quiet. Failed alert delivery remains in a private outbox for retry. A total host
or Discord outage cannot deliver an alert until connectivity returns. External
YouTube changes without a working upstream fix and expired OAuth credentials can
still require manual intervention. Canary checks do not prove Discord voice
delivery or playback of every possible track.

An isolated test-video failure and a production failure to play the same test
videos share one probe incident. A persistent production failure can escalate
once; switching back to a test-video failure does not re-alert. Three healthy
checks close the incident. Independent outages and bot playback alerts keep
their own handling.

The outbox holds at most 32 notices, delivers at most five per run, and stops at
the first failed delivery. Decoder results are schema-checked and retain only
audio counts, completion state, and public error categories.

## Installation

Requires the deployed bot health endpoint, Docker Compose, Python 3, systemd,
and the repo at `/root/Vybertron`. These units run as root because they operate
Docker. No additional Python packages are required. The first probe compiles its
Java helper with a pinned JDK image; subsequent runs reuse the compiled bundle.
The current bundle and two older bundles are retained to bound cache disk use.

Create `/var/lib/vybertron-recovery` with mode `700` and `settings.json` inside it
with mode `600`:

```json
{
  "auto_update": true,
  "discord_guild_id": "YOUR_SERVER_ID",
  "discord_channel_id": "YOUR_TEXT_CHANNEL_ID"
}
```

The bot must have View Channel and Send Messages in that channel. No webhook or
extra token is needed. Guild membership is verified before sending each alert.

```bash
cd /root/Vybertron
python3 ops/recovery.py check
python3 ops/recovery.py run
install -m 644 ops/vybertron-recovery.service ops/vybertron-recovery.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now vybertron-recovery.timer
```

## Host baseline

Production runs on the home server (ADR-0010); its readiness, day-to-day rules
and rollback are in [docs/host-migration.md](../docs/host-migration.md). It
shares a Docker daemon with development, so never run the production Compose
stack from a development checkout there and never prune Docker volumes. SSH is
key-only and reached over the tailnet.

The Compose memory ceilings come from the previous 2 GiB VPS, where they kept one
service from exhausting the host (an uncapped yt-cipher grew to ~600 MiB and
triggered a global OOM on 2026-10-14). They stay until real usage on the home
server justifies changing them.

## Operations

```bash
python3 /root/Vybertron/ops/recovery.py status
journalctl -u vybertron-recovery.service --since today
systemctl list-timers vybertron-recovery.timer

# Pause future checks/recovery. An already-running transaction still finishes.
touch /var/lib/vybertron-recovery/paused
# Resume.
rm /var/lib/vybertron-recovery/paused
```

`check` performs checks and records observations without recovering, updating,
or delivering alerts. `run` applies the configured recovery policy. Both acquire
`/run/lock/vybertron-maintenance.lock`; deployments hold the same lock. Do not edit
the configuration or operate Compose concurrently without this lock.

Automatic updates intentionally change only the local YouTube dependency pin.
The deployment workflow reapplies a previously tested runtime pin after a git
reset when the repository's pin is unchanged. An explicit new repository pin
takes precedence. Keep the state directory: it contains backups, the pending
transaction, tested override, alert outbox, and rate limits. If rollback exhausts
its attempts, pause the timer, inspect the private backup and current config,
repair playback manually, then resolve the `pending` journal before resuming.

Tests: `python3 -m unittest discover -s tests -p '*_test.py'` and `npm test`.

## Plugin pins

`lavalink/application.yml` pins exact plugin versions and `lavalink/plugins.sha256`
records the SHA-256 of each pinned jar. The YouTube pin is a snapshot build with
no matching release yet, and Maven snapshots can be purged. After each healthy
check, recovery copies the jars Lavalink loaded into `lavalink/plugins/` (Git
ignores them), first checking any recorded checksum; a mismatch alerts as
`plugin_checksum` and nothing is copied. Lavalink's entrypoint
(`lavalink/plugins/start.sh`) copies the jars for versions `application.yml` still
declares into its plugins folder, so recreating it for a deploy, repair or rollback no
longer downloads a version it already ran. A new host, or a pin it hasn't run
yet, still downloads from Maven. Lavalink also checks Maven for newer versions
at every start and stops if it can't reach the host at all, so this covers a
purged artifact, not a DNS or connection outage. A YouTube version recovery installs on its own
has no record; its post-update check compares the loaded jar with the one recovery
downloaded and tested. Changing a committed pin means recording the new jar's
checksum (`sha256sum <jar>`) and an operator audio release with decoded canaries.

## Music data backups

`ops/backup.py` backs up every durable file in the `vybertron_bot-data` volume
(favorites, mixes, settings, history, activity, checkpoints, play statistics and
alert mutes) while the bot keeps running:

- `stats.sqlite` and `listening-state.sqlite` are copied with SQLite's online
  backup API, so the copies include changes still in the WAL. Never copy a live
  database by hand. Each copy is a single self-contained file and must pass
  `PRAGMA integrity_check`.
- `library.json` is replaced atomically by the bot, so a plain copy is
  consistent. The copy must parse and have the document and server structure the
  bot requires to start (version 1 or 2). It is copied before the databases and
  checked again after them; if the bot rewrote it meanwhile, the whole snapshot is
  retaken (up to three times), so its listening-state copy never lags the store.
- `operator-alerts.json` (also replaced atomically) and the bot's own migration
  backups (`library.json.v1.*.bak`, `library.json.pre-listening-state.bak`) are
  copied as they are.
- Each backup is a `bot-data-<UTC time>` directory (mode `700`, files `600`) under
  `/var/lib/vybertron-backups` with a manifest of sizes, SHA-256 hashes and the
  original owners and modes. It is built in a `.partial-*` directory and renamed
  only after verification.
- The newest 14 backups are kept (`--keep`). A failed backup never removes older ones.
- It waits up to 30 minutes for `/run/lock/vybertron-maintenance.lock`, so it never
  overlaps a deployment, rollback or recovery run.
- Output is one JSON status line with the backup name and counts. File contents are
  never logged.

Backups contain Discord server and user IDs. Treat them as private data.

### Install the schedule

Nothing is installed automatically. On the host, after updating `/root/Vybertron`:

```bash
cd /root/Vybertron
python3 ops/backup.py backup        # first run by hand; prints {"status": "ok", ...}
install -m 644 ops/vybertron-backup.service ops/vybertron-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now vybertron-backup.timer
systemctl list-timers vybertron-backup.timer
journalctl -u vybertron-backup.service --since today
```

The timer runs daily around 04:30 server time and catches up after downtime. With
cron instead: `30 4 * * * cd /root/Vybertron && python3 ops/backup.py backup`.

### Copy backups off the host

A backup on the same disk doesn't survive losing the host. Pull copies from a
trusted machine, for example weekly:

```bash
rsync -a --chmod=D700,F600 root@YOUR_HOST:/var/lib/vybertron-backups/ ./vybatron-backups/
python3 ops/backup.py verify --backup-dir ./vybatron-backups --name bot-data-YYYYMMDDTHHMMSSZ
```

`verify` and `list` need neither Docker nor the lock. Keep off-box copies on
encrypted storage. Don't commit them or upload them to shared services.

### Restore

Restore needs the bot stopped. It verifies the whole backup (hashes, library
parse, SQLite integrity) before changing anything. It copies everything currently in
the volume to `/var/lib/vybertron-backups/pre-restore-<UTC time>` and writes every
replacement first. Then it removes the databases' old WAL sidecars and any durable
file the backup doesn't contain (for example a `listening-state.sqlite` newer than
the backup, which the bot then rebuilds from `library.json`), and atomically
replaces each backed-up file with its original owner and mode. Other files, such
as interrupted `*.tmp` writes, are left in place.

```bash
cd /root/Vybertron
python3 ops/backup.py list
python3 ops/backup.py verify --name bot-data-YYYYMMDDTHHMMSSZ
docker compose stop bot
python3 ops/backup.py restore --name bot-data-YYYYMMDDTHHMMSSZ
docker compose start bot
```

To restore an off-box copy, copy its directory back into
`/var/lib/vybertron-backups/` with mode `700` first. Remove `pre-restore-*`
directories yourself once the restored bot looks right. They aren't pruned
automatically.

Restore drill: `tests/backup_test.py` backs up a live WAL database, damages the
data, restores it and checks the result in CI. Every few months, also pull the
latest backup, run `verify` on it and open its `stats.sqlite` with `sqlite3` to
confirm off-box copies are usable.

## Device audio plugin

`lavalink/plugins/vybatron-audio` is a small Lavalink plugin that streams a song's
audio as Ogg Opus at `/vybatron/audio/{videoId}` for portal listeners playing on
their own device. It decodes through the same pipeline as Discord playback, on a
private player that belongs to no session (two exports at a time, 60-minute cap).
The jar is not in Git; build it on the host from the compose checkout, offline,
against the running Lavalink's own libraries and the probe's pinned JDK:

```sh
cd /root/Vybertron && lavalink/plugins/build.sh
```

Compose mounts `lavalink/plugins` read-only and Lavalink's entrypoint copies the jar
into its plugins folder at start. Without the jar Lavalink starts exactly as before;
only device audio is unavailable (the bot then tries the YouTube plugin's stream
route). Rebuild after changing the plugin source or the Lavalink image, then
recreate Lavalink under the maintenance lock with an idle bot, as for any audio
release:

```sh
flock -n /run/lock/vybertron-maintenance.lock sh -c '
  docker exec vybertron-bot node -e "fetch(\"http://127.0.0.1:3000/maintenance/begin\",{method:\"POST\"}).then(r=>r.json()).then(s=>process.exit(s.busy||s.inFlight?1:0))" &&
  docker compose up -d --no-deps --no-build --pull never --force-recreate --wait lavalink;
  docker exec vybertron-bot node -e "fetch(\"http://127.0.0.1:3000/maintenance/end\",{method:\"POST\"})"'
```

## V2 runtime and releases

The bot runs on a digest-pinned Node 24 image as the unprivileged `node` user,
with a read-only filesystem, a small temporary filesystem, and rotating logs.
`bot-data:/app/data` persists the library, recoverable listening sessions and
`stats.sqlite` play statistics (bounded to 16 MiB; see ADR-0006). The stats store
uses WAL while running and checkpoints to a single file on graceful shutdown, so
copy the volume with the bot stopped. A damaged or newer `stats.sqlite` disables
stats only (`stats_unavailable` in the log, `stats.available: false` in `/status`);
move it aside while the bot is stopped to start fresh. Playback is unaffected.
Back up that volume before migrating or replacing the host. Removing the volume
removes saved data; a normal container rebuild preserves it.

Measured on the previous 2 GiB VPS, the cipher service used about 311 MiB.
Ceilings allow 512 MiB for cipher, 768 MiB for Lavalink including its 512 MiB Java
heap, 384 MiB for WARP, and 256 MiB for the bot including a 160 MiB V8 heap.
These are ceilings, rather than reservations; probes add a temporary 256 MiB
container, or 512 MiB for the initial Java compilation. Recheck actual peak
memory and source decoding before increasing concurrency.

Loopback health routes are `/live` (process responsiveness), `/ready` and
`/health` (Discord plus audio readiness), and `/status` (aggregate player counts).
Diagnostics contain no guild or user IDs, titles, or signed URLs. Startup checks
configuration before login. SIGTERM/SIGINT stop recovery retries, gate new music,
drain requests, flush the library, close connections, and exit within ten seconds.
A fatal exception or unhandled rejection exits with failure so Docker can recover.

The optional deployment workflow remains gated by `DEPLOY_ENABLED=true` and the
`VPS_*` SSH secrets (the names predate the home server). It accepts successful
**main-branch push CI** only and deploys that run's exact SHA. An older CI result
cannot roll production back over a newer commit.
It waits for an idle queue, records the current commit, tested runtime YouTube
pin, and actual image IDs in a private durable journal, then builds the exact
release bot image. Audio images remain the recorded images; a release never
silently pulls a newer Lavalink or cipher tag. Source-image/plugin updates need
their own decoded-playback validation.

The idle lease is reacquired and checked again after the build, immediately
before changing running services. If a long build let another session start,
release aborts and restores files while the previous bot keeps playing. A failed
build likewise restores only files and leaves the healthy stack running.

WARP-related Compose/script changes stop audio dependents and recreate WARP,
cipher, and Lavalink together. A Lavalink config change recreates only Lavalink.
Two full canaries must decode nonzero audio through `FINISHED` before command
registration and bot startup. Registration runs from the release image and
failure blocks the release. Bot readiness and exact image/commit identity must
then pass. A failed deployment restores the previous commit, config, runtime
override, image IDs, and command catalog. Rollback also protects a newly active
session and is limited to two attempts.

The tested deploy driver is saved outside Git so it survives rollback to a commit
that predates V2. After interruption, inspect the private deployment journal and
confirm no session is active, then restore with:

```bash
python3 /var/lib/vybertron-recovery/deploy-driver.py rollback --repo /root/Vybertron
```

Resolve the deployment journal before resuming automatic recovery. Previous
images are deliberately retained; use a reviewed retention policy instead of
pruning them during release. A routine isolated audio check is available with
`python3 ops/recovery.py probe`, or add `--full` to decode both complete canaries.
This check never joins Discord voice, sends notices, or changes the plugin.

## Manual listening check

Automated tests, readiness and decoded canaries do not prove Discord delivery.
Before calling a release done, listen in a test server on desktop and phone:

1. `/play` a fresh autocomplete result and a direct YouTube link; listen for a
   clean start, sustained audio and a clean transition to the next track.
2. Play a public Spotify track or album: full songs, a matched-count notice, and
   no previews in the player.
3. Pause/Resume, Seek, Skip, Original/Warm filter and Stop. Stop stays responsive
   during an import, disconnects, and allows a fresh `/play`.
4. Favorite the playing track, save/load a small mix, and use History/Replay on
   desktop and mobile.
5. `/radio on` with people listening and let a short queue end: a related track
   follows, the portal shows it as Suggested, and skipping a pick replaces it.
6. Interrupt only the Lavalink control socket mid-song: playback resumes at the
   last reported position with the queue intact. A terminal failure shows Audio
   Unavailable and leaves Skip/Stop usable.
7. Restart gracefully, confirm libraries survive, and `/session resume` in the
   original voice channel. A paused checkpoint restores paused; Stop discards it.

Record what was actually heard; connection flags or Opus counts alone do not pass.

# Portal web previews

`portal_preview.mjs` serves an unreleased `portal/web` build beside the live portal, so a
branch can be tried on real devices before it merges (merges to `main` deploy). It serves the
build's own files and passes `/api`, `/auth` and `/health` through to the live portal with the
origin it expects; sign in on the live portal first. On the host it runs as the
`vybertron-portal-preview` container (the portal image's Node, read-only, 64 MiB) on
127.0.0.1:3002, published from the portal's own node, never the workstation's:
`docker exec vybertron-funnel tailscale --socket /tmp/tailscaled.sock funnel --bg --https=8443 http://127.0.0.1:3002`.
Remove it with `docker rm -f vybertron-portal-preview` and the same `docker exec …
funnel --https=8443 off` (restarting the sidecar also drops it).
