import { test, expect, type Page } from './test';
import AxeBuilder from '@axe-core/playwright';
import { mockPortal, gotoSession, streamAction, suggestedTracks } from './fixtures';

async function idleRoom(page: Page) {
  const f = await mockPortal(page);
  Object.assign(f.state.snapshot.session, { status: 'idle', viewerVoice: { id: '300', name: 'General' }, current: null,
    queue: [], listeners: [], voiceChannel: null, textChannel: null, canVote: false, canControl: false, canStartMix: true });
  return f;
}

async function votingRoom(page: Page) {
  const f = await mockPortal(page, { basic: true });
  const picks = suggestedTracks();
  const choices = picks.map((song, i) => ({ trackId: song.id, votes: i, selected: false }));
  const ballot = { id: 'b'.repeat(16), choices };
  Object.assign(f.state.snapshot.session, { suggestions: picks, queue: [], radio: true, ballot });
  return { ...f, picks: [...picks], ballot };
}

test('an idle listener sees the voice channel and can start with a specific search result', async ({ page }) => {
  const f = await idleRoom(page);
  await page.goto('/');
  await expect(page.getByText('Ready to listen · General', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Pick first song' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a starting song' });
  const input = dialog.getByRole('searchbox');
  await expect(input).toBeFocused();
  await input.fill('Midnight City');
  await dialog.getByRole('button', { name: 'Start with Midnight City' }).click();
  await expect(dialog).toBeHidden();
  expect(f.commands).toEqual([{ command: 'room', subcommand: 'start', expectedRevision: 'revision-1',
    options: { voice: '300', query: 'https://example.com/music/midnight-city' } }]);
  await expect(page.getByRole('button', { name: 'Start room mix' })).toHaveCount(0);
});

test('an empty room without a shared favorite opens the song picker after one request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await idleRoom(page);
  await gotoSession(page);
  const start = page.getByRole('button', { name: 'Start room mix' });
  const release = f.holdCommands();
  await start.click();
  await expect.poll(() => f.commands.length).toEqual(1);
  await expect(page.locator('.room-start .primary')).toBeDisabled();
  release();
  const dialog = page.getByRole('dialog', { name: 'Choose a starting song' });
  await expect(dialog).toBeVisible();
  expect(f.commands).toEqual([{ command: 'room', subcommand: 'start', options: { voice: '300' }, expectedRevision: 'revision-1' }]);
  const input = dialog.getByRole('searchbox');
  await input.fill('https://www.youtube.com/watch?v=abcdefghijk');
  await streamAction(page, 'disconnect');
  await expect(dialog.getByRole('button', { name: 'Start with this link' })).toBeDisabled();
  await expect(input).toHaveValue('https://www.youtube.com/watch?v=abcdefghijk');
  await streamAction(page, 'reconnect', f.state.snapshot);
  await dialog.getByRole('button', { name: 'Start with this link' }).click();
  await expect(dialog).toBeHidden();
  expect(f.commands[1].options?.query).toBe('https://www.youtube.com/watch?v=abcdefghijk');
});

test('a room picker respects changing access and never overwrites the ordinary search draft', async ({ page }) => {
  const f = await idleRoom(page);
  await page.goto('/');
  const add = page.getByRole('button', { name: 'Add music', exact: true }).first();
  await add.click();
  const input = page.getByRole('searchbox', { name: 'Music search' });
  await input.fill('listen later');
  await input.press('Escape');
  await page.getByRole('button', { name: 'Pick first song' }).click();
  await expect(input).toHaveValue('');
  await input.fill('Midnight City');
  await expect(page.getByRole('button', { name: 'Start with Midnight City' })).toBeVisible();
  f.state.snapshot.session.canStartMix = false;
  await streamAction(page, 'reconnect', f.state.snapshot);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start room mix' })).toHaveCount(0);
  await add.click();
  await expect(input).toHaveValue('listen later');
  expect(f.commands).toHaveLength(0);
});

