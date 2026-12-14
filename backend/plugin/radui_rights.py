# SPDX-License-Identifier: AGPL-3.0-or-later
"""Radicale rights plugin: hot-reloads a generated ``from_file`` rights file.

Enable it with ``[rights] type = radui_rights`` and make the module importable
by Radicale (for example ``PYTHONPATH=/path/to/plugin`` in the service
environment). The rights file keeps Radicale's standard ``from_file`` format and
Radicale's own ``from_file.Rights`` remains the only rule matcher; this module
only decides *when* a new matcher is built and refuses files that do not pass
the checks below, so a broken or truncated file can never replace working
rules.

Rights file format accepted (decision D2 of the RadUI design). The checks are
the same, rule for rule, as ``radui_admin.rightsfile.check_text`` of the admin
backend (duplicated here on purpose: this module never imports the backend),
and a parity test in ``backend/tests/plugin/test_parity.py`` keeps the two
verdicts identical:

* ASCII only, no control character except ``\n`` (so no CR, TAB, NUL, BOM);
  at most ``MAX_FILE_BYTES`` long (the only plugin-only rule);
* first line ``# radui-admin generated; DO NOT EDIT. generation=<N>``
  (``N`` has no leading zeros), last line ``# radui-end generation=<N>
  sha256=<hex>`` terminated by exactly one newline, same ``N`` in both, where
  the hash is the SHA-256 over every byte before the trailer line;
* ``from_file`` sections whose names match ``[A-Za-z0-9._-]{1,100}``, are not
  ``DEFAULT`` in any case, and are unique; no ``[DEFAULT]`` keys;
* the last section is ``[zzz-deny]`` with ``user`` ``.*``, ``collection``
  ``.*`` and empty ``permissions``;
* every section has exactly the keys ``user``, ``collection``, ``permissions``
  (so no ``groups`` key, no unknown key, no missing key);
* values contain only printable ASCII and none of ``{``, ``}``, ``%``;
  ``user`` and ``collection`` are not empty and compile as regular
  expressions; ``permissions`` uses only ``ALLOWED_PERMISSION_LETTERS``, each
  letter at most once;
* the text is canonical: re-rendering the parsed sections reproduces the body
  byte for byte (no comments, no extra blank lines, no ``key = value``
  spelling, no other key order).

Generation probe contract: this plugin does not serve any probe. The rights
file itself must contain a rule that lets an anonymous request reach an
unguessable path (see the project documentation); the generator owns it.

Behaviour:

* All state lives in one immutable ``_State`` tuple that is replaced by a
  single assignment, so a request sees either the old engine with the old
  signature or the new engine with the new signature, never a mix.
* The state is module-level and shared per rights file path: Radicale builds
  its rights object twice (application and sharing) and both must see the same
  rules.
* Change detection: the stat signature ``(st_ino, st_mtime_ns, st_ctime_ns,
  st_size)`` AND the SHA-256 of the content. A stat that equals the recorded
  one is trusted only when the file was already "settled" (older than
  ``RACY_NS``) at read time; younger files are re-read and re-hashed on every
  request, so an equal-length in-place rewrite inside one timestamp granule is
  still noticed. A rewrite that restores ``st_mtime_ns`` with ``os.utime``
  still changes ``st_ctime_ns``.
* Consistent reads: the file is stat'ed before and after reading and re-read on
  mismatch; the bytes that were hashed and validated are the bytes parsed (they
  are parsed from a private temporary copy, hence the ``PrivateTmp=yes``
  requirement in the README).
* A file that fails validation or cannot be read leaves the old rules in
  force. Its signature and hash are remembered, so it is not re-read on every
  request; one ERROR line is logged per failed file version. Successful
  reloads are logged at WARNING (production runs at that level).
* At startup the file is loaded; if that fails ``<file>.lkg`` is loaded, with
  a CRITICAL line; if both fail the constructor raises (Radicale does not
  start; fail closed). The message names the Radicale version and points to
  the ``check-radicale`` procedure.
* One WARNING at startup says the plugin is active; one WARNING is logged when
  the installed Radicale is outside the tested range (``TESTED_SERIES``).
* Collection-move guard (see ``install_collection_move_guard``): Radicale 3.9.3
  and later implement ``MOVE`` of a calendar or address book. Collection paths
  are fixed in RadUI (grants are keyed owner/collection), so a rename would
  orphan the grants and could later re-attach them to other content. The plugin
  therefore replaces ``ApplicationPartMove._move_collection`` with a function
  answering 405, what Radicale 3.9.2 answered. It is reached only after
  Radicale's ``w`` checks on source and destination (403 otherwise) and keeps
  the ``D``-letter check of the source, so a caller who could not move the
  collection anyway (for example a read-write grantee) still gets 403. If Radicale can move collections but the
  hook is not found (internals changed) the plugin refuses to start. On a
  Radicale without collection move nothing is patched (state ``not-needed``).
* Orphan-grant guard (see ``install_create_guard``): a collection that is
  deleted over DAV leaves its grants in the model, and their ``w`` letter
  would let a former grantee create a collection at that path (Radicale cannot
  tell "write" from "create") or let a new collection of the same name inherit
  the old grants. ``MKCALENDAR``, ``MKCOL`` and ``PUT`` (a whole-collection
  PUT creates a collection too; grant patterns are exact ``owner/collection``
  paths, so PUTs of items never match) are therefore answered 403 while any
  grant rule of the active rights file matches the path; revoking the grants
  (UI, API, CLI) lifts the refusal. The guard speaks only to callers that
  Radicale would let create there (``w`` or ``W`` on the path): everybody
  else gets Radicale's standard answer, so the guard cannot be used to probe
  for grants. Grants to a disabled or administrator grantee are written as
  grant sections with empty permissions (the guard sees them, nobody gains
  access).
* Radicale's ``[sharing]`` feature is not supported: the guards check paths
  before any sharing mapping. One WARNING is logged at startup when
  ``[sharing] type`` is not ``none``.

Radicale internals this module depends on (re-check on every upgrade; see the
README, section "Upgrade procedure"):

* ``radicale.rights.BaseRights``: base class, constructor takes the
  configuration, ``authorization(user, user_groups, path)`` returns a letter
  string.
* ``radicale.rights.from_file.Rights(configuration)``: the matcher; read via
  its private attribute ``_rights_config`` (an ordered dict of section name to
  ``{"user_pattern", "collection_pattern", "allowed_groups", "permission"}``)
  and the pattern semantics of its ``authorization`` method.
* ``Configuration.copy()`` and ``Configuration.update({"rights": {"file":
  path}}, source)``: used to point a private matcher at a different file.
* ``radicale.app.move.ApplicationPartMove._move_collection`` (patched) and
  ``radicale.storage.BaseStorage.move_collection`` (its presence tells that
  Radicale can move collections), ``radicale.httputils.METHOD_NOT_ALLOWED``.
* ``radicale.app.mkcalendar.ApplicationPartMkcalendar.do_MKCALENDAR``,
  ``radicale.app.mkcol.ApplicationPartMkcol.do_MKCOL`` and
  ``radicale.app.put.ApplicationPartPut.do_PUT`` (wrapped; their first
  parameters must be ``self, environ, base_prefix, path, user, user_groups``)
  and
  ``radicale.pathutils.sanitize_path`` and ``strip_path``.
* ``radicale.log.logger``: Radicale's logger.
* ``radicale.VERSION``: the installed version string.
* ``radicale.utils.load_plugin`` (loads this module by its ``type`` name and
  instantiates ``Rights``; Radicale does so twice).

This module never imports anything from the RadUI admin backend.
"""

