import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { parse } from "smol-toml";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { latestRelease, SAMPLE, scoopManifest } from "./release.ts";
import { type Keymap, shortcutTables } from "./shortcuts.ts";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** The interface reaches the core through one file. The demo puts its own in that place. */
const demoTransport: Plugin = {
  name: "demo-transport",
  enforce: "pre",
  resolveId(id, from) {
    const ipc = path("../src/ipc/").replaceAll("\\", "/");
    const asked = id.replace(/^@\//, path("../src/")).replaceAll("\\", "/");
    const fromIpc = from?.replaceAll("\\", "/").startsWith(ipc);
    if (asked === `${ipc}transport` || (id === "./transport" && fromIpc)) {
      return path("./demo/transport.ts");
    }
  },
};

/** The app's shipped settings, keymaps and equalizer presets. */
const toml: Plugin = {
  name: "toml",
  transform(source, id) {
    if (!id.endsWith(".toml")) return;
    return { code: `export default ${JSON.stringify(parse(source))}`, moduleType: "js" };
  },
};

const shortcuts = (name: string) => {
  const file = path(`../src-tauri/resources/keymaps/${name}.toml`);
  return shortcutTables(parse(readFileSync(file, "utf8")).bind as Keymap);
};

/** Fills in the page's {{…}} and adds Scoop's file. Only a real build asks GitHub for the release. */
const page = (mode: string): Plugin => {
  let release = SAMPLE;
  return {
    name: "page",
    async buildStart() {
      if (mode === "production") release = await latestRelease();
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, { path: asked }) {
        if (asked !== "/index.html") return;
        const { version, notes, installer, portable } = release;
        const words: Record<string, string | number> = {
          version,
          notes,
          "installer.url": installer.url,
          "installer.megabytes": installer.megabytes,
          "installer.sha256": installer.sha256,
          "portable.url": portable.url,
          "portable.sha256": portable.sha256,
          "shortcuts.vihpluh": shortcuts("vihpluh"),
          "shortcuts.vlc": shortcuts("vlc"),
          "shortcuts.mpv": shortcuts("mpv"),
        };
        return html.replace(/\{\{([\w.]+)\}\}/g, (_, name) => {
          if (!(name in words)) throw new Error(`nothing to put in place of {{${name}}}`);
          return String(words[name]);
        });
      },
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "vihpluh.json",
        source: `${JSON.stringify(scoopManifest(release), null, 2)}\n`,
      });
    },
  };
};

export default defineConfig(({ mode }) => ({
  root: path("."),
  base: "./",
  plugins: [demoTransport, toml, page(mode), react(), tailwindcss()],
  resolve: { alias: { "@": path("../src") } },
  server: { port: 1430, strictPort: true, host: "127.0.0.1" },
  build: {
    target: "es2022",
    outDir: path("./dist"),
    emptyOutDir: true,
    rollupOptions: { input: [path("./index.html"), path("./demo/index.html")] },
  },
  test: { environment: "jsdom", include: ["**/*.test.ts"] },
}));
