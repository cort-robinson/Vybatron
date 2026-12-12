import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownIcon, ArrowLineUpIcon, ArrowUpIcon, CaretRightIcon, CaretUpIcon, DotsSixVerticalIcon, DotsThreeIcon, HeartIcon, ListNumbersIcon, MagnifyingGlassIcon, PlayIcon, PlusIcon, RadioIcon, TrashIcon, VinylRecordIcon, XIcon } from '../icons';
import type { Track } from '../types';
import type { Portal } from '../usePortal';
import { time, totalTime } from '../format';
import { ActionPopover, Artwork, Avatar, Empty, IconButton } from './ui';
import { Pagination } from './Pagination';
import { saveByLink, useSavingFavorite } from '../favorites';
import { SaveSessionDialog } from './SessionMix';
import { activeBallot, canOpenMix, editSuggestion, RoomBallot, RoomStart, SuggestionMenu, WaitTime } from './Room';
import { normalize } from '../suggestions';
import { startRadioCommand } from '../radio';
import { useEvent } from '../stable';
import './queue.css';

export function Queue({ portal, compact = false, initialMine = false, onAdd, onOpenPlayer }: { portal: Portal; compact?: boolean; initialMine?: boolean; onAdd: () => void; onOpenPlayer?: () => void }) {
  const { snapshot, library, run, can } = portal;
  const queue = snapshot?.session.queue || [];
  // Older bots omit suggestions; treat that as none.
  const suggested = snapshot?.session.suggestions || [];
  const [page, setPage] = useState(0);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [saveSession, setSaveSession] = useState(false);
  const drag = useRef<{ index: number; revision: string; guildId: string } | null>(null);
  const lift = useRef<Lift | null>(null);
  const local = portal.target === 'local';
  const [mine, setMine] = useState(initialMine && !local);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const viewer = !local && portal.bootstrap?.viewer.id;
  const personal = useMemo(() => queue.flatMap((track, index) => viewer && track.requestedBy?.id === viewer ? [index] : []), [queue, viewer]);
  const term = normalize(query);
  const filtered = mine || !!term;
  // Keep the original slot for every action, even across filtered pages.
  const indices = useMemo(() => {
    const source = mine ? personal : queue.map((_, index) => index);
    if (!term) return source;
    return source.filter(index => {
      const track = queue[index];
      return [track.title, track.author, track.requestedBy?.displayName].some(text => text && normalize(text).includes(term));
    });
  }, [mine, personal, queue, term]);
  const savingFavorite = useSavingFavorite();
  const controllable = can('control');
  const editable = can('library');
  const duration = queue.reduce((sum, track) => sum + (track.isStream ? 0 : track.durationMs), 0);
  const pageSize = compact ? 15 : 50;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(indices.length / pageSize) - 1));
  const startIndex = currentPage * pageSize;
  const scope = `${portal.guildId}:${portal.target}`;
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current !== scope || !queue.length) {
      previousScope.current = scope;
      setQuery(''); setMine(false); setPage(0); drag.current = null; setDropIndex(null);
    }
  }, [scope, queue.length]);
  useEffect(() => () => { if (lift.current) cancelAnimationFrame(lift.current.frame); }, []);
  useEffect(() => { if (page !== currentPage) setPage(currentPage); }, [page, currentPage]);
  const changePage = (nextPage: number) => {
    // A second pointer can change the view while a touch reorder is in progress.
    if (lift.current) {
      const current = lift.current;
      cancelAnimationFrame(current.frame); current.row.classList.remove('lifted'); current.row.style.transform = ''; lift.current = null;
    }
    setPage(nextPage); drag.current = null; setDropIndex(null);
  };
  const filter = (value: string, own: boolean) => { changePage(0); setQuery(value); setMine(own); };
  // Each saved song's first place in favorites, looked up once per library rather than once per row.
  const favoriteIndexes = useMemo(() => {
    const indexes = new Map<string, number>();
    library?.favorites.forEach((track, index) => { if (!indexes.has(track.id)) indexes.set(track.id, index); });
    return indexes;
  }, [library?.favorites]);
  // A row keeps its element when songs ahead of it leave or move, so a skip doesn't reload every
  // cover. The same song queued twice is told apart by its occurrence, not its position.
  const keys = useMemo(() => {
    const seen = new Map<string, number>();
    return queue.map(track => { const count = seen.get(track.id) || 0; seen.set(track.id, count + 1); return count ? `${track.id}:${count}` : track.id; });
  }, [queue]);
  const change = async (command: string, options: Record<string, number>, revision = snapshot?.revision) => {
    await run({ command, options, expectedRevision: revision }, 'control');
  };
  // The heart flips at once; a save names the visible position and revision from this tap.
  const favorite = (track: Track, position: number) => {
    const revision = snapshot?.revision;
    portal.favorite(track, local ? () => saveByLink(portal, track.uri) : () => run({ command: 'favorite', subcommand: 'add', options: { position }, expectedRevision: revision }, 'library'));
  };
  const moveTo = (from: { index: number; revision: string; guildId: string }, index: number) => {
    if (filtered || !snapshot || from.index === index || !controllable) return;
    if (from.revision !== snapshot.revision || from.guildId !== snapshot.guild.id) { portal.notify('The queue changed while you were moving this song. Review it and try again.', 'error'); return; }
    void change('move', { from: from.index + 1, to: index + 1 }, from.revision);
  };
  // Touch and pen reorder by holding the handle: the row follows the finger, the list scrolls at its
  // edges, and the song lands on the row under the finger. A mouse uses native drag and drop below.
  const place = (current: Lift) => {
    current.row.style.transform = `translateY(${current.y - current.startY + current.scroller.scrollTop - current.startScroll}px)`;
    const rows = Array.from(current.row.parentElement?.children || []) as HTMLElement[];
    const target = rows.findIndex(row => {
      const box = row.getBoundingClientRect(); const shift = row === current.row ? current.scroller.scrollTop - current.startScroll + current.y - current.startY : 0;
      return current.y >= box.top - shift && current.y < box.bottom - shift;
    });
    if (target >= 0) current.target = startIndex + target;
    setDropIndex(current.target !== current.index ? current.target : null);
  };
  const raise = (event: React.PointerEvent<HTMLElement>, index: number) => {
    if (filtered || event.pointerType === 'mouse' || !snapshot || !controllable || lift.current) return;
    event.preventDefault();
    const row = event.currentTarget.closest('li') as HTMLElement; const scroller = scrollerOf(row);
    event.currentTarget.setPointerCapture(event.pointerId);
    const current: Lift = { index, revision: snapshot.revision, guildId: snapshot.guild.id, pointer: event.pointerId, startY: event.clientY, y: event.clientY, startScroll: scroller.scrollTop, row, scroller, target: index, frame: 0 };
    lift.current = current; row.classList.add('lifted');
    const step = () => {
      const deck = document.querySelector('.persistent-player')?.getBoundingClientRect();
      const underDeck = deck && event.clientX >= deck.left && event.clientX < deck.right;
      const view = scroller === document.scrollingElement ? { top: 0, bottom: underDeck ? deck.top : innerHeight } : scroller.getBoundingClientRect();
      const speed = current.y < view.top + 56 ? -Math.min(14, (view.top + 56 - current.y) / 4) : current.y > view.bottom - 56 ? Math.min(14, (current.y - view.bottom + 56) / 4) : 0;
      if (speed) { scroller.scrollTop += speed; place(current); }
      current.frame = requestAnimationFrame(step);
    };
    current.frame = requestAnimationFrame(step);
  };
  const follow = (event: React.PointerEvent<HTMLElement>) => { const current = lift.current; if (current?.pointer === event.pointerId) { current.y = event.clientY; place(current); } };
  const lower = (event: React.PointerEvent<HTMLElement>, commit: boolean) => {
    const current = lift.current; if (current?.pointer !== event.pointerId) return;
    lift.current = null; cancelAnimationFrame(current.frame);
    current.row.classList.remove('lifted'); current.row.style.transform = ''; setDropIndex(null);
    if (commit) moveTo(current, current.target);
  };
  const startRadio = (track: Track) => { const command = startRadioCommand(track); if (command) void run(command, 'control'); };
  // Rows are memoized; their handlers keep one identity and act on this render's state.
  const handle = useEvent((action: RowAction) => {
    switch (action.type) {
      case 'change': void change(action.command, action.options); break;
      case 'favorite': favorite(action.track, action.position); break;
      case 'radio': startRadio(action.track); break;
      case 'raise': raise(action.event, action.index); break;
      case 'follow': follow(action.event); break;
      case 'lower': lower(action.event, action.commit); break;
      case 'over': if (controllable && drag.current) { action.event.preventDefault(); setDropIndex(action.index); } break;
      case 'drop': { action.event.preventDefault(); setDropIndex(null); const from = drag.current; drag.current = null; if (from) moveTo(from, action.index); break; }
      case 'grab': {
        const { event, index, key } = action;
        if (filtered || !snapshot || !controllable || lift.current) { event.preventDefault(); return; }
        drag.current = { index, revision: snapshot.revision, guildId: snapshot.guild.id }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', key); break;
      }
      case 'release': drag.current = null; setDropIndex(null); break;
    }
  });
  const voting = activeBallot(snapshot?.session);
  const opening = canOpenMix(portal);
  const searchable = queue.length >= 6 || !!query;
  const current = !compact ? snapshot?.session.current : null;
  const actions = !compact && (snapshot?.session.fairQueue || snapshot?.session.current) && <div className="queue-heading-actions">
    {snapshot?.session.fairQueue && <span className="pill"><ListNumbersIcon size={16} />Taking turns</span>}
    {snapshot?.session.current && !local && <button type="button" className="text-button" disabled={!editable} onClick={() => setSaveSession(true)}><VinylRecordIcon size={19} />Save session as mix</button>}
  </div>;
  return <section className={`queue ${compact ? 'queue-compact' : ''}`} aria-label={local ? 'Queue on this device' : 'Shared queue'}>
    {/* The queue page leads with what's playing, so "up next" reads as what follows it. */}
    {current && <div className="queue-now"><Artwork track={current} /><div className="track-text"><small>Now playing</small><strong title={current.title}>{current.title}</strong><span title={current.author}>{current.author}</span>{current.requestedBy && <small className="queue-now-by"><Avatar url={current.requestedBy.avatarUrl} name={current.requestedBy.displayName} />Added by {current.requestedBy.displayName}</small>}</div>
      {current.requestedBy && <div className="requester"><Avatar url={current.requestedBy.avatarUrl} name={current.requestedBy.displayName} /><span>Added by {current.requestedBy.displayName}</span></div>}
      {/* The whole strip opens the player. */}
      {onOpenPlayer && <button type="button" className="button secondary queue-now-open" onClick={onOpenPlayer}><CaretUpIcon className="queue-now-up" size={18} weight="bold" /><CaretRightIcon className="queue-now-go" size={20} weight="bold" aria-hidden="true" /><span className="queue-now-label">View now playing</span></button>}</div>}
    {!opening && !voting && <div className="section-heading">
      <div className="heading-line"><h2>Up Next</h2>
        {queue.length > 0 && <span className="count">{filtered
          ? `${indices.length} of ${queue.length} ${queue.length === 1 ? 'song' : 'songs'}`
          : `${queue.length} ${queue.length === 1 ? 'song' : 'songs'} · ${totalTime(duration)}${queue.some(t => t.isStream) ? ' + live' : ''}`}</span>}
      </div>
      {!local && <p className="queue-scope narrow-only">Shared with everyone in voice</p>}
      {actions}
    </div>}
    {saveSession && <SaveSessionDialog portal={portal} onClose={() => setSaveSession(false)} />}
    {opening ? <RoomStart key={snapshot?.session.viewerVoice?.id} portal={portal} /> : voting ? <RoomBallot portal={portal} actions={actions} />
      : !queue.length && suggested.length ? <p className="queue-note">Nothing queued. Autoplay plays the suggestions below; anything you add plays first.</p>
      : !queue.length ? <Empty title="Nothing queued yet" description={snapshot?.session.current ? snapshot.session.radio ? 'Autoplay is choosing related songs to play next. Add a track and it plays first.' : 'The next song is up to you. Add a track, or turn on autoplay from the player menu to keep things going.' : snapshot?.savedSession.exists ? 'Resume your saved session above, or add a song to start fresh.' : local ? 'Search for a song or drop a public music link. It plays right here on this device.' : 'Search for a song or drop a public music link. Everyone listens together in Discord.'}
      action={<button className="button primary" disabled={!can('add')} title={!can('add') ? portal.blockedReason : undefined} onClick={onAdd}><PlusIcon size={19} />Add music</button>} /> : <>
      {(searchable || personal.length > 0 || mine) && <div className="queue-tools">
        {(personal.length > 0 || mine) && <button type="button" className="button secondary queue-mine" aria-pressed={mine}
          onClick={() => filter(query, !mine)}>My requests ({personal.length})</button>}
        {personal.length > 0 && <span className="queue-personal">Next at #{personal[0] + 1}<WaitTime portal={portal} index={personal[0]} /></span>}
        {searchable && <div className="queue-find">
          <MagnifyingGlassIcon size={18} aria-hidden="true" />
          <input ref={search} type="search" autoComplete="off" maxLength={180} aria-label="Find in queue" placeholder={local ? 'Song or artist' : 'Song, artist or listener'} value={query}
            onChange={event => filter(event.target.value, mine)} onKeyDown={event => {
              if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); filter('', mine); }
            }} />
          {query && <IconButton label="Clear queue search" onClick={() => { filter('', mine); search.current?.focus(); }}><XIcon size={18} /></IconButton>}
        </div>}
        {filtered && <span className="sr-only" role="status">{indices.length} matching {indices.length === 1 ? 'song' : 'songs'}</span>}
      </div>}
      {!indices.length ? <div className="queue-no-match"><p>{term ? 'No matching songs' : 'You have no upcoming requests.'}</p>
        <button type="button" className="text-button" onClick={() => filter('', false)}>Show all songs</button></div> : <>
      {!compact && <div className="queue-columns" aria-hidden="true"><span>#</span><span /><span>Song</span><span>Added by</span><span>Length</span><span /><span /></div>}
      <ol className="track-list" start={startIndex + 1}>
        {indices.slice(startIndex, startIndex + pageSize).map(index => {
          const track = queue[index];
          return <QueueRow key={keys[index]} rowKey={keys[index]} track={track} index={index} last={index === queue.length - 1} compact={compact} local={local} filtered={filtered}
            favorite={favoriteIndexes.has(track.id)} controllable={controllable} editable={editable && !!library && !savingFavorite} dropTarget={dropIndex === index}
            blockedReason={portal.blockedReason} handle={handle} />;
        })}
      </ol>
      <Pagination page={currentPage} total={indices.length} pageSize={pageSize} onPageChange={changePage} label={compact ? 'Expanded queue pages' : 'Queue pages'} />
      </>}
    </>}
    {!voting && suggested.length > 0 && <Suggestions portal={portal} tracks={suggested} compact={compact} />}
  </section>;
}

