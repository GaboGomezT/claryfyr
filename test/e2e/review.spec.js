import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { sampleDigest } from '../helpers.js';
import { arrowTo, expect, fixtures, test, title } from './harness.js';

const { plan: planFile, digest: digestFile } = fixtures;

const progress = (page) => page.locator('#progress');
const original = (page) => page.locator('#original');

async function approveFromBanner(page) {
  await page.locator('#banner').getByRole('button', { name: 'Decide…' }).click();
  await page.locator('#decide-dialog').getByRole('button', { name: 'Approve', exact: true }).click();
}

function writeJson(dir, name, value) {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

test('keyboard alone goes from warm-up to the decide screen and approves', async ({ page, review }) => {
  const run = await review();
  await expect(title(page)).toHaveText('Before you read');
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('The big picture');
  await expect(page.locator('.diagram .part')).toHaveCount(4);
  await page.keyboard.press('ArrowRight');
  await expect(progress(page)).toContainText('1 of 14');
  await arrowTo(page, 'Decide');
  await expect(page.locator('#screen')).toContainText('Who owns the morning alert');
  await expect(page.locator('#uncovered')).toHaveCount(0);
  await page.keyboard.press('?');
  await expect(page.locator('#help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#help')).toBeHidden();

  await page.getByRole('button', { name: 'Approve', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveCount(0);
  await expect(page.locator('#screen')).toContainText('The review has ended');
  expect(await run.exit).toBe(0);
  expect(run.stdout).toMatch(/^DECISION: APPROVED\n\nPlan: .*sample-plan\.md\nPlan sha256: [0-9a-f]{64}\n$/);
});

test('every card reveals its source; critical cards show it by default', async ({ page, review }) => {
  await review();
  await page.keyboard.press('ArrowRight');
  const critical = new Set(['What you are asked to decide', 'What could go wrong', 'How to roll back', 'What is not included', 'When it is done']);
  for (const card of sampleDigest().cards) {
    await page.keyboard.press('ArrowRight');
    await expect(title(page)).toHaveText(card.title);
    if (critical.has(card.title)) {
      await expect(original(page)).toBeVisible();
      await expect(page.locator('.explanation')).toHaveText(card.explanation);
    } else {
      await expect(original(page)).toBeHidden();
      await page.keyboard.press('o');
      await expect(original(page)).toBeVisible();
    }
    await expect(page.locator('.source-line')).toContainText('line');
    await expect(page.locator('.source-header').getByRole('button', { name: 'Full section' })).toBeVisible();
  }
  // "a" opens the full original at the card's source, and back.
  await page.keyboard.press('a');
  await expect(page.locator('#source-s-schedule')).toBeInViewport();
  await page.keyboard.press('a');
  await expect(title(page)).toHaveText('Schedule');
});

test('uncovered and unread critical sections are listed with links', async ({ page, review, home }) => {
  const digest = sampleDigest();
  digest.cards = digest.cards.filter((c) => c.id !== 'schedule');
  await review({ digest: writeJson(home, 'digest.json', digest) });
  await arrowTo(page, 'Decide');
  await expect(page.locator('#uncovered')).toContainText('Schedule');
  await expect(page.locator('#unread')).toContainText('Rollback · line 62');
  await page.locator('#unread').getByRole('button', { name: /^Rollback/ }).click();
  await expect(page.locator('#source-s-rollback')).toBeInViewport();
  await page.waitForTimeout(900);
  await page.keyboard.press('a');
  await expect(title(page)).toHaveText('Decide');
  await expect(page.locator('#unread')).not.toContainText('Rollback');
});

test('audio reads sentence by sentence, highlights, pauses and stops on card change', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'The nightly run is too slow and fragile');
  await page.keyboard.press(' ');
  const spoken = () => page.evaluate(() => window.__spoken.map((u) => u.text));
  const current = page.locator('.s.current');
  expect(await spoken()).toEqual(['The nightly run is too slow and fragile']);
  await page.evaluate(() => window.__finish());
  await expect(current).toHaveText('One process handles every account.');
  expect((await spoken()).at(-1)).toBe('One process handles every account.');

  await page.keyboard.press(' ');
  await expect(page.locator('#play')).toHaveText('▶ Resume');
  await page.keyboard.press(' ');
  expect((await spoken()).at(-1)).toBe('One process handles every account.');

  const cancels = await page.evaluate(() => window.__cancels);
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.__cancels)).toBeGreaterThan(cancels);
  await expect(page.locator('#play')).toHaveText('▶ Listen');
  await expect(current).toHaveCount(0);

  await page.locator('#display summary').click();
  await page.locator('#auto').check();
  await page.keyboard.press('Escape');
  await page.locator('#screen').focus();
  await page.keyboard.press(' ');
  for (let i = 0; i < 10 && (await title(page).textContent()) === 'The goal'; i++) await page.evaluate(() => window.__finish());
  await expect(title(page)).toHaveText('A queue table in PostgreSQL');
  expect((await spoken()).at(-1)).toBe('A queue table in PostgreSQL');
});

