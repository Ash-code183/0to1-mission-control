import { stopAll } from './stop.mjs';
import { startAll } from './start.mjs';

export default {
  name: 'restart',
  summary: 'Stop, then start Mission Control',
  usage: '0to1 restart',
  async run(_argv, ctx) {
    const code = await stopAll(ctx);
    if (code !== 0) return code;
    return startAll(ctx);
  },
};