import configparser
import errno
import functools
import hashlib
import inspect
import os
import re
import tempfile
import threading
import time
from http import client as http_client
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

import radicale
from radicale import httputils, pathutils, rights
from radicale.log import logger
from radicale.rights import from_file

# -- named constants ---------------------------------------------------------

# A file whose newest timestamp (mtime or ctime) is younger than this when it
# was read is re-hashed on every call until it has settled.
RACY_NS = 2_000_000_000
# Attempts to obtain a consistent (stat == stat) copy of a file.
MAX_READ_ATTEMPTS = 5
READ_RETRY_SLEEP_S = 0.005
MAX_FILE_BYTES = 4 * 1024 * 1024
LKG_SUFFIX = ".lkg"
LAST_SECTION = "zzz-deny"
ALLOWED_PERMISSION_LETTERS = frozenset("RWrwDOil")
# Radicale series the plugin was tested with (major, minor).
TESTED_SERIES = ((3, 9),)
TESTED_SERIES_TEXT = "3.9.x"
CHECK_PROCEDURE = ("`radui-admin-cli check-radicale` and the section "
                   "\"Upgrade procedure\" of the plugin README")
LOG_PREFIX = "radui_rights: "

_GEN = r"(0|[1-9][0-9]*)"
_HEADER_PREFIX = "# radui-admin generated; DO NOT EDIT. generation="
_TRAILER_PREFIX = "# radui-end generation="
_HEADER_RE = re.compile(re.escape(_HEADER_PREFIX) + _GEN)
_TRAILER_RE = re.compile(re.escape(_TRAILER_PREFIX) + _GEN
                         + r" sha256=([0-9a-f]{64})")