test('focus guide and bionic text change the look, not the words', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'The goal');
  const before = await page.locator('#screen').innerText();
  await page.keyboard.press('b');
  await expect(page.locator('#screen b.bi').first()).toBeVisible();
  await expect(page.locator('#bionic')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('#screen').innerText()).toBe(before);
  await page.keyboard.press('d');
  await expect(page.locator('.s.current')).toHaveText('The goal');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.s.current')).toContainText('Each invoice becomes an independent job.');
  await page.keyboard.press('b');
  await expect(page.locator('b.bi')).toHaveCount(0);
});

test('every run starts at the beginning, with nothing to choose first', async ({ page, review, home }) => {
  const plan = join(home, 'plan.md');
  writeFileSync(plan, readFileSync(planFile));
  const first = await review({ plan });
  await arrowTo(page, 'Render, then send');
  await page.waitForTimeout(300);
  first.child.kill('SIGINT');
  expect(await first.exit).toBe(130);
  expect(first.stdout).toBe('');

  const second = await review({ plan });
  await expect(title(page)).toHaveText('Before you read');
  await expect(page.locator('#banner')).toBeHidden();
  second.child.kill('SIGINT');
  await second.exit;

  writeFileSync(plan, `${readFileSync(planFile)}\nOne more line.\n`);
  await review({ plan });
  await expect(title(page)).toHaveText('Before you read');
  await expect(page.locator('#banner')).toBeHidden();
});

