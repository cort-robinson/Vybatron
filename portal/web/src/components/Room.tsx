import { useId, useState, type ReactNode } from 'react';
import type { GuildSnapshot, Track } from '../types';
import type { Portal } from '../usePortal';
import { CaretRightIcon, CheckIcon, DotsThreeIcon, PlayIcon, PlusIcon, RadioIcon, ThumbsDownIcon, XIcon } from '../icons';
import { time, totalTime } from '../format';
import { usePosition } from '../position';
import { queueDelay } from '../timing';
import { startRadioCommand } from '../radio';
import { ActionPopover, Artwork } from './ui';
import { Search } from './Search';
import './room.css';

type Session = GuildSnapshot['session'];

export function canOpenMix(portal: Portal) {
  const s = portal.snapshot?.session;
  return portal.target === 'discord' && s?.canStartMix && s.viewerVoice && !s.current && !s.queue.length
    && s.status === 'idle' && !portal.snapshot?.savedSession.exists;
}

export function RoomStart({ portal }: { portal: Portal }) {
  const [choosing, setChoosing] = useState(false);
  const voice = portal.snapshot?.session.viewerVoice;
  const busy = portal.pending.includes('room:start');
  if (!voice) return null;
  const start = async (query?: string) => {
    const ok = await portal.run({ command: 'room', subcommand: 'start', expectedRevision: portal.snapshot?.revision,
      options: { voice: voice.id, ...(query && { query }) } }, 'startMix');
    // A successful start replaces this entire view with the live room. If
    // there is no shared favorite the bot leaves the room idle for the picker.
    if (ok && !query) setChoosing(true);
  };
  const disabled = busy || !portal.can('startMix');
  return <div className="room-start">
    <section className="room-opener" aria-label="Room mix">
      <div className="room-record" aria-hidden="true"><span /></div>
      <div className="room-copy">
        <h2>Listen together</h2>
        <p>Start with a shared favorite or choose the first song. Autoplay takes over when requests run out.</p>
      </div>
      <div className="room-actions">
        <button type="button" className="button primary" disabled={disabled} onClick={() => void start()}>
          {busy ? <span className="spinner" /> : <PlayIcon size={18} weight="fill" />}{busy ? 'Starting mix…' : 'Start room mix'}
        </button>
        <button type="button" className="button secondary" disabled={disabled} onClick={() => setChoosing(true)}>Pick first song</button>
      </div>
    </section>
    {choosing && <Search portal={portal} open onClose={() => setChoosing(false)} pickOpener={query => void start(query)} />}
  </div>;
}

// Queue edits can be optimistic. Never show a vote for a prior song or an
// incomplete set of choices while a change is waiting for confirmation.
export function activeBallot(s?: Session) {
  const ballot = s?.ballot;
  if (!ballot || !s.current || !s.canVote || !s.radio || s.queue.length || s.repeat !== 'off' || s.sleep?.mode === 'track'
    || !['playing', 'paused'].includes(s.status) || ballot.choices.length < 2 || ballot.choices.length !== s.suggestions?.length
    || !ballot.choices.every((choice, i) => choice.trackId === s.suggestions[i].id)) return null;
  return ballot;
}

export function editSuggestion(portal: Portal, subcommand: 'promote' | 'remove' | 'less', track: Track, index: number) {
  void portal.run({ command: 'radio', subcommand, options: { position: index + 1 }, expectedTrackId: track.id }, subcommand === 'promote' ? 'add' : 'control');
}

export function SuggestionMenu({ portal, track, index }: { portal: Portal; track: Track; index: number }) {
  const controllable = portal.can('control');
  const radio = startRadioCommand(track);
  return <ActionPopover className="row-menu" label={`Suggestion options for ${track.title}`} trigger={<DotsThreeIcon size={25} weight="bold" />}>
    {close => <>
      <p>{track.title}</p>
      <button disabled={!portal.can('add')} onClick={() => { close(); editSuggestion(portal, 'promote', track, index); }}><PlusIcon />Add to queue</button>
      <button disabled={!controllable} onClick={() => { close(); editSuggestion(portal, 'less', track, index); }}><ThumbsDownIcon />Less like this</button>
      <button disabled={!controllable || !radio} onClick={() => { close(); if (radio) void portal.run(radio, 'control'); }}><RadioIcon />Autoplay from this song</button>
      <button className="danger-text" disabled={!controllable} onClick={() => { close(); editSuggestion(portal, 'remove', track, index); }}><XIcon />Remove suggestion</button>
      {!controllable && <small>{portal.blockedReason}</small>}
    </>}
  </ActionPopover>;
}

