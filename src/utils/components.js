import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags } from 'discord.js';
import { requireControl, requireSessionVisibility } from './guards.js';
import {
  playerActionId,
  buildEmptyQueuePayload,
  buildSeekModal,
  buildSessionMixModal,
  buildStopConfirmationPayload,
  SESSION_MIX_MODAL_ID,
  ephemeralText,
  textPayload,
} from './messages.js';
import {
  privateQueuePayload,
  requestControllerEnd,
  getControllerRecord,
  getMessageLink,
  refresh,
  requestControllerRefresh,
  withControllerLink,
} from './player-controller.js';
import {
  goBack,
  nextLoopMode,
  setLoopMode,
  seekToTimestamp,
  shuffleQueue,
  skipCurrent,
  togglePlayback,
} from './operations.js';
import { ballotSnapshot, roomBallot, voteForSuggestion } from './radio.js';
import { formatDuration, plainText, safeText, trackIdentity } from './presentation.js';
import { clearVoiceStatusBeforeLeaving } from './voice-status.js';
import { buildHelpPayload } from './help.js';
import { inviteUrlFor } from './invite.js';
import { buildHistoryPayload, historySessionKey, replayHistoryTrack } from './history.js';
import { buildLyricsPayload, findSessionTrack, trackLyrics } from './lyrics.js';
import { openAddSong, pickSong, startRoomMix, submitSong } from './song-picker.js';
import { cancelGuildMutations } from './requests.js';
import { directControlPresentation, requestRefresh, retirePresentationPlayer } from './presentation-updates.js';
import { cancelImport, commitImport } from './playlist-import.js';

async function disableStaleComponents(interaction) {
  await interaction.message?.edit?.({ components: [] }).catch(() => {});
}

async function rejectEndedSession(interaction) {
  await interaction.reply(ephemeralText('This playback session has ended. Add something with /play.'));
  await disableStaleComponents(interaction);
  return null;
}

function isEphemeralMessage(message) {
  if (typeof message?.flags?.has === 'function') {
    return message.flags.has(MessageFlags.Ephemeral);
  }
  const flags = Number(message?.flags?.bitfield ?? message?.flags ?? 0);
  return (flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral;
}

async function rejectOrphanedController(interaction) {
  const link = getMessageLink(interaction.guildId);
  const guidance = link
    ? ` Open player: ${link}`
    : ' Start a new session with /play.';
  await interaction.reply(ephemeralText(
    `This controller is no longer active.${guidance}`
  ));
  await disableStaleComponents(interaction);
  return null;
}

function ballotMenu(ballot) {
  const pick = ballot.choices.find(choice => choice.selected);
  const title = pick ? `Your pick is **${safeText(pick.track.info.title, { maxLength: 120 })}**.` : 'Pick the next autoplay song.';
  const options = ballot.choices.map(({ track, id, votes, selected }) => ({
    label: plainText(track.info.title, { maxLength: 100 }), value: id, default: selected,
    description: plainText(`${votes} ${votes === 1 ? 'vote' : 'votes'} · ${track.info.author || 'Unknown artist'}`, { maxLength: 100 }),
  }));
  return { ...textPayload(`${title} You can change your vote until the song ends. Queued requests play first.`),
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ballot:${ballot.id}`).setPlaceholder('Vote for a song').addOptions(options)),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ballot:refresh:${ballot.id}`).setLabel('Refresh votes').setStyle(ButtonStyle.Secondary)),
    ] };
}

