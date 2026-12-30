# Changelog

All notable changes to WG Manager are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use
[semantic versioning](https://semver.org/).

The helper installed on your server has its own version number, shown on the
**Host** page. Each release below names the helper version it ships with. After
updating the app, rerun the install command from **Settings › Server › App key** to
update the helper too.

## [Unreleased]

## [0.6.2] - 2026-12-19

### Updated
* Bump node from 26.14.0-alpine3.24 to 26.15.0-alpine3.24 by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/30
* Bump actions/setup-node from 7.1.0 to 7.2.0 by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/31
* Bump @sveltejs/vite-plugin-svelte from 7.3.2 to 7.3.3 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/32
* Bump svelte from 5.59.2 to 5.60.2 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/33
* Bump vite from 8.4.0 to 8.4.1 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/34
* Bump node from 26.15.0-alpine3.24 to 26.15.1-alpine3.24 by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/35
* Bump @fontsource/ibm-plex-mono from 5.3.0 to 5.3.2 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/36
* Bump vite from 8.4.1 to 8.4.2 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/37
* Bump @fontsource/ibm-plex-sans from 5.3.0 to 5.3.1 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/38

No helper or compose file changes.

## [0.6.1] - 2026-12-14

### Updated
* Bump node from 26.13.1-alpine3.24 to 26.14.0-alpine3.24 by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/23
* Bump @sveltejs/vite-plugin-svelte from 7.3.1 to 7.3.2 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/26
* Bump oauth4webapi from 3.8.8 to 3.8.9 in /server by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/27
* Bump svelte from 5.57.3 to 5.59.2 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/28
* Bump vite from 8.3.8 to 8.4.0 in /web by @dependabot[bot] in https://github.com/elmedico27/wgmanager/pull/29

No helper or compose file changes.

## [0.6.0] - 2026-12-04

Ships helper 0.1.5, the same as 0.5.1, so there is no need to rerun the install
command. To use `TZ`, take the new `compose.yaml`: it passes the setting into the
container.

### Added

- **Client expiry:** tick **Disable on a date** in a client's panel or in **Add client**
  and pick a date (or **1 day**, **1 week**, **1 month**). WG Manager disables the client
  at midnight at the end of that day, checking about once a minute and retrying until
  it is done. A timer icon marks clients with an expiry and turns amber in the last
  three days. Enabling or disabling a client by hand removes its expiry. A failed
  expiry raises the usual warning (and ntfy error notice) once.
- **New optional setting `TZ`:** the time zone in which an expiry's day ends (for
  example `America/Chicago`). Not set: the browser's time zone. Shown in
  **Settings › Server › Client expiry**. An unknown name stops the app at start.

### Changed

- **Disabled clients** now have a dashed border and are dimmed on their cards, and
  their rows in the list are greyed out.
- **Screen readers** now hear the client panel's two **Save** buttons as **Save note**
  and **Save expiry**.

## [0.5.1] - 2026-12-01

Ships helper 0.1.5, the same as 0.5.0, so there is no need to rerun the install
command. To use `OIDC_MAX_AGE`, also take the new `compose.yaml`: it passes the
setting into the container.

### Added

- **Single sign-on, fresh sign-in:** new optional setting `OIDC_MAX_AGE` asks the
  provider for a new sign-in (`0` = every time, or a number of seconds) and refuses
  a sign-in that is older. It works with any provider and doesn't depend on a
  setting at the provider. `compose.yaml` passes it through.
- **Settings › Authentication › Single sign-on:** an **Expiration** row shows when
  this browser's session ends at the latest and whether the provider set that limit.

### Changed

- **Single sign-on, session length:** a session started with single sign-on now
  ends when the provider's access token would (the access token lifetime set at
  the provider), within the usual 6 hours idle and 7 days at most. Password
  sessions are unchanged.

### Fixed

- A change to the admin record (password change, linking or unlinking single
  sign-on) could be missed for a moment if it came within a few milliseconds of
  the previous one, because the file's timestamp didn't change. The app now
  updates its copy as it writes.

