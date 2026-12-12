import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { handleMessageComponent } from '../src/utils/components.js';
import { trackReference } from '../src/utils/library.js';
import { beginRadioTurn, fillRadioQueue, radioState, refreshSuggestions, roomBallot, setRadio } from '../src/utils/radio.js';
import { setSleepTimer } from '../src/utils/sleep-timer.js';
import { resetControllers, showStatus } from '../src/utils/player-controller.js';
import { track } from './fixtures.js';
import { deferred, portalFixture } from './portal-fixtures.js';

function audience(f) {
  f.client.user = { id: '999', bot: true };
  f.guild.voiceStates = { cache: new Map([...f.members].map(([id, member]) => [id, { id, member, channelId: '300' }])) };
}

async function room(t, options) {
  const f = await portalFixture(t, options);
  audience(f);
  f.player.queue.tracks = [];
  f.player.search = async () => ({ loadType: 'playlist', tracks: ['pick0000001', 'pick0000002', 'pick0000003'].map(id => track(id)) });
  setRadio(f.player, true);
  await refreshSuggestions(f.player, f.client, { random: () => 0 });
  await f.library.updateGuild('100', guild => { guild.settings.djRoleId = '500'; });
  return f;
}

async function click(f, customId, value, id = '200') {
  let payload;
  await handleMessageComponent({
    client: f.client, guild: f.guild, guildId: f.guild.id, user: f.users.get(id), member: f.members.get(id),
    customId, values: [value], isButton: () => !value, isStringSelectMenu: () => !!value,
    reply(result) { payload = result; }, update(result) { payload = result; },
  });
  return payload;
}

function vote(ballot, index) {
  return { command: 'room', subcommand: 'vote', options: { ballot: ballot.id }, expectedTrackId: ballot.choices[index].trackId };
}

test('Discord and portal listeners share one changeable vote per turn, independent of playback edits', async t => {
  const f = await room(t);
  const initial = (await f.request()).body;
  const { ballot, suggestions } = initial.session;
  assert.ok(ballot);
  assert.equal(initial.session.canControl, false);
  assert.deepEqual(ballot.choices, suggestions.map(song => ({ trackId: song.id, votes: 0, selected: false })));
  const first = await f.command(vote(ballot, 0));
  assert.equal(first.status, 200);
  assert.equal(first.body.snapshot.revision, initial.revision);
  assert.equal(first.body.snapshot.session.ballot.choices[0].selected, true);
  const other = await f.command(vote(ballot, 2), { actor: '201' });
  assert.deepEqual(other.body.snapshot.session.ballot.choices.map(c => [c.votes, c.selected]), [[1, false], [0, false], [1, true]]);
  const dialog = await click(f, 'player:v1:vote');
  assert.equal(dialog.flags, MessageFlags.Ephemeral);
  const menu = dialog.components[0].toJSON().components[0];
  assert.equal(menu.options[0].default, true);
  const firstRead = (await f.request('/v1/changes?instance=&after=')).body;
  const cursor = (await f.request(`/v1/changes?instance=${firstRead.instanceId}&after=${firstRead.sequence}`)).body;
  assert.equal(cursor.reset, false);
  const changed = await click(f, menu.custom_id, menu.options[2].value);
  assert.equal(changed.components[0].toJSON().components[0].options[2].default, true);
  assert.match(changed.content, /pick0000003/);
  const wake = (await f.request(`/v1/changes?instance=${cursor.instanceId}&after=${cursor.sequence}`)).body;
  assert.deepEqual(wake.guildIds, ['100']);
  const updated = (await f.request()).body;
  assert.equal(updated.revision, initial.revision);
  assert.deepEqual(updated.session.ballot.choices.map(c => [c.votes, c.selected]), [[0, false], [0, false], [2, true]]);
  assert.equal(f.library.readGuild('100').activity.length, 0);
  const current = f.player.queue.current;
  f.player.queue.current = null;
  assert.equal(await fillRadioQueue(f.player, current, f.client), true);
  assert.equal(f.player.queue.tracks[0].info.identifier, 'pick0000003');
});

test('votes require live voice and visibility, expire on a new turn and never claim a queued request', async t => {
  const f = await room(t);
  const { ballot } = (await f.request()).body.session;
  assert.ok(ballot);
  const body = vote(ballot, 1);
  for (const changed of [{ options: { ballot: 'bad' } }, { expectedTrackId: undefined }, { options: { ...body.options, actor: '201' } }]) {
    assert.equal((await f.command({ ...body, ...changed })).status, 400);
  }
  assert.equal((await f.command({ ...body, expectedTrackId: '0'.repeat(24) })).status, 409);
  f.members.get('200').voice.channel = null;
  assert.equal((await f.request()).body.session.ballot, null);
  assert.equal((await f.command(body)).status, 403);
  f.members.get('200').voice.channel = f.channels.get('300');
  f.channels.get('400').hidden.add('200');
  assert.equal((await f.request()).body.session.ballot, null);
  assert.equal((await f.command(body)).status, 403);
  f.channels.get('400').hidden.clear();
  f.player.queue.tracks.push(track('human000001'));
  assert.equal((await f.command(body)).status, 409);
  assert.equal((await f.request()).body.session.ballot, null);
  f.player.queue.tracks.pop();
  beginRadioTurn(f.player);
  assert.equal((await f.command(body)).status, 409);
  assert.ok((await f.request()).body.session.ballot.choices.every(c => c.votes === 0));
});

