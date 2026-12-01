"""Exercise the cPanel task with disposable roots and no external requests."""

import base64
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cpanel_deploy import deploy, previous_policy


def publication(mode, release="empty", expected="empty", files=None):
    return dict(site="mairi", mode=mode, release=release, expected=expected,
                requestId="46846977-875a-4b92-a51c-1d0344bb497a", files=files or [])


def bundle(html):
    manifest = [{"name": "index.html", "sha256": hashlib.sha256(html).hexdigest()}]
    release = hashlib.sha256(json.dumps(manifest, separators=(",", ":")).encode()).hexdigest()
    return release, [["index.html", base64.b64encode(html).decode()]]


class CpanelDeployment(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory(prefix="greig-cpanel-fixture-")
        self.addCleanup(work.cleanup)
        self.apex = Path(work.name).resolve()
        self.sites = self.apex / "sites"
        self.site = self.sites / "mairi"
        self.site.mkdir(parents=True)
        (self.apex / "index.html").write_bytes(b"Existing apex")
        (self.sites / "metis").mkdir()
        (self.sites / "metis/index.html").write_bytes(b"Other site")
        self.receipts = []

    def verify(self, site, release, expected, files):
        self.assertEqual(site, "mairi")
        policy = (self.site / ".htaccess").read_text()
        self.assertTrue(policy.startswith(f"# greig-site v2 {release} {expected} pending\n"))
        if files:
            self.assertEqual((self.site / ".greig-releases" / release / "index.html").read_bytes(),
                             files["index.html"])
        self.receipts.append(release)

    def test_first_publish_and_rollback_leave_apex_and_other_site_untouched(self):
        self.assertEqual(deploy(publication("preflight"), self.sites, self.verify), "empty")
        self.assertFalse((self.site / ".greig-releases").exists())
        html = b"<p>Exact synthetic creative bytes</p>"
        release, files = bundle(html)
        self.assertEqual(deploy(publication("publish", release, files=files), self.sites, self.verify), release)
        self.assertEqual(previous_policy(self.site, "mairi")[1:], (release, "empty"))
        self.assertEqual(deploy(publication("rollback", expected=release), self.sites, self.verify), "empty")
        self.assertEqual(previous_policy(self.site, "mairi")[1:], ("empty", release))
        self.assertEqual((self.apex / "index.html").read_bytes(), b"Existing apex")
        self.assertEqual((self.sites / "metis/index.html").read_bytes(), b"Other site")
        self.assertEqual(self.receipts, ["empty", release, "empty"])

    def test_failed_verification_restores_exact_previous_policy(self):
        deploy(publication("preflight"), self.sites, self.verify)
        original = (self.site / ".htaccess").read_bytes()
        release, files = bundle(b"<p>Fixture</p>")

        def fail(*_):
            raise ValueError("synthetic HTTPS failure")

        with self.assertRaisesRegex(ValueError, "synthetic HTTPS failure"):
            deploy(publication("publish", release, files=files), self.sites, fail)
        self.assertEqual((self.site / ".htaccess").read_bytes(), original)
        self.assertEqual(deploy(publication("publish", release, files=files), self.sites, self.verify), release)

    def test_unrecognized_configuration_and_traversal_fail_closed(self):
        (self.site / ".htaccess").write_text("Existing operator policy\n")
        with self.assertRaisesRegex(ValueError, "unrecognized_host_configuration"):
            deploy(publication("preflight"), self.sites, self.verify)
        (self.site / ".htaccess").unlink()
        deploy(publication("preflight"), self.sites, self.verify)
        release, files = bundle(b"<p>Fixture</p>")
        files.append(["../metis/index.html", files[0][1]])
        with self.assertRaisesRegex(ValueError, "unsafe_release_path"):
            deploy(publication("publish", release, files=files), self.sites, self.verify)
        self.assertEqual((self.sites / "metis/index.html").read_bytes(), b"Other site")


if __name__ == "__main__":
    unittest.main()
