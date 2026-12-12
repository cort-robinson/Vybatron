import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, MessageFlags } from 'discord.js';
import { playQuery } from '../src/commands/play.js';
import { loadCommands } from '../src/commands/index.js';
import { radioState } from '../src/utils/radio.js';
import { LIBRARY_LIMITS, trackReference } from '../src/utils/library.js';
import { portalFixture } from './portal-fixtures.js';
import { track } from './fixtures.js';

let interactionNumber = 0;

async function discord(t, options = {}) {
  const f = await portalFixture(t, { idle: true, ...options });
  f.guild.voiceStates = { cache: new Map([...f.members].map(([id, member]) => [id, { channelId: member.voice.channel.id, member }])) };
  f.client.user = { id: '999', bot: true };
  await loadCommands(f.client);
  const dispatch = f.client.listeners('interactionCreate')[0];
  async function use(id, { kind = 'button', actor = '200', query, value } = {}) {
    let result;
    const interaction = {
      id: String(++interactionNumber), client: f.client, guild: f.guild, guildId: f.guild.id, channelId: '400',
      member: f.members.get(actor), user: f.users.get(actor),
      customId: id, values: [value], fields: { getTextInputValue: () => query },
      commandName: kind === 'slash' ? 'mix' : undefined, options: { getSubcommand: () => 'start' },
      isAutocomplete: () => false, isModalSubmit: () => kind === 'modal', isMessageComponent: () => ['button', 'select'].includes(kind),
      isChatInputCommand: () => kind === 'slash', isButton: () => kind === 'button', isStringSelectMenu: () => kind === 'select',
      deferUpdate() { this.deferred = true; },
      deferReply(payload) { this.deferred = true; this.ephemeral = payload.flags === MessageFlags.Ephemeral; },
      reply(payload) { assert.ok(!this.deferred); this.replied = true; result = payload; },
      editReply(payload) { assert.ok(this.deferred); result = payload; },
      followUp(payload) { this.followedUp = true; result = payload; },
      showModal(modal) { assert.ok(!this.deferred); result = modal.toJSON(); },
    };
    await dispatch(interaction);
    return { result, interaction };
  }
  return { ...f, use, startMix: () => use(undefined, { kind: 'slash' }) };
}

test('a listener can privately choose and queue a specific recording from the player', async t => {
  const f = await discord(t, { idle: false, search: () => ({ loadType: 'search', tracks: [track('firstresult'), track('nextversion')] }) });
  await f.library.updateGuild('100', guild => { guild.settings.djRoleId = '500'; });
  const { result: modal } = await f.use('player:v1:add');
  const { result: choices, interaction } = await f.use(modal.custom_id, { kind: 'modal', query: 'find both versions' });
  assert.equal(interaction.ephemeral, true);
  const menu = choices.components[0].toJSON().components[0];
  assert.equal(menu.options.length, 2);
  const pick = { kind: 'select', value: menu.options[1].value };
  assert.match((await f.use(menu.custom_id, { ...pick, actor: '201' })).result.content, /your own recording/);
  const size = f.player.queue.tracks.length;
  const [{ result: added }, duplicate] = await Promise.all([f.use(menu.custom_id, pick), f.use(menu.custom_id, pick)]);
  assert.match(duplicate.result.content, /already used|expired/);
  assert.equal(f.player.queue.tracks.length, size + 1);
  assert.equal(f.player.queue.tracks.at(-1).info.identifier, 'nextversion');
  assert.match(added.content, /Plays after.*01234567890/);
  assert.equal(radioState(f.player).enabled, false);
  assert.match((await f.startMix()).result.content, /DJ role/);
});

