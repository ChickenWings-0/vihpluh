//! Links (ARCHITECTURE §8.3). mpv plays a direct stream by itself and leaves a web page to
//! yt-dlp, through a script of its own. The script is started here when the first link needs
//! it, so starting vihpluh never pays for it. When a link fails, mpv only says "loading
//! failed" or "unrecognized file format"; the reason is in its log, and is put into words here.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use super::mpv::{Mpv, MpvResult};
use crate::ipc::dto::OsdAction;
use crate::ytdlp::Program;

/// What mpv says when it can make nothing of what it was given, such as a web page.
const UNREADABLE: &str = "unrecognized file format";

/// The script starts on a thread of its own. A link opened before it is ready still plays,
/// but only after mpv has fetched the page itself, which takes far longer than this.
const SCRIPT_START: Duration = Duration::from_millis(100);

/// How mpv's yt-dlp script was last set up.
#[derive(Debug, Clone, PartialEq)]
struct Setup {
    program: Program,
    proxy: String,
    cache: PathBuf,
}

#[derive(Default)]
pub(super) struct PageScript(Mutex<Option<Setup>>);

impl PageScript {
    /// Readies the script for the next link, or stops it when there is no `program`. Waits
    /// for mpv, so it belongs off the core thread.
    pub fn ready(&self, mpv: &Mpv, program: Option<Program>, proxy: &str, cache: &Path) {
        let wanted = program.map(|program| Setup {
            program,
            proxy: proxy.to_string(),
            cache: cache.to_path_buf(),
        });
        let mut current = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if *current == wanted {
            return;
        }
        if let Err(err) = apply(mpv, current.as_ref(), wanted.as_ref()) {
            tracing::warn!("mpv's yt-dlp script could not be set up: {err}");
        }
        *current = wanted;
        std::thread::sleep(SCRIPT_START);
    }
}

fn apply(mpv: &Mpv, old: Option<&Setup>, new: Option<&Setup>) -> MpvResult<()> {
    let Some(new) = new else { return mpv.set_bool("ytdl", false) };
    let list =
        |name: &str, change: &str, item: &str| mpv.command(&["change-list", name, change, item]);
    let raw = "ytdl-raw-options";
    let path = new.program.path.display();
    list("script-opts", "append", &format!("ytdl_hook-ytdl_path={path}"))?;
    list(raw, "append", &format!("cache-dir={}", new.cache.display()))?;
    // Each option here is one the user may have set for themselves in `[mpv.options]`, so it
    // is only taken away again if it was put there by an earlier link.
    let engine = |setup: &Setup| setup.program.deno.clone();
    match (old.and_then(engine), engine(new)) {
        (_, Some(deno)) => {
            list(raw, "append", &format!("js-runtimes=deno:{}", deno.display()))?;
        }
        (Some(_), None) => list(raw, "remove", "js-runtimes")?,
        (None, None) => {}
    }
    if !new.proxy.is_empty() {
        list(raw, "append", &format!("proxy={}", new.proxy))?;
    } else if old.is_some_and(|old| !old.proxy.is_empty()) {
        list(raw, "remove", "proxy")?;
    }
    mpv.set_bool("ytdl", true)
}

/// Whether web pages could be played when the link was opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Pages {
    /// yt-dlp was there, or the link is of a kind that never needs it.
    #[default]
    Ready,
    Missing {
        can_download: bool,
    },
    /// `network.use_ytdlp` is off.
    Off,
}

/// Whether yt-dlp can be of any use for this link.
pub(super) fn may_be_a_page(source: &str) -> bool {
    let scheme = source.split("://").next().unwrap_or_default();
    ["http", "https", "ytdl"].iter().any(|page| scheme.eq_ignore_ascii_case(page))
}

/// What the user can do about a link that failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Help {
    Get,
    Update,
}

impl Help {
    pub fn action(self) -> OsdAction {
        let label = match self {
            Self::Get => "Download yt-dlp",
            Self::Update => "Update yt-dlp",
        };
        OsdAction { label: label.into(), action_id: "app.get_ytdlp".into(), args: None }
    }
}

/// Why a link failed. The text follows "Can't play this link: ".
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Reason {
    pub text: String,
    pub help: Option<Help>,
}

impl Reason {
    fn new(text: impl Into<String>) -> Self {
        Self { text: text.into(), help: None }
    }
}

