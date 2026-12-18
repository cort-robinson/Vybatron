#!/usr/bin/env python3
"""Host-only playback checks, bounded recovery, and verified YouTube updates.

Only official releases/main commits with published Maven jars are candidates.
Probes use isolated containers without Discord credentials or voice connections.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile
import xml.etree.ElementTree as ET

REPO = Path(__file__).resolve().parent.parent
STATE_DIR = Path('/var/lib/vybertron-recovery')
LOCK = '/run/lock/vybertron-maintenance.lock'
JDK = 'eclipse-temurin:17-jdk@sha256:36d9a76dc231587873b103c68a789b85d91b41d314dda69730d6bc43a777f2a9'
GITHUB = 'https://api.github.com/repos/lavalink-devs/youtube-source'
MAVEN = 'https://maven.lavalink.dev'
# One broadly available short video plus a complete music track. The original
# incident video intermittently has regional restrictions on WARP's egress.
TRACKS = ['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'https://www.youtube.com/watch?v=2SUwOgmvzK4']
VERSION = re.compile(r'^[a-f0-9]{40}$|^\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*$')
DEPENDENCY = re.compile(r'dev\.lavalink\.youtube:youtube-plugin:([A-Za-z0-9.-]+)')
PLUGIN = re.compile(r'^\s*- dependency: "[A-Za-z0-9_.-]+:([A-Za-z0-9_.-]+):([A-Za-z0-9.-]+)"', re.M)
CHECKSUMS = 'lavalink/plugins.sha256'
UPDATE_INTERVAL = 6 * 3600
RECOVERY_COOLDOWN = 30 * 60
RECOVERY_WINDOW = 6 * 3600
MAX_OUTBOX = 32
MAX_ALERTS_PER_RUN = 5
# The bot queues its own alerts (fixed copy, at most 32) on loopback /alerts; each
# run posts new ones to the same channel. Posted IDs are remembered this long.
BOT_ALERT_ID = re.compile(r'[A-Za-z0-9_-]{1,64}')
MAX_RELAYED = 64
# One canary failing while the other plays, or a failed search while both
# play, is usually a transient WARP/YouTube flap (~15 min of consecutive
# degraded runs before alerting). Outages still alert after two runs.
DEGRADED_ALERT_RUNS = 3
# The same videos feed both isolated and production probes. Their availability
# can flip the diagnosis without starting a new incident.
YOUTUBE_PROBE_INCIDENTS = {'canary_degraded': 1, 'live_audio': 2}
PROBE_RECOVERY_RUNS = 3
# The isolated decode probe starts a JVM and streams two YouTube videos. While
# nothing is playing and nothing has changed since a passing decode, the cheap
# checks (containers, WARP, Lavalink API, bot, cipher, live YouTube search and
# real playback failures) still run every five minutes, and the decode runs at
# most this often. Any failure, restart, redeploy, plugin change or playing
# player brings back a decode on every run.
IDLE_DECODE_INTERVAL = 30 * 60
# Wall-clock and monotonic time since the cached decode may disagree by at
# most this much; any larger gap means the clock jumped, so decode.
CLOCK_TOLERANCE = 30
BOOT_ID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
# The live search's outcome as observe() reports it, and how alerts describe it.
SEARCH_OUTCOMES = {'empty': 'returned no results', 'error': 'returned an error',
                   'timeout': 'timed out after 6 seconds', 'http': 'got an HTTP error from the audio server',
                   'unreachable': 'could not reach the audio server', 'invalid': 'got an unexpected response'}
# Decoding a canary through the production Lavalink's export route, the one portal
# listeners use. 'busy' (both export slots taken by listeners) proves nothing either way.
LIVE_AUDIO_OUTCOMES = {'http': 'got an HTTP error', 'timeout': 'timed out', 'unreachable': 'could not reach it',
                       'incomplete': 'got no complete audio'}
SERVICES = ['vybertron-warp', 'vybertron-lavalink', 'vybertron-yt-cipher', 'vybertron-bot']

# Runs inside the bot container: one cheap observation of the live services.
OBSERVE_SCRIPT = 'const TRACKS=' + json.dumps(TRACKS) + ';' + """
const headers={Authorization:process.env.LAVALINK_PASSWORD};
const healthBase='http://127.0.0.1:'+(Number(process.env.VYBERTRON_HEALTH_PORT)||3000);
async function read(url, auth=true) {
 try { const r=await fetch(url,{headers:auth?headers:{},signal:AbortSignal.timeout(6000)}); return r.ok?await r.json():null; }
 catch { return null; }
}
// Why the live search failed, as a fixed word: never Lavalink's error text.
async function searchOutcome(url) {
 try {
  const r=await fetch(url,{headers,signal:AbortSignal.timeout(6000)});
  if(!r.ok) return 'http';
  const body=await r.json();
  if(body?.loadType==='search') return Array.isArray(body.data)&&body.data.length>0?'ok':'empty';
  return body?.loadType==='empty'?'empty':body?.loadType==='error'?'error':'invalid';
 } catch(error) {
  return error?.name==='TimeoutError'?'timeout':error?.name==='SyntaxError'?'invalid':'unreachable';
 }
}
// One canary decoded start to finish by the production Lavalink, through the
// export route portal listeners use. The second canary is tried only when the
// first fails. A whole song ends with an Ogg page flagged end-of-stream.
async function exportOutcome(url) {
 try {
  const r=await fetch('http://lavalink:2333/vybatron/audio/'+url.split('=').pop(),{headers,signal:AbortSignal.timeout(20000)});
  if(r.status===429) return 'busy';
  if(!r.ok) return 'http';
  const bytes=new Uint8Array(await r.arrayBuffer());
  const last=Buffer.from(bytes).lastIndexOf('OggS');
  return bytes.length>=6&&bytes[0]===79&&bytes[1]===103&&bytes[2]===103&&bytes[3]===83&&last>=0&&(bytes[last+5]&4)?'ok':'incomplete';
 } catch(error) {
  return error?.name==='TimeoutError'?'timeout':'unreachable';
 }
}
async function liveAudioOutcome() {
 let outcome='unreachable';
 for (const url of TRACKS) {
  outcome=await exportOutcome(url);
  if(outcome==='ok'||outcome==='busy') break;
 }
 return outcome;
}
// yt-cipher is distroless (no shell for a Docker healthcheck); it shares
// WARP's namespace, so the bot reaches it through the lavalink alias.
const cipher=fetch('http://lavalink:8001/',{signal:AbortSignal.timeout(6000)}).then(r=>r.ok).catch(()=>false);
// Each canary's metadata through the live Lavalink (no audio is streamed).
const lookups=Promise.all(TRACKS.map(url=>read('http://lavalink:2333/v4/loadtracks?identifier='+encodeURIComponent(url))
 .then(r=>r?.loadType==='track')));
const [stats,info,health,search,playback,cipherOk,canaries,liveAudio,botAlerts]=await Promise.all([
 read('http://lavalink:2333/v4/stats'), read('http://lavalink:2333/v4/info'),
 read(healthBase+'/health',false),
 searchOutcome('http://lavalink:2333/v4/loadtracks?identifier=ytsearch%3Aloser%20tame%20impala'),
 read(healthBase+'/playback',false), cipher, lookups, liveAudioOutcome(), read(healthBase+'/alerts',false)]);
