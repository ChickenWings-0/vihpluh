import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { getAction, registerActions } from "@/actions";
import { readRelease, SAMPLE, scoopManifest } from "./release";
import { ACTIONS, type Keymap, shortcutTables } from "./shortcuts";

const keymap = (name: string) =>
  parse(readFileSync(`src-tauri/resources/keymaps/${name}.toml`, "utf8")).bind as Keymap;

describe("the shortcut tables", () => {
  it("name only actions the app has", () => {
    registerActions();
    expect(ACTIONS.filter((id) => !getAction(id))).toEqual([]);
  });

  it("show each keymap's own keys, without the mouse", () => {
    const row = (name: string, does: string) =>
      shortcutTables(keymap(name)).match(new RegExp(`>${does}</th><td>(.*?)</td>`))?.[1];
    expect(row("vihpluh", "Play, pause")).toBe("<kbd>Space</kbd> <kbd>K</kbd>");
    expect(row("vlc", "5 seconds back")).toBe("<kbd>Alt+←</kbd>");
    expect(row("mpv", "Library")).toBe("not set");
  });
});

describe("the release", () => {
  const asset = (name: string, digest: string | null) => ({
    name,
    size: 41_500_000,
    digest,
    browser_download_url: `https://example.com/v1.2.3/${name}`,
  });
  const answer = (digest: string | null) => ({
    tag_name: "v1.2.3",
    html_url: "https://example.com/v1.2.3",
    assets: [
      asset("vihpluh-1.2.3-windows-x64-setup.exe", `sha256:${"1".repeat(64)}`),
      asset("vihpluh-windows-x64-setup.exe", digest),
      asset("vihpluh-windows-x64-portable.zip", digest),
    ],
  });

  it("gives the version, the size Windows shows, and the checksum", () => {
    const { version, installer } = readRelease(answer(`sha256:${"a".repeat(64)}`));
    expect(version).toBe("1.2.3");
    expect(installer).toEqual({
      url: "https://example.com/v1.2.3/vihpluh-windows-x64-setup.exe",
      megabytes: 40,
      sha256: "a".repeat(64),
    });
    expect(SAMPLE.installer.sha256).toHaveLength(64);
  });

  it("tells Scoop which zip to take and which folder is in it", () => {
    const { portable, ...rest } = readRelease(answer(`sha256:${"b".repeat(64)}`));
    const made = scoopManifest({ portable, ...rest });
    expect(made.architecture["64bit"]).toEqual({ url: portable.url, hash: "b".repeat(64) });
    // scripts/package-portable.ps1 names the folder.
    const script = readFileSync("scripts/package-portable.ps1", "utf8");
    const folder = /^\$Name = "(.*)"/m.exec(script)?.[1];
    expect(made.extract_dir).toBe(folder?.replace("$Version", "1.2.3"));
  });

  it("stops the build when a file or its checksum is missing", () => {
    expect(() => readRelease(answer(null))).toThrow("v1.2.3 has no vihpluh-windows-x64-setup.exe");
    expect(() => readRelease({ ...answer(null), assets: [] })).toThrow();
  });
});