const votesText = (votes: number) => `${votes} ${votes === 1 ? 'vote' : 'votes'}`;

export function RoomBallot({ portal, actions }: { portal: Portal; actions?: ReactNode }) {
  const id = useId();
  const session = portal.snapshot?.session;
  const ballot = activeBallot(session);
  if (!ballot || !session) return null;
  const total = ballot.choices.reduce((n, choice) => n + choice.votes, 0);
  const pending = portal.pending.includes('room:vote');
  const vote = (track: Track) => {
    if (!pending) void portal.run({ command: 'room', subcommand: 'vote', options: { ballot: ballot.id }, expectedTrackId: track.id }, 'vote');
  };
  return <section className="room-ballot" aria-labelledby={id} aria-busy={pending}>
    <div className="ballot-title"><h2 id={id}>Vote on the next song</h2><span role="status">{pending ? 'Voting…' : votesText(total)}</span>{actions}</div>
    <p>Change your pick until this song ends. Queued requests play first.</p>
    <ul className="ballot-list">
      {ballot.choices.map(({ trackId, votes, selected }, index) => {
        const track = session.suggestions[index];
        return <li key={trackId} className={selected ? 'ballot-pick chosen' : 'ballot-pick'}>
          <button type="button" className="ballot-choice" aria-pressed={selected} disabled={!portal.can('vote')}
            aria-disabled={pending || selected}
            onClick={() => { if (!selected) vote(track); }}>
            <Artwork track={track} />
            <span className="ballot-copy">
              <span className="sr-only">Vote for </span>
              <strong dir="auto" title={track.title}>{track.title}</strong>
              <span className="ballot-artist" dir="auto" title={track.author}>{track.author} · {time(track.durationMs)}</span>
              <span className="ballot-count">{selected && <><CheckIcon size={15} weight="bold" aria-hidden="true" />Your pick · </>}{votesText(votes)}</span>
            </span>
            {!selected && <span className="ballot-action" aria-hidden="true">Vote</span>}
          </button>
          <SuggestionMenu portal={portal} track={track} index={index} />
          <span className="ballot-bar" aria-hidden="true"><span style={{ transform: `scaleX(${total ? votes / total : 0})` }} /></span>
        </li>;
      })}
    </ul>
  </section>;
}

// Only this small readout subscribes to the playback clock. The queue itself
// and its artwork need no per-second renders.
export function WaitTime({ portal, index }: { portal: Portal; index: number }) {
  const session = portal.snapshot?.session;
  const live = portal.connection === 'live';
  const position = usePosition({ session, receivedAt: portal.receivedAt, live });
  const delay = session && live ? queueDelay(session, index, position) : null;
  if (delay === null) return null;
  return <span className="queue-wait"> · {delay < 60_000 ? 'in under 1 min' : `in about ${totalTime(delay)}`}</span>;
}

export function RoomHome({ portal, openQueue }: { portal: Portal; openQueue: (mine: boolean) => void }) {
  const s = portal.snapshot?.session;
  if (!s || portal.target === 'local') return null;
  if (canOpenMix(portal)) return <RoomStart key={s.viewerVoice?.id} portal={portal} />;
  if (activeBallot(s)) return <RoomBallot portal={portal} />;
  if (!s.queue.length) return null;
  const viewer = portal.bootstrap?.viewer.id;
  const mine = s.queue.findIndex(track => viewer && track.requestedBy?.id === viewer);
  const next = (index: number, personal: boolean) => {
    const track = s.queue[index];
    return <button type="button" className="room-next" onClick={() => openQueue(personal)}>
      <Artwork track={track} />
      <span className="room-next-text">
        <span>{personal ? <>Your next request · #{index + 1}</> : 'Up next'}<WaitTime portal={portal} index={index} /></span>
        <strong title={track.title} dir="auto">{track.title}</strong><span dir="auto">{track.author}</span>
      </span>
      <CaretRightIcon size={19} aria-hidden="true" />
    </button>;
  };
  return <section aria-label="Upcoming songs" className="room-next-list">
    {next(0, mine === 0)}
    {mine > 0 && next(mine, true)}
  </section>;
}