// Unreadable telemetry is null, never an empty list: unknown is not "no failures".
console.log(JSON.stringify({api:!!stats,bot:health?.ready===true,cipher:cipherOk,playing:stats?.playingPlayers??null,
 version:info?.plugins?.find(p=>p.name==='youtube-plugin')?.version,
 search:search==='ok',searchResult:search,canaries,liveAudio,
 failures:Array.isArray(playback?.failures)?playback.failures:null,
 alerts:Array.isArray(botAlerts?.alerts)?botAlerts.alerts:null}));
"""


class RecoveryError(Exception):
    """Only public, credential-free error codes are used as messages."""


def command(args, *, data=None, timeout=30, cwd=None):
    try:
        result = subprocess.run(args, input=data, text=True, capture_output=True,
                                timeout=timeout, cwd=cwd, check=False)
    except subprocess.TimeoutExpired:
        raise RecoveryError('command_timeout') from None
    if result.returncode:
        # Docker inspection and Java errors may contain credentials/signed URLs.
        raise RecoveryError('command_failed')
    return result.stdout.strip()


def read_json(path, default=None):
    if not path.exists():
        return default if default is not None else {}
    try:
        if path.stat().st_size > 2 * 1024 * 1024:
            raise RecoveryError('state_too_large')
        value = json.loads(path.read_text())
        if not isinstance(value, dict):
            raise RecoveryError('invalid_state')
        return value
    except (ValueError, OSError):
        raise RecoveryError('state_unavailable') from None


def validate_settings(settings):
    if not isinstance(settings, dict) or not isinstance(settings.get('auto_update', False), bool):
        raise RecoveryError('invalid_monitor_settings')
    guild, channel = settings.get('discord_guild_id'), settings.get('discord_channel_id')
    if guild or channel:
        if not all(isinstance(value, str) and re.fullmatch(r'\d{17,20}', value) for value in [guild, channel]):
            raise RecoveryError('invalid_alert_destination')
    return settings


def probe_result(value):
    """Validate decoder evidence and retain only credential-free diagnostics."""
    if (not isinstance(value, dict) or not isinstance(value.get('ok'), bool)
            or not isinstance(value.get('searchOk'), bool)
            or not isinstance(value.get('tracks'), list) or not 1 <= len(value['tracks']) <= 10):
        raise RecoveryError('invalid_probe_response')
    categories = {'audio', 'source', 'credentials', 'unavailable', 'network', 'timeout', 'incomplete', 'probe_environment'}
    endings = {'running', 'FINISHED', 'LOAD_FAILED', 'STOPPED', 'REPLACED', 'CLEANUP'}
    tracks = []
    for track in value['tracks']:
        if (not isinstance(track, dict) or not isinstance(track.get('ok'), bool)
                or track.get('category') not in categories):
            raise RecoveryError('invalid_probe_response')
        clean = {'ok': track['ok'], 'category': track['category']}
        for key in ['frames', 'positionMs', 'durationMs']:
            if key in track:
                if type(track[key]) is not int or not 0 <= track[key] <= 10 ** 12:
                    raise RecoveryError('invalid_probe_response')
                clean[key] = track[key]
        if 'ended' in track:
            if track['ended'] not in endings:
                raise RecoveryError('invalid_probe_response')
            clean['ended'] = track['ended']
        tracks.append(clean)
    if value['ok'] != (value['searchOk'] and all(track['ok'] for track in tracks)):
        raise RecoveryError('invalid_probe_response')
    return {'ok': value['ok'], 'searchOk': value['searchOk'], 'tracks': tracks}


def atomic_write(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(text)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def save_json(path, value):
    atomic_write(path, json.dumps(value, indent=2) + '\n')


def trim_probe_cache(cache, active):
    # Each bundle contains the server libraries; bound disk growth after updates.
    root = cache.resolve()
    older = sorted((item for item in cache.iterdir()
                    if re.fullmatch(r'[a-f0-9]{24}', item.name) and item != active
                    and item.is_dir() and not item.is_symlink()),
                   key=lambda item: item.stat().st_mtime, reverse=True)
    for item in older[2:]:
        if item.resolve().parent != root:
            raise RecoveryError('invalid_probe_cache_path')
        shutil.rmtree(item)


def services_fingerprint(containers):
    """Changes whenever any service container is recreated or restarted.

    None (never reuse a decode) unless every service reports an ID and a start time.
    """
    parts = []
    if not isinstance(containers, dict) or sorted(containers) != sorted(SERVICES):
        return None
    for name in sorted(containers):
        item = containers[name]
        state = item.get('State') if isinstance(item, dict) else None
        if (not isinstance(item.get('Id') if isinstance(item, dict) else None, str) or not item['Id']
                or not isinstance(state, dict) or not isinstance(state.get('StartedAt'), str) or not state['StartedAt']):
            return None
        parts.append(f"{name}={item['Id']}@{state['StartedAt']}")
    return hashlib.sha256('\n'.join(parts).encode()).hexdigest()[:32]


def finite(value):
    """A real number that float arithmetic can handle (not bool, NaN, infinity or an oversized int)."""
    try:
        return type(value) in (int, float) and math.isfinite(float(value))
    except OverflowError:
        return False


def read_boot_id(path='/proc/sys/kernel/random/boot_id'):
    """This boot's identifier, or None when it can't be read exactly."""
    try:
        value = Path(path).read_text().strip()
    except OSError:
        return None
    return value if BOOT_ID.fullmatch(value) else None


def canary_evidence(value):
    """A cached probe that proves every canary decoded, or None.

    The cache is a file on disk: whatever is wrong with it, including a shape
    the validators trip over, it is simply not evidence and the run decodes.
    """
    try:
        probe = probe_result(value)
        tracks = probe['tracks']
        if (probe['ok'] is not True or probe['searchOk'] is not True or len(tracks) != len(TRACKS)
                or not all(track['ok'] is True and track['category'] == 'audio'
                           and type(track.get('frames')) is int and track['frames'] >= 250 for track in tracks)):
            return None
        return probe
    except Exception:  # noqa: BLE001
        return None


def telemetry_clear(failures, handled, now):
    """True only when the bot's playback telemetry was read, is well formed,
    and holds no unhandled failure from the last 15 minutes (or the future)."""
    if not isinstance(failures, list) or len(failures) > 32 or not isinstance(handled, list):
        return False
    for item in failures:
        if (not isinstance(item, dict) or not isinstance(item.get('id'), str)
                or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', item['id']) or not finite(item.get('at'))
                or not isinstance(item.get('identifier'), str)
                or not re.fullmatch(r'[A-Za-z0-9_-]{11}', item['identifier'])):
            return False
        if item['id'] not in handled and now - item['at'] / 1000 < 900:
            return False
    return True


def decode_window_open(basis, now, clock):
    """The cached decode is recent on both clocks, from this boot, with no jump."""
    at, mono, boot = basis.get('at'), basis.get('monotonic'), basis.get('boot')
    current_mono, current_boot = clock.get('monotonic'), clock.get('boot')
    if not all(finite(value) for value in (now, at, mono, current_mono)):
        return False
    if not isinstance(boot, str) or not BOOT_ID.fullmatch(boot) or current_boot != boot:
        return False  # Unreadable boot ID, or a reboot reset monotonic time.
    wall, elapsed = now - at, current_mono - mono
    return (0 <= wall < IDLE_DECODE_INTERVAL and 0 <= elapsed < IDLE_DECODE_INTERVAL
            and abs(wall - elapsed) <= CLOCK_TOLERANCE)


def reusable_decode(state, observation, current, now, clock, observe_only=False, update_due=False):
    """The cached canary decode this run may reuse instead of decoding, or None.

    Every input must be positively established; anything missing, malformed,
    unreadable or stale means decode. Reuse needs all of: an automatic run
    (manual `check` always decodes), no plugin update check due or deferred,
    a healthy previous run, this run's cheap checks all passing (services
    ready, live search, every canary's live lookup, the loaded plugin version),
    exactly zero playing players, readable playback telemetry with no waiting
    failure, the same service containers and plugin version as the cached
    decode, a window under IDLE_DECODE_INTERVAL on both the wall clock and
    this boot's monotonic clock, and complete passing evidence for every canary.
    """
    basis = state.get('decode_basis')
    if observe_only or update_due or not isinstance(basis, dict) or not isinstance(observation, dict):
        return None
    canaries = observation.get('canaries')
    playing = observation.get('playing')
    services = observation.get('services')
    if (state.get('status') != 'healthy' or observation.get('kind') != 'ready'
            or observation.get('search') is not True or observation.get('liveAudio') != 'ok'
            or observation.get('version') != current
            or not isinstance(canaries, list) or len(canaries) != len(TRACKS) or not all(item is True for item in canaries)
            or type(playing) is not int or playing != 0
            or not telemetry_clear(observation.get('failures'), state.get('handled_failures', []), now)
            or not isinstance(services, str) or not services or basis.get('services') != services
            or basis.get('version') != current or basis.get('canaries') != TRACKS
            or not decode_window_open(basis, now, clock)):
        return None
    return canary_evidence(basis.get('probe'))


def decode_basis(probe, observation, current, now, clock):
    """What a later run needs to reuse this decode, or None if it can't be."""
    evidence = canary_evidence(probe)
    services = observation.get('services') if isinstance(observation, dict) else None
    if (evidence is None or not isinstance(services, str) or not services or not finite(now)
            or not finite(clock.get('monotonic')) or not isinstance(clock.get('boot'), str)
            or not BOOT_ID.fullmatch(clock['boot'])):
        return None
    return {'at': now, 'monotonic': clock['monotonic'], 'boot': clock['boot'], 'version': current,
            'services': services, 'canaries': list(TRACKS), 'probe': evidence}


