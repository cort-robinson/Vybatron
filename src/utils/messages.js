import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  formatDuration,
  NO_MENTIONS,
  plainText,
  playbackRate,
  playingPosition,
  pluralize,
  progressBar,
  remainingTrackDuration,
  requesterName,
  safeText,
  safeUrl,
  trackIdentity,
} from './presentation.js';
import { historySessionKey } from './history.js';
import { waveform } from './music-art.js';
import { getAudioPreset } from './filters.js';
import { sleepTimer } from './sleep-timer.js';
import { config } from '../config.js';

export const COLORS = Object.freeze({
  // Restrained from the app icon: electric cyan carries active product state,
  // magenta is the Vybatron signature, and amber is reserved for pause/warning.
  brand: 0x00c8ff,
  accent: 0xf20aa7,
  paused: 0xffb84d,
  recovering: 0xffb84d,
  error: 0xed4245,
  info: 0xf20aa7,
  neutral: 0x6d6f78,
});

export const QUEUE_PAGE_SIZE = 10;

// More uses the same authorization, mutation lane and activity records as the original buttons.
export function playerActionId(interaction) {
  if (interaction.customId === 'player:v1:more' && interaction.isStringSelectMenu?.()
    && ['back', 'shuffle', 'loop', 'seek', 'refresh'].includes(interaction.values?.[0])) {
    return `player:v1:${interaction.values[0]}`;
  }
  return interaction.customId;
}

export function textPayload(content) {
  return {
    content: plainText(content, { maxLength: 1900 }),
    allowedMentions: NO_MENTIONS,
  };
}

export function ephemeralText(content) {
  return { ...textPayload(content), flags: MessageFlags.Ephemeral };
}

export function errorPayload(message, referenceId) {
  const description = referenceId
    ? `${safeText(message, { maxLength: 3500 })}\n\nReference: \`${safeText(referenceId, { maxLength: 16 })}\``
    : safeText(message, { maxLength: 3900 });
  return {
    embeds: [new EmbedBuilder().setColor(COLORS.error).setTitle('Couldn’t complete that action').setDescription(description)],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

function playerStatus(state) {
  switch (state) {
    case 'paused': return { label: 'Paused', color: COLORS.paused };
    case 'recovering': return { label: 'Recovering audio', color: COLORS.recovering };
    case 'queue-finished': return { label: 'Queue Finished', color: COLORS.neutral };
    case 'unavailable': return { label: 'Playback Unavailable', color: COLORS.error };
    case 'ended': return { label: 'Session Ended', color: COLORS.neutral };
    default: return { label: 'Now Playing', color: COLORS.brand };
  }
}

export function voteButton() { return new ButtonBuilder().setCustomId('player:v1:vote').setStyle(ButtonStyle.Secondary).setLabel('Vote on the next song'); }

export function startRow({ controller = false } = {}) {
  const prefix = controller ? 'player' : 'music';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}:v1:add`).setLabel('Add a song').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${prefix}:v1:start`).setLabel('Start room mix').setStyle(ButtonStyle.Secondary),
  );
  if (controller && config.portalOrigin) {
    row.addComponents(new ButtonBuilder().setLabel('Open web player').setStyle(ButtonStyle.Link).setURL(config.portalOrigin));
  }
  return row;
}

export function idleMusicPayload(message) {
  return { ...ephemeralText(`${message} Add a song, or start a room mix to keep autoplay going after requests.`), components: [startRow()] };
}

