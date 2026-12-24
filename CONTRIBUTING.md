# Contributing to Swarm AI

Swarm AI is open source, and anyone can help to make it better. You do not have to write code: a clear report of what went wrong helps as much.

## Where help is needed most

- **macOS and Linux.** Swarm AI has only been tried on Windows 11. Run it on your system and report what works and what does not.
- **OpenAI's Codex.** It was written from the documentation and has not been tried in a real team.
- **Large projects.** Tell us how a team did on yours.

## Report a problem or an idea

Open an [issue](https://github.com/neemlama/swarm-ai/issues). For a problem, say:

- what you asked for, what happened, and what you expected
- your system, your version of Node.js (`node --version`), and which AI tools were in the team

Remove private things first, such as names, paths, keys and code that is not yours to share.

## Change the code

1. Fork the repository and clone your fork.
2. Try your change with `node src/cli.js demo`, which costs nothing.
3. Run `npm test`. The tests need no AI and cost nothing. Add one for what you changed.
4. Open a pull request, and say what it changes and why.

For something large, open an issue first, so that nobody works for nothing.

A few things to keep:

- No packages to install. Node.js alone is enough.
- Nothing in the graph is decoration. Every dot and line stands for something that happened.
- Agents get no new powers without a good reason. They may not run any command they like, and that is on purpose.
- Cost counts. If you change what the agents are told, say what a run cost before and after.

By contributing, you agree that your work is shared under the [MIT licence](LICENSE).
