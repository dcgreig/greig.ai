"""The fixed cPanel post-receive task for greig.ai static sites."""

import base64
from concurrent.futures import ThreadPoolExecutor
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener


REPOSITORY = Path("/home3/dgreig/repositories/greig.ai")
SITES_ROOT = Path("/home3/dgreig/public_html/greig.ai/sites")
SITES = {"mairi", "metis", "moneta", "ariadne", "hestia", "staats"}
INDEX = "index.html"
HEX = re.compile(r"[0-9a-f]{64}")
REQUEST_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
SEGMENT = re.compile(r"[a-z0-9][a-z0-9_.-]{0,79}", re.IGNORECASE)
STATIC = {"html", "css", "js", "mjs", "svg", "txt", "json", "png", "jpg", "jpeg",
          "webp", "avif", "gif", "ico", "woff2", "mp3", "ogg"}
SERVER_CODE = re.compile(r"(?:^|\.)(?:php\d*|phtml|pht|phar|cgi|pl|shtml|fcgi|asp[x]?|jsp|exe|sh)(?:\.|$)", re.IGNORECASE)
LIMIT_FILE = 8 * 1024 * 1024
LIMIT_TOTAL = 20 * 1024 * 1024
POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; media-src 'self'; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; worker-src 'none'"


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def pointer_id(value):
    return isinstance(value, str) and (value == "empty" or HEX.fullmatch(value))


def apache(site, active, previous, receipt):
    check(site in SITES and pointer_id(active) and pointer_id(previous), "invalid_host_pointer")
    check(receipt == "pending" or REQUEST_ID.fullmatch(receipt), "invalid_request_receipt")
    destination = f".greig-releases/{active}"
    # HostGator's inherited 404 document drops the deployment headers.
    routes = ["ErrorDocument 404 default", "RewriteRule ^ - [R=404,END]"] if active == "empty" else [
        f"RewriteRule ^$ {destination}/index.html [END]",
        f"RewriteRule ^([A-Za-z0-9][A-Za-z0-9_/.-]*/)$ {destination}/$1index.html [END]",
        f"RewriteRule ^([A-Za-z0-9][A-Za-z0-9_/.-]*)$ {destination}/$1 [END]",
        "RewriteRule ^ - [R=404,END]",
    ]
    return ("\n".join([
        f"# greig-site v2 {active} {previous} {receipt}",
        "Options -Indexes -ExecCGI -Includes -MultiViews",
        "DirectoryIndex disabled",
        r'<FilesMatch "(?i)\.(?:html|css|js|mjs|svg|txt|json|png|jpe?g|webp|avif|gif|ico|woff2|mp3|ogg)$">',
        "  SetHandler default-handler",
        "</FilesMatch>",
        f'Header always set Content-Security-Policy "{POLICY}"',
        'Header always set Referrer-Policy "no-referrer"',
        'Header always set X-Content-Type-Options "nosniff"',
        'Header always set Cache-Control "no-store"',
        f'Header always set X-Greig-Release "{active}"',
        f'Header always set X-Greig-Previous "{previous}"',
        f'Header always set X-Greig-Request "{receipt}"',
        "RewriteEngine On",
        rf"RewriteCond %{{HTTP_HOST}} !^{site}\.greig\.ai(?::443|:80)?$ [NC]",
        "RewriteRule ^ - [R=404,END]",
        r"RewriteRule ^\.well-known/(?:acme-challenge|pki-validation)/[a-zA-Z0-9_.-]+$ - [END]",
        "RewriteCond %{HTTPS} !=on",
        f"RewriteRule ^ https://{site}.greig.ai%{{REQUEST_URI}} [R=301,END,NE]",
        r'RewriteRule "(^|/)\." - [R=404,END]',
        *routes, "",
    ])).encode()


def previous_policy(root, site):
    file = root / ".htaccess"
    if not file.exists() and not file.is_symlink():
        check({entry.name for entry in root.iterdir()} <= {".well-known", "cgi-bin"}, "cpanel_site_root_is_not_empty")
        return None, "empty", "empty"
    info = file.lstat()
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size < 8192, "cpanel_site_policy_invalid")
    original = file.read_bytes()
    line = original.split(b"\n", 1)[0].decode("ascii")
    parts = line.split(" ")
    check(len(parts) == 6 and parts[:3] == ["#", "greig-site", "v2"], "unrecognized_host_configuration")
    active, previous, receipt = parts[3:]
    check(receipt != "pending" and original == apache(site, active, previous, receipt), "unrecognized_host_configuration")
    return original, active, previous