def live_audio_ok(observation):
    """The production Lavalink decoded a canary, or was too busy to tell."""
    return observation.get('liveAudio') in ('ok', 'busy')


def failed_checks(probe, observation):
    """Name every check this run failed, using only fixed words and categories."""
    checks = []
    if observation.get('search') is not True:
        outcome = observation.get('searchResult')
        checks.append('live_search:' + (outcome if isinstance(outcome, str) and outcome in SEARCH_OUTCOMES else 'unknown'))
    if not live_audio_ok(observation):
        outcome = observation.get('liveAudio')
        checks.append('live_audio:' + (outcome if isinstance(outcome, str) and outcome in LIVE_AUDIO_OUTCOMES else 'unknown'))
    if probe.get('searchOk') is not True:
        checks.append('probe_search')
    checks.extend(f"canary_{index}:{track.get('category')}"
                  for index, track in enumerate(probe['tracks'], 1) if not track.get('ok'))
    return checks


def search_detail(checks):
    """An alert sentence for a run whose only failures were searches."""
    parts = []
    for check in checks:
        if check.startswith('live_search:'):
            outcome = check.split(':', 1)[1]
            parts.append('the live search ' + SEARCH_OUTCOMES.get(outcome, 'failed for an unknown reason'))
        elif check == 'probe_search':
            parts.append("the isolated probe's search failed")
    return 'YouTube search failed (' + '; '.join(parts) + '); both test videos played, so known songs still stream'


def version_of(config):
    matches = DEPENDENCY.findall(config)
    if len(matches) != 1 or not VERSION.fullmatch(matches[0]):
        raise RecoveryError('unsupported_youtube_configuration')
    return matches[0]


def plugin_jars(config):
    """Map each declared plugin to the jar name Lavalink stores it under."""
    return {name: f'{name}-{version}.jar' for name, version in PLUGIN.findall(config)}


def recorded_checksums(repo):
    """Read the reviewed SHA-256 of pinned plugin jars (sha256sum format)."""
    path = repo / CHECKSUMS
    checksums = {}
    for line in (path.read_text().splitlines() if path.exists() else []):
        match = re.fullmatch(r'([a-f0-9]{64}) [ *]([A-Za-z0-9_.-]+\.jar)', line.strip())
        if line.strip() and not match:
            raise RecoveryError('invalid_plugin_checksums')
        if match:
            checksums[match[2]] = match[1]
    return checksums


def pin_config(config, version):
    if not VERSION.fullmatch(version):
        raise RecoveryError('invalid_plugin_version')
    version_of(config)
    snapshot = bool(re.fullmatch(r'[a-f0-9]{40}', version))
    # Change only the YouTube plugin block, preserving other plugins/settings.
    lines = config.splitlines(keepends=True)
    index = next(i for i, line in enumerate(lines) if DEPENDENCY.search(line))
    lines[index] = DEPENDENCY.sub('dev.lavalink.youtube:youtube-plugin:' + version, lines[index])
    changed = set()
    for i in range(index + 1, len(lines)):
        if re.match(r'\s*- dependency:|\s{2}server:', lines[i]):
            break
        if re.match(r'\s+repository:', lines[i]):
            indent = lines[i][:len(lines[i]) - len(lines[i].lstrip())]
            lines[i] = f'{indent}repository: "{MAVEN}/{"snapshots" if snapshot else "releases"}"\n'
            changed.add('repository')
        elif re.match(r'\s+snapshot:', lines[i]):
            indent = lines[i][:len(lines[i]) - len(lines[i].lstrip())]
            lines[i] = f'{indent}snapshot: {str(snapshot).lower()}\n'
            changed.add('snapshot')
    if changed != {'repository', 'snapshot'}:
        raise RecoveryError('unsupported_youtube_configuration')
    return ''.join(lines)


def public_json(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'Vybatron-Recovery/1.0', 'Accept': 'application/vnd.github+json'})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            value = json.loads(response.read(2 * 1024 * 1024))
            if not isinstance(value, dict):
                raise ValueError()
            return value
    except (urllib.error.URLError, ValueError):
        raise RecoveryError('upstream_metadata_unavailable') from None