_NAME_RE = re.compile(r"[A-Za-z0-9._-]{1,100}")
_KEYS = ("user", "collection", "permissions")
_FORBIDDEN_VALUE_CHARS = "{}%"

_version_warned = False
_version_lock = threading.Lock()
_sharing_warned = False

# Values returned by ``install_collection_move_guard``.
GUARD_INSTALLED = "installed"      # patched by this call
GUARD_ACTIVE = "active"            # already patched earlier in this process
GUARD_NOT_NEEDED = "not-needed"    # this Radicale cannot move collections
_GUARD_MARK = "_radui_collection_move_guard"
_CREATE_MARK = "_radui_create_guard"
#: section names the generator gives to grant rules (``s0007-grant-<login>``)
GRANT_SECTION_RE = re.compile(r"s[0-9]{4,}-grant-")
_CREATE_PARAMS = ("self", "environ", "base_prefix", "path", "user",
                  "user_groups")
_UNSET: Any = object()


# -- errors and state --------------------------------------------------------

class RightsFileError(Exception):
    """The rights file failed a check (content or readability)."""


class _ReadFailure(RightsFileError):
    """The file could not be read; ``key`` names the problem, ``sig`` is the
    stat signature seen when it failed (``None`` if unknown)."""

    def __init__(self, message: str, key: str,
                 sig: Optional[Tuple[int, int, int, int]] = None) -> None:
        super().__init__(message)
        self.key = key
        self.sig = sig


class _State(NamedTuple):
    """Everything a request needs, replaced as a whole (never mutated)."""

    engine: Any                      # from_file.Rights built from active bytes
    active_digest: bytes             # SHA-256 of the bytes behind ``engine``
    generation: Optional[int]        # generation of the active bytes
    source: str                      # "file" or "lkg"
    watch_sig: Optional[tuple]       # signature of the last file version seen
    watch_digest: Optional[bytes]    # SHA-256 of that version (None: unread)
    settled: bool                    # trust ``watch_sig`` without re-reading
    problem: Optional[str]           # why the watched version is not active


class _Shared:
    """One per rights file path; ``state`` is only ever assigned whole."""

    __slots__ = ("path", "configuration", "state", "lock")

    def __init__(self, path: str, configuration: Any, state: _State) -> None:
        self.path = path
        self.configuration = configuration
        self.state = state
        self.lock = threading.Lock()


_shared_by_path: Dict[str, _Shared] = {}
_registry_lock = threading.Lock()


# -- file reading ------------------------------------------------------------

def _signature(st: os.stat_result) -> Tuple[int, int, int, int]:
    return (st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size)


def _stat(path: str) -> os.stat_result:
    """Stat used by the per-request fast path (a seam for tests)."""
    return os.stat(path)


def _is_settled(sig: Tuple[int, int, int, int], read_ns: int) -> bool:
    return (read_ns - max(sig[1], sig[2])) > RACY_NS


def _errno_key(exc: OSError) -> str:
    return "io:" + errno.errorcode.get(exc.errno or 0, type(exc).__name__)


def _read_consistent(path: str) -> Tuple[Tuple[int, int, int, int], bytes, int]:
    """Return (signature, content, read time in ns); stat, read, stat, retry."""
    failure: Optional[_ReadFailure] = None
    for attempt in range(1, MAX_READ_ATTEMPTS + 1):
        try:
            with open(path, "rb") as fh:
                before = os.fstat(fh.fileno())
                if before.st_size > MAX_FILE_BYTES:
                    sig = _signature(before)
                    raise _ReadFailure(
                        "rights file is too large (%d bytes, limit %d)"
                        % (before.st_size, MAX_FILE_BYTES), "too-large", sig)
                content = fh.read(MAX_FILE_BYTES + 1)
                after = os.fstat(fh.fileno())
            read_ns = time.time_ns()
            path_stat = os.stat(path)
        except _ReadFailure:
            raise
        except OSError as exc:
            sig = None
            try:
                sig = _signature(os.stat(path))
            except OSError:
                pass
            failure = _ReadFailure("cannot read rights file: %s" % exc,
                                   _errno_key(exc), sig)
        else:
            if (_signature(before) == _signature(after)
                    == _signature(path_stat)
                    and len(content) == after.st_size):
                return _signature(after), content, read_ns
            failure = _ReadFailure("rights file changed while it was read",
                                   "unstable", None)
        if attempt < MAX_READ_ATTEMPTS:
            time.sleep(READ_RETRY_SLEEP_S * attempt)
    assert failure is not None
    raise failure


