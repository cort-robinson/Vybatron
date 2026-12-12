import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CaretDownIcon, CheckIcon, DesktopIcon, DeviceMobileIcon, DiscordLogoIcon, PencilSimpleIcon, TelevisionSimpleIcon, CaretUpIcon, DotsThreeIcon, HeartIcon, PauseIcon, PlayIcon, RepeatIcon, RepeatOnceIcon, ShuffleIcon, SkipBackIcon, SkipForwardIcon, SpeakerHighIcon, SpeakerLowIcon, SpeakerXIcon, StopCircleIcon, RadioIcon, HandPalmIcon, ArrowSquareOutIcon, TrashIcon, WarningCircleIcon, ThumbsDownIcon, VinylRecordIcon, MoonIcon, MicrophoneStageIcon, WaveformIcon, CornersOutIcon } from '../icons';
import type { Portal } from '../usePortal';
import { saveByLink, useSavingFavorite } from '../favorites';
import type { Command, Track } from '../types';
import { usePosition, type Clock } from '../position';
import { publicUrl } from '../api';
import { statusLabel, time, timestamp } from '../format';
import { RESTART_AFTER_MS } from '../playback';
import { ActionPopover, Artwork, Confirm, Dialog, IconButton, useSheet } from './ui';
import { SaveSessionDialog, StopDialog } from './SessionMix';
import { SleepDialog, useSleepText } from './SleepTimer';
import { activeBallot } from './Room';
import { QueueFilmstrip } from './QueueFilmstrip';
import { Queue } from './Queue';
import { Spectrum } from './Spectrum';
import { prefersReducedMotion, pulse } from '../motion';
import { swipe, type SwipeDirection } from '../swipe';
import { useBackLayers } from '../backLayers';
import { listeningLayout, skinLook, skinTint, type Skin } from '../skin';
import { activeLine, LyricsPanel, useLyrics } from './Lyrics';
import { useVisualizer } from '../visualizer/load';
import type { Palette } from '../art';