class Backend:
    def __init__(self, repo, directory, settings):
        self.repo, self.directory, self.settings = repo, directory, validate_settings(settings)
        self.config_path = repo / 'lavalink/application.yml'
        self.containers = {}

    def inspect(self):
        names = ['vybertron-warp', 'vybertron-lavalink', 'vybertron-yt-cipher', 'vybertron-bot']
        values = json.loads(command(['docker', 'inspect', *names]))
        self.containers = {item['Name'].lstrip('/'): item for item in values}
        return self.containers

    def observe(self):
        containers = self.inspect()
        running = all(item['State']['Status'] == 'running' for item in containers.values())
        if not running:
            return {'kind': 'stopped', 'playing': None}
        namespaces = {os.readlink(f"/proc/{containers[name]['State']['Pid']}/ns/net")
                      for name in ['vybertron-warp', 'vybertron-lavalink', 'vybertron-yt-cipher']}
        if len(namespaces) != 1:
            return {'kind': 'namespace', 'playing': None}
        if containers['vybertron-warp']['State'].get('Health', {}).get('Status') != 'healthy':
            return {'kind': 'network', 'playing': None}
        # Docker's healthcheck failing for a minute means a wedged Lavalink, even
        # while its API still answers (2026-11-15: out of processes for 38 hours).
        if containers['vybertron-lavalink']['State'].get('Health', {}).get('Status') == 'unhealthy':
            return {'kind': 'audio_service', 'playing': None}
        result = json.loads(command(['docker', 'exec', '-i', 'vybertron-bot', 'node', '--input-type=module'], data=OBSERVE_SCRIPT, timeout=60))
        result['services'] = services_fingerprint(containers)
        result['kind'] = ('audio_service' if not result['api'] else 'bot' if not result['bot']
                          else 'cipher' if not result.get('cipher') else 'ready')
        return result

    def current(self):
        return version_of(self.config_path.read_text())

    def clock(self):
        # Monotonic time is per boot, so the boot ID says whether two readings compare.
        return {'monotonic': time.monotonic(), 'boot': read_boot_id()}

    def artifact(self, version):
        if not VERSION.fullmatch(version):
            raise RecoveryError('invalid_plugin_version')
        artifacts = self.directory / 'artifacts'
        artifacts.mkdir(parents=True, exist_ok=True)
        path = artifacts / f'youtube-plugin-{version}.jar'
        if not path.exists():
            repository = 'snapshots' if re.fullmatch(r'[a-f0-9]{40}', version) else 'releases'
            url = f'{MAVEN}/{repository}/dev/lavalink/youtube/youtube-plugin/{version}/youtube-plugin-{version}.jar'
            try:
                metadata = f'{MAVEN}/{repository}/dev/lavalink/youtube/youtube-plugin/maven-metadata.xml'
                with urllib.request.urlopen(metadata, timeout=20) as response:
                    versions = ET.fromstring(response.read(2 * 1024 * 1024)).findall('./versioning/versions/version')
                if version not in [entry.text for entry in versions]:
                    raise RecoveryError('plugin_not_published')
                with urllib.request.urlopen(url, timeout=30) as response:
                    data = response.read(32 * 1024 * 1024 + 1)
                if len(data) > 32 * 1024 * 1024:
                    raise RecoveryError('plugin_artifact_too_large')
                with tempfile.NamedTemporaryFile(dir=artifacts, delete=False) as output:
                    temporary = Path(output.name)
                    output.write(data)
                try:
                    with zipfile.ZipFile(temporary) as jar:
                        if 'dev/lavalink/youtube/YoutubeAudioSourceManager.class' not in jar.namelist():
                            raise RecoveryError('invalid_plugin_artifact')
                    os.chmod(temporary, 0o644)
                    os.replace(temporary, path)
                finally:
                    temporary.unlink(missing_ok=True)
            except (urllib.error.URLError, zipfile.BadZipFile):
                raise RecoveryError('plugin_artifact_unavailable') from None
        return path

    def installed_artifact(self):
        version = self.current()
        path = self.directory / 'installed' / f'{version}.jar'
        path.parent.mkdir(parents=True, exist_ok=True)
        command(['docker', 'cp', f'vybertron-lavalink:/opt/Lavalink/plugins/youtube-plugin-{version}.jar', str(path)])
        os.chmod(path, 0o644)
        return path

    def mirror_plugins(self):
        """Keep copies of the loaded plugin jars where Compose seeds Lavalink.

        Lavalink skips its Maven download when the declared version is already in
        its plugins folder, so recreating it survives a purged snapshot or a
        Maven outage. Jars with a recorded checksum must match it.
        """
        mirror = self.repo / 'lavalink/plugins'
        mirror.mkdir(parents=True, exist_ok=True)
        recorded = recorded_checksums(self.repo)
        for name, jar in plugin_jars(self.config_path.read_text()).items():
            for stale in mirror.glob(f'{name}-*.jar'):
                if stale.name != jar:
                    stale.unlink()
            target = mirror / jar
            if target.exists():
                if jar not in recorded or hashlib.sha256(target.read_bytes()).hexdigest() == recorded[jar]:
                    continue
                target.unlink()
            temporary = mirror / f'{jar}.tmp'
            try:
                command(['docker', 'cp', f'vybertron-lavalink:/opt/Lavalink/plugins/{jar}', str(temporary)])
                if jar in recorded and hashlib.sha256(temporary.read_bytes()).hexdigest() != recorded[jar]:
                    raise RecoveryError('plugin_checksum_mismatch')
                os.chmod(temporary, 0o644)
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)

    def prepare_probe(self):
        if not self.containers:
            self.inspect()
        image = self.containers['vybertron-lavalink']['Image']
        source = self.repo / 'ops/PlaybackProbe.java'
        installed = self.installed_artifact()
        key = hashlib.sha256(image.encode() + source.read_bytes() + installed.read_bytes()).hexdigest()[:24]
        bundle = self.directory / 'cache' / key
        bundle.mkdir(parents=True, exist_ok=True, mode=0o755)
        os.chmod(bundle, 0o755)
        if not (bundle / 'compiled').exists():
            lib = bundle / 'lib'
            lib.mkdir(exist_ok=True, mode=0o755)
            classes = bundle / 'classes'
            classes.mkdir(exist_ok=True, mode=0o755)
            lib.chmod(0o755)
            classes.chmod(0o755)
            fat_jar = bundle / 'Lavalink.jar'
            command(['docker', 'cp', 'vybertron-lavalink:/opt/Lavalink/Lavalink.jar', str(fat_jar)])
            with zipfile.ZipFile(fat_jar) as archive:
                for name in archive.namelist():
                    if name.startswith('BOOT-INF/lib/') and name.endswith('.jar'):
                        target = lib / Path(name).name
                        target.write_bytes(archive.read(name))
                        target.chmod(0o644)
            shutil.copyfile(installed, bundle / 'compile-plugin.jar')
            (bundle / 'compile-plugin.jar').chmod(0o644)
            name = 'vybertron-probe-compiler-' + uuid.uuid4().hex[:12]
            try:
                command(['docker', 'run', '--rm', '--name', name, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,size=64m',
                         '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--user', '0:0',
                         '-v', f'{bundle}:/work', '-v', f'{source}:/PlaybackProbe.java:ro', '--entrypoint', 'javac', JDK,
                         '--release', '17', '-cp', '/work/lib/*:/work/compile-plugin.jar', '-d', '/work/classes', '/PlaybackProbe.java'], timeout=240)
            finally:
                subprocess.run(['docker', 'rm', '-f', name], capture_output=True, timeout=20)
            for item in classes.iterdir():
                item.chmod(0o644)
            (bundle / 'compiled').touch()
        (bundle / 'Lavalink.jar').unlink(missing_ok=True)
        trim_probe_cache(bundle.parent, bundle)
        return bundle, image

    def probe(self, version, full=False, installed=False, tracks=None):
        bundle, image = self.prepare_probe()
        plugin = self.installed_artifact() if installed else self.artifact(version)
        if installed and version != self.current():
            raise RecoveryError('installed_plugin_mismatch')
        config = bundle / 'application.yml'
        atomic_write(config, self.config_path.read_text(), 0o644)
        environment = dict(item.split('=', 1) for item in self.containers['vybertron-lavalink']['Config']['Env'] if '=' in item)
        fd, env_path = tempfile.mkstemp(dir=self.directory)
        name = 'vybertron-playback-probe-' + uuid.uuid4().hex[:12]
        try:
            with os.fdopen(fd, 'w') as env_file:
                for key in ['YOUTUBE_REFRESH_TOKEN', 'POT_TOKEN', 'POT_VISITOR_DATA']:
                    value = environment.get(key, '')
                    if '\n' in value or '\r' in value:
                        raise RecoveryError('invalid_probe_credentials')
                    env_file.write(f'{key}={value}\n')
            args = ['docker', 'run', '--rm', '--name', name, '--network', 'container:vybertron-warp',
                    '--read-only', '--tmpfs', '/tmp:rw,exec,size=96m', '--memory', '256m', '--memory-swap', '256m',
                    '--cpus', '1', '--pids-limit', '128', '--env-file', env_path,
                    '-e', '_JAVA_OPTIONS=-Xmx128m -Djava.net.preferIPv4Stack=true',
                    '-v', f'{bundle}:/probe:ro', '-v', f'{plugin}:/plugin.jar:ro', '--entrypoint', 'java', image,
                    '-cp', '/probe/classes:/probe/lib/*:/plugin.jar', 'PlaybackProbe', '/probe/application.yml',
                    'full' if full else 'short', *(TRACKS if tracks is None else tracks)]
            output = command(args, timeout=280 if full else 120)
            return probe_result(json.loads(output.splitlines()[-1]))
        except (ValueError, IndexError):
            raise RecoveryError('invalid_probe_response') from None
        finally:
            os.unlink(env_path)
            # A timed-out docker client can leave its container running.
            subprocess.run(['docker', 'rm', '-f', name], capture_output=True, timeout=20)

    def candidates(self, current):
        latest = public_json(GITHUB + '/releases/latest').get('tag_name', '')
        head = public_json(GITHUB + '/commits/main').get('sha', '')
        candidates = []
        for version in [latest, head]:
            if version == current or not VERSION.fullmatch(version):
                continue
            comparison = public_json(f'{GITHUB}/compare/{current}...{version}')
            if comparison.get('status') in ['ahead', 'identical']:
                candidates.append(version)
        return list(dict.fromkeys(candidates))

    def deploy(self):
        command(['docker', 'compose', 'config', '--quiet'], cwd=self.repo)
        command(['docker', 'compose', 'up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', 'lavalink'], cwd=self.repo, timeout=150)
        return self.wait_ready()

    def maintenance(self, action=''):
        route = '/maintenance' + ('/' + action if action else '')
        script = "const r=await fetch('http://127.0.0.1:'+(Number(process.env.VYBERTRON_HEALTH_PORT)||3000)+'" + route + "',{method:'" + ('POST' if action else 'GET') + "',signal:AbortSignal.timeout(5000)});if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()));"
        return json.loads(command(['docker', 'exec', '-i', 'vybertron-bot', 'node', '--input-type=module'], data=script, timeout=10))

    def begin_update(self):
        status = self.maintenance('begin')
        for attempt in range(10):
            if status['busy']:
                self.maintenance('end')
                return False
            if status['active'] and status['inFlight'] == 0:
                return True
            time.sleep(1)
            status = self.maintenance()
        self.maintenance('end')
        return False

    def update_idle(self):
        status = self.maintenance()
        return not status['active'] and not status['busy'] and status['inFlight'] == 0

    def end_update(self):
        self.maintenance('end')

    def wait_ready(self):
        for attempt in range(12):
            observation = self.observe()
            if observation['kind'] == 'ready':
                return observation
            time.sleep(5)
        raise RecoveryError('services_not_ready')

    def recover(self, kind):
        if kind == 'network':
            # The supervisor restarts the daemon without breaking shared namespaces.
            command(['docker', 'exec', 'vybertron-warp', 'sudo', 'pkill', '-KILL', '-x', 'warp-svc'])
            time.sleep(10)
        elif kind == 'namespace':
            command(['docker', 'compose', 'up', '-d', '--force-recreate', '--wait', '--wait-timeout', '120', 'yt-cipher', 'lavalink'], cwd=self.repo, timeout=150)
            command(['docker', 'compose', 'restart', 'bot'], cwd=self.repo, timeout=45)
        elif kind == 'bot':
            command(['docker', 'compose', 'restart', 'bot'], cwd=self.repo, timeout=45)
        elif kind == 'cipher':
            # Joined to WARP's namespace, so a restart keeps the shared network.
            command(['docker', 'restart', '-t', '10', 'vybertron-yt-cipher'], timeout=45)
            time.sleep(5)
        elif kind == 'audio_service':
            self.deploy()
        else:
            raise RecoveryError('unsupported_recovery')

    def verify(self, version):
        observation = self.wait_ready()
        if observation.get('version') != version or not observation.get('search'):
            return False
        expected = hashlib.sha256(self.artifact(version).read_bytes()).digest()
        actual = hashlib.sha256(self.installed_artifact().read_bytes()).digest()
        return expected == actual and self.probe(version, full=True, installed=True)['ok']

    def notify(self, event):
        channel = self.settings.get('discord_channel_id')
        guild = self.settings.get('discord_guild_id')
        if not channel or not guild:
            return False
        bot = json.loads(command(['docker', 'inspect', 'vybertron-bot']))[0]
        environment = dict(item.split('=', 1) for item in bot['Config']['Env'] if '=' in item)
        token = environment.get('DISCORD_BOT_TOKEN')
        if not token:
            return False
        headers = {'Authorization': f'Bot {token}', 'Content-Type': 'application/json', 'User-Agent': 'Vybatron-Recovery/2.0'}
        base = f'https://discord.com/api/v10/channels/{channel}'
        try:
            with urllib.request.urlopen(urllib.request.Request(base, headers=headers), timeout=10) as response:
                target = json.load(response)
            if target.get('guild_id') != guild or target.get('type') != 0:
                raise RecoveryError('alert_channel_mismatch')
            body = {'content': event['message'], 'allowed_mentions': {'parse': []}, 'nonce': event['id'], 'enforce_nonce': True}
            request = urllib.request.Request(base + '/messages', headers=headers, data=json.dumps(body).encode(), method='POST')
            with urllib.request.urlopen(request, timeout=10) as response:
                return str(json.load(response).get('channel_id')) == channel
        except urllib.error.URLError:
            return False


