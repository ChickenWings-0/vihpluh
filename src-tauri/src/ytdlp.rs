//! yt-dlp finds the video behind a web page link (YouTube and many other sites), and mpv plays
//! what it finds (ARCHITECTURE §8.3, D50). vihpluh uses the copy on PATH or one of its own: on
//! Windows it can download yt-dlp together with Deno, the engine that runs the scripts YouTube
//! wants solved. It does so only when asked, from the two projects' own GitHub releases, and
//! uses nothing whose checksum differs from the one GitHub publishes.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::config::store::ConfigStore;
use crate::error::{AppError, AppResult, ErrorCode};
use crate::platform;
use crate::player::headless;
use crate::updates::USER_AGENT;

const YTDLP: &str = "yt-dlp/yt-dlp";
const DENO: &str = "denoland/deno";

/// Which yt-dlp plays web page links.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum YtdlpSource {
    /// The copy vihpluh downloaded.
    Own,
    /// One found on PATH.
    System,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct YtdlpStatus {
    /// Null when there is no yt-dlp.
    pub source: Option<YtdlpSource>,
    pub version: Option<String>,
    /// A later release than vihpluh's own copy, once a check has seen one.
    pub newer: Option<String>,
    /// Whether vihpluh can download yt-dlp here; elsewhere the package manager has it.
    pub can_download: bool,
}

/// `ytdlp://progress`: how much of a download has arrived, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct YtdlpProgress {
    #[ts(type = "number")]
    pub done: u64,
    #[ts(type = "number")]
    pub total: u64,
}

/// `yt-dlp.json` in the data directory.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Record {
    /// The versions of vihpluh's own copies.
    ytdlp: Option<String>,
    deno: Option<String>,
    /// The latest yt-dlp a check has seen, and the last one the user was told about.
    latest: Option<String>,
    announced: Option<String>,
}

/// A release file, as GitHub describes it.
#[derive(Debug, Clone, PartialEq)]
struct Release {
    version: String,
    url: String,
    size: u64,
    sha256: String,
}

/// What to run for a web page link.
#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    pub path: PathBuf,
    /// vihpluh's own Deno. A yt-dlp from PATH finds its engine there too.
    pub deno: Option<PathBuf>,
}