export function Player({ portal, expanded, setExpanded, onAdd, palette, animate, skin = 'classic' }: { portal: Portal; expanded: boolean; setExpanded: (value: boolean, settle?: () => void) => void; onAdd: () => void; palette: Palette; animate: boolean; skin?: Skin }) {
  const accent = palette.accent;
  const { snapshot, bootstrap, can, run, receivedAt, connection, pending, confirming, queued, syncing, library } = portal;
  const session = snapshot?.session;
  const local = portal.target === 'local';
  // This device's own playback needs no live Discord state to keep time.
  const live = local || connection === 'live';
  const track = session?.current || null;
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [saveSession, setSaveSession] = useState(false);
  const [confirmHere, setConfirmHere] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  // The open player can show the current song's lyrics in place of its cover.
  const [wallQueue, setWallQueue] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  // Or a visualizer, there or over the whole screen. Its code loads the first time either opens.
  const [visualsOpen, setVisualsOpen] = useState(false);
  const [visualsFull, setVisualsFull] = useState(false);
  const visuals = useVisualizer(visualsOpen || visualsFull, () => { setVisualsOpen(false); setVisualsFull(false); portal.notify('The visualizer couldn’t load. Check your connection, then reload the page and try again.', 'error'); });
  const playerRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const identityTriggerRef = useRef<HTMLButtonElement>(null);
  const expandTriggerRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const songExit = useRef<Animation | null>(null);
  const wasExpanded = useRef(expanded);
  const openedFromIdentity = useRef(false);
  const reasonId = useId();
  const confirmationId = useId();
  const soundId = useId();
  const queueId = useId();
  const lyricsId = useId();
  // Timeline ticks belong to the deck; unchanged queue artwork and row menus can keep their tree.
  const queue = useMemo(() => <Queue portal={portal} compact onAdd={onAdd} />, [portal, onAdd]);
  const swiped = useRef(false);
  useEffect(() => {
    // A swipe, like a tap, leaves no focus ring behind; screen readers and keyboards never swipe.
    if (swiped.current) { swiped.current = false; (document.activeElement as HTMLElement | null)?.blur(); }
    else if (expanded) headingRef.current?.focus({ preventScroll: true });
    else if (wasExpanded.current) (openedFromIdentity.current ? identityTriggerRef : expandTriggerRef).current?.focus({ preventScroll: true });
    wasExpanded.current = expanded;
  }, [expanded]);
  // Swipe up on the compact deck opens the player; pulling the open player down closes it.
  const expand = useRef(setExpanded); expand.current = setExpanded;
  useEffect(() => swipe(playerRef.current, expanded ? 'down' : 'up', (_, settle) => { swiped.current = true; expand.current(!expanded, settle); }), [expanded]);
  // On phones the open player keeps Up next in a sheet: drag its handle up to open it, pull it down to close it.
  useEffect(() => { if (!expanded) { setQueueOpen(false); setWallQueue(false); setLyricsOpen(false); setVisualsOpen(false); setVisualsFull(false); } }, [expanded]);
  useEffect(() => swipe(handleRef.current, queueOpen ? 'down' : 'up', (_, settle) => { settle(); setQueueOpen(!queueOpen); }, queueOpen ? sheetRef.current : handleRef.current), [expanded, queueOpen]);
  useEffect(() => queueOpen ? swipe(sheetRef.current, 'down', (_, settle) => { settle(); setQueueOpen(false); }) : undefined, [queueOpen]);
  // The full-screen visualizer, when open, is the top layer: Back closes it first.
  const queueDepth = queueOpen || wallQueue ? 2 : 1;
  const layers = expanded ? queueDepth + Number(visualsFull) : 0;
  useBackLayers(layers, layer => {
    if (layer < layers) setVisualsFull(false);
    if (layer < queueDepth) { setQueueOpen(false); setWallQueue(false); }
    if (layer < 1) expand.current(false);
  });
  // Acknowledge state that changes under the controls, whoever changed it: a new song settles
  // into the deck, the play mark swaps, repeat cycles, and a saved heart lifts once.
  const index = useMemo(() => library?.favorites.findIndex(t => t.id === track?.id) ?? -1, [library?.favorites, track?.id]);
  const saved = index >= 0;
  const observed = useRef({ track: track?.id, status: session?.status, repeat: session?.repeat, saved });
  useLayoutEffect(() => {
    const previous = observed.current; const player = playerRef.current;
    observed.current = { track: track?.id, status: session?.status, repeat: session?.repeat, saved };
    if (!player) return;
    const find = (selector: string) => player.querySelectorAll(selector);
    if (previous.track !== track?.id) {
      songExit.current?.cancel(); songExit.current = null;
      if (previous.track && track) {
        pulse(find('.player-expand-trigger > .artwork'), [{ opacity: .8, transform: 'translateY(6px) scale(.97)' }, { opacity: 1, transform: 'none' }], 460);
        // Keep the caption plate opaque and its lettering/shadow steady. Only the inner text
        // settles, before its first paint, so neither the scenery nor a split shadow flashes through.
        if (skin !== 'fantastic') pulse(find('.player-title-row, .player-identity > p, .compact-title'), [{ transform: 'translateY(2px)' }, { transform: 'none' }], 320);
      }
      // Fantastic: the new title stretches like Reed Richards and snaps back into shape.
      if (previous.track && track && skin === 'fantastic') pulse(find('.player-identity h2, .compact-track-title'), [{ transform: 'none' }, { transform: 'scale(1.16, .9)', offset: .22 }, { transform: 'scale(.95, 1.04)', offset: .48 }, { transform: 'scale(1.02, .99)', offset: .72 }, { transform: 'none' }], 720);
      return;
    }
    if (previous.status !== session?.status && previous.status && ['playing', 'paused'].includes(session?.status || '')) pulse(find('.play-button svg'), [{ opacity: 0, transform: 'scale(.55)' }, { opacity: 1, transform: 'none' }], 240);
    if (previous.repeat !== session?.repeat && previous.repeat) pulse(find('.repeat-control svg'), [{ transform: 'rotate(-180deg) scale(.7)', opacity: .4 }, { transform: 'none', opacity: 1 }], 360);
    if (!previous.saved && saved) pulse(find('.favorite svg'), [{ transform: 'scale(1)' }, { transform: 'scale(1.28)', offset: .35 }, { transform: 'scale(1)' }], 420);
  }, [track?.id, session?.status, session?.repeat, saved]);
  // With no current song there is no timeline, whatever position an idle snapshot still carries.
  const duration = track ? session?.durationMs || track.durationMs || 0 : 0;
  // Nothing waiting on the bot locks the controls: later taps queue in order behind it.
  const controllable = can('control');
  const seekable = controllable && !!track && !track.isStream && duration > 0 && !['recovering', 'unavailable'].includes(session?.status || '');
  const control = (body: Command) => run({ ...body, expectedRevision: snapshot?.revision }, 'control');
  const clock = { session, receivedAt, live };
  // Songs on this device can be pushed aside on the compact deck: left skips, right goes back. A shared
  // Discord session never changes song from a stray swipe, so it keeps buttons only.
  const aside = useRef<(direction: SwipeDirection) => boolean>(() => false);
  aside.current = direction => {
    if (!controllable || !track || direction === 'right' && !session?.hasPrevious) return false;
    void control({ command: direction === 'left' ? 'skip' : 'back' });
    return true;
  };
  useEffect(() => {
    if (expanded || !local) return;
    const identity = playerRef.current?.querySelector<HTMLElement>('.compact-identity') ?? null;
    return swipe(playerRef.current, ['left', 'right'], (direction, settle) => {
      if (!aside.current(direction)) return false;
      // The song leaves the way it was pushed and stays out until the next one arrives.
      if (identity && !prefersReducedMotion()) {
        songExit.current = identity.animate([{ transform: identity.style.transform, opacity: identity.style.opacity || '1' }, { transform: `translateX(${direction === 'left' ? -60 : 60}%)`, opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
        const exit = songExit.current; setTimeout(() => exit.cancel(), 1500);
      }
      settle();
    }, identity);
  }, [expanded, local]);
  const savingFavorite = useSavingFavorite();
  // The heart flips at once; a save goes the way this target needs, captured now.
  const toggleFavorite = () => { if (track) portal.favorite(track, local ? () => saveByLink(portal, track.uri) : () => run({ command: 'favorite', subcommand: 'add', expectedRevision: snapshot?.revision }, 'library')); };
  const active = session?.status === 'playing';
  const blockedTitle = !can('control') ? portal.blockedReason : undefined;
  const permissionReason = !can('control') ? portal.blockedReason : session?.reason;
  const controlDescription = [permissionReason ? reasonId : '', confirming || syncing ? confirmationId : ''].filter(Boolean).join(' ') || undefined;
  // Observation and request settlement are independent. Only accepted live state
  // supplies the icon; the hook alone owns pending changes and their order.
  const pendingObservation = !snapshot ? 'Playback state unavailable. ' : connection !== 'live' ? 'Last known playback. ' : session?.status === 'playing' ? 'Playing. ' : session?.status === 'paused' ? 'Paused. ' : '';
  const sourceUrl = publicUrl(track?.uri);
  // A sleep timer belongs to the Discord session, never this device's playback.
  const sleep = useSleepText(local ? null : session?.sleep);
  const favorite = track && <IconButton className={`favorite ${index >= 0 ? 'active' : ''}`} label={index >= 0 ? 'Remove current song from favorites' : 'Save current song to favorites'} aria-pressed={index >= 0} disabled={!can('library') || !library || savingFavorite} onClick={toggleFavorite}><HeartIcon size={expanded ? 28 : 25} weight={index >= 0 ? 'fill' : 'regular'} /></IconButton>;
  // An autoplay pick names its provenance in place of the source.
  const metadata = track ? <>{track.author}<span className="metadata-dot" aria-hidden="true">·</span><span className="track-source">{track.suggested ? 'Autoplay pick' : track.source}</span></> : 'Add a song to start.';
  // The same size as the favorite button and on the title's other side, so the title stays centered.
  const lyricsToggle = track && <button type="button" className={`player-chip lyrics-toggle ${lyricsOpen ? 'active-control' : ''}`} aria-label={lyricsOpen ? 'Hide lyrics' : 'Show lyrics'} aria-pressed={lyricsOpen} aria-controls={lyricsOpen ? lyricsId : undefined} onClick={() => { setLyricsOpen(!lyricsOpen); setVisualsOpen(false); }}><MicrophoneStageIcon size={16} weight={lyricsOpen ? 'fill' : 'regular'} aria-hidden="true" />Lyrics</button>;
  // The visualizer's switch sits on the cover's corner, on what it changes: the title row keeps its
  // two balanced buttons. Over the visualizer it also offers the full screen.
  const visualsFailed = () => { setVisualsOpen(false); portal.notify('The visualizer isn’t available on this device.', 'error'); };
  const visualsSwitch = track && <div className="sleeve-visuals">{visualsOpen && <IconButton label="Full-screen visualizer" onClick={() => setVisualsFull(true)}><CornersOutIcon size={21} /></IconButton>}
    <IconButton className={`visuals-toggle ${visualsOpen ? 'active-control' : ''}`} label={visualsOpen ? 'Hide visualizer' : 'Show visualizer'} aria-pressed={visualsOpen} onClick={() => setVisualsOpen(!visualsOpen)}><WaveformIcon size={21} weight={visualsOpen ? 'bold' : 'regular'} /><span aria-hidden="true">{visualsOpen ? 'Cover' : 'Visualizer'}</span></IconButton></div>;
  const destination = local ? portal.playingOn || 'This device' : session?.voiceChannel ? `Discord · ${session.voiceChannel.name}` : '';
  const destinationChip = expanded && !!track && !!destination;
  // The compact player says where the music is playing; the open player's chip says it there instead.
  // An autoplay pick keeps its label, so nobody mistakes it for a friend's request.
  const where = local ? portal.playingOn || 'This device' : session?.voiceChannel?.name;
  const compactMetadata = track && where && !track.suggested ? <>{track.author}<span className="metadata-dot" aria-hidden="true">·</span><span className="compact-destination">{local ? <DesktopIcon size={14} aria-hidden="true" /> : <DiscordLogoIcon size={14} weight="fill" aria-hidden="true" />}<span><span className="sr-only">Playing on </span>{where}</span></span></> : metadata;
  const identity = <div className="player-identity" data-glass>{expanded && listeningLayout(skin) && <span className="record-caption">{track ? 'Now playing' : 'Player'}</span>}<div className="player-title-row">{favorite && <span className="title-balance" aria-hidden="true" />}<h2 ref={headingRef} tabIndex={-1} title={track?.title}>{track?.title || 'Nothing playing'}</h2>{favorite}</div><p title={track ? `${track.author} · ${track.source}` : undefined}>{metadata}</p>
    {/* Where the sound comes out, and the shortest way to change it (More › Play on has it too). */}
    {track && <div className="player-chips">{lyricsToggle}{destinationChip && <ActionPopover label={`Playing on ${destination}. Choose where it plays`} className="player-destination" triggerClassName="player-destination-trigger"
      trigger={<>{local ? <DesktopIcon size={16} aria-hidden="true" /> : <DiscordLogoIcon size={16} weight="fill" aria-hidden="true" />}<span><span className="chip-prefix">Playing on </span><span className="chip-prefix-short">On </span>{destination}</span><CaretDownIcon size={14} aria-hidden="true" /></>}>
      {close => <><PlayOnChoices portal={portal} close={close} onMoveHere={() => setConfirmHere(true)} />
        {portal.devices.length > 0 && <button onClick={() => { close(); setRenaming(true); }}><PencilSimpleIcon />Rename this device</button>}</>}</ActionPopover>}</div>}
  </div>;
  const spectrumMode = track && active && live ? 'playing' : 'standby';
  const look = skinLook(skin);
  const spectrum = (className: string, bands: number, ghost?: number, segment?: number, gap?: number) => <Spectrum className={className} seed={track?.id || 'idle'} color={accent} tint={skinTint(skin)} mode={spectrumMode} animate={animate} bands={bands} ghost={ghost} segment={segment} gap={gap} />;
  const timeline = <div className="playback-timeline"><Timeline clock={clock} track={track} duration={duration} seekable={seekable} reset={snapshot?.guild.id}
    onSeek={value => void control({ command: 'seek', options: { timestamp: timestamp(value) } })} /><div className="player-confirmation" id={confirmationId} role="status" aria-live="polite" aria-atomic="true">{confirming ? <><span className="spinner" aria-hidden="true" /><span className="sr-only">{pendingObservation}</span><span>Waiting for confirmation{queued > 0 && ` · ${queued} queued`}</span>{connection !== 'live' && <span className="sr-only">. {portal.blockedReason}</span>}</>
    : syncing ? <><span className="spinner" aria-hidden="true" /><span>Syncing with Discord…</span></> : null}</div></div>;
  const controls = <div className="transport" role="group" aria-label="Playback controls" aria-describedby={controlDescription} aria-busy={confirming}>
    <IconButton label="Shuffle queue" disabled={!controllable || !session?.queue.length} title={blockedTitle} onClick={() => void control({ command: 'shuffle' })}><ShuffleIcon size={24} /></IconButton>
    <BackButton clock={clock} seekable={seekable} disabled={!controllable} title={blockedTitle} onPress={back => void control(back ? { command: 'back' } : { command: 'seek', options: { timestamp: '00:00' } })} />
    <IconButton className={`play-button ${session?.status === 'paused' || session?.status === 'recovering' ? 'settled' : ''}`} label={active ? 'Pause playback' : 'Resume playback'} disabled={!controllable || !track || !['playing', 'paused'].includes(session?.status || '')} title={blockedTitle} aria-describedby={controlDescription}
      onClick={() => void control({ command: active ? 'pause' : 'resume' })}>{active ? <PauseIcon size={31} weight="fill" /> : <PlayIcon size={31} weight="fill" />}</IconButton>
    <IconButton label="Skip current song" disabled={!controllable || !track} title={blockedTitle} onClick={() => void control({ command: 'skip' })}><SkipForwardIcon size={27} weight="fill" /></IconButton>
    <IconButton label={`Repeat: ${session?.repeat || 'off'}. Change repeat mode`} className={`repeat-control ${session?.repeat !== 'off' && session?.repeat ? 'active-control' : ''}`} disabled={!controllable || !track} title={blockedTitle}
      onClick={() => void control({ command: 'loop', options: { mode: session?.repeat === 'off' ? 'track' : session?.repeat === 'track' ? 'queue' : 'off' } })}>{session?.repeat === 'track' ? <RepeatOnceIcon size={25} /> : <RepeatIcon size={25} />}</IconButton>
  </div>;
  // Phones with the player open keep volume and More in the stage's top corner, not under the transport.
  const phone = useSheet();
  const volumeScope = local ? 'Volume on this device' : `Volume for everyone${session?.voiceChannel ? ` in ${session.voiceChannel.name}` : ''}`;
  const volume = <Volume level={session?.volume ?? 100} disabled={!controllable} reset={`${track?.id}:${snapshot?.guild.id}`} scope={volumeScope} onCommit={level => void control({ command: 'volume', options: { level } })} />;
  const extras = <div className="player-extras">
    {volume}
    {/* Phones keep volume behind a button in the open player's top corner, so it never takes a row of its own. */}
    <ActionPopover label="Volume" className="volume-sheet" trigger={(session?.volume ?? 100) === 0 ? <SpeakerXIcon size={23} /> : (session?.volume ?? 100) < 50 ? <SpeakerLowIcon size={23} /> : <SpeakerHighIcon size={23} />} triggerClassName="icon-button">
      {() => <><p className="menu-title">{volumeScope}</p>{volume}</>}
    </ActionPopover>
    <ActionPopover label="More playback controls" trigger={<DotsThreeIcon size={27} weight="bold" />} className="player-more" triggerClassName="icon-button">
      {/* Where it plays leads the menu, unless the open player's destination chip already offers it;
          the playback extras follow, then the destructive pair. */}
      {close => <>{track && <p className="menu-title">Now playing · {track.title}</p>}{!destinationChip && <><PlayOnChoices portal={portal} close={close} onMoveHere={() => setConfirmHere(true)} />
        {portal.devices.length > 0 && <button onClick={() => { close(); setRenaming(true); }}><PencilSimpleIcon />Rename this device</button>}
        <hr className="menu-divider" /></>}
        {expanded && <button disabled={!track} onClick={() => { close(); setVisualsFull(true); }}><CornersOutIcon />Full-screen visualizer</button>}
        {/* Listeners who can skip outright use Skip; voting is for everyone else. */}{!local && !controllable && <button disabled={!can('vote') || pending.includes('voteskip:') || !track} onClick={() => { close(); void run({ command: 'voteskip', expectedRevision: snapshot?.revision }, 'vote'); }}><HandPalmIcon />Vote to skip</button>}
        {!local && track?.suggested && <button disabled={!controllable} onClick={() => { close(); void run({ command: 'radio', subcommand: 'less', expectedTrackId: track.id }, 'control'); }}><ThumbsDownIcon />Less like this</button>}
        {sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer" onClick={close}><ArrowSquareOutIcon />Open original track</a>}
        {/* What follows acts on the whole session, not the song named at the top. */}
        {!local && <p className="menu-section">Session</p>}
        {!local && <><button disabled={!controllable || !track} onClick={() => { close(); void control({ command: 'radio', subcommand: session?.radio ? 'off' : 'on' }); }}><RadioIcon />Turn autoplay {session?.radio ? 'off' : 'on'}</button>
        <button disabled={!controllable || !track && !sleep} onClick={() => { close(); setSleepOpen(true); }}><MoonIcon />{sleep ? `Sleep timer · ${sleep}` : 'Sleep timer'}</button></>}
        {!local && <button disabled={!can('library') || !track} onClick={() => { close(); setSaveSession(true); }}><VinylRecordIcon />Save session as mix</button>}
        {/* The sound filter is set rarely, so it lives here instead of beside the transport. */}
        {!local && !!bootstrap?.filters.length && <><p className="menu-section" id={`${soundId}-label`}>Sound for everyone in voice</p>
          <SoundPresets labelId={`${soundId}-label`} filters={bootstrap.filters} chosen={session?.filter || bootstrap.filters[0]?.id} disabled={!controllable}
            onChoose={preset => { close(); if (preset !== (session?.filter || bootstrap.filters[0]?.id)) void control({ command: 'filter', options: { preset } }); }} /></>}

        <button className="danger-text" disabled={!controllable || !session?.queue.length} onClick={() => { close(); setConfirmClear(true); }}><TrashIcon />Clear upcoming queue</button>
        <button className="danger-text" disabled={!can('control') || !track} onClick={() => { close(); setConfirmStop(true); }}><StopCircleIcon /><span className="menu-device"><span>{local ? 'Stop and clear your queue' : 'Stop and discard session'}</span>{!local && <small>Ends playback for everyone in voice</small>}</span></button>
      </>}
    </ActionPopover>
  </div>;
  const upcoming = session?.queue.length || 0;
  const voting = !!activeBallot(session);
  return <section ref={playerRef} className={`persistent-player ${expanded ? 'expanded' : 'collapsed'} ${queueOpen ? 'queue-open' : ''} ${session?.status || 'idle'}`} aria-label="Music player" data-testid="player" data-tv-region>
    {!expanded && !listeningLayout(skin) && spectrum('player-spectrum', 56, 0)}
    {expanded && <div className="sleeve-content"><button className="mobile-collapse text-button" onClick={() => setExpanded(false)}><CaretDownIcon size={22} />Close player</button>{phone && <div className="sleeve-corner">{extras}</div>}
      <div className="sleeve-main">{lyricsOpen ? <div className="sleeve-artwork showing-lyrics"><LyricsView id={lyricsId} clock={clock} guildId={snapshot?.guild.id} track={track} local={local} /></div>
        : <div className="sleeve-artwork" onPointerMove={look?.tilt} onPointerLeave={look?.untilt}>{visualsOpen && visuals ? <visuals.SleeveVisualizer clock={clock} palette={palette} skin={skin} guildId={snapshot?.guild.id ?? null} local={local} animate={animate} onFail={visualsFailed} onFull={() => setVisualsFull(true)} /> : <Artwork track={track} large />}{!listeningLayout(skin) && spectrum('sleeve-spectrum', 40)}{look && <look.Sleeve track={track?.id || 'idle'} />}{visualsSwitch}</div>}{identity}<div className="player-context" data-glass>{permissionReason && <p className="player-permission" id={reasonId}><WarningCircleIcon size={18} aria-hidden="true" /><span>{permissionReason}</span></p>}{connection === 'live' && session?.status === 'recovering' && <p className="player-state warm-text" role="status">Recovering your place. Playback controls will return when it’s ready.</p>}{sleep && <p className="player-state sleep-state"><MoonIcon size={16} aria-hidden="true" /><span>Sleep timer · {sleep}</span></p>}{connection !== 'live' && session?.status === 'paused' && <p className="player-state warm-text">Last known: paused</p>}</div></div>
      {skin === 'wall' && <QueueFilmstrip voting={voting} tracks={session?.queue ?? []} onOpen={() => setWallQueue(true)} />}
      <div ref={sheetRef} id={queueId} className="sleeve-queue" data-glass>{queueOpen && <div className="queue-sheet-now"><span className="sheet-grabber" aria-hidden="true" /><Artwork track={track} /><span className="sheet-now-text"><strong>{track?.title || 'Nothing playing'}</strong><span>{track?.author}</span></span></div>}{queue}</div>
    </div>}
    <div className="player-footer" data-glass>{!expanded && skin === 'broadcast' && <span className="desk-status">{statusLabel(snapshot)}</span>}{!expanded && <CompactProgress clock={clock} track={track} duration={duration} />}{!expanded && <div className="compact-identity"><button ref={identityTriggerRef} type="button" className="player-expand-trigger" aria-label={track ? `Open player for ${track.title}` : 'Open player details'} aria-expanded={false} onClick={() => { openedFromIdentity.current = true; setExpanded(true); }}><Artwork track={track} /><span className="compact-title"><span className="compact-track-title" title={track?.title}>{track?.title || 'Nothing playing'}</span><span className="compact-track-meta" title={track ? `${track.author} · ${where ? `playing on ${local ? where : `Discord · ${where}`}` : track.source}` : undefined}>{compactMetadata}</span></span></button><span className="compact-favorite">{favorite}</span></div>}
      {!expanded && skin === 'broadcast' && track?.requestedBy && <span className="desk-requester" title={track.requestedBy.displayName}>Added by {track.requestedBy.displayName}</span>}
      <div className="playback-cluster">{controls}{timeline}</div>
      {!(expanded && phone) && extras}
      {expanded && <button ref={handleRef} type="button" className="up-next-handle" aria-expanded={queueOpen} aria-controls={queueId} onClick={() => setQueueOpen(!queueOpen)}><span className="sheet-grabber" aria-hidden="true" />{queueOpen ? <CaretDownIcon size={16} aria-hidden="true" /> : <CaretUpIcon size={16} aria-hidden="true" />}<span>{queueOpen ? 'Hide queue' : voting ? 'Vote on the next song' : 'Up next'}</span>{!queueOpen && upcoming > 0 && <span className="count">{upcoming} {upcoming === 1 ? 'song' : 'songs'}</span>}</button>}
      {!expanded && permissionReason && <span className="sr-only" id={reasonId}>{permissionReason}</span>}
      <button ref={expandTriggerRef} className="expand-button" aria-expanded={expanded} aria-label={expanded ? 'Close player' : 'Open player'} title={expanded ? 'Close player' : 'Open player'} onClick={() => { openedFromIdentity.current = false; setExpanded(!expanded); }}>{expanded ? <CaretDownIcon size={29} /> : <CaretUpIcon size={29} />}<span>{expanded ? 'Close player' : 'Open player'}</span></button>
    </div>
    {expanded && wallQueue && skin === 'wall' && <Dialog title="Up next" onClose={() => setWallQueue(false)}><Queue portal={portal} compact onAdd={() => { setWallQueue(false); onAdd(); }} /></Dialog>}
    {visualsFull && visuals && <visuals.FullscreenVisualizer clock={clock} palette={palette} skin={skin} guildId={snapshot?.guild.id ?? null} local={local} onClose={() => setVisualsFull(false)} fallback={spectrum('visualizer-fallback', 48, undefined, 6, 4)} />}
    {confirmStop && (local ? <Confirm title="Stop and clear your queue?" detail="Stops the current song and clears your queue on all your devices. The Discord session, your favorites and shared mixes aren’t affected." action="Stop" onClose={() => setConfirmStop(false)} onConfirm={() => { setConfirmStop(false); void run({ command: 'stop' }, 'control'); }} />
      : <StopDialog portal={portal} onClose={() => setConfirmStop(false)} />)}
    {sleepOpen && !local && <SleepDialog portal={portal} onClose={() => setSleepOpen(false)} />}
    {saveSession && <SaveSessionDialog portal={portal} onClose={() => setSaveSession(false)} />}
    {confirmHere && <MoveHereDialog portal={portal} onClose={() => setConfirmHere(false)} />}
    {renaming && <RenameDevice portal={portal} onClose={() => setRenaming(false)} />}
    {portal.legacySongs > 0 && <Dialog title="Add this device’s songs to your player?" onClose={() => void portal.answerLegacy(false)} className="confirm-dialog">
      <p>This device kept {portal.legacySongs === 1 ? 'a song' : `${portal.legacySongs} songs`} from before your player followed you to all your devices. Add {portal.legacySongs === 1 ? 'it' : 'them'} to your player, or leave {portal.legacySongs === 1 ? 'it' : 'them'} out. Either way, this device stops keeping its own copy.</p>
      <div className="form-actions"><button type="button" className="button secondary" onClick={() => void portal.answerLegacy(false)}>Leave out</button>
        <button type="button" className="button primary" onClick={() => void portal.answerLegacy(true)}>Add to my player</button></div>
    </Dialog>}
    {confirmClear && <Confirm title="Clear the upcoming queue?" detail={`Removes ${session?.queue.length || 0} queued songs. The current song keeps its position and playback state${local ? '' : ' in Discord'}.`} action="Clear queue" onClose={() => setConfirmClear(false)} onConfirm={() => { setConfirmClear(false); void control({ command: 'clear' }); }} />}
  </section>;
}

// Where the player plays: the listener's devices, then Discord. Shared by the player's menu and the
// TV's now-playing screen; `onMoveHere` asks before taking the Discord session to this device.
export function PlayOnChoices({ portal, close, onMoveHere }: { portal: Portal; close: () => void; onMoveHere: () => void }) {
  const { pending } = portal;
  const local = portal.target === 'local';
  const discord = portal.discord;
  const track = portal.snapshot?.session.current;
  const discordActive = !!(discord?.current || discord?.queue.length);
  const room = discord?.voiceChannel?.name || discord?.viewerVoice?.name;
  const discordLabel = !local ? `Discord${room ? ` · ${room}` : ''}`
    : discordActive ? `Join the session in ${discord?.voiceChannel?.name || 'Discord'}`
    : discord?.viewerVoice ? `${track ? 'Move to' : 'Discord ·'} ${discord.viewerVoice.name}` : 'Discord · join a voice channel first';
  return <><p className="menu-section">Play on</p>
    {portal.devices.map(device => {
      // With nothing playing anywhere, the player waits on this device.
      const chosen = local && (device.active || device.self && !portal.devices.some(other => other.active));
      const Icon = device.kind === 'android' ? DeviceMobileIcon : device.kind === 'tv' ? TelevisionSimpleIcon : DesktopIcon;
      const note = [device.self ? device.name : '', device.note].filter(Boolean).join(' · ');
      const choose = () => {
        close();
        if (device.self && !local) { if (discord?.current) onMoveHere(); else void portal.moveHere(false); }
        else if (!device.active) void portal.playOn(device.deviceId);
      };
      return <button key={device.deviceId} aria-pressed={chosen} disabled={!!pending.length || !device.self && !device.playable} onClick={choose}><Icon />
        <span className="menu-device"><span>{device.self ? 'This device' : device.name}</span>{note && <small>{note}</small>}</span>{chosen && <CheckIcon className="menu-check" weight="bold" />}</button>;
    })}
    <button aria-pressed={!local} disabled={!!pending.length || local && !discordActive && !discord?.viewerVoice} onClick={() => { close(); if (local) void portal.moveToDiscord(); }}><DiscordLogoIcon />{discordLabel}{!local && <CheckIcon className="menu-check" weight="bold" />}</button>
  </>;
}
export function MoveHereDialog({ portal, onClose }: { portal: Portal; onClose: () => void }) {
  const { can, pending, discord, bootstrap } = portal;
  const others = discord?.listeners.filter(listener => listener.id !== bootstrap?.viewer.id).length || 0;
  return <Dialog title="Move playback to this device?" onClose={onClose} className="confirm-dialog">
    <p>{others ? `${others} other ${others === 1 ? 'person is' : 'people are'} listening in ${discord?.voiceChannel?.name || 'Discord'}. ` : ''}Move here stops the music in Discord and picks it up on this device at the same spot. Listen here too keeps Discord playing.</p>
    {!can('control') && <p className="permission-note">{portal.blockedReason} You can still listen here too.</p>}
    <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="button secondary" onClick={() => { onClose(); void portal.moveHere(false); }}>Listen here too</button>
      <button type="button" className="button primary" disabled={!can('control') || !!pending.length} onClick={() => void portal.moveHere(true).then(ok => { if (ok) onClose(); })}>Move here</button></div>
  </Dialog>;
}
// The volume slider: it moves at once and sends the level when let go. On a TV remote it steps by five.
export function Volume({ level, disabled, reset, scope, onCommit }: { level: number; disabled: boolean; reset?: string; scope?: string; onCommit: (level: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => { setDraft(null); }, [reset]);
  const commit = () => { if (draft !== null) { onCommit(draft); setDraft(null); } };
  const value = draft ?? level;
  return <div className={`volume-control ${draft !== null ? 'adjusting' : ''}`}><SpeakerHighIcon size={23} /><input className="range" aria-label="Volume" title={scope} aria-description={scope} type="range" min="0" max="100" value={value} disabled={disabled} data-tv-step={5}
    style={{ '--range-progress': `${value}%` } as React.CSSProperties} aria-valuetext={`${value} percent`}
    onChange={event => setDraft(Number(event.target.value))}
    onPointerUp={commit}
    onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) commit(); }}
    onBlur={commit} /><span className="volume-readout" aria-hidden="true">{value}%</span></div>;
}

// The name this device goes by in the listener's device list.
function RenameDevice({ portal, onClose }: { portal: Portal; onClose: () => void }) {
  const current = portal.devices.find(device => device.self)?.name ?? '';
  const [name, setName] = useState(current);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const valid = !!name.trim() && name.trim().length <= 40;
  return <Dialog title="Rename this device" onClose={onClose} className="confirm-dialog session-mix-dialog" initialFocusRef={input}>
    <form onSubmit={event => { event.preventDefault(); if (!valid) return; setSaving(true); void portal.renameDevice(name).then(ok => { setSaving(false); if (ok) onClose(); }); }}>
      <label className="session-mix-field">Device name<input ref={input} value={name} dir="auto" maxLength={40} placeholder="Kitchen speaker" autoComplete="off" onChange={event => setName(event.target.value)} />
        <span className="field-hint">Your other devices show this name when you choose where to play.</span></label>
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        <button type="submit" className="button primary" disabled={!valid || saving}>{saving ? 'Saving…' : 'Save'}</button></div>
    </form>
  </Dialog>;
}
export function Timeline({ clock, track, duration, seekable, reset, onSeek }: { clock: Clock; track: Track | null; duration: number; seekable: boolean; reset?: string; onSeek: (value: number) => void }) {
  const position = usePosition(clock);
  const [scrub, setScrub] = useState<number | null>(null);
  useEffect(() => { setScrub(null); }, [track?.id, reset]);
  const seek = () => { if (scrub === null) return; const value = scrub; setScrub(null); if (seekable) onSeek(value); };
  return <div className={`timeline ${track?.isStream ? 'is-live' : ''}`}>
    <span>{track?.isStream ? 'LIVE' : time(scrub ?? position)}</span>
    <input className="range seek-range" aria-label="Playback position" type="range" min={0} max={duration || 1} step={1000} data-tv-step={10_000} value={scrub ?? Math.min(position, duration || 1)} disabled={!seekable}
      aria-valuetext={track?.isStream ? 'Live stream' : `${time(scrub ?? position)} of ${time(duration)}`}
      style={{ '--range-progress': `${Math.min(100, ((scrub ?? position) / (duration || 1)) * 100)}%` } as React.CSSProperties}
      onChange={event => setScrub(Number(event.target.value))} onPointerUp={seek} onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) seek(); }} onBlur={seek} />
    <span>{track?.isStream ? 'Streaming' : time(duration)}</span>
  </div>;
}
// Synced lyrics follow the shared clock; only a change of sung line re-renders the panel.
function LyricsView({ id, clock, guildId, track, local }: { id: string; clock: Clock; guildId?: string; track: Track | null; local: boolean }) {
  const [state, retry] = useLyrics(guildId, track, local);
  const position = usePosition(clock);
  const lyrics = state.status === 'found' ? state.lyrics : null;
  return <LyricsPanel id={id} state={state} active={activeLine(lyrics, position)} onRetry={retry} />;
}
// Early in a song Back goes to the previous one; later, or with nothing earlier, it restarts this one.
export function BackButton({ clock, seekable, disabled, title, onPress }: { clock: Clock; seekable: boolean; disabled: boolean; title?: string; onPress: (back: boolean) => void }) {
  const position = usePosition(clock);
  const back = !!clock.session?.hasPrevious && (position <= RESTART_AFTER_MS || !seekable);
  return <IconButton label={back ? 'Previous song' : 'Restart current song'} disabled={back ? disabled : !seekable} title={title} onClick={() => onPress(back)}><SkipBackIcon size={27} weight="fill" /></IconButton>;
}
// The compact deck's passive progress hairline; it glides between ticks on the compositor.
function CompactProgress({ clock, track, duration }: { clock: Clock; track: Track | null; duration: number }) {
  const position = usePosition(clock);
  return <span className="compact-progress" aria-hidden="true" style={{ '--progress-scale': track && !track.isStream && duration ? Math.min(1, position / duration) : 0 } as React.CSSProperties} />;
}

