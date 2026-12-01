import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, sign } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const SITES = Object.freeze({
  engineer: 'mairi', main: 'metis', markets: 'moneta', screen: 'ariadne',
  health: 'hestia', grounds: 'staats',
});
const repo = 'https://api.github.com/repos/dcgreig/greig.ai';
const format = Buffer.from('GREIG1');
const maxTotal = 20 * 1024 * 1024;
const maxFile = 8 * 1024 * 1024;
const filename = /^[a-z0-9][a-z0-9_.-]{0,79}$/i;
const textTypes = new Set(['html', 'css', 'js', 'mjs', 'svg', 'txt', 'json']);
const staticTypes = new Set([...textTypes, 'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'ico', 'woff2', 'mp3', 'ogg']);
const privatePatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16})\b/i,
  /(?:\/Users\/|\/home\/|\.openclaw|ObsidianVaults|EPISODE\.md|SELF_MODEL\.md|api[_-]?key\s*[:=]|password\s*[:=])/i,
  /(?:file:\/\/|localhost\b|127\.0\.0\.1|169\.254\.|192\.168\.|https?:\/\/10\.|\bmailto:)/i,
];
const decoder = new TextDecoder('utf-8', { fatal: true });

export const digest = value => createHash('sha256').update(value).digest('hex');
export const releaseId = id => typeof id === 'string' && id.length === 64 && /^[0-9a-f]+$/.test(id);
export const pointerId = id => id === 'empty' || releaseId(id);
export function requireThat(condition, code) {
  if (!condition) throw Error(code);
}