# -- validation and engine construction ---------------------------------------

def _printable_ascii(value: str) -> bool:
    return all(32 <= ord(c) < 127 for c in value)


def _canonical_body(parser: configparser.ConfigParser,
                    generation: int) -> str:
    """The text a generator would write for the parsed sections."""
    parts = ["%s%d\n\n" % (_HEADER_PREFIX, generation)]
    for name in parser.sections():
        parts.append("[%s]\n" % name)
        for key in _KEYS:
            parts.append("%s: %s\n" % (key, parser.get(name, key, raw=True)))
        parts.append("\n")
    return "".join(parts)


def validate_rights_bytes(content: bytes) -> Tuple[int, List[str]]:
    """Check ``content`` against the D2 rules (same verdicts as the backend's
    ``rightsfile.check_text``; see the module docstring).

    Returns ``(generation, [section names in order])`` or raises
    ``RightsFileError``. Nothing is parsed by Radicale here.
    """
    if not content or not content.strip():
        raise RightsFileError("rights file is empty")
    if len(content) > MAX_FILE_BYTES:
        raise RightsFileError("rights file is too large")
    if b"\x00" in content:
        raise RightsFileError("NUL byte in rights file")
    try:
        text = content.decode("ascii")
    except UnicodeDecodeError as exc:
        raise RightsFileError("rights file is not ASCII: %s" % exc) from exc
    if not text.strip():
        raise RightsFileError("rights file is empty")
    if any(ord(c) < 32 and c != "\n" for c in text) or "\x7f" in text:
        raise RightsFileError("control character in rights file")
    if not text.endswith("\n") or text.endswith("\n\n"):
        raise RightsFileError("missing trailer line: the file must end with "
                              "exactly one trailer line (file truncated?)")
    pos = text.rfind("\n", 0, len(text) - 1)
    if pos < 0:
        raise RightsFileError("missing trailer line (file truncated?)")
    body, trailer_line = text[:pos + 1], text[pos + 1:-1]
    header = _HEADER_RE.fullmatch(body.split("\n", 1)[0])
    if header is None:
        raise RightsFileError("missing or malformed header line")
    trailer = _TRAILER_RE.fullmatch(trailer_line)
    if trailer is None:
        raise RightsFileError("malformed trailer line or data after it")
    if hashlib.sha256(body.encode("ascii")).hexdigest() != trailer.group(2):
        raise RightsFileError("trailer SHA-256 does not match the content "
                              "(file truncated or modified)")
    if header.group(1) != trailer.group(1):
        raise RightsFileError("header generation %s != trailer generation %s"
                              % (header.group(1), trailer.group(1)))
    generation = int(header.group(1))
    parser = configparser.ConfigParser()
    try:
        parser.read_string(body)
    except configparser.Error as exc:
        raise RightsFileError("not a valid rights file: %s" % exc) from exc
    if parser.defaults():
        raise RightsFileError("a DEFAULT section is not allowed")
    sections = parser.sections()
    if not sections:
        raise RightsFileError("rights file has no sections")
    if sections[-1] != LAST_SECTION:
        raise RightsFileError("last section is %r, expected %r"
                              % (sections[-1], LAST_SECTION))
    for section in sections:
        _validate_section(parser, section)
    last = tuple(parser.get(LAST_SECTION, key, raw=True) for key in _KEYS)
    if last != (".*", ".*", ""):
        raise RightsFileError("section %r must grant nothing (user and "
                              "collection patterns '.*', empty permissions)"
                              % LAST_SECTION)
    if _canonical_body(parser, generation) != body:
        raise RightsFileError("rights file is not in the canonical form "
                              "(comments, spacing or key order differ)")
    return generation, sections