test('stop after this song closes voting on a song that would never play', async t => {
  const f = await room(t);
  const ballot = roomBallot(f.player, f.client);
  assert.ok(ballot);
  setSleepTimer(f.player, { afterTrack: true, onFire() {} });
  assert.equal(roomBallot(f.player, f.client), null);
  assert.equal((await f.request()).body.session.ballot, null);
});

test('an unavailable player refuses a previously open ballot even with its audio node connected', async t => {
  const f = await room(t);
  t.after(resetControllers);
  const { ballot } = (await f.request()).body.session;
  await showStatus(f.client, f.player, 'unavailable', 'Playback failed');
  assert.equal((await f.request()).body.session.ballot, null);
  assert.equal((await f.command(vote(ballot, 0))).status, 409);
  assert.equal(roomBallot(f.player, f.client), null);
});

test('a slow voice check for a vote cannot block Pause, and a later turn rejects that vote', async t => {
  const entered = deferred(), release = deferred();
  let hold = false;
  const f = await room(t, { memberFetch: async id => {
    if (hold && id === '200') { entered.resolve(); await release.promise; }
  } });
  const { ballot } = (await f.request()).body.session;
  hold = true;
  const pending = f.command(vote(ballot, 0));
  try {
    await Promise.race([entered.promise, pending.then(() => assert.fail('vote skipped its fresh authority check'))]);
    const pause = await f.command({ command: 'pause' }, { actor: '201', signal: AbortSignal.timeout(3000) });
    assert.equal(pause.status, 200);
    assert.equal(f.player.paused, true);
    beginRadioTurn(f.player);
  } finally { release.resolve(); }
  assert.equal((await pending).status, 409);
  assert.ok(roomBallot(f.player, f.client).choices.every(c => !c.votes));
});

test('a full voice channel still accepts requests while the bot occupies the last slot and can speak', async t => {
  const f = await portalFixture(t);
  f.client.user = f.me.user;
  const voice = f.channels.get('300');
  Object.assign(voice, { full: true, viewable: true, joinable: false });
  f.player.connected = true;
  assert.equal((await f.request()).body.session.canAdd, true);
  voice.speakable = false;
  assert.equal((await f.request()).body.session.canAdd, false);
  voice.speakable = true;
  voice.botWritable = false;
  assert.equal((await f.request()).body.session.canAdd, false);
});

test('private Discord queue controls check both original channels on every read', async t => {
  const f = await portalFixture(t);
  for (const id of ['player:v1:queue', 'queue:v2:refresh:200:0', 'queue:v1:page:0']) {
    for (const channel of ['300', '400']) {
      f.channels.get(channel).hidden.add('200');
      const denied = await click(f, id);
      assert.match(denied.content || '', /not visible/);
      assert.doesNotMatch(JSON.stringify(denied), /Song |encoded-/);
      f.channels.get(channel).hidden.clear();
    }
  }
});

const start = (snapshot, query) => ({ command: 'room', subcommand: 'start', expectedRevision: snapshot.revision,
  options: { voice: '300', ...(query && { query }) } });

test('the portal starts from a favorite that everyone can see, without exposing personal seeds', async t => {
  const f = await portalFixture(t, { idle: true });
  audience(f);
  f.channels.get('301').hidden.add('201');
  const scopes = [];
  f.client.stats = { available: true, voiceChannelIds: () => ['300', '301'], serverFavorites(id, { visibleChannelIds }) {
    scopes.push(visibleChannelIds);
    return { onRepeat: [{ track: trackReference(track('roompick000')) }] };
  } };
  const snapshot = (await f.request()).body;
  assert.equal(snapshot.session.canStartMix, true);
  const before = f.channelReads.length;
  const result = await f.command(start(snapshot));
  assert.equal(result.status, 200);
  assert.equal(f.channelReads.slice(before).filter(read => read.id === '301').length, 2, 'check other channels once before and once after lookup');
  assert.ok(scopes.length >= 2);
  assert.ok(scopes.every(ids => ids.length === 1 && ids[0] === '300'));
  assert.equal(result.body.snapshot.session.canStartMix, false);
  assert.match(result.body.snapshot.session.current.title, /roompick000/);
  assert.equal(radioState(f.manager.getPlayer('100')).enabled, true);
  assert.equal((await f.command(start(snapshot))).status, 409);
  assert.equal(f.calls.filter(action => action === 'add').length, 1);
});