export async function responseBytes(response, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    requireThat((size += chunk.length) <= max, 'remote_response_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function validPath(name) {
  const pieces = name.split('/');
  return name.length <= 240 && pieces.length <= 8 &&
    pieces.every(part => filename.test(part) && !part.endsWith('.')) &&
    staticTypes.has(path.posix.extname(pieces.at(-1)).slice(1).toLowerCase()) &&
    !pieces.some(part => /(?:^|\.)(?:php\d*|phtml|pht|phar|cgi|pl|shtml|fcgi|asp[x]?|jsp|exe|sh)(?:\.|$)/i.test(part));
}

function reviewText(buffer, extension) {
  const text = decoder.decode(buffer);
  requireThat(!text.includes('\0') && !privatePatterns.some(pattern => pattern.test(text)), 'potential_private_content');
  if (!['html', 'css', 'js', 'mjs', 'svg'].includes(extension)) return;
  requireThat(!/<\s*(?:form|input|textarea|iframe|frame|embed|object|applet|base)\b|<meta\b[^>]*http-equiv\b/i.test(text),
    'active_external_content_or_input_form');
  requireThat(!/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|serviceWorker|RTCPeerConnection|postMessage)\s*\(|\b(?:document\s*\.\s*cookie|(?:window|document)\s*\.\s*location)\b|\bjavascript\s*:/i.test(text),
    'unsupported_browser_network_or_navigation');
  const localOnly = text.replace(/https:\/\/fonts\.googleapis\.com\/css2\?[a-z0-9%&;=+:,.@_-]+/gi, '')
    .replace(/https?:\/\/www\.w3\.org\/2000\/svg/g, '');
  requireThat(!/(?:https?:\/\/|["'(=]\s*\/\/[^/]|\bdata:(?!image\/|font\/|audio\/))/i.test(localOnly),
    'external_resource_not_allowed');
}

export function validateFiles(entries) {
  requireThat(Array.isArray(entries) && entries.length > 0 && entries.length <= 400, 'site_file_count');
  let size = 0;
  const seen = new Set();
  for (const entry of entries) {
    const { name, bytes } = entry;
    requireThat(typeof name === 'string' && validPath(name) && !seen.has(name.toLowerCase()), 'unsafe_release_path');
    seen.add(name.toLowerCase());
    requireThat(Buffer.isBuffer(bytes) && bytes.length <= maxFile && (size += bytes.length) <= maxTotal, 'site_size_limit');
    const extension = name.split('.').at(-1).toLowerCase();
    if (textTypes.has(extension)) reviewText(bytes, extension);
  }
  requireThat(entries.some(entry => entry.name === 'index.html' && entry.bytes.length), 'index_html_required');
  const files = entries.map(({ name, bytes }) => ({ name, sha256: digest(bytes) }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { release: digest(JSON.stringify(files)), files, byteCount: size };
}

export function snapshot(root) {
  requireThat(fs.realpathSync(root) === root, 'unsafe_draft_root');
  const files = [];
  let size = 0;
  function walk(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      requireThat(filename.test(entry.name) && !entry.name.endsWith('.') && name.split('/').length <= 8, 'unsafe_release_path');
      const source = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(source, name + '/');
        continue;
      }
      requireThat(entry.isFile() && validPath(name) && files.length < 400, 'unsupported_release_file');
      const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = fs.fstatSync(fd);
        requireThat(stat.isFile() && stat.nlink === 1 && stat.size <= maxFile &&
          (size += stat.size) <= maxTotal, 'unsafe_or_oversize_release_file');
        files.push({ name, bytes: fs.readFileSync(fd) });
      } finally {
        fs.closeSync(fd);
      }
    }
  }
  walk(root);
  return { files, manifest: validateFiles(files) };
}

function cipherKey(value) {
  requireThat(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'release_encryption_key_required');
  return Buffer.from(value, 'hex');
}

export function seal(site, bundle, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(key), iv);
  cipher.setAAD(Buffer.from(site + ':' + bundle.manifest.release));
  const body = gzipSync(Buffer.from(JSON.stringify(bundle.files.map(({ name, bytes }) => [name, bytes.toString('base64')]))));
  const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([format, iv, cipher.getAuthTag(), encrypted]);
}

export function unseal(site, release, bytes, key) {
  requireThat(releaseId(release) && bytes.length > 34 && bytes.length <= maxTotal * 2 &&
    bytes.subarray(0, 6).equals(format), 'invalid_encrypted_release');
  const decipher = createDecipheriv('aes-256-gcm', cipherKey(key), bytes.subarray(6, 18));
  decipher.setAAD(Buffer.from(site + ':' + release));
  decipher.setAuthTag(bytes.subarray(18, 34));
  const plaintext = Buffer.concat([decipher.update(bytes.subarray(34)), decipher.final()]);
  const files = JSON.parse(gunzipSync(plaintext, { maxOutputLength: maxTotal * 2 }))
    .map(([name, encoded]) => ({ name, bytes: Buffer.from(encoded, 'base64') }));
  requireThat(validateFiles(files).release === release, 'release_digest_mismatch');
  return files;
}

export function archiveUrl(site, release) {
  requireThat(Object.values(SITES).includes(site) && releaseId(release), 'invalid_release_selector');
  return repo + '/contents/releases/' + release + '.bin';
}
export const archiveRef = site => 'greig-release-' + site;

async function github(url, token, { method = 'GET', body, accept = 'application/vnd.github+json', allowMissing = false } = {}) {
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(40_000),
    headers: { Authorization: 'Bearer ' + token, Accept: accept,
      'X-GitHub-Api-Version': '2026-03-10', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (response.status === 404 && allowMissing) return null;
  requireThat(response.ok, 'github_release_http_' + response.status);
  return response;
}

async function appToken(config) {
  const { appId, installationId, privateKey } = config;
  requireThat(/^\d{1,20}$/.test(appId) && /^\d{1,20}$/.test(installationId) &&
    typeof privateKey === 'string', 'github_app_configuration_required');
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: appId, iat: now - 30, exp: now + 540 });
  const jwt = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url');
  const response = await github('https://api.github.com/app/installations/' + installationId + '/access_tokens', jwt, {
    method: 'POST',
    body: { repositories: ['greig.ai'], permissions: { contents: 'write', actions: 'write' } },
  });
  const { token } = await response.json();
  requireThat(typeof token === 'string' && token.length > 10, 'github_app_token_missing');
  return token;
}

export async function getArchive(site, release, token, allowMissing = false) {
  const response = await github(archiveUrl(site, release) + '?ref=' + archiveRef(site), token, {
    accept: 'application/vnd.github.raw+json', allowMissing,
  });
  return response && await responseBytes(response, maxTotal * 2);
}

export async function publicPointer(site) {
  requireThat(Object.values(SITES).includes(site), 'invalid_public_site');
  const url = 'https://' + site + '.greig.ai/';
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(12_000), headers: { 'Cache-Control': 'no-cache' },
  });
  const active = response.headers.get('x-greig-release');
  const previous = response.headers.get('x-greig-previous');
  const requestId = response.headers.get('x-greig-request');
  if (active === null) {
    await response.body?.cancel();
    requireThat([403, 404].includes(response.status), 'no_verified_empty_host_or_release');
    return { active: 'empty', previous: 'empty', url, bootstrap: false };
  }
  requireThat(pointerId(active) && pointerId(previous) &&
    (active === 'empty' ? response.status === 404 : response.ok), 'invalid_public_release_pointer');
  const html = active === 'empty' ? null : await responseBytes(response, maxFile);
  if (!html) await response.body?.cancel();
  return { active, previous, url, bootstrap: true,
    ...(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId ?? '') && { requestId }),
    ...(html && { indexSha256: digest(html) }) };
}

