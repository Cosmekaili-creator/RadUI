# SPDX-License-Identifier: AGPL-3.0-or-later
"""In-process scenarios, run under the Radicale interpreter.

``python inproc.py <scenario> <work dir>`` loads the plugin through
Radicale's own plugin loader (``radicale.rights.load``), exercises it and
prints one JSON object on the last line of stdout. The unittest modules
assert on that object. Everything happens inside <work dir> (a throwaway
directory); no server is started and nothing outside it is touched.

PYTHONPATH must contain the plugin directory.
"""
import json
import logging
import os
import sys
import threading
import time
import types

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import radicale  # noqa: E402
from radicale import config, rights  # noqa: E402
from radicale.log import logger  # noqa: E402

import support  # noqa: E402

GRANT_AA = [("bob", "alice", "cal-aa", "rw")]
GRANT_BB = [("bob", "alice", "cal-bb", "rw")]


class Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.records = []

    def emit(self, record):
        self.records.append((record.levelname, record.getMessage()))

    def count(self, level, needle):
        return sum(1 for lv, msg in self.records
                   if lv == level and needle in msg)


def setup_logging():
    cap = Capture()
    logger.setLevel(logging.DEBUG)
    logger.addHandler(cap)
    logger.propagate = False
    return cap


def make_config(path):
    cfg = config.load()
    cfg.update({"rights": {"type": "radui_rights", "file": path}}, "test")
    return cfg


def load_rights(cfg):
    """Radicale's loader path, exactly as Application and sharing do it."""
    return rights.load(cfg)


def write_atomic(path, data):
    tmp = path + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


def bob(rt, coll):
    return rt.authorization("bob", set(), "/alice/" + coll)


def pair(gen):
    a, _ = support.good_rights(gen, GRANT_AA)
    b, _ = support.good_rights(gen + 1, GRANT_BB)
    assert len(a) == len(b)
    return a, b


def scenario_two_instances(work):
    cap = setup_logging()
    path = os.path.join(work, "rights")
    a_txt, b_txt = pair(100)
    write_atomic(path, a_txt)
    cfg = make_config(path)
    import radui_rights
    first = load_rights(cfg)      # "application"
    second = load_rights(cfg)     # "sharing"
    out = {"module_file": radui_rights.__file__,
           "class_module": type(first).__module__,
           "same_shared": first._shared is second._shared,
           "registry_size": len(radui_rights._shared_by_path),
           "startup_lines": cap.count("WARNING", "active, hot-reload enabled"),
           "before_first": bob(first, "cal-aa"),
           "before_second": bob(second, "cal-aa")}
    write_atomic(path, b_txt)
    out["after_via_first"] = bob(first, "cal-bb")
    out["after_first_old"] = bob(first, "cal-aa")
    # the second instance never saw the file change itself: it must see the
    # state the first one installed, without another reload
    state_first = first._shared.state
    out["second_sees_same_state_object"] = second._shared.state is state_first
    out["after_via_second"] = bob(second, "cal-bb")
    out["after_second_old"] = bob(second, "cal-aa")
    out["reload_lines"] = cap.count("WARNING", "reloaded")
    # a rights object for another file gets its own state
    other = os.path.join(work, "rights-other")
    write_atomic(other, a_txt)
    third = load_rights(make_config(other))
    out["other_path_separate"] = third._shared is not first._shared
    # concurrent use of both instances during rewrites: no exception, and
    # every answer is one of the two possible
    errors, answers = [], set()

    def worker(rt):
        try:
            for _ in range(300):
                bob(rt, "cal-aa")            # public path: reloads if needed
                engine = rt._shared.state.engine   # one snapshot, two paths
                answers.add((engine.authorization("bob", set(), "/alice/cal-aa"),
                             engine.authorization("bob", set(), "/alice/cal-bb")))
        except Exception as exc:  # noqa: BLE001
            errors.append(repr(exc))

    threads = [threading.Thread(target=worker, args=(rt,))
               for rt in (first, second) * 4]
    for t in threads:
        t.start()
    for i in range(60):
        write_atomic(path, pair(200 + 2 * i)[i % 2])
        time.sleep(0.003)
    for t in threads:
        t.join()
    out["thread_errors"] = errors
    out["answers"] = sorted(map(list, answers))
    out["error_lines"] = cap.count("ERROR", "")
    return out