test('an empty-history mix asks for a starting song, rechecks voice and preserves an active session', async t => {
  const f = await discord(t);
  const { result: modal } = await f.startMix();
  assert.equal(modal.title, 'Choose a starting song');
  const seed = { kind: 'modal', query: 'https://www.youtube.com/watch?v=openingsong' };
  f.members.get('200').voice.channel = f.channels.get('301');
  assert.match((await f.use(modal.custom_id, seed)).result.content, /voice session changed/);
  assert.equal(f.manager.getPlayer('100'), undefined);
  f.members.get('200').voice.channel = f.channels.get('300');
  const { result } = await f.use(modal.custom_id, seed);
  assert.match(result.content, /Starting.*openingsong.*Autoplay/);
  const player = f.manager.getPlayer('100');
  assert.equal(player.queue.current.info.identifier, 'openingsong');
  assert.equal(radioState(player).enabled, true);
  assert.match((await f.startMix()).result.content, /already going/);
  assert.equal(player.queue.tracks.length, 0);
});

test('/mix start privately acknowledges a favorite visible to the whole room', async t => {
  const f = await discord(t);
  const channelsRead = [];
  f.channels.get('301').hidden.add('201');
  f.client.stats = {
    available: true, voiceChannelIds: () => ['300', '301'],
    serverFavorites(guildId, { visibleChannelIds }) {
      channelsRead.push(visibleChannelIds);
      return { onRepeat: [{ track: trackReference(track('onrepeat123')) }] };
    },
  };
  const { result, interaction } = await f.startMix();
  assert.equal(interaction.ephemeral, true);
  assert.match(result.content, /Starting.*onrepeat123.*Autoplay/);
  assert.ok(channelsRead.length >= 2);
  assert.ok(channelsRead.every(ids => ids.length === 1 && ids[0] === '300'));
  assert.equal(radioState(f.manager.getPlayer('100')).enabled, true);
});

test('the Stop button checks DJ access and asks for confirmation', async t => {
  const f = await discord(t, { idle: false });
  await f.library.updateGuild('100', guild => { guild.settings.djRoleId = '500'; });
  assert.match((await f.use('player:v1:stop')).result.content, /DJ role/);
  assert.match((await f.use('player:v1:stop', { actor: '201' })).result.content, /Stop playback, clear/);
  assert.equal(f.player.playing, true);
});

test('an unresolved room member keeps private history out of the opening song', async t => {
  const f = await discord(t);
  f.guild.voiceStates.cache.set('404', { channelId: '300', member: null });
  f.client.stats = { available: true, voiceChannelIds: () => ['301'], serverFavorites() { assert.fail('unknown audience'); } };
  assert.equal((await f.startMix()).result.title, 'Choose a starting song');
});

test('an unavailable automatic opener never echoes the catalog link in Discord', async t => {
  const f = await discord(t, { search: () => ({ loadType: 'empty', tracks: [] }) });
  f.client.stats = { available: true, voiceChannelIds: () => ['300'],
    serverFavorites: () => ({ onRepeat: [{ track: trackReference(track('opening0001')) }] }) };
  const { result } = await f.startMix();
  assert.match(result.content, /Choose a starting song/);
  assert.doesNotMatch(result.content, /opening0001|https:/);
  assert.equal(f.manager.getPlayer('100'), undefined);
});

test('a full voice channel accepts requests when the bot already occupies a slot and can still speak', async t => {
  const f = await discord(t, { idle: false });
  const voice = f.channels.get('300');
  Object.assign(voice, { full: true, joinable: false, viewable: true });
  const { result: modal } = await f.use('player:v1:add');
  assert.equal(modal.title, 'Add a song');
  const request = { kind: 'modal', query: 'https://www.youtube.com/watch?v=openingsong' };
  assert.match((await f.use(modal.custom_id, request)).result.content, /Added.*openingsong/);
  voice.speakable = false;
  assert.match((await f.use('player:v1:add')).result.content, /Speak permission/);
  f.player.connected = false;
  assert.match((await f.use('player:v1:add')).result.content, /can’t join/);
});

