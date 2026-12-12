import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowClockwiseIcon, ArrowRightIcon, CaretDownIcon, CaretLeftIcon, DiscordLogoIcon, GearSixIcon, HeartIcon, HouseIcon, MagnifyingGlassIcon, MusicNotesIcon, PlusIcon, SignOutIcon, DevicesIcon, UsersIcon, WarningCircleIcon, WaveformIcon, WifiSlashIcon, XIcon } from './icons';
import type { Bootstrap, GuildSnapshot, Surface } from './types';
import { usePortal } from './usePortal';
import { useListening } from './playback';
import { publicUrl } from './api';
import { useArtPalette, type Palette } from './art';
import { Spectrum } from './components/Spectrum';
import { RoomLight } from './components/RoomLight';
import { FpsMeter, SceneCanvas, fpsChosen, glSceneChosen } from './components/SceneCanvas';
import { statusLabel } from './format';
import { ActionPopover, Avatar, Empty, ErrorState, FallbackCover, IconButton, Loading } from './components/ui';
import { Player } from './components/Player';
import { Queue } from './components/Queue';
import { Search, SearchDraft, setSearchDraft } from './components/Search';
import { LibraryView } from './components/Library';
import { Home } from './components/Home';
import type { AmbientMode, InstallPrompt } from './components/Settings';
import { ServerView, SettingsView, usePrefetchViews } from './views';
import { Recovery } from './components/Recovery';
import { ShareDialog } from './components/Share';
import { holdForSignIn, initialShare } from './share';
import { holdLinkForSignIn, initialLink } from './link';
import { CodeSignIn, LinkDialog } from './components/Link';
import { nativeForm, nativePlayer } from './native';
import { closeTopLayer, focusView, startTvMode, stopEditing, tvChoice, tvFlag } from './tv';
import { TvHome } from './components/TvHome';
import { transition } from './motion';
import { longPress } from './longPress';
import { applyPerformance, applySkin, initialPerformance, initialSkin, loadLook, listeningLayout, skinLook, type Skin } from './skin';
import { useEvent } from './stable';

function initialAmbient(): AmbientMode {
  try { const value = localStorage.getItem('vybertron.ambient'); return value === 'off' || value === 'subtle' || value === 'on' ? value : 'on'; } catch { return 'on'; }
}
// Phones keep Search in the thumb's reach and reach Server through the account menu; desktop
// searches from the top bar. Settings is personal, so it opens from the account, not the nav.
const surfaces: { id: Surface; label: string; icon: typeof MusicNotesIcon; only?: 'phone' | 'desktop' }[] = [
  { id: 'home', label: 'Home', icon: HouseIcon }, { id: 'search', label: 'Search', icon: MagnifyingGlassIcon, only: 'phone' }, { id: 'session', label: 'Queue', icon: MusicNotesIcon }, { id: 'music', label: 'My Music', icon: HeartIcon }, { id: 'server', label: 'Server', icon: UsersIcon, only: 'desktop' },
];
const phoneLayout = () => matchMedia('(max-width: 1023px)').matches;

