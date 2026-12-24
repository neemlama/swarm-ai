# Swarm AI

**One head AI leads a team of small, cheap AI agents, and you watch them work together in a live graph.**

You say what you need, once. Head splits it into jobs, hires an agent for each, and the agents pass work to each other until it is done.

![A team at work: Head in the middle, four agents around it, the files they made, and their conversation on the right](docs/swarm.png)

> **Windows only for now.** Swarm AI has only been tried on Windows 11. It has code for macOS and Linux, but nobody has run it there yet, so expect problems. Reports are welcome.

**Swarm AI is an open-source project. Anyone can contribute and help to make it better:** [here is how](#contributing).

**Contents:** [What it is](#what-it-is) · [The idea](#the-idea-behind-it) · [Quick start](#quick-start) · [Use it with Claude Code](#use-it-with-claude-code) · [How it works](#how-it-works) · [Costs](#what-it-costs) · [Safety](#what-agents-may-do) · [Limits](#known-limits) · [Contributing](#contributing)

## What it is

Swarm AI is a small program that runs on your own computer. It starts the AI tools you already use, such as Claude Code, as a team instead of one at a time.

- **You talk to one Head.** It plans, hires, checks and reports back.
- **Every agent has one job**, such as the words, the page or the tests, and you can write to any of them directly.
- **You see everything**: who is working, who wrote to whom, which files came out of it, and what it has cost so far.
- **Click any message** to see the code, picture or video behind it.
- **Agents can come from different makers** in one team: Claude, Gemini, OpenAI, Copilot and OpenCode's free models.

It needs only Node.js and installs no other packages.

## The idea behind it

It began with an everyday annoyance: working with several AI sessions at once, and carrying messages between them by hand. One session had finished the design, another needed to know about it, and the human was the messenger.

Swarm AI takes over that job, with three ideas:

1. **Many light agents instead of one heavy one.** This is swarm intelligence: simple workers, each with a small task, solve something large by working together. One Head keeps the goal in view.
2. **A shared board, and direct messages.** Facts, decisions and files stand on a board that every agent knows, so nobody has to ask twice. Messages are kept for what somebody must act on: a job, a handoff, a question, a correction, an approval.
3. **The expensive model thinks, the cheap ones work.** On a strong model, even a small change is done by that strong model. Here it only plans and judges. Small requests never reach it at all.

The graph is there so that you can trust it. Every dot and every line stands for something that really happened.

## Quick start

You need [Node.js](https://nodejs.org) 20 or newer. In a terminal:

```
git clone https://github.com/neemlama/swarm-ai.git
cd swarm-ai
node src/cli.js demo
```

This plays a sample team in your browser. No AI runs and nothing is spent.

For a real team you also need at least one of these tools, installed and signed in:

| AI | Tool | Tried in a real team |
|---|---|---|
| Claude | [Claude Code](https://claude.com/claude-code) | Yes |
| Gemini | [Antigravity](https://antigravity.google) (`agy`) | Yes |
| Free models | [OpenCode](https://opencode.ai) | Yes |
| Copilot | [Copilot CLI](https://github.com/features/copilot/cli) | Yes |
| OpenAI | [Codex CLI](https://developers.openai.com/codex/cli) | Not yet, written from its documentation |

Swarm AI never asks for a password or key. It starts the tools you are already signed in to.

Then open the page:

```
node src/cli.js open
```

Write what you need, choose the project folder, the kind of work and the AIs, set a limit in dollars, and press **Start the swarm**. Save or commit your own work first, because the agents change files in that folder.

Things to try:

- "Build me a one-page website for a coffee shop"
- "Find out why the total is wrong when there is a discount, and fix it"
- "Open this project in localhost, and make the heading bigger"

## Use it with Claude Code

Connect a folder once. It is made if it does not exist:

```
node src/cli.js connect ../my-project
```

Then open Claude Code in that folder and choose for each piece of work:

| You type | What happens |
|---|---|
| `/start-swarm build me a website` | A team starts on it, and the page opens on that team |
| `/start-swarm` | Nothing |
| `build me a website` | Claude works by itself, as always |

Write in any language. When the team has finished or has a question, Claude tells you. For a change, use `/start-swarm` again or write on the page; both reach the same team. Claude Code may ask for your permission before it runs the command.

Claude hands the request over with its cheapest model and waits, so an open chat on Opus costs next to nothing meanwhile. Best type it in a new chat: a long one has to be read first.

Connecting adds one file, `.claude/commands/start-swarm.md`. No settings change, Claude never starts a team by itself, and deleting the file disconnects the folder. `connect --everywhere` adds it for all your folders. The page keeps running in the background until `node src/cli.js close`. A waiting page uses no tokens.

## How it works

**Head** talks to you. It reads your request, writes the shared decisions on the board, hires agents, reviews what they hand over, and tells you when it is done.

**The shared board** is the swarm's memory: facts, decisions, and which files changed. Every agent gets new notes by itself, and nobody has to ask or answer.

**You can write on the board too**, in your own words and any language. Every agent is woken and gets exactly what you wrote, and it goes before everything else on the board. If it could be misread, Head adds what it means as a short decision. You see who has read it, and you can change it or take it back.

**Messages** are only for someone who must act: a job, a handoff, a question, a request for changes, or an approval. The code an agent changed is attached to its message by itself.

**Every agent takes orders from you.** Choose its name under the message box: "Page, make the title bigger". Agents write to each other the same way.

**Seeing a page.** Tell any agent "open the page", or press **Open in the browser** beside a file. Swarm AI serves the team's folder on `localhost`, readable by your computer only. That works for pages, pictures and videos.

**The graph** is drawn from what really happened. A line between two agents means they wrote to each other, and it gets thicker the more they do. A line to a file means an agent made or changed it; a dotted line leads to whoever took it over. A light runs along a line only when a message or a change goes that way. Hover over a dot to see what it is tied to, drag to move, scroll to zoom, and switch to 3D if you like.

**Files have one owner at a time.** Head gives each agent its files when hiring, and they stay with that agent until its work is approved. Claude agents are stopped from editing a file that belongs to someone else. The other AIs are told not to, but nothing stops them yet.

### React, Next.js and Astro projects

Say "open the project in localhost", or "show me the about page". Swarm AI starts the development server, waits until the page works, and opens it. If the code is broken, the agent gets the error and puts it right first. While it runs, its address and a **Stop** button stand at the top. It also stops when Swarm AI closes.

- It knows Vite, Next.js, Astro and Create React App. Other tools and combined commands, such as `concurrently`, you start yourself.
- It installs nothing. If the packages are missing, it tells you the command to run once.
- It only reads the `dev` line in `package.json` and never runs it, because an agent could write any command there. It starts the tool itself, for this computer only. The project's own code and settings do run, as with `npm run dev`.
- Next.js adds an `AGENTS.md` to the project when it starts. That comes from Next.js, not from Swarm AI.
- If you already have a Next.js project running, it opens that one. An Astro project gets a second server beside yours.

### Video, voice and other media

Choose **Video and media** when you start a swarm, and name the programs the agents may run, such as `ffmpeg` and `python`. Then:

- Agents look at the web pages they make: `swarm look index.html` takes one picture of the first three screens, wide and on a phone, with the Edge, Chrome or Chromium you already have.
- When an agent names a picture, sound or video in a message, it appears in the graph and in the conversation, and you can play it there.
- Heavy jobs take turns. An agent takes the "heavy job" before a render or a recording. Whoever has to wait is called as soon as it is free, also across swarms.
- Head can give a Claude agent one of the skills you already have in `~/.claude/skills`, for example your own video guide.

## What it costs

The expensive model should think, not type. So Head runs on Opus and the agents it hires run on Haiku, which costs a fortieth of the price.

The same requests, given once to plain Claude Code on Opus and once to a team. These are single runs from December 2026 (the first row with Head on Opus: two; some were made while the last details still changed), so take the numbers as a direction, not a promise:

| Request | Claude Code on Opus | Team, Head on Opus | Team, Head on Sonnet |
|---|---|---|---|
| Three bugs and a wish in a project of 49,000 lines | $0.79, 185 s | $0.09 and $0.24, 284 and 244 s | $0.09, 281 s |
| Two bugs in one file of 3,046 lines, and a question about an option that does not exist | $0.63, 65 s | $0.14, 149 s | $0.05, 127 s |
| A one-page website with five drawings, for a coffee shop | $0.74, 182 s | $0.21, 355 s | $0.08, 137 s |
| "Make the menu prices dark blue, and show me the page" | $0.16, 16 s | $0.01, 14 s | |

Hidden tests, which no AI had seen, passed for the bug fixes of all of them. A team is cheaper, but often slower.

How it does that:

- **Head speaks twice.** It plans everything in one answer, and is called again when all have handed over.
- **Small things never reach Head.** A quick model looks at each request first. If one quick agent can do it, that agent is hired and Opus is not called at all. The same goes for small wishes later on.
- **Programs check, not an AI.** Broken code, missing pictures and dead links go back to whoever made them, and so does what your own tests report.
- **All agents are quick ones.** Only with `--best` ("Best design" on the page) does one stronger agent make what people see first.
- An agent runs only while it has something to do. A waiting agent uses nothing.
- An agent that has read too much starts afresh with its job and the board, because a full memory is dear and forgetful.
- Claude agents read the instructions of the project, but not your own in `~/.claude`.

When a team is not worth it: for one quick thing in a chat that is already open, just ask Claude there. And `--best` saves little or nothing: the coffee shop site cost $0.39 to $0.79 that way, against $0.74 with Opus alone. It looked better, but the dearest of these runs was still polishing when it was stopped after 15 minutes.

## Large projects, and AIs that make things up

Every AI can state things that are not true. A team does not cure that, so Swarm AI does not take an agent's word for it:

- **Your tests decide.** Name your test command when you start (`--check "npm test"`, or the field on the page). It runs once before anybody changes something, and after every round. What fails goes back to the agent that broke it.
- **Head sees the real changes**, line by line, beside what the agent says about them.
- **A reviewer who made none of it** reads every code change. It has no tools to change files.
- **Agents search long files** and read only the lines around what they found.
- They must say what they did not test, and may not touch what nobody asked for.

In the test with the long file, both teams found that the option in question did not exist and said so. One reviewer did change lines nobody had asked for; Head saw it in the changes and had it undone.

What this does not do: without tests, a wrong idea that looks right can still get through, as with any AI. Large changes across a whole project have not been tried yet.

## What agents may do

They may read and change files in the project folder, use the `swarm` command, and run the project's tests, including the test command you name. Other commands are refused unless you name them for that swarm, and Swarm AI never turns a tool's permission checks off.

Be careful with what you name. A program such as `python`, `node` or `npx` can change anything on your computer, not only the project folder.

The swarm pauses at your limit in dollars, after 60 turns without you, when you press Pause, and when you close Swarm AI. The limit counts what Claude and OpenCode report. The other tools use your plan with them and do not report a price. Copilot counts at least one premium request each time one of its agents runs.

OpenCode's free models may keep and learn from what they are sent. Use them only for code you could make public.

The page is served to your own computer only. Everything is kept as plain files in `~/.swarm-ai`.

## Your own sessions can join too

Swarm AI is also a Claude Code plugin. With it, the sessions you opened yourself can enter a room and talk to each other. In Claude Code:

```
/plugin install swarm-ai --marketplace neemlama/swarm-ai
```

Or, from a copy on your computer, start Claude Code with `claude --plugin-dir path/to/swarm-ai`. Then tell a session, in your own words, to join a room, for example "join the room shop as Backend".

## Use other models

With Claude, Head runs on Opus, its agents on Haiku, and a really hard job on Sonnet. The other makers' tools choose the model themselves. You choose Head's model when you start a team, on the page or with `--head sonnet`, which costs about half.

The page shows the model under every agent. Click the amount at the top to see the tokens and cost of each.

To change it, put your choice in `~/.swarm-ai/config.json`. `quick` is for agents, `strong` for hard jobs, and `head` for Head:

```json
{ "models": { "claude": { "quick": "haiku", "strong": "sonnet", "head": "opus" } } }
```

## Commands

Write `node src/cli.js` before each of them:

| Command | What it does |
|---|---|
| `demo` | Plays the free sample |
| `open` | Opens the page, where you start and lead teams |
| `close` | Closes it. Teams at work pause |
| `connect <folder>` | Adds `/start-swarm` to Claude in that folder, or everywhere with `--everywhere` |
| `start "Build me a website" --folder site` | Starts a team from the terminal |
| `follow <team>` | Waits until a team has finished or needs you |
| `export <team>` | Prints a team's conversation as Markdown |
| `help` | Lists everything, with all options |

## Known limits

- **Only tried on Windows 11.** macOS and Linux are untested.
- It is an early version, and things may still change.
- A team is usually cheaper than one strong model, but often slower.
- OpenAI's Codex has not been tried in a real team yet.
- Very large changes across a whole project have not been tried yet.
- Only Claude agents are stopped from editing each other's files. The others are only told.

## Contributing

Swarm AI is open source under the MIT licence. You may use it, change it and share it, and everyone is welcome to make it better.

- **Found a problem or have an idea?** Open an [issue](https://github.com/neemlama/swarm-ai/issues).
- **Want to change something?** Fork the repository, make your change, run `npm test`, and open a pull request. The tests run without any AI and cost nothing.
- **On a Mac or on Linux?** Just trying it there and reporting what happens is a great help.

[CONTRIBUTING.md](CONTRIBUTING.md) has the details.

## Licence

[MIT](LICENSE) © 2026 Neem Jangbu Lama. Swarm AI is an independent project. It is not made or endorsed by the makers of the AI tools it starts.
