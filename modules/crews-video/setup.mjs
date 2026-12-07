// Video crew setup. The crew is not shipped inside Mission Control: with your consent we clone its
// public repo into <home>/crews/video, then (again with consent) run its own installer.
import { REPO_URL, crewPaths, fetchCrew, isCloned, listAgents, writeWrapper } from './lib/crew.mjs';

export async function setup(ctx) {
  const { log } = ctx;
  const cp = crewPaths(ctx);

  log.info('The video crew makes brand videos. Paid generation costs money (a 15-second post is about $2 to $5).');
  log.info(`It is a separate public project: ${REPO_URL}`);
  const verb = isCloned(ctx) ? 'Update' : 'Download';
  if (!(await ctx.confirm(`${verb} the video crew in ${cp.dir}?`, true))) {
    log.warn('Video crew skipped. Run 0to1 setup again when you want it.');
    return;
  }
  if (!ctx.which('git')) { log.err('git is not installed. Install git, then run setup again.'); return; }
  const got = fetchCrew(ctx);
  if (!got.ok) {
    log.err(`Video crew: download failed. ${got.detail}`);
    return;
  }
  log.ok(`Video crew ${got.action} (${listAgents(ctx).length} agents)`);

  writeWrapper(ctx);
  log.ok('vk command ready for agents (it reads the media keys from your secret store)');

  if (!ctx.secrets.has('VENICE_API_KEY')) {
    log.warn('No VENICE_API_KEY yet. Add it: 0to1 secret set VENICE_API_KEY models');
  }

  log.info('The crew has its own installer. It does this:');
  log.info('  - links its skill and agents into ~/.claude (it keeps a backup of anything it replaces)');
  log.info('  - links vk into ~/.local/bin');
  log.info('  - asks for your Venice key (hidden) and saves its own copy in ~/.vidkit/.env (mode 0600)');
  log.info('  - downloads about 1.5 GB of tools (Python packages, ffmpeg, a browser for motion graphics)');
  const full = ctx.isInteractive() ? await ctx.confirm('Run the video crew installer now?', true) : process.env.MC_VIDEO_INSTALL === '1';
  if (!full) {
    log.warn(`Installer not run. Run it later: bash ${cp.installer}`);
    return;
  }
  // The installer asks for the Venice key itself (hidden prompt) and keeps its own copy for `vk`.
  const r = ctx.sh('bash', [cp.installer], { stdio: 'inherit', cwd: cp.dir });
  if (r.code === 0) log.ok('Video crew installed. Check it: vk doctor');
  else log.err(`The video crew installer stopped with code ${r.code}. Run it again: bash ${cp.installer}`);
}