/// Puts a failure into words. `error` is mpv's, `log` what mpv and yt-dlp logged as errors
/// while the link was opening, oldest first, as `[source] text`.
pub(super) fn explain(error: &str, log: &[String], pages: Pages) -> Reason {
    // yt-dlp had the last word on a page.
    if let Some(said) = log.iter().find_map(|line| {
        line.strip_prefix("[ytdl_hook] ").and_then(|said| said.strip_prefix("ERROR: "))
    }) {
        return network_reason(said).map_or_else(|| ytdlp_reason(said), Reason::new);
    }
    let status = log.iter().rev().find_map(|line| http_status(line));
    // Some sites turn away everything that is not a browser, or yt-dlp.
    if error == UNREADABLE || status == Some(403) {
        match pages {
            Pages::Missing { can_download: true } => {
                return Reason {
                    text: "it isn't a direct video link. To find the video on a web page such as \
                           YouTube, vihpluh needs yt-dlp, a free helper program (about 70 MB)."
                        .into(),
                    help: Some(Help::Get),
                };
            }
            Pages::Missing { can_download: false } => {
                return Reason::new(
                    "it isn't a direct video link. To find the video on a web page such as \
                     YouTube, vihpluh needs yt-dlp. Install it with your package manager, then \
                     open the link again.",
                );
            }
            Pages::Off => {
                return Reason::new(
                    "it isn't a direct video link, and playing web page links is switched off in \
                     Settings → Network.",
                );
            }
            // yt-dlp found the video, but the site would not send it: what an outdated
            // yt-dlp looks like.
            Pages::Ready if status == Some(403) => {
                return Reason {
                    text: "the site refused to send it (403). A newer yt-dlp may fix this.".into(),
                    help: Some(Help::Update),
                };
            }
            Pages::Ready => return Reason::new("there's no video at that address."),
        }
    }
    let network = log.iter().rev().find_map(|line| network_reason(line));
    Reason::new(network.unwrap_or_else(|| format!("{error}.")))
}

