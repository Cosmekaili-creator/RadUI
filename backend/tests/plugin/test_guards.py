# SPDX-License-Identifier: AGPL-3.0-or-later
"""Plugin tests (k) and (l): the collection-move guard and the orphan-grant
guard. The fail-closed logic runs against stub classes, the loader path and
the grant matcher against the installed Radicale (in a subprocess, so the
patches never leak into the test process)."""
import unittest

from .support import info, requires_radicale, run_inproc


@requires_radicale
class Guards(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.res = run_inproc("guards")
        info("(k, l) guards scenario ok: %d results" % len(cls.res))

    # -- (k) collection move ---------------------------------------------------
    def test_k_install_is_idempotent(self):
        self.assertEqual(self.res["move_first"], "installed")
        self.assertEqual(self.res["move_again"], "active")

    def test_k_answers(self):
        r = self.res
        self.assertEqual(r["move_plain"], 405)      # principal or folder
        self.assertEqual(r["move_shared"], 403)
        self.assertEqual(r["move_no_D"], 403)       # rw grantee: no D
        self.assertEqual(r["move_ok"], 405)         # owner/admin: refused
        self.assertEqual(r["move_asked"], ["D"])
        self.assertEqual(r["move_exception"], 403)  # fail closed
        self.assertEqual(r["move_no_access"], 403)

    def test_k_fails_closed_when_the_hook_is_gone(self):
        msg = self.res["move_missing_raises"]
        self.assertIsNotNone(msg)
        self.assertIn("_move_collection", msg)
        self.assertIn("Refusing to start", msg)
        self.assertIn("check-radicale", msg)

    def test_k_nothing_to_patch_without_collection_move(self):
        self.assertEqual(self.res["move_not_needed"], "not-needed")
        self.assertEqual(self.res["move_no_module"], "not-needed")

    # -- (l) orphan grants -------------------------------------------------------
    def test_l_create_guard_stubs(self):
        r = self.res
        self.assertEqual(r["create_first"], "installed")
        self.assertEqual(r["create_again"], "active")
        # user_groups is passed on untouched
        self.assertEqual(r["create_free"], ["original", "/a/b", "bob", ["g"]])
        self.assertEqual(r["create_covered"], [403, 403, 403])  # incl. PUT
        self.assertEqual(r["create_error"], 403)
        self.assertEqual(r["create_auth_error"], 403)
        self.assertEqual(r["create_no_rights"], 403)

    def test_l_callers_without_w_get_the_standard_answer(self):
        # no w/W on the path: original handler, no grant lookup, no log line
        # (the guard must not be usable to probe for grants)
        for perms, (mk, put, lookups) in self.res["create_unprivileged"].items():
            self.assertEqual((mk, put, lookups), ("original", "original", 0),
                             repr(perms))
        self.assertEqual(self.res["create_unprivileged_logs"], [])
        self.assertEqual(self.res["create_w_or_W"], [403] * 4)

    def test_l_create_guard_fails_closed(self):
        for key in ("create_bad_signature", "create_missing",
                    "create_no_user_groups"):
            self.assertIsNotNone(self.res[key], key)
            self.assertIn("Refusing to start", self.res[key])

    def test_l_real_classes_and_one_warning_each(self):
        r = self.res
        self.assertTrue(r["real_move_patched"])
        self.assertEqual(r["real_create_patched"], [True, True, True])
        # the loader builds the rights object twice: still one line each
        self.assertEqual(r["startup_warnings"], [1, 1])

    def test_l_grant_matcher(self):
        c = self.res["covered"]
        self.assertTrue(c["/alice/cal-aa"])
        self.assertTrue(c["alice/cal-aa/"])
        for p in ("/alice/cal-aa/x.ics", "/alice/cal-bb", "/bob/cal-aa",
                  "/alice", ""):
            self.assertFalse(c[p], p)
        self.assertFalse(self.res["covered_after_revoke"])


@requires_radicale
class RadicaleCallers(unittest.TestCase):
    """A Radicale upgrade that adds a caller of ``create_collection`` or
    ``move_collection`` adds a way to create or rename a collection that the
    request guards do not cover. Review it, extend the guards, then update
    these lists (docs/upgrading-radicale.md, step 8)."""

    @classmethod
    def setUpClass(cls):
        cls.res = run_inproc("callers")

    def test_m_create_collection_callers(self):
        # mkcol, mkcalendar and put are guarded; __init__ creates the
        # principal and its predefined collections (not under any grant)
        self.assertEqual(sorted(self.res["create_collection"]),
                         ["__init__", "mkcalendar", "mkcol", "put"])

    def test_m_move_collection_callers(self):
        self.assertEqual(self.res["move_collection"], ["move"])


@requires_radicale
class Sharing(unittest.TestCase):
    def test_sharing_enabled_logs_one_warning(self):
        r = run_inproc("sharing")
        self.assertEqual(r["none_warnings"], 0)
        self.assertEqual(r["csv_warnings"], 1)   # built twice, one line
        self.assertTrue(r["csv_returns"])
        self.assertFalse(r["none_returns"])
        self.assertFalse(r["absent_returns"])


if __name__ == "__main__":
    unittest.main()