function playerComponents(player, state, track) {
  if (state === 'queue-finished') return [startRow({ controller: true })];
  const active = state === 'playing' || state === 'paused';
  const recovering = state === 'recovering';
  const disabled = !active || !track;
  const button = (id, label, unavailable, style = ButtonStyle.Secondary) => new ButtonBuilder()
    .setCustomId(id).setLabel(label).setStyle(style).setDisabled(unavailable);
  const playbackRow = new ActionRowBuilder().addComponents(
    button('player:v1:add', 'Add a song', !active && !recovering, ButtonStyle.Primary),
    button('player:v1:toggle', state === 'paused' ? 'Resume' : 'Pause', disabled),
    button('player:v1:skip', 'Skip', disabled && !recovering),
    button('player:v1:queue', 'View queue', !active && !recovering),
    button('player:v1:stop', 'Stop', !active && !recovering, ButtonStyle.Danger),
  );
  const options = [];
  if (active && track) {
    options.push({ label: 'Back', value: 'back' }, { label: 'Shuffle', value: 'shuffle' },
      { label: `Loop: ${player?.repeatMode || 'off'}`, value: 'loop' });
    if (!track.info?.isStream && track.info?.isSeekable !== false && Number.isFinite(track.info?.duration) && track.info.duration > 0) {
      options.push({ label: 'Seek', value: 'seek' });
    }
  }
  options.push({ label: 'Refresh', value: 'refresh' });
  const utilityRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('player:v1:more').setPlaceholder('More controls').setDisabled(!active && !recovering).addOptions(options));
  const linkRow = new ActionRowBuilder().addComponents(button(`player:v2:favorite:${trackIdentity(track)}`, 'Favorite', disabled));
  if (config.portalOrigin) {
    linkRow.addComponents(
      new ButtonBuilder().setLabel('Open web player').setStyle(ButtonStyle.Link).setURL(config.portalOrigin)
    );
  }
  const trackUrl = safeUrl(track?.info?.uri, { maxLength: 512 });
  if (trackUrl) {
    linkRow.addComponents(
      new ButtonBuilder().setLabel('Open track').setStyle(ButtonStyle.Link).setURL(trackUrl)
    );
  }
  return [playbackRow, utilityRow, linkRow];
}

