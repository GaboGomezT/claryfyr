import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arrowTo, expect, fixtures, test, title } from './harness.js';

/** Select the first occurrence of some text inside an element, like a mouse drag. */
async function selectText(page, selector, text) {
  await page.locator(selector).first().evaluate((root, wanted) => {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const at = nodes.map((n) => n.data).join('').indexOf(wanted);
    if (at < 0) throw new Error(`"${wanted}" not found`);
    const point = (offset) => {
      for (const node of nodes) {
        if (offset <= node.data.length) return [node, offset];
        offset -= node.data.length;
      }
    };
    const range = document.createRange();
    range.setStart(...point(at));
    range.setEnd(...point(at + wanted.length));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    root.scrollIntoView({ block: 'center' });
  }, text);
  await expect(page.locator('#picker')).toBeVisible();
}

async function comment(page, text) {
  await page.locator('#pick-comment').click();
  await page.locator('#editor-text').fill(text);
  await page.locator('#editor-save').click();
  await expect(page.locator('#editor')).toBeHidden();
}

const highlighted = (page, name = 'note') => page.evaluate((key) => [...(CSS.highlights.get(key) ?? [])].map((r) => r.toString()), name);
const notes = (page) => page.locator('#notes-list li');
const decisionButton = (page, name) => page.getByRole('button', { name, exact: true });

/** The 1-based line of the fixture plan that contains some text. */
const lineOf = (text) => readFileSync(fixtures.plan, 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;

test('comment, delete, label and general comment reach stdout with quotes and lines', async ({ page, review }) => {
  const run = await review();
  await page.keyboard.press('a');
  await selectText(page, '#source-s-risks', 'idempotency keys');
  await comment(page, 'Which provider?');
  await selectText(page, '#source-s-add-a-queue-table pre', 'CREATE UNIQUE INDEX');
  await page.locator('#pick-delete').click();
  await selectText(page, '#source-s-steps li:nth-child(5)', 'shadow mode');
  await page.locator('#pick-label').click();
  await page.locator('#picker-labels').getByRole('button', { name: 'Needs tests' }).click();
  await expect(page.locator('#notes-count')).toHaveText('3');
  await page.keyboard.press('g');
  await page.locator('#editor-text').fill('Overall fine.');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('#notes-count')).toHaveText('4');
  await expect.poll(() => highlighted(page)).toEqual(['idempotency keys', 'shadow mode']);
  await expect.poll(() => highlighted(page, 'note-delete')).toEqual(['CREATE UNIQUE INDEX']);

  await page.locator('#notes-open').click();
  await expect(notes(page)).toHaveCount(4);
  await notes(page).filter({ hasText: 'Which provider?' }).getByRole('button', { name: 'Edit' }).click();
  await page.locator('#editor-text').fill('Which email provider?');
  await page.locator('#editor-save').click();
  await page.locator('#notes-open').click();
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  expect(await run.exit).toBe(0);

  const out = run.stdout;
  expect(out.split('\n')[0]).toBe('DECISION: CHANGES REQUESTED');
  expect(out).toContain(`## 1. Delete — Add a queue table (line ${lineOf('CREATE UNIQUE INDEX')})`);
  expect(out).toContain(`## 2. Label: Needs tests — Steps (line ${lineOf('shadow mode')})`);
  expect(out).toContain(`## 3. Comment — Risks (line ${lineOf('idempotency keys')})`);
  expect(out).toContain('## 4. General comment');
  expect(out).toContain('   idempotency keys\n');
  expect(out).toContain('   Which email provider?\n');
});

test('a card note shows in the full view and the other way round', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'What could go wrong');
  await selectText(page, '#original', 'does not lock existing ones');
  await comment(page, 'Sure?');
  await expect.poll(() => highlighted(page)).toEqual(['does not lock existing ones']);
  await expect(page.locator('.margin-note[data-note]')).toContainText('Sure?');
  await page.keyboard.press('a');
  await expect.poll(() => highlighted(page)).toEqual(['does not lock existing ones']);
  await selectText(page, '#source-s-risks', 'might slip');
  await comment(page, 'When?');
  await page.keyboard.press('a');
  await expect(title(page)).toHaveText('What could go wrong');
  await expect.poll(() => highlighted(page)).toEqual(['does not lock existing ones', 'might slip']);

  // They survive the focus guide, bionic text and hiding the original.
  await page.keyboard.press('b');
  await page.keyboard.press('d');
  await expect.poll(() => highlighted(page)).toEqual(['does not lock existing ones', 'might slip']);
  await page.keyboard.press('o');
  await page.keyboard.press('o');
  await expect.poll(() => highlighted(page)).toEqual(['does not lock existing ones', 'might slip']);
  await expect(page.locator('#original .noted')).toHaveCount(2);
});