## [0.5.0] - 2026-12-01

Ships helper 0.1.5, the same as 0.4.0, so there is no need to rerun the install
command. To use single sign-on, also take the new `compose.yaml`: it passes the
`OIDC_*` settings into the container.

### Added

- **Single sign-on (OpenID Connect):** sign in through your own provider, such as
  Pocket ID, Authentik or Authelia, as well as with the admin password, which keeps
  working. Off unless `OIDC_ISSUER` is set (new settings: `OIDC_ISSUER`,
  `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI`, `OIDC_DISPLAY_NAME`;
  `compose.yaml` passes them through). Link the one account that may sign in under
  **Settings › Authentication**; any other account is refused. Standard
  authorization code flow with PKCE; the ID token's signature is checked against
  the provider's keys. Only the `openid` scope is requested and no tokens are kept.
  Tested with Pocket ID. See the new **Single sign-on** guide page.
- **Logo icons:** the WG Manager mark as monochrome SVGs in white
  (`wgmanager-light.svg`, for dark backgrounds) and black (`wgmanager-dark.svg`,
  for light backgrounds), for dashboards and sign-in providers. In
  `docs/public/icons/` and on the docs site under `/icons/`.
- **Clients:** QR code and `.conf` download quick links at the end of each row
  in the list view (manageable clients only).
- **Settings:** read-only **Notifications (ntfy)** section showing whether ntfy is
  on and the settings from `.env`, plus a **Send test notification** button. It warns
  when a token or password would be sent over `http://`, or when update notifications
  are on but `UPDATE_CHECK` is off. You can dismiss the `http://` warning; the choice
  is saved in your browser for that address only.

### Changed

- **Settings:** grouped into **Authentication** (admin password), **Server** (SSH
  connection, server identity, app key) and **Notifications** (ntfy) below
  **Appearance**. Groups start closed, show a one-line status when closed, and your
  browser remembers which ones you left open. **Server** opens by itself when the
  server can't be reached or its identity changed, and the host-problem notices now
  link to it (**Review Server settings**).
- **Notifications:** a failed test notification now reads "Error - could not reach
  the ntfy server." (was "could not reach ntfy").
- **Documentation:** the docs site now uses the app's copper accent colour in light
  and dark mode, with green tip boxes so they stay distinct from the orange warning
  boxes.
- **Documentation:** the Configuration page lists its "Common changes" in the
  page navigation, and its settings table follows the order of `.env.example`.
- Slightly reorganized `.env.example` file.

## [0.4.0] - 2026-11-28

Ships helper 0.1.5, the same as 0.3.3, so there is no need to rerun the install
command.

### Changed

- **New look for the web interface.** Navigation, the WireGuard interface's
  status and **Sign out** are now in a bar along the top, with a new logo and a
  new colour scheme (a deep pine bar in light mode, graphite in dark mode, and
  copper buttons and links).
- **Clients page:** filter clients by state (Connected, Idle, Disabled, Needs a
  look, Read-only), with the search box always visible. Each client's state is a
  distinct mark, not only a colour. The list view now shows the same session bar,
  and the card grid fits as many columns as the width allows.
- **Last seen:** the session bar fills as a handshake ages instead of draining,
  the text reads "Last seen", and the exact handshake time shows on hover.
- **Accessibility:** higher-contrast text, a 13px minimum text size, larger tap
  targets for small buttons, a modal client panel that keeps keyboard focus
  inside it, and support for reduced motion and high-contrast mode.
- Disabling a client no longer uses the red delete colour, and the confirmation
  in the client panel scrolls into view.

## [0.3.3] - 2026-11-21

### Added