test('listeners can change one vote across Home and Queue, and requests take priority', async ({ page }) => {
  const f = await votingRoom(page);
  await page.goto('/');
  const vote = page.getByRole('button', { name: /^Vote for City Lights / });
  await expect(vote).toHaveAttribute('aria-pressed', 'false');
  await vote.click();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  expect(f.commands[0]).toEqual({ command: 'room', subcommand: 'vote', options: { ballot: f.ballot.id }, expectedTrackId: f.picks[0].id });
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  const other = page.getByRole('button', { name: /^Vote for Low Tide / });
  await other.click();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(other).toContainText('2 votes');
  await expect(vote).toContainText('0 votes');
  expect(f.commands[1].expectedTrackId).toBe(f.picks[1].id);
  await page.getByRole('button', { name: 'Suggestion options for City Lights' }).click();
  await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
  await expect(vote).toHaveCount(0);
  expect(f.commands[2]).toEqual({ command: 'radio', subcommand: 'promote', options: { position: 1 }, expectedTrackId: f.picks[0].id });
});

test('a closed ballot refreshes without retrying the vote or dropping playback changes', async ({ page }) => {
  const f = await votingRoom(page);
  f.state.snapshot.session.canControl = true;
  await gotoSession(page);
  const release = f.holdCommands();
  f.conflictNext();
  await page.getByRole('button', { name: /^Vote for City Lights / }).click();
  await expect.poll(() => f.commands.length).toBe(1);
  await page.getByRole('button', { name: 'Pause playback', exact: true }).first().click();
  await expect.poll(() => f.commands.map(item => item.command)).toEqual(['room', 'pause']);
  f.state.snapshot.session.ballot = null;
  release();
  await expect(page.getByText(/vote closed|choices changed/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vote for City Lights' })).toHaveCount(0);
  expect(f.commands).toHaveLength(2);
});

test('Listening Wall on TV previews the vote and opens it from the remote', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem('vybertron.skin', 'wall'));
  const f = await votingRoom(page);
  await page.goto('/?tv=1');
  const tv = page.getByTestId('tv-home');
  await expect(tv).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(tv.getByRole('button', { name: 'Browse' })).toBeInViewport({ ratio: 1 });
  const open = tv.getByRole('button', { name: 'Vote on the next song' });
  await expect(tv.locator('.queue-filmstrip')).toContainText('City Lights');
  await open.focus();
  await page.keyboard.press('Enter');
  const vote = page.getByRole('dialog').getByRole('button', { name: /^Vote for City Lights / });
  await expect(vote).toBeVisible();
  await vote.focus();
  await page.keyboard.press('Enter');
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  expect(f.commands.map(item => item.subcommand)).toEqual(['vote']);
});

test('My requests and local queue search keep absolute positions and never call the catalog', async ({ page }) => {
  const f = await mockPortal(page);
  const s = f.state.snapshot.session;
  const many = Array.from({ length: 110 }, (_, index) => ({ ...s.queue[index % 4], title: `Song ${index + 1}`,
    requestedBy: s.queue[index % 2].requestedBy }));
  s.queue = many;
  await gotoSession(page);
  const mine = page.getByRole('button', { name: 'My requests (55)', exact: true });
  await mine.click();
  const rows = page.locator('.queue .track-row');
  await expect(rows).toHaveCount(50);
  await expect(rows.first().locator('.track-index')).toHaveText('2');
  await expect(page.locator('.queue .drag-handle[draggable=true]')).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: 'Find in queue' });
  await search.fill('  SONG 108 ');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('.queue .heading-line')).toContainText('1 of 110 songs');
  await expect(rows.first().locator('.track-index')).toHaveText('108');
  await rows.first().getByRole('button', { name: 'Song options for Song 108' }).click();
  await page.getByRole('button', { name: 'Remove from queue', exact: true }).click();
  await expect(page.getByText('No matching songs')).toBeVisible();
  expect(f.commands[0]).toEqual({ command: 'remove', options: { position: 108 }, expectedRevision: 'revision-1' });
  await search.fill('Jordan');
  await expect(rows).toHaveCount(0);
  await page.getByRole('button', { name: /My requests/ }).click();
  await expect(rows).toHaveCount(50);
  await page.getByRole('button', { name: 'Clear queue search' }).click();
  await expect(rows.first().locator('.drag-handle')).toHaveAttribute('draggable', 'true');
  expect(f.requests.some(url => url.includes('/search'))).toBe(false);
});