def _validate_section(parser: configparser.ConfigParser, section: str) -> None:
    if _NAME_RE.fullmatch(section) is None or section.upper() == "DEFAULT":
        raise RightsFileError("section name %r not allowed" % section)
    keys = parser.options(section)
    if "groups" in keys:
        raise RightsFileError("section %r has a 'groups' key" % section)
    if sorted(keys) != sorted(_KEYS):
        raise RightsFileError("section %r must have exactly the keys user, "
                              "collection, permissions" % section)
    values = {key: parser.get(section, key, raw=True) for key in _KEYS}
    for key, value in values.items():
        if any(c in value for c in _FORBIDDEN_VALUE_CHARS) \
                or not _printable_ascii(value):
            raise RightsFileError("section %r: %s contains a forbidden "
                                  "character" % (section, key))
    letters = values["permissions"]
    bad = sorted(set(letters) - ALLOWED_PERMISSION_LETTERS)
    if bad:
        raise RightsFileError("section %r: permission letter(s) %s not allowed"
                              % (section, "".join(bad)))
    if len(set(letters)) != len(letters):
        raise RightsFileError("section %r: duplicate permission letter in %r"
                              % (section, letters))
    for key in ("user", "collection"):
        if values[key] == "":
            raise RightsFileError("section %r: %s pattern is empty"
                                  % (section, key))
    try:
        # Radicale formats the patterns before matching; mirror that. With
        # braces forbidden above, format() leaves them unchanged.
        re.compile(values["user"].format())
        re.compile(values["collection"].format(user="x"))
    except Exception as exc:  # noqa: BLE001 - any failure rejects the file
        raise RightsFileError("section %r: pattern does not compile: %s: %s"
                              % (section, type(exc).__name__, exc)) from exc


def _validate_and_build(configuration: Any, content: bytes,
                        label: str) -> Tuple[int, Any]:
    """Validate ``content`` and build the stock engine from those bytes."""
    try:
        generation, sections = validate_rights_bytes(content)
        fd, tmp = tempfile.mkstemp(prefix="radui-rights-")
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(content)
            cfg = configuration.copy()
            cfg.update({"rights": {"file": tmp}}, "radui_rights")
            try:
                engine = from_file.Rights(cfg)
            except RuntimeError as exc:
                raise RightsFileError(str(exc).replace(tmp, label)) from exc
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        if list(engine._rights_config) != sections:
            raise RightsFileError(
                "Radicale's parser disagrees with the plugin about the "
                "sections of the file")
    except RightsFileError:
        raise
    except Exception as exc:  # noqa: BLE001 - internals changed or I/O error
        raise RightsFileError("%s: %s (Radicale internals changed?)"
                              % (type(exc).__name__, exc)) from exc
    return generation, engine


# -- state transitions ---------------------------------------------------------

def _radicale_version() -> str:
    return str(getattr(radicale, "VERSION", "unknown"))


def _check_radicale_version(version: Optional[str] = None) -> bool:
    """Warn (once) if ``version`` is outside the tested series.

    Returns True if the version is in the tested range. Module hook: tests
    call it with a simulated version string.
    """
    global _version_warned
    version = _radicale_version() if version is None else version
    match = re.match(r"(\d+)\.(\d+)", version)
    in_range = bool(match) and (int(match.group(1)),
                                int(match.group(2))) in TESTED_SERIES
    if not in_range:
        with _version_lock:
            if not _version_warned:
                _version_warned = True
                logger.warning(
                    "%sRadicale %s is outside the tested range %s; check the "
                    "plugin with %s before relying on it", LOG_PREFIX, version,
                    TESTED_SERIES_TEXT, CHECK_PROCEDURE)
    return in_range


def _check_sharing(configuration: Any) -> bool:
    """Warn (once) if Radicale's ``[sharing]`` feature is enabled.

    Returns True if it is. RadUI does not support Radicale's sharing: the
    request guards check the request path before any sharing mapping, so a
    shared collection could be reached under a path they do not cover.
    """
    global _sharing_warned
    try:
        kind = str(configuration.get("sharing", "type") or "none")
    except Exception:  # noqa: BLE001 - option absent on this Radicale
        return False
    if kind == "none":
        return False
    with _version_lock:
        if not _sharing_warned:
            _sharing_warned = True
            logger.warning(
                "%s[sharing] type = %s is NOT supported with RadUI: the "
                "request guards check paths before any sharing mapping, so "
                "they cannot protect shared collections. Set [sharing] "
                "type = none.", LOG_PREFIX, kind)
    return True


def _describe(state: _State) -> str:
    return "generation=%s source=%s" % (
        state.generation if state.generation is not None else "unknown",
        state.source)