def scenario_version(work):
    cap = setup_logging()
    import radui_rights
    out = {}
    out["in_range_3_9_0"] = radui_rights._check_radicale_version("3.9.0")
    out["in_range_3_9_17"] = radui_rights._check_radicale_version("3.9.17")
    out["warnings_after_in_range"] = cap.count("WARNING", "outside the tested range")
    out["in_range_3_10_0"] = radui_rights._check_radicale_version("3.10.0")
    out["warnings_after_3_10"] = cap.count("WARNING", "outside the tested range")
    out["message"] = [m for lv, m in cap.records if "outside" in m][:1]
    radui_rights._check_radicale_version("4.0.0")
    out["warnings_after_second_out_of_range"] = cap.count(
        "WARNING", "outside the tested range")   # once only
    radui_rights._reset_for_tests()
    out["in_range_3_8_9"] = radui_rights._check_radicale_version("3.8.9")
    out["in_range_garbage"] = radui_rights._check_radicale_version("garbage")
    out["warnings_after_reset"] = cap.count("WARNING", "outside the tested range")
    # through the real constructor path with a simulated installed version
    radui_rights._reset_for_tests()
    cap.records.clear()
    path = os.path.join(work, "rights")
    write_atomic(path, pair(100)[0])
    real = radicale.VERSION
    radicale.VERSION = "3.10.2"
    try:
        load_rights(make_config(path))
        out["constructor_warnings_simulated"] = cap.count(
            "WARNING", "outside the tested range")
    finally:
        radicale.VERSION = real
    radui_rights._reset_for_tests()
    cap.records.clear()
    load_rights(make_config(path))
    out["real_version"] = real
    out["constructor_warnings_real"] = cap.count("WARNING",
                                                 "outside the tested range")
    return out


def scenario_sha_path(work):
    """Force a fully identical stat signature to exercise the hash path, and
    show the ctime path with the real stat."""
    cap = setup_logging()
    import radui_rights
    path = os.path.join(work, "rights")
    a_txt, b_txt = pair(100)
    write_atomic(path, a_txt)
    rt = load_rights(make_config(path))
    out = {"before": bob(rt, "cal-aa")}
    shared = rt._shared
    state = shared.state
    out["unsettled_after_fresh_write"] = not state.settled
    recorded = state.watch_sig
    real_stat = radui_rights._stat

    def frozen(_path):
        return types.SimpleNamespace(
            st_ino=recorded[0], st_mtime_ns=recorded[1],
            st_ctime_ns=recorded[2], st_size=recorded[3])

    # (1) unsettled + identical signature (forged) + equal-length in-place
    # rewrite with the old mtime restored: only the hash can notice
    st0 = os.stat(path)
    with open(path, "r+b") as fh:
        fh.write(b_txt)
    os.utime(path, ns=(st0.st_atime_ns, st0.st_mtime_ns))
    st1 = os.stat(path)
    out["same_size_ino_mtime"] = (st0.st_size, st0.st_ino, st0.st_mtime_ns) == (
        st1.st_size, st1.st_ino, st1.st_mtime_ns)
    out["ctime_changed_really"] = st0.st_ctime_ns != st1.st_ctime_ns
    radui_rights._stat = frozen
    try:
        out["forged_sig_equals_recorded"] = radui_rights._signature(
            frozen(path)) == recorded
        out["sha_path_unsettled"] = [bob(rt, "cal-aa"), bob(rt, "cal-bb")]
        # (2) settle, then forge again: a settled state trusts the stat
        time.sleep(2.3)
        radui_rights._stat = real_stat
        bob(rt, "cal-bb")                       # re-read, now settled
        state = shared.state
        out["settled_now"] = state.settled
        recorded = state.watch_sig
        radui_rights._stat = frozen
        st0 = os.stat(path)
        with open(path, "r+b") as fh:
            fh.write(a_txt)
        os.utime(path, ns=(st0.st_atime_ns, st0.st_mtime_ns))
        out["settled_forged_not_detected"] = [bob(rt, "cal-aa"),
                                              bob(rt, "cal-bb")]
    finally:
        radui_rights._stat = real_stat
    # (3) real stat: ctime differs although ino, mtime and size are equal
    st_now = os.stat(path)
    out["real_sig_differs_only_in_ctime"] = (
        (st_now.st_ino, st_now.st_mtime_ns, st_now.st_size) ==
        (recorded[0], recorded[1], recorded[3])
        and st_now.st_ctime_ns != recorded[2])
    out["ctime_path"] = [bob(rt, "cal-aa"), bob(rt, "cal-bb")]
    return out