class Coordinator:
    def __init__(self, backend, state=None):
        self.backend = backend
        self.path = backend.directory / 'state.json'
        self.state = state if state is not None else read_json(self.path)

    def save(self):
        save_json(self.path, self.state)

    def event(self, message, unique=True):
        """Queue a message; unique drops one whose text is already waiting."""
        outbox = self.state.get('outbox', [])
        if not isinstance(outbox, list):
            raise RecoveryError('invalid_alert_outbox')
        if not unique or not any(isinstance(event, dict) and event.get('message') == message for event in outbox):
            outbox.append({'id': uuid.uuid4().hex[:24], 'message': message})
        self.state['outbox'] = outbox[-MAX_OUTBOX:]
        self.save()

    def relay(self, alerts):
        """Queue each of the bot's alerts for the channel once; ignore a malformed list."""
        if (not isinstance(alerts, list) or len(alerts) > MAX_OUTBOX
                or not all(isinstance(item, dict) and isinstance(item.get('id'), str) and BOT_ALERT_ID.fullmatch(item['id'])
                           and isinstance(item.get('text'), str) and 0 < len(item['text']) <= 300 for item in alerts)):
            return
        relayed = self.state.get('relayed_alerts')
        relayed = relayed if isinstance(relayed, list) else []
        for item in alerts:
            if item['id'] in relayed:
                continue
            relayed = [*relayed, item['id']][-MAX_RELAYED:]
            self.state['relayed_alerts'] = relayed
            # Saves the remembered ID with the queued message. The bot's ID already
            # rules out repeats; its fail, resolve, fail must all post, in order.
            self.event(item['text'], unique=False)

    def finish(self, kind, now, detail=''):
        healthy = kind == 'healthy'
        previous = self.state.get('status')
        failures = 0 if healthy else self.state.get('failures', 0) + 1
        previous_kind = self.state.get('kind_failures')
        if type(previous_kind) is not int or previous_kind < 0:
            previous_kind = self.state.get('failures', 0)
        kind_failures = 0 if healthy else (previous_kind + 1 if previous == kind else 1)
        self.state.update(status=kind, checked_at=now, failures=failures, kind_failures=kind_failures,
                          detail=detail, version=self.backend.current())
        notified = self.state.get('incident_notified')
        if healthy and notified in YOUTUBE_PROBE_INCIDENTS:
            self.state['probe_healthy_runs'] = self.state.get('probe_healthy_runs', 0) + 1
            if self.state['probe_healthy_runs'] < PROBE_RECOVERY_RUNS:
                self.save()
                return self.state
        self.state.pop('probe_healthy_runs', None)
        if healthy and self.state.pop('incident_notified', False):
            self.state['started'] = True
            self.event('Vybatron has recovered. Discord connectivity, search, and audio checks are healthy again.')
        elif healthy and not self.state.get('started'):
            self.state['started'] = True
            self.event('Vybatron monitoring is enabled. Connectivity and search are checked about every five minutes, and decoded audio every five minutes while music plays (about every 30 minutes when idle and unchanged). Official YouTube plugin updates are checked every six hours and after persistent playback failures; updates must pass full playback tests and wait for an empty player/queue. Failed updates are rolled back. Routine successful checks stay quiet.')
        elif (not healthy
              and (kind_failures if self.state.get('incident_notified') else failures) >= (DEGRADED_ALERT_RUNS if kind in ['canary_degraded', 'search'] else 2)
              and notified != kind
              and not (kind in YOUTUBE_PROBE_INCIDENTS and notified in YOUTUBE_PROBE_INCIDENTS
                       and YOUTUBE_PROBE_INCIDENTS[kind] < YOUTUBE_PROBE_INCIDENTS[notified])):
            self.state['incident_notified'] = kind
            self.event(f'Vybatron needs attention: {detail or kind}. Automatic recovery is limited to avoid repeated interruptions. Current YouTube plugin: {self.backend.current()}.')
        self.save()
        return self.state

    def recover_pending(self):
        pending = self.state.get('pending')
        if not pending:
            return
        if pending.get('rollback_attempts', 0) >= 2:
            raise RecoveryError('rollback_requires_attention')
        if self.backend.current() not in [pending['candidate'], pending['previous']]:
            raise RecoveryError('configuration_changed_during_update')
        backup = self.backend.directory / pending['backup']
        if backup.parent != self.backend.directory or not backup.name.startswith('backup-'):
            raise RecoveryError('invalid_rollback_backup')
        if not self.backend.begin_update():
            raise RecoveryError('rollback_waiting_for_idle')
        pending['rollback_attempts'] = pending.get('rollback_attempts', 0) + 1
        self.save()
        atomic_write(self.backend.config_path, backup.read_text(), 0o644)
        self.backend.deploy()
        self.state['override'] = pending.get('previous_override')
        self.state.pop('pending')
        self.state.setdefault('rejected', {})[pending['candidate']] = time.time() + 3600
        try:
            self.state['rollback_healthy'] = self.backend.probe(pending['previous'], installed=True)['ok']
        except RecoveryError:
            self.state['rollback_healthy'] = False
        with contextlib.suppress(RecoveryError):
            self.backend.end_update()
        self.save()
        self.event(f"Vybatron restored YouTube plugin {pending['previous']} after an interrupted or failed update to {pending['candidate']}.")

    def promote(self, candidate, now):
        # Prevent a new /play or an in-flight search from racing the idle check.
        if not self.backend.begin_update():
            self.state['candidate'] = candidate
            self.save()
            return False
        try:
            previous = self.backend.current()
            backup = f'backup-{int(now)}-{uuid.uuid4().hex[:8]}.yml'
            original = self.backend.config_path.read_text()
            atomic_write(self.backend.directory / backup, original)
            self.state['pending'] = {'candidate': candidate, 'previous': previous, 'backup': backup,
                                     'previous_override': self.state.get('override')}
            self.save()  # Durable before touching the live configuration.
            try:
                atomic_write(self.backend.config_path, pin_config(original, candidate), 0o644)
                self.backend.deploy()
                if not self.backend.verify(candidate):
                    raise RecoveryError('post_update_verification_failed')
            except Exception:
                self.recover_pending()
                return False
            baseline = version_of(command(['git', 'show', 'HEAD:lavalink/application.yml'], cwd=self.backend.repo))
            self.state['override'] = {'baseline': baseline, 'version': candidate}
            self.state.pop('pending')
            self.state.pop('candidate', None)
            self.state.setdefault('updates', []).append(now)
            self.save()
            self.event(f'Vybatron automatically updated the YouTube plugin from {previous} to {candidate}. Two complete tracks passed isolated playback tests before installation. The installed jar, search, audio, and bot connection passed verification afterward.')
            return True
        finally:
            with contextlib.suppress(RecoveryError):
                self.backend.end_update()

    def cycle(self, now, observe_only=False):
        # Reset first, so an early return never reports an earlier run's decode or failures.
        self.state['last_check'] = 'none'
        self.state.pop('failed_checks', None)
        clock = self.backend.clock()
        deployment = read_json(self.backend.directory / 'deployment.json')
        if deployment and deployment.get('phase') not in ['complete', 'rolled_back']:
            return self.finish('pending_deployment', now, 'an interrupted deployment must be resolved before automatic recovery')
        if self.state.get('pending'):
            if observe_only:
                return self.finish('pending_update', now, 'an interrupted update requires rollback')
            self.recover_pending()
        self.state.pop('rollback_healthy', None)
        observation = self.backend.observe()
        self.relay(observation.get('alerts'))
        self.state['last_check'] = 'cheap'
        kind = observation['kind']
        if kind != 'ready':
            recoveries = [stamp for stamp in self.state.get('recoveries', []) if now - stamp < RECOVERY_WINDOW]
            eligible = (kind != 'stopped' and self.state.get('status') == kind and self.state.get('failures', 0) >= 1 and len(recoveries) < 2
                        and (not recoveries or now - recoveries[-1] >= RECOVERY_COOLDOWN)
                        and not observation.get('playing'))
            if eligible and not observe_only:
                # Unknown player counts never establish that paused/queued music
                # is safe to interrupt. The loopback gate must confirm idleness.
                try:
                    idle = self.backend.update_idle()
                except RecoveryError:
                    idle = False
                if idle and self.backend.begin_update():
                    try:
                        self.state['recoveries'] = [*recoveries, now]
                        self.save()
                        self.backend.recover(kind)
                        observation = self.backend.observe()
                        kind = observation['kind']
                    finally:
                        with contextlib.suppress(RecoveryError):
                            self.backend.end_update()
            if kind != 'ready':
                details = {'stopped': 'a container is stopped; intentionally stopped containers are not restarted',
                           'namespace': 'the audio containers have lost their shared network',
                           'network': 'the WARP connection is unhealthy', 'audio_service': 'the audio server is unavailable or Docker reports it unhealthy',
                           'bot': 'the bot is disconnected from Discord or the audio server',
                           'cipher': 'the YouTube signature helper (yt-cipher) is not responding'}
                return self.finish(kind, now, details.get(kind, kind))
        current = self.backend.current()
        if observation.get('version') != current:
            return self.finish('configuration_drift', now, 'the loaded plugin differs from the configured version')
        # Persisted and reported data is validated before use: a malformed entry is
        # never a live failure, and it also keeps the canary decode from being skipped.
        handled = self.state.get('handled_failures')
        if not isinstance(handled, list):
            handled = []
        reported = observation.get('failures')
        live_failures = [item for item in (reported if isinstance(reported, list) else [])
                         if isinstance(item, dict) and isinstance(item.get('id'), str)
                         and re.fullmatch(r'[A-Za-z0-9_-]{1,64}', item['id'])
                         and item['id'] not in handled and finite(item.get('at'))
                         and 0 <= now - item['at'] / 1000 < 900
                         and isinstance(item.get('identifier'), str)
                         and re.fullmatch(r'[A-Za-z0-9_-]{11}', item['identifier'])]
        # A missing, malformed or future upstream check time counts as due.
        checked = self.state.get('upstream_checked_at', 0)
        upstream_check_due = not finite(checked) or not 0 <= now - checked < UPDATE_INTERVAL
        if live_failures:
            # A fresh probe can succeed while the long-running source is broken.
            # Recheck the actual failed video, not just the fixed canaries.
            target = 'https://www.youtube.com/watch?v=' + live_failures[-1]['identifier']
            self.state['last_check'] = 'decode'
            probe = self.backend.probe(current, installed=True, tracks=[target])
            self.state['last_live_failure_probe'] = probe
            if probe['ok']:
                recoveries = [stamp for stamp in self.state.get('recoveries', []) if now - stamp < RECOVERY_WINDOW]
                eligible = (not observe_only and len(recoveries) < 2
                            and (not recoveries or now - recoveries[-1] >= RECOVERY_COOLDOWN)
                            and observation.get('playing') == 0 and self.backend.update_idle())
                if not eligible or not self.backend.begin_update():
                    return self.finish('live_playback', now, 'real playback failed despite a passing fresh probe; recovery is waiting for an idle queue or its recovery limit')
                try:
                    self.state['recoveries'] = [*recoveries, now]
                    self.save()
                    self.backend.deploy()
                    observation = self.backend.observe()
                    if observation['kind'] != 'ready':
                        raise RecoveryError('services_not_ready')
                    # Testing one video must not acknowledge failures from
                    # another video that has never been checked.
                    verified = [item['id'] for item in live_failures if item['identifier'] == live_failures[-1]['identifier']]
                    self.state['handled_failures'] = [*handled, *verified][-30:]
                    self.save()
                    self.event('Vybatron restarted the idle audio service after a real playback failure that fresh audio probes could not reproduce. The bot reconnected; retry /play. Repeated recovery attempts are limited.')
                finally:
                    self.backend.end_update()
                probe = self.backend.probe(current, installed=True)
        else:
            update_due = self.backend.settings.get('auto_update', False) and bool(
                self.state.get('candidate') or upstream_check_due)
            # Idle and unchanged since a complete passing decode, and every
            # cheap check this run passed: reuse that evidence. Else decode.
            probe = reusable_decode(self.state, observation, current, now, clock, observe_only, update_due)
            if probe is None:
                self.state['last_check'] = 'decode'
                probe = self.backend.probe(current, installed=True)
                if not probe['ok']:
                    # Retry once so a single flaky canary request is not counted.
                    probe = self.backend.probe(current, installed=True)
                self.state['last_probe'] = probe
                basis = decode_basis(probe, observation, current, now, clock)
                if basis:
                    self.state['decode_basis'] = basis
                else:
                    self.state.pop('decode_basis', None)
        if self.state['last_check'] == 'decode' and live_failures:
            # The live-failure path decoded a single video or reran the canaries.
            self.state['last_probe'] = probe
            self.state.pop('decode_basis', None)
            if not probe['ok']:
                probe = self.backend.probe(current, installed=True)
                self.state['last_probe'] = probe
            basis = decode_basis(probe, observation, current, now, clock)
            if basis:
                self.state['decode_basis'] = basis
        healthy = probe['ok'] is True and observation.get('search') is True and live_audio_ok(observation)
        categories = {track.get('category') for track in probe['tracks'] if not track.get('ok')}
        if 'probe_environment' in categories:
            return self.finish('monitor_error', now, 'the isolated audio probe runtime needs attention')
        if all(track.get('ok') for track in probe['tracks']) and not live_audio_ok(observation):
            # Before the update path: a plugin update would recreate Lavalink, an
            # automatic restart this signal must not cause, and hide the alert.
            self.state['failed_checks'] = failed_checks(probe, observation)
            return self.finish('live_audio', now, 'the production audio server could not play a test video that the isolated probe played; songs may fail for listeners')
        failures = self.state.get('failures', 0) + (not healthy)
        due = upstream_check_due or self.state.get('candidate') or (not healthy and failures >= 2)
        if (due and not observe_only and self.backend.settings.get('auto_update', False)
                and not categories.intersection({'credentials', 'unavailable'})):
            try:
                candidates = [self.state['candidate']] if self.state.get('candidate') else self.backend.candidates(current)
                self.state['upstream_checked_at'] = now
                self.state.pop('update_error', None)
                for candidate in candidates[:2]:
                    if candidate == current or self.state.get('rejected', {}).get(candidate, 0) > now:
                        self.state.pop('candidate', None)
                        continue
                    recent = [stamp for stamp in self.state.get('updates', []) if now - stamp < 86400]
                    if len(recent) >= 2:
                        self.state['update_error'] = 'daily_update_limit'
                        break
                    if observation.get('playing') != 0 or not self.backend.update_idle():
                        self.state['candidate'] = candidate
                        break
                    trial = self.backend.probe(candidate, full=True)
                    if not trial['ok']:
                        self.state.setdefault('rejected', {})[candidate] = now + 3600
                        self.state.pop('candidate', None)
                        continue
                    if self.promote(candidate, now):
                        healthy = True
                    elif 'rollback_healthy' in self.state:
                        healthy = self.state.pop('rollback_healthy')
                    break
            except RecoveryError as error:
                self.state['update_error'] = str(error)
        if self.state.get('pending'):
            return self.finish('rollback_failed', now, 'an automatic update could not be rolled back; manual attention is required')
        if healthy and not observe_only:
            try:
                self.backend.mirror_plugins()
                self.state.pop('mirror_error', None)
            except RecoveryError as error:
                if str(error) == 'plugin_checksum_mismatch':
                    return self.finish('plugin_checksum', now, 'a loaded audio plugin does not match its recorded checksum')
                self.state['mirror_error'] = str(error)
        if healthy:
            return self.finish('healthy', now)
        self.state['failed_checks'] = failed_checks(probe, observation)
        if 'credentials' in categories:
            return self.finish('credentials', now, 'the YouTube credentials need attention; a plugin update cannot refresh the account authorization')
        if 'unavailable' in categories:
            return self.finish('canary_degraded', now, 'test content is unavailable or region-restricted; this requires checking the test videos')
        if all(track.get('ok') for track in probe['tracks']):
            # Both videos decoded; only a search failed. Never call that a failed video.
            return self.finish('search', now, search_detail(self.state['failed_checks']))
        if any(track.get('ok') for track in probe['tracks']):
            return self.finish('canary_degraded', now, 'one test video failed while another played; playback is not completely down')
        return self.finish('source', now, 'YouTube search or playback checks failed; no tested plugin update has restored playback yet')