def _initial_state(configuration: Any, path: str) -> _State:
    """Load ``path``, else ``path + LKG_SUFFIX``, else raise."""
    watch_sig = watch_digest = None
    settled = True
    problem: Optional[str] = None
    try:
        sig, content, read_ns = _read_consistent(path)
    except _ReadFailure as exc:
        main_error, problem, watch_sig = str(exc), exc.key, exc.sig
    else:
        watch_sig, settled = sig, _is_settled(sig, read_ns)
        watch_digest = hashlib.sha256(content).digest()
        try:
            generation, engine = _validate_and_build(configuration, content,
                                                     path)
        except RightsFileError as exc:
            main_error, problem = str(exc), "invalid"
        else:
            state = _State(engine, watch_digest, generation, "file", sig,
                           watch_digest, settled, None)
            logger.warning("%sactive, hot-reload enabled, %s file=%r "
                           "sections=%d", LOG_PREFIX, _describe(state), path,
                           len(engine._rights_config))
            return state
    lkg = path + LKG_SUFFIX
    try:
        _, lkg_content, _ = _read_consistent(lkg)
        generation, engine = _validate_and_build(configuration, lkg_content,
                                                 lkg)
    except RightsFileError as exc:
        raise RuntimeError(
            "%sno usable rights file (Radicale %s, plugin tested with %s). "
            "%s: %s; %s: %s. Run %s." % (
                LOG_PREFIX, _radicale_version(), TESTED_SERIES_TEXT, path,
                main_error, lkg, exc, CHECK_PROCEDURE)) from exc
    state = _State(engine, hashlib.sha256(lkg_content).digest(), generation,
                   "lkg", watch_sig, watch_digest, settled, problem)
    logger.critical("%srights file unusable (%s); running on the "
                    "last-known-good copy %r, %s. It may be older than the "
                    "last change and grant access that was revoked since.",
                    LOG_PREFIX, main_error, lkg, _describe(state))
    logger.warning("%sactive, hot-reload enabled, %s file=%r sections=%d",
                   LOG_PREFIX, _describe(state), lkg,
                   len(engine._rights_config))
    return state


def _record_problem(shared: _Shared, state: _State, key: str, message: str,
                    sig: Optional[tuple]) -> _State:
    """Record a read problem once (lock held); the old rules stay in force."""
    if state.problem == key and state.watch_sig == sig:
        return state
    logger.error("%scannot use rights file %r, keeping the previous rules "
                 "(%s): %s", LOG_PREFIX, shared.path, _describe(state),
                 message)
    new = state._replace(watch_sig=sig, watch_digest=None, settled=True,
                         problem=key)
    shared.state = new
    return new


def _reload(shared: _Shared) -> _State:
    """Re-read the file and swap the state if needed.

    The read happens under the lock: a thread that read older bytes must not
    be able to install them after a newer version has been installed.
    """
    path = shared.path
    with shared.lock:
        state = shared.state
        try:
            sig, content, read_ns = _read_consistent(path)
        except _ReadFailure as exc:
            return _record_problem(shared, state, exc.key, str(exc), exc.sig)
        digest = hashlib.sha256(content).digest()
        settled = _is_settled(sig, read_ns)
        if digest == state.active_digest and state.source == "file":
            if state.problem is not None:
                logger.warning("%srights file %r is usable again, rules "
                               "unchanged (%s)", LOG_PREFIX, path,
                               _describe(state))
            new = state._replace(watch_sig=sig, watch_digest=digest,
                                 settled=settled, problem=None)
        elif digest == state.watch_digest:
            # Same rejected content as before (only timestamps changed).
            new = state._replace(watch_sig=sig, settled=settled)
        else:
            try:
                generation, engine = _validate_and_build(
                    shared.configuration, content, path)
            except RightsFileError as exc:
                logger.error("%snew rights file %r rejected, keeping the "
                             "previous rules (%s): %s", LOG_PREFIX, path,
                             _describe(state), exc)
                new = state._replace(watch_sig=sig, watch_digest=digest,
                                     settled=settled, problem="invalid")
            else:
                new = _State(engine, digest, generation, "file", sig, digest,
                             settled, None)
                logger.warning(
                    "%sreloaded %r: generation %s -> %s, sections=%d, "
                    "source %s -> file", LOG_PREFIX, path, state.generation,
                    generation, len(engine._rights_config), state.source)
        shared.state = new  # the single assignment
        return new


def _current_state(shared: _Shared) -> _State:
    state = shared.state
    try:
        st = _stat(shared.path)
    except OSError as exc:
        key = _errno_key(exc)
        if state.problem == key and state.watch_sig is None:
            return state
        with shared.lock:
            return _record_problem(shared, shared.state, key,
                                   "cannot stat rights file: %s" % exc, None)
    if state.settled and _signature(st) == state.watch_sig:
        return state
    return _reload(shared)