pub struct YtDlp {
    config: Arc<ConfigStore>,
    /// Holds `yt-dlp/` and `deno/`.
    dir: PathBuf,
    record_path: PathBuf,
    record: Mutex<Record>,
    /// The folder yt-dlp keeps its own cache in, instead of one in the user's home.
    pub cache: PathBuf,
    scratch: PathBuf,
    /// Held while a download runs.
    busy: Mutex<()>,
    cancel: AtomicBool,
    /// What a yt-dlp from PATH answered to `--version`: asking takes it a second or two.
    asked: Mutex<Option<(PathBuf, Option<String>)>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl YtDlp {
    pub fn open(data: &Path, cache: &Path, config: Arc<ConfigStore>) -> Arc<Self> {
        let record_path = data.join("yt-dlp.json");
        // A missing or damaged file only means the versions are not known.
        let record = std::fs::read(&record_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Arc::new(Self {
            config,
            dir: data.join("helpers"),
            record_path,
            record: Mutex::new(record),
            cache: cache.join("yt-dlp"),
            scratch: cache.join("helper-release.json"),
            busy: Mutex::new(()),
            cancel: AtomicBool::new(false),
            asked: Mutex::new(None),
        })
    }

    fn own(&self, name: &str) -> PathBuf {
        self.dir.join(name).join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
    }

    /// The yt-dlp to use now: vihpluh's own, or one on PATH, including one installed since
    /// vihpluh started. Only looks at the disk, but at many folders: not for the main thread.
    pub fn find(&self) -> Option<Program> {
        let own = self.own("yt-dlp");
        if own.is_file() {
            platform::contain_deno(&self.cache.join("deno"));
            return Some(Program {
                path: own,
                deno: Some(self.own("deno")).filter(|p| p.is_file()),
            });
        }
        let path = on_path("yt-dlp").or_else(|| {
            platform::refresh_path();
            on_path("yt-dlp")
        })?;
        Some(Program { path, deno: None })
    }

    pub fn status(&self) -> YtdlpStatus {
        let record = lock(&self.record).clone();
        let program = self.find();
        let own = program.as_ref().is_some_and(|p| p.path == self.own("yt-dlp"));
        let version = match &program {
            Some(_) if own => record.ytdlp.clone(),
            Some(program) => self.ask_version(&program.path),
            None => None,
        };
        YtdlpStatus {
            source: program.map(|_| if own { YtdlpSource::Own } else { YtdlpSource::System }),
            newer: self.newer(&record),
            version,
            can_download: platform::helper_archives().is_some(),
        }
    }

    fn newer(&self, record: &Record) -> Option<String> {
        let (latest, have) = (record.latest.as_ref()?, record.ytdlp.as_ref()?);
        let newer = numbers(latest)? > numbers(have)? && self.own("yt-dlp").is_file();
        newer.then(|| latest.clone())
    }

    fn ask_version(&self, path: &Path) -> Option<String> {
        let mut asked = lock(&self.asked);
        if let Some((of, version)) = asked.as_ref().filter(|(of, _)| of == path) {
            tracing::trace!(program = %of.display(), "version already known");
            return version.clone();
        }
        let version = platform::hidden_command(path)
            .args(["--ignore-config", "--version"])
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|text| text.trim().to_string())
            .filter(|text| numbers(text).is_some());
        *asked = Some((path.to_path_buf(), version.clone()));
        version
    }

    /// Downloads yt-dlp and Deno, or only what is newer than vihpluh's own copies. Waits for
    /// the network, so never call it on the main thread. `None` means it was cancelled.
    pub fn install(
        &self,
        progress: &mut dyn FnMut(YtdlpProgress),
    ) -> AppResult<Option<YtdlpStatus>> {
        let archives = platform::helper_archives()
            .ok_or_else(|| AppError::unsupported("Install yt-dlp with your package manager."))?;
        let Ok(_busy) = self.busy.try_lock() else {
            return Err(AppError::new(ErrorCode::Busy, "yt-dlp is already being downloaded."));
        };
        self.cancel.store(false, Ordering::SeqCst);
        let result = self.install_latest(archives, progress);
        if self.cancel.load(Ordering::SeqCst) {
            tracing::info!("the yt-dlp download was cancelled");
            return Ok(None);
        }
        result?;
        Ok(Some(self.status()))
    }

    fn install_latest(
        &self,
        archives: platform::HelperArchives,
        progress: &mut dyn FnMut(YtdlpProgress),
    ) -> AppResult<()> {
        let ytdlp = self.latest(YTDLP, archives.ytdlp)?;
        let deno = self.latest(DENO, archives.deno)?;
        let have = lock(&self.record).clone();
        self.update(|record| record.latest = Some(ytdlp.version.clone()));
        // yt-dlp last: once its file is there, page links work.
        let wanted: Vec<(&str, &Release)> =
            [("deno", &deno, &have.deno), ("yt-dlp", &ytdlp, &have.ytdlp)]
                .into_iter()
                .filter(|(name, release, have)| {
                    have.as_ref() != Some(&release.version) || !self.own(name).is_file()
                })
                .map(|(name, release, _)| (name, release))
                .collect();
        let total = wanted.iter().map(|(_, release)| release.size).sum();
        let mut before = 0;
        for (name, release) in wanted {
            self.install_one(name, release, &mut |arrived| {
                progress(YtdlpProgress { done: before + arrived.min(release.size), total });
            })?;
            before += release.size;
            self.update(|record| {
                let version = Some(release.version.clone());
                if name == "deno" { record.deno = version } else { record.ytdlp = version }
            });
            tracing::info!(name, version = %release.version, "helper installed");
        }
        Ok(())
    }

    /// Downloads, checks, and unpacks one program beside its place, then puts it there.
    fn install_one(
        &self,
        name: &str,
        release: &Release,
        arrived: &mut dyn FnMut(u64),
    ) -> AppResult<()> {
        let folder = self.dir.join(name);
        let new = self.dir.join(format!("{name}.new"));
        let archive = self.dir.join(format!("{name}.zip"));
        let _ = std::fs::remove_dir_all(&new);
        let done = || -> AppResult<()> {
            let network = self.config.get().network.clone();
            headless::download(&release.url, &archive, &network, Some(USER_AGENT), &mut |bytes| {
                arrived(bytes);
                bytes <= release.size && !self.cancel.load(Ordering::SeqCst)
            })
            .map_err(|err| {
                AppError::new(err.code, "The download stopped before it was complete. Try again.")
                    .with_detail(err.message)
            })?;
            verify(&archive, release)?;
            std::fs::create_dir_all(&new)?;
            platform::unzip(&archive, &new)?;
            swap(&new, &folder).map_err(|err| {
                AppError::new(ErrorCode::Io, "yt-dlp is in use. Try again in a moment.")
                    .with_detail(err.to_string())
            })
        }();
        let _ = std::fs::remove_file(&archive);
        let _ = std::fs::remove_dir_all(&new);
        done
    }

    /// Ends a running download.
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    /// Deletes vihpluh's own copies. One on PATH is used again after this.
    pub fn remove(&self) -> AppResult<()> {
        let Ok(_busy) = self.busy.try_lock() else {
            return Err(AppError::new(ErrorCode::Busy, "yt-dlp is being downloaded."));
        };
        if self.dir.exists() {
            std::fs::remove_dir_all(&self.dir)?;
        }
        self.update(|record| *record = Record::default());
        Ok(())
    }

    /// Asks GitHub which yt-dlp is the latest. Does nothing without a copy of vihpluh's own:
    /// one on PATH is looked after by whatever installed it.
    pub fn check(&self) -> AppResult<()> {
        let Some(archives) = platform::helper_archives() else { return Ok(()) };
        if !self.own("yt-dlp").is_file() {
            return Ok(());
        }
        let latest = self.latest(YTDLP, archives.ytdlp)?;
        self.update(|record| record.latest = Some(latest.version));
        Ok(())
    }

    /// A newer yt-dlp the user has not been told about.
    pub fn unannounced(&self) -> Option<String> {
        let record = lock(&self.record).clone();
        self.newer(&record).filter(|newer| record.announced.as_ref() != Some(newer))
    }

    pub fn mark_announced(&self) {
        self.update(|record| record.announced = record.latest.clone());
    }

    fn latest(&self, repo: &str, asset: &str) -> AppResult<Release> {
        let url = format!("https://api.github.com/repos/{repo}/releases/latest");
        let network = self.config.get().network.clone();
        let answer = headless::fetch_bytes(&url, &self.scratch, &network, Some(USER_AGENT))
            .map_err(|err| {
                AppError::new(err.code, "Couldn't reach GitHub to download yt-dlp.")
                    .with_detail(err.message)
            })?;
        describe(&answer, repo, asset).ok_or_else(|| {
            AppError::internal(
                "GitHub's answer named no file with a checksum, so nothing was downloaded.",
            )
        })
    }

    fn update(&self, change: impl FnOnce(&mut Record)) {
        let record = {
            let mut guard = lock(&self.record);
            change(&mut guard);
            guard.clone()
        };
        let saved = serde_json::to_vec_pretty(&record)
            .map_err(std::io::Error::other)
            .and_then(|bytes| crate::media::thumbs::write_atomic(&self.record_path, &bytes));
        if let Err(err) = saved {
            tracing::warn!("could not save what is known about yt-dlp: {err}");
        }
    }
}

fn on_path(name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(&file))
        .find(|path| path.is_file())
}

