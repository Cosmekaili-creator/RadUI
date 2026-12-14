# SPDX-License-Identifier: AGPL-3.0-or-later
"""Radicale's login cache (``cache_logins``): what an operator can rely on.

Runs only with ``RADUI_AUTHCACHE=1`` (``RADUI_AUTHCACHE=1 python3 -m unittest
backend/tests/integration/test_auth_cache.py``, on a throwaway stack). The stack is
the integration ``Stack`` with the three cache lines of the deployment template and
an expiry of 5 seconds, so the test does not wait 120.

Measured facts, which docs/SECURITY-MODEL.md and SECURITY.md state:

* disabled account: its own collection answers 403 at once (the rights plugin drops
  its rules on the next request); the root listing answers 207 until the cache entry
  expires, then 401;
* changed password: the NEW password works at once; the OLD one still authenticates
  (207) until the entry expires, then 401; a hit does not extend the entry;
* a failed login is not cached: every wrong password gives a "Failed login attempt"
  line (the one the fail2ban filter reads), also the second and third time.
"""
import contextlib
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness as H  # noqa: E402
from plugin import support  # noqa: E402

EXPIRY = 5
ENABLED = os.environ.get("RADUI_AUTHCACHE") == "1"
PORTS = range(15380, 15385)
DIR = os.path.join(H.REPO, ".throwaway", "authcache")


class CacheStack(H.Stack):
    """The integration Stack on its own ports and directory, with the login cache on."""

    def __init__(self, name, **kw):
        saved = (H.RADICALE_PORTS, H.BACKEND_PORTS, H.BASE_DIR)
        H.RADICALE_PORTS, H.BACKEND_PORTS = PORTS, range(15385, 15390)
        H.BASE_DIR = DIR
        try:
            super().__init__(name, **kw)
        finally:
            H.RADICALE_PORTS, H.BACKEND_PORTS, H.BASE_DIR = saved

    def _write_radicale_conf(self):
        super()._write_radicale_conf()
        with open(self.radicale_conf) as fh:
            text = fh.read()
        text = text.replace(
            "htpasswd_encryption = bcrypt",
            "htpasswd_encryption = bcrypt\ncache_logins = True\n"
            "cache_successful_logins_expiry = %d\n"
            "cache_failed_logins_max_count = 0" % EXPIRY)
        with open(self.radicale_conf, "w") as fh:
            fh.write(text)

    def close(self):
        super().close()
        with contextlib.suppress(OSError):
            os.rmdir(DIR)

    def make_user(self, login):
        r = self.api("POST", "/accounts", "alice",
                     {"login": login, "displayName": login.title(),
                      "type": "person", "admin": False, "generate": True})
        if r.status != 201:
            raise RuntimeError("create %s: %s %s" % (login, r.status, r.json))
        self.pw[login] = r.json["password"]

    def root(self, login, password=None):
        return self.dav("PROPFIND", "/", login, None,
                        dict(support.XML_HDR, Depth="0"), password=password).status

    def own(self, login):
        return self.dav("PROPFIND", "/%s/cal/" % login, login, None,
                        dict(support.XML_HDR, Depth="0")).status


@unittest.skipUnless(ENABLED, "set RADUI_AUTHCACHE=1 to run the login-cache measurements")
@H.requires_radicale
class AuthCacheTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stack = CacheStack("authcache").up()

    @classmethod
    def tearDownClass(cls):
        cls.stack.close()

    def test_1_disabled_account_authenticates_but_reaches_no_collection(self):
        s = self.stack
        s.make_user("p-one")
        self.assertEqual(s.mkcalendar("p-one", "p-one", "cal").status, 201)
        self.assertEqual(s.root("p-one"), 207)  # primes the cache
        self.assertEqual(s.own("p-one"), 207)
        r = s.api("PATCH", "/accounts/p-one", "alice", {"disabled": True})
        self.assertEqual(r.status, 200, r.json)
        t0 = time.monotonic()
        self.assertEqual(s.own("p-one"), 403, "own collection: refused at once")
        self.assertEqual(s.root("p-one"), 207, "root listing: still authenticated from the cache")
        self.assertEqual(s.api("GET", "/me", "p-one").status, 403, "the API refuses it on the next request")
        time.sleep(max(0, EXPIRY + 1.0 - (time.monotonic() - t0)))
        self.assertEqual(s.root("p-one"), 401, "after the cache time the login no longer authenticates")

    def test_2_changed_password_old_one_works_until_the_entry_expires(self):
        s = self.stack
        s.make_user("p-two")
        old = s.pw["p-two"]
        self.assertEqual(s.root("p-two"), 207)  # primes the cache with the old password
        r = s.api("POST", "/accounts/p-two/password", "alice", {"generate": True})
        self.assertEqual(r.status, 200, r.json)
        new = r.json["password"]
        t0 = time.monotonic()
        self.assertEqual(s.root("p-two", new), 207, "the new password works at once")
        self.assertEqual(s.root("p-two", old), 207, "the old password still authenticates (cached)")
        time.sleep(max(0, EXPIRY + 1.0 - (time.monotonic() - t0)))
        self.assertEqual(s.root("p-two", old), 401, "after the cache time the old password is refused")
        self.assertEqual(s.root("p-two", new), 207)

    def test_3_failed_logins_are_never_cached(self):
        s = self.stack
        s.make_user("p-three")
        before = s.radicale_log_text().count("Failed login attempt")
        for _ in range(3):
            self.assertEqual(s.root("p-three", "not-the-password"), 401)
        lines = [ln for ln in s.radicale_log_text().splitlines() if "Failed login attempt" in ln]
        self.assertEqual(len(lines) - before, 3, "each wrong password logs a failed-login line")


if __name__ == "__main__":
    unittest.main()