type RowAction = { type: 'change'; command: string; options: Record<string, number> } | { type: 'favorite'; track: Track; position: number } | { type: 'radio'; track: Track }
  | { type: 'raise'; event: React.PointerEvent<HTMLElement>; index: number } | { type: 'follow'; event: React.PointerEvent<HTMLElement> } | { type: 'lower'; event: React.PointerEvent<HTMLElement>; commit: boolean }
  | { type: 'over' | 'drop'; event: React.DragEvent<HTMLElement>; index: number } | { type: 'grab'; event: React.DragEvent<HTMLElement>; index: number; key: string } | { type: 'release' };

// One queued song. It renders again only when its song, place or permissions change, not on every
// live frame or keystroke elsewhere.
const QueueRow = memo(function QueueRow({ track, index, rowKey, last, compact, local, filtered, favorite, controllable, editable, dropTarget, blockedReason, handle }: {
  track: Track; index: number; rowKey: string; last: boolean; compact: boolean; local: boolean; filtered: boolean; favorite: boolean; controllable: boolean; editable: boolean; dropTarget: boolean; blockedReason: string; handle: (action: RowAction) => void;
}) {
  const change = (command: string, options: Record<string, number>) => handle({ type: 'change', command, options });
  const save = () => handle({ type: 'favorite', track, position: index + 1 });
  return <li value={index + 1} className={`track-row ${dropTarget ? 'drop-target' : ''}`} data-track-id={track.id}
    onDragOver={event => handle({ type: 'over', event, index })} onDrop={event => handle({ type: 'drop', event, index })}>
    <span className="track-index">{index + 1}</span>
    {filtered ? <span className="filtered-spacer" aria-hidden="true" /> : <span className={`drag-handle ${controllable ? '' : 'disabled'}`} draggable={controllable} title={controllable ? 'Drag to reorder; the song menu also has keyboard controls' : blockedReason}
      onPointerDown={event => handle({ type: 'raise', event, index })} onPointerMove={event => handle({ type: 'follow', event })} onPointerUp={event => handle({ type: 'lower', event, commit: true })} onPointerCancel={event => handle({ type: 'lower', event, commit: false })}
      onDragStart={event => handle({ type: 'grab', event, index, key: rowKey })} onDragEnd={() => handle({ type: 'release' })}><DotsSixVerticalIcon size={23} /></span>}
    <div className="track-main">{/* Phones hide the # column for the drag grip, so the position rides on the cover. */}<span className="row-rank" aria-hidden="true">{index + 1}</span><Artwork track={track} /><div className="track-text"><strong title={track.title}>{track.title}</strong><span className="track-byline"><span title={track.author}>{track.author}<span className="row-duration"> · {track.isStream ? 'Live' : time(track.durationMs)}</span></span>{/* Phones have no Added by column, so the requester gets a quiet line under the artist. */}{track.requestedBy && !track.suggested && <span className="row-requester" title={`Added by ${track.requestedBy.displayName}`}><Avatar url={track.requestedBy.avatarUrl} name={track.requestedBy.displayName} />Added by {track.requestedBy.displayName}</span>}</span></div>
      {/* The two most common edits sit on the row with a pointer; the menu keeps the rest. */}
      {!compact && <span className="row-quick"><IconButton label={`Play ${track.title} next`} disabled={!controllable || index === 0} title={index === 0 ? 'Already next' : !controllable ? blockedReason : 'Play next'} onClick={() => change('move', { from: index + 1, to: 1 })}><ArrowLineUpIcon size={21} /></IconButton><IconButton label={`Remove ${track.title} from queue`} disabled={!controllable} title={!controllable ? blockedReason : 'Remove from queue'} onClick={() => change('remove', { position: index + 1 })}><XIcon size={21} /></IconButton></span>}</div>
    <div className={`requester ${track.suggested ? 'suggested-source' : ''}`}>{track.suggested ? <span>Autoplay pick</span> : track.requestedBy && <><Avatar url={track.requestedBy.avatarUrl} name={track.requestedBy.displayName} /><span>{track.requestedBy.displayName}</span></>}</div>
    <span className="track-duration">{track.isStream ? 'LIVE' : time(track.durationMs)}</span>
    {!compact && <IconButton className={favorite ? 'favorite active' : 'favorite'} label={favorite ? `Remove ${track.title} from favorites` : `Save ${track.title} to favorites`} aria-pressed={favorite}
      disabled={!editable} onClick={save}><HeartIcon size={23} weight={favorite ? 'fill' : 'regular'} /></IconButton>}
    <ActionPopover className="row-menu" label={`Song options for ${track.title}`} trigger={<DotsThreeIcon size={25} weight="bold" />}>
      {close => <>
        <p>{track.title}</p>
        <button disabled={!controllable} onClick={() => { close(); change('skipto', { position: index + 1 }); }}><PlayIcon />Play now</button>
        <button disabled={!controllable || index === 0} onClick={() => { close(); change('move', { from: index + 1, to: 1 }); }}><ArrowLineUpIcon />Play next</button>
        <button disabled={!controllable || index === 0} onClick={() => { close(); change('move', { from: index + 1, to: index }); }}><ArrowUpIcon />Move up</button>
        <button disabled={!controllable || last} onClick={() => { close(); change('move', { from: index + 1, to: index + 2 }); }}><ArrowDownIcon />Move down</button>
        {!local && <button disabled={!controllable || !track.uri} onClick={() => { close(); handle({ type: 'radio', track }); }}><RadioIcon />Autoplay from this song</button>}
        {<button className="menu-favorite" disabled={!editable} onClick={() => { close(); save(); }}><HeartIcon weight={favorite ? 'fill' : 'regular'} />{favorite ? 'Remove favorite' : 'Save to favorites'}</button>}
        <button className="danger-text" disabled={!controllable} onClick={() => { close(); change('remove', { position: index + 1 }); }}><TrashIcon />Remove from queue</button>
        {!controllable && <small>{blockedReason}</small>}
      </>}
    </ActionPopover>
  </li>;
});