def files_for(encoded, release):
    check(isinstance(encoded, list) and 0 < len(encoded) <= 400, "invalid_release_files")
    files = {}
    seen = set()
    total = 0
    for name, data in encoded:
        parts = name.split("/")
        check(len(name) <= 240 and len(parts) <= 8 and Path(parts[-1]).suffix[1:].lower() in STATIC
              and all(SEGMENT.fullmatch(part) and not part.endswith(".") and not SERVER_CODE.search(part) for part in parts)
              and name.lower() not in seen, "unsafe_release_path")
        seen.add(name.lower())
        value = base64.b64decode(data, validate=True)
        total += len(value)
        check(len(value) <= LIMIT_FILE and total <= LIMIT_TOTAL, "release_size_limit")
        files[name] = value
    check(files.get(INDEX), "index_html_required")
    manifest = [{"name": name, "sha256": hashlib.sha256(files[name]).hexdigest()} for name in sorted(files)]
    fingerprint = hashlib.sha256(json.dumps(manifest, separators=(",", ":")).encode()).hexdigest()
    check(fingerprint == release, "release_digest_mismatch")
    return files


def stage_release(root, release, files):
    versions = root / ".greig-releases"
    versions.mkdir(mode=0o755, exist_ok=True)
    check(versions.resolve(strict=True) == versions, "unsafe_host_release_directory")
    destination = versions / release
    if destination.exists() or destination.is_symlink():
        check(destination.is_dir() and destination.resolve() == destination, "unsafe_host_release_directory")
        recorded = {str(entry.relative_to(destination)) for entry in destination.rglob("*") if not entry.is_dir()}
        check(recorded == set(files), "stored_release_files_mismatch")
        for name, content in files.items():
            entry = destination / name
            info = entry.lstat()
            check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == len(content)
                  and entry.resolve() == entry and entry.read_bytes() == content, "stored_release_file_mismatch")
        return
    staging = Path(tempfile.mkdtemp(prefix="pending-", dir=versions))
    try:
        os.chmod(staging, 0o755)
        for name, content in files.items():
            target = staging / name
            target.parent.mkdir(parents=True, mode=0o755, exist_ok=True)
            target.write_bytes(content)
            target.chmod(0o644)
        os.rename(staging, destination)
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def switch(root, content):
    fd, name = tempfile.mkstemp(prefix=".greig-config-", dir=root)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o644)
            stream.write(content)
        os.replace(name, root / ".htaccess")
    finally:
        Path(name).unlink(missing_ok=True)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def verify_public(site, release, previous, files):
    deadline = time.monotonic() + 45
    def verify(name, expected):
        suffix = "" if name == INDEX else quote(name)
        budget = deadline - time.monotonic()
        check(budget > 0, "public_verification_timed_out")
        request = Request(f"https://{site}.greig.ai/{suffix}", headers={"Cache-Control": "no-cache", "User-Agent": "greig.ai-deploy/1.0"})
        try:
            response = build_opener(NoRedirect).open(request, timeout=min(10, budget))
        except HTTPError as error:
            response = error
        with response:
            check(response.code == (404 if expected is None else 200)
                  and response.headers.get("X-Greig-Release") == release
                  and response.headers.get("X-Greig-Previous") == previous, "public_pointer_verification_failed")
            if expected is not None:
                check(response.read(len(expected) + 1) == expected, "public_file_verification_failed")
    if release == "empty":
        verify(INDEX, None)
        return
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda item: verify(*item), files.items()))


def deploy(request, sites_root, verify=verify_public):
    check(isinstance(request, dict) and set(request) == {"site", "mode", "release", "expected", "requestId", "files"},
          "invalid_deployment_request")
    site, mode, release, expected, receipt, encoded = (request[field] for field in
        ("site", "mode", "release", "expected", "requestId", "files"))
    check(site in SITES and mode in {"preflight", "publish", "rollback"} and pointer_id(release)
          and pointer_id(expected) and isinstance(receipt, str) and REQUEST_ID.fullmatch(receipt),
          "invalid_deployment_selector")
    root = sites_root / site
    check(root.is_dir() and root.resolve(strict=True) == root and root.stat().st_uid == os.getuid(),
          "unsafe_or_missing_site_document_root")
    original, current, previous = previous_policy(root, site)
    check(current == expected and (mode == "preflight" and release == expected == "empty" or
          original is not None and release != expected and
          (mode == "publish" and release != "empty" or mode == "rollback" and release == previous)),
          "stale_or_invalid_deployment_request")
    if release == "empty":
        check(encoded == [], "empty_release_contains_files")
        files = {}
    else:
        files = files_for(encoded, release)
        stage_release(root, release, files)
    switch(root, apache(site, release, expected, "pending"))
    try:
        verify(site, release, expected, files)
        switch(root, apache(site, release, expected, receipt))
    except BaseException:
        if original is None:
            (root / ".htaccess").unlink()
        else:
            switch(root, original)
        raise
    return release


def main():
    source = REPOSITORY / ".greig-deploy/request.json"
    if not source.exists():
        print("No greig.ai site release requested.")
        return
    lock_path = REPOSITORY.parent / ".greig-ai-deploy.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        check(source.resolve() == source and source.stat().st_size < LIMIT_TOTAL * 2, "release_request_file_invalid")
        request = json.loads(source.read_text())
        print("Verified greig.ai release " + deploy(request, SITES_ROOT))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        reason = str(error)
        print(reason if re.fullmatch(r"[a-z0-9_]+", reason) else "cpanel_deployment_failed", file=sys.stderr)
        sys.exit(1)
