import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { SITES, getArchive, pointerId, publicPointer, requireThat, unseal, verifyPublicFiles } from './release.mjs';
import { recordSource } from './source.mjs';

export const CPANEL_REMOTE = 'ssh://dgreig@greig.org:2222/home3/dgreig/repositories/greig.ai';
const configFiles = ['.cpanel.yml', '.github/site/cpanel_deploy.py'];
const requestFile = '.greig-deploy/request.json';
const checkout = fileURLToPath(new URL('../../', import.meta.url));

export function gitTransport(scratch, env, remote = CPANEL_REMOTE) {
  // The override is for local fixture repositories. Production always uses CPANEL_REMOTE.
  const keyFile = path.join(scratch, 'key');
  const knownFile = path.join(scratch, 'known_hosts');
  const key = env.HOSTGATOR_SSH_KEY;
  const known = env.HOSTGATOR_KNOWN_HOSTS;
  if (remote === CPANEL_REMOTE) {
    requireThat(key?.includes('PRIVATE KEY-----') && known?.trim(), 'hostgator_git_ssh_setup_required');
    fs.writeFileSync(keyFile, key.trim() + '\n', { mode: 0o600 });
    fs.writeFileSync(knownFile, known.trim() + '\n', { mode: 0o600 });
  }
  const directory = fs.mkdtempSync(path.join(scratch, 'git-'));
  const ssh = ['/usr/bin/ssh', '-F', '/dev/null', '-i', keyFile, '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + knownFile,
    '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']
    .map(argument => "'" + argument.replaceAll("'", "'\\''") + "'").join(' ');
  const git = (args, input) => {
    const result = spawnSync('git', args, {
      cwd: directory, input, timeout: 150_000, maxBuffer: 2_000_000, encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: ssh,
        GIT_AUTHOR_NAME: 'greig.ai releases', GIT_AUTHOR_EMAIL: 'greig-ai-release@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'greig.ai releases', GIT_COMMITTER_EMAIL: 'greig-ai-release@users.noreply.github.com' },
    });
    requireThat(result.status === 0 && !result.error, 'cpanel_git_' + args[0] + '_failed');
    return result.stdout.trim();
  };
  git(['init', '-q']);
  git(['fetch', '--no-tags', '--depth=1', remote, 'refs/heads/main']);
  const head = git(['rev-parse', 'FETCH_HEAD']);
  git(['read-tree', head]);
  return request => {
    const changes = configFiles.map(name => [name, fs.readFileSync(path.join(checkout, name))]);
    changes.push([requestFile, Buffer.from(JSON.stringify(request))]);
    for (const [name, content] of changes) {
      const blob = git(['hash-object', '-w', '--stdin'], content);
      git(['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + name]);
    }
    const tree = git(['write-tree']);
    const commit = git(['commit-tree', tree, '-p', head, '-m',
      'cPanel greig.ai ' + request.site + ' ' + request.mode + ' ' + request.release]);
    // Never force-push the cPanel checkout. The existing post-receive hook deploys this commit.
    git(['push', '--porcelain', remote, commit + ':refs/heads/main']);
    return commit;
  };
}

export async function deploy({ site, mode, release, expected, env = process.env }, inject = {}) {
  requireThat(Object.values(SITES).includes(site) && ['preflight', 'publish', 'rollback'].includes(mode) &&
    pointerId(expected) && pointerId(release), 'invalid_workflow_inputs');
  const pointer = inject.pointer ?? publicPointer;
  const current = await pointer(site);
  const load = inject.load ?? (async target => unseal(site, target,
    await getArchive(site, target, env.GITHUB_TOKEN), env.GREIG_RELEASE_KEY));
  const loadFiles = () => release === 'empty' ? [] : load(release);
  const preflight = mode === 'preflight';
  const validChange = current.bootstrap && release !== expected && (mode === 'rollback' || release !== 'empty');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-cpanel-'));
  const finish = async (live, files, commit) => {
    if (release !== 'empty') await (inject.verify ?? verifyPublicFiles)(live, files);
    const result = { status: preflight ? 'ready' : 'verified', release, previous: expected, ...(commit && { commit }) };
    if (!preflight && inject.record) result.sourceCommit = inject.record(scratch, { site, release, files }, env);
    return result;
  };
  try {
    // A verified cPanel receipt makes it safe to retry the GitHub write without redeploying.
    if (inject.record && !preflight && validChange && current.active === release &&
        current.previous === expected && current.requestId) {
      return await finish(current, await loadFiles());
    }
    requireThat(current.active === expected && (preflight
      ? release === 'empty' && expected === 'empty'
      : validChange && (mode === 'publish' || release === current.previous)), 'stale_or_invalid_release_request');
    const files = await loadFiles();
    const request = { site, mode, release, expected, requestId: randomUUID(),
      files: files.map(({ name, bytes }) => [name, bytes.toString('base64')]) };
    const push = inject.push ?? gitTransport(scratch, env);
    const commit = push(request);
    const end = Date.now() + 180_000;
    const pause = inject.pause ?? delay;
    for (let attempt = 0; attempt < 45 && Date.now() < end; attempt++) {
      let live;
      try { live = await pointer(site); } catch { /* cPanel may still be running its deployment task. */ }
      if (live?.requestId === request.requestId && live.active === release && live.previous === expected) {
        return await finish(live, files, commit);
      }
      await pause(4_000);
    }
    throw Error('cpanel_hook_not_verified_check_deployment_log');
  } finally {
    fs.rmSync(scratch, { force: true, recursive: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { GREIG_SITE: site, GREIG_MODE: mode, GREIG_RELEASE: release, GREIG_EXPECTED: expected } = process.env;
    process.stdout.write(JSON.stringify(await deploy({ site, mode, release, expected }, { record: recordSource })) + '\n');
  } catch (error) {
    // Never print Git output, the release payload, or credentials to public Actions logs.
    console.error(/^[a-z0-9_]+$/.test(error.message) ? error.message : 'greig_deploy_failed');
    process.exitCode = 1;
  }
}