// Autoplay picks wait outside the queue: they play only after every queued song.
function Suggestions({ portal, tracks, compact }: { portal: Portal; tracks: Track[]; compact: boolean }) {
  const headingId = useId();
  const addable = portal.can('add');
  return <section className="suggested" aria-labelledby={headingId}>
    <div className="suggested-heading"><RadioIcon size={20} aria-hidden="true" /><h3 id={headingId}>Suggested</h3><span className="count">Autoplay · after your queue</span></div>
    <ul className="track-list suggested-list">
      {tracks.map((track, index) => <li key={`${track.id}:${index}`} className="track-row suggested-row" data-track-id={track.id}>
        <span className="track-index" aria-hidden="true"><RadioIcon size={16} /></span>
        {!compact && <span className="suggested-spacer" aria-hidden="true" />}
        <div className="track-main"><Artwork track={track} /><div className="track-text"><strong title={track.title}>{track.title}</strong><span className="track-byline"><span title={track.author}>{track.author}<span className="row-duration"> · {track.isStream ? 'Live' : time(track.durationMs)}</span></span>{/* Phones have no Added by column, so the requester gets a quiet line under the artist. */}{track.requestedBy && !track.suggested && <span className="row-requester" title={`Added by ${track.requestedBy.displayName}`}><Avatar url={track.requestedBy.avatarUrl} name={track.requestedBy.displayName} />Added by {track.requestedBy.displayName}</span>}</span></div></div>
        <div className="requester suggested-source"><span>Autoplay pick</span></div>
        {!compact && <span className="track-duration">{track.isStream ? 'LIVE' : time(track.durationMs)}</span>}
        <IconButton className="suggested-add" label={`Add ${track.title} to the queue`} disabled={!addable} title={!addable ? portal.blockedReason : `Add ${track.title} to the queue`} onClick={() => editSuggestion(portal, 'promote', track, index)}><PlusIcon size={22} /></IconButton>
        <SuggestionMenu portal={portal} track={track} index={index} />
      </li>)}
    </ul>
  </section>;
}

type Lift = { index: number; revision: string; guildId: string; pointer: number; startY: number; y: number; startScroll: number; row: HTMLElement; scroller: HTMLElement; target: number; frame: number };
function scrollerOf(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return (document.scrollingElement || document.documentElement) as HTMLElement;
}