export function App() {
  const portal = useListening(usePortal());
  const [surface, setSurface] = useState<Surface>('home');
  const [queueMine, setQueueMine] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [ambient, changeAmbient] = useState<AmbientMode>(initialAmbient);
  const [skin, changeSkin] = useState<Skin>(initialSkin);
  const [performance, changePerformance] = useState(initialPerformance);
  const [glScene, setGlScene] = useState(glSceneChosen);
  const [fps] = useState(fpsChosen);
  const [hidden, setHidden] = useState(document.hidden);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [installPrompt, setInstallPrompt] = useState<InstallPrompt | null>(null);
  const [update, setUpdate] = useState<ServiceWorker | null>(null);
  const [shared, setShared] = useState(initialShare);
  // A code from /link to approve for another screen, and signing this screen in with a code (ADR-0019).
  const [linkRequest, setLinkRequest] = useState(initialLink);
  const [codeSignIn, setCodeSignIn] = useState(tvFlag);
  // In the app on a TV (or with ?tv=1), signing in leads with a code; Discord stays a step away. The
  // portal then works with a remote: arrow keys move focus, and now playing is the first screen.
  const [tv, setTv] = useState(tvFlag);
  useEffect(() => {
    let active = true;
    void nativeForm().then(form => { if (active && form === 'tv' && tvChoice() !== false) { setTv(true); setCodeSignIn(true); } });
    return () => { active = false; };
  }, []);
  useEffect(() => tv ? startTvMode() : undefined, [tv]);
  // On a TV: whether now playing shows, and the views visited since leaving it, for Back.
  const [tvHome, setTvHome] = useState(true);
  const tvViews = useRef<Surface[]>([]);
  const navigationState = useRef({ surface, expanded });
  // Server and Settings open from the account menu on a phone; their Back returns to the last main page.
  const lastPrimary = useRef<Surface>('home');
  if (surface !== 'server' && surface !== 'settings') lastPrimary.current = surface;
  const { bootstrap, snapshot, connection, auth } = portal;
  const tvHomeShown = tv && tvHome && auth === 'ready' && !!bootstrap?.guilds.length;
  usePrefetchViews(auth === 'ready');
  useEffect(() => {
    const change = () => setHidden(document.hidden); const media = matchMedia('(prefers-reduced-motion: reduce)'); const motionChange = () => setReduced(media.matches);
    document.addEventListener('visibilitychange', change); media.addEventListener('change', motionChange);
    const install = (event: Event) => { event.preventDefault(); setInstallPrompt(event as InstallPrompt); };
    const installed = () => { setInstallPrompt(null); portal.notify('Vybatron is ready on your home screen.', 'success'); };
    window.addEventListener('beforeinstallprompt', install); window.addEventListener('appinstalled', installed);
    return () => { document.removeEventListener('visibilitychange', change); media.removeEventListener('change', motionChange); window.removeEventListener('beforeinstallprompt', install); window.removeEventListener('appinstalled', installed); };
  }, [portal.notify]);
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let active = true;
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(registration => {
      if (!active) return;
      if (registration.waiting) setUpdate(registration.waiting);
      registration.addEventListener('updatefound', () => { const worker = registration.installing; worker?.addEventListener('statechange', () => { if (active && worker.state === 'installed' && navigator.serviceWorker.controller) setUpdate(worker); }); });
    }).catch(() => { /* Live portal remains usable if installation is unavailable. */ });
    return () => { active = false; };
  }, []);
  useEffect(() => longPress(), []);
  useEffect(() => {
    if (auth !== 'ready') { setExpanded(false); setSearchOpen(false); setSearchDraft(''); }
  }, [auth]);
  useEffect(() => {
    const previous = navigationState.current;
    navigationState.current = { surface, expanded };
    // Opening Search puts the cursor in its field; other pages start reading from the top. On a TV,
    // where the page itself shows no focus, the ring goes to the navigation's current page instead.
    if (previous.surface === surface) return;
    const field = surface === 'search' && document.querySelector<HTMLInputElement>('.search-page input[type="search"]');
    const main = document.getElementById('main-content');
    // A new page starts at its title, not wherever the last one was scrolled to.
    if (!tv) window.scrollTo({ top: 0 });
    if (field) field.focus({ preventScroll: true }); else if (tv && main) focusView(main); else main?.focus({ preventScroll: true });
  }, [surface, expanded, tv]);
  // Confirmations clear themselves; errors stay until dismissed.
  const dismissNotice = useRef(portal.dismissNotice); dismissNotice.current = portal.dismissNotice;
  useEffect(() => {
    if (!portal.notice || portal.notice.kind === 'error') return;
    const timer = setTimeout(() => dismissNotice.current(), 4500);
    return () => clearTimeout(timer);
  }, [portal.notice]);
  // Look and lighting changes crossfade the whole page instead of repainting it in one frame.
  const setAmbient = useEvent((value: AmbientMode) => transition('theme', () => { changeAmbient(value); try { localStorage.setItem('vybertron.ambient', value); } catch { /* Optional, non-sensitive preference. */ } }));
  // A look's chunk loads before it applies, so the switch stays one atomic crossfade. The
  // latest choice wins if an earlier one is still loading. The browser won't refetch a script
  // chunk that failed, so a failed look asks for a reload; the current look stays meanwhile.
  const skinChoice = useRef(0);
  const setSkin = useEvent((value: Skin) => {
    const choice = ++skinChoice.current;
    loadLook(value).then(() => {
      if (choice === skinChoice.current) transition('theme', () => { applySkin(value); changeSkin(value); });
    }, () => { if (choice === skinChoice.current) portal.notify('That look couldn’t load. Check your connection, then reload the page and try again.', 'error'); });
  });
  const setPerformance = useEvent((value: boolean) => transition('theme', () => { applyPerformance(value); changePerformance(value); }));
  const order = (value: Surface) => value === 'settings' ? surfaces.length : surfaces.findIndex(item => item.id === value);
  // Leaving the sleeve folds the cover back into the deck; otherwise the view slides along the nav.
  // Handlers handed to memoized views keep one identity and act on the latest state.
  const navigate = useEvent((value: Surface, back = false, mine: boolean = false) => {
    if (value === 'session') setQueueMine(mine);
    if (tvHomeShown) { tvViews.current = []; setTvHome(false); setSurface(value); return; }
    if (value === surface && !expanded) return;
    if (tv && !back) tvViews.current.push(surface);
    transition(expanded ? 'collapse' : 'view', () => { setSurface(value); setExpanded(false); }, order(value) < order(surface) ? 'back' : 'forward');
  });
  // A swipe hands over `settle` so the transition starts from wherever the finger left the player.
  // On a TV, opening the player goes to now playing.
  const showTvHome = useEvent(() => { tvViews.current = []; setTvHome(true); });
  const toggleExpanded = useEvent((value: boolean, settle?: () => void) => { if (tv && value) { settle?.(); setExpanded(false); showTvHome(); return; } if (value === expanded) { settle?.(); return; } transition(value ? 'expand' : 'collapse', () => { settle?.(); setExpanded(value); }); });
  const openPlayer = useEvent(() => toggleExpanded(true));
  const openQueue = useEvent((mine: boolean) => navigate('session', false, mine));
  // Search opens as a page on a phone and as a dialog on desktop, and keeps that form if the window
  // is resized. With the Search page already showing, the top-bar search goes to its field.
  const openSearch = useEvent(() => {
    if (surface === 'search' && !expanded) document.querySelector<HTMLInputElement>('.search-page input[type="search"]')?.focus();
    else if (phoneLayout()) navigate('search'); else setSearchOpen(true);
  });
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const browse = useEvent(() => { tvViews.current = []; setTvHome(false); });
  // Leaving now playing lands on the page's selected tab.
  const wasTvHome = useRef(tvHomeShown);
  useEffect(() => {
    if (wasTvHome.current && !tvHomeShown) document.querySelector<HTMLElement>('.navigation [aria-current="page"]')?.focus({ preventScroll: true });
    wasTvHome.current = tvHomeShown;
  }, [tvHomeShown]);
  // Back in the app (ADR-0019): the page stops editing, closes its top menu or dialog, and on a TV
  // goes back a view and then to now playing. At now playing, or with nothing of its own to close
  // outside a TV, the app does its own Back.
  const back = useEvent((): boolean => {
    if (stopEditing() || closeTopLayer()) return true;
    if (!tv || auth !== 'ready' || !bootstrap?.guilds.length || tvHomeShown) return false;
    const previous = tvViews.current.pop();
    if (previous && previous !== surface) navigate(previous, true); else showTvHome();
    return true;
  });
  useEffect(() => nativePlayer()?.onBack(back), [back]);
  const chooseGuild = useEvent((id: string) => { portal.selectGuild(id); setExpanded(false); });
  // Search stays open-able for drafts and browsing; a real permission block (not a stale read) demotes the call to action.
  const addBlocked = connection === 'live' && !!snapshot && !snapshot.session.canAdd;
  const install = useEvent(() => { if (installPrompt) void installPrompt.prompt().then(() => installPrompt.userChoice).then(() => setInstallPrompt(null)).catch(() => portal.notify('Use your browser’s Install app option to try again.')); });
  // Ambient motion: off by choice, reduced motion, a hidden tab, or performance mode stills it.
  const still = ambient === 'off' || reduced || hidden || performance || tvHomeShown;
  const motion = !still && connection === 'live' && snapshot?.session.status === 'playing';
  const artwork = publicUrl(snapshot?.session.current?.artworkUrl);
  const palette = useArtPalette(artwork);
  // Commit inherited tokens once. The large scenery dissolves between fixed palettes in RoomLight;
  // controls retain their native color transitions without repeatedly restyling the whole page.
  useEffect(() => {
    palette.glow.forEach((color, index) => document.documentElement.style.setProperty(`--glow-${index + 1}`, color));
    document.documentElement.style.setProperty('--cover-accent', palette.accent);
    document.documentElement.style.setProperty('--cover-ground', palette.ground);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--ground').trim());
  }, [palette, skin]);
  const sceneFailed = useCallback(() => setGlScene(false), []);
  const scene = (moving: boolean) => !listeningLayout(skin) && <AmbientScene gl={glScene} immersive={expanded} moving={moving} ambient={ambient} palette={palette} hidden={hidden} reduced={reduced} artwork={artwork} skin={skin} onFail={sceneFailed} />;
  const background = <>{scene(motion)}{fps && <FpsMeter />}</>;
  // Sign-in has no session to wait for; the horizon idles there whenever ambient motion is allowed.
  const welcome = <>{scene(!still)}{fps && <FpsMeter />}</>;
  if (auth === 'loading') return <div className="auth-page">{welcome}<Brand /><Loading label="Finding your listening space…" /></div>;
  if (auth === 'signed-out' || auth === 'error') {
    const invitation = shared?.link ? 'Sign in with Discord to add the link you shared.' : linkRequest ? 'Sign in with Discord to approve the code shown on your other screen.' : 'Sign in with Discord to pick songs and control the music in your server.';
    return <div className="auth-page">{welcome}<Brand /><main className="sign-in"><h1 className="sr-only">Sign in to Vybatron</h1>
      {codeSignIn && auth === 'signed-out' ? <CodeSignIn tv={tv} onSignedIn={() => { setCodeSignIn(tv); void portal.loadBootstrap(); }} onCancel={() => setCodeSignIn(false)} /> : <>
        <div className="signin-sleeve"><FallbackCover /></div><Spectrum className="signin-spectrum" seed="vybertron" color={palette.accent} mode="playing" animate={!still} bands={36} /><p>{invitation}</p>
        {auth === 'error' ? <ErrorState message={portal.authError} retry={() => void portal.loadBootstrap()} /> : <>
          <a className="button primary discord-signin" href="/auth/discord" onClick={() => { holdForSignIn(shared); holdLinkForSignIn(linkRequest); }}><DiscordLogoIcon size={25} weight="fill" />Continue with Discord<ArrowRightIcon size={20} /></a>
          <button type="button" className="text-button signin-code" onClick={() => setCodeSignIn(true)}><DevicesIcon size={21} />Sign in using another device</button></>}
        <span className="signin-footnote">Plays in your Discord voice channel, or right here when you’re not in one.</span></>}
    </main></div>;
  }
  const noGuilds = !bootstrap!.guilds.length;
  const inviteUrl = bootstrap!.inviteUrl;
  const heading = surface === 'home' ? 'Home' : surface === 'search' ? 'Search' : surface === 'session' ? portal.target === 'local' ? 'Your Queue' : 'Shared Queue' : surface === 'music' ? 'My Music' : surface === 'settings' ? 'Settings' : 'Your Server';
  const room = snapshot?.session.voiceChannel; const listening = room ? snapshot?.session.listeners.length || 0 : 0;
  // Voice room and listeners live once, in the server header; tabs name each page's sections.
  const place = portal.target === 'local' ? portal.playingOn ? `On ${portal.playingOn}` : 'On this device' : room ? room.name : snapshot?.savedSession.voiceChannel ? `Saved in ${snapshot.savedSession.voiceChannel.name}` : snapshot?.session.viewerVoice?.name || 'Join a voice channel';
  return <div data-surface={surface} className={`app-shell ${expanded ? 'player-open' : ''} ${motion ? 'motion-live' : ''} ${connection !== 'live' ? 'has-connection-notice' : ''} ${tvHomeShown ? 'tv-home-open' : ''}`}>{background}{!tvHomeShown && <a href="#main-content" className="skip-link" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>}
    <Sidebar inert={tvHomeShown} bootstrap={bootstrap!} guildId={portal.guildId} iconUrl={snapshot?.guild.iconUrl || bootstrap!.guilds.find(g => g.id === portal.guildId)?.iconUrl} status={snapshot?.session.status || 'idle'}
      statusText={`${statusLabel(snapshot)} · ${place}`} listening={listening} listeners={snapshot?.session.voiceChannel ? snapshot.session.listeners : null} surface={surface}
      accountNote={bootstrap!.viewer.maintainer ? 'Maintainer' : portal.target === 'local' ? 'Listening here' : snapshot?.session.canAdd ? 'In voice' : 'Signed in'}
      navigate={navigate} chooseGuild={chooseGuild} logout={portal.logout} />
    <div className="portal-main" inert={tvHomeShown}><header className={`topbar ${expanded ? 'sleeve-topbar' : ''}`} data-tv-region><div className="page-title"><h1 hidden={expanded}>{heading}</h1>{expanded && <button type="button" className="text-button sleeve-back" tabIndex={-1} aria-hidden="true" onClick={() => toggleExpanded(false)}><CaretDownIcon size={20} />Close player</button>}</div><div className="topbar-actions">{/* One control opens search: the field shows what you'd type and carries the Add music label. */}<button type="button" className={`header-search ${addBlocked ? 'blocked' : ''}`} aria-label="Add music" title={addBlocked ? portal.blockedReason : undefined} disabled={noGuilds} onClick={openSearch}><MagnifyingGlassIcon size={21} /><span><SearchDraft placeholder="Search songs, artists, or paste a link..." quiet={surface === 'server' || surface === 'settings'} /></span><span className="header-search-add" aria-hidden="true"><PlusIcon size={18} weight="bold" />Add music</span></button></div></header>
      {!noGuilds && connection !== 'live' && <div className={`connection-banner ${connection === 'offline' ? 'offline' : ''}`} role="status">{connection === 'offline' ? <WifiSlashIcon size={21} /> : <span className="spinner" />}<div><strong>{connection === 'offline' ? 'Live updates paused' : 'Getting fresh state'}</strong><span>{connection === 'offline' ? portal.connectionError || 'Reconnect before making changes. Discord playback continues.' : 'Controls return once the current session is verified.'}</span></div>{connection === 'offline' && <button className="text-button" onClick={portal.reconnect}><ArrowClockwiseIcon size={18} />Reconnect</button>}</div>}
      <main id="main-content" tabIndex={-1} className={expanded ? 'main-surface expanded-main' : 'main-surface page-content'}>{expanded && <h1 className="sr-only">Now playing</h1>}<div className="surface-stage" hidden={expanded} data-tv-region="content"><Held held={expanded}>{noGuilds ? <Empty title="No listening spaces available" description={inviteUrl ? 'Vybatron isn’t in any of your servers yet. Add it to a server you manage, then refresh.' : 'Sign in with an account that belongs to a server where Vybatron is installed. Vybatron is private, so ask its owner to add it to yours.'} action={<div className="empty-actions">{inviteUrl && <a className="button primary" href={inviteUrl} target="_blank" rel="noopener noreferrer"><DiscordLogoIcon size={18} weight="fill" />Add to a server</a>}<button className="button secondary" onClick={() => void portal.loadBootstrap()}><ArrowClockwiseIcon size={18} />Refresh access</button></div>} /> : !snapshot ? connection === 'offline' ? <ErrorState message={portal.connectionError} retry={portal.reconnect} /> : <Loading /> : <>
        {surface === 'session' && <><Recovery portal={portal} />{snapshot.session.reason && <div className="permission-note"><WarningCircleIcon size={20} /><span>{snapshot.session.reason}</span></div>}<Queue portal={portal} initialMine={queueMine} onAdd={openSearch} onOpenPlayer={openPlayer} /></>}
        {/* The sleeve hides the selected page without rebuilding its shelves when it closes, and
            neither it nor a page in the background re-renders until it shows again. */}
        <Held held={surface !== 'home'}><Home portal={portal} active={surface === 'home'} openQueue={openQueue} /></Held>
        <Held held={surface !== 'music'}><LibraryView portal={portal} active={surface === 'music'} /></Held>
        {surface === 'search' && <Search portal={portal} page open onClose={() => navigate('home')} />}
        {/* Phones hide the top bar, and Server and Settings have no tab of their own, so they name themselves. */}
        {(surface === 'server' || surface === 'settings') && <div className="mobile-page-heading"><IconButton label={`Back to ${surfaces.find(item => item.id === lastPrimary.current)?.label || 'Home'}`} onClick={() => navigate(lastPrimary.current, true)}><CaretLeftIcon size={24} /></IconButton><span aria-hidden="true">{heading}</span></div>}
        <Held held={surface !== 'server'}><ServerView portal={portal} active={surface === 'server'} /></Held>
        <Held held={surface !== 'settings'}><SettingsView portal={portal} active={surface === 'settings'} ambient={ambient} setAmbient={setAmbient} skin={skin} setSkin={setSkin} performance={performance} setPerformance={setPerformance} installPrompt={installPrompt} install={install} /></Held>
      </>}</Held></div>{!noGuilds && <Player portal={portal} expanded={expanded} setExpanded={toggleExpanded} onAdd={openSearch} palette={palette} animate={!still} skin={skin} />}</main>
    </div>
    {tvHomeShown && <TvHome portal={portal} palette={palette} skin={skin} place={place} onBrowse={browse} onAdd={openSearch} />}
    {linkRequest && <LinkDialog portal={portal} initialCode={linkRequest.code} onClose={() => setLinkRequest(null)} />}
    {shared && !linkRequest && <ShareDialog portal={portal} link={shared.link} onClose={() => setShared(null)} />}
    <Search portal={portal} open={searchOpen} onClose={closeSearch} />
    {portal.notice && !searchOpen && !(surface === 'search' && !expanded) && !shared && !linkRequest && <div className={`toast ${portal.notice.kind}`} role={portal.notice.kind === 'error' ? 'alert' : 'status'}><span>{portal.notice.message}</span><IconButton label="Dismiss notification" onClick={portal.dismissNotice}><XIcon size={19} /></IconButton></div>}
    {update && <div className="update-notice"><span>A fresh version of Vybatron is ready.</span><button className="text-button" onClick={() => { navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); update.postMessage({ type: 'ACTIVATE' }); }}>Update app</button></div>}
  </div>;
}
// A page nobody can see keeps its state and elements, but skips rendering again until it shows:
// it renders once as it hides, then waits.
const Held = memo(function Held({ children }: { held: boolean; children: ReactNode }) { return children; }, (previous, next) => previous.held && next.held);