test('a comment on a summary attaches to the source and cannot delete it', async ({ page, review }) => {
  const run = await review();
  await arrowTo(page, 'The goal');
  await selectText(page, 'p[data-gen]', 'independent job');
  await expect(page.locator('#pick-delete')).toBeDisabled();
  await comment(page, 'Define independent.');
  await expect.poll(() => highlighted(page)).toEqual(['independent job']);
  await page.locator('#notes-open').click();
  await expect(notes(page)).toContainText('on the summary of the card "The goal"');
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Approve with notes').click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('DECISION: APPROVED WITH NOTES\n');
  expect(run.stdout).toContain(`## 1. Comment — Goal (line ${lineOf('Generate and send each invoice')})`);
  expect(run.stdout).toContain('Made on generated content: the summary of the card "The goal"');
});

test('annotating and deciding work by keyboard alone', async ({ page, review }) => {
  const run = await review();
  await page.keyboard.press('a');
  await page.keyboard.press('j'); // the first block in view
  await page.keyboard.press('j'); // the title
  await page.keyboard.press('j'); // the Context heading
  await page.keyboard.press('j'); // its first paragraph
  await page.keyboard.press('c');
  await page.keyboard.type('Keyboard comment');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('#notes-count')).toHaveText('1');

  await page.keyboard.press('.');
  await page.keyboard.press('.');
  await expect(page.locator('#picker')).toBeVisible();
  await page.keyboard.press('x');
  await expect(page.locator('#notes-count')).toHaveText('2');

  await page.keyboard.press('j');
  await page.keyboard.press('q');
  await expect(page.locator('#picker-labels button').first()).toBeFocused();
  await page.keyboard.press('2');
  await expect(page.locator('#notes-count')).toHaveText('3');

  // With the focus guide, the focused sentence is what c applies to.
  await page.keyboard.press('d');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('c');
  await expect(page.locator('#editor-quote')).not.toBeEmpty();
  await page.keyboard.type('Focused');
  await page.keyboard.press('Escape'); // keeps the text
  await expect(page.locator('#notes-count')).toHaveText('4');

  await page.keyboard.press('m');
  await notes(page).first().getByRole('button', { name: 'Delete note' }).focus();
  await page.keyboard.press('Enter');
  await expect(notes(page)).toHaveCount(3);
  await page.locator('#notes-decide').focus();
  await page.keyboard.press('Enter');
  await decisionButton(page, 'Request changes').focus();
  await page.keyboard.press('Enter');
  expect(await run.exit).toBe(0);
  expect(run.stdout).toMatch(/^DECISION: CHANGES REQUESTED\n/);
  expect(run.stdout.match(/^## /gm)).toHaveLength(3);
});

test('approving asks before unsent notes are dropped', async ({ page, review }) => {
  const run = await review();
  await arrowTo(page, 'Decide');
  await expect(decisionButton(page, 'Request changes')).toBeDisabled();
  await expect(decisionButton(page, 'Approve with notes')).toBeDisabled();
  await page.getByRole('button', { name: 'Add a general comment' }).click();
  await page.locator('#editor-text').fill('Please keep this');
  await page.locator('#editor-save').click();
  await expect(decisionButton(page, 'Request changes')).toBeEnabled();

  await decisionButton(page, 'Approve').click();
  await expect(page.locator('#decide-dialog')).toContainText('1 note would not be sent');
  await page.locator('#decide-cancel').click();
  expect(run.child.exitCode).toBeNull();
  await decisionButton(page, 'Approve').click();
  await page.getByRole('button', { name: 'Approve with notes (send them)' }).click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('DECISION: APPROVED WITH NOTES');
  expect(run.stdout).toContain('Please keep this');
});

test('two tabs print one result, and closing a tab decides nothing', async ({ page, context, review }) => {
  const run = await review();
  const other = await context.newPage();
  await other.goto(run.url);
  await arrowTo(page, 'Decide');
  await page.getByRole('button', { name: 'Add a general comment' }).click();
  await page.locator('#editor-text').fill('From the first tab');
  await page.locator('#editor-save').click();
  await expect(other.locator('#notes-count')).toHaveText('1', { timeout: 10_000 });
  await other.close();
  expect(run.child.exitCode).toBeNull();

  const third = await context.newPage();
  await third.goto(run.url);
  await expect(third.locator('#notes-count')).toHaveText('1');
  await decisionButton(page, 'Request changes').dblclick();
  expect(await run.exit).toBe(0);
  expect(run.stdout.match(/^DECISION:/gm)).toHaveLength(1);
  await expect(page.locator('#screen')).toContainText('Decision sent: Changes requested');
});

test('text being typed survives killing the process', async ({ page, review }) => {
  const first = await review();
  await page.keyboard.press('a');
  await selectText(page, '#source-s-goal', 'before 04:00 UTC');
  await page.locator('#pick-comment').click();
  await page.locator('#editor-text').pressSequentially('Why that hour');
  await page.waitForTimeout(600);
  first.child.kill('SIGKILL');
  await first.exit;
  expect(first.stdout).toBe('');

  await review();
  await expect(page.locator('#editor-text')).toHaveValue('Why that hour');
  await page.locator('#editor-save').click();
  await expect(page.locator('#notes-count')).toHaveText('1');
});

test('an edited plan shows what changed, with the earlier notes', async ({ page, review, home }) => {
  const plan = join(home, 'plan.md');
  writeFileSync(plan, readFileSync(fixtures.plan));
  const first = await review({ plan });
  await page.keyboard.press('a');
  await selectText(page, '#source-s-risks', 'might slip');
  await comment(page, 'Give a date.');
  await selectText(page, '#source-s-goal', 'independent job');
  await comment(page, 'Note on the goal.');
  await page.locator('#notes-open').click();
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  await first.exit;

  writeFileSync(plan, readFileSync(plan, 'utf8').replace('and might slip.', 'due on 20 January.').replace(/## Schedule[\s\S]*$/, ''));
  appendFileSync(plan, '## Alerts\n\nThe on-call engineer owns them.\n');
  const digest = JSON.parse(readFileSync(fixtures.digest, 'utf8'));
  digest.cards = digest.cards.filter((c) => c.id !== 'schedule');
  const digestFile = join(home, 'digest.json');
  writeFileSync(digestFile, JSON.stringify(digest));

  await review({ plan, digest: digestFile });
  // The usual start, with one quiet line about it.
  await expect(title(page)).toHaveText('Before you read');
  await expect(page.locator('#changes-note')).toContainText('This plan changed since you reviewed it today at');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#changes-note')).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('button', { name: 'See what changed' }).click();
  await expect(title(page)).toHaveText('What changed since your last review');
  await expect(page.locator('#screen button')).toHaveCount(0); // nothing to work out here
  await expect(page.locator('.change .what')).toHaveText(['Edited', 'Added', 'Removed']);
  const risks = page.locator('[data-changed="s-risks"]');
  await expect(risks.locator('del.diff')).toHaveText('and might slip');
  await expect(risks.locator('ins.diff')).toHaveText('due on 20 January');
  await expect(page.locator('.removed-section .removed')).toContainText('Schedule');
  await expect(page.locator('.feedback')).toHaveCount(2);
  await expect(page.locator('.feedback').first()).toContainText('Give a date.');
  await expect(page.locator('.feedback').last()).toContainText('Note on the goal.');

  // The reader's notes and the page's own words are never bionic.
  await page.keyboard.press('b');
  await expect(risks.locator('b.bi').first()).toBeAttached();
  await expect(page.locator('.feedback b.bi, .what b.bi, .screen-title b.bi, strong b.bi, del b.bi')).toHaveCount(0);

  // Removed words are not part of what can be quoted.
  await risks.locator('ins.diff').click({ clickCount: 3 });
  await page.keyboard.press('c');
  await expect(page.locator('#editor-quote')).toContainText('due on 20 January');
  await expect(page.locator('#editor-quote')).not.toContainText('might slip');
  await page.locator('#editor-discard').click();

  await expect(page.locator('header button:visible')).toHaveText(['Guided read', 'Full original']);
  await page.getByRole('button', { name: 'Guided read' }).click();
  await expect(title(page)).toHaveText('Before you read');
  await expect(page.locator('header button:visible')).toHaveText(['See what changed', 'Full original'].reverse());
  await page.keyboard.press('w');
  await expect(title(page)).toHaveText('What changed since your last review');
});

test('a changed file is flagged, and decisions work before there is a summary', async ({ page, review, home }) => {
  const plan = join(home, 'plan.md');
  writeFileSync(plan, readFileSync(fixtures.plan));
  writeFileSync(join(home, 'pi'), '#!/bin/sh\ncat >/dev/null\nexec sleep 25\n', { mode: 0o755 });
  const run = await review({ plan, digest: null, env: { PATH: `${home}:${process.env.PATH}` } });
  await expect(page.locator('#banner')).toContainText('You can read it while you wait');
  await selectText(page, '#source-s-goal', '10,000 accounts');
  await comment(page, 'And 20,000?');
  appendFileSync(plan, '\nLate edit.\n');
  await expect(page.locator('#warning')).toBeVisible({ timeout: 10_000 });
  await page.locator('#banner').getByRole('button', { name: 'Decide without it…' }).click();
  await decisionButton(page, 'Request changes').click();
  await expect(page.locator('#decide-dialog')).toContainText('changed on disk');
  await page.getByRole('button', { name: 'Send anyway' }).click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('WARNING: The plan file changed on disk');
});

const TRICKY = `# Deploy **the** plan

A *bold* claim with \`code_span\`, a [link](https://example.com) &amp; more.
7. not a list, just a line.

- first_item with ~~struck~~ text
- second item
  - nested item

3) ordered

| step | owner |
|------|:-----:|
| drain | \`ops\` |

\`\`\`sh
# comment | pipe > file
echo "**x**"
\`\`\`

> quoted **line**
> - and a list

    indented code
`;

test('lines are exact for every kind of block, as the browser sees it', async ({ page, review, home }) => {
  const plan = join(home, 'tricky.md');
  writeFileSync(plan, TRICKY);
  writeFileSync(join(home, 'pi'), '#!/bin/sh\ncat >/dev/null\nexit 3\n', { mode: 0o755 });
  const run = await review({ plan, digest: null, env: { PATH: `${home}:${process.env.PATH}` } });
  await expect(page.locator('#banner')).toContainText('exit 3');
  await page.keyboard.press('b'); // bionic text must not move anything
  const count = await page.locator('#screen [data-anchor]').count();
  expect(count).toBe(9);
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('j');
    await expect(page.locator('#picker')).toBeVisible();
    await page.keyboard.press('x');
    await expect(page.locator('#notes-count')).toHaveText(String(i + 1));
  }
  // Across blocks: from one paragraph into the list below it.
  await selectText(page, '#screen section', 'just a line.\n\nfirst');
  await page.locator('#pick-delete').click();
  await expect(page.locator('#notes-count')).toHaveText(String(count + 1));
  await page.locator('#banner').getByRole('button', { name: 'Decide…' }).click();
  await decisionButton(page, 'Request changes').click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).not.toContain('covers the whole block');
  expect([...run.stdout.matchAll(/^## \d+\. Delete — .* \((lines? [^)]*)\)$/gm)].map((m) => m[1])).toEqual([
    'line 1', 'lines 3–4', 'lines 4–6', 'line 6', 'lines 7–8', 'line 10', 'lines 12–14', 'lines 17–18', 'lines 21–22', 'line 24',
  ]);
});

test('a selection over a card covers only the blocks the card shows', async ({ page, review, home }) => {
  const digest = JSON.parse(readFileSync(fixtures.digest, 'utf8'));
  digest.cards.find((c) => c.id === 'risks').sourceIds = ['s-risks.1', 's-risks.3'];
  const file = join(home, 'digest.json');
  writeFileSync(file, JSON.stringify(digest));
  const run = await review({ digest: file });
  await arrowTo(page, 'What could go wrong');
  // From the first shown paragraph into the next shown one; the middle one isn't there.
  await page.locator('#original').evaluate((root) => {
    const [first, last] = root.querySelectorAll('p[data-anchor]');
    getSelection().setBaseAndExtent(first, 0, last, last.childNodes.length);
  });
  await page.locator('#pick-delete').click();
  await page.locator('#notes-open').click();
  await expect(notes(page)).toContainText(`lines ${lineOf('A crash between')}, ${lineOf('The dashboard panel')}`);
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain(`(lines ${lineOf('A crash between')}, ${lineOf('The dashboard panel')})`);
  expect(run.stdout).not.toContain('Shadow mode doubles');
});

test('quoted code keeps its indentation; one line is "line"; the end says what next', async ({ page, review, home }) => {
  const plan = join(home, 'code.md');
  writeFileSync(plan, '# A\n\n```\nif x:\n    *\n    stop()\n```\n');
  writeFileSync(join(home, 'pi'), '#!/bin/sh\ncat >/dev/null\nexit 3\n', { mode: 0o755 });
  const run = await review({ plan, digest: null, env: { PATH: `${home}:${process.env.PATH}` } });
  await selectText(page, '#screen pre', '    *');
  await page.locator('#pick-delete').click();
  await page.locator('#notes-open').click();
  await expect(notes(page)).toContainText('A, line 5');
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  await expect(page.locator('#screen')).toContainText('go back to the terminal');
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('(line 5)');
  expect(run.stdout).toContain('   ```text\n       *\n   ```');
});

/** Add a general comment from the notes panel. */
async function addGeneral(page, text) {
  await page.keyboard.press('g');
  await page.locator('#editor-text').fill(text);
  await page.locator('#editor-save').click();
  await expect(page.locator('#editor')).toBeHidden();
}

test('a confirmation does not cover notes added in another tab after it opened', async ({ page, context, review }) => {
  const run = await review();
  await addGeneral(page, 'first');
  await page.locator('#notes-open').click();
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Approve').click();
  await expect(page.locator('#decide-dialog')).toContainText('1 note would not be sent');

  const other = await context.newPage();
  await other.goto(run.url);
  await addGeneral(other, 'second, from the other tab');
  await expect(page.locator('#notes-count')).toHaveText('2', { timeout: 10_000 }); // polled

  await page.getByRole('button', { name: 'Approve without sending them' }).click();
  await expect(page.locator('#decide-dialog')).toContainText('notes changed in another tab');
  expect(run.child.exitCode).toBeNull();

  // Typing in the other tab, not yet saved, also voids a confirmation.
  await decisionButton(page, 'Approve').click();
  await expect(page.locator('#decide-dialog')).toContainText('2 notes would not be sent');
  await other.keyboard.press('g');
  await other.locator('#editor-text').fill('still typing');
  await other.waitForTimeout(600);
  await page.getByRole('button', { name: 'Approve without sending them' }).click();
  await expect(page.locator('#decide-dialog')).toContainText('3 notes would not be sent');
  await expect(page.getByRole('button', { name: 'Open the unfinished note' })).toBeVisible();
  expect(run.child.exitCode).toBeNull();
  await page.getByRole('button', { name: 'Approve with notes (send them)' }).click();
  await expect(page.locator('#decide-dialog')).toContainText('1 note would not be sent');
  await page.getByRole('button', { name: 'Send without the unfinished note' }).click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('second, from the other tab');
});

test('text typed just before closing is kept, and another tab saving does not clear it', async ({ page, context, review }) => {
  const run = await review();
  await page.keyboard.press('g');
  await page.locator('#editor-text').fill('typed and gone at once');
  await page.reload(); // well within the autosave delay
  await expect(page.locator('#editor-text')).toHaveValue('typed and gone at once');
  await page.locator('#editor-save').click();
  await expect(page.locator('#notes-count')).toHaveText('1');

  const other = await context.newPage();
  await other.goto(run.url);
  await expect(other.locator('#notes-count')).toHaveText('1');
  await page.keyboard.press('g');
  await page.locator('#editor-text').fill('unfinished in the first tab');
  await page.waitForTimeout(600);
  await addGeneral(other, 'saved in the second tab');
  await page.reload();
  await expect(page.locator('#editor-text')).toHaveValue('unfinished in the first tab');
});

test('notes sent for this version are shown as sent, to keep or clear', async ({ page, review }) => {
  const first = await review();
  await addGeneral(page, 'sent once');
  await page.locator('#notes-open').click();
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  await first.exit;

  const second = await review();
  await expect(page.locator('#sent-notice')).toContainText('You already sent this note for this version');
  await page.locator('#notes-open').click();
  await expect(notes(page)).toContainText('(sent before)');
  await page.locator('#notes-decide').click();
  await decisionButton(page, 'Request changes').click();
  await expect(page.locator('#decide-dialog')).toContainText('Keep or clear?');
  expect(second.child.exitCode).toBeNull();
  await page.locator('#decide-dialog').getByRole('button', { name: 'Keep them' }).click();
  expect(await second.exit).toBe(0);
  expect(second.stdout).toContain('sent once');

  const third = await review();
  await page.locator('#sent-clear').click();
  await expect(page.locator('#sent-notice')).toBeHidden();
  await expect(page.locator('#notes-count')).toBeHidden();
  expect(third.child.exitCode).toBeNull();
});