// One preset is always on, so the choices are a radio group: one tab stop, arrows move between presets and
// Space or Enter picks one. A TV remote reaches every preset with its own arrows instead. The tab stop lives
// here, so it starts on the chosen preset each time the menu opens.
function SoundPresets({ labelId, filters, chosen, disabled, onChoose }: { labelId: string; filters: { id: string; label: string; description?: string }[]; chosen?: string; disabled: boolean; onChoose: (preset: string) => void }) {
  const [focused, setFocused] = useState<string | null>(null);
  const tv = 'tv' in document.documentElement.dataset;
  return <div role="radiogroup" aria-labelledby={labelId} onKeyDown={event => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step || tv) return;
    const radios = Array.from(event.currentTarget.querySelectorAll('[role="radio"]')) as HTMLElement[];
    const next = radios[(radios.indexOf(document.activeElement as HTMLElement) + step + radios.length) % radios.length]; if (!next) return;
    // The tab stop moves with focus, so Tab leaves the group from the focused preset.
    event.preventDefault(); setFocused(next.dataset.preset ?? null); next.focus();
  }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(null); }}>
    {filters.map(filter => <button key={filter.id} data-preset={filter.id} role="radio" aria-checked={chosen === filter.id} tabIndex={tv || (focused ?? chosen) === filter.id ? 0 : -1} disabled={disabled} onClick={() => onChoose(filter.id)}>
      <span className={`sound-radio ${chosen === filter.id ? 'chosen' : ''}`} aria-hidden="true" /><span className="menu-device"><span>{filter.label}</span>{filter.description && <small>{filter.description}</small>}</span></button>)}
  </div>;
}