export async function verifyPublicFiles(pointer, files) {
  const manifest = validateFiles(files);
  requireThat(pointer.active === manifest.release &&
    pointer.indexSha256 === manifest.files.find(file => file.name === 'index.html').sha256, 'public_index_hash_mismatch');
  const signal = AbortSignal.timeout(45_000);
  const assets = manifest.files.filter(file => file.name !== 'index.html');
  for (let offset = 0; offset < assets.length; offset += 8) {
    await Promise.all(assets.slice(offset, offset + 8).map(async file => {
      const response = await fetch(pointer.url + file.name.split('/').map(encodeURIComponent).join('/'), {
        redirect: 'error', signal, headers: { 'Cache-Control': 'no-cache' },
      });
      requireThat(response.ok && response.headers.get('x-greig-release') === manifest.release &&
        digest(await responseBytes(response, maxFile)) === file.sha256, 'public_asset_hash_mismatch');
    }));
  }
}

async function runStatus(site, id, token) {
  requireThat(typeof id === 'string' && /^\d{1,20}$/.test(id), 'invalid_release_run_id');
  const response = await github(repo + '/actions/runs/' + id, token);
  const run = await response.json();
  const [prefix, owner, kind, target] = String(run.display_title).split(':');
  requireThat(prefix === 'greig' && owner === site && ['publish', 'rollback'].includes(kind) &&
    pointerId(target) && run.head_branch === 'main' && run.path?.split('@')[0] === '.github/workflows/greig-site.yml',
  'release_run_not_owned_by_site');
  return { id, requested: target, status: run.status, conclusion: run.conclusion };
}

export async function releaseOperation({ site, args, root, readConfig }) {
  const { operation } = args;
  if (operation === 'release_check') return snapshot(root).manifest;
  const config = readConfig();
  requireThat(config.enabled === true, 'publishing_operator_setup_required');
  const current = await publicPointer(site);
  if (operation === 'verify') {
    const token = args.runId || current.active !== 'empty' ? await appToken(config) : null;
    const run = args.runId ? await runStatus(site, args.runId, token) : undefined;
    const info = { ...current, ...(run && { run }) };
    if (current.active === 'empty') return { status: 'empty', ...info };
    const files = unseal(site, current.active, await getArchive(site, current.active, token), config.encryptionKey);
    try {
      await verifyPublicFiles(current, files);
      return { status: 'verified', ...info };
    } catch {
      return { status: 'public_content_mismatch', ...info };
    }
  }
  requireThat(args.confirmPublic === true, 'public_release_confirmation_required');
  requireThat(current.bootstrap, 'hostgator_preflight_required');
  requireThat(args.expected === current.active, 'public_release_changed_check_again');
  let target;
  let bundle;
  if (operation === 'publish') {
    bundle = snapshot(root);
    target = bundle.manifest.release;
    requireThat(args.release === target, 'draft_changed_run_release_check_again');
    if (current.active === 'empty' && current.previous === 'empty') {
      requireThat(config.firstRelease === target, 'first_release_digest_not_armed');
    }
  } else {
    requireThat(operation === 'rollback' && current.bootstrap && current.active !== current.previous &&
      args.release === current.previous, 'rollback_requires_verified_previous_release');
    target = current.previous;
  }
  if (target === current.active) return { status: 'already_live', release: target };
  const token = await appToken(config);
  if (target !== 'empty') {
    const archived = await getArchive(site, target, token, Boolean(bundle));
    if (archived) unseal(site, target, archived, config.encryptionKey);
    else {
      requireThat(bundle, 'rollback_archive_missing');
      await github(archiveUrl(site, target), token, {
        method: 'PUT',
        body: { message: 'Archive greig.ai release ' + target, branch: archiveRef(site),
          content: seal(site, bundle, config.encryptionKey).toString('base64') },
      });
    }
  }
  const response = await github(repo + '/actions/workflows/greig-site.yml/dispatches', token, {
    method: 'POST', body: { ref: 'main', inputs: { site, mode: operation, release: target, expected: current.active } },
  });
  const run = response.status !== 204 ? await response.json() : {};
  return { status: 'queued', release: target, previous: current.active, ...(run.workflow_run_id && { runId: String(run.workflow_run_id) }),
    next: 'verify', url: current.url };
}
