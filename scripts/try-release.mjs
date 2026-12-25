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
const PORT = 9333;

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

/** Evaluates an expression in the page of the running program. */
async function ask(expression) {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((ok, no) => Object.assign(socket, { onopen: ok, onerror: no }));
  const reply = await new Promise((ok) => {
    socket.onmessage = ({ data }) => ok(JSON.parse(data));
    const params = { expression, awaitPromise: true, returnByValue: true };
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
  });
  socket.close();
  return reply.result?.result?.value;
}
const core = (command) => ask(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, {})`);

function picture(name) {
  const path = join(pictures, `${name}.png`);
  const script = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $image.Save('${path}')`;
  run("powershell", ["-NoProfile", "-Command", script]);
}

/** Starts the program with the test pattern, looks at it, and closes its window. */
async function play(exe, name, log) {
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  };
  const program = spawn(exe, [PATTERN], { env, stdio: "ignore" });
  const ended = new Promise((ok) => program.on("exit", ok));
  let said = "nothing";
  try {
    const playing = await until(async () => {
      try {
        const state = await core("player_snapshot");
        said = `${state?.status}, error ${state?.error}`;
        return state?.status === "playing";
      } catch (error) {
        said = `${error}, ${error.cause ?? "no cause given"}`;
        return false;
      }
    }, 90);
    check(playing, "it starts and plays");
    await sleep(3000);
    const time = await ask("document.body.innerText.match(/0:0[1-9]|0:[1-5][0-9]/)?.[0]");
    check(time, `the time moves (${time})`);
    const state = await core("player_snapshot");
    console.log(`  decoder ${state.hwdec}, error ${state.error}`);
    picture(name);
    const settingsKept = await core("config_get");
    // Its own close button. Not taskkill: that also closes a hidden window of the toolkit's
    // event loop, and the program then hangs.
    core("window_close").catch(() => {});
    const code = await Promise.race([ended, sleep(15_000, "still running")]);
    check(code === 0, `its close button ends it (${code})`);
    return settingsKept;
  } catch (error) {
    console.log(`  the program last said: ${said}; exit code ${program.exitCode}`);
    picture(`${name}-failed`);
    if (existsSync(log)) console.log(readFileSync(log, "utf8").split("\n").slice(-80).join("\n"));
    throw error;
  } finally {
    if (program.exitCode === null) run("taskkill", ["/F", "/T", "/PID", String(program.pid)]);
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
const config = await play(exe, "installed", join(installed, "logs", "vihpluh.log"));
if (older) check(config?.interface?.theme === "light", "the settings survived the update");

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
const portableLog = join(portable, "data", "logs", "vihpluh.log");
const portableConfig = await play(join(portable, "vihpluh.exe"), "portable", portableLog);
check(portableConfig?.interface?.theme !== "light", "it does not use the account's settings");
check(existsSync(join(portable, "data", "data")), "it keeps its files beside itself");
console.log("Everything works.");
