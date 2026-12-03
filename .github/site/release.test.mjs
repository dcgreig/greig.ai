import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { deploy, gitTransport } from './deploy.mjs';
import { releaseOperation, seal, snapshot, unseal, validateFiles } from './release.mjs';
import { recordSource } from './source.mjs';

const entries = [
  { name: 'index.html', bytes: Buffer.from('<!doctype html><p>Synthetic release</p>') },
  { name: 'assets/palette.css', bytes: Buffer.from('body { color: black; }') },
];
const manifest = validateFiles(entries);
const key = 'ad'.repeat(32);

test('only complete static, non-sensitive snapshots are accepted', async t => {
  for (const name of ['.htaccess', '.github/workflows/x.html', '../other.html', 'payload.php.html', 'x.sh']) {
    assert.throws(() => validateFiles([...entries, { name, bytes: Buffer.from('blocked') }]), /unsafe_release_path/);
  }
  for (const [snippet, error] of [
    ['<form></form>', /active_external/],
    ["<script>fetch('/api')</script>", /unsupported_browser/],
    ['<img src="https://example.invalid/image.png">', /external_resource/],
    ['password=synthetic', /potential_private/],
  ]) assert.throws(() => validateFiles([{ name: 'index.html', bytes: Buffer.from(snippet) }]), error);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-static-test-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = fs.realpathSync(temporary);
  fs.writeFileSync(path.join(root, 'index.html'), entries[0].bytes);
  fs.symlinkSync(path.join(root, 'index.html'), path.join(root, 'linked.html'));
  assert.throws(() => snapshot(root), /unsupported_release_file/);
});

test('archive is authenticated against the site, digest and content', () => {
  const archive = seal('mairi', { manifest, files: entries }, key);
  assert.equal(archive.includes(entries[0].bytes), false);
  assert.deepEqual(unseal('mairi', manifest.release, archive, key), entries);
  assert.throws(() => unseal('metis', manifest.release, archive, key));
  const altered = Buffer.from(archive);
  altered[altered.length - 1] ^= 1;
  assert.throws(() => unseal('mairi', manifest.release, altered, key));
});

test('local release validation and a disabled broker never make a network call', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-static-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = fs.realpathSync(directory);
  fs.writeFileSync(path.join(root, 'index.html'), entries[0].bytes);
  const readConfig = () => ({ enabled: false });
  const result = await releaseOperation({ site: 'mairi', args: { operation: 'release_check' }, root, readConfig });
  assert.equal(result.files[0].name, 'index.html');
  await assert.rejects(releaseOperation({ site: 'mairi', args: { operation: 'publish' }, root, readConfig }),
    /publishing_operator_setup_required/);
});

test('first publication pins the local bytes and dispatches from main with encrypted input', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-static-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = fs.realpathSync(directory);
  fs.writeFileSync(path.join(root, 'index.html'), entries[0].bytes);
  const { manifest: checked } = snapshot(root);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = { enabled: true, firstRelease: checked.release, encryptionKey: key, appId: '1',
    installationId: '2', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const gitWrites = [];
  globalThis.fetch = async (url, options) => {
    if (url === 'https://mairi.greig.ai/') return new Response(null, { status: 404,
      headers: { 'x-greig-release': 'empty', 'x-greig-previous': 'empty' } });
    if (url.endsWith('/app/installations/2/access_tokens')) return Response.json({ token: 'mock-github-token-fixture' });
    if (url.endsWith('?ref=greig-release-mairi')) return new Response(null, { status: 404 });
    if (options.method === 'PUT') {
      gitWrites.push(url);
      const body = JSON.parse(options.body);
      assert.equal(body.branch, 'greig-release-mairi');
      const archive = Buffer.from(body.content, 'base64');
      assert.equal(archive.includes(entries[0].bytes), false);
      assert.deepEqual(unseal('mairi', checked.release, archive, key), [entries[0]]);
      return Response.json({});
    }
    assert.match(url, /\/workflows\/greig-site\.yml\/dispatches$/);
    assert.deepEqual(JSON.parse(options.body), { ref: 'main', inputs: {
      site: 'mairi', mode: 'publish', release: checked.release, expected: 'empty',
    } });
    gitWrites.push(url);
    return Response.json({ workflow_run_id: 77 });
  };
  const inputs = { site: 'mairi', root, readConfig: () => config,
    args: { operation: 'publish', release: checked.release, expected: 'empty', confirmPublic: true } };
  await assert.rejects(releaseOperation({ ...inputs, readConfig: () => ({ ...config, firstRelease: '0'.repeat(64) }) }),
    /first_release_digest_not_armed/);
  assert.equal(gitWrites.length, 0);
  assert.equal((await releaseOperation(inputs)).runId, '77');
  assert.equal(gitWrites.length, 2);
});