async function handlePlayerComponent(interaction, action, expectedIdentity = null) {
  const messageId = interaction.message?.id;
  if (messageId && !isEphemeralMessage(interaction.message)) {
    const record = getControllerRecord(interaction.guildId);
    if (record?.messageId !== messageId) {
      return rejectOrphanedController(interaction);
    }
  }

  const player = interaction.client.lavalink?.getPlayer(interaction.guildId);
  if (!player) return rejectEndedSession(interaction);

  if (action === 'add') return openAddSong(interaction);
  if (action === 'start') return startRoomMix(interaction);

  if (action === 'stop-cancel') {
    return interaction.update({ content: 'Stop cancelled.', components: [] });
  }

  // Saving a mix needs library access to the session, not shared controls;
  // the modal submission checks it before writing.
  if (action === 'stop-save') return interaction.showModal(buildSessionMixModal());

  if (action === 'queue') {
    if (!await requireSessionVisibility(interaction, player)) return;
    return interaction.reply({
      ...privateQueuePayload(interaction.client, player, 0, interaction.user?.id),
      flags: MessageFlags.Ephemeral,
    });
  }

  if (action === 'visualizer' || action === 'vote') {
    if (!await requireControl(interaction, { checkDJ: false }) || !await requireSessionVisibility(interaction, player)) return;
    if (action === 'visualizer') return interaction.launchActivity();
    const ballot = roomBallot(player, interaction.client, interaction.user.id);
    if (!ballot) return interaction.reply(ephemeralText('Voting opens when autoplay has choices and the queue is empty.'));
    return interaction.reply({ ...ballotMenu(ballot), flags: MessageFlags.Ephemeral });
  }

  if (action === 'refresh') {
    await interaction.deferUpdate();
    requestControllerRefresh(interaction.client, player);
    return null;
  }

  const controlledPlayer = await requireControl(interaction, { checkDJ: action !== 'favorite' });
  if (!controlledPlayer) return null;

  if (action === 'favorite') {
    const track = controlledPlayer.queue.current;
    if (!track || trackIdentity(track) !== expectedIdentity) {
      return interaction.reply(ephemeralText('The track changed; refresh the player before saving a favorite.'));
    }
    const { addCurrentFavorite } = await import('./library-actions.js');
    return addCurrentFavorite(interaction, expectedIdentity);
  }

  if (action === 'seek') {
    const track = controlledPlayer.queue.current;
    if (!track || track.info?.isStream || track.info?.isSeekable === false
      || !Number.isFinite(track.info?.duration) || track.info.duration <= 0) {
      return interaction.reply(ephemeralText('This track does not support seeking.'));
    }
    return interaction.showModal(buildSeekModal(controlledPlayer));
  }

  if (action === 'toggle') {
    await interaction.deferUpdate();
    await togglePlayback(controlledPlayer);
    requestRefresh(interaction.client, controlledPlayer, { presence: true, voice: true });
    return null;
  }

  if (action === 'skip') {
    const skipped = controlledPlayer.queue.current;
    if (!skipped) {
      await refresh(interaction.client, controlledPlayer);
      return interaction.reply(ephemeralText('Nothing is playing.'));
    }
    await interaction.deferUpdate();
    await skipCurrent(controlledPlayer, interaction.client);
    return null;
  }

  if (action === 'back') {
    await interaction.deferUpdate();
    const result = await goBack(controlledPlayer);
    if (result.error) return interaction.followUp(ephemeralText(result.error));
    if (result.restarted) requestRefresh(interaction.client, controlledPlayer, { presence: true });
    return null;
  }

  if (action === 'shuffle') {
    if (controlledPlayer.queue.tracks.length < 2) {
      return interaction.reply(ephemeralText('Add at least two queued tracks before shuffling.'));
    }
    await interaction.deferUpdate();
    await shuffleQueue(controlledPlayer);
    requestRefresh(interaction.client, controlledPlayer);
    return null;
  }

  if (action === 'loop') {
    const mode = nextLoopMode(controlledPlayer.repeatMode);
    await interaction.deferUpdate();
    await setLoopMode(controlledPlayer, mode);
    requestRefresh(interaction.client, controlledPlayer);
    return null;
  }

  if (action === 'stop') {
    return interaction.reply(buildStopConfirmationPayload());
  }

  if (action === 'stop-confirm') {
    cancelGuildMutations(interaction.guildId);
    controlledPlayer.setData?.('vybertron.stopping', true);
    retirePresentationPlayer(controlledPlayer);
    const cleared = controlledPlayer.queue.tracks.length;
    const username = safeText(interaction.user?.globalName || interaction.user?.username, {
      fallback: 'a listener',
      maxLength: 80,
    });
    try {
      await controlledPlayer.stopPlaying?.(true, false);
      await interaction.update({ content: 'Stopping playback…', components: [] });
      requestControllerEnd(interaction.client, controlledPlayer, `Stopped by ${username}.`);
      await clearVoiceStatusBeforeLeaving(interaction.client, controlledPlayer);
    } finally {
      await controlledPlayer.destroy();
    }
    return interaction.followUp(ephemeralText(`Stopped playback, cleared ${cleared} ${cleared === 1 ? 'track' : 'tracks'}, and disconnected.`));
  }

  return null;
}

// Old private replies keep working. A refresh upgrades them to a session-bound view.
function queueAction(customId) {
  const current = /^queue:v3:(page|refresh|jump):([^:]+):([a-f0-9]{12}):(all|mine):(\d+)(?::(?:previous|next))?$/.exec(customId);
  if (current) return { action: current[1], owner: current[2], session: current[3], mine: current[4] === 'mine', page: Number(current[5]) };
  const owned = /^queue:v2:(page|refresh|jump):([^:]+):(\d+)(?::(?:previous|next))?$/.exec(customId);
  if (owned) return { action: owned[1], owner: owned[2], page: Number(owned[3]) };
  const legacy = /^queue:v1:(page|refresh|jump):(\d+)(?::(?:previous|next))?$/.exec(customId);
  return legacy && { action: legacy[1], owner: 'any', page: Number(legacy[2]) };
}

