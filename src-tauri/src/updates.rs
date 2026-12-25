//! The update check (ARCHITECTURE §13, D48): asks GitHub which release of vihpluh is the
//! latest. It runs when the user asks for it, and once a day while `general.check_updates` is
//! on (it is off by default). All it learns is a version number: nothing is downloaded or
//! installed, and a notice only leads to the download page. The daily check looks after
//! vihpluh's own copy of yt-dlp as well (D50).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::config::store::ConfigStore;
use crate::error::{AppError, AppResult};
use crate::library::db::unix_now;
use crate::player::headless;
use crate::ytdlp::YtDlp;

const LATEST_RELEASE: &str = "https://api.github.com/repos/ChickenWings-0/vihpluh/releases/latest";
/// Where a notice leads. Written here rather than taken from the answer, so that nothing a
/// server sends is ever opened.
pub const DOWNLOAD_PAGE: &str = "https://github.com/ChickenWings-0/vihpluh/releases/latest";
/// GitHub wants API clients to name themselves; the name is all this one says.
pub const USER_AGENT: &str = "vihpluh";

const DAY_S: i64 = 24 * 60 * 60;
/// How long the daily check leaves a failure alone.
const RETRY_S: i64 = 60 * 60;
/// The daily check first looks at the clock well after startup, then once a minute…
const FIRST_LOOK: Duration = Duration::from_secs(15);
const LOOK_EVERY: Duration = Duration::from_secs(60);
/// …and more often while a notice waits for a quiet moment.
const LOOK_FOR_QUIET: Duration = Duration::from_secs(2);

/// What the last check said.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateStatus {
    /// The version that is running.
    pub current: String,
    /// The latest release; null before the first check.
    pub latest: Option<String>,
    /// Whether `latest` is newer than `current`.
    pub available: bool,
    /// Unix seconds; null before the first check.
    #[ts(type = "number | null")]
    pub checked_at: Option<i64>,
}

/// What the daily check has to tell, once for each version.
#[derive(Debug, Clone, PartialEq)]
pub enum News {
    Vihpluh(String),
    Ytdlp(String),
}

/// `updates.json` in the data directory.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Record {
    checked_at: Option<i64>,
    latest: Option<String>,
    /// The version the user was last told about: each one is announced once.
    announced: Option<String>,
}