def scenario_failed_signature(work):
    """A rejected file is not re-read on every request."""
    cap = setup_logging()
    import radui_rights
    path = os.path.join(work, "rights")
    a_txt, b_txt = pair(100)
    write_atomic(path, a_txt)
    rt = load_rights(make_config(path))
    out = {"before": bob(rt, "cal-aa")}
    calls = {"n": 0}
    real = radui_rights._read_consistent

    def counting(p):
        calls["n"] += 1
        return real(p)

    radui_rights._read_consistent = counting
    bad = bytearray(b_txt)
    bad[bad.index(b"cal-bb")] = ord("x")       # tampered byte, trailer stale
    write_atomic(path, bytes(bad))
    time.sleep(2.3)
    first = bob(rt, "cal-aa")                   # one read, rejected
    reads_first = calls["n"]
    for _ in range(100):
        bob(rt, "cal-aa")
    out["old_rules_kept"] = first == out["before"] and bob(rt, "cal-aa") == out["before"]
    out["reads_for_first_request"] = reads_first
    out["reads_for_100_more"] = calls["n"] - reads_first
    out["error_lines"] = cap.count("ERROR", "rejected")
    # same content, new timestamps (touch): still not rebuilt, no new error
    os.utime(path)
    for _ in range(3):
        bob(rt, "cal-aa")
    out["error_lines_after_touch"] = cap.count("ERROR", "rejected")
    # a repaired file loads
    write_atomic(path, b_txt)
    out["after_repair"] = bob(rt, "cal-bb")
    return out


def scenario_validator(work):
    import radui_rights
    res = {}
    for name, data in support.bad_variants().items():
        try:
            gen, sections = radui_rights.validate_rights_bytes(data)
            res[name] = {"ok": True, "generation": gen, "sections": len(sections)}
        except radui_rights.RightsFileError as exc:
            res[name] = {"ok": False, "error": str(exc)}
    return res


def scenario_parity(work):
    """Verdicts of the plugin validator on the cases in ``cases.json`` (a list
    of hex strings written by the test into the work directory)."""
    import radui_rights
    with open(os.path.join(work, "cases.json")) as fh:
        cases = json.load(fh)
    out = []
    for hexdata in cases:
        try:
            radui_rights.validate_rights_bytes(bytes.fromhex(hexdata))
            out.append({"ok": True})
        except radui_rights.RightsFileError as exc:
            out.append({"ok": False, "error": str(exc)})
    return out


def scenario_stat_error(work):
    """Missing file at runtime: one ERROR, old rules kept, recovery logged."""
    cap = setup_logging()
    path = os.path.join(work, "rights")
    a_txt, b_txt = pair(100)
    write_atomic(path, a_txt)
    rt = load_rights(make_config(path))
    out = {"before": bob(rt, "cal-aa")}
    os.rename(path, path + ".away")
    answers = [bob(rt, "cal-aa") for _ in range(20)]
    out["kept"] = all(a == out["before"] for a in answers)
    out["errors_while_missing"] = cap.count("ERROR", "cannot use rights file")
    os.rename(path + ".away", path)
    out["after_return"] = bob(rt, "cal-aa")
    out["recovery_lines"] = cap.count("WARNING", "usable again")
    write_atomic(path, b_txt)
    out["after_new"] = bob(rt, "cal-bb")
    return out