async function handleQueueComponent(interaction, { action, owner, session, mine, page }) {
  if (owner !== 'any' && interaction.user?.id !== owner) {
    return interaction.reply(ephemeralText('Only the person who opened this queue can use it.'));
  }
  const player = interaction.client.lavalink?.getPlayer(interaction.guildId);
  if (!player) {
    await interaction.update(buildEmptyQueuePayload());
    return interaction.followUp(ephemeralText('This playback session has ended. Add something with /play.'));
  }
  if (session && historySessionKey(player) !== session) {
    return interaction.reply(ephemeralText('This session has ended. Use /queue to open the current one.'));
  }
  if (!await requireSessionVisibility(interaction, player)) return;
  const view = () => privateQueuePayload(interaction.client, player, page, owner, mine);
  if (action !== 'jump') return interaction.update(view());
  if (await requireControl(interaction) !== player) return;

  const [indexText, expectedIdentity] = String(interaction.values?.[0] || '').split(':');
  const index = Number(indexText);
  const target = player.queue.tracks[index - 1];
  if (!Number.isInteger(index) || index < 1 || !target || trackIdentity(target) !== expectedIdentity || (mine && target.requester?.id !== owner)) {
    await interaction.update(view());
    return interaction.followUp(ephemeralText('The queue changed. Choose a track again.'));
  }

  await interaction.deferUpdate();
  await player.skip(index);
  if (!await requireSessionVisibility(interaction, player)) return;
  return interaction.editReply(view());
}

async function handleHistoryComponent(interaction, action, ownerId, session, page) {
  if (ownerId !== 'any' && interaction.user?.id !== ownerId) {
    return interaction.reply(ephemeralText('Only the person who opened this history can use it.'));
  }
  const existingPlayer = interaction.client.lavalink?.getPlayer(interaction.guildId);
  if (!existingPlayer || historySessionKey(existingPlayer) !== session) {
    await interaction.update({ ...buildHistoryPayload(null), components: [] });
    return interaction.followUp(ephemeralText('This playback session has ended. Open /history for the current session.'));
  }
  if (!await requireSessionVisibility(interaction, existingPlayer)) return;
  if (action !== 'replay') return interaction.update(buildHistoryPayload(existingPlayer, page, ownerId));

  const player = await requireControl(interaction);
  if (player !== existingPlayer) return;
  const [positionText, identity] = String(interaction.values?.[0] || '').split(':');
  if (!/^\d+$/.test(positionText) || !/^[a-f0-9]{12}$/.test(identity || '')) {
    return interaction.reply(ephemeralText('Choose a recent track from /history.'));
  }
  await interaction.deferUpdate();
  const result = await replayHistoryTrack(player, Number(positionText), identity);
  if (!await requireSessionVisibility(interaction, player)) return;
  await interaction.editReply(buildHistoryPayload(player, page, ownerId));
  if (result.error) return interaction.followUp(ephemeralText(result.error));
  requestRefresh(interaction.client, player);
  return interaction.followUp(ephemeralText(
    `${result.started ? 'Replaying' : 'Queued'} ${safeText(result.track.info.title, { maxLength: 180 })}${result.started ? '.' : ' to replay next.'}`
  ));
}

async function handleLyricsPage(interaction, ownerId, identity, page) {
  if (ownerId !== 'any' && interaction.user?.id !== ownerId) {
    return interaction.reply(ephemeralText('Only the person who opened these lyrics can turn the page.'));
  }
  const player = interaction.client.lavalink?.getPlayer(interaction.guildId);
  if (!await requireSessionVisibility(interaction, player)) return null;
  const track = findSessionTrack(player, identity);
  if (!track) {
    await interaction.update({ components: [] });
    return interaction.followUp(ephemeralText('That song has left the session. Use /lyrics for the current song.'));
  }
  await interaction.deferUpdate();
  const result = await trackLyrics(player.node, track);
  if (!await requireSessionVisibility(interaction, player)) return null;
  return interaction.editReply(buildLyricsPayload(track, result, page, ownerId));
}

