import { randomUUID } from 'node:crypto';
import { validId } from '../utils/library.js';

// Lavalink events that can change a projected session. Queue edits, volume,
// loop and filters have no event, so a short local revision scan covers them.
const PLAYER_EVENTS = ['trackStart', 'trackEnd', 'queueEnd', 'playerCreate', 'playerDestroy', 'playerPaused', 'playerResumed',
  'playerMove', 'playerDisconnect'];

// A private wake-up feed for the portal API. Entries carry only a guild ID and
// a counter: no actor, track, channel or permission data, and never a snapshot.
// Every consumer still performs its own fresh authorized read after a wake.
// Reads and commands report the feed cursor they saw, so the portal can skip a
// wake that an authorized read begun after it already covers.
export function createChangeFeed(client, revisions, { scanMs = 250, idleMs = 60_000, retained = 256, maxWaiters = 4, now = Date.now } = {}) {
  const instanceId = randomUUID();
  const entries = []; const waiters = new Set(); const known = new Map(); const pending = new Set();
  let sequence = 0; let lastConsumer = -Infinity; let closed = false; let flushQueued = false;
  const consuming = () => now() - lastConsumer < idleMs;
  const flush = () => {
    flushQueued = false;
    if (closed || !pending.size) return;
    for (const guildId of pending) {
      entries.push({ sequence: ++sequence, guildId });
      if (entries.length > retained) entries.shift();
    }
    pending.clear();
    for (const waiter of waiters) waiter();
  };
  const publish = guildId => {
    if (closed || !validId(guildId) || !consuming()) return;
    pending.add(guildId);
    // Coalesce bursts (track end + start, voice move) into one wake per guild.
    if (!flushQueued) { flushQueued = true; queueMicrotask(flush); }
  };
  const check = guildId => {
    if (closed || !validId(guildId) || !consuming()) return;
    let revision;
    try { revision = revisions.revision(guildId); } catch { return; }
    if (known.get(guildId) !== revision) publish(guildId);
    if (client.lavalink?.getPlayer?.(guildId)) known.set(guildId, revision); else known.delete(guildId);
  };
  const scan = () => {
    if (!consuming()) { known.clear(); return; }
    const ids = new Set(known.keys());
    for (const player of client.lavalink?.players?.values?.() || []) if (player?.guildId) ids.add(player.guildId);
    for (const guildId of ids) check(guildId);
  };
  const listeners = [];
  const listen = (emitter, event, handler) => { emitter?.on?.(event, handler); listeners.push([emitter, event, handler]); };
  for (const event of PLAYER_EVENTS) listen(client.lavalink, event, player => { if (player?.guildId) queueMicrotask(() => check(player.guildId)); });
  // A vote updates the room totals without invalidating edits to the queue.
  listen(client, 'roomVote', publish);
  // Gateway changes that alter listeners, same-voice controls or visibility.
  listen(client, 'voiceStateUpdate', (before, after) => {
    if (before?.channelId !== after?.channelId) publish(after?.guild?.id || before?.guild?.id);
  });
  for (const event of ['channelUpdate', 'channelDelete']) listen(client, event, (...channels) => publish(channels.at(-1)?.guildId));
  for (const event of ['roleCreate', 'roleUpdate', 'roleDelete']) listen(client, event, (...roles) => publish(roles.at(-1)?.guild?.id));
  listen(client, 'guildUpdate', (_before, after) => publish(after?.id));
  // Role and timeout changes alter DJ access and channel visibility; nickname
  // and avatar edits do not.
  listen(client, 'guildMemberUpdate', (before, after) => {
    const roles = member => [...(member?.roles?.cache?.keys?.() || [])].sort().join();
    if (before?.partial || roles(before) !== roles(after) || before?.communicationDisabledUntilTimestamp !== after?.communicationDisabledUntilTimestamp) publish(after?.guild?.id);
  });
  listen(client, 'guildMemberRemove', member => publish(member?.guild?.id));
  const timer = setInterval(scan, scanMs); timer.unref?.();

  const read = after => {
    const oldest = entries.length ? entries[0].sequence : sequence + 1;
    if (!Number.isSafeInteger(after) || after < oldest - 1 || after > sequence) return { instanceId, sequence, reset: true, guildIds: [], sequences: [] };
    // Each guild's latest entry, so a wake can be compared with a read's cursor.
    const latest = new Map();
    for (const entry of entries) if (entry.sequence > after) latest.set(entry.guildId, entry.sequence);
    return { instanceId, sequence, reset: false, guildIds: [...latest.keys()], sequences: [...latest.values()] };
  };
  // Every change already seen gets its entry first, so a read that starts now
  // reflects all entries up to the returned sequence. Without a consumer no
  // entries are kept, so there is no position to report.
  const cursor = () => {
    if (closed || !consuming()) return null;
    flush(); return { instanceId, sequence };
  };
  return {
    cursor,
    // A completed command always wakes the guild's other viewers, and records
    // its resulting revision so the next scan does not report it a second time.
    touch(guildId, revision) {
      publish(guildId);
      if (typeof revision === 'string' && !closed && validId(guildId) && consuming()) known.set(guildId, revision);
      return cursor();
    },
    // Long poll: answer immediately with anything newer than the caller's
    // cursor, otherwise hold until a change or the bounded wait expires.
    async next({ instance, after, waitMs = 20_000, signal } = {}) {
      if (closed) return { instanceId, sequence, reset: true, guildIds: [] };
      if (!consuming()) { known.clear(); lastConsumer = now(); scan(); }
      lastConsumer = now();
      if (instance !== instanceId) return read(Number.NaN);
      const ready = read(after);
      if (ready.reset || ready.guildIds.length) return ready;
      if (waiters.size >= maxWaiters) return ready;
      await new Promise(resolve => {
        const finish = () => { clearTimeout(deadline); waiters.delete(finish); signal?.removeEventListener('abort', finish); resolve(); };
        const deadline = setTimeout(finish, waitMs); deadline.unref?.();
        waiters.add(finish); signal?.addEventListener('abort', finish, { once: true });
      });
      lastConsumer = now();
      return read(after);
    },
    close() {
      closed = true; clearInterval(timer);
      for (const [emitter, event, handler] of listeners) emitter?.off?.(event, handler);
      for (const waiter of [...waiters]) waiter();
      entries.length = 0; known.clear(); pending.clear();
    },
  };
}
