// Publish the site: `pnpm deploy:site [--days N] [--skip-check] [--skip-data] [--dry-run] [--allow-dirty] [--remote NAME]`.
/* global process */
// Runs the checks, builds data + app, assembles dist/site and force-pushes it to the `gh-pages`
// branch of the remote as ONE orphan commit (the branch is replaced, history never grows).
// Nothing generated is committed to main. TECH_DESIGN §9 step 8.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BRANCH = 'gh-pages';

const { values } = parseArgs({
  options: {
    days: { type: 'string', default: '14' },
    'skip-check': { type: 'boolean', default: false },
    'skip-data': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    remote: { type: 'string', default: 'origin' },
  },
});

const log = (m) => process.stdout.write(`[deploy] ${m}\n`);
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${String(r.status)})`);
}
function out(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const days = Number(values.days);
if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('--days must be 1..30');

// Resolve the remote: a configured remote name, a URL, or an existing absolute path.
let remoteUrl;
try {
  remoteUrl = out('git', ['remote', 'get-url', values.remote]);
} catch {
  const v = values.remote;
  const isUrl = /^(https?|ssh|git|file):\/\//.test(v) || v.startsWith('git@');
  if (isUrl) remoteUrl = v;
  else if (isAbsolute(v) && existsSync(resolve(v))) remoteUrl = resolve(v);
  else throw new Error(`unknown remote: ${v}`);
}
const safeUrl = remoteUrl.replace(/^([a-z+]+:\/\/)[^/@]*@/, '$1');

// Refuse to publish uncommitted work unless asked; record what was built.
const dirty = out('git', ['status', '--porcelain']) !== '';
if (dirty && !values['allow-dirty']) {
  throw new Error('working tree has uncommitted changes (commit them, or pass --allow-dirty)');
}
const version = `${out('git', ['rev-parse', '--short', 'HEAD'])}${dirty ? '-dirty' : ''}`;

const t0 = Date.now();
if (!values['skip-check']) {
  log('pnpm check');
  run('pnpm', ['check']);
}
if (!values['skip-data']) {
  log(`pnpm build:data --days ${String(days)}`);
  run('pnpm', ['build:data', '--days', String(days)]);
}
log('pnpm build:app');
run('pnpm', ['build:app']);

const appDir = join(root, 'dist', 'app');
const dataDir = join(root, 'dist', 'data');
const siteDir = join(root, 'dist', 'site');
if (!existsSync(join(appDir, 'index.html'))) throw new Error(`${appDir}/index.html missing`);
if (!existsSync(join(dataDir, 'manifest.json')))
  throw new Error(`${dataDir}/manifest.json missing`);

log(`assembling ${siteDir}`);
rmSync(siteDir, { recursive: true, force: true });
cpSync(appDir, siteDir, { recursive: true });
cpSync(dataDir, join(siteDir, 'data'), { recursive: true });
writeFileSync(join(siteDir, '.nojekyll'), '');
writeFileSync(join(siteDir, 'version.txt'), `${version}\n`);
cpSync(join(siteDir, 'index.html'), join(siteDir, '404.html'));

const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(remoteUrl);
const cnamePath = join(siteDir, 'CNAME');
const cname = existsSync(cnamePath) ? readFileSync(cnamePath, 'utf8').trim() : '';
const pagesUrl = cname ? `https://${cname}/` : m ? `https://${m[1]}.github.io/${m[2]}/` : undefined;

if (values['dry-run']) {
  log(`dry run: site is ready in ${siteDir}, nothing pushed`);
} else {
  const scratch = mkdtempSync(join(tmpdir(), 'trail-deploy-'));
  try {
    const work = join(scratch, 'site');
    mkdirSync(work);
    cpSync(siteDir, work, { recursive: true });
    const git = (...args) => out('git', args, { cwd: work });
    git('init', '-q');
    git('checkout', '-q', '--orphan', BRANCH);
    git('add', '-A', '-f');
    let name = 'trail-transit deploy';
    let email = 'deploy@localhost';
    try {
      name = out('git', ['config', 'user.name']) || name;
      email = out('git', ['config', 'user.email']) || email;
    } catch {
      // not configured: use the defaults
    }
    const stamp = new Date().toISOString();
    git(
      '-c',
      `user.name=${name}`,
      '-c',
      `user.email=${email}`,
      'commit',
      '-q',
      '-m',
      `Deploy ${version} ${stamp}`,
    );
    const sha = git('rev-parse', 'HEAD');
    log(`pushing ${sha.slice(0, 7)} to ${safeUrl} (${BRANCH}, force)`);
    run('git', ['push', '--force', '--', remoteUrl, `HEAD:refs/heads/${BRANCH}`], { cwd: work });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (pagesUrl) log(`Pages URL: ${pagesUrl}`);
else log(`remote ${safeUrl} is not a GitHub URL; no Pages URL`);