test('personal wait estimates use every preceding song, playback speed and the sleep timer', async ({ page }) => {
  const f = await mockPortal(page);
  const s = f.state.snapshot.session;
  s.playbackRate = 2;
  await page.goto('/');
  const next = page.getByRole('button', { name: /Your next request/ });
  await expect(next).toContainText('Slow Motion');
  await expect(next).toContainText('#2');
  await expect(next).toContainText('in about 3 min');
  await next.click();
  const mine = page.getByRole('button', { name: /My requests/ });
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  const wait = page.locator('.queue-tools');
  await expect(wait).toContainText('in about 3 min');
  for (const change of [{ status: 'paused' }, { status: 'playing', repeat: 'track' }, { repeat: 'off', sleep: { mode: 'track' } }, { sleep: { mode: 'time', endsAt: Date.now() + 60_000 } }, { sleep: null, starting: true }]) {
    Object.assign(s, change);
    await streamAction(page, 'reconnect', f.state.snapshot);
    await expect(wait).not.toContainText('in about');
  }
  s.starting = false;
  s.queue[0].isStream = true;
  await streamAction(page, 'reconnect', f.state.snapshot);
  await expect(wait).not.toContainText('in about');
  s.queue[0].isStream = false;
  await streamAction(page, 'reconnect', f.state.snapshot);
  await expect(wait).toContainText('in about');
});

for (const [skin, width] of [['overdrive', 320], ['sleeve-light', 1280]] as const) {
  test(`room controls fit and pass accessibility checks in ${skin} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(value => localStorage.setItem('vybertron.skin', value), skin);
    const f = await mockPortal(page);
    const s = f.state.snapshot.session;
    const inspect = async (selector: string) => {
      const region = page.locator(selector).first();
      await expect(region).toBeVisible();
      const overflow = await region.evaluate(el => {
        const { left, right } = el.getBoundingClientRect();
        return [...el.querySelectorAll('button,input')].filter(control => {
          const rect = control.getBoundingClientRect();
          return rect.width && (rect.left < left - 1 || rect.right > right + 1);
        }).map(control => control.getAttribute('aria-label') || control.textContent);
      });
      expect(overflow, selector).toEqual([]);
      expect(await region.evaluate(el => el.scrollWidth - el.clientWidth), selector).toBeLessThanOrEqual(1);
      expect((await new AxeBuilder({ page }).include(selector).analyze()).violations).toEqual([]);
    };
    s.queue = [...s.queue, ...s.queue];
    s.queue[1].title = 'A very long title '.repeat(12);
    await page.goto('/');
    await inspect('.room-next-list');
    await page.getByRole('button', { name: /Your next request/ }).click();
    await inspect('.queue-tools');
    const picks = [...suggestedTracks(), s.queue[1]];
    Object.assign(s, { queue: [], suggestions: picks, radio: true,
      ballot: { id: 'a'.repeat(16), choices: picks.map((song, i) => ({ trackId: song.id, votes: i, selected: i === 1 })) } });
    await streamAction(page, 'reconnect', f.state.snapshot);
    await inspect('.room-ballot');
    await expect(page.getByRole('button', { name: /^Vote for Low Tide / })).toHaveAccessibleName(/Low Tide.*Solara.*3:18.*Your pick.*1 vote/);
    Object.assign(s, { current: null, status: 'idle', voiceChannel: null, viewerVoice: { id: '300', name: 'General' },
      suggestions: [], ballot: null, canStartMix: true, canVote: false, canControl: false });
    await streamAction(page, 'reconnect', f.state.snapshot);
    // The decorative record is deliberately clipped by the sleeve inside.
    await inspect('.room-start');
    await page.getByRole('button', { name: 'Pick first song' }).click();
    await page.getByRole('searchbox', { name: 'Music search' }).fill('Midnight City');
    await expect(page.getByRole('button', { name: 'Start with Midnight City' })).toBeVisible();
    await inspect('dialog[open]');
  });
}