export function buildSeekModal(player) {
  const track = player?.queue?.current;
  const timestamp = new TextInputBuilder()
    .setCustomId('timestamp')
    .setLabel('Position (mm:ss or hh:mm:ss)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(4)
    .setMaxLength(12)
    .setValue(formatDuration(displayPosition(player)));

  return new ModalBuilder()
    .setCustomId(`player:v1:seek-submit:${trackIdentity(track)}`)
    .setTitle('Seek within track')
    .addComponents(new ActionRowBuilder().addComponents(timestamp));
}

export const SESSION_MIX_MODAL_ID = 'mix:v1:session-save';
// Names a shared mix of this session: songs already played, the current song and the queue.
export function buildSessionMixModal() {
  const name = new TextInputBuilder()
    .setCustomId('name')
    .setLabel('Mix name')
    .setPlaceholder('Late night drive')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(40);
  return new ModalBuilder()
    .setCustomId(SESSION_MIX_MODAL_ID)
    .setTitle('Save this session as a mix')
    .addComponents(new ActionRowBuilder().addComponents(name));
}

function playbackState(player) {
  return player?.paused ? 'paused' : player?.playing === false ? 'unavailable' : 'playing';
}

function displayPosition(player, state = playbackState(player)) {
  const reported = player?.lastPosition;
  const fallback = Number.isSafeInteger(reported) && reported >= 0 ? reported : 0;
  // Lavalink-client's position getter adds elapsed time even after audio stops.
  if (state !== 'playing' || player?.paused || player?.playing === false) return fallback;
  const live = playingPosition(player);
  return Number.isFinite(live) && live >= 0 ? live : fallback;
}

function remainingCurrentDuration(player, track, state = playbackState(player)) {
  return remainingTrackDuration({ position: displayPosition(player, state), filterManager: player?.filterManager }, track);
}

function playbackLine(player, info, state) {
  const position = formatDuration(displayPosition(player, state), info.isStream);
  const duration = formatDuration(info.duration, info.isStream);
  if (!['playing', 'paused'].includes(state)) {
    return state === 'recovering' ? 'Keeping your queue while the audio reconnects.' : `${position} / ${duration}`;
  }
  if (info.isStream) return state === 'paused' ? 'Paused • Live' : 'Live';
  if (state === 'paused') return `Paused at \`${position} / ${duration}\``;
  const remaining = remainingCurrentDuration(player, { info }, state);
  if (player?.repeatMode === 'track') return `\`${position} / ${duration}\` • Track loop on`;
  if (remaining === null) return `\`${position} / ${duration}\``;
  const endsAt = Math.floor((Date.now() + remaining) / 1000);
  return `\`${position} / ${duration}\` • Ends <t:${endsAt}:R>`;
}

function playerQueuePreview(player, state) {
  const tracks = player?.queue?.tracks || [];
  if (tracks.length === 0) {
    return '**Up next**\nNothing queued — choose **Add a song**.';
  }

  const preview = tracks.slice(0, 2).map((queuedTrack, index) => {
    const info = queuedTrack?.info || {};
    const title = safeText(info.title, { fallback: 'Unknown track', maxLength: 90 });
    const author = safeText(info.author, { fallback: 'Unknown artist', maxLength: 60 });
    return `${index + 1}. ${title} — ${author}`;
  });
  const remaining = remainingQueueDuration(player, { state });
  const summary = [
    `${tracks.length} ${pluralize(tracks.length, 'track')} queued`,
    player?.repeatMode && player.repeatMode !== 'off' ? `Loop: ${player.repeatMode}` : remaining === null ? 'Remaining time unknown' : `${formatDuration(remaining)} remaining`,
  ];
  return ['**Up next**', ...preview, `_${summary.join(' • ')}_`].join('\n');
}

export function remainingQueueDuration(player, { state = playbackState(player) } = {}) {
  const current = player?.queue?.current;
  const tracks = player?.queue?.tracks || [];
  if (player?.repeatMode && player.repeatMode !== 'off') return null;
  const rate = playbackRate(player);
  if (!rate) return null;
  let total = current ? remainingCurrentDuration(player, current, state) : 0;
  if (total === null) return null;
  for (const queued of tracks) {
    const info = queued?.info;
    if (!info || info.isStream || !Number.isFinite(info.duration) || info.duration <= 0) return null;
    total += info.duration / rate;
  }
  return total;
}

// Calculate against the entire queue once, before pagination or filtering.
// A stream (or a missing duration) only obscures the songs *after* it.
function queueRows(player, state) {
  const rate = playbackRate(player);
  const timer = sleepTimer(player);
  const timed = rate && state === 'playing' && player.playing !== false && !player.paused && player.queue.current
    && player.node?.connected !== false && (player.repeatMode ?? 'off') === 'off' && timer?.mode !== 'track';
  const limit = timer?.mode === 'time' ? timer.endsAt - Date.now() : Infinity;
  let delay = timed ? remainingCurrentDuration(player, player.queue.current, state) : null;
  return (player?.queue?.tracks || []).map((track, index) => {
    const row = { track, position: index + 1, delay: delay !== null && delay < limit ? delay : null };
    const info = track?.info;
    if (delay !== null && info && !info.isStream && Number.isFinite(info.duration) && info.duration > 0) delay += info.duration / rate;
    else delay = null;
    return row;
  });
}

export function buildPlayerPayload(player, {
  state = player?.paused ? 'paused' : 'playing',
  track = player?.queue?.current || null,
  startedAt = Date.now(),
  notice = null,
  reason = null, energy = null, ballot = null, visualizer = false,
} = {}) {
  const status = playerStatus(state);
  const embed = new EmbedBuilder().setColor(status.color).setAuthor({ name: status.label });

  if (track?.info) {
    const info = track.info;
    embed.setTitle(safeText(info.title, { fallback: 'Unknown track', maxLength: 256 }));
    const uri = safeUrl(info.uri);
    if (uri) embed.setURL(uri);
    const artwork = safeUrl(info.artworkUrl);
    if (artwork) embed.setThumbnail(artwork);

    const volume = Number.isFinite(player?.volume) ? Math.round(player.volume) : 100;
    const lines = [
      safeText(info.author, { fallback: 'Unknown artist', maxLength: 160 }),
      playbackLine(player, info, state),
      '',
      ballot ? '**Up next**\nVote for the next autoplay song. Requests play first.' : playerQueuePreview(player, state),
    ];
    const progress = !info.isStream && ['playing', 'paused'].includes(state)
      ? progressBar(displayPosition(player, state), info.duration)
      : null;
    if (progress && !energy) lines.splice(2, 0, `\`${progress}\``);
    const sleep = state === 'ended' ? null : sleepTimer(player);
    if (sleep) lines.push('', sleep.mode === 'track' ? 'Sleep timer: stops after this track' : `Sleep timer: stops <t:${Math.ceil(sleep.endsAt / 1000)}:R>`);
    if (notice) lines.push('', `> ${safeText(notice, { maxLength: 500 })}`);
    if (reason) lines.push('', safeText(reason, { maxLength: 500 }));
    embed.setDescription(lines.join('\n'));

    const requester = requesterName(track);
    const audio = getAudioPreset(player);
    const source = info.sourceName ? ` • ${plainText(info.sourceName, { maxLength: 30 })}` : '';
    const preset = audio.label !== 'Original' ? ` • ${audio.label}` : '';
    const footer = `${requester ? `Requested by ${requester} • ` : ''}Volume ${volume}%${preset}${source}`;
    embed.setFooter({ text: footer });
    if (Number.isFinite(startedAt)) embed.setTimestamp(startedAt);
  } else {
    const fallback = reason || (state === 'queue-finished'
      ? 'No tracks remain. Add something within five minutes to keep this session open.'
      : 'This playback session is no longer active.');
    embed.setTitle(status.label).setDescription(safeText(fallback, { maxLength: 1000 }));
  }

  const files = [];
  if (energy) {
    files.push({ attachment: waveform(energy, displayPosition(player, state) / track.info.duration), name: 'song-energy.png', description: 'Measured song energy with the current playback position' });
    embed.setImage('attachment://song-energy.png');
  }
  const components = playerComponents(player, state, track);
  const extras = new ActionRowBuilder();
  if (ballot) extras.addComponents(voteButton());
  if (visualizer) extras.addComponents(new ButtonBuilder().setCustomId('player:v1:visualizer').setStyle(ButtonStyle.Secondary).setLabel('Open visualizer'));
  if (extras.components.length) components.push(extras);
  return { embeds: [embed], components, attachments: [], files, allowedMentions: NO_MENTIONS };
}

function lastQueuePage(count) { return Math.max(0, Math.ceil(count / QUEUE_PAGE_SIZE) - 1); }

export function clampQueuePage(player, page, count = player?.queue?.tracks?.length || 0) {
  return Math.min(Math.max(Number.parseInt(page, 10) || 0, 0), lastQueuePage(count));
}

function queueLine(track, index, delay = null) {
  const info = track?.info || {};
  const title = safeText(info.title, { fallback: 'Unknown track', maxLength: 110 });
  const author = safeText(info.author, { fallback: 'Unknown artist', maxLength: 70 });
  const duration = formatDuration(info.duration, info.isStream);
  const requester = requesterName(track);
  const requestedBy = requester ? ` • ${safeText(requester, { maxLength: 50 })}` : '';
  const eta = delay === null ? '' : ` • in ~${formatDuration(delay)}`;
  return `**${index}.** ${title} — ${author} • \`${duration}\`${eta}${requestedBy}`;
}

function currentQueueLine(track) {
  const info = track?.info || {};
  const requester = requesterName(track);
  const requestedBy = requester ? ` • ${safeText(requester, { maxLength: 50 })}` : '';
  return `${safeText(info.title, { fallback: 'Unknown track', maxLength: 150 })} — ${safeText(info.author, { fallback: 'Unknown artist', maxLength: 90 })} • \`${formatDuration(info.duration, info.isStream)}\`${requestedBy}`;
}

export function buildQueuePayload(player, requestedPage = 0, ownerId = 'any', { mine = false, state = playbackState(player), ballot = null } = {}) {
  const current = player?.queue?.current || null;
  const all = queueRows(player, state);
  const personal = ownerId === 'any' ? [] : all.filter(({ track }) => track.requester?.id === ownerId);
  const rows = mine ? personal : all;
  const page = clampQueuePage(player, requestedPage, rows.length);
  const start = page * QUEUE_PAGE_SIZE;
  const pageRows = rows.slice(start, start + QUEUE_PAGE_SIZE);
  const end = start + pageRows.length;
  const total = all.length;

  const lines = [];
  if (current?.info) lines.push(`**Now playing**\n${currentQueueLine(current)}`);
  if (personal.length && !mine) {
    const { position, delay } = personal[0];
    lines.push(`**Your next request** • #${position}${delay === null ? '' : ` • in ~${formatDuration(delay)}`}`);
  }
  const heading = mine ? 'My requests' : 'Up next';
  if (rows.length) lines.push(`**${heading} • ${start + 1}–${end} of ${rows.length}**`);
  else if (mine) lines.push('You have no upcoming requests.');
  else lines.push(ballot ? '**Up next**\nVote for the next autoplay song. Requests play first.' : '**Up next**\nNo tracks queued.');
  pageRows.forEach(({ track, position, delay }) => lines.push(queueLine(track, position, delay)));

  const embed = new EmbedBuilder()
    .setColor(COLORS.brand)
    .setTitle('Queue')
    .setDescription(lines.join('\n'));
  const remaining = remainingQueueDuration(player, { state });
  embed.setFooter({
    text: `${total} upcoming • ${player?.repeatMode && player.repeatMode !== 'off' ? `Loop: ${player.repeatMode}` : remaining === null ? 'Unknown remaining' : `${formatDuration(remaining)} remaining`}${player?.paused ? ' • Paused' : ''}`,
  });
  const artwork = safeUrl(current?.info?.artworkUrl);
  if (artwork) embed.setThumbnail(artwork);

  const maxPage = lastQueuePage(rows.length);
  const binding = `${ownerId}:${historySessionKey(player)}`;
  const view = `${binding}:${mine ? 'mine' : 'all'}`;
  const navigation = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`queue:v3:page:${view}:${Math.max(0, page - 1)}:previous`)
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId(`queue:v3:page:${view}:${Math.min(maxPage, page + 1)}:next`)
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= maxPage),
    new ButtonBuilder()
      .setCustomId(`queue:v3:refresh:${view}:${page}`)
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  if (personal.length || mine) navigation.addComponents(new ButtonBuilder()
    .setCustomId(`queue:v3:page:${binding}:${mine ? 'all' : 'mine'}:0`)
    .setLabel(mine ? 'All songs' : `My requests (${personal.length})`).setStyle(ButtonStyle.Primary));
  if (ballot) navigation.addComponents(voteButton());
  const components = [navigation];
  if (pageRows.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`queue:v3:jump:${view}:${page}`)
      .setPlaceholder('Jump to a track…')
      .addOptions(pageRows.map(({ track, position }) => {
        return {
          label: plainText(track?.info?.title, { fallback: 'Unknown track', maxLength: 100 }),
          description: plainText(
            `#${position} • ${track?.info?.author || 'Unknown artist'} • ${formatDuration(track?.info?.duration, track?.info?.isStream)}`,
            { maxLength: 100 }
          ),
          value: `${position}:${trackIdentity(track)}`,
        };
      }));
    components.push(new ActionRowBuilder().addComponents(select));
  }

  return { embeds: [embed], components, allowedMentions: NO_MENTIONS };
}

export function buildStopConfirmationPayload() {
  return {
    content: 'Stop playback, clear the queue, and disconnect? Save as mix keeps this session’s songs as a shared mix first.',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('player:v1:stop-confirm')
        .setLabel('Stop and disconnect')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('player:v1:stop-save')
        .setLabel('Save as mix…')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('player:v1:stop-cancel')
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Secondary)
    )],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
}

export function buildEmptyQueuePayload() {
  return {
    embeds: [new EmbedBuilder()
      .setColor(COLORS.neutral)
      .setTitle('Queue is empty')
      .setDescription('Add something with `/play`.')],
    components: [],
    allowedMentions: NO_MENTIONS,
  };
}
