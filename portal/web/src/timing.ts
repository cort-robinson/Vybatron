import type { GuildSnapshot } from './types';

type Session = GuildSnapshot['session'];

// Older bot snapshots only identify the preset. Newer ones include the actual
// timescale, including custom combinations of playback speed and rate.
export function playbackRate(session?: Session) {
  return session?.playbackRate ?? (session?.filter === 'nightcore' ? 1.12 : session?.filter === 'slow' ? .85 : 1);
}

export function positionAt(session: Session, receivedAt: number, now: number) {
  if (!session.current) return 0;
  const elapsed = session.status === 'playing' && !session.starting ? Math.max(0, now - receivedAt) : 0;
  const duration = session.durationMs || session.current.durationMs;
  return Math.min(duration || Infinity, Math.max(0, session.positionMs + elapsed * playbackRate(session)));
}

// Always use the unfiltered queue. A live or unmeasured song breaks only the
// estimates after it. Avoid promising a start beyond a scheduled stop.
export function queueDelay(session: Session, index: number, position: number, now = Date.now()) {
  const current = session.current;
  const duration = session.durationMs || current?.durationMs;
  if (!current || current.isStream || !duration || session.status !== 'playing' || session.starting || session.repeat !== 'off'
    || session.sleep?.mode === 'track' || session.playbackRate === null || !session.queue[index]) return null;
  let remaining = Math.max(0, duration - position);
  for (let i = 0; i < index; i++) {
    const track = session.queue[i];
    if (track.isStream || !track.durationMs) return null;
    remaining += track.durationMs;
  }
  const delay = remaining / playbackRate(session);
  if (!Number.isFinite(delay) || delay < 0 || (session.sleep?.mode === 'time' && now + delay >= session.sleep.endsAt)) return null;
  return delay;
}