test('Git transport fast-forwards the deployed branch and invokes its existing hook', t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-cpanel-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const remote = path.join(scratch, 'cpanel-repo');
  fs.mkdirSync(remote);
  const git = args => {
    const result = spawnSync('git', args, { cwd: remote, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '-q', '-b', 'main']);
  const apex = '<!doctype html><p>Existing landing page</p>';
  fs.writeFileSync(path.join(remote, 'index.html'), apex);
  git(['add', 'index.html']);
  git(['-c', 'user.name=Release fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial']);
  const before = git(['rev-parse', 'HEAD']);
  git(['config', 'receive.denyCurrentBranch', 'updateInstead']);
  fs.writeFileSync(path.join(remote, '.git/hooks/post-receive'),
    '#!/bin/sh\ncat > "$(git rev-parse --git-dir)/deployment-fixture"\n', { mode: 0o755 });
  const push = gitTransport(fs.realpathSync(scratch), {}, 'file://' + fs.realpathSync(remote));
  const request = { site: 'mairi', mode: 'preflight', release: 'empty', expected: 'empty',
    requestId: '46846977-875a-4b92-a51c-1d0344bb497a', files: [] };
  const commit = push(request);
  assert.equal(git(['rev-parse', 'HEAD']), commit);
  assert.equal(git(['rev-parse', 'HEAD^']), before);
  assert.equal(fs.readFileSync(path.join(remote, 'index.html'), 'utf8'), apex);
  assert.match(fs.readFileSync(path.join(remote, '.git/deployment-fixture'), 'utf8'), /refs\/heads\/main/);
  assert.deepEqual(git(['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']).split('\n').sort(),
    ['.cpanel.yml', '.github/site/cpanel_deploy.py', '.greig-deploy/request.json'].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(remote, '.greig-deploy/request.json'), 'utf8')), request);
  assert.equal(git(['status', '--porcelain']), '');
});

test('workflow preflight carries no site files and requires its own new native-hook receipt', async () => {
  let request;
  let checks = 0;
  const empty = { bootstrap: false, active: 'empty', previous: 'empty' };
  const checked = await deploy({ site: 'mairi', release: 'empty', expected: 'empty', mode: 'preflight' }, {
    push: value => {
      request = value;
      assert.deepEqual(value.files, []);
      return 'fixture-commit';
    },
    load: () => assert.fail('a preflight never loads the creative draft'),
    record: () => assert.fail('a preflight never records site source'),
    pointer: async () => {
      if (++checks < 3) return empty;
      return { ...empty, bootstrap: true, requestId: request.requestId };
    },
    pause: async () => {},
  });
  assert.equal(checks, 3);
  assert.deepEqual(checked, { status: 'ready', release: 'empty', previous: 'empty', commit: 'fixture-commit' });
});

