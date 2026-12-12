# Vybatron v2

A shared soundtrack for Discord, with a player that stays out of the way and an audio stack that knows how to recover.

## What is new

- **Stream recovery:** fresh track resolution, bounded retries, stale-event protection, source circuit breakers, and a watchdog that checks real server-reported progress.
- **Voice recovery:** complete gateway handshakes in either event order, resumable audio sessions, and fresh Discord voice credentials when a session cannot resume.
- **Your music:** personal favorites, shared server mixes, recent history and replay, and explicit session restore after a restart.
- **Server favorites:** On repeat and Forgotten gems lists built from what your server actually plays, queued in one action with `/top play` or the portal.
- **Personal playlists:** Your mix (new picks every Monday), Your top tracks, Rediscover and a mix for each of your top three artists, built from your own requests and favorites and queued with `/mymix play` or the portal's Home tab.
- **Web portal:** Discord sign-in, a live shared queue, an expanding artwork player, private favorites and server management on desktop or phone. Audio continues in Discord.
- **Listen together:** optional fair queue, majority vote skip, a DJ role, and server volume defaults.
- **Make it sound right:** Original, Bass, Warm, Clarity, Nightcore, Slow, and Mono presets. Each preset replaces previous effects.
- **Keep the music going:** smart autoplay plays related songs from YouTube's "up next" mix after the human-requested queue runs out. Picks take turns between the people in the voice channel, seeded from each one's requests and favorites (anyone can opt out with `/radio mytaste`), and still drift with what's been playing. Recent server plays and near-duplicates are skipped, and skipping a pick plays less like it. Servers choose off, on, or on only while someone is listening; `/radio` overrides it for a session.
- **One shared player:** artwork, progress, speed-aware timing, recovery state, Favorite, queue browsing, Seek, and confirmed Stop. Private confirmations keep the channel quiet.
- **Reliable operations:** durable atomic library writes, a non-root container, bounded memory/logs, graceful shutdown, health diagnostics, and exact-commit deployment with rollback.