const AmbientScene = memo(function AmbientScene({ gl, immersive, moving, ambient, palette, hidden, reduced, artwork, skin, onFail }: {
  gl: boolean; immersive: boolean; moving: boolean; ambient: AmbientMode; palette: Palette; hidden: boolean; reduced: boolean; artwork?: string; skin: Skin; onFail: () => void;
}) {
  const Look = skinLook(skin);
  // The room draws in one WebGL canvas; the DOM scenery below stays as its layout source.
  return <div className={`ambient-scene ${gl ? 'gl-scene' : ''} ${immersive ? 'immersive' : ''} ${moving ? 'moving' : 'settled'} ${ambient === 'subtle' ? 'subtle' : ''} ${ambient === 'off' ? 'disabled' : ''}`} aria-hidden="true">
    {gl && <SceneCanvas onFail={onFail} />}
    <RoomLight palette={palette} instant={hidden} quick={reduced}>{prepared => <>
    <ArtworkField url={artwork} />
    {Look && <Look.Scenery prepared={prepared} />}
    </>}</RoomLight>
  </div>;
});

// Brand, server, navigation and account. It renders again only when one of them changes, not on
// every live frame.
const Sidebar = memo(function Sidebar({ inert, bootstrap, guildId, iconUrl, status, statusText, listening, listeners, surface, accountNote, navigate, chooseGuild, logout }: {
  inert: boolean; bootstrap: Bootstrap; guildId: string; iconUrl?: string | null; status: GuildSnapshot['session']['status']; statusText: string; listening: number;
  listeners: GuildSnapshot['session']['listeners'] | null; surface: Surface; accountNote: string; navigate: (value: Surface) => void; chooseGuild: (id: string) => void; logout: () => Promise<void>;
}) {
  const { viewer, guilds, inviteUrl } = bootstrap;
  return <aside className="sidebar" data-glass inert={inert} data-tv-region><Brand /><div className="guild-card"><div className="guild-icon">{iconUrl ? <img src={publicUrl(iconUrl)} alt="" /> : <DiscordLogoIcon size={26} weight="fill" />}</div><div className="guild-info"><label className="sr-only" htmlFor="guild">Server</label><select id="guild" aria-label="Server" value={guildId} disabled={!guilds.length} onChange={event => chooseGuild(event.target.value)}><option value="" disabled>Select server</option>{guilds.map(guild => <option key={guild.id} value={guild.id}>{guild.name}</option>)}</select><span className={`guild-status ${status}`}><span className="status-dot" /><span className="guild-status-text">{statusText}{listening > 0 && <span className="guild-listeners"><span className="guild-sep"> · </span>{listening} listening</span>}</span></span></div><CaretDownIcon className="guild-caret" size={16} /></div>
    <nav className="navigation" aria-label="Main navigation" data-tv-region="nav">{surfaces.map(item => <button key={item.id} className={`${surface === item.id ? 'selected' : ''} ${item.only ? `nav-${item.only}` : ''}`} aria-current={surface === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}>{surface === item.id && <span className="nav-indicator" aria-hidden="true" />}<item.icon size={26} /><span>{item.label}</span></button>)}</nav>
    <div className="sidebar-session">{listeners && listeners.length > 0 && <div className="listeners"><div>{listeners.slice(0, 5).map(listener => <Avatar key={listener.id} url={listener.avatarUrl} name={listener.displayName} />)}</div><span>{listeners.length} listening</span></div>}</div>
    <ActionPopover label="Account options" className="mobile-account" triggerClassName="mobile-account-trigger" trigger={<Avatar url={viewer.avatarUrl} name={viewer.displayName} />}>{close => <><div className="menu-identity"><Avatar url={viewer.avatarUrl} name={viewer.displayName} /><span><strong>{viewer.displayName}</strong><small>{accountNote}</small></span></div><button onClick={() => { close(); navigate('settings'); }}><GearSixIcon />Settings</button><button onClick={() => { close(); navigate('server'); }}><UsersIcon />Server</button>{inviteUrl && <a href={inviteUrl} target="_blank" rel="noopener noreferrer" onClick={close}><PlusIcon />Add Vybatron to a server</a>}<hr className="menu-divider" /><button onClick={() => { close(); void logout(); }}><SignOutIcon />Sign out on this device</button></>}</ActionPopover>
    <div className="account"><ActionPopover label="Account options" className="account-popover" panelClassName="account-menu" triggerClassName="account-identity" trigger={<><Avatar url={viewer.avatarUrl} name={viewer.displayName} /><span><strong>{viewer.displayName}</strong><small>{accountNote}</small></span></>}>{close => <><p>{viewer.displayName}</p><button onClick={() => { close(); navigate('settings'); }}>Settings</button>{inviteUrl && <a href={inviteUrl} target="_blank" rel="noopener noreferrer" onClick={close}>Add Vybatron to a server</a>}<button onClick={() => { close(); void logout(); }}>Sign out on this device</button></>}</ActionPopover><IconButton label="Open settings" onClick={() => navigate('settings')}><GearSixIcon size={23} weight="fill" /></IconButton></div>
  </aside>;
});