/// A version as numbers (`2026.12.12`, `v2.9.10`), for comparing. Nothing else counts as one.
fn numbers(version: &str) -> Option<Vec<u64>> {
    version.strip_prefix('v').unwrap_or(version).split('.').map(|part| part.parse().ok()).collect()
}

/// Finds `asset` in GitHub's description of a release. The address is built here from the
/// version, so nothing else the answer says decides where the file comes from.
fn describe(answer: &[u8], repo: &str, asset: &str) -> Option<Release> {
    #[derive(Deserialize)]
    struct Answer {
        tag_name: String,
        assets: Vec<Asset>,
    }
    #[derive(Deserialize)]
    struct Asset {
        name: String,
        size: u64,
        digest: Option<String>,
    }
    let answer: Answer = serde_json::from_slice(answer).ok()?;
    let tag = answer.tag_name;
    numbers(&tag)?;
    let file = answer.assets.into_iter().find(|a| a.name == asset)?;
    let sha256 = file.digest?.strip_prefix("sha256:")?.to_ascii_lowercase();
    (sha256.len() == 64).then(|| Release {
        version: tag.trim_start_matches('v').to_string(),
        url: format!("https://github.com/{repo}/releases/download/{tag}/{asset}"),
        size: file.size,
        sha256,
    })
}