def restore_runtime_pin(repo, directory):
    state = read_json(directory / 'state.json')
    if state.get('pending'):
        raise RecoveryError('incomplete_update_requires_rollback')
    override = state.get('override')
    if not override:
        return
    path = repo / 'lavalink/application.yml'
    config = path.read_text()
    if version_of(config) == override['baseline']:
        atomic_write(path, pin_config(config, override['version']), 0o644)
    elif version_of(config) != override['version']:
        # An explicit new repository pin takes precedence over the runtime pin.
        state.pop('override')
        save_json(directory / 'state.json', state)


def deliver_alerts(coordinator):
    """Bound retries and stop on the first failed delivery or Discord limit."""
    outbox = coordinator.state.get('outbox', [])
    if not isinstance(outbox, list):
        raise RecoveryError('invalid_alert_outbox')
    coordinator.state['outbox'] = [event for event in outbox
                                 if isinstance(event, dict) and isinstance(event.get('id'), str)
                                 and re.fullmatch(r'[a-f0-9]{24}', event['id'])
                                 and isinstance(event.get('message'), str) and 0 < len(event['message']) <= 1900][-MAX_OUTBOX:]
    coordinator.save()
    for event in list(coordinator.state['outbox'])[:MAX_ALERTS_PER_RUN]:
        try:
            sent = coordinator.backend.notify(event)
        except Exception:
            sent = False
        if not sent:
            break
        coordinator.state['outbox'].remove(event)
        coordinator.save()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['run', 'check', 'status', 'restore-pin', 'probe'])
    parser.add_argument('--full', action='store_true', help='Decode complete tracks with the probe action')
    parser.add_argument('--repo', type=Path, default=REPO)
    parser.add_argument('--state-dir', type=Path, default=STATE_DIR)
    args = parser.parse_args()
    directory = args.state_dir.resolve()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(directory, 0o700)
    if args.action == 'status':
        state = read_json(directory / 'state.json')
        print(json.dumps({key: value for key, value in state.items() if key not in ['outbox', 'pending']}, indent=2))
        return
    if args.action == 'restore-pin':
        # The deployment workflow already holds the same maintenance lock.
        restore_runtime_pin(args.repo, directory)
        return
    if args.action == 'probe':
        # Deployment holds the maintenance lock. This isolated check never
        # mutates players, updates plugins, queues alerts, or opens Discord voice.
        backend = Backend(args.repo.resolve(), directory, {})
        try:
            result = backend.probe(backend.current(), full=args.full, installed=True)
            print(json.dumps(result))
            raise SystemExit(0 if result['ok'] else 2)
        except RecoveryError as error:
            print(json.dumps({'ok': False, 'error': str(error)}))
            raise SystemExit(1) from None
    if (directory / 'paused').exists():
        print('Automatic recovery is paused.')
        return
    import fcntl  # Linux host only; unit tests can import policy code on Windows.
    with open(LOCK, 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('A deployment or recovery run is already active.')
            return
        settings = read_json(directory / 'settings.json')
        backend = Backend(args.repo.resolve(), directory, settings)
        coordinator = Coordinator(backend)
        try:
            coordinator.cycle(time.time(), observe_only=args.action == 'check')
        except Exception as error:
            code = str(error) if isinstance(error, RecoveryError) else type(error).__name__
            coordinator.finish('monitor_error', time.time(), 'the recovery monitor could not complete its checks (' + code + ')')
        if args.action == 'run':
            deliver_alerts(coordinator)
        summary = {key: coordinator.state.get(key) for key in ['status', 'checked_at', 'version', 'detail', 'update_error', 'last_check']}
        if summary['status'] != 'healthy':
            # Credential-free categories identify which canary flaps over time.
            tracks = (coordinator.state.get('last_probe') or {}).get('tracks', [])
            summary['failed_checks'] = coordinator.state.get('failed_checks', [])
            summary['failed_canaries'] = [{'track': index, 'category': track.get('category'), 'ended': track.get('ended')}
                                          for index, track in enumerate(tracks) if not track.get('ok')]
        print(json.dumps(summary))


if __name__ == '__main__':
    main()
