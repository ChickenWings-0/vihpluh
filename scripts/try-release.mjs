// Tries the files of a release the way a stranger would use them: installs over the previous
// version, starts, plays, closes, and uninstalls; then does the same with the portable zip.
// For the fresh Windows machine of the release workflow. It changes the account it runs in,
// so anywhere else it stops.
//
//   node scripts/try-release.mjs <folder with the files> <folder for pictures> [older installer]
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (!process.env.GITHUB_ACTIONS) {
  console.error("This installs and uninstalls vihpluh in your account. It is meant for CI.");
  process.exit(1);
}
const [files, pictures, older] = process.argv.slice(2).map((path) => resolve(path));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const installed = join(process.env.LOCALAPPDATA, "vihpluh");
const settings = join(process.env.APPDATA, "vihpluh");
const uninstallKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\vihpluh";
// mpv's own test pattern: no video file needed.
const PATTERN = "av://lavfi:testsrc2=size=1280x720:rate=30:duration=600";

const check = (ok, what) => {
  if (!ok) throw new Error(`Not as expected: ${what}`);
  console.log(`  ok: ${what}`);
};
const run = (file, args) => spawnSync(file, args, { encoding: "utf8", timeout: 180_000 });
const registry = (name) =>
  /REG_SZ\s+(.*)/.exec(run("reg", ["query", uninstallKey, "/v", name]).stdout)?.[1]?.trim();
const until = async (test, seconds) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

/** Runs a PowerShell script that knows the program's window as $handle, on screen at $area. */
function onWindow(program, script) {
  const whole = `$ErrorActionPreference = "Stop"
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    Add-Type -Namespace Try -Name Win -MemberDefinition '
      public struct Box { public int Left, Top, Right, Bottom; }
      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Box box);'
    $handle = (Get-Process -Id ${program.pid}).MainWindowHandle
    if ($handle -eq 0) { exit }
    $box = New-Object Try.Win+Box
    [void][Try.Win]::GetWindowRect($handle, [ref]$box)
    $area = [System.Drawing.Rectangle]::FromLTRB($box.Left, $box.Top, $box.Right, $box.Bottom)
    $area.Intersect([System.Windows.Forms.Screen]::PrimaryScreen.Bounds)
    ${script}`;
  const encoded = Buffer.from(whole, "utf16le").toString("base64");
  const { stdout, stderr } = run("powershell", ["-NoProfile", "-EncodedCommand", encoded]);
  if (stderr.includes("Exception")) console.log(stderr);
  return stdout.trim();
}

/**
 * What the window shows: a fingerprint of the picture, the colours along a line a third of the
 * way down (red to cyan in the test pattern), and how bright the top bar is. `wake` moves the
 * pointer over it first, which brings the bars up for two seconds.
 */
function look(program, name, wake = false) {
  const point = (x) =>
    `[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point ($area.Left + ${x}), ($area.Top + 200)`;
  const answer = onWindow(
    program,
    `${wake ? `${point(300)}; Start-Sleep -Milliseconds 100; ${point(340)}; Start-Sleep -Milliseconds 700` : ""}
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $image.Save("${join(pictures, `${name}.png`)}")
    $line = 0..29 | ForEach-Object { $image.GetPixel($area.Width * ($_ + 0.5) / 30, $area.Height * 0.35) }
    @{
      print = (Get-FileHash "${join(pictures, `${name}.png`)}").Hash
      colours = @($line | ForEach-Object { "$([int]($_.R -gt 128))$([int]($_.G -gt 128))$([int]($_.B -gt 128))" } | Sort-Object -Unique)
      bar = $image.GetPixel($area.Width / 2, 12).G
    } | ConvertTo-Json -Compress`,
  );
  return answer ? JSON.parse(answer) : null;
}

/** Starts the program with the test pattern, looks at it, and closes its window. */
async function play(exe, name, log, light) {
  const program = spawn(exe, [PATTERN], { stdio: "ignore" });
  const ended = new Promise((ok) => program.on("exit", ok));
  try {
    const first = await until(() => {
      if (program.exitCode !== null) throw new Error(`It ended by itself: ${program.exitCode}`);
      const seen = look(program, name);
      return seen?.colours.length >= 6 && seen;
    }, 90);
    check(first, "it starts and shows the test pattern");
    await sleep(3000);
    check(look(program, name).print !== first.print, "the picture moves");
    const { bar } = look(program, name, true);
    check(light ? bar > 180 : bar > 10 && bar < 60, `its bars appear, in the right theme (${bar})`);
    // As Alt+F4 would. Not taskkill: that also closes a hidden window of the toolkit's event
    // loop, and the program then hangs.
    onWindow(program, `[void](Get-Process -Id ${program.pid}).CloseMainWindow()`);
    const code = await Promise.race([ended, sleep(15_000, "still running")]);
    check(code === 0, `closing its window ends it (${code})`);
  } finally {
    if (program.exitCode === null) run("taskkill", ["/F", "/T", "/PID", String(program.pid)]);
    if (existsSync(log)) console.log(readFileSync(log, "utf8").trim().replaceAll(/^/gm, "  log: "));
  }
}

mkdirSync(pictures, { recursive: true });

console.log("Checksums");
for (const line of readFileSync(join(files, "SHA256SUMS.txt"), "utf8").trim().split("\n")) {
  const [sum, name] = line.split("  ");
  const found = createHash("sha256")
    .update(readFileSync(join(files, name)))
    .digest("hex");
  check(found === sum, name);
}

console.log("Install");
if (older) {
  check(run(older, ["/S"]).status === 0, `an older version first (${registry("DisplayVersion")})`);
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, "config.toml"), 'schema = 1\n[interface]\ntheme = "light"\n');
}
check(run(join(files, "vihpluh-windows-x64-setup.exe"), ["/S"]).status === 0, "the installer");
check(registry("DisplayVersion") === version, `Windows lists version ${version}`);
check(registry("Publisher") === "ChickenWings-0", "the publisher");
const exe = join(installed, "vihpluh.exe");
check(existsSync(exe) && existsSync(join(installed, "libmpv-2.dll")), "the program is there");
// This machine has Microsoft's C++ runtime, many others do not.
check(!readFileSync(exe).includes("VCRUNTIME140"), "it needs no C++ runtime to be installed");
check(run(exe, ["--version"]).stdout.includes(version), "it says its version");

console.log("Use");
// The light theme was chosen before the update.
await play(exe, "installed", join(installed, "logs", "vihpluh.log"), Boolean(older));

console.log("Uninstall");
run(join(installed, "uninstall.exe"), ["/S"]);
check(await until(() => !existsSync(exe) && !registry("DisplayVersion"), 60), "it is gone");

console.log("Portable");
const folder = join(process.env.RUNNER_TEMP, "a folder with spaces");
mkdirSync(folder);
const zip = join(files, "vihpluh-windows-x64-portable.zip");
const tar = join(process.env.SystemRoot, "System32", "tar.exe");
check(run(tar, ["-xf", zip, "-C", folder]).status === 0, "the zip unpacks");
const portable = join(folder, `vihpluh-${version}-windows-x64-portable`);
// With its own settings, not the account's.
await play(
  join(portable, "vihpluh.exe"),
  "portable",
  join(portable, "data", "logs", "vihpluh.log"),
);
check(existsSync(join(portable, "data", "data")), "it keeps its files beside itself");
console.log("Everything works.");