pub struct UpdateChecker {
    config: Arc<ConfigStore>,
    ytdlp: Arc<YtDlp>,
    path: PathBuf,
    scratch: PathBuf,
    record: Mutex<Record>,
    /// Held for the length of a request: a manual check may meet the daily one.
    asking: Mutex<()>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl UpdateChecker {
    pub fn open(
        data: &Path,
        cache: &Path,
        config: Arc<ConfigStore>,
        ytdlp: Arc<YtDlp>,
    ) -> Arc<Self> {
        let path = data.join("updates.json");
        // A missing or damaged file only means the next check is due.
        let record = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Arc::new(Self {
            config,
            ytdlp,
            path,
            scratch: cache.join("latest-release.json"),
            record: Mutex::new(record),
            asking: Mutex::new(()),
        })
    }

    pub fn status(&self) -> UpdateStatus {
        let current = env!("CARGO_PKG_VERSION");
        let record = lock(&self.record).clone();
        UpdateStatus {
            current: current.to_string(),
            available: record.latest.as_deref().is_some_and(|latest| is_newer(latest, current)),
            latest: record.latest,
            checked_at: record.checked_at,
        }
    }

    /// Asks GitHub now. Waits for the network, so never call it on the main thread.
    pub fn check(&self) -> AppResult<UpdateStatus> {
        let _asking = lock(&self.asking);
        let network = self.config.get().network.clone();
        let answer =
            headless::fetch_bytes(LATEST_RELEASE, &self.scratch, &network, Some(USER_AGENT))
                .map_err(|err| {
                    AppError::new(err.code, "Couldn't reach GitHub to check for updates.")
                        .with_detail(err.message)
                })?;
        let latest = release_version(&answer).ok_or_else(|| {
            AppError::internal("GitHub's answer named no version, so nothing could be compared.")
        })?;
        tracing::debug!(%latest, "update check");
        self.update(|record| {
            record.checked_at = Some(unix_now());
            record.latest = Some(latest);
        });
        Ok(self.status())
    }

    /// The user knows about the latest version: the daily check need not mention it again.
    pub fn mark_announced(&self) {
        self.update(|record| record.announced = record.latest.clone());
    }

    /// Runs the daily check on a thread of its own. `quiet` says whether this is a moment for
    /// a notice, and `announce` shows one for what it is given.
    pub fn start(
        self: &Arc<Self>,
        quiet: impl Fn() -> bool + Send + 'static,
        announce: impl Fn(&News) + Send + 'static,
    ) {
        let updates = self.clone();
        let spawned = std::thread::Builder::new().name("update-check".into()).spawn(move || {
            std::thread::sleep(FIRST_LOOK);
            let mut not_before = 0;
            loop {
                std::thread::sleep(updates.look(&mut not_before, &quiet, &announce));
            }
        });
        if let Err(err) = spawned {
            tracing::warn!("the daily update check could not start: {err}");
        }
    }

    /// One look at the clock; returns how long to wait for the next.
    fn look(
        &self,
        not_before: &mut i64,
        quiet: &impl Fn() -> bool,
        announce: &impl Fn(&News),
    ) -> Duration {
        if !self.config.get().general.check_updates {
            return LOOK_EVERY;
        }
        let now = unix_now();
        if now >= *not_before && is_due(lock(&self.record).checked_at, now) {
            if let Err(err) = self.check().and_then(|_| self.ytdlp.check()) {
                tracing::info!("the daily update check failed: {err}");
                *not_before = now + RETRY_S;
            }
        }
        let vihpluh = self.unannounced().map(News::Vihpluh);
        match vihpluh.or_else(|| self.ytdlp.unannounced().map(News::Ytdlp)) {
            Some(news) if quiet() => {
                announce(&news);
                match news {
                    News::Vihpluh(_) => self.mark_announced(),
                    News::Ytdlp(_) => self.ytdlp.mark_announced(),
                }
                LOOK_EVERY
            }
            Some(_) => LOOK_FOR_QUIET,
            None => LOOK_EVERY,
        }
    }

    /// A newer version the user has not been told about.
    fn unannounced(&self) -> Option<String> {
        let UpdateStatus { latest, available, .. } = self.status();
        let announced = lock(&self.record).announced.clone();
        latest.filter(|latest| available && Some(latest) != announced.as_ref())
    }

    fn update(&self, change: impl FnOnce(&mut Record)) {
        let record = {
            let mut guard = lock(&self.record);
            change(&mut guard);
            guard.clone()
        };
        let saved = serde_json::to_vec_pretty(&record)
            .map_err(std::io::Error::other)
            .and_then(|bytes| crate::media::thumbs::write_atomic(&self.path, &bytes));
        if let Err(err) = saved {
            tracing::warn!("could not save the result of the update check: {err}");
        }
    }
}

/// Once a day. A time in the future means the clock was changed, and counts as due.
fn is_due(checked_at: Option<i64>, now: i64) -> bool {
    checked_at.is_none_or(|at| at > now || now - at >= DAY_S)
}

/// `major.minor.patch`, with an optional leading `v`; anything after `-` or `+` is ignored.
fn parse_version(text: &str) -> Option<[u64; 3]> {
    let core = text.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let numbers: Vec<u64> = core.split('.').map(str::parse).collect::<Result<_, _>>().ok()?;
    numbers.try_into().ok()
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

/// The version in GitHub's description of a release. Rebuilt from its numbers, so no other
/// text from the answer reaches the screen.
fn release_version(answer: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Release {
        tag_name: String,
    }
    let release: Release = serde_json::from_slice(answer).ok()?;
    let [major, minor, patch] = parse_version(&release.tag_name)?;
    Some(format!("{major}.{minor}.{patch}"))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    struct Fixture {
        dir: PathBuf,
        config: Arc<ConfigStore>,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("vihpluh-updates-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let (config, _) = ConfigStore::open(dir.join("config.toml"));
            Self { dir, config }
        }

        fn open(&self) -> Arc<UpdateChecker> {
            let ytdlp = YtDlp::open(&self.dir, &self.dir, self.config.clone());
            UpdateChecker::open(&self.dir, &self.dir, self.config.clone(), ytdlp)
        }

        /// A record whose check is fresh, so a look never reaches for the network.
        fn write(&self, latest: &str, announced: Option<&str>) {
            let record = Record {
                checked_at: Some(unix_now()),
                latest: Some(latest.into()),
                announced: announced.map(Into::into),
            };
            std::fs::write(self.dir.join("updates.json"), serde_json::to_vec(&record).unwrap())
                .unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn versions_compare_as_numbers() {
        assert!(is_newer("0.10.0", "0.9.9"), "not as text");
        assert!(is_newer("v1.0.0", "0.9.9"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.2.0"), "a build ahead of the release");
        assert!(!is_newer("0.2.0-beta.1", "0.2.0"));
        for nonsense in ["", "v", "1.2", "1.2.3.4", "one.two.three", "1.-2.3"] {
            assert!(!is_newer(nonsense, "0.1.0"), "{nonsense:?}");
        }
    }

    #[test]
    fn a_release_gives_its_version_and_nothing_else() {
        let answer = br#"{"html_url":"https://example.com/x","tag_name":"v0.2.0","draft":false,
            "assets":[{"name":"setup.exe"}],"body":"notes"}"#;
        assert_eq!(release_version(answer).as_deref(), Some("0.2.0"));
        assert_eq!(release_version(br#"{"tag_name":"v0.3.1 <b>now</b>"}"#), None);
        assert_eq!(release_version(br#"{"message":"API rate limit exceeded"}"#), None);
        assert_eq!(release_version(b"<html>"), None);
    }

    #[test]
    fn a_check_is_due_once_a_day() {
        let now = 1_800_000_000;
        assert!(is_due(None, now), "never checked");
        assert!(!is_due(Some(now - DAY_S + 1), now));
        assert!(is_due(Some(now - DAY_S), now));
        assert!(is_due(Some(now + 60), now), "the clock went back");
    }

    #[test]
    fn the_daily_check_does_nothing_while_the_setting_is_off() {
        let fixture = Fixture::new("off");
        assert!(!fixture.config.get().general.check_updates, "off by default");
        // Never checked and so due: with the setting on, this look would go to the network.
        let updates = fixture.open();
        let look = updates.look(&mut 0, &|| true, &|news| panic!("announced {news:?}"));
        assert_eq!(look, LOOK_EVERY);
        assert_eq!(updates.status().checked_at, None);
    }

    #[test]
    fn a_new_version_is_announced_once_in_a_quiet_moment() {
        let fixture = Fixture::new("announce");
        fixture.config.set("general.check_updates", &serde_json::json!(true)).unwrap();
        fixture.write("999.0.0", None);
        let updates = fixture.open();
        assert!(updates.status().available);

        let told = RefCell::new(Vec::new());
        let tell = |news: &News| match news {
            News::Vihpluh(version) => told.borrow_mut().push(version.clone()),
            News::Ytdlp(version) => panic!("there is no yt-dlp here, let alone {version}"),
        };
        assert_eq!(updates.look(&mut 0, &|| false, &tell), LOOK_FOR_QUIET, "a film is playing");
        assert!(told.borrow().is_empty());
        assert_eq!(updates.look(&mut 0, &|| true, &tell), LOOK_EVERY);
        assert_eq!(updates.look(&mut 0, &|| true, &tell), LOOK_EVERY);
        // Nor after a restart.
        assert_eq!(fixture.open().look(&mut 0, &|| true, &tell), LOOK_EVERY);
        assert_eq!(*told.borrow(), ["999.0.0"]);

        // A later release is news again.
        fixture.write("999.1.0", Some("999.0.0"));
        fixture.open().look(&mut 0, &|| true, &tell);
        assert_eq!(*told.borrow(), ["999.0.0", "999.1.0"]);
    }

    #[test]
    fn the_running_version_is_no_news_and_a_damaged_record_is_ignored() {
        let fixture = Fixture::new("record");
        fixture.write(env!("CARGO_PKG_VERSION"), None);
        let status = fixture.open().status();
        assert!(!status.available);
        assert!(status.checked_at.is_some());
        std::fs::write(fixture.dir.join("updates.json"), "{ not json").unwrap();
        assert_eq!(fixture.open().status().checked_at, None);
    }
}