def _get_shared(configuration: Any, path: str) -> _Shared:
    key = os.path.abspath(path)
    with _registry_lock:
        shared = _shared_by_path.get(key)
        if shared is None:
            state = _initial_state(configuration, path)
            shared = _Shared(path, configuration, state)
            _shared_by_path[key] = shared
        return shared


def _reset_for_tests() -> None:
    """Forget all shared state and the version warning (tests only)."""
    global _version_warned, _sharing_warned
    with _registry_lock:
        _shared_by_path.clear()
    _version_warned = False
    _sharing_warned = False


# -- collection-move guard -----------------------------------------------------

def _refuse_collection_move(self: Any, collection: Any, path: str,
                            to_path: str, access: Any = None,
                            shared: Any = True, *args: Any,
                            **kwargs: Any) -> Any:
    """Replacement for ``ApplicationPartMove._move_collection``.

    Mirrors the order of Radicale's own checks that decide *who* is told what
    (principals and folders: 405; shared access, or a caller without the
    ``D`` letter on the source, which Radicale demands because the source
    path disappears: 403) and then refuses the move itself with 405 for
    everybody else. Any doubt (unexpected arguments, an exception) answers
    403.
    """
    try:
        if not getattr(collection, "tag", None):
            return httputils.METHOD_NOT_ALLOWED
        if shared or access is None or not access.check("D", collection):
            return httputils.NOT_ALLOWED
    except Exception:  # noqa: BLE001 - fail closed
        logger.exception("%scollection MOVE check failed, refusing",
                         LOG_PREFIX)
        return httputils.NOT_ALLOWED
    logger.warning("%scollection MOVE refused: %r -> %r (collection paths "
                   "are fixed)", LOG_PREFIX, path, to_path)
    return httputils.METHOD_NOT_ALLOWED


setattr(_refuse_collection_move, _GUARD_MARK, True)


def install_collection_move_guard(move_cls: Any = _UNSET,
                                  storage_cls: Any = _UNSET) -> str:
    """Make ``MOVE`` of a collection answer 405; idempotent.

    Returns ``GUARD_INSTALLED``, ``GUARD_ACTIVE`` or ``GUARD_NOT_NEEDED``;
    raises ``RuntimeError`` (fail closed) if Radicale can move collections but
    the hook to replace is missing. The arguments are a seam for tests; the
    defaults are the real Radicale classes.
    """
    if move_cls is _UNSET:
        try:
            from radicale.app.move import ApplicationPartMove as move_cls
        except ImportError:
            move_cls = None
    if storage_cls is _UNSET:
        from radicale.storage import BaseStorage as storage_cls
    hook = getattr(move_cls, "_move_collection", None)
    if hook is not None:
        if getattr(hook, _GUARD_MARK, False):
            return GUARD_ACTIVE
        move_cls._move_collection = _refuse_collection_move
        logger.warning("%scollection-move guard active: MOVE of a collection "
                       "answers 405 (Radicale %s)", LOG_PREFIX,
                       _radicale_version())
        return GUARD_INSTALLED
    if hasattr(storage_cls, "move_collection"):
        raise RuntimeError(
            "%sRadicale %s can move collections but "
            "ApplicationPartMove._move_collection was not found, so the "
            "collection-move guard cannot be installed (Radicale internals "
            "changed). Refusing to start. Run %s." % (
                LOG_PREFIX, _radicale_version(), CHECK_PROCEDURE))
    logger.warning("%sRadicale %s cannot move collections: collection-move "
                   "guard not needed", LOG_PREFIX, _radicale_version())
    return GUARD_NOT_NEEDED


# -- orphan-grant guard (collection creation) ------------------------------------

_GRANT_REFUSAL: Any = (
    http_client.FORBIDDEN, (("Content-Type", "text/plain"),),
    "Access to the requested resource forbidden: grants exist for this "
    "collection path. Revoke them first.", None)