test('workflow doubles checks the deployed bytes after publishing through the hook', async () => {
  const old = '1'.repeat(64);
  let request;
  let verified = false;
  const current = { bootstrap: true, active: old, previous: 'empty' };
  const result = await deploy({ site: 'mairi', release: manifest.release, expected: old, mode: 'publish' }, {
    load: async () => entries,
    push: value => { request = value; return 'fixture-commit'; },
    pointer: async () => request ? { bootstrap: true, active: manifest.release, previous: old, requestId: request.requestId } : current,
    verify: async (pointer, files) => {
      assert.equal(pointer.previous, old);
      assert.deepEqual(files, entries);
      verified = true;
    },
    record: (_scratch, release) => {
      assert.equal(verified, true);
      assert.deepEqual(release, { site: 'mairi', release: manifest.release, files: entries });
      return 'source-commit';
    },
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.sourceCommit, 'source-commit');
  assert.equal(Buffer.from(request.files[0][1], 'base64').compare(entries[0].bytes), 0);
});

test('a source retry requires the current deployment receipt and verifies the live files again', async () => {
  const expected = '1'.repeat(64);
  const release = manifest.release;
  const args = { site: 'mairi', mode: 'publish', release, expected };
  const pointer = { bootstrap: true, active: release, previous: expected };
  const inject = {
    pointer: async () => pointer,
    load: async () => entries,
    push: () => assert.fail('a retry must never redeploy'),
    verify: async () => { throw Error('public_file_mismatch'); },
    record: () => assert.fail('a failed verification must never record source'),
  };
  await assert.rejects(deploy(args, inject), /stale_or_invalid_release_request/);
  pointer.requestId = '46846977-875a-4b92-a51c-1d0344bb497a';
  await assert.rejects(deploy(args, inject), /public_file_mismatch/);
  const result = await deploy(args, { ...inject, verify: async () => {}, record: () => 'source-commit' });
  assert.deepEqual(result, { status: 'verified', release, previous: expected, sourceCommit: 'source-commit' });
});

test('source commits replace only the selected site, preserve exact bytes, and can be replayed', t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'greig-source-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const remote = path.join(scratch, 'github.git');
  const git = (args, cwd = scratch) => {
    const result = spawnSync('git', args, { cwd });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  git(['init', '-q', '--bare', '-b', 'main', remote]);
  git(['init', '-q', '-b', 'main']);
  for (const [name, content] of Object.entries({
    'index.html': 'Apex', 'sites/metis/index.html': 'Metis', 'sites/mairi/old.css': 'Old',
    '.gitattributes': '*.html text eol=lf\n',
  })) {
    fs.mkdirSync(path.dirname(path.join(scratch, name)), { recursive: true });
    fs.writeFileSync(path.join(scratch, name), content);
  }
  git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial']);
  git(['push', remote, 'main']);
  const edition = { name: 'v1/index.html', bytes: Buffer.from('<p>Original edition</p>\r\n') };
  const asset = { name: 'v1/assets/image.png', bytes: Buffer.from([0, 255, 42]) };
  const files = [...entries, edition, asset];
  const request = { site: 'mairi', release: validateFiles(files).release, files };
  const record = snapshot => recordSource(scratch, snapshot, {}, 'file://' + remote);
  const first = record(request);
  assert.equal(record(request), first);
  const show = name => git(['show', `${first}:${name}`], remote);
  assert.deepEqual(show('sites/mairi/v1/index.html'), edition.bytes);
  assert.deepEqual(show('sites/mairi/v1/assets/image.png'), asset.bytes);
  assert.equal(show('sites/metis/index.html').toString(), 'Metis');
  assert.equal(show('index.html').toString(), 'Apex');
  const paths = () => git(['ls-tree', '-r', '--name-only', 'main', '--', 'sites/mairi/'], remote).toString();
  assert.doesNotMatch(paths(), /old\.css/);
  const rollback = record({ ...request, release: manifest.release, files: entries });
  assert.doesNotMatch(paths(), /v1\//);
  assert.equal(git(['rev-parse', `${rollback}^`], remote).toString().trim(), first);
  record({ ...request, release: 'empty', files: [] });
  assert.equal(paths(), '');
  assert.deepEqual(show('sites/mairi/v1/index.html'), edition.bytes);
});