Powered by [Lavalink](https://lavalink.dev/), [discord.js](https://discord.js.org/), and [lavalink-client](https://github.com/tomato6966/lavalink-client). Lavalink remains the only audio engine and its player queue remains the only live queue.

## Sources

| Input | Behavior |
| --- | --- |
| YouTube / YouTube Music | Song searches, catalog links, and playlists |
| Spotify | Public track, album, and playlist catalog links matched to playable recordings |
| SoundCloud | Public track and playlist links |
| Bandcamp | Public track and album links supported by the audio server |

Lyrics come from [LRCLIB](https://lrclib.net), through the LavaLyrics Lavalink plugin first and then asked directly by the bot, by the song's title and artist or an upload's "Artist - Song" title, and only for a recording of the same length. Only the title and artist are sent. Songs LRCLIB doesn't know have no lyrics.

Spotify is a catalog import, not a Spotify audio stream. If native catalog lookup is unavailable, the bot reads public Spotify embeds and conservatively matches title, artist, version, and duration to YouTube Music/YouTube results. It never uses embed credentials, cookies, or preview audio. Public collections may expose only part of a playlist: imports are limited to 100 displayed tracks and report unmatched or remaining displayed entries. Private, removed, region-restricted, and unmatched recordings can remain unavailable. Source lookup success alone does not prove audio delivery.

## Commands

Join voice and use `/play` to start with a song. On the shared player, choose **Add a song** to paste a link or privately pick a recording. **Stop** asks for confirmation before clearing the queue and disconnecting. Seek and Shuffle are under **More controls**.

Use `/mix start` or **Start room mix** in Discord or the portal to open an idle room with a server favorite from channels everyone present can see. If there’s no eligible favorite, choose a starting song. Room autoplay follows once requests run out. The configured DJ role applies to starting a mix.

Choose **My requests** in `/queue` or the portal to see where your songs land. The original queue numbers stay the same. Wait estimates account for playback speed and the songs ahead of yours. They disappear when a pause, repeat, live stream or scheduled stop makes the wait uncertain.

Start with `/help` or use `/play` with a song and artist, a fresh autocomplete result, or a supported public HTTPS link.

| Command | Purpose |
| --- | --- |
| `/invite` | Bot owner and portal operators: get a link to add Vybatron to another server |
| `/play`, `/playnext` | Add music or request the next track |
| `/queue`, `/remove`, `/move`, `/clear` | Browse and edit upcoming tracks; Clear keeps the current song playing |
| `/back`, `/skip`, `/skipto`, `/voteskip` | Go back a track (or restart this one), skip, jump, or vote with a strict majority of current human listeners |
| `/pause`, `/resume`, `/seek`, `/stop` | Transport controls; Stop clears and disconnects |
| `/sleep in/after-track/cancel/show` | Stop playback after 1–720 minutes, or when the current track ends; it ends like Stop |
| `/volume`, `/loop`, `/shuffle`, `/nowplaying` | Volume, repetition, queue order, and player details |
| `/filter` | Inspect or select an audio preset |
| `/lyrics [position]` | Lyrics for the current song, or a queued one, shown only to you and paged to fit Discord |
| `/favorite add/list/play/remove/import/clear` | Global private favorites across supported servers; Import adds a public playlist after a preview; Clear requires confirmation |
| `/mix save/list/load/import/delete` | Save up to 100 tracks in a shared mix, or import them from a public playlist; owner or server manager can change it. `session:true` also keeps songs already played this session |
| `/history`, `/replay` | Browse recent tracks and queue one to replay next |
| `/top show/play` | Browse or queue this server's favorites: On repeat or Forgotten gems, optionally shuffled |
| `/mymix show/play` | Browse or queue your personal playlists: Your mix, top tracks (with a time range), Rediscover, or an artist mix |
| `/radio on [track]/off` | Turn autoplay on or off for this session; `track` starts it from a chosen song or link |
| `/radio mytaste <enabled>` | Choose whether autoplay uses your requests and favorites while you're in voice with the bot (on by default, every server) |
| `/radio promote/remove/less <position>` | Move a suggestion into the queue (any listener in voice; it stays an autoplay pick), remove it, or hear less like it; `/radio less` without a position skips the current autoplay pick |
| `/session show/resume/discard` | Preview or explicitly restore a checkpoint kept for 72 hours |
| `/settings show/volume/fairqueue/autoplay/djrole/musicchannel/reset` | Server defaults and portal controller channel; requires server owner or Manage Server |

Controls require the bot's voice channel and honor a configured DJ role. Listeners can still add music, save personal favorites, and vote to skip. Voice access is checked again when a long import finishes. Favorites hold 1,000 tracks per account, shared mixes hold 100 tracks each with 25 mixes per server, and the upcoming queue holds 500 tracks. Migrated favorite overflow is retained and returns to the active shelf as space opens. Playlist imports (from Discord or the portal's My Music view) take the first 100 tracks of a public YouTube, YouTube Music, Spotify or SoundCloud link, show how many will be added, are already saved, couldn't be matched or won't fit, and save nothing until you confirm. They save public catalog links only. Played history retains the latest 100 tracks per server for up to 30 days, with original channel visibility enforced. Server favorites count plays from the past year (up to 10,000 per server) and show each person only plays from voice channels they can see. Repeat requests by one person and early skips count less. Personal playlists use only your own requests in channels you can see (artist mixes add anonymous server plays by that artist) and are computed when you ask, so clearing your request stats empties them at once. The Stop confirmation offers Save as mix, which keeps the session's played songs, current song and queue as a shared mix. Saving opens a private mixtape preview. **Share to channel** posts its cover and a **Queue this mix** button.

The Discord controller shows a measured song-energy strip for supported recordings when the bot can attach files. Its playhead updates with the controller. With autoplay on, an empty request queue and at least two prepared suggestions open **Vote on the next song**. Change your pick in Discord or on the portal’s Home or Queue page. The portal shows live totals. Choose **Refresh votes** in the private Discord menu to check the count. Only listeners still present count at handoff, ties follow recommendation order, and queued requests play first. Repeating a track or queue and stopping after this song close voting.

**Open visualizer** launches the optional Discord Activity. To enable it, use the same Discord application as the bot and portal, map the root prefix `/` to the deployed portal hostname with path `/activity-host` in the Developer Portal, then enable Activities. The bot reads the application's Embedded flag at login. The portal uses its existing OAuth client ID and secret. Open the controller from a test server, join the bot's voice channel and try **Next preset** and **Pause motion**. MilkDrop follows the current song and shows **Ambient motion** when measured energy is unavailable. Audio continues in Discord voice. [Discord Activity setup](https://docs.discord.com/developers/activities/building-an-activity)

The bot leaves after five minutes with an empty queue or without playable audio once recovery gives up, or one minute after the last listener leaves its voice channel. It never automatically rejoins a saved voice session at startup; `/session resume` requires joining the saved channel. An intentional Stop discards that session checkpoint. A sleep timer ends the session the same way when it runs out, and is kept in memory only: Stop, a disconnect or a bot restart clears it. Stop after this track waits for the track to finish (a skip moves it to the next track) and never lets queued songs or autoplay continue. Favorites and mixes survive Stop and container rebuilds.

## Setup

Use Node **24.11 or newer** for native development (play statistics use the built-in `node:sqlite` module); the Docker runtime is pinned to Node 24. The Compose stack includes the bot, Lavalink 4.2.2, YouTube cipher service, and WARP. The audio images and YouTube plugin are pinned to the stack verified for this release.

1. Create a bot in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Invite it with `bot` and `applications.commands` scopes. Grant View Channel, Send Messages, Embed Links, Connect, and Speak. Attach Files enables cover collages and song-energy images. Set Voice Channel Status is optional. Keep **Public Bot** off so only you can add it. After the first install, `/invite`, `/help`, and the portal offer this same link to you and to `PORTAL_OPERATOR_IDS` only; everyone else is told to ask you.
3. Create `.env` at the repository root:

```env
DISCORD_BOT_TOKEN=your-bot-token
CLIENT_ID=your-application-id
LAVALINK_PASSWORD=choose-a-strong-password
# Optional: instant registration in a test server
GUILD_ID=your-test-server-id
# Optional: authenticated YouTube playback
YOUTUBE_REFRESH_TOKEN=your-refresh-token
```

The bot uses the Guilds, GuildVoiceStates and privileged GuildMembers intents. Enable **Server Members Intent** for the application in the Discord Developer Portal before starting it, or login fails. Keep `.env` private and out of Git. Spotify public embed imports require no Spotify account or credential.

```bash
docker compose up -d --build
# Production catalog:
docker compose run --rm bot npm run deploy:commands:global
```

For instant registration in a test server through Compose, provide `GUILD_ID` explicitly:

```bash
docker compose run --rm -e GUILD_ID=your-test-server-id bot npm run deploy:commands:guild
```

For native development, publish the audio port on the **warp** service in a local Compose override, keep its access private, then use `npm ci`, `npm start`, and the command-registration scripts. The normal stack keeps Lavalink inside the Compose network.

### Audio alerts

All alerts post in one Discord channel: the alerts channel that the host recovery monitor uses (`ops/README.md`). The bot raises alerts for repeated song failures, a paused audio source, play statistics failing to save, or the music library reaching 80% of its size cap. Alerts are checked every 30 seconds outside the playback path, need a condition to persist before alerting, repeat at most every 30 minutes per condition and six times an hour in total, and contain only counts, never server, user, song or link details. They wait in a small queue on the bot's loopback `/alerts` route, and the recovery monitor posts new ones on its next run (within about five minutes), next to its own outage and recovery alerts. An offline audio service is reported by the monitor, not the bot. The old DM alerts and their **Mute audio alerts** button are gone; an old button now explains where alerts went.

## Saved music

Compose mounts `bot-data` at `/app/data`. The library contains public catalog references and server/user IDs needed for ownership; it never saves audio, encoded tracks, cookies, or bot/provider tokens. Sources are freshly resolved when loading saved music. Failed writes leave the previous library intact, and invalid persisted data stops startup instead of silently replacing it.

Server history, actor activity and session checkpoints are kept in `listening-state.sqlite` next to the library (ADR-0009), so a track start never rewrites `library.json`. At shutdown the bot copies them back into `library.json`, so an older release can still read them after a rollback. If the store cannot be opened, playback continues from that copy and the file is left in place; stop the bot and move it aside to rebuild it from `library.json`.

Play statistics are kept separately in `stats.sqlite` next to the library: server, song, voice channel, time, who requested it (or that the bot queued it), and whether it finished or was skipped early. Who was merely listening is never recorded. The store is bounded to one year, 10,000 plays per server and 16 MiB, and imports existing history once. If it cannot be opened or written, playback continues and stats show as unavailable; the file is left in place for inspection. Listeners can clear their own request stats from the portal API, which anonymizes their requests everywhere.

Songs are kept in `songs.sqlite` next to the library (ADR-0017): each played upload is recorded as a song, with itself as its first source, and the bot links it to its Spotify catalog entry (ISRC, album, artwork) in the background, one lookup a minute. Device plays are recorded too, looked up by their URL. With the portal bridge running, background jobs, one step a minute and only in the device-audio cache's background download slot, fingerprint each song from its audio (`src/utils/fingerprint.js`) and look for other uploads of it, keeping only those whose audio matches (`src/utils/song-jobs.js`). An upload that was already its own song merges into the older one. A song whose own upload was refused before it could be measured gets stand-ins only when it has catalog evidence (a catalog link or a YouTube Music song) and at least two other uploads agree with each other on the audio. When an upload can't play, playback uses them: in Discord, recovery tries the song's verified sources before skipping it; on a device, the audio route serves the best one that streams. A source that failed is skipped for six hours. Lists don't use them yet. It holds no audio and is bounded to 50,000 songs used in the last year, 8 sources a song, fingerprints for the 10,000 most recently used and 32 MiB. If it cannot be opened, playback continues without it.

`ops/backup.py` makes verified backups of `bot-data` while the bot runs. [Music data backups](ops/README.md#music-data-backups) covers the daily schedule, copies off the host and restore. Normal rebuilds preserve the volume; deleting the volume removes favorites, mixes, settings, history, checkpoints, and play statistics. Native mode uses `data/library.json`; set an absolute `VYBERTRON_DATA_DIR` to change it.

## Web portal

The optional portal uses the existing player and music store. Server members can
browse permitted sessions and use their allowed music controls. Server owners,
Manage Server members and the verified bot maintainer can manage configuration;
playback still follows voice and DJ rules. A device stays signed in while it's used:
30 days without use or 90 days after sign-in end it. A screen without a keyboard, such
as a TV, can sign in with a code instead of Discord: it shows the code, the `/link`
address and a QR code, and a listener approves it on a signed-in phone
([ADR-0019](docs/adr/0019-the-app-on-android-tv.md)). In the app on a TV (or with `?tv=1` in a
browser, for testing) the portal works with a remote (`portal/web/src/tv.ts`): now playing, with the
visualizer, is the first screen; the arrow keys move focus to the nearest control; OK starts and
stops editing a slider or text field; and Back closes the open menu or dialog, then goes back a view.
Permissions follow Discord's live Gateway updates, so a removed role or hidden
channel applies to the next read; the account and bot owner checks are reused
for up to 30 seconds and five minutes ([ADR-0011](docs/adr/0011-portal-authorization-from-gateway-state.md)).

Home shows what’s next in voice and when your next request should play. Select it to jump to your songs. With six or more songs queued, search the queue by song, artist or listener. This search stays on your device.

Home also offers Continue listening (the live or saved session and recent songs), On repeat in this server, Your mixes, Rediscover and Forgotten gems, each with Play, Shuffle or Add, then a Listening recap (your requests and the server's plays over a chosen week, month, three months or year, with played time and top tracks and artists) and Clear my request stats. The shared player expands into an artwork view. Its Lyrics button shows the current song's lyrics in place of the cover (for the Discord session or this device), following the song when the lyrics are synced.

The visualizers move with the song's measured energy (16 bands and its beats, measured once by the bot per YouTube song and looked up by position) and say Live; other songs get motion made for them and say Ambient. MilkDrop plays a curated set of MilkDrop presets through Butterchurn, blending to the next on the first beat after every 24 seconds of the song, or on Next preset in full screen; Gridrunner, Cosmic Broadcast and Receiver match the looks (ADR-0015), and Pumpkin Patch and Witching Hour match Haunted. The same picker offers three 3D scenes. Prism Drift splits light through a turning crystal, Slipstream flies through a twisting tunnel, and Fault Lines lifts mountain ridges with the song’s frequency bands. They draw at 30 frames a second unless Settings chooses 15, 45, 60 or the display's native rate.
Artwork colors and subtle aurora motion set the atmosphere; motion can be reduced
or disabled. The installable PWA supports desktop and phone, retains typed search
input when disconnected, and waits for fresh state before enabling controls.
Each listener's player is being made shareable across their signed-in devices
([ADR-0018](docs/adr/0018-your-player-follows-you-across-devices.md)): the bot stores it
and the portal API serves it (`/api/me/*`); pages don't use it yet.

Read the [portal operations runbook](docs/portal-operations.md) for private
provisioning, free HTTPS hosting, exact-source deployment and rollback. The
portal bridge stays inside Docker; only the bounded auth/API service is exposed.
Never put the OAuth secret or internal bridge token in the web build. Library
migration creates an exact private v1 backup before replacing the data file.

For local development, install dependencies in the root, `portal/server` and
`portal/web`. Provision private environment values from `.env.portal.example`,
run the API with `node portal/server/src/index.js`, and use `npm run portal:dev`.
The development proxy origin must match `PORTAL_ORIGIN`. Verify with
`npm run portal:build`, `npm run portal:test`, `npm --prefix portal/web test` and
`npm run portal:integration` (Playwright Chromium required).

## Recovery and releases

See the [operations runbook](ops/README.md) for canaries, maintenance, bounded service repair, and rollback. [Moving production to the home server](docs/host-migration.md) covers the staged host move. Readiness checks Discord plus the audio connection; decoded canaries check source audio; a human listening test checks Discord delivery. These are separate checks.

WARP and the audio services share a network namespace. If the WARP container needs replacement, recreate its audio dependents together under the maintenance lock; restarting WARP alone can strand them in its old namespace. Keep `warp-data` to retain registration.

The optional GitHub deployment workflow activates only with `DEPLOY_ENABLED=true` and `VPS_HOST`, `VPS_HOST_KEY`, `VPS_USER`, and `VPS_SSH_KEY` secrets (named before production moved to the home server, ADR-0010; a host without public SSH also sets `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE`). It deploys the exact successful main-push CI commit and the images that CI tested, waits for an idle queue, preserves the running audio image IDs, decodes two full canaries, registers the complete command catalog, and verifies bot readiness. A durable journal retains the previous commit, config, images, and command catalog for rollback. Merging to main can deploy when that gate is enabled.

## Verification

```bash
npm ci
npm run lint
npm test
npm audit --omit=dev --audit-level=high
python3 -m unittest discover -s tests -p '*_test.py'
bash tests/warp-supervisor.test.sh
```

CI also builds the container, verifies non-root persistence on a read-only filesystem, and validates Compose. Recovery tests exercise the pinned client's real event and player behavior, including late events, voice event ordering, pause/seek, and resumed sessions.

Code map: `src/commands` defines the slash commands and `deploy-commands.js` validates and registers the same catalog. `src/playback-recovery.js` adapts the pinned lavalink-client SDK and `src/playback-watchdog.js` checks progress. `src/utils/library.js` persists favorites and mixes, `src/utils/listening-state.js` stores history, activity and checkpoints, and `src/utils/players.js` each listener's shared player and devices (ADR-0018), `src/utils/sessions.js` takes session checkpoints, `src/utils/play-stats.js` play statistics (with `play-tracking`, `song-identity`, `stats-scoring` and `auto-playlists` alongside), and `src/utils/song-store.js` songs and their sources (with `fingerprint` and `song-jobs`). `src/portal` is the private portal bridge. `portal/android` is the Android app, a WebView over the live portal (ADR-0014, ADR-0016). `ops/recovery.py` probes sources and performs bounded repairs; `ops/deploy.py` owns release transactions and rollback.

Design decisions and terms are in [docs/adr](docs/adr) and [docs/GLOSSARY.md](docs/GLOSSARY.md). The manual listening check before a release is in the [operations runbook](ops/README.md#manual-listening-check).

MIT license.