def scenario_guards(work):
    """Collection-move guard and orphan-grant guard: stubs for the fail-closed
    logic, the real classes for the loader path and the grant matcher."""
    cap = setup_logging()
    import radui_rights as R
    from radicale import httputils
    out = {}

    class Tagged:
        tag = "VCALENDAR"

    class Plain:
        tag = ""

    class Acc:
        def __init__(self, ok):
            self.ok, self.asked = ok, []

        def check(self, letter, item=None):
            self.asked.append(letter)
            if self.ok == "raise":
                raise RuntimeError("boom")
            return self.ok

    class Storage:
        def move_collection(self):
            pass

    class NoStorage:
        pass

    class App:
        def _move_collection(self, collection, path, to_path, access, shared):
            return "original"

    # (1) move guard on stubs
    out["move_first"] = R.install_collection_move_guard(App, Storage)
    out["move_again"] = R.install_collection_move_guard(App, Storage)
    a = App()
    out["move_plain"] = a._move_collection(Plain(), "p", "q", Acc(True), False)[0]
    out["move_shared"] = a._move_collection(Tagged(), "p", "q", Acc(True), True)[0]
    out["move_no_D"] = a._move_collection(Tagged(), "p", "q", Acc(False), False)[0]
    acc = Acc(True)
    out["move_ok"] = a._move_collection(Tagged(), "p", "q", acc, False)[0]
    out["move_asked"] = acc.asked
    out["move_exception"] = a._move_collection(Tagged(), "p", "q", Acc("raise"), False)[0]
    out["move_no_access"] = a._move_collection(Tagged(), "p", "q")[0]

    class Missing:
        pass

    try:
        R.install_collection_move_guard(Missing, Storage)
        out["move_missing_raises"] = None
    except RuntimeError as exc:
        out["move_missing_raises"] = str(exc)
    out["move_not_needed"] = R.install_collection_move_guard(Missing, NoStorage)
    out["move_no_module"] = R.install_collection_move_guard(None, NoStorage)

    # (2) create guard on stubs
    class Rt:
        """Rights stub: ``perms`` answers ``authorization``; ``covered`` is
        what ``path_has_grant_rule`` says; every grant lookup is counted."""

        def __init__(self, covered, perms="rwDO"):
            self.covered, self.perms, self.lookups = covered, perms, 0

        def authorization(self, user, user_groups, path):
            if self.perms == "raise":
                raise RuntimeError("boom")
            return self.perms

        def path_has_grant_rule(self, path):
            self.lookups += 1
            if self.covered == "raise":
                raise RuntimeError("boom")
            return self.covered

    class Mk:
        def do_MKCALENDAR(self, environ, base_prefix, path, user, user_groups, request_info):
            return ("original", path, user, sorted(user_groups))

        def do_MKCOL(self, environ, base_prefix, path, user, user_groups, request_info):
            return ("original", path, user, sorted(user_groups))

        def do_PUT(self, environ, base_prefix, path, user, user_groups, request_info):
            return ("original", path, user, sorted(user_groups))

    targets = [(Mk, "do_MKCALENDAR"), (Mk, "do_MKCOL"), (Mk, "do_PUT")]
    out["create_first"] = R.install_create_guard(targets)
    out["create_again"] = R.install_create_guard(targets)
    m = Mk()
    m._rights = Rt(False)
    out["create_free"] = m.do_MKCALENDAR({}, "", "/a/b", "bob", {"g"}, {})
    m._rights = Rt(True)
    out["create_covered"] = [m.do_MKCALENDAR({}, "", "/a/b", "bob", set(), {})[0],
                             m.do_MKCOL({}, "", "/a/b", "bob", set(), {})[0],
                             m.do_PUT({}, "", "/a/b", "bob", set(), {})[0]]
    m._rights = Rt("raise")
    out["create_error"] = m.do_MKCOL({}, "", "/a/b", "bob", set(), {})[0]
    m._rights = Rt(False, "raise")
    out["create_auth_error"] = m.do_PUT({}, "", "/a/b", "bob", set(), {})[0]
    del m._rights
    out["create_no_rights"] = m.do_MKCOL({}, "", "/a/b", "bob", set(), {})[0]
    # a caller without w/W on the path is handed to the original handler
    # (its standard answer), with no grant lookup and no log line
    cap.records.clear()
    probes = {}
    for perms in ("", "r", "rl", "RD", "R"):
        m._rights = Rt(True, perms)
        probes[perms] = [m.do_MKCALENDAR({}, "", "/a/b", "bob", set(), {})[0],
                         m.do_PUT({}, "", "/a/b", "bob", set(), {})[0],
                         m._rights.lookups]
    out["create_unprivileged"] = probes
    out["create_unprivileged_logs"] = [
        msg for _, msg in cap.records if "refused" in msg or "grant" in msg]
    # w or W alone is enough to be checked
    out["create_w_or_W"] = []
    for perms in ("w", "W", "rwDO", "RW"):
        m._rights = Rt(True, perms)
        out["create_w_or_W"].append(m.do_MKCOL({}, "", "/a/b", "bob", set(), {})[0])

    class BadSig:
        def do_MKCOL(self, environ, path, user):
            return None

    class OldSig:  # without user_groups: Radicale before 3.9
        def do_MKCOL(self, environ, base_prefix, path, user, request_info):
            return None

    for label, tg in (("bad_signature", [(BadSig, "do_MKCOL")]),
                      ("no_user_groups", [(OldSig, "do_MKCOL")]),
                      ("missing", [(Missing, "do_MKCOL")])):
        try:
            R.install_create_guard(tg)
            out["create_" + label] = None
        except RuntimeError as exc:
            out["create_" + label] = str(exc)

    # (3) real classes through Radicale's loader; real grant matcher
    from radicale.app.mkcalendar import ApplicationPartMkcalendar
    from radicale.app.mkcol import ApplicationPartMkcol
    from radicale.app.move import ApplicationPartMove
    from radicale.app.put import ApplicationPartPut
    path = os.path.join(work, "rights")
    data, _ = support.good_rights(10, [("bob", "alice", "cal-aa", "rwl")])
    write_atomic(path, data)
    cap.records.clear()
    rt = load_rights(make_config(path))
    load_rights(make_config(path))
    out["real_move_patched"] = bool(getattr(
        ApplicationPartMove._move_collection, R._GUARD_MARK, False))
    out["real_create_patched"] = [
        bool(getattr(ApplicationPartMkcalendar.do_MKCALENDAR, R._CREATE_MARK, False)),
        bool(getattr(ApplicationPartMkcol.do_MKCOL, R._CREATE_MARK, False)),
        bool(getattr(ApplicationPartPut.do_PUT, R._CREATE_MARK, False))]
    out["startup_warnings"] = [cap.count("WARNING", "collection-move guard active"),
                               cap.count("WARNING", "orphan-grant guard active")]
    out["covered"] = {p: rt.path_has_grant_rule(p) for p in (
        "/alice/cal-aa", "alice/cal-aa/", "/alice/cal-aa/x.ics",
        "/alice/cal-bb", "/bob/cal-aa", "/alice", "")}
    write_atomic(path, support.good_rights(11, [])[0])
    out["covered_after_revoke"] = rt.path_has_grant_rule("/alice/cal-aa")
    return out