export async function handleMessageComponent(interaction) {
  const customId = playerActionId(interaction) || '';
  if (customId.startsWith('music:v1:pick:') && interaction.isStringSelectMenu()) return pickSong(interaction);
  if (customId === 'music:v1:add' && interaction.isButton()) return openAddSong(interaction);
  if (customId === 'music:v1:start' && interaction.isButton()) return startRoomMix(interaction);
  const playerMatch = /^player:v1:(add|start|toggle|skip|back|shuffle|loop|seek|queue|refresh|stop|stop-confirm|stop-cancel|stop-save)$/.exec(customId);
  if (playerMatch) return handlePlayerComponent(interaction, playerMatch[1]);

  const favoriteMatch = /^player:v2:favorite:([a-f0-9]{12})$/.exec(customId);
  if (favoriteMatch && interaction.isButton()) return handlePlayerComponent(interaction, 'favorite', favoriteMatch[1]);

  const importMatch = /^import:v1:(confirm|cancel):([a-f0-9]{32})$/.exec(customId);
  if (importMatch && interaction.isButton()) return importMatch[1] === 'confirm' ? commitImport(interaction, importMatch[2]) : cancelImport(interaction, importMatch[2]);

  if (customId === 'player:v1:vote' || customId === 'player:v1:visualizer') return handlePlayerComponent(interaction, customId.slice(10));
  const mix = /^mixtape:(share|queue):([a-f0-9]{32}):([a-z0-9][a-z0-9 _-]{0,39})$/.exec(customId);
  if (mix && interaction.isButton()) {
    const { handleMixtape } = await import('./mixtape-card.js');
    return handleMixtape(interaction, mix[1], mix[3], mix[2]);
  }
  const ballot = /^ballot:(refresh:)?([a-f0-9]{16})$/.exec(customId);
  if (ballot && (ballot[1] ? interaction.isButton() : interaction.isStringSelectMenu())) {
    const player = await requireControl(interaction, { checkDJ: false });
    if (!player || !await requireSessionVisibility(interaction, player)) return;
    const { client, user } = interaction;
    const accepted = !ballot[1] && voteForSuggestion(player, client, user.id, ballot[2], interaction.values[0]);
    if (accepted) client.emit?.('roomVote', player.guildId);
    const current = ballot[1] ? roomBallot(player, client, user.id) : accepted && ballotSnapshot(player, client, user.id);
    if (current?.id !== ballot[2]) return interaction.update({ content: 'That ballot has closed. Open the current player for the next vote.', components: [] });
    return interaction.update(ballotMenu(current));
  }

  const helpMatch = /^help:v2:topic:([^:]+)$/.exec(customId);
  if (helpMatch && interaction.isStringSelectMenu()) {
    if (helpMatch[1] !== 'any' && interaction.user?.id !== helpMatch[1]) {
      return interaction.reply(ephemeralText('Only the person who opened this help can change topics.'));
    }
    return interaction.update(buildHelpPayload(interaction.client, interaction.values?.[0], helpMatch[1], { guildId: interaction.guildId, inviteUrl: await inviteUrlFor(interaction.client, interaction.user?.id) }));
  }

  const historyMatch = /^history:v2:(page|refresh|replay):([^:]+):([a-f0-9]{12}):(\d+)(?::(?:previous|next))?$/.exec(customId);
  if (historyMatch && (historyMatch[1] === 'replay' ? interaction.isStringSelectMenu() : interaction.isButton())) {
    return handleHistoryComponent(interaction, historyMatch[1], historyMatch[2], historyMatch[3], Number(historyMatch[4]));
  }

  const lyricsMatch = /^lyrics:v1:page:([^:]+):([a-f0-9]{12}):(\d+):(?:previous|next)$/.exec(customId);
  if (lyricsMatch && interaction.isButton()) return handleLyricsPage(interaction, lyricsMatch[1], lyricsMatch[2], Number(lyricsMatch[3]));

  const queue = queueAction(customId);
  if (queue && (queue.action === 'jump' ? interaction.isStringSelectMenu() : interaction.isButton())) return handleQueueComponent(interaction, queue);
  return null;
}

export async function handleModalSubmit(interaction) {
  if (interaction.customId.startsWith('music:v1:submit:')) return submitSong(interaction);
  if (interaction.customId === SESSION_MIX_MODAL_ID) {
    const [{ saveMix }, { mixKey }] = await Promise.all([import('../commands/mix.js'), import('./library-actions.js')]);
    return saveMix(interaction, mixKey(interaction.fields.getTextInputValue('name')), { session: true, preview: true });
  }
  const match = /^player:v1:seek-submit:([a-f0-9]{12})$/.exec(interaction.customId || '');
  if (!match) return null;

  const player = await requireControl(interaction);
  if (!player) return null;
  const track = player.queue.current;
  if (!track || trackIdentity(track) !== match[1]) {
    return interaction.reply(ephemeralText('The track changed; open Seek again.'));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!player.queue.current || trackIdentity(player.queue.current) !== match[1]) {
    return interaction.editReply(textPayload('The track changed; open Seek again.'));
  }
  const result = await seekToTimestamp(player, interaction.fields.getTextInputValue('timestamp'));
  if (result.error) return interaction.editReply(textPayload(result.error));

  await directControlPresentation(interaction, player, { presence: true });
  // Same-channel replies carry no link: the controller is right there, and its id may be mid-replacement.
  return interaction.editReply(textPayload(withControllerLink(`Jumped to ${formatDuration(result.position)}.`, interaction, player)));
}