fn verify(file: &Path, release: &Release) -> AppResult<()> {
    let found = (std::fs::metadata(file)?.len(), sha256(file)?);
    if found == (release.size, release.sha256.clone()) {
        return Ok(());
    }
    let text = "The download arrived damaged and was thrown away. Try again.";
    Err(AppError::new(ErrorCode::Io, text).with_detail(format!(
        "{} bytes, sha256 {}; expected {} bytes, {}",
        found.0, found.1, release.size, release.sha256
    )))
}

fn sha256(file: &Path) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    let mut file = std::fs::File::open(file)?;
    let mut buffer = vec![0u8; 1 << 16];
    loop {
        match file.read(&mut buffer)? {
            0 => break,
            read => hash.update(&buffer[..read]),
        }
    }
    Ok(hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Puts the folder `new` in the place of `folder`, or leaves everything as it was.
fn swap(new: &Path, folder: &Path) -> std::io::Result<()> {
    let old = folder.with_extension("old");
    let _ = std::fs::remove_dir_all(&old);
    if folder.exists() {
        rename_patiently(folder, &old)?;
    }
    if let Err(err) = rename_patiently(new, folder) {
        let _ = std::fs::rename(&old, folder);
        return Err(err);
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

/// Virus scanners hold on to files that were just written, and Windows will not rename a
/// folder while they do.
fn rename_patiently(from: &Path, to: &Path) -> std::io::Result<()> {
    for _ in 0..20 {
        match std::fs::rename(from, to) {
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                std::thread::sleep(Duration::from_millis(250));
            }
            other => return other,
        }
    }
    std::fs::rename(from, to)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        dir: PathBuf,
        config: Arc<ConfigStore>,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("vihpluh-ytdlp-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let (config, _) = ConfigStore::open(dir.join("config.toml"));
            Self { dir, config }
        }

        fn open(&self) -> Arc<YtDlp> {
            YtDlp::open(&self.dir, &self.dir, self.config.clone())
        }

        /// A copy of vihpluh's own, as far as the disk shows.
        fn own(&self, record: &str) -> Arc<YtDlp> {
            std::fs::write(self.dir.join("yt-dlp.json"), record).unwrap();
            let ytdlp = self.open();
            for name in ["yt-dlp", "deno"] {
                let file = ytdlp.own(name);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, name).unwrap();
            }
            ytdlp
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    const SHA: &str = "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6";

    fn answer(tag: &str, digest: &str) -> Vec<u8> {
        format!(
            r#"{{"tag_name":"{tag}","html_url":"https://example.com/x","assets":[
                {{"name":"yt-dlp.exe","size":1,"digest":"sha256:{SHA}"}},
                {{"name":"yt-dlp_win.zip","size":23971608,"digest":{digest},
                  "browser_download_url":"https://example.com/other.zip"}}]}}"#
        )
        .into_bytes()
    }

    #[test]
    fn a_release_file_is_found_with_its_checksum() {
        let digest = format!("\"sha256:{SHA}\"");
        let release = describe(&answer("2026.12.12", &digest), YTDLP, "yt-dlp_win.zip").unwrap();
        assert_eq!(
            release,
            Release {
                version: "2026.12.12".into(),
                url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_win.zip"
                    .into(),
                size: 23_971_608,
                sha256: SHA.into(),
            },
            "not the address the answer gives"
        );
        let deno = describe(&answer("v2.9.10", &digest), DENO, "yt-dlp_win.zip").unwrap();
        assert_eq!(deno.version, "2.9.10");
        assert!(deno.url.contains("/v2.9.10/"), "{}", deno.url);
    }

    #[test]
    fn an_answer_without_a_checksum_or_a_plain_version_is_refused() {
        let digest = format!("\"sha256:{SHA}\"");
        let refused = |tag: &str, digest: &str, asset: &str| {
            assert_eq!(describe(&answer(tag, digest), YTDLP, asset), None, "{tag} {digest}");
        };
        refused("2026.12.12", "null", "yt-dlp_win.zip");
        refused("2026.12.12", "\"sha256:abc\"", "yt-dlp_win.zip");
        refused("2026.12.12", "\"md5:0123\"", "yt-dlp_win.zip");
        refused("2026.12.12", &digest, "missing.zip");
        for tag in ["", "../../evil/repo", "2026.12.12/../x", "nightly", "v"] {
            refused(tag, &digest, "yt-dlp_win.zip");
        }
        assert_eq!(describe(b"<html>", YTDLP, "yt-dlp_win.zip"), None);
    }

    #[test]
    fn a_damaged_download_is_noticed() {
        let fixture = Fixture::new("verify");
        let file = fixture.dir.join("file.zip");
        std::fs::write(&file, "abc").unwrap();
        let release = |sha256: &str| Release {
            version: "1".into(),
            url: String::new(),
            size: 3,
            sha256: sha256.into(),
        };
        // The well-known SHA-256 of "abc".
        let right = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        verify(&file, &release(right)).unwrap();
        let err = verify(&file, &release(SHA)).unwrap_err();
        assert!(err.message.contains("damaged"), "{}", err.message);
        assert!(verify(&file, &Release { size: 4, ..release(right) }).is_err());
    }

    /// The whole way from an address to the folder, with a local archive as the address.
    #[test]
    fn only_the_right_download_is_unpacked() {
        if platform::helper_archives().is_none() {
            return;
        }
        let fixture = Fixture::new("install");
        let ytdlp = fixture.open();
        let release = |text: &str| {
            let (payload, zip) = (fixture.dir.join("payload"), fixture.dir.join("payload.zip"));
            std::fs::create_dir_all(&payload).unwrap();
            std::fs::write(payload.join("yt-dlp.exe"), text).unwrap();
            let tar = platform::hidden_command(Path::new("C:/Windows/System32/tar.exe"))
                .args(["-a", "-cf"])
                .arg(&zip)
                .arg("-C")
                .args([&payload, Path::new(".")])
                .status();
            assert!(tar.unwrap().success());
            Release {
                version: "1".into(),
                url: zip.display().to_string(),
                size: std::fs::metadata(&zip).unwrap().len(),
                sha256: sha256(&zip).unwrap(),
            }
        };
        let install = |release: &Release| ytdlp.install_one("yt-dlp", release, &mut |_| {});
        let state = || {
            let mut names: Vec<_> = std::fs::read_dir(fixture.dir.join("helpers"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            (std::fs::read_to_string(ytdlp.own("yt-dlp")).unwrap(), names)
        };
        let only = |text: &str| (text.to_string(), vec!["yt-dlp".to_string()]);

        install(&release("one")).unwrap();
        assert_eq!(state(), only("one"));
        let err = install(&Release { sha256: SHA.into(), ..release("two") }).unwrap_err();
        assert!(err.message.contains("damaged"), "{}", err.message);
        assert_eq!(state(), only("one"), "the copy in use stays, and nothing is left over");
        assert!(install(&Release { size: 1, ..release("two") }).is_err());
        assert_eq!(state(), only("one"));
        ytdlp.cancel();
        assert!(install(&release("two")).is_err());
        assert_eq!(state(), only("one"));
        ytdlp.cancel.store(false, Ordering::SeqCst);
        install(&release("two")).unwrap();
        assert_eq!(state(), only("two"));
    }

    #[test]
    fn a_new_version_takes_the_place_of_the_old() {
        let fixture = Fixture::new("swap");
        let (new, folder) = (fixture.dir.join("tool.new"), fixture.dir.join("tool"));
        for text in ["one", "two"] {
            std::fs::create_dir_all(&new).unwrap();
            std::fs::write(new.join("file"), text).unwrap();
            swap(&new, &folder).unwrap();
            assert_eq!(std::fs::read_to_string(folder.join("file")).unwrap(), text);
        }
        assert!(!new.exists() && !fixture.dir.join("tool.old").exists());
        // Nothing to put there: what is in place stays.
        assert!(swap(&new, &folder).is_err());
        assert_eq!(std::fs::read_to_string(folder.join("file")).unwrap(), "two");
    }

    #[test]
    fn versions_compare_as_numbers() {
        assert!(numbers("2026.12.9") < numbers("2026.12.12"), "not as text");
        assert!(numbers("2026.12.12") < numbers("2026.12.12.1"));
        assert_eq!(numbers("v2.9.10"), Some(vec![2, 9, 10]));
        for nonsense in ["", "v", "2026.12.", "1.x", "1 2", "-1"] {
            assert_eq!(numbers(nonsense), None, "{nonsense:?}");
        }
    }

    #[test]
    fn the_own_copy_is_used_first_and_newer_ones_are_announced_once() {
        let fixture = Fixture::new("own");
        let ytdlp = fixture.own(r#"{"ytdlp":"2026.12.12","deno":"2.9.10","latest":"2027.1.5"}"#);
        let program = ytdlp.find().unwrap();
        assert_eq!(program.path, ytdlp.own("yt-dlp"));
        assert_eq!(program.deno, Some(ytdlp.own("deno")));
        let status = ytdlp.status();
        assert_eq!(status.source, Some(YtdlpSource::Own));
        assert_eq!(status.version.as_deref(), Some("2026.12.12"));
        assert_eq!(status.newer.as_deref(), Some("2027.1.5"));

        assert_eq!(ytdlp.unannounced().as_deref(), Some("2027.1.5"));
        ytdlp.mark_announced();
        assert_eq!(ytdlp.unannounced(), None);
        assert_eq!(fixture.open().unannounced(), None, "nor after a restart");

        ytdlp.remove().unwrap();
        assert_ne!(ytdlp.status().source, Some(YtdlpSource::Own));
        assert_eq!(ytdlp.status().newer, None);
    }

    #[test]
    fn the_latest_version_is_no_news() {
        let fixture = Fixture::new("latest");
        let ytdlp = fixture.own(r#"{"ytdlp":"2026.12.12","latest":"2026.12.12"}"#);
        assert_eq!(ytdlp.status().newer, None);
        assert_eq!(ytdlp.unannounced(), None);
    }

    #[test]
    fn a_download_that_is_running_is_not_started_twice() {
        let fixture = Fixture::new("busy");
        let ytdlp = fixture.open();
        let _busy = lock(&ytdlp.busy);
        if platform::helper_archives().is_some() {
            assert_eq!(ytdlp.install(&mut |_| {}).unwrap_err().code, ErrorCode::Busy);
        }
        assert_eq!(ytdlp.remove().unwrap_err().code, ErrorCode::Busy);
    }
}