- **Notifications to ntfy (off by default):** set `NTFY_ENABLE=true` with
  `NTFY_URL`, `NTFY_TOPIC` and a token in `.env` and WG Manager sends short,
  generic messages to your [ntfy](https://ntfy.sh) server, in two kinds:
  - `NTFY_ON_ERRORS`: a change failed or may be incomplete (at most 5 an hour),
    or the VPN server can't be reached or is set up wrongly. WG Manager checks
    the server about once a minute (the same read-only requests the web UI
    makes), tells you once per problem after two checks in a row, and again when
    it is fixed.
  - `NTFY_ON_UPDATES`: a newer WG Manager release exists (needs
    `UPDATE_CHECK=1`), or the helper on your server is older than the one the
    image ships. Once per release.

  Messages never contain client names, keys or addresses. `https://` addresses
  are checked and encrypted; `http://` is allowed for a ntfy on your own network,
  with a warning in the log. Send a test message with
  `docker exec wgmanager wgmanager ntfy-test`.

### Changed

- **Update check is now off by default.** In 0.3.2 it was on unless you set
  `UPDATE_CHECK=0`. Now it does nothing until you set `UPDATE_CHECK=1` (or
  `true`) in `.env`, so the app makes no outbound connections unless you opt in.
  If you want the Host page's **Update available** line and dot, add
  `UPDATE_CHECK=1`.
- **Settings defaults:** `compose.yaml` no longer repeats the defaults of the
  app's own settings (SSH, proxy, update check). It passes the values from `.env`
  through, and anything missing, empty or commented out uses the default built
  into the app (named in `.env.example` and the configuration reference).

### Upgrading from 0.3.2

- **Download the new `compose.yaml` before `docker compose pull`.** The old one
  does not pass the `NTFY_*` settings to the container, so notifications stay
  off, and it still turns the update check on by default. In the folder with
  `compose.yaml`, run
  `curl -fsSLO https://raw.githubusercontent.com/elmedico27/wgmanager/master/compose.yaml`.
  Your `.env` is not touched. If you edited `compose.yaml` yourself (for example
  the network's `subnet`), make the same edit again.
- To keep the update check on, add `UPDATE_CHECK=1` to `.env`.

## [0.3.2] - 2026-11-18

### Added

- **Update check:** WG Manager asks GitHub for the latest release when it
  starts and every 12 hours. When a newer one exists, the **Host** page shows an
  **Update available** line with a link to the release notes, and the **Host**
  button in the sidebar shows a dot until you have opened that page. The request
  carries only the app's version number. Set `UPDATE_CHECK=0` (or `false`) in
  `.env` to turn it off; the app then makes no outbound connections. Only release
  images check; `edge` and locally built images never do.
- **App version:** the Host page shows the app's own version. The image now
  takes it from the git tag it was built from (`edge-` and the commit for
  `edge`, `dev` for a local build), so there is nothing to keep in step by hand
  at release time.

### Changed

- **Host page:** the Helper card is now **Software**, with the app's version and
  the helper's version on separate lines.
- **Clients page:** removed the Refresh button. The list already updates every
  15 seconds and when you return to the tab, and the error banner keeps its
  **Check now** and **Try again** buttons. The Recovery guide now says to wait
  for the list to update instead of clicking refresh.
- **Sidebar:** removed the theme button. The same choice is under **Settings**
  (Appearance). **Sign out** stays at the bottom.

## [0.3.1] - 2026-11-13

### Changed

- **Documentation:** the README and every page of the documentation site were
  reworked for clarity. Install steps are numbered, the `.env` file is now
  downloaded in one step, and Troubleshooting and Recovery entries list a cause
  and a fix. The Helper protocol page was checked against the helper and
  corrected in several places.
- Bump svelte from 5.57.2 to 5.57.3 in /web by @dependabot[bot] in #11
- Bump vitepress from 2.0.0-alpha.20 to 2.0.0-alpha.21 in /docs by
  @dependabot[bot] in #12

## [0.3.0] - 2026-11-08

Ships helper 0.1.5. Rerun the install command from **Settings › App key** to
update it.

### Added

- **Install as an app:** WG Manager now has a web app manifest and icons, so a
  browser can add it to a phone's home screen or a computer's apps and open it
  in its own window. Browsers only offer a full install over HTTPS (or
  `localhost`); over plain HTTP you may get a shortcut. There is no offline
  mode and no service worker.

### Changed

- **Admin password length:** a password must now be 12 to 128 characters. The
  minimum counts characters as people see them (an emoji is one), where it used
  to count UTF-16 units, so a new password of only a few emoji that would have
  passed before is now refused as too short. The maximum is 128 bytes (it was
  1024 characters); plain English letters, digits and symbols are one byte
  each, accented letters, other scripts and emoji use 2 to 4. A password that
  is too long is refused with a message, never cut short. If your current
  password is longer than 128 bytes you can no longer sign in with it: run
  `docker exec wgmanager wgmanager reset-password` and choose a new one.

### Fixed

- **Helper:** a stray non-UTF-8 byte in `wg0.conf` (for example an accented
  letter in a comment saved as Latin-1) no longer blocks every add, remove,
  enable and disable with "host is misconfigured". Backups are now byte-for-byte
  copies.
- **Helper:** if a new client's config can't be read back after `add`, the
  error now names the pre-change backup and PiVPN's exit code instead of
  leaving them empty.
- **Helper:** a change that passed verification is reported from the state it
  verified. Before, running `pivpn` by hand at that moment could turn a
  successful change into a generic "internal error".
- **Helper:** a FIFO where a file is expected is refused instead of hanging the
  helper.
- **Helper:** if PiVPN's files can't be re-read after enabling or disabling a
  client, the warning no longer says the client's config file check failed;
  enable and disable don't check that file.
- **Helper:** PiVPN's output is sent to `/dev/null` instead of being held in
  memory and discarded. Anything PiVPN leaves running in the background is
  stopped when it exits, so nothing it started can change files after the
  helper has answered.
- **Helper:** `version` reads PiVPN's scripts safely when it hashes them: a
  FIFO, device or file over 1 MiB is reported as `null` instead of hanging the
  helper or being read without limit.

### Security

- **Helper:** `/etc/wireguard` and its `configs/` folder (or wherever `WG_DIR`
  points) must now be root-owned and not writable by group or others, like the
  files in them. Client configs read by `get-config` get the same owner and
  permission check as PiVPN's other files. PiVPN's own defaults already pass;
  `wgmanager-host doctor` shows the fix if yours don't.
- **Helper:** before a change, the lock file and backup folder must live in
  folders only root can write to, and the lock file must be a root-owned file
  others can't write. A symlinked backup folder (for example on another disk) is
  fine if its real location passes. The defaults (`/run`, `/var/backups`)
  already pass; if you moved either with `LOCK_FILE` or `BACKUP_DIR` in
  `/etc/wgmanager/config`, `wgmanager-host doctor` says what to fix. Viewing clients is never blocked by
  this. `wgmanager-host install` checks the same locations and refuses to
  install until they are fixed, rather than installing a helper that would
  refuse every change.
- **Helper:** successful `get-config` requests are now logged to the journal
  (action, client name and result only), so you can see which private keys were
  read. Keys and config text are still never logged.

## [0.2.1] - 2026-11-06

Ships helper 0.1.4.

### Changed

- A new note can only be saved for a client in the current list. Notes already
  saved for clients removed outside WG Manager can still be edited or cleared.
- Notes no longer accept the Unicode line and paragraph separators, C1 control
  characters or bidirectional override characters (emoji are unaffected).
- The notes box can be resized vertically (it was showing a resize handle that
  did nothing).

### Fixed

- A notes refresh that was already in flight could briefly put an older note
  back on screen right after saving.
- An unsaved note is no longer lost when its client leaves the list while you
  are typing.
- The note counter counts the trimmed text, as the server does, so trailing
  spaces no longer make a 500-character note look too long.
- Back and Forward with an unsaved note open now keep the Forward history when
  you choose to keep editing.
- Deleting a client while the notes file is damaged now logs that its note
  could not be removed.
- A failed notes request now shows a message instead of failing silently.
- Screen readers announce a client's note icon as "Has a note", and the rest of
  the panel is switched off while the "Discard unsaved note?" question is open.
- The version numbers in `web/`, `server/` and `docs/` now match the release.

## [0.2.0] - 2026-11-06

Ships helper 0.1.4.

### Added

- A **Helper update available** notice at the top of every page when the helper
  on the server is older than the one the app comes with. It shows the update
  command and clears itself once the helper is current.
- **Client notes:** a Notes box in each client's panel (up to 500 characters),
  with a note icon on the client's card and list row. Notes are kept in the
  app's data volume (`notes.json`), not on the server, and are deleted with the
  client when you delete it in WG Manager.
- **Search** on the Clients page: a magnifying-glass button opens a search box
  that filters clients by name, address or note. The filter stays on (shown by
  a dot on the button) until you clear it, reload or sign out.
- Screenshots of the Clients, Host and Settings pages on the documentation
  site's Web interface page, in light and dark.

### Changed

- The live demo moved to https://wgmdemo.pages.dev and is now built directly
  from this repository's `web/` folder.
- Clients WG Manager can't manage (a name it doesn't accept, or an address
  outside the VPN's range) now open in the panel, read-only: a warning, their
  details and note, no QR code or config, and the buttons switched off.
- Card view's **Sort by** row is now behind an arrows button next to Search, in
  the same pull-out box, so the Clients page has less clutter on phones.

### Fixed

- Public keys in the client panel and on the Host page are shown in the same
  colour as the other details.

## [0.1.3] - 2026-11-04

Ships helper 0.1.4.

### Added

- Documentation site, built from `docs/` with VitePress and published to
  GitHub Pages.
- Public demo build (`npm run build:demo` in `web/`): the web UI on an
  in-browser mock with sample data, where each visitor's changes stay in their
  own browser tab.

### Changed

- The **Recovery steps** link on a failed-change warning opens the recovery
  guide on the documentation site.
- The README follows a shorter layout (overview, install, update, uninstall)
  and links to the documentation site for everything else.
- Usage, configuration, troubleshooting and background information, the
  recovery guide and the helper specification moved from the README and
  `docs/` to the documentation site.
- The image is built on Node 26.13.0, the first Node 26 LTS release, and the
  web UI is built with Vite 8.3.5.
- Helper specification: clarified that a client which is live but has never
  completed a handshake reports transfer counters of 0, and that all four live
  statistics are empty only when the client is not live.

## [0.1.2] - 2026-10-25

Ships helper 0.1.4.

### Added

- Images are also published to Docker Hub (`elmedico27/wgmanager`) with the
  same tags as GitHub Container Registry, which stays the default.
- **Settings** links to the image on Docker Hub.

### Security

- The runtime image no longer contains npm, npx, Corepack or Yarn. The app
  never used them, and their bundled packages were the source of all
  vulnerability-scanner findings. Alpine packages are upgraded when the image
  is built.

## [0.1.1] - 2026-10-25

Ships helper 0.1.4.

### Added

- Each page has its own address (`/clients`, `/host`, `/settings`), and so does
  each client's panel (`/clients/<name>`). The browser's Back and Forward
  buttons work.
- A "Page not found" page for unknown addresses, served with HTTP status 404.
- Favicon and home-screen icon.

### Changed

- README expanded with installation, usage, configuration, troubleshooting and
  uninstall guidance.

## [0.1.0] - 2026-10-24

First release. Ships helper 0.1.4.

### Added

- Web UI: clients as cards or a sortable list, add, enable, disable and delete,
  QR code and config download, **Host** and **Settings** pages, light and dark
  themes, and a warning on every page when a change fails or only partly
  happens.
- Backend: one admin password (scrypt), set with a one-time setup code;
  sessions with idle and absolute time limits; protection against cross-site
  requests; rate-limited sign-in; strict security headers.
- Connection to the server over SSH with the app's own key and a pinned server
  fingerprint. One connection is reused for up to 5 minutes.
- Server helper and the `wgmanager-host` tool (`doctor`, `install`,
  `uninstall`).
- Docker image for amd64 and arm64 on GitHub Container Registry, with a
  hardened `compose.yaml` (read-only, non-root, no capabilities).
- README, recovery guide and GPL-3.0 license.

## Helper history before 0.1.0

### Helper 0.1.4

- Script vetting also covers the parent of `PIVPN_SCRIPTS_DIR`, whose shared
  scripts the WireGuard scripts source as root.
- `wgmanager-host` (not the helper): `AllowUsers`, `DenyUsers`, `AllowGroups`
  and `DenyGroups` are read from every `sshd -T` line, not just the first, and
  matched entry by entry as sshd does. Before, `AllowUsers alice wgweb` made
  `doctor` report `wgweb` as locked out and `install` refuse to run.

### Helper 0.1.3

- The VPN subnet is read from `pivpnNET`, the key PiVPN actually writes. 0.1.2
  looked for `pivNET`, which no PiVPN version has used, so the subnet check was
  always skipped with a warning.

### Helper 0.1.2

- Byte counters and handshake times of up to 20 digits are accepted. Before, a
  peer with more than about 999 GB of traffic was dropped from the live list,
  which also made post-change verification blind for that peer.
- On a backend timeout the whole process group is killed.
- Clients outside the VPN subnet are listed as unmanageable.
- File checks are repeated on the opened file descriptor, and PiVPN's `*.sh`
  scripts are vetted.
- A non-UTF-8 byte or CRLF in `clients.txt` spoils one line, not the whole
  list.

### Helper 0.1.1

First version, verified on a real host (with 0.1.2 and 0.1.3 for `doctor`,
`install` and the setupVars layout): Debian 13, PiVPN's WireGuard scripts
v4.6.2 (v4.7.0 ships the same four), wireguard-tools v1.0.20210914,
OpenSSH 10.0p2, sudo 1.9.16p2, Python 3.13.

- `Defaults!command env_keep` passes `SSH_ORIGINAL_COMMAND` through sudo.
- sshd uses the configured `ForceCommand` when `command=` is also present, and
  sets `SSH_ORIGINAL_COMMAND`.
- Key login works for the system account; password login is impossible, and
  `from=` is enforced, including for connections from the app's container.
- The `wg show <iface> dump` column layout matches the specification.
- A full add, disable, enable and remove cycle left existing VPN sessions up
  (their transfer counters never reset).
- `pivpn add -n NAME` with empty stdin completes without prompting.
- `wgmanager-host install`, `doctor`, `uninstall` and reinstall all ran clean.

Verified from source, not run:

- PiVPN's quirks reproduced by the test double (exit 0 for an unknown client
  and for a failed reload, `off` not reloading when already disabled, `add -n`
  name rules), from `removeCONF`, `enableCONF`, `disableCONF` and `makeCONF.sh`
  at v4.6.2. `remove`, `on` and `off` are unchanged up to v4.11.1.
- Empty-stdin `pivpn add -n NAME` on current scripts (v4.11.1): the client-IP
  prompt reads end-of-file, the address is allocated automatically, and nothing
  aborts.
- `sshd -T` prints `AllowUsers`, `DenyUsers`, `AllowGroups` and `DenyGroups`
  one line per entry, and sshd matches each entry on its own with `*` and `?`
  wildcards only (OpenSSH 10.0p2).

[Unreleased]: https://github.com/elmedico27/wgmanager/compare/v0.6.0...HEAD
[0.6.2]: https://github.com/elmedico27/wgmanager/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/elmedico27/wgmanager/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/elmedico27/wgmanager/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/elmedico27/wgmanager/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/elmedico27/wgmanager/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/elmedico27/wgmanager/compare/v0.3.3...v0.4.0
[0.3.3]: https://github.com/elmedico27/wgmanager/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/elmedico27/wgmanager/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/elmedico27/wgmanager/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/elmedico27/wgmanager/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/elmedico27/wgmanager/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/elmedico27/wgmanager/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/elmedico27/wgmanager/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/elmedico27/wgmanager/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/elmedico27/wgmanager/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/elmedico27/wgmanager/releases/tag/v0.1.0
