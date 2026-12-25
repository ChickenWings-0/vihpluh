# Security and privacy

vihpluh is a local media player. It has no accounts, no server, and nothing to sign in to. This page
describes what it does and does not do with your data and the network, and how to report a problem.

## Supported versions

Only the latest release and `main` receive fixes.

## Privacy model

- **No telemetry, no analytics, no crash reporting, no auto-updater.** vihpluh can tell you that a newer
  version exists, but only if you ask it to (see [Network](#network)), and it never downloads or installs
  one. Updating means installing a newer release yourself. The only thing vihpluh can download is yt-dlp,
  and only when you press the button for it.
- **Local-only storage.** Settings, presets, playlists, the library database, history, bookmarks,
  thumbnails, waveforms, and logs are files on your own disk, in the OS config, data, and cache folders,
  or under one folder in portable mode (see the [User Guide §1.3](docs/USER_GUIDE.md#13-where-vihpluh-keeps-its-files)).
  Deleting those folders removes everything vihpluh knows.
- **History is optional.** `library.track_history = false` writes no history at all (no Recent, no resume).
- **Logs** hold events and, at `debug` level or above, file paths. They never hold file contents.

## Network

vihpluh itself connects out only when you ask it to:

| Connection | When |
|---|---|
| A stream you open | Open URL, a stream-list channel, a URL argument, or a URL in a playlist. |
| A stream list | When you add an `.m3u` from an address, or press Refresh on it. Nothing refreshes by itself. |
| The update check | When you press "Check for updates", and once a day if you switch on `general.check_updates` (off by default). It asks GitHub's public API which release is the latest and reads the version number from the answer. The request names the app, not your version, and carries nothing about you or your files; GitHub sees your IP address, as any website does. If vihpluh downloaded a yt-dlp of its own, the daily check asks about yt-dlp's latest release in the same way. |
| yt-dlp at work | Only for `http(s)` links mpv cannot play by itself (YouTube and Twitch links go to it at once), only if yt-dlp is there and `network.use_ytdlp` is on. It runs as its own program and connects to the site in the link, through your `network.proxy`. |
| Downloading yt-dlp | Only when you press "Download yt-dlp" or "Update yt-dlp" (Windows). vihpluh asks GitHub's public API for the latest releases of yt-dlp and of Deno, and downloads those two files from the projects' own release pages. |
| Channel logos | Never in this version (`network.load_remote_artwork` is off by default, and logos are not displayed). |

Requests for streams, lists, the update check, and the yt-dlp download go through mpv's network stack with your
`network.user_agent` and `network.proxy`. vihpluh contains no HTTP client of its own. The download page an
update notice opens is a fixed address, never one taken from an answer.

**The system webview.** The interface runs in the OS webview (WebView2 on Windows, WebKitGTK on Linux).
vihpluh starts WebView2 with background networking, component updates, reliability reports, and pings
switched off. Even so, on Windows the WebView2 runtime's own processes were seen opening a few
connections to Microsoft addresses and secure-DNS probes with no stream open. vihpluh's own process
had none. This belongs to the runtime, not vihpluh, and is listed among the known limitations in the
[changelog](CHANGELOG.md#known-limitations).

## Hardening

- **Bundled assets only.** The webview loads nothing remote: no remote fonts, scripts, or styles.
  Content Security Policy:

  ```
  default-src 'self';
  img-src 'self' data: blob: vthumb: http://vthumb.localhost;
  style-src 'self' 'unsafe-inline';
  connect-src ipc: http://ipc.localhost;
  object-src 'none'
  ```

- **Narrow IPC surface.** The interface reaches the core only through vihpluh's own typed commands. No
  shell, file-system, or HTTP plugin is enabled, and only the main window has capabilities.
- **Downloaded programs are checked.** yt-dlp and Deno come from fixed addresses on GitHub, over HTTPS. A
  file is used only if its size and SHA-256 match what GitHub publishes for it; otherwise it is deleted.
  Both are unpacked into vihpluh's own data folder, are never added to `PATH`, and Settings → Network
  removes them again. Their caches stay in vihpluh's cache folder, and Deno's own update check is switched
  off. They run with your own privileges, as they would from a command line.
- **mpv scripts are off.** mpv's Lua/JavaScript scripts are not loaded (its built-in ones are switched
  off one by one), so media files and playlists cannot run code. The one exception is mpv's built-in
  yt-dlp script, which starts when you first open a web link. Your own `mpv.conf` is read only with
  `mpv.load_user_config = true`, and `input.conf` never.
- **Power-user escape hatches are local.** `[mpv.options]` in `config.toml` and `mpv.command` custom
  bindings in `keybinds.toml` pass values to mpv unvalidated, with your own privileges. They come only
  from files you edit, never from media content.
- **Writes are confined.** Config, preset, and playlist writes go only to the config folder. The
  exceptions are files you place yourself: M3U8 exports and screenshots. Edits are written atomically,
  and config migrations keep a `.bak`.

## Binary licences

Windows binaries bundle a libmpv build that contains GPL parts of mpv and FFmpeg, so those binaries are
distributed under GPL-3.0-or-later. Release builds are made by the public workflow in
`.github/workflows/release.yml` from tagged source. The pinned libmpv archive is checked against a
SHA-256 in `scripts/fetch-libmpv.ps1`.

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

1. Use GitHub's private reporting on this repository: **Security → Report a vulnerability**.
2. If that option is not available, open a regular issue that says only that you have a security
   report and asks for a private contact. Leave out the details.

Include the vihpluh version (`vihpluh --version`), your OS, and steps or a file that reproduces it.
This is a one-person project: expect an answer within about two weeks. A fix lands on `main` and in
the next release, with credit if you want it.

In scope: anything that lets a media file, playlist, stream list, subtitle, or stream run code, read or
write files outside vihpluh's own folders, or send data somewhere you did not ask for. Out of scope: bugs
in mpv, FFmpeg, WebView2, or WebKitGTK themselves (report those upstream), and options you set on
purpose in `[mpv.options]` or `[[custom]]` bindings.