def scenario_callers(work):
    """Who calls ``create_collection`` / ``move_collection`` inside
    ``radicale/app``: the request guards must cover every one of them. A new
    caller in a Radicale upgrade shows up here as a failing test."""
    import re
    app_dir = os.path.join(os.path.dirname(radicale.__file__), "app")
    call = {"create_collection": re.compile(r"\bcreate_collection\("),
            "move_collection": re.compile(r"\bmove_collection\(")}
    out = {k: [] for k in call}
    for name in sorted(os.listdir(app_dir)):
        if not name.endswith(".py"):
            continue
        with open(os.path.join(app_dir, name), encoding="utf-8") as fh:
            for line in fh:
                code = line.split("#", 1)[0]
                if code.lstrip().startswith("def "):
                    continue
                for key, rx in call.items():
                    if rx.search(code) and name[:-3] not in out[key]:
                        out[key].append(name[:-3])
    return out


def scenario_sharing(work):
    """``[sharing] type`` other than none: one WARNING per process."""
    cap = setup_logging()
    import radui_rights as R
    path = os.path.join(work, "rights")
    write_atomic(path, support.good_rights(10, [])[0])
    out = {}
    cfg = make_config(path)
    load_rights(cfg)
    out["none_warnings"] = cap.count("WARNING", "sharing")
    cfg.update({"sharing": {"type": "csv"}}, "test")
    cap.records.clear()
    load_rights(cfg)
    load_rights(cfg)                       # Radicale builds it twice
    out["csv_warnings"] = cap.count("WARNING", "NOT supported")
    out["csv_returns"] = R._check_sharing(cfg)
    out["none_returns"] = R._check_sharing(make_config(path))

    class NoSharing:                       # option absent on this Radicale
        def get(self, section, key):
            raise KeyError(key)

    out["absent_returns"] = R._check_sharing(NoSharing())
    return out


SCENARIOS = {k[len("scenario_"):].replace("_", "-"): v
             for k, v in dict(globals()).items() if k.startswith("scenario_")}


def main():
    name, work = sys.argv[1], sys.argv[2]
    result = SCENARIOS[name](work)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