test('an unknown audience or missing stats asks for one chosen recording without creating a session', async t => {
  const f = await portalFixture(t, { idle: true });
  audience(f);
  const snapshot = (await f.request()).body;
  const result = await f.command(start(snapshot));
  assert.equal(result.status, 200);
  assert.match(result.body.message, /choose.*song/i);
  assert.equal(f.manager.getPlayer('100'), undefined);
  f.guild.voiceStates.cache.delete('200');
  f.client.stats = { available: true, voiceChannelIds: () => ['300'],
    serverFavorites() { assert.fail('incomplete voice states cannot authorize a shared favorite'); } };
  const incomplete = await f.command(start(snapshot));
  assert.equal(incomplete.status, 200);
  assert.match(incomplete.body.message, /choose.*song/i);
  const manual = await f.command(start(snapshot, 'https://www.youtube.com/watch?v=chosen00001'));
  assert.equal(manual.status, 200);
  assert.match(manual.body.snapshot.session.current.title, /chosen00001/);
  assert.equal(manual.body.snapshot.session.radio, true);
});

test('a chosen playlist never fills the queue or arms autoplay as a single opening song', async t => {
  const f = await portalFixture(t, { idle: true, search: async () => ({ loadType: 'playlist', tracks: [track('opening0001'), track('opening0002')] }) });
  const result = await f.command(start((await f.request()).body, 'a playlist'));
  assert.match(result.body.message, /one starting song/i);
  assert.equal(f.manager.getPlayer('100'), undefined);
  assert.ok(!f.calls.includes('add'));
});

test('the portal mix is bound to an idle room and rechecks DJ access after slow lookup', async t => {
  const entered = deferred(), finish = deferred();
  const f = await portalFixture(t, { idle: true, search: async () => {
    entered.resolve(); await finish.promise; return { loadType: 'track', tracks: [track('chosensong1')] };
  } });
  audience(f);
  const snapshot = (await f.request()).body;
  const body = start(snapshot, 'a song');
  assert.equal(snapshot.session.canStartMix, true);
  assert.equal((await f.command({ ...body, expectedRevision: undefined })).status, 400);
  assert.equal((await f.command(start(snapshot, 'file:///bad'))).status, 400);
  assert.equal((await f.command(start(snapshot, 'autocomplete:test:abcdefabcdef'))).status, 400);
  f.members.get('200').voice.channel = f.channels.get('301');
  assert.equal((await f.command(body)).status, 409);
  f.members.get('200').voice.channel = f.channels.get('300');
  await f.library.updateGuild('100', guild => { guild.settings.djRoleId = '500'; });
  assert.equal((await f.request()).body.session.canStartMix, false);
  assert.equal((await f.command(start((await f.request()).body, 'a song'))).status, 403);
  f.members.get('200').roles.cache.set('500', f.roles.get('500'));
  const waiting = f.command(start((await f.request()).body, 'a song'));
  await Promise.race([entered.promise, waiting.then(() => assert.fail('did not wait for lookup'))]);
  f.members.get('200').roles.cache.clear();
  finish.resolve();
  assert.equal((await waiting).status, 403);
  assert.equal(f.manager.getPlayer('100'), undefined);
  assert.ok(!f.calls.includes('add'));
});

test('a new listener who cannot see the automatic opener cancels the selection before the queue write', async t => {
  const entered = deferred(), finish = deferred();
  const f = await portalFixture(t, { idle: true, search: async () => {
    entered.resolve(); await finish.promise; return { loadType: 'track', tracks: [track('roompick000')] };
  } });
  audience(f);
  const state = f.guild.voiceStates.cache.get('201');
  state.channelId = '301';
  f.members.get('201').voice.channel = f.channels.get('301');
  f.channels.get('301').hidden.add('201');
  f.client.stats = { available: true, voiceChannelIds: () => ['301'],
    serverFavorites: () => ({ onRepeat: [{ track: trackReference(track('roompick000')) }] }) };
  const pending = f.command(start((await f.request()).body));
  await Promise.race([entered.promise, pending.then(() => assert.fail('did not look up the seed'))]);
  state.channelId = '300';
  f.members.get('201').voice.channel = f.channels.get('300');
  finish.resolve();
  const result = await pending;
  assert.doesNotMatch(JSON.stringify(result.body), /roompick000/);
  assert.equal(f.manager.getPlayer('100'), undefined);
  assert.ok(!f.calls.includes('add'));
});

test('the private Discord ballot refreshes totals and never transfers an old pick to a new turn', async t => {
  const f = await room(t);
  const dialog = await click(f, 'player:v1:vote');
  const refresh = dialog.components[1].toJSON().components[0].custom_id;
  const { ballot } = (await f.request()).body.session;
  assert.equal((await f.command(vote(ballot, 2), { actor: '201' })).status, 200);
  const updated = await click(f, refresh);
  assert.match(updated.components[0].toJSON().components[0].options[2].description, /1 vote/);
  beginRadioTurn(f.player);
  const closed = await click(f, refresh);
  assert.deepEqual(closed.components, []);
  assert.match(closed.content, /closed/);
});
