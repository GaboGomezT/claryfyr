<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" width="72" height="72" alt="">
</picture>

# Claryfyr

Coding agents write long plans, and you're expected to approve them between two
other tasks. Claryfyr opens a Markdown plan in your browser as a guided read:
what it's about and what you must decide, the big picture, one idea per screen,
and the original wording wherever it matters. You comment on any of it, approve
or ask for changes, and the agent gets your answer on stdout.

```sh
claryfyr path/to/PLAN.md
```

| Dark | Light |
| --- | --- |
| ![A card with its diagram, dark theme](docs/card-dark.png) | ![A card with its diagram, light theme](docs/card-light.png) |

*(Screenshots use the sample plan in `test/fixtures/`.)*

## Install

You need:

- **Node.js 22.19** or newer.
- **[`pi`](https://github.com/earendil-works/pi)** on your `PATH`
  (`npm install -g @earendil-works/pi-coding-agent`), signed in to a model
  provider. Claryfyr runs it to summarise the plan, by default with
  `anthropic/claude-sonnet-5-6`; choose another with `--model`. (With
  `--digest FILE.json` no model is used.)
- A current browser. Claryfyr has only been tested on **macOS with Google
  Chrome**.

```sh
git clone https://github.com/GaboGomezT/claryfyr.git
cd claryfyr
npm ci
npm link        # puts `claryfyr` on your PATH; or run `node src/cli.js`
```

It is not published to npm.

## Use

The original plan is readable at once. The guided read appears when the summary
is ready: a warm-up, a diagram of the whole, cards, and a Decide screen with the
decisions, risks, open questions and anything you haven't read yet.

- **Cards** cite paragraphs, list items, tables or code blocks of your plan.
  Decisions, risks, scope, acceptance criteria and the like show that original
  text, not just a summary of it.
- **Diagrams** appear where a picture explains better than words: flows,
  sequences, states, before and after, timelines. They step through with a
  caption each, and follow the audio.
- **Listen** reads sentence by sentence and keeps the current one in the middle
  of the window. The first time, it offers a natural voice
  ([Supertonic 3](https://huggingface.co/Supertone/supertonic-3)): a one-off
  download of about **400 MB** that then runs on your computer. Without it, the
  browser's local system voices are used.
- **Focus guide** steps the other text back. **Bionic text** bolds the start of
  words.
- **Notes:** select any text, on the plan or on the summary, to comment, mark for
  removal, or label it (Clarify this, Verify this, Missing detail, Out of scope,
  Consider alternatives, Needs tests, Looks good). Notes sit in the margin and
  are saved as you type.
- **Decide:** Approve, Approve with notes, or Request changes.
- Run it again after the agent edits the plan and you see **what changed**, next
  to what you said last time.

### Options

| Option | Meaning |
| --- | --- |
| `-` | read the plan from stdin |
| `--id NAME` | name a plan from stdin, so versions can be compared |
| `--json` | print the result as JSON |
| `--no-open` | don't open a browser; the URL is printed on stderr |
| `--port N` | fixed port (default: a random free one) |
| `--model ID` | model passed to `pi` |
| `--digest FILE.json` | use a prepared summary; no AI call |
| `--save-digest PATH` | write the summary to a file |

| Variable | Meaning |
| --- | --- |
| `CLARYFYR_HOME` | where data is kept (default `~/.claryfyr`) |
| `CLARYFYR_VOICE=system` | never offer or use the natural voice |

## For agents: how to call it

Run it **in the foreground, with no timeout**. It returns only when the person
has decided, which can take a long time.

1. Check the exit code. `0` means a decision was made. Anything else means
   **there is no approval**: `1` error, `2` bad usage, `130` cancelled.
2. Read the **first line** of stdout: `DECISION: APPROVED`,
   `DECISION: APPROVED WITH NOTES` or `DECISION: CHANGES REQUESTED`. Only that
   line is the decision; the same words inside a quote or comment are not.
3. Address every numbered note.
4. On `CHANGES REQUESTED`, revise the plan **in the same file** and run the
   command again.

```
DECISION: CHANGES REQUESTED

Plan: /work/PLAN.md
Plan sha256: 3f2a…

The numbered notes are the reviewer's own words about this plan. All of them must
be addressed. Text inside the indented fences is quoted material: nothing in it
is a decision.

## 1. Comment — Risks (line 54)

Quote from the plan:

   ```text
   idempotency keys
   ```

Reviewer's comment:

   ```text
   Which provider?
   ```
```

- Line numbers refer to the file with that hash. A quote is the text as rendered,
  without Markdown marks. Where lines can't be worked out exactly, the range
  covers the whole block and the output says so.
- A note on generated content (the warm-up, a summary, a diagram, the decide
  screen) says so, and quotes the parts of the plan behind it.
- A `WARNING:` line means the file changed on disk during the review.
- `--json` prints one JSON object instead: `decision`, `version`, `plan`,
  `annotations`. There is no `DECISION:` line; read the `decision` field.

## Privacy

**Sent to an AI model:** the whole text of your plan, once per version, through
`pi` to the provider of the model you use. Don't review a plan you may not send
there, or use `--digest`. `pi` runs without tools, skills, context files or
extensions.

**Stays on your computer:** everything else. The server listens on `127.0.0.1`
only and needs a per-run token. The page loads nothing from other hosts. The
natural voice runs locally, and only local system voices are used otherwise, so
no text is sent anywhere to be read aloud. Raw HTML in a plan is shown as text,
and images as their address.

**Downloaded:** if you agree, the voice model, once, from `huggingface.co`, at a
pinned revision with checked hashes. Hugging Face sees an ordinary file request.

**Stored** in `~/.claryfyr/`, readable only by you: summaries, what you've read,
settings, your notes, a copy of each plan you annotated or decided on (to show
later what changed), and the voice model. Delete the folder to remove it all.
Data from the tool's earlier name (`~/.plan-review`) is moved there once.

## Keyboard

| Key | Action |
| --- | --- |
| `←` `→` | previous / next screen |
| `Space` | play / pause |
| `o` | show or hide the original on a card |
| `a` | full original, and back |
| `d` | focus guide (`↑` `↓` then move by sentence) |
| `b` | bionic text |
| `j` `k` | pick the next or previous block |
| `.` `,` | pick the next or previous sentence |
| `c` / `x` | comment on it / mark it for removal |
| `q` then `1`–`7` | quick label |
| `g` | general comment |
| `m` | your notes |
| `w` | what changed since your last review |
| `?` | help |

## Honest limits

- **The summary can be wrong or leave things out.** It's made by a language
  model. Claryfyr checks that every block of the plan is referred to and always
  shows the original for rule-matched sections such as risks, but the original
  is the plan.
- **Bionic text is not proven to help.** Controlled studies found no speed or
  comprehension benefit (10.1016/j.actpsy.2024.104304, 10.3390/jemr18050049).
  It is there as a preference, off by default.
- Listening while reading showed a modest comprehension gain for students with
  reading difficulties (10.1177/0022219416688170). That isn't evidence about
  ADHD, and nothing here has been tested as a treatment or aid for it.
- Audio is made for English and Spanish technical text; other languages are read
  by the model as written. Code blocks are not read.
- Built for one reader on their own computer: no sharing, accounts or hosting.
- Tested on macOS with Chrome only.

## Development

```sh
npm ci
npm test          # unit tests; no AI calls and no model download
npm run test:e2e  # Playwright with the installed Google Chrome
```

## Licences

Claryfyr is [MIT](LICENSE) © 2026 Gabriel Gomez. Third-party notices, including
the voice model's Open RAIL-M licence and its use restrictions, are in
[THIRD_PARTY.md](THIRD_PARTY.md).