/// The status in "HTTP error 404", however it is written.
fn http_status(line: &str) -> Option<u16> {
    let line = line.to_ascii_lowercase();
    let (_, after) = line.split_once("http error ")?;
    after.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

/// A failure to reach the site, or the site's own refusal.
fn network_reason(line: &str) -> Option<String> {
    if let Some(status) = http_status(line) {
        return Some(match status {
            404 | 410 => format!("there's nothing at that address ({status})."),
            401 | 403 => format!("the site refused to send it ({status})."),
            429 => "the site says there were too many requests (429). Try again later.".into(),
            500..=599 => format!("the site itself has a problem ({status}). Try again later."),
            _ => format!("the site answered with error {status}."),
        });
    }
    let line = line.to_ascii_lowercase();
    let says = |parts: &[&str]| parts.iter().any(|part| line.contains(part));
    let reason = if says(&["connect to proxy", "resolve proxy"]) {
        "the proxy set in Settings → Network couldn't be reached."
    } else if says(&["resolve host", "failed to resolve", "getaddrinfo", "name resolution"]) {
        "there's no such site, or this computer is offline."
    } else if says(&["timeout was reached", "timed out"]) {
        "the site didn't answer in time."
    } else if says(&["certificate", "ssl connect error"]) {
        "the site couldn't prove its identity (its security certificate isn't valid)."
    } else if says(&[
        "connect to server",
        "new connection",
        "refused",
        "unreachable",
        "connection reset",
    ]) {
        "the site couldn't be reached."
    } else {
        return None;
    };
    Some(reason.into())
}

/// yt-dlp's own words: `[site] id: reason; hints for people at a command line`.
fn ytdlp_reason(said: &str) -> Reason {
    // Only failures yt-dlp did not expect come with this advice.
    let outdated = said.contains("yt-dlp -U") || said.contains("latest version");
    if said.starts_with("Unsupported URL") {
        return Reason::new("yt-dlp found no video on that page.");
    }
    let mut text = said;
    if let Some((_, after)) = text.strip_prefix('[').and_then(|rest| rest.split_once("] ")) {
        text = after;
        if let Some((_, after)) = text.split_once(": ").filter(|(id, _)| !id.contains(' ')) {
            text = after;
        }
    }
    for hint in ["; please report", " (caused by", ". Use --", "; use --", " Use --", "\n"] {
        text = text.split(hint).next().unwrap_or(text);
    }
    let text: String = text.trim().trim_end_matches('.').chars().take(200).collect();
    let hint = if outdated { " A newer yt-dlp may fix this." } else { "" };
    Reason { text: format!("{text}.{hint}"), help: outdated.then_some(Help::Update) }
}

/// Keeps the last errors mpv logged, for [`explain`].
#[derive(Debug, Default)]
pub(super) struct ErrorLog(Vec<String>);

impl ErrorLog {
    const LINES: usize = 20;

    pub fn note(&mut self, prefix: &str, level: &str, text: &str) {
        if !matches!(level, "error" | "fatal") {
            return;
        }
        if self.0.len() == Self::LINES {
            self.0.remove(0);
        }
        self.0.push(format!("[{prefix}] {}", text.trim_end()));
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    pub fn take(&mut self) -> Vec<String> {
        std::mem::take(&mut self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOADING: &str = "loading failed";
    const DOWNLOAD: Pages = Pages::Missing { can_download: true };

    fn why(error: &str, log: &[&str], pages: Pages) -> Reason {
        explain(error, &log.iter().map(|l| (*l).to_string()).collect::<Vec<_>>(), pages)
    }

    #[test]
    fn a_page_without_ytdlp_offers_to_get_it() {
        let log = ["[cplayer] Failed to recognize file format."];
        let reason = why(UNREADABLE, &log, DOWNLOAD);
        assert!(reason.text.contains("needs yt-dlp"), "{}", reason.text);
        assert_eq!(reason.help, Some(Help::Get));
        // A site that only talks to browsers.
        let refused = ["[curl] HTTP error 403", "[stream] Failed to open https://x.example/v."];
        assert_eq!(why(LOADING, &refused, DOWNLOAD).help, Some(Help::Get));

        let linux = why(UNREADABLE, &log, Pages::Missing { can_download: false });
        assert!(linux.text.contains("package manager"), "{}", linux.text);
        assert_eq!(linux.help, None, "nothing vihpluh can do there");
        let off = why(UNREADABLE, &log, Pages::Off);
        assert!(off.text.contains("Settings → Network"), "{}", off.text);
        assert_eq!(off.help, None);
    }

    #[test]
    fn a_dead_link_does_not_offer_ytdlp() {
        for log in [
            // libcurl (the Windows build of mpv) and FFmpeg word it differently.
            vec!["[curl] HTTP error 404", "[stream] Failed to open https://x.example/a.m3u8."],
            vec!["[ffmpeg] https: HTTP error 404 Not Found", "[stream] Failed to open x."],
        ] {
            let reason = why(LOADING, &log, DOWNLOAD);
            assert_eq!(reason.text, "there's nothing at that address (404).");
            assert_eq!(reason.help, None);
        }
    }

    #[test]
    fn network_trouble_is_named() {
        let cases = [
            ("[curl] transfer failed: Could not resolve hostname", "no such site"),
            ("[ffmpeg] tcp: Failed to resolve hostname x: Name or service not known", "no such"),
            ("[curl] transfer failed: Timeout was reached", "in time"),
            ("[ffmpeg] tcp: Connection to tcp://x:80 failed: Connection timed out", "in time"),
            ("[curl] transfer failed: Could not connect to server", "couldn't be reached"),
            ("[curl] transfer failed: Could not resolve proxy name", "the proxy"),
            (
                "[ytdl_hook] ERROR: [youtube] x: Unable to download API page: ('Unable to connect to \
                 proxy', NewConnectionError(\"Failed to establish a new connection\"))",
                "the proxy",
            ),
            (
                "[ytdl_hook] ERROR: [generic] Unable to download webpage: HTTPSConnection(host='x', \
                 port=9): Failed to establish a new connection: [WinError 10061] No connection",
                "couldn't be reached",
            ),
            (
                "[curl] transfer failed: SSL peer certificate or SSH remote key was not OK",
                "certificate",
            ),
            ("[curl] HTTP error 503", "has a problem (503)"),
            ("[curl] HTTP error 429", "too many requests"),
            ("[curl] HTTP error 418", "error 418"),
        ];
        for (line, expected) in cases {
            let reason = why(LOADING, &[line], Pages::Ready);
            assert!(reason.text.contains(expected), "{line} gave {}", reason.text);
        }
        // Nothing known: mpv's own words.
        assert_eq!(why(LOADING, &[], Pages::Ready).text, "loading failed.");
    }

    #[test]
    fn ytdlp_says_why_without_its_command_line_advice() {
        let failed = "[ytdl_hook] youtube-dl failed: unexpected error occurred";
        let said = |line: &str| {
            why(UNREADABLE, &[line, failed, "[cplayer] Failed to recognize…"], Pages::Ready)
        };
        assert_eq!(
            said("[ytdl_hook] ERROR: [youtube] aaaaaaaaaaa: This video is unavailable"),
            Reason::new("This video is unavailable.")
        );
        let bot = "[ytdl_hook] ERROR: [youtube] abc: Sign in to confirm you’re not a bot. \
                   Use --cookies-from-browser or --cookies for the authentication.";
        assert_eq!(said(bot).text, "Sign in to confirm you’re not a bot.");
        assert_eq!(
            said("[ytdl_hook] ERROR: Unsupported URL: https://example.com/").text,
            "yt-dlp found no video on that page."
        );
        // Failures it did not expect may be fixed in a newer version.
        let broken = "[ytdl_hook] ERROR: [youtube] abc: Unable to extract player version; please \
                      report this issue on https://github.com/yt-dlp/yt-dlp/issues . Confirm you \
                      are on the latest version using  yt-dlp -U";
        assert_eq!(
            said(broken),
            Reason {
                text: "Unable to extract player version. A newer yt-dlp may fix this.".into(),
                help: Some(Help::Update),
            }
        );
        // A dead address reaches yt-dlp too, as its last resort.
        let dead = "[ytdl_hook] ERROR: [generic] Unable to download webpage: HTTP Error 404: \
                    Not Found (caused by <HTTPError 404: Not Found>)";
        assert_eq!(said(dead).text, "there's nothing at that address (404).");
    }

    #[test]
    fn a_video_the_site_will_not_send_suggests_an_update() {
        let reason = why(LOADING, &["[curl] HTTP error 403"], Pages::Ready);
        assert_eq!(reason.help, Some(Help::Update));
    }

    #[test]
    fn only_web_addresses_can_be_pages() {
        for page in ["https://youtu.be/x", "HTTP://example.com", "ytdl://abc"] {
            assert!(may_be_a_page(page), "{page}");
        }
        for stream in ["rtsp://cam/1", "udp://@239.0.0.1:1234", "C:/Videos/a.mkv"] {
            assert!(!may_be_a_page(stream), "{stream}");
        }
    }

    #[test]
    fn the_log_keeps_the_last_errors_only() {
        let mut log = ErrorLog::default();
        log.note("ffmpeg", "warn", "a warning");
        for n in 0..25 {
            log.note("curl", "error", &format!("error {n}\n"));
        }
        let lines = log.take();
        assert_eq!(lines.len(), ErrorLog::LINES);
        assert_eq!(lines.first().map(String::as_str), Some("[curl] error 5"));
        assert_eq!(lines.last().map(String::as_str), Some("[curl] error 24"));
        assert!(log.take().is_empty());
    }

    #[test]
    fn mpv_still_words_an_unreadable_file_the_same_way() {
        assert_eq!(super::super::mpv::unknown_format_text(), UNREADABLE);
    }

    #[test]
    fn the_script_follows_the_program_and_the_proxy() {
        let mpv = Mpv::create().unwrap();
        for (name, value) in [("vo", "null"), ("ao", "null"), ("ytdl", "no"), ("idle", "yes")] {
            mpv.set_option(name, value).unwrap();
        }
        // The user's own options stay whatever happens.
        mpv.set_option("ytdl-raw-options", "cookies-from-browser=firefox").unwrap();
        mpv.initialize().unwrap();
        let script = PageScript::default();
        let raw = || mpv.get_string("options/ytdl-raw-options").unwrap();
        let cache = Path::new("C:/cache dir/yt-dlp");

        let own = Program { path: "C:/own, copy/yt-dlp.exe".into(), deno: Some("C:/d.exe".into()) };
        script.ready(&mpv, Some(own), "http://127.0.0.1:8080", cache);
        assert_eq!(mpv.get_bool("ytdl"), Some(true));
        assert!(mpv.get_string("options/script-opts").unwrap().contains("own, copy/yt-dlp.exe"));
        for part in ["cookies-from-browser=firefox", "deno:C:/d.exe", "8080", "C:/cache dir/yt-dlp"]
        {
            assert!(raw().contains(part), "{part} is missing from {}", raw());
        }

        let system = Program { path: "C:/tools/yt-dlp.exe".into(), deno: None };
        script.ready(&mpv, Some(system), "", cache);
        assert!(mpv.get_string("options/script-opts").unwrap().contains("C:/tools/yt-dlp.exe"));
        assert!(!raw().contains("deno") && !raw().contains("8080"), "{}", raw());
        assert!(raw().contains("cookies-from-browser=firefox"), "{}", raw());

        script.ready(&mpv, None, "", cache);
        assert_eq!(mpv.get_bool("ytdl"), Some(false));
    }
}
