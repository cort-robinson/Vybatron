import type { GuildSnapshot } from '../types';
import { CaretRightIcon } from '../icons';
import { Artwork } from './ui';
import { activeBallot } from './Room';

// Listening Wall shows the same preview on TV and in the expanded player.
export function QueueFilmstrip({ session, onOpen }: { session: GuildSnapshot['session'] | undefined; onOpen: () => void }) {
  const voting = activeBallot(session);
  const tracks = (voting ? session?.suggestions : session?.queue) ?? [];
  return <div className="queue-filmstrip">
    <button className="filmstrip-open" onClick={onOpen} aria-label={voting ? 'Vote on the next song' : 'Open full queue'}>
      {voting ? 'Vote on the next song' : 'Up next'}<CaretRightIcon size={20} aria-hidden="true" />
    </button>
    {tracks.length ? <ol>{tracks.slice(0, 3).map((track, index) => <li key={index}>
      <Artwork track={track} /><div><strong>{track.title}</strong><span>{track.author}</span></div>
    </li>)}</ol> : <p>Nothing queued yet</p>}
  </div>;
}
