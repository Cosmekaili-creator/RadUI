# Security policy

RadUI is pre-alpha. Run it behind HTTPS, keep it away from untrusted networks where you can, and read
`docs/SECURITY-MODEL.md` first.

## Known trade-offs

* **Login cache.** The recommended Radicale setting caches successful logins for 120 seconds (`cache_logins`, in
  `deploy/radicale/config-snippet.ini.tpl`), because a bcrypt check on every request made the app slow. For up to
  120 seconds after its last full check, a changed password's OLD value still authenticates (DAV and API), and a
  disabled account may still authenticate but reaches no collection (the rights plugin and the backend act on the
  next request). The new password works at once. Failed logins are not cached, so fail2ban sees every one. Details:
  `docs/SECURITY-MODEL.md`.

* **Local data copy.** With "Stay signed in" the browser also keeps an unencrypted copy of the account's calendars,
  tasks and contacts (IndexedDB) for fast and offline access. It is removed on sign-out and can be cleared in Settings;
  do not tick the option on a shared or public device. Details: `docs/SECURITY-MODEL.md`, "Data at rest in the browser".

## Supported versions

Only the latest commit on `main` (and the latest tagged release, once there is one) gets fixes.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through this
repository's GitHub private vulnerability reporting ("Security" tab, "Report a vulnerability").
Include the RadUI and Radicale versions, the steps to reproduce and the impact you expect.

## What to expect

This is a small project maintained on a best-effort basis. We aim to acknowledge a report within
7 days and to tell you what we plan to do within 30 days. We ask for coordinated disclosure: please
give us a reasonable time to ship a fix before you publish details, and we will credit you in the
release notes unless you prefer not to be named.

Problems in Radicale itself should be reported to the Radicale project.