def _wrap_create(original: Any, name: str) -> Any:
    """Return ``original`` wrapped so that it is refused (403) while a grant
    rule covers the target path. Fail closed on any error.

    The guard only speaks to callers that Radicale itself would let create or
    overwrite a collection there (``w`` or ``W`` on the path): everybody else
    reaches the original handler and gets its standard answer, so the guard
    can neither be used to probe for grants nor log a line for such a caller.
    """

    @functools.wraps(original)
    def guarded(self: Any, environ: Any, base_prefix: str, path: str,
                user: str, user_groups: Any, *args: Any,
                **kwargs: Any) -> Any:
        try:
            permissions = self._rights.authorization(user, user_groups, path)
            if not (set(permissions) & set("Ww")):
                return original(self, environ, base_prefix, path, user,
                                user_groups, *args, **kwargs)
            covered = self._rights.path_has_grant_rule(path)
        except Exception:  # noqa: BLE001 - fail closed
            logger.exception("%s%s grant check failed, refusing", LOG_PREFIX,
                             name)
            return httputils.NOT_ALLOWED
        if covered:
            logger.warning("%s%s refused on %r: a grant rule still covers "
                           "this path (grants of a deleted collection?)",
                           LOG_PREFIX, name, path)
            return _GRANT_REFUSAL
        return original(self, environ, base_prefix, path, user, user_groups,
                        *args, **kwargs)

    setattr(guarded, _CREATE_MARK, True)
    return guarded


def install_create_guard(targets: Any = _UNSET) -> str:
    """Wrap ``do_MKCALENDAR``, ``do_MKCOL`` and ``do_PUT``; idempotent.

    ``do_PUT`` is wrapped because a whole-collection PUT (needs ``O``: owners
    and administrators have it) creates a collection too. Grant patterns are
    exact ``owner/collection`` paths, so PUTs of items never match.

    ``targets`` is a seam for tests: a list of ``(class, method name)``.
    Returns ``GUARD_INSTALLED`` or ``GUARD_ACTIVE``; raises ``RuntimeError``
    (fail closed) if a method is missing or has an unexpected signature.
    """
    if targets is _UNSET:
        try:
            from radicale.app.mkcalendar import ApplicationPartMkcalendar
            from radicale.app.mkcol import ApplicationPartMkcol
            from radicale.app.put import ApplicationPartPut
        except ImportError as exc:
            raise RuntimeError(
                "%sRadicale %s: the MKCALENDAR/MKCOL/PUT handlers were not found "
                "(%s); Radicale internals changed. Refusing to start. Run %s."
                % (LOG_PREFIX, _radicale_version(), exc,
                   CHECK_PROCEDURE)) from exc
        targets = [(ApplicationPartMkcalendar, "do_MKCALENDAR"),
                   (ApplicationPartMkcol, "do_MKCOL"),
                   (ApplicationPartPut, "do_PUT")]
    pending = []
    for cls, name in targets:
        func = getattr(cls, name, None)
        if func is not None and getattr(func, _CREATE_MARK, False):
            continue
        try:
            params = tuple(inspect.signature(func).parameters)
        except (TypeError, ValueError):
            params = ()
        if func is None or params[:len(_CREATE_PARAMS)] != _CREATE_PARAMS:
            raise RuntimeError(
                "%sRadicale %s: %s is missing or has an unexpected "
                "signature, so the orphan-grant guard cannot be installed "
                "(Radicale internals changed). Refusing to start. Run %s."
                % (LOG_PREFIX, _radicale_version(), name, CHECK_PROCEDURE))
        pending.append((cls, name, func))
    for cls, name, func in pending:
        setattr(cls, name, _wrap_create(func, name))
    if not pending:
        return GUARD_ACTIVE
    logger.warning("%sorphan-grant guard active: MKCALENDAR, MKCOL and "
                   "PUT of a collection are refused while a grant rule "
                   "covers the path", LOG_PREFIX)
    return GUARD_INSTALLED


def install_guards() -> str:
    """Install both guards (idempotent); returns a short status text such as
    ``move=installed create=installed`` (``check-radicale`` prints it)."""
    move = install_collection_move_guard()
    create = install_create_guard()
    return "move=%s create=%s" % (move, create)


# -- Radicale API --------------------------------------------------------------

class Rights(rights.BaseRights):
    """Stock ``from_file`` matcher behind a change-detecting wrapper."""

    def __init__(self, configuration: Any) -> None:
        super().__init__(configuration)
        install_guards()
        _check_radicale_version()
        _check_sharing(configuration)
        self._shared = _get_shared(configuration,
                                   configuration.get("rights", "file"))

    def authorization(self, *args: Any, **kwargs: Any) -> str:
        state = _current_state(self._shared)
        return state.engine.authorization(*args, **kwargs)

    def path_has_grant_rule(self, path: str) -> bool:
        """True if a grant rule of the active rights matches ``path``
        (whatever the grantee; used by the orphan-grant guard)."""
        sane = pathutils.strip_path(pathutils.sanitize_path(path))
        rules = _current_state(self._shared).engine._rights_config
        return any(GRANT_SECTION_RE.match(name) is not None
                   and re.fullmatch(rule["collection_pattern"], sane)
                   for name, rule in rules.items())
