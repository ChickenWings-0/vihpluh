/** What the page says about the download, taken from the latest release when the site is built. */

export interface Download {
  url: string;
  /** In whole megabytes, as Windows shows it. */
  megabytes: number;
  sha256: string;
}

export interface Release {
  version: string;
  notes: string;
  installer: Download;
  portable: Download;
}

/** The part of GitHub's answer that is used. */
interface Answer {
  tag_name: string;
  html_url: string;
  assets: { name: string; size: number; digest: string | null; browser_download_url: string }[];
}

/** Names without a version: releases before 0.2.0 do not have them. */
const INSTALLER = "vihpluh-windows-x64-setup.exe";
const PORTABLE = "vihpluh-windows-x64-portable.zip";

export function readRelease(answer: Answer): Release {
  const download = (name: string): Download => {
    const asset = answer.assets.find((a) => a.name === name);
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
    if (!asset || !sha256) throw new Error(`${answer.tag_name} has no ${name} with a checksum`);
    return {
      url: asset.browser_download_url,
      megabytes: Math.round(asset.size / 1024 ** 2),
      sha256,
    };
  };
  return {
    version: answer.tag_name.replace(/^v/, ""),
    notes: answer.html_url,
    installer: download(INSTALLER),
    portable: download(PORTABLE),
  };
}

/**
 * What Scoop needs to install the portable zip. It asks this address again for every update, so
 * the file always has to describe the newest release.
 */
export const scoopManifest = ({ version, portable }: Release) => ({
  version,
  description: "A video player that plays almost anything and stays out of your way.",
  homepage: "https://chickenwings-0.github.io/vihpluh/",
  license: "GPL-3.0-or-later",
  architecture: { "64bit": { url: portable.url, hash: portable.sha256 } },
  extract_dir: `vihpluh-${version}-windows-x64-portable`,
  bin: "vihpluh.exe",
  shortcuts: [["vihpluh.exe", "vihpluh"]],
  persist: "data",
});

export async function latestRelease(): Promise<Release> {
  const token = process.env.GITHUB_TOKEN;
  const answer = await fetch(
    "https://api.github.com/repos/ChickenWings-0/vihpluh/releases/latest",
    { headers: token ? { authorization: `Bearer ${token}` } : {} },
  );
  if (!answer.ok) throw new Error(`GitHub did not name the latest release (${answer.status})`);
  return readRelease(await answer.json());
}

/** Stands in while the page is worked on, so that needs neither GitHub nor a release. */
export const SAMPLE = readRelease({
  tag_name: "v0.0.0",
  html_url: "https://github.com/ChickenWings-0/vihpluh/releases",
  assets: [INSTALLER, PORTABLE].map((name) => ({
    name,
    size: 40 * 1024 ** 2,
    digest: `sha256:${"0123456789abcdef".repeat(4)}`,
    browser_download_url: `https://github.com/ChickenWings-0/vihpluh/releases/latest/download/${name}`,
  })),
});