// The blurred cover behind the room crossfades between songs: the next layer joins only once it has
// decoded, and the previous one fades out beneath it, so the room never blinks empty or snaps.
function ArtworkField({ url }: { url?: string }) {
  const [layers, setLayers] = useState<string[]>(() => url ? [url] : []);
  const [shown, setShown] = useState(url);
  useEffect(() => {
    if (!url) { setShown(undefined); return; }
    let current = true; const image = new Image(); image.referrerPolicy = 'no-referrer'; image.src = url;
    void image.decode().then(() => {
      if (!current) return;
      setLayers(layers => layers.includes(url) ? layers : [...layers.slice(-1), url]);
      setShown(url);
    }, () => { if (current) setShown(undefined); });
    return () => { current = false; };
  }, [url]);
  // Drop faded layers once their fade has finished.
  useEffect(() => {
    const timer = setTimeout(() => setLayers(current => current.filter(layer => layer === shown)), 1200);
    return () => clearTimeout(timer);
  }, [shown]);
  return <>{layers.map(layer => <img key={layer} className={`artwork-field ${layer === shown ? 'shown' : ''}`} src={layer} alt="" referrerPolicy="no-referrer" />)}</>;
}
function Brand() { return <div className="brand"><WaveformIcon size={30} weight="bold" aria-hidden="true" /><span>Vybatron<span className="brand-glint" data-text="Vybatron" aria-hidden="true" /></span></div>; }
