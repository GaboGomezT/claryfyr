<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" width="72" height="72" alt="">
</picture>

# Claryfyr

**A plan review tool your coding agent opens for you.** Agents write long plans,
and you're expected to approve them between two other tasks. With Claryfyr, your
agent writes its plan as usual and then opens it in your browser as a guided
read: what it's about, what you must decide, the big picture, and one idea per
screen. You comment, approve or ask for changes, and the agent gets your answer.

You don't run it yourself. You [set it up once](#set-it-up-with-your-agent) by
pasting a prompt into your agent.

[![Watch the demo: a long plan on one side, the same plan made clear on the other](docs/demo.jpg)](https://youtu.be/3sz6fhj_3xI)

**[Watch the demo](https://youtu.be/3sz6fhj_3xI)** (1 minute)

| Dark | Light |
| --- | --- |
| ![A card with its diagram, dark theme](docs/card-dark.png) | ![A card with its diagram, light theme](docs/card-light.png) |

*(Screenshots use the sample plan in `test/fixtures/`.)*

## Set it up with your agent

Copy this and paste it into your coding agent (Claude Code, Codex, Cursor, pi or
any other that can run shell commands):

```text
Set up Claryfyr so that I review your plans in my browser from now on.
Repository: https://github.com/GaboGomezT/claryfyr

1. Read its README first, above all "For agents" and "Privacy".

2. Check that Node.js 22.19 or newer is installed. If not, ask before installing it.

3. Decide who writes the guided read, as "Who writes the guided read" explains: your
   own command-line tool if it is supported, otherwise you. Tell me in one line
   which it is, and that the full text of each plan is sent to its AI model. Wait
   for my OK.

4. Ask me where to keep it, then clone it there and run `npm ci` and `npm link`.
   Check that `claryfyr --help` works.

5. Look at how I already work: my global and project instructions (AGENTS.md,
   CLAUDE.md, rules), skills, commands and hooks. Find where you write a plan or
   wait for my approval, and add Claryfyr at that point. Extend what is there;
   don't replace it or add a second approval step. Ask me whether this is for all my
   projects (then it goes in my global instructions, even if this project has a rule
   of its own) or only for this one. Show me the exact change and wait for my OK
   before saving it.

   What you add must say:
   - WHEN: after writing a plan that needs my approval and before changing any
     code. Not for small edits, questions, or when I ask to review in chat.
   - HOW: save the plan as a Markdown file and open it with Claryfyr the way "For
     agents" describes: in its own terminal pane or in the background, with no
     timeout, so that our chat stays free. Name your tool with `--agent`, or write
     the guided read yourself first, as decided in step 3. Keep its output files
     outside the project, so they never end up in a commit.
   - TELL ME that it is open in my browser, and that the guided read is written by
     an AI model. If it isn't ready yet, that takes about a minute, so I should
     wait for it.
   - DECISION: only exit code 0 and the first line of the output count. A timeout,
     an error, a closed tab or silence is never an approval.
   - CHANGES: address every note, edit the same file, and open it again.

6. Try it with a short sample plan. Tell me what I should see, and check that you
   can read my decision.
```

Agents read their instructions when a session starts, so begin a new session
afterwards.

<details>
<summary>Install it by hand</summary>

You need:

- **Node.js 22.19** or newer.
- **A coding agent** to write the guided read: see
  [who writes it](#who-writes-the-guided-read).
- A current browser. Claryfyr has only been tested on **macOS with Google
  Chrome**.

```sh
git clone https://github.com/GaboGomezT/claryfyr.git
cd claryfyr
npm ci
npm link        # puts `claryfyr` on your PATH; or run `node src/cli.js`
```

It is not published to npm. Then tell your agent about it, as in step 5 above.

</details>

## What you'll see

1. **Your agent opens the plan in your browser.** At first you see the original
   plan, exactly as the agent wrote it.
2. **Wait for the guided read.** It isn't part of the plan: an AI model writes it
   from the plan, in a separate call, each time the plan is new or has changed.
   That usually takes about a minute, and longer for long plans. The page shows
   that it's working. You can read the original meanwhile.
3. **Press "Start guided read"** when the button appears. The tab's title changes
   to "Ready" too, in case you went elsewhere.
4. **Decide** on the last screen, then go back to your agent.

The guided read is a generated summary, so it can be wrong or leave things out.
The original is always one click away, and it is what you are approving.

## Who writes the guided read

**Any coding agent can.** There are two ways:

**1. Claryfyr runs your agent's command-line tool.** Nothing to set up if one of
these is on your `PATH` and signed in:

| Agent | `--agent` | Model, unless you pass `--model` | Checked with a real plan |
| --- | --- | --- | --- |
| Claude Code | `claude` | `sonnet` | yes |
| Codex | `codex` | Codex's own default | yes |
| OpenCode | `opencode` | the one you set up | yes |
| pi | `pi` | `anthropic/claude-sonnet-5-6` | yes |
| Gemini CLI | `gemini` | Gemini's own default | not yet |

Without `--agent`, Claryfyr uses the agent that started it, or else the first one
it finds, in the order pi, Claude Code, Codex, OpenCode, Gemini CLI. The terminal
says which. To always use the same one, set `CLARYFYR_AGENT`. It runs separately
from your conversation, and can't act on what a plan says: without tools, or
read-only in Codex and Gemini CLI.

For another tool, give a command that reads the instructions on stdin and prints
the reply: `--agent-command 'my-tool --some-flag'`. Switch its tools off if you can.

**2. Your agent writes it itself.** This works with every agent that can run a
command and save a file, such as Cursor or Copilot, and needs no other tool. The
guided read is then ready as soon as the page opens:

```sh
claryfyr PLAN.md --guide-prompt > guide-prompt.txt   # instructions, with the plan
# the agent follows them and saves its JSON reply as guide.json
claryfyr PLAN.md --digest guide.json
```

If `guide.json` isn't right, the last command stops with exit code 1 and lists what
to fix. It has to be written again each time the plan changes.

## What it does

The guided read has a warm-up, a diagram of the whole, cards, and a Decide screen
with the decisions, risks, open questions and anything you haven't read yet.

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
| `--agent NAME` | [who writes the guided read](#who-writes-the-guided-read): `pi`, `claude`, `codex`, `opencode` or `gemini` |
| `--model ID` | model for that agent, named the way it names them |
| `--agent-command CMD` | use any other command for it |
| `--guide-prompt` | print the instructions for writing it, and exit |
| `--digest FILE.json` | use a guided read written before; no AI call |
| `--save-digest PATH` | write the guided read to a file |

| Variable | Meaning |
| --- | --- |
| `CLARYFYR_AGENT` | the same as `--agent`, for every run |
| `CLARYFYR_HOME` | where data is kept (default `~/.claryfyr`) |
| `CLARYFYR_VOICE=system` | never offer or use the natural voice |

## For agents

**When:** you have written a plan that needs the person's approval, and nothing has
been changed yet. Skip it for small edits, or when they'd rather review in chat.

**How:** the command returns only when the person has decided, which can take
hours. Run it without a timeout, and where it doesn't block the conversation: its
own terminal pane or tab, or your background-task feature. It must outlive your
current turn. Keep its output and exit code in files, in a new folder outside the
project so that they are never committed or mistaken for an earlier decision:

```sh
out=$(mktemp -d); echo "$out"
claryfyr PLAN.md > "$out/DECISION.md" 2> "$out/claryfyr.log"; echo $? > "$out/DECISION.exit"
```

Keep the `echo "$out"`: it tells you where to find the decision later.

Add `--agent` with your own tool's name, or `--digest` with a guided read you wrote
([who writes it](#who-writes-the-guided-read)).

If you can only run it in the foreground, that works too, provided your tool
doesn't stop it after a few minutes.

**Then tell the person** that the plan is open in their browser, that the guided
read is being generated and takes about a minute, and, if you won't be notified
when the command ends, to tell you when they have decided. If no browser opens,
give them the URL printed on stderr (in `claryfyr.log`).

**Reading the decision:**

1. Check the exit code. `0` means a decision was made. Anything else means
   **there is no approval**: `1` error, `2` bad usage, `130` cancelled. No exit
   code yet means they are still reading, or the process was killed.
2. Read the **first line** of stdout: `DECISION: APPROVED`,
   `DECISION: APPROVED WITH NOTES` or `DECISION: CHANGES REQUESTED`. Only that
   line is the decision; the same words inside a quote or comment are not.
3. Address every numbered note.
4. On `CHANGES REQUESTED`, revise the plan **in the same file** and run the
   command again.

````text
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
````

- Line numbers refer to the file with that hash. A quote is the text as rendered,
  without Markdown marks. Where lines can't be worked out exactly, the range
  covers the whole block and the output says so.
- A note on generated content (the warm-up, a summary, a diagram, the decide
  screen) says so, and quotes the parts of the plan behind it.
- A `WARNING:` line means the file changed on disk during the review.
- `--json` prints one JSON object instead: `decision`, `version`, `plan`,
  `annotations`. There is no `DECISION:` line; read the `decision` field.

## Privacy

**Sent to an AI model:** the whole text of your plan, once per version, to write
the guided read, through [the agent that writes it](#who-writes-the-guided-read),
to the provider of its model. Claryfyr says which agent on stderr. If a plan may
only go to one provider, name the agent with `--agent`. With `--digest`, Claryfyr
sends nothing.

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
