import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SITES, requireThat, validateFiles } from './release.mjs';

const remoteUrl = 'git@github.com:dcgreig/greig.ai.git';
const githubHostKey = 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n';

export function recordSource(scratch, { site, release, files }, env, remote = remoteUrl) {
  requireThat(Object.values(SITES).includes(site) && (release === 'empty'
    ? files.length === 0 : validateFiles(files).release === release), 'invalid_source_snapshot');
  const directory = fs.mkdtempSync(path.join(scratch, 'source-'));
  if (remote === remoteUrl) {
    const key = env.GREIG_SOURCE_SSH_KEY;
    requireThat(key?.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----'), 'source_git_ssh_setup_required');
    fs.writeFileSync(path.join(directory, 'source-key'), key.trim() + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'known-hosts'), githubHostKey, { mode: 0o600 });
  }
  const run = (args, input) => spawnSync('git', args, {
    cwd: directory, input, encoding: 'utf8', timeout: 45_000,
    env: {
      PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_SSH_COMMAND: '/usr/bin/ssh -F /dev/null -i source-key -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=known-hosts -o GlobalKnownHostsFile=/dev/null',
      GIT_AUTHOR_NAME: 'greig.ai releases', GIT_AUTHOR_EMAIL: 'greig-ai-release@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'greig.ai releases', GIT_COMMITTER_EMAIL: 'greig-ai-release@users.noreply.github.com',
    },
  });
  const git = (args, input) => {
    const result = run(args, input);
    requireThat(result.status === 0, 'source_git_' + args[0].replaceAll('-', '_') + '_failed');
    return result.stdout;
  };

  const prefix = `sites/${site}/`;
  git(['init', '-q']);
  const additions = files.map(({ name, bytes }) => {
    const blob = git(['hash-object', '-w', '--stdin', '--no-filters'], bytes).trim();
    return `100644 ${blob}\t${prefix}${name}\0`;
  }).join('');
  let rejectedHead;
  for (let attempt = 0; attempt < 3; attempt++) {
    git(['fetch', '--no-tags', '--depth=1', remote, 'refs/heads/main']);
    const head = git(['rev-parse', 'FETCH_HEAD']).trim();
    requireThat(head !== rejectedHead, 'source_git_push_failed');
    git(['read-tree', head]);
    const oldFiles = git(['ls-files', '-z', '--', prefix]);
    if (oldFiles) git(['update-index', '--force-remove', '-z', '--stdin'], oldFiles);
    if (additions) git(['update-index', '-z', '--index-info'], additions);
    const tree = git(['write-tree']).trim();
    if (tree === git(['rev-parse', 'FETCH_HEAD^{tree}']).trim()) return head;
    const commit = git(['commit-tree', tree, '-p', head, '-m', `Record ${site}.greig.ai release ${release}`]).trim();
    if (run(['push', remote, commit + ':refs/heads/main']).status === 0) return commit;
    rejectedHead = head;
  }
  throw Error('source_git_push_failed');
}
