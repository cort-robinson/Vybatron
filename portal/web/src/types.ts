export interface Viewer {
  id: string; username: string; displayName: string; avatarUrl: string | null; maintainer: boolean;
  // Whether autoplay takes turns with this listener's taste while they're in voice. Older bots omit it.
  autoplayTaste?: boolean;
}
export interface Guild { id: string; name: string; iconUrl: string | null; admin: boolean }
export interface Channel { id: string; name: string; type: 'voice' | 'text' }
export interface Configuration { guildId: string; channels: Channel[]; roles: { id: string; name: string }[] }
export interface Track {
  id: string; title: string; author: string; uri: string | null; source: string;
  durationMs: number; artworkUrl: string | null; isStream: boolean;
  requestedBy: { id: string; displayName: string; avatarUrl: string | null } | null;
  // Session tracks only: true for autoplay picks, which the bot requested.
  suggested?: boolean;
}
export type AutoplayMode = 'off' | 'on' | 'listening';
export interface CommandOption {
  name: string; description?: string; type: number; required?: boolean;
  choices?: { name: string; value: string | number }[]; options?: CommandOption[];
  min_value?: number; max_value?: number; min_length?: number; max_length?: number;
}
export interface CommandSchema { name: string; description?: string; options?: CommandOption[] }
export interface Bootstrap {
  viewer: Viewer; guilds: Guild[]; csrfToken: string;
  // The listed server whose voice the viewer is in when the portal loaded.
  voiceGuildId?: string | null;
  filters: { id: string; label: string; description: string }[];
  commands: CommandSchema[];
  // Discord's add-to-server page for this bot; absent when the bot can't name its application.
  inviteUrl?: string | null;
}
// Transport reconciliation only; never authority or a mutation revision.
export interface SnapshotOrdering { instanceId: string; sequence: number }
export interface GuildSnapshot {
  guild: Guild; revision: string;
  ordering?: SnapshotOrdering;
  session: {
    status: 'idle' | 'playing' | 'paused' | 'recovering' | 'unavailable';
    voiceChannel: { id: string; name: string } | null; textChannel: { id: string; name: string } | null;
    current: Track | null; queue: Track[]; positionMs: number; durationMs: number;
    // A song still loading: its position holds until the audio moves. Older bots omit it.
    starting?: boolean;
    // Song time per second of playback. An unknown custom rate has no reliable ETA.
    playbackRate?: number | null;
    // Autoplay picks waiting after the queue (suggested: true). Not part of the queue.
    suggestions: Track[];
    // Only listeners in voice see the current ballot. No voter identities.
    ballot?: { id: string; choices: { trackId: string; votes: number; selected: boolean }[] } | null;
    canStartMix?: boolean;
    // An earlier track of this session that Back can return to; older bots omit it.
    hasPrevious?: boolean;
    volume: number; filter: string; repeat: 'off' | 'track' | 'queue';
    // radio: autoplay is active for this session (server mode or /radio override).
    radio: boolean; autoplay: AutoplayMode; fairQueue: boolean;
    // Stops the session at endsAt (epoch ms) or when the current song ends; older bots omit it.
    sleep?: SleepTimer | null;
    listeners: { id: string; displayName: string; avatarUrl: string | null }[];
    canAdd: boolean; canControl: boolean; canVote: boolean; reason: string | null;
    // The viewer's own voice channel in this server; older bots omit it.
    viewerVoice?: { id: string; name: string } | null;
  };
  savedSession: {
    exists: boolean; savedAt: number | null; positionMs: number; paused: boolean;
    trackCount: number; voiceChannel: { id: string; name: string } | null; canResume: boolean;
  };
  settings: { volume: number; fairQueue: boolean; autoplay: AutoplayMode; djRoleId: string | null; musicTextChannelId: string | null } | null;
  channels: Channel[]; roles: { id: string; name: string }[];
}
// Lyrics for the session's current song (GET /lyrics). Synced lines carry startMs.
export interface Lyrics { source: string; provider: string | null; synced: boolean; lines: { startMs: number | null; text: string }[] }
export interface LyricsResponse { trackId: string | null; status: 'idle' | 'found' | 'not_found' | 'unavailable'; lyrics: Lyrics | null }
export interface Library {
  favorites: Track[];
  mixes: { id: string; name: string; ownerId: string; version: string; tracks: Track[]; canEdit: boolean }[];
  history: { id: string; playedAt: number; voiceChannel: { id: string; name: string } | null; track: Track }[];
}
// Play statistics. Lists include only plays in voice channels the viewer can see.
export interface StatEntry { track: Track; plays: number; lastPlayedAt: number }
export type StatsWindow = '7d' | '30d' | '90d' | '365d' | 'all';
export interface Stats {
  serverFavorites: { onRepeat: StatEntry[]; forgottenGems: StatEntry[] };
  personal: {
    window: StatsWindow;
    topTracks: StatEntry[];
    topArtists: { name: string; plays: number; lastPlayedAt: number; track: Track }[];
    // index is the one-based favorites position; track.id is its expectedTrackId.
    rediscover: { index: number; track: Track; requests: number; lastRequestedAt: number | null }[];
    // Generated on read from the viewer's own requests and favorites.
    playlists: AutoPlaylist[];
  };
}
// A listening recap over one window. Personal numbers come from the viewer's own
// requests; server numbers never identify a requester. playedMs is recorded playback.
export type RecapWindow = Exclude<StatsWindow, 'all'>;
export interface RecapTotals { plays: number; playedMs: number; songs: number }
export interface Recap {
  window: RecapWindow; since: number;
  personal: RecapTotals & { topTracks: StatEntry[]; topArtists: { name: string; plays: number; lastPlayedAt: number; track: Track }[] };
  server: RecapTotals & { topTracks: StatEntry[] };
}
export type PlaylistKind = 'mix' | 'top' | 'rediscover' | 'artist';
export interface AutoPlaylist {
  id: string; kind: PlaylistKind; title: string; artist: string | null; tracks: Track[];
  // Your mix picks new songs at this time (Monday 00:00 UTC); null when live.
  refreshesAt: number | null;
}
export interface Diagnostics {
  botReady: boolean; audioReady: boolean; uptimeSeconds: number; recoveryState: string; lastError: string | null;
}
export interface Activity {
  items: { id: string; at: number; actor: { id: string; displayName: string }; action: string; detail: string }[];
}
export type SleepTimer = { mode: 'time'; endsAt: number } | { mode: 'track' };
export interface Command {
  command: string; subcommand?: string; options?: Record<string, string | number | boolean | null>; expectedRevision?: string;
  expectedTrackId?: string; expectedHistoryId?: string; expectedMixVersion?: string;
  // favorite/import and mix/import: confirms the preview with this id.
  expectedImportId?: string;
  // transfer only: public links for the current song, then the queue.
  tracks?: string[];
}
// What a playlist import would save. id is null when nothing can be added.
export interface ImportPreview {
  id: string | null; target: 'favorites' | 'mix'; name: string | null; title: string;
  found: number; toAdd: number; duplicates: number; unmatched: number; overLimit: number; limit: number;
  notes: string[]; tracks: { title: string; author: string }[];
}
export interface CommandResult { ok: true; message: string; snapshot: GuildSnapshot; preview?: ImportPreview }
export type Connection = 'connecting' | 'refreshing' | 'live' | 'offline';
export type Capability = 'startMix' | 'add' | 'control' | 'vote' | 'library' | 'admin' | 'resume';
export type Surface = 'home' | 'search' | 'session' | 'music' | 'server' | 'settings';
