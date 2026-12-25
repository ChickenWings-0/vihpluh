## Downloads

For Windows 10 and 11, 64-bit:

| File | What it is |
|---|---|
| `vihpluh-windows-x64-setup.exe` | The installer. Installs for your account only, no administrator rights needed. |
| `vihpluh-windows-x64-portable.zip` | The portable version. Unzip it anywhere; settings and library stay in its folder. |

The files with the version in their name are the same two files. `SHA256SUMS.txt` lists the checksums.

**"Windows protected your PC".** Windows shows this for programs that are not signed and that few people
have downloaded yet, as is the case here. If you got the file from this page, choose **More info**, then
**Run anyway**. All files are built by GitHub from the public source code.

**Updating.** Run the installer over your old version, or unzip the new portable version and move your old
`data` folder into it. Settings, library, and history stay.

**Linux.** There is no package yet: the Linux version builds, but does not show video so far.

## Licence of these binaries

vihpluh's own source code is MIT-licensed.

The **Windows** downloads bundle `libmpv-2.dll` from the
[shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake) build pinned in
[`scripts/fetch-libmpv.ps1`](https://github.com/ChickenWings-0/vihpluh/blob/main/scripts/fetch-libmpv.ps1).
That build includes GPL-licensed parts of mpv and FFmpeg, so the Windows installer and portable
zip are distributed under the **GNU General Public License, version 3 or later**. Corresponding
source: this repository at this tag, [mpv](https://github.com/mpv-player/mpv),
[FFmpeg](https://git.ffmpeg.org/ffmpeg.git), and the library sources and build recipes in the
repository named above, at the release the script pins.

Every bundled component and its licence is listed in
[THIRD_PARTY_NOTICES.md](https://github.com/ChickenWings-0/vihpluh/blob/main/THIRD_PARTY_NOTICES.md).
