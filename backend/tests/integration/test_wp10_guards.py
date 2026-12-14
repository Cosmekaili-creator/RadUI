# SPDX-License-Identifier: AGPL-3.0-or-later
"""The two plugin guards on a real stack (the production rights plugin and the
rights file the real backend generated).

* Collection MOVE: Radicale 3.9.3 can rename a collection, which would orphan
  its grants. The plugin answers 405 to everybody who passes Radicale's checks
  (owner, admin), 403 to the others; the source stays where it is. MOVE of an
  item is not affected.
* Orphan grants: a collection deleted over DAV (a client outside the RadUI UI
  does not revoke grants first) leaves its grants in the model. A former
  grantee must not be able to create a collection at that path, and the owner
  re-creating it must not silently re-share it: MKCALENDAR/MKCOL and a
  whole-collection PUT (which creates a collection too) are refused (403)
  until the grants are revoked. A caller without w/W on the path gets
  Radicale's standard answer, so the guard cannot be used to probe for grants.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wp10_support as W  # noqa: E402
from plugin import support  # noqa: E402

D0 = dict(support.XML_HDR, Depth="0")
MKCOL_BOOK = ('<?xml version="1.0"?><D:mkcol xmlns:D="DAV:" '
              'xmlns:CR="urn:ietf:params:xml:ns:carddav"><D:set><D:prop>'
              '<D:resourcetype><D:collection/><CR:addressbook/>'
              '</D:resourcetype></D:prop></D:set></D:mkcol>')


@W.requires_radicale
class Guards(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        s = cls.s = W.WStack("guards").up()
        cls.addClassCleanup(s.close)
        for login in ("bob", "carol", "dave"):
            s.make_user(login)
        for login in ("bob", "carol", "dave"):
            assert s.dav("PROPFIND", "/", login,
                         headers={"Depth": "0"}).status == 207

    def grant(self, owner, coll, grantee, level):
        r = self.s.api("PUT", "/grants", owner, {
            "owner": owner, "collection": coll, "grantee": grantee,
            "level": level})
        self.assertEqual(r.status, 200, r.json)

    def exists(self, owner, coll):
        return self.s.dav("PROPFIND", "/%s/%s/" % (owner, coll), "alice",
                          support.PROPFIND_PRIV, D0).status == 207

    def move(self, login, src, dst):
        return self.s.dav("MOVE", src, login, None,
                          {"Destination": dst}).status

    def test_collection_move_is_refused(self):
        s = self.s
        self.assertEqual(s.mkcalendar("bob", "bob", "mvcal").status, 201)
        self.grant("bob", "mvcal", "carol", "readwrite")
        self.grant("bob", "mvcal", "dave", "read")
        self.assertEqual(s.put_event("bob", "bob", "mvcal", "u1").status, 201)
        src, dst = "/bob/mvcal/", "/bob/mvcal-renamed/"
        self.assertEqual(self.move("bob", src, dst), 405, "owner")
        self.assertEqual(self.move("alice", src, dst), 405, "admin")
        self.assertEqual(self.move("carol", src, dst), 403, "rw grantee")
        self.assertEqual(self.move("dave", src, dst), 403, "r grantee")
        self.assertEqual(self.move("bob", src, "/carol/x/"), 403,
                         "destination in another principal: no w there")
        self.assertTrue(self.exists("bob", "mvcal"))
        self.assertFalse(self.exists("bob", "mvcal-renamed"))
        self.assertFalse(self.exists("carol", "x"))
        # the items are still there and the grants still work
        self.assertEqual(s.level("carol", "bob", "mvcal"), "W")
        # MOVE of an item still works
        r = s.dav("MOVE", "/bob/mvcal/u1.ics", "bob", None,
                  {"Destination": "/bob/mvcal/u2.ics"})
        self.assertEqual(r.status, 201)

    def test_deleted_collection_cannot_be_recreated_over_old_grants(self):
        s = self.s
        self.assertEqual(s.mkcalendar("bob", "bob", "orph").status, 201)
        self.grant("bob", "orph", "carol", "readwrite")
        self.assertEqual(s.level("carol", "bob", "orph"), "W")
        # the owner deletes it over DAV, as a client outside the UI would
        self.assertEqual(s.dav("DELETE", "/bob/orph/", "bob").status, 200)
        self.assertFalse(self.exists("bob", "orph"))
        # the grant is still in the model
        r = s.api("GET", "/grants?owner=bob", "bob")
        self.assertTrue(any(g["collection"] == "orph" and g["grantee"] == "carol"
                            for g in r.json), r.json)
        # the former grantee cannot create anything there
        self.assertEqual(s.mkcalendar("carol", "bob", "orph").status, 403)
        r = s.dav("MKCOL", "/bob/orph/", "carol", MKCOL_BOOK, support.XML_HDR)
        self.assertEqual(r.status, 403)
        self.assertFalse(self.exists("bob", "orph"))
        # the owner and an administrator are refused too, so nothing is
        # re-shared silently
        self.assertEqual(s.mkcalendar("bob", "bob", "orph").status, 403)
        self.assertEqual(s.mkcalendar("alice", "bob", "orph").status, 403)
        self.assertFalse(self.exists("bob", "orph"))
        # revoking lifts the refusal; the old grantee is not re-attached
        self.grant("bob", "orph", "carol", "none")
        self.assertEqual(s.mkcalendar("bob", "bob", "orph").status, 201)
        self.assertEqual(s.dav("PROPFIND", "/bob/orph/", "carol",
                               support.PROPFIND_PRIV, D0).status, 403)
        self.assertEqual(s.mkcalendar("carol", "bob", "orph").status, 403)

    def test_whole_collection_put_cannot_recreate_over_old_grants(self):
        s = self.s
        self.assertEqual(s.mkcalendar("bob", "bob", "porph").status, 201)
        self.grant("bob", "porph", "carol", "readwrite")
        self.assertEqual(s.dav("DELETE", "/bob/porph/", "bob").status, 200)
        self.assertFalse(self.exists("bob", "porph"))
        whole = support.ics_event("whole-1")
        for login, who in (("bob", "owner"), ("alice", "admin"),
                           ("carol", "former grantee")):
            r = s.dav("PUT", "/bob/porph/", login, whole, support.ICS_HDR)
            self.assertEqual(r.status, 403, who)
            self.assertFalse(self.exists("bob", "porph"), who)
        # revoking lifts the refusal; the old grantee is not re-attached
        self.grant("bob", "porph", "carol", "none")
        r = s.dav("PUT", "/bob/porph/", "bob", whole, support.ICS_HDR)
        self.assertEqual(r.status, 201)
        self.assertTrue(self.exists("bob", "porph"))
        self.assertEqual(s.dav("PROPFIND", "/bob/porph/", "carol",
                               support.PROPFIND_PRIV, D0).status, 403)

    def test_whole_collection_put_elsewhere_and_item_puts_still_work(self):
        s = self.s
        whole = support.ics_event("whole-2")
        r = s.dav("PUT", "/bob/free-put/", "bob", whole, support.ICS_HDR)
        self.assertEqual(r.status, 201)
        # items of a granted collection are not touched by the guard
        self.assertEqual(s.mkcalendar("bob", "bob", "items-ok").status, 201)
        self.grant("bob", "items-ok", "carol", "readwrite")
        self.assertEqual(s.put_event("carol", "bob", "items-ok", "i1").status,
                         201)
        self.assertEqual(s.put_event("alice", "bob", "items-ok", "i2").status,
                         201)

    def test_guard_cannot_be_used_to_probe_for_grants(self):
        s = self.s
        self.assertEqual(s.mkcalendar("bob", "bob", "probe-g").status, 201)
        self.grant("bob", "probe-g", "carol", "read")
        self.assertEqual(s.dav("DELETE", "/bob/probe-g/", "bob").status, 200)
        whole = support.ics_event("probe-1")
        log_before = len(s.radicale_log_text())
        # dave has no access to bob's space: with or without grants on the
        # path, he gets the same standard answer
        for method, body, hdr in (
                ("MKCALENDAR", support.MKCALENDAR, support.XML_HDR),
                ("MKCOL", MKCOL_BOOK, support.XML_HDR),
                ("PUT", whole, support.ICS_HDR)):
            granted = s.dav(method, "/bob/probe-g/", "dave", body, hdr)
            free = s.dav(method, "/bob/probe-none/", "dave", body, hdr)
            self.assertEqual((granted.status, granted.body),
                             (free.status, free.body), method)
            self.assertEqual(granted.status, 403, method)
            self.assertNotIn(b"grants exist", granted.body, method)
        new_log = s.radicale_log_text()[log_before:]
        self.assertNotIn("orphan", new_log)
        self.assertNotIn("grant rule still covers", new_log)
        # a former grantee with only r gets the standard answer as well
        self.assertEqual(s.mkcalendar("carol", "bob", "probe-g").status, 403)
        self.assertNotIn(b"grants exist",
                         s.mkcalendar("carol", "bob", "probe-g").body)

    def test_disabled_grantee_cannot_be_reattached_by_recreation(self):
        s = self.s
        s.make_user("erin")
        self.assertEqual(s.dav("PROPFIND", "/", "erin",
                               headers={"Depth": "0"}).status, 207)
        self.assertEqual(s.mkcalendar("bob", "bob", "dis-g").status, 201)
        self.grant("bob", "dis-g", "erin", "readwrite")
        self.assertEqual(s.dav("DELETE", "/bob/dis-g/", "bob").status, 200)
        r = s.api("PATCH", "/accounts/erin", "alice", {"disabled": True})
        self.assertEqual(r.status, 200, r.json)
        # the disabled grantee's grant is still seen by the guard
        self.assertEqual(s.mkcalendar("bob", "bob", "dis-g").status, 403)
        r = s.api("PATCH", "/accounts/erin", "alice", {"disabled": False})
        self.assertEqual(r.status, 200, r.json)
        self.assertEqual(s.mkcalendar("bob", "bob", "dis-g").status, 403)
        self.grant("bob", "dis-g", "erin", "none")
        self.assertEqual(s.mkcalendar("bob", "bob", "dis-g").status, 201)
        self.assertEqual(s.level("erin", "bob", "dis-g"), "-")

    def test_other_paths_are_not_affected(self):
        s = self.s
        self.assertEqual(s.mkcalendar("bob", "bob", "free-1").status, 201)
        r = s.dav("MKCOL", "/bob/free-2/", "bob", MKCOL_BOOK, support.XML_HDR)
        self.assertEqual(r.status, 201)
        self.assertEqual(s.mkcalendar("carol", "carol", "mine").status, 201)


if __name__ == "__main__":
    unittest.main()
