// Loaded into a development server before anything else (see src/dev.js). When Swarm AI goes, in whatever way, the line
// between the two breaks, and the server goes too. Otherwise it would run on, unseen, with a port of its own.
// Programs that the server starts itself load this as well, but have a line to the server only, and that is its own matter.
if (process.channel && process.env.SWARM_KEEPER === String(process.ppid)) {
  process.on('disconnect', () => process.exit());
  process.channel.unref();
}
