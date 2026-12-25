# vihpluh

A fast, keyboard-driven desktop media player: **mpv's playback engine** under a compact, modern interface
inspired by [Juxtopposed's VLC redesign](https://youtu.be/ERFeOgqk324). Built for Windows 10/11 and Fedora Linux (Wayland and X11).

**[See it and try it in your browser](https://chickenwings-0.github.io/vihpluh/)** · [Download for Windows](https://github.com/ChickenWings-0/vihpluh/releases/latest/download/vihpluh-windows-x64-setup.exe)

> **Status: released for Windows.** Every feature below is built and has been exercised on Windows 11.
> On Fedora the app compiles and its tests pass in CI, but the Linux video backend is still a placeholder
> and the app has not been run on a Linux desktop yet — treat the Fedora instructions as the intended
> workflow until that line changes. Known gaps are listed in the [changelog](CHANGELOG.md#known-limitations).

![vihpluh playing a video, with the subtitle panel open (dark theme)](docs/screenshots/dark.png)

![vihpluh with the Library drawer open (light theme)](docs/screenshots/light.png)

vihpluh is a personal tool first: no telemetry, no accounts, no onboarding, no update nags, and no
network traffic unless you open a link or ask it to look for a new version. It's public so anyone who
finds it useful can build it.

## What it does

- **Plays everything mpv plays**, with hardware decoding tuned for high-bitrate 4K HEVC / AV1
  (D3D11VA on Windows; VA-API, NVDEC, or Vulkan Video on Linux) and automatic software fallback.
- **Chrome that gets out of the way** — auto-hiding top and bottom bars, a single-row control bar, and a one-key Zen mode that hides everything.
- **A seek bar you can actually grab** — thick, with frame previews on hover, chapter marks, bookmarks, and an optional audio waveform.
- **A right sidebar of live controls**
  - *Subtitles:* delay slider, a visual timeline to line subtitles up against the audio waveform, font / size / outline / position, one-click matching of subtitle files to a whole folder.
  - *Audio:* track and output-device switching, sync delay, 10-band and parametric equalizer with visual presets.
  - *Video:* brightness / contrast / saturation, flip, rotate, zoom, aspect ratio, HDR tone mapping, shaders — all previewed live.
  - *Playback:* speed, frame stepping, A–B loop, sleep timer, stream and codec inspector.
  - *Bookmarks:* `Ctrl+B` to drop one; chapters and bookmarks in a single timeline.
- **Links as well as files** — `Ctrl+N` plays direct streams, internet radio, and IPTV channels, and through [yt-dlp](https://github.com/yt-dlp/yt-dlp) the video on web pages such as YouTube. On Windows vihpluh can download yt-dlp for you the first time a link needs it.
- **Per-show presets** — save subtitle delay, styling, preferred tracks, and picture settings once; they apply automatically to every episode in the series or folder.
- **Queue ≠ playlist ≠ library** — a transient play queue, saved playlists, and a compact library drawer (videos, music, network streams / IPTV `.m3u`, recents, pinned folders) you can browse without interrupting playback.
- **Readable settings** — ten flat, searchable categories in plain English, plus a visual hotkey editor with VLC-style and mpv-style keymaps. Everything is stored in clean TOML you can edit by hand.
- **Picture-in-picture** (`Ctrl+P`), a command palette (`Ctrl+Shift+P`), light and dark themes, and any accent colour you like.

## Download & install

These links always give the latest version. [GitHub Releases](https://github.com/ChickenWings-0/vihpluh/releases) has the
checksums and older ones.

| Download | For |
|---|---|
| [**Installer**](https://github.com/ChickenWings-0/vihpluh/releases/latest/download/vihpluh-windows-x64-setup.exe) | Windows 10 / 11, x64. Installs for the current user, no administrator rights needed, and adds "Open with" for common video, audio, and playlist types. |
| [**Portable zip**](https://github.com/ChickenWings-0/vihpluh/releases/latest/download/vihpluh-windows-x64-portable.zip) | Windows 10 / 11, x64. Unzip anywhere, even a USB stick; settings, library, and cache stay in a `data` folder beside the executable. |

[Scoop](https://scoop.sh) can install the portable version and keep it up to date:
`scoop install https://chickenwings-0.github.io/vihpluh/vihpluh.json`.

The WebView2 runtime is part of Windows 11 and Windows 10 1803+; if it is missing,
`winget install --id Microsoft.EdgeWebView2Runtime`. Fedora has no prebuilt package yet: build it
from source as below. Installation details are in the [User Guide](docs/USER_GUIDE.md#1-installation-and-portable-mode).

## Stack

| | |
|---|---|
| Shell | [Tauri 2](https://v2.tauri.app) — one small native binary, system webview |
| Core | Rust |
| Playback | [libmpv](https://mpv.io) (in-process) |
| Interface | TypeScript, React, Tailwind CSS |
| Data | TOML config / presets, JSON playlists, SQLite library |

Why this stack: on Windows, libmpv gets a native D3D11 child window under a transparent webview, so
mpv keeps its best renderer, zero-copy hardware decoding, and HDR passthrough while the interface stays
fully custom HTML and CSS. On Linux, where a foreign window cannot be embedded under the webview (and
not at all on Wayland), mpv renders through its render API into a GL area instead. Both video paths sit
behind one trait, so the rest of the app cannot tell them apart.

## Building from source

### Windows 10 / 11

```powershell
winget install --id Rustlang.Rustup
winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
winget install --id OpenJS.NodeJS.LTS
winget install --id pnpm.pnpm
winget install --id LLVM.LLVM
winget install --id 7zip.7zip

git clone https://github.com/ChickenWings-0/vihpluh.git
cd vihpluh
pnpm install
pnpm fetch:libmpv        # downloads the pinned libmpv build into src-tauri/lib/
pnpm tauri dev           # run
pnpm tauri build         # installer in src-tauri/target/release/bundle/nsis/
pnpm package:portable    # portable zip in src-tauri/target/release/bundle/portable/
```

No administrator rights for the Visual Studio Build Tools? The GNU Rust toolchain works too:
`rustup toolchain install stable-x86_64-pc-windows-gnu` plus a MinGW-w64 GCC on `PATH`
(for example MSYS2's `mingw-w64-x86_64-gcc`). Details: [CONTRIBUTING §1.2](CONTRIBUTING.md#12-windows--gnu-toolchain-no-administrator-rights).

### Fedora

```bash
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel \
  gtk3-devel libepoxy-devel wayland-devel mesa-libEGL-devel \
  mpv-devel clang-devel nodejs pnpm
sudo dnf group install c-development
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

git clone https://github.com/ChickenWings-0/vihpluh.git
cd vihpluh
pnpm install
pnpm tauri dev
pnpm tauri build         # RPM in src-tauri/target/release/bundle/rpm/
```

**Codecs on Fedora.** Stock Fedora cannot decode HEVC and ships VA-API drivers without patented codecs.
For HEVC playback and hardware decoding, enable [RPM Fusion](https://rpmfusion.org/Configuration) and run:

```bash
sudo dnf swap ffmpeg-free ffmpeg --allowerasing
sudo dnf install mesa-va-drivers-freeworld      # AMD (Fedora ≤ 43: dnf swap mesa-va-drivers mesa-va-drivers-freeworld)
sudo dnf install intel-media-driver             # Intel
sudo dnf install akmod-nvidia xorg-x11-drv-nvidia-cuda   # NVIDIA
```

`scripts/check-deps.sh` reports anything missing. Full setup details: [CONTRIBUTING §1](CONTRIBUTING.md#1-setting-up).

## Troubleshooting

| Symptom | What to do |
|---|---|
| Build stops with "libmpv-2.dll is missing" (Windows) | Run `pnpm fetch:libmpv`. It needs 7-Zip on `PATH`. |
| Build stops with "mpv.lib is missing" (Windows, MSVC) | Install LLVM (`winget install --id LLVM.LLVM`) and run `pnpm fetch:libmpv -- -Force`, or use the GNU toolchain. |
| "pkg-config could not find mpv" (Fedora) | `sudo dnf install mpv-devel`. `scripts/check-deps.sh` lists everything else that is missing. |
| HEVC files show no picture or an error (Fedora) | Stock Fedora cannot decode HEVC: follow the RPM Fusion steps above, then run `scripts/check-deps.sh --runtime`. |
| The interface is blank or garbled (Linux, NVIDIA) | Set `performance.webkit_dmabuf = "off"` in `config.toml`, or try `video.linux_force_xwayland = true`. |
| Video stutters or drops frames | Settings → Video → Hardware decoding should be *Auto*; the stream inspector (`I`) shows whether it is in use. Try Scaling quality *Fast*. |
| A YouTube link does not play | It needs yt-dlp: press **Download yt-dlp** when vihpluh offers it (Fedora: `sudo dnf install yt-dlp`). If such links used to play and stopped, update yt-dlp in Settings → Network. |
| Something else | Start with `--log-level debug` and read `vihpluh.log` (Windows: `%LOCALAPPDATA%/vihpluh/logs/`, Linux: `~/.local/state/vihpluh/`). |

## Configuration

vihpluh ships sensible defaults and stores only what you change, outside the repository:

| | Windows | Linux |
|---|---|---|
| Settings, keybinds, presets, playlists | `%APPDATA%\vihpluh\` | `~/.config/vihpluh/` |
| Library database, session | `%LOCALAPPDATA%\vihpluh\data\` | `~/.local/share/vihpluh/` |
| Thumbnail / waveform cache | `%LOCALAPPDATA%\vihpluh\cache\` | `~/.cache/vihpluh/` |

Run with `--home <dir>` (or drop a file named `portable` next to the executable) to keep everything in one folder.
How to use each feature is in the [User Guide](docs/USER_GUIDE.md); every setting, action, and default shortcut is
documented in [KEYBINDS_AND_CONFIG](docs/KEYBINDS_AND_CONFIG.md).

A few defaults to get started: `Space` play/pause · `←` `→` seek · `F` fullscreen · `Z` Zen mode · `Q` queue ·
`\` sidebar · `Ctrl+L` library · `Ctrl+B` bookmark · `G` / `H` subtitle delay · `F1` all shortcuts.

## Documentation

| Document | Contents |
|---|---|
| [USER_GUIDE](docs/USER_GUIDE.md) | Installation and portable mode, file locations, command line, queue and resume, subtitles, presets, equalizer, shaders, library and IPTV, keybindings |
| [CONTRIBUTING](CONTRIBUTING.md) | Toolchain setup on Windows and Fedora, scripts, architecture invariants, adding actions / settings / IPC commands, verification gates, commit style |
| [CHANGELOG](CHANGELOG.md) | What each version added and its known limitations |
| [SECURITY](SECURITY.md) | Privacy and network model, hardening, how to report a vulnerability |
| [KEYBINDS_AND_CONFIG](docs/KEYBINDS_AND_CONFIG.md) | Action registry, default shortcuts, key notation, hotkey editor, every setting with its label and default |

## Credits

- Interface concept inspired by **Juxtopposed**'s VLC redesign, ["I Redesigned VLC After 25 Years"](https://youtu.be/ERFeOgqk324).
- Playback by **[mpv](https://mpv.io)** and **[FFmpeg](https://ffmpeg.org)**.
- vihpluh is an independent project. It is not affiliated with or endorsed by VideoLAN, and VLC is a trademark of VideoLAN.

## License

Source code: [MIT](LICENSE).

Windows binaries (installer and portable zip) bundle a libmpv build that includes GPL-licensed parts of
mpv and FFmpeg, so those binaries are distributed under the **GNU GPL, version 3 or later**. The Fedora
package bundles no playback code. Every bundled component is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Why: libmpv is LGPL only when built without its GPL parts, and the pinned Windows build
([shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake)) configures FFmpeg
with `--enable-gpl --enable-version3` and keeps mpv's GPL code. The repository itself contains no mpv
code, so the source stays MIT; only a binary that ships the DLL takes on GPL terms. On Linux the system
`mpv-libs` is used and nothing is bundled.
