// Raw access to the engine CLI. Needed because some of our commands (start, stop, doctor, status …)
// share a name with an engine subcommand; `0to1 engine <args>` always reaches the engine.
export default {
  name: 'engine',
  summary: 'Run an engine command directly (e.g. 0to1 engine plugins list)',
  usage: '0to1 engine <subcommand> [args…]',
  async run(argv, ctx) {
    if (!ctx.engine.binary()) {
      ctx.log.err('The engine is not installed. Run: 0to1 setup');
      return 127;
    }
    const r = ctx.engine.run(argv.length ? argv : ['--help']);
    if (r.signal) return 128 + (({ SIGINT: 2, SIGTERM: 15, SIGKILL: 9 })[r.signal] ?? 1);
    return r.status ?? 1;
  },
};