for (const source of ['hidden channel', 'private thread']) test(`/play confirms the position without revealing a title from a ${source}`, async t => {
  const f = await discord(t, { idle: false });
  if (source === 'private thread') f.channels.get('400').type = ChannelType.PrivateThread;
  else f.channels.get('400').hidden.add('200');
  f.player.queue.tracks.at(-1).info.title = 'Private queued title';
  let reply;
  await playQuery({
    client: f.client, guild: f.guild, guildId: '100', channelId: '401',
    member: f.members.get('200'), user: f.users.get('200'), commandName: 'play',
    deferReply() { this.deferred = true; },
    editReply(payload) { reply = payload; },
  }, 'https://www.youtube.com/watch?v=openingsong');
  assert.match(reply.content, /openingsong.*queue position 3/);
  assert.doesNotMatch(reply.content, /Private queued title|Plays after/);
});

test('losing DJ access replaces the private mix picker with the rejection', async t => {
  const f = await discord(t, { search: () => ({ loadType: 'search', tracks: [track('firstresult')] }) });
  const { result: modal } = await f.startMix();
  const { result: choices } = await f.use(modal.custom_id, { kind: 'modal', query: 'find a recording' });
  const menu = choices.components[0].toJSON().components[0];
  await f.library.updateGuild('100', guild => { guild.settings.djRoleId = '500'; });
  const { result, interaction } = await f.use(menu.custom_id, { kind: 'select', value: menu.options[0].value });
  assert.match(result.content, /DJ role/);
  assert.ok(!interaction.followedUp);
  assert.equal(f.manager.getPlayer('100'), undefined);
});

test('a full queue replaces the private picker status with an error', async t => {
  const f = await discord(t, { idle: false, search: () => ({ loadType: 'search', tracks: [track('firstresult')] }) });
  const { result: modal } = await f.use('player:v1:add');
  const { result: choices } = await f.use(modal.custom_id, { kind: 'modal', query: 'find a recording' });
  const menu = choices.components[0].toJSON().components[0];
  f.player.queue.tracks.length = LIBRARY_LIMITS.queue;
  const { result, interaction } = await f.use(menu.custom_id, { kind: 'select', value: menu.options[0].value });
  assert.ok(!interaction.followedUp);
  assert.deepEqual(result.components, []);
  assert.match(JSON.stringify(result), /queue holds at most/i);
});

test('empty Discord views open a song picker or start the room with a private reply', async t => {
  const f = await discord(t);
  const { execute: queue } = await import('../src/commands/queue.js');
  const { execute: nowPlaying } = await import('../src/commands/nowplaying.js');
  const { execute: help } = await import('../src/commands/help.js');
  const { buildPlayerPayload } = await import('../src/utils/messages.js');
  for (const execute of [queue, nowPlaying, help]) {
    let result;
    await execute({ client: f.client, guild: f.guild, guildId: f.guild.id, user: f.users.get('200'), member: f.members.get('200'),
      options: { getString: () => 'start' }, reply(payload) { result = payload; } });
    assert.equal(result.flags, MessageFlags.Ephemeral);
    const ids = result.components.flatMap(row => row.toJSON().components.map(item => item.custom_id));
    assert.ok(ids.includes('music:v1:add') && ids.includes('music:v1:start'));
  }
  assert.equal((await f.use('music:v1:add')).result.title, 'Add a song');
  assert.equal((await f.use('music:v1:start')).result.title, 'Choose a starting song');
  f.client.stats = { available: true, voiceChannelIds: () => ['300'],
    serverFavorites: () => ({ onRepeat: [{ track: trackReference(track('openingsong')) }] }) };
  const { result, interaction } = await f.use('music:v1:start');
  assert.equal(interaction.ephemeral, true);
  assert.match(result.content, /Starting.*openingsong.*Autoplay/);
  const player = f.manager.getPlayer('100');
  assert.match((await f.use('music:v1:start')).result.content, /already going/);
  player.queue.current = null;
  player.playing = false;
  const finished = buildPlayerPayload(player, { state: 'queue-finished' });
  assert.deepEqual(finished.components.flatMap(row => row.toJSON().components.map(item => item.custom_id).filter(Boolean)), ['player:v1:add', 'player:v1:start']);
  assert.equal((await f.use('player:v1:start')).interaction.ephemeral, true);
});