test('HTML in the plan or digest never executes', async ({ page, review, home }) => {
  const attack = '</script><script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 1">';
  const plan = join(home, 'evil.md');
  writeFileSync(plan, `# Risks ${attack}\n\n${attack}\n\n![p](https://evil.example/x.png) [l](javascript:window.__pwned=1)\n\n\`\`\`\n${attack}\n\`\`\`\n`);
  const { parsePlan } = await import('../../src/parse.js');
  const id = parsePlan(readFileSync(plan, 'utf8')).sections[0].blocks[0].id;
  const short = '`</script>` <img src=x onerror=a()>';
  const digest = {
    language: 'en',
    warmup: { about: attack, why: attack, decisionNeeded: attack, terms: [{ term: short, definition: attack, sourceIds: [id] }], sources: { about: [id], why: [id], decisionNeeded: [id] } },
    cards: [{ id: 'c', type: 'risk', title: short, sentences: [attack], explanation: attack, sourceIds: [id] }],
    diagram: { nodes: [{ id: 'n', label: short, cardId: 'c' }], edges: [{ from: 'n', to: 'n', label: short }] },
    decisions: [{ text: attack, sourceIds: [id] }],
    risks: [],
    openQuestions: [],
  };
  await review({ plan, digest: writeJson(home, 'evil.json', digest) });
  await expect(page.locator('#screen')).toContainText(attack);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.diagram svg')).toBeVisible();
  await expect(page.locator('.diagram img')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(original(page)).toContainText('window.__pwned');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('a');
  await expect(page.locator('#screen img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('the original is readable while summarising; bad model output shows an error and Retry', async ({ page, review, home }) => {
  // A stand-in `pi` that waits for a file, then answers with whatever it holds.
  const reply = join(home, 'reply');
  const calls = join(home, 'calls');
  const pi = join(home, 'pi');
  writeFileSync(pi, `#!/bin/sh\ncat >/dev/null\necho x >> "${calls}"\nwhile [ ! -f "${reply}" ]; do sleep 0.1; done\ncat "${reply}"\n`);
  chmodSync(pi, 0o755);
  const env = { PATH: `${home}${delimiter}${process.env.PATH}` };

  const run = await review({ digest: null, env });
  const banner = page.locator('#banner');
  await expect(banner).toContainText('Please wait: your guided read is being made');
  await expect(banner).toContainText('You can read it while you wait');
  await expect(banner.locator('.spinner')).toBeVisible();
  await expect(banner.locator('#wait-time')).toHaveText(/^0:0[1-9]$/);
  await expect(page).toHaveTitle(/^Please wait… /);
  await expect(page.locator('#source-s-risks')).toContainText('duplicate');
  writeFileSync(reply, 'sorry, no');
  await expect(page.locator('#banner')).toContainText('invalid digest twice');
  expect(readFileSync(calls, 'utf8')).toBe('x\nx\n');
  await expect(page.locator('#source-s-risks')).toBeVisible();

  writeFileSync(reply, readFileSync(digestFile));
  await page.getByRole('button', { name: 'Retry' }).click();
  // Ready is announced where the reader is, even far down the original.
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(page).toHaveTitle(/^Ready: /);
  await expect(page.getByRole('button', { name: 'Start guided read' })).toBeInViewport();
  await page.getByRole('button', { name: 'Start guided read' }).click();
  await expect(title(page)).toHaveText('Before you read');
  await expect(page).toHaveTitle('sample-plan.md · Claryfyr');

  // A second run on the same plan uses the cache.
  run.child.kill('SIGINT');
  await run.exit;
  const before = readFileSync(calls, 'utf8');
  const second = await review({ digest: null, env });
  await expect(title(page)).toHaveText('Before you read');
  expect(readFileSync(calls, 'utf8')).toBe(before);
  expect(second.stderr).toContain('cached');
});

test('the diagram falls back to a list when it cannot be drawn', async ({ page, review }) => {
  await page.route('**/layout.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'export const LINE = 19; export const layout = () => { throw new Error("x") };' }));
  await review();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.map-list li')).toHaveCount(4);
  await page.locator('.map-list button', { hasText: 'Send email' }).click();
  await expect(title(page)).toHaveText('Render, then send');
});

test('diagram nodes open their card by keyboard and mark the current one', async ({ page, review }) => {
  await review();
  await page.keyboard.press('ArrowRight');
  await page.locator('.diagram .part').first().focus();
  await page.keyboard.press('Enter'); // a part asks what to do with it
  await expect(page.locator('.part-menu button')).toHaveText(['Open card', 'Add a note']);
  await expect(page.locator('.part-menu button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.part-menu')).toBeHidden();
  await page.locator('.diagram .part').first().focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('A queue table in PostgreSQL');
  await expect(page.locator('.strip [aria-current]')).toHaveText('Enqueue at 02:00');
  await page.locator('.strip').getByRole('button', { name: 'Render PDF' }).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('Render, then send');
  await expect(page.locator('.strip [aria-current]')).toHaveText(['Render PDF', 'Send email']);
  await expect(page.locator('.strip button')).toHaveText(['Enqueue at 02:00', 'Render PDF', 'Send email', 'Retry or mark failed']);
});

for (const width of [1280, 390]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`fits ${width}px in the ${colorScheme} theme with reduced motion`, async ({ page, review }, info) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await review();
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const shot = (name) => page.screenshot({ path: info.outputPath(`${name}.png`) });
      for (const name of ['warmup', 'map']) {
        expect(await fits()).toBe(true);
        if (name === 'map') await expect(page.locator('.diagram svg')).toBeVisible();
        await shot(name);
        await page.keyboard.press('ArrowRight');
      }
      await arrowTo(page, 'A queue table in PostgreSQL');
      await page.keyboard.press('o');
      await expect(page.locator('.strip')).toBeVisible();
      await page.locator('#display summary').click();
      expect(await fits()).toBe(true);
      await shot('menu');
      await page.keyboard.press('Escape');
      expect(await fits()).toBe(true);
      await shot('card');
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.enter')).animationName)).toBe('none');
      await arrowTo(page, 'Decide');
      expect(await fits()).toBe(true);
      await shot('decide');
      await page.keyboard.press('a');
      expect(await fits()).toBe(true);
    });
  }
}

test('the dock and its menu work by keyboard, and decisions are only on the decide screen', async ({ page, review }) => {
  await review();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(page.locator('header button:visible')).toHaveText('Full original');
  await expect(page.locator('#dock')).toContainText('Listen');
  await expect(page.locator('#meter')).toBeVisible();

  await page.locator('#bionic').focus(); // one click, no menu
  await page.keyboard.press('Space');
  await expect(page.locator('#bionic')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#display summary').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator('#theme')).toBeFocused();
  await page.keyboard.press('ArrowRight'); // stays put inside the menu
  await expect(title(page)).toHaveText('Before you read');
  await page.keyboard.press('Escape');
  await expect(page.locator('#display summary')).toBeFocused();
  await expect(page.locator('#theme')).toBeHidden();
  await page.keyboard.press('d'); // shortcuts keep working
  await expect(page.locator('#focus')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#display summary').click();
  await page.getByRole('button', { name: 'Keyboard help' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#display summary')).toBeFocused();
});

test('model code spans are code elements, on screen and aloud', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'A queue table in PostgreSQL');
  await expect(page.locator('#screen .readable code').first()).toHaveText('invoice_jobs');
  expect(await page.locator('#screen').innerText()).not.toContain('`');
  await page.keyboard.press(' ');
  await page.evaluate(() => window.__finish());
  expect(await page.evaluate(() => window.__spoken.at(-1).text)).toBe('A new invoice_jobs table holds one row per account and period.');
});

/** The sample digest with a second card citing the first risk paragraph. */
function repeatedRisk(dir) {
  const digest = sampleDigest();
  const risks = digest.cards.findIndex((c) => c.id === 'risks');
  digest.cards.splice(risks + 1, 0, { ...digest.cards[risks], id: 'again', title: 'The same risk', sourceIds: ['s-risks.1'] });
  digest.diagram.nodes.push({ id: 'again', label: 'Same risk again', cardId: 'again' });
  return { digest: writeJson(dir, 'digest.json', digest), number: risks + 1 };
}

test('text the reader has viewed is not repeated by default, but stays one key away', async ({ page, review, home }) => {
  const { digest, number } = repeatedRisk(home);
  await review({ digest });
  await arrowTo(page, 'What could go wrong');
  await page.setViewportSize({ width: 1280, height: 1600 }); // the whole card is on screen
  await page.waitForTimeout(1100);
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('The same risk');
  await expect(page.locator('.shown-on')).toHaveText(`Original shown on card ${number}`);
  await expect(page.locator('.explanation')).toBeVisible();
  await expect(page.locator('#screen')).toContainText('A duplicate email is still possible.');
  await expect(original(page)).toBeHidden();
  await page.keyboard.press('o');
  await expect(original(page)).toContainText('idempotency keys');
});

test('jumping to a later card shows critical text that was never viewed', async ({ page, review, home }) => {
  const { digest } = repeatedRisk(home);
  await review({ digest });
  await page.keyboard.press('ArrowRight');
  await page.locator('.diagram').getByRole('button', { name: 'Same risk again' }).click();
  await page.locator('.part-menu').getByRole('button', { name: 'Open card' }).click();
  await expect(title(page)).toHaveText('The same risk');
  await expect(original(page)).toContainText('idempotency keys');
  await expect(page.locator('.shown-on')).toHaveCount(0);
});

test('a guided view that cannot be built leaves the original readable', async ({ page, review }) => {
  // Bypass server validation, as a bug there would.
  await page.route('**/api/session', async (route) => {
    const response = await route.fetch();
    const session = await response.json();
    session.digest.view.language = 'en-US-US';
    await route.fulfill({ response, json: session });
  });
  const run = await review();
  await expect(page.locator('#banner')).toContainText('The guided view failed');
  await expect(page.locator('#source-s-risks')).toContainText('duplicate');
  await approveFromBanner(page);
  expect(await run.exit).toBe(0);
});

test('a digest with a bad language tag is rejected and the original stays', async ({ page, review, home }) => {
  const reply = writeJson(home, 'reply.json', { ...sampleDigest(), language: 'en-US-US' });
  writeFileSync(join(home, 'pi'), `#!/bin/sh\ncat >/dev/null\ncat "${reply}"\n`, { mode: 0o755 });
  await review({ digest: null, env: { PATH: `${home}${delimiter}${process.env.PATH}` } });
  await expect(page.locator('#banner')).toContainText('not a valid BCP 47');
  await expect(page.locator('#source-s-risks')).toContainText('duplicate');
});

test('what was read while there was no summary is remembered, with the earlier card', async ({ page, review, home }) => {
  const env = { PATH: `${home}${delimiter}${process.env.PATH}` };
  const first = await review();
  await arrowTo(page, 'Render, then send');
  await page.waitForTimeout(300);
  first.child.kill('SIGINT');
  await first.exit;

  writeFileSync(join(home, 'pi'), '#!/bin/sh\ncat >/dev/null\nexit 3\n', { mode: 0o755 });
  const failed = await review({ digest: null, env });
  await expect(page.locator('#banner')).toContainText('exit 3');
  await page.locator('#source-s-rollback').scrollIntoViewIfNeeded();
  await page.waitForTimeout(900);
  await approveFromBanner(page);
  expect(await failed.exit).toBe(0);

  await review();
  await expect(title(page)).toHaveText('Before you read');
  await arrowTo(page, 'Decide');
  await expect(page.locator('#unread')).toContainText('Acceptance');
  await expect(page.locator('#unread')).not.toContainText('Rollback');
});

test('Listen starts again from the first sentence after finishing', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'The goal');
  const last = () => page.evaluate(() => window.__spoken.at(-1).text);
  await page.keyboard.press(' ');
  for (let i = 0; i < 10 && (await page.locator('#play').textContent()) !== '▶ Listen'; i++) await page.evaluate(() => window.__finish());
  await expect(page.locator('#play')).toHaveText('▶ Listen');
  await page.keyboard.press(' ');
  expect(await last()).toBe('The goal');
});

for (const width of [1280, 390]) {
  test(`Back and Next stay at the bottom of a ${width}px window without covering content`, async ({ page, review }) => {
    await page.setViewportSize({ width, height: 700 });
    await review();
    const places = new Set();
    for (let i = 0; i < 17; i++) {
      const box = await page.locator('#next').boundingBox();
      places.add(`${box.x},${box.y}`);
      const dock = await page.locator('#dock').boundingBox();
      expect(dock.y + dock.height).toBeGreaterThan(700 - 30);
      // A diagram is drawn a moment after its screen appears and makes the page
      // taller, so scroll to the end and measure in one go until it settles.
      await expect
        .poll(() =>
          page.evaluate(async () => {
            await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
            scrollTo(0, document.body.scrollHeight);
            const last = document.querySelector('#screen .enter').getBoundingClientRect().bottom;
            return document.querySelector('#dock').getBoundingClientRect().top - last;
          }),
        )
        .toBeGreaterThanOrEqual(0);
      await page.keyboard.press('ArrowRight');
    }
    expect(places.size).toBe(1);
  });
}

test('jumping past a tall critical block does not count as reading it', async ({ page, review, home }) => {
  const plan = join(home, 'tall.md');
  writeFileSync(plan, `# Risks\n\n${'This sentence is part of one very long risk. '.repeat(120)}\n`);
  const digest = {
    language: 'en',
    warmup: { about: 'a', why: 'b', decisionNeeded: 'c', terms: [], sources: { about: ['s-risks.1'], why: ['s-risks.1'], decisionNeeded: ['s-risks.1'] } },
    cards: [{ id: 'c', type: 'risk', title: 'A long risk', sentences: ['s'], explanation: 'e', sourceIds: ['s-risks.1'] }],
    diagram: { nodes: [{ id: 'n', label: 'Risk', cardId: 'c' }], edges: [] },
    decisions: [],
    risks: [],
    openQuestions: [],
  };
  await page.setViewportSize({ width: 800, height: 500 });
  await review({ plan, digest: writeJson(home, 'tall.json', digest) });
  const unread = async () => {
    await arrowTo(page, 'Decide');
    return page.locator('#unread li');
  };
  await arrowTo(page, 'A long risk');
  expect((await original(page).boundingBox()).height).toBeGreaterThan(1000);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(1100);
  await expect(await unread()).toHaveCount(1);

  await page.keyboard.press('ArrowLeft');
  await expect(title(page)).toHaveText('A long risk');
  const height = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < height; y += 250) {
    await page.evaluate((to) => scrollTo(0, to), y);
    await page.waitForTimeout(900);
  }
  await expect(await unread()).toHaveCount(0);
});

test('the decision stays reachable while the summary is pending or has failed', async ({ page, review, home }) => {
  const pi = join(home, 'pi');
  const fail = join(home, 'fail');
  writeFileSync(pi, `#!/bin/sh\ncat >/dev/null\nwhile [ ! -f "${fail}" ]; do sleep 0.1; done\nexit 3\n`);
  chmodSync(pi, 0o755);
  const run = await review({ digest: null, env: { PATH: `${home}${delimiter}${process.env.PATH}` } });
  const done = page.locator('#banner').getByRole('button', { name: 'Decide without it…' });
  await done.focus();
  await page.waitForTimeout(2200); // progress updates must not take focus away
  await expect(done).toBeFocused();
  writeFileSync(fail, '');
  await expect(page.locator('#banner')).toContainText('exit 3');
  await approveFromBanner(page);
  expect(await run.exit).toBe(0);
});
