// Prints the text of a release: what the changelog says about this version, followed by
// .github/release-notes.md. Stops when the version numbers in the repository disagree.
//
//   node scripts/release-notes.mjs [tag]
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const { version } = JSON.parse(read("package.json"));
const others = {
  "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  "src-tauri/Cargo.toml": /^version = "(.+)"$/m.exec(read("src-tauri/Cargo.toml"))?.[1],
  "The tag": process.argv[2]?.replace(/^v/, "") ?? version,
};
for (const [where, found] of Object.entries(others)) {
  if (found !== version) stop(`${where} says ${found}, package.json says ${version}.`);
}

const section = read("CHANGELOG.md")
  .split(/^## /m)
  .find((part) => part.startsWith(`[${version}]`));
if (!section) stop(`CHANGELOG.md has no section for ${version}.`);
const news = section
  .split("\n")
  .slice(1)
  .filter((line) => !/^\[.+\]: https?:/.test(line)) // the link list at the end of the file
  .join("\n")
  .trim();

// GitHub shows every line break in a release text, so each paragraph goes on one line.
const text = `${news}\n\n${read(".github/release-notes.md")}`;
process.stdout.write(text.replace(/([^\n|])\n(?!\n|[-*] |[|#>])[ ]*/g, "$1 "));
