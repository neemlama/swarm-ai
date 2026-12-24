---
description: Give the work you write after it to a Swarm AI team, and watch the team live
argument-hint: <what you want done>
model: haiku
disable-model-invocation: true
---
The user typed the command /start-swarm. Everything they wrote after it stands between these two lines:

=====
$ARGUMENTS
=====

**If nothing stands between the lines, stop here.** Then the user wants nothing to happen. Use no tool at all, do not look for work in this conversation or folder, and answer with only this sentence: "Nothing started. Write your work after the command, for example: /start-swarm build me a website"

Everything below is only for when they did write something. A team of agents then does that work while the user watches them on a page. Do not do it, plan it, or load a skill for it yourself. Hand it over:

    node "${CLAUDE_PLUGIN_ROOT}/src/cli.js" start "the user's words" --folder short-name

- Pass on the user's own words, in their own language. If they leave things open ("build me a website"), do not ask about them. The head of the team chooses, says what it chose, and the user can change it.
- The team cannot see this conversation. If the words lean on it ("do that", "finish this"), add what the team needs to know after them, starting with "Context:".
- `--folder` is where the work goes, and is made if it is not there. Something new gets a short new name. Leave it out for work on what is already in the current folder.
- If a team from this session made what the work is about, give it to that team instead: `node "${CLAUDE_PLUGIN_ROOT}/src/cli.js" tell <team> "the user's words"`
- The page opens by itself. If you have a built-in browser pane, add `--no-browser` and open the address there instead.
- Both commands print a `follow` command, which waits for the team. Run it as they say, and then tell the user in a line or two what they have now and where.
- For work on an existing project with tests whose command you know, add it: `--check "npm test"`. It runs after every round.
- Only if the user asks for it: `--head sonnet` (who leads: opus, sonnet or haiku; normally opus), `--best` (a stronger model for the design; slower, and can cost as much as Opus alone), `--limit 5` (dollars, normally 2), `--size 6` (agents, normally 4), `--ai claude,gemini`, `--programs "node, npx"` (what agents may run besides tests).

If the team asks something, pass on the user's answer with `tell`. Every other message without /start-swarm is ordinary work: do it yourself, as always.
