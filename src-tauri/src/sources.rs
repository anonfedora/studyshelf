//! Turns a link, a folder or a search into lessons.

use crate::db::{e, Res};
use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use url::Url;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Variant {
    pub label: String,
    pub height: i64,
    pub url: String,
    #[serde(default)]
    pub bytes: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NewLesson {
    pub title: String,
    /// youtube, vimeo, video, hls, file or site
    pub kind: String,
    /// The video id, web address or file path
    pub url: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub variants: Vec<Variant>,
    /// A local video's size, used to find it again if its folder moves. 0 when not known.
    #[serde(default)]
    pub bytes: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub title: String,
    pub source: String,
    pub url: String,
    pub lessons: Vec<NewLesson>,
    pub licence: Option<String>,
    pub can_save: bool,
    pub note: Option<String>,
}

pub fn client() -> Client {
    Client::builder()
        .user_agent(concat!("StudyShelf/", env!("CARGO_PKG_VERSION"), " (desktop learning app)"))
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("web client")
}

fn offline(err: reqwest::Error) -> String {
    if err.is_connect() || err.is_timeout() {
        "Couldn't reach the site. Check your internet connection and try again.".into()
    } else {
        // Without the address, so a key can never end up in a message.
        format!("The site didn't answer as expected ({}).", err.without_url())
    }
}

async fn json(http: &Client, url: &str, query: &[(&str, &str)], key: Option<&str>) -> Res<Value> {
    let mut r = http.get(url).query(query);
    if let Some(k) = key {
        r = r.header("X-Goog-Api-Key", k);
    }
    let r = r.send().await.map_err(offline)?;
    let status = r.status();
    if !status.is_success() {
        let body: Value = r.json().await.unwrap_or_default();
        let reason = body["error"]["errors"][0]["reason"].as_str().unwrap_or("");
        return Err(match (status.as_u16(), reason) {
            (_, "quotaExceeded" | "rateLimitExceeded") => "YouTube's daily limit for your key is used up. It resets at midnight Pacific time.".into(),
            (400, _) if key.is_some() => "YouTube didn't accept that key. Check it and save it again.".into(),
            (404, _) => "Nothing was found at that link. It may be private or removed.".into(),
            (401 | 403, _) => "The site doesn't allow that video to be opened here.".into(),
            (429, _) => "The site is busy. Wait a minute and try again.".into(),
            (s, _) => format!("The site answered with error {s}."),
        });
    }
    r.json().await.map_err(offline)
}

fn lines(input: &str) -> Vec<&str> {
    input.split(|c: char| c.is_whitespace()).filter(|l| !l.is_empty()).collect()
}

fn parse(link: &str) -> Option<Url> {
    let full = if link.contains("://") { link.to_string() } else { format!("https://{link}") };
    Url::parse(&full).ok().filter(|u| u.scheme() == "https" || u.scheme() == "http")
}

fn host(u: &Url) -> String {
    u.host_str().unwrap_or("").trim_start_matches("www.").trim_start_matches("m.").to_lowercase()
}

pub fn is_video_id(s: &str) -> bool {
    s.len() == 11 && is_token(s)
}

fn is_token(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[derive(Debug, PartialEq)]
pub enum Tube {
    Video(String),
    List(String),
}

pub fn youtube_link(link: &str) -> Option<Tube> {
    let u = parse(link)?;
    let h = host(&u);
    let q = |k: &str| u.query_pairs().find(|(a, _)| a == k).map(|(_, v)| v.to_string());
    if !matches!(h.as_str(), "youtube.com" | "youtu.be" | "music.youtube.com" | "youtube-nocookie.com") {
        return None;
    }
    // A video opened from a playlist means the whole course. Automatic mixes (RD…) aren't real playlists.
    if let Some(l) = q("list").filter(|l| is_token(l) && !l.starts_with("RD") && l != "WL" && l != "LL") {
        return Some(Tube::List(l));
    }
    let seg: Vec<String> = u.path_segments().map(|s| s.map(str::to_string).collect()).unwrap_or_default();
    let id = if h == "youtu.be" {
        seg.first().cloned()
    } else if matches!(seg.first().map(String::as_str), Some("shorts" | "embed" | "live")) {
        seg.get(1).cloned()
    } else {
        q("v")
    };
    id.filter(|i| is_video_id(i)).map(Tube::Video)
}

/// `PT1H2M3S` to seconds
pub fn iso_seconds(s: &str) -> f64 {
    let (mut total, mut n) = (0.0, String::new());
    for c in s.chars() {
        if c.is_ascii_digit() {
            n.push(c);
            continue;
        }
        let v: f64 = n.parse().unwrap_or(0.0);
        n.clear();
        total += v * match c { 'D' => 86_400.0, 'H' => 3600.0, 'M' => 60.0, 'S' => 1.0, _ => 0.0 };
    }
    total
}

pub async fn youtube(http: &Client, input: &str, key: Option<&str>) -> Res<Preview> {
    let mut ids = Vec::new();
    let mut title = String::new();
    for link in lines(input) {
        match youtube_link(link) {
            Some(Tube::Video(id)) => ids.push(id),
            Some(Tube::List(list)) => {
                let key = key.ok_or("A playlist needs a free YouTube key. Add one below, or paste the video links one per line.")?;
                if title.is_empty() {
                    let p = json(http, "https://www.googleapis.com/youtube/v3/playlists", &[("part", "snippet"), ("id", &list)], Some(key)).await?;
                    title = p["items"][0]["snippet"]["title"].as_str().unwrap_or("").to_string();
                }
                let mut page = String::new();
                loop {
                    let v = json(http, "https://www.googleapis.com/youtube/v3/playlistItems",
                        &[("part", "contentDetails"), ("maxResults", "50"), ("playlistId", &list), ("pageToken", &page)], Some(key)).await?;
                    ids.extend(v["items"].as_array().into_iter().flatten().filter_map(|i| i["contentDetails"]["videoId"].as_str().map(String::from)));
                    match v["nextPageToken"].as_str() {
                        Some(n) if ids.len() < 1000 => page = n.to_string(),
                        _ => break,
                    }
                }
            }
            None => return Err(format!("This isn't a YouTube video or playlist link: {link}")),
        }
    }
    let mut seen = std::collections::HashSet::new();
    ids.retain(|i| seen.insert(i.clone()));
    if ids.is_empty() {
        return Err("Paste a YouTube link first.".into());
    }
    let (mut lessons, mut blocked) = (Vec::new(), 0);
    if let Some(key) = key {
        for chunk in ids.chunks(50) {
            let v = json(http, "https://www.googleapis.com/youtube/v3/videos", &[("part", "snippet,contentDetails,status"), ("id", &chunk.join(",")), ("maxResults", "50")], Some(key)).await?;
            let found: BTreeMap<&str, &Value> = v["items"].as_array().into_iter().flatten().filter_map(|i| Some((i["id"].as_str()?, i))).collect();
            for id in chunk {
                match found.get(id.as_str()) {
                    Some(i) if i["status"]["embeddable"].as_bool() != Some(false) => lessons.push(NewLesson {
                        title: i["snippet"]["title"].as_str().unwrap_or("Untitled video").to_string(),
                        kind: "youtube".into(), url: id.clone(),
                        duration: iso_seconds(i["contentDetails"]["duration"].as_str().unwrap_or("")), variants: vec![], bytes: 0,
                    }),
                    _ => blocked += 1,
                }
            }
        }
    } else {
        for id in &ids {
            let watch = format!("https://www.youtube.com/watch?v={id}");
            match json(http, "https://www.youtube.com/oembed", &[("url", &watch), ("format", "json")], None).await {
                Ok(v) => lessons.push(NewLesson { title: v["title"].as_str().unwrap_or("Untitled video").into(), kind: "youtube".into(), url: id.clone(), duration: 0.0, variants: vec![], bytes: 0 }),
                Err(m) if m.starts_with("Couldn't reach") => return Err(m),
                Err(_) => blocked += 1,
            }
        }
    }
    if lessons.is_empty() {
        return Err("None of those videos can be played outside YouTube.".into());
    }
    if title.is_empty() {
        title = lessons[0].title.clone();
    }
    let note = (blocked > 0).then(|| format!("{blocked} left out because the owner doesn't allow playing outside YouTube, or removed it."));
    Ok(Preview { title, source: "youtube".into(), url: input.trim().into(), lessons, licence: None, can_save: false, note })
}

/// `123456` or `123456/abcdef` for unlisted videos
pub fn vimeo_id(link: &str) -> Option<String> {
    let u = parse(link)?;
    if !matches!(host(&u).as_str(), "vimeo.com" | "player.vimeo.com") {
        return None;
    }
    let seg: Vec<&str> = u.path_segments()?.collect();
    let i = seg.iter().position(|s| s.len() > 4 && s.chars().all(|c| c.is_ascii_digit()))?;
    let hash = u.query_pairs().find(|(k, _)| k == "h").map(|(_, v)| v.to_string()).or_else(|| seg.get(i + 1).map(|s| s.to_string())).filter(|h| h.chars().all(|c| c.is_ascii_alphanumeric()) && !h.is_empty());
    Some(match hash { Some(h) => format!("{}/{h}", seg[i]), None => seg[i].to_string() })
}

pub async fn vimeo(http: &Client, input: &str) -> Res<Preview> {
    let mut lessons = Vec::new();
    for link in lines(input) {
        let id = vimeo_id(link).ok_or_else(|| format!("This isn't a Vimeo video link: {link}"))?;
        let v = json(http, "https://vimeo.com/api/oembed.json", &[("url", &format!("https://vimeo.com/{id}"))], None).await?;
        lessons.push(NewLesson { title: v["title"].as_str().unwrap_or("Untitled video").into(), kind: "vimeo".into(), url: id, duration: v["duration"].as_f64().unwrap_or(0.0), variants: vec![], bytes: 0 });
    }
    let title = lessons.first().map(|l| l.title.clone()).ok_or("Paste a Vimeo link first.")?;
    Ok(Preview { title, source: "vimeo".into(), url: input.trim().into(), lessons, licence: None, can_save: false, note: None })
}

pub fn archive_id(link: &str) -> Option<String> {
    let l = link.trim();
    let id = match parse(l).filter(|u| host(u) == "archive.org") {
        Some(u) => {
            let s: Vec<&str> = u.path_segments()?.collect();
            let i = s.iter().position(|x| matches!(*x, "details" | "download" | "embed"))?;
            s.get(i + 1)?.to_string()
        }
        None => l.to_string(),
    };
    (id.len() > 2 && id.len() < 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))).then_some(id)
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(String::from).or_else(|| v[0].as_str().map(String::from)).filter(|s| !s.trim().is_empty())
}

fn clock(v: &Value) -> f64 {
    let s = v.as_str().unwrap_or("");
    s.split(':').fold(0.0, |a, p| a * 60.0 + p.parse::<f64>().unwrap_or(0.0))
}

/// 03_choosing-type.mp4 becomes "03 choosing type"
pub fn pretty(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = base.rsplit_once('.').map_or(base, |(a, _)| a).trim_end_matches(".ia");
    let s = stem.replace(['_', '-', '+'], " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() { base.to_string() } else { s }
}

/// Sorts "Lesson 2" before "Lesson 10".
pub fn natural(s: &str) -> Vec<(u8, u64, String)> {
    let (mut out, mut num, mut word) = (Vec::new(), String::new(), String::new());
    for c in s.to_lowercase().chars() {
        if c.is_ascii_digit() {
            if !word.is_empty() { out.push((1, 0, std::mem::take(&mut word))); }
            num.push(c);
        } else {
            if !num.is_empty() { out.push((0, num.parse().unwrap_or(u64::MAX), String::new())); num.clear(); }
            word.push(c);
        }
    }
    if !num.is_empty() { out.push((0, num.parse().unwrap_or(u64::MAX), String::new())); }
    if !word.is_empty() { out.push((1, 0, word)); }
    out
}

fn ext(name: &str) -> String {
    name.rsplit_once('.').map_or(String::new(), |(_, x)| x.to_lowercase())
}

pub fn archive_lessons(id: &str, meta: &Value) -> Vec<NewLesson> {
    let files: Vec<&Value> = meta["files"].as_array().into_iter().flatten().filter(|f| f["private"].as_str() != Some("true")).collect();
    // Each original upload is one lesson; the sizes made from it are its quality choices.
    let mut groups: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
    for f in &files {
        let name = f["name"].as_str().unwrap_or("");
        if matches!(ext(name).as_str(), "mp4" | "m4v" | "webm" | "mp3") {
            let parent = text(&f["original"]).filter(|_| f["source"].as_str() == Some("derivative"));
            groups.entry(parent.unwrap_or_else(|| name.to_string())).or_default().push(f);
        }
    }
    let mut out: Vec<(String, NewLesson)> = Vec::new();
    for (parent, items) in groups {
        let mut variants: Vec<Variant> = Vec::new();
        for f in &items {
            let name = f["name"].as_str().unwrap_or("");
            let audio = ext(name) == "mp3";
            let height = f["height"].as_str().and_then(|h| h.parse::<i64>().ok()).unwrap_or(0);
            let label = match (audio, height) { (true, _) => "Audio only".into(), (_, 0) => "Original".into(), (_, h) => format!("{h}p") };
            let Ok(mut u) = Url::parse("https://archive.org/download/") else { continue };
            if let Ok(mut s) = u.path_segments_mut() {
                s.pop_if_empty().push(id).extend(name.split('/'));
            }
            let v = Variant { label, height, url: u.into(), bytes: f["size"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0) };
            // Same height twice: keep the smaller file.
            match variants.iter_mut().find(|x| x.label == v.label) {
                Some(x) if v.bytes > 0 && v.bytes < x.bytes => *x = v,
                Some(_) => {}
                None => variants.push(v),
            }
        }
        variants.sort_by_key(|v| -v.height);
        let origin = files.iter().find(|f| f["name"].as_str() == Some(&parent)).copied().unwrap_or(items[0]);
        let title = text(&origin["title"]).unwrap_or_else(|| pretty(&parent));
        let duration = clock(&origin["length"]).max(items.iter().map(|f| clock(&f["length"])).fold(0.0, f64::max));
        out.push((parent, NewLesson { title, kind: "video".into(), url: variants[0].url.clone(), duration, variants, bytes: 0 }));
    }
    // When an item holds videos, stray sound files aren't lessons.
    if out.iter().any(|(_, l)| l.variants.iter().any(|v| v.label != "Audio only")) {
        out.retain(|(_, l)| l.variants.iter().any(|v| v.label != "Audio only"));
    }
    out.sort_by_cached_key(|(n, _)| natural(n));
    out.into_iter().map(|(_, l)| l).collect()
}

pub async fn archive(http: &Client, input: &str) -> Res<Preview> {
    let id = archive_id(input).ok_or("Paste an Internet Archive link, like archive.org/details/name.")?;
    let meta = json(http, &format!("https://archive.org/metadata/{id}"), &[], None).await?;
    if meta["metadata"].is_null() {
        return Err("The Internet Archive has nothing at that link.".into());
    }
    let lessons = archive_lessons(&id, &meta);
    if lessons.is_empty() {
        return Err("That Internet Archive page has no videos this app can play.".into());
    }
    let restricted = meta["metadata"]["access-restricted-item"].as_str() == Some("true");
    Ok(Preview {
        title: text(&meta["metadata"]["title"]).unwrap_or_else(|| id.clone()), source: "archive".into(), url: format!("https://archive.org/details/{id}"),
        lessons, licence: text(&meta["metadata"]["licenseurl"]).or_else(|| text(&meta["metadata"]["rights"])), can_save: !restricted, note: None,
    })
}

pub fn direct(input: &str) -> Res<Preview> {
    let mut lessons = Vec::new();
    for link in lines(input) {
        let u = parse(link).ok_or_else(|| format!("This isn't a web address: {link}"))?;
        if u.scheme() != "https" {
            return Err("Video links need to start with https://".into());
        }
        if youtube_link(link).is_some() || vimeo_id(link).is_some() {
            return Err("That's a YouTube or Vimeo link. Choose that source on the left.".into());
        }
        let kind = match ext(u.path()).as_str() {
            "m3u8" => "hls",
            "mp4" | "m4v" | "webm" | "mov" | "mp3" | "m4a" => "video",
            _ => return Err(format!("This link doesn't lead straight to a video file (MP4, WebM or M3U8): {link}")),
        };
        let title = pretty(&percent_decode(u.path()));
        let variants = if kind == "video" { vec![Variant { label: "Original".into(), height: 0, url: u.to_string(), bytes: 0 }] } else { vec![] };
        lessons.push(NewLesson { title, kind: kind.into(), url: u.into(), duration: 0.0, variants, bytes: 0 });
    }
    let title = lessons.first().map(|l| l.title.clone()).ok_or("Paste a video link first.")?;
    let can_save = lessons.iter().any(|l| l.kind == "video");
    Ok(Preview { title, source: "link".into(), url: input.trim().into(), lessons, licence: None, can_save, note: None })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(x) => { out.push(x); i += 3 }
            None => { out.push(b[i]); i += 1 }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A video file found by walking a folder: its path relative to that folder, its full
/// path, and its size (used later to find it again if the folder moves).
struct Scanned {
    rel: String,
    full: String,
    bytes: i64,
}

fn scan_videos(root: &Path) -> Vec<Scanned> {
    let mut found: Vec<Scanned> = walkdir::WalkDir::new(root).max_depth(5).into_iter().filter_map(Result::ok)
        .filter(|f| f.file_type().is_file() && !f.file_name().to_string_lossy().starts_with('.'))
        .filter(|f| matches!(ext(&f.file_name().to_string_lossy()).as_str(), "mp4" | "m4v" | "webm" | "mov" | "mkv" | "mp3" | "m4a"))
        .map(|f| Scanned {
            rel: f.path().strip_prefix(root).unwrap_or(f.path()).to_string_lossy().into_owned(),
            full: f.path().to_string_lossy().into_owned(),
            bytes: f.metadata().map(|m| m.len() as i64).unwrap_or(0),
        })
        .take(2000).collect();
    found.sort_by_cached_key(|f| natural(&f.rel));
    found
}

pub fn folder(path: &str) -> Res<Preview> {
    let root = Path::new(path);
    if !root.is_dir() {
        return Err("Choose a folder first.".into());
    }
    let found = scan_videos(root);
    if found.is_empty() {
        return Err("There are no videos in that folder.".into());
    }
    let mkv = found.iter().filter(|f| ext(&f.rel) == "mkv").count();
    let lessons = found.into_iter().map(|f| NewLesson { title: pretty(&f.rel), kind: "file".into(), url: f.full, duration: 0.0, variants: vec![], bytes: f.bytes }).collect();
    let title = root.file_name().map(|n| pretty(&format!("{}.x", n.to_string_lossy()))).unwrap_or_else(|| "My videos".into());
    let note = (mkv > 0).then(|| format!("{mkv} MKV files may not play on a Mac. MP4 plays everywhere."));
    Ok(Preview { title, source: "folder".into(), url: path.into(), lessons, licence: None, can_save: false, note })
}

/// A lesson matched to a file in a folder that replaced the one the course was pointed at.
pub struct Relinked {
    pub lesson_id: i64,
    pub url: String,
    pub bytes: i64,
}

/// Matches each lesson to a file under `new_root`: first by the path it had inside the old
/// folder, then by file name, breaking a tie between same-named files by their size (when
/// it's known). A file is only ever matched to one lesson.
pub fn match_folder(old_root: &str, lessons: &[(i64, String, i64)], new_root: &str) -> Vec<Relinked> {
    let found = scan_videos(Path::new(new_root));
    let mut used = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (id, old_url, bytes) in lessons {
        let rel = Path::new(old_url).strip_prefix(old_root).ok().map(|p| p.to_string_lossy().into_owned());
        let hit = rel.as_deref().and_then(|rel| found.iter().find(|f| f.rel == rel && !used.contains(&f.full))).or_else(|| {
            let name = Path::new(old_url).file_name()?;
            let candidates: Vec<&Scanned> = found.iter().filter(|f| !used.contains(&f.full) && Path::new(&f.full).file_name() == Some(name)).collect();
            match candidates.as_slice() {
                [one] => Some(*one),
                // Several files share this name: only trust the match if its size also matches, and only one does.
                many if *bytes > 0 => match many.iter().filter(|f| f.bytes == *bytes).collect::<Vec<_>>().as_slice() {
                    [one] => Some(**one),
                    _ => None,
                },
                _ => None,
            }
        });
        if let Some(f) = hit {
            used.insert(f.full.clone());
            out.push(Relinked { lesson_id: *id, url: f.full.clone(), bytes: f.bytes });
        }
    }
    out
}

pub fn site(input: &str) -> Res<Preview> {
    let u = parse(input.trim()).filter(|u| u.host_str().is_some_and(|h| h.contains('.'))).ok_or("Paste the course's web address.")?;
    let mut u = u;
    let _ = u.set_scheme("https");
    let title = host(&u);
    Ok(Preview {
        title, source: "site".into(), url: u.to_string(), licence: None, can_save: false, note: None,
        lessons: vec![NewLesson { title: "Lesson 1".into(), kind: "site".into(), url: u.into(), duration: 0.0, variants: vec![], bytes: 0 }],
    })
}

#[derive(Serialize)]
pub struct Page {
    pub url: String,
    pub html: String,
}

/// Fetches a web page's HTML. The window picks the article out of it and never runs any of it.
pub async fn page(http: &Client, link: &str) -> Res<Page> {
    let u = parse(link.trim()).filter(|u| u.host_str().is_some_and(|h| h.contains('.'))).ok_or("Paste a web address.")?;
    let r = http.get(u).send().await.map_err(offline)?;
    if !r.status().is_success() {
        return Err(format!("The page couldn't be opened (error {}).", r.status().as_u16()));
    }
    let kind = r.headers().get("content-type").and_then(|t| t.to_str().ok()).unwrap_or("").to_lowercase();
    if !kind.contains("html") && !kind.starts_with("text/plain") {
        return Err("That link isn't a web page. If it's a PDF, download it and bring in the file.".into());
    }
    let url = r.url().to_string();
    let (mut body, mut stream) = (Vec::new(), r.bytes_stream());
    while let Some(chunk) = stream.next().await {
        body.extend_from_slice(&chunk.map_err(offline)?);
        if body.len() > 6_000_000 {
            return Err("That page is too big to bring in.".into());
        }
    }
    Ok(Page { url, html: String::from_utf8_lossy(&body).into_owned() })
}

#[derive(Serialize)]
pub struct Found {
    pub title: String,
    pub source: String,
    pub url: String,
    pub image: Option<String>,
    pub meta: String,
}

pub async fn search_archive(http: &Client, q: &str) -> Res<Vec<Found>> {
    let words: Vec<String> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(|w| format!("\"{w}\"")).collect();
    if words.is_empty() {
        return Ok(vec![]);
    }
    let query = format!("title:({}) AND mediatype:movies", words.join(" AND "));
    let v = json(http, "https://archive.org/advancedsearch.php", &[("q", &query), ("fl[]", "identifier"), ("fl[]", "title"), ("fl[]", "creator"), ("sort[]", "downloads desc"), ("rows", "12"), ("output", "json")], None).await?;
    Ok(v["response"]["docs"].as_array().into_iter().flatten().filter_map(|d| {
        let id = archive_id(d["identifier"].as_str()?)?;
        let who = text(&d["creator"]).map(|c| format!(", {c}")).unwrap_or_default();
        Some(Found { title: text(&d["title"]).unwrap_or_else(|| id.clone()), source: "archive".into(), image: Some(format!("https://archive.org/services/img/{id}")), url: format!("https://archive.org/details/{id}"), meta: format!("Internet Archive{who}") })
    }).collect())
}

pub async fn search_youtube(http: &Client, q: &str, key: &str) -> Res<Vec<Found>> {
    let v = json(http, "https://www.googleapis.com/youtube/v3/search", &[("part", "snippet"), ("type", "playlist,video"), ("maxResults", "12"), ("safeSearch", "strict"), ("q", q)], Some(key)).await?;
    Ok(v["items"].as_array().into_iter().flatten().filter_map(|i| {
        let s = &i["snippet"];
        let (url, what) = match (i["id"]["playlistId"].as_str(), i["id"]["videoId"].as_str()) {
            (Some(p), _) => (format!("https://www.youtube.com/playlist?list={p}"), "playlist"),
            (_, Some(v)) => (format!("https://www.youtube.com/watch?v={v}"), "one video"),
            _ => return None,
        };
        Some(Found { title: unescape(s["title"].as_str()?), source: "youtube".into(), url, image: s["thumbnails"]["medium"]["url"].as_str().map(String::from), meta: format!("YouTube {what}, {}", unescape(s["channelTitle"].as_str().unwrap_or(""))) })
    }).collect())
}

/// YouTube's search sends titles with HTML marks in them.
fn unescape(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

#[derive(Serialize)]
pub struct Picture {
    pub thumb: String,
    pub title: String,
    pub credit: String,
}

/// Openly licensed pictures from Openverse. No key needed.
pub async fn pictures(http: &Client, q: &str) -> Res<Vec<Picture>> {
    let v = json(http, "https://api.openverse.org/v1/images/", &[("q", q), ("page_size", "12"), ("aspect_ratio", "wide"), ("mature", "false")], None).await?;
    Ok(v["results"].as_array().into_iter().flatten().filter_map(|p| {
        let id = p["id"].as_str().filter(|i| is_token(i))?;
        let who = p["creator"].as_str().unwrap_or("Unknown");
        let lic = format!("{} {}", p["license"].as_str().unwrap_or("").to_uppercase(), p["license_version"].as_str().unwrap_or(""));
        Some(Picture { thumb: format!("https://api.openverse.org/v1/images/{id}/thumb/"), title: p["title"].as_str().unwrap_or("Picture").into(), credit: format!("{who}, {}", lic.trim()) })
    }).collect())
}

/// Keeps a chosen picture on the laptop, so covers show offline.
pub async fn save_picture(http: &Client, url: &str, dir: &Path) -> Res<String> {
    let u = parse(url).filter(|u| u.scheme() == "https" && matches!(host(u).as_str(), "api.openverse.org")).ok_or("That picture can't be used.")?;
    let r = http.get(u).send().await.map_err(offline)?.error_for_status().map_err(offline)?;
    let x = match r.headers().get("content-type").and_then(|t| t.to_str().ok()).unwrap_or("") {
        t if t.starts_with("image/jpeg") => "jpg",
        t if t.starts_with("image/png") => "png",
        t if t.starts_with("image/webp") => "webp",
        _ => return Err("That isn't a picture this app can use.".into()),
    };
    let b = r.bytes().await.map_err(offline)?;
    if b.len() > 8_000_000 {
        return Err("That picture is too big.".into());
    }
    let name = format!("{}.{x}", chrono::Utc::now().timestamp_micros());
    tokio::fs::create_dir_all(dir).await.map_err(e)?;
    tokio::fs::write(dir.join(&name), &b).await.map_err(e)?;
    Ok(format!("file:{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_youtube_links() {
        let v = |s: &str| Some(Tube::Video(s.into()));
        assert_eq!(youtube_link("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5"), v("dQw4w9WgXcQ"));
        assert_eq!(youtube_link("youtu.be/dQw4w9WgXcQ?si=abc"), v("dQw4w9WgXcQ"));
        assert_eq!(youtube_link("https://m.youtube.com/shorts/dQw4w9WgXcQ"), v("dQw4w9WgXcQ"));
        assert_eq!(youtube_link("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc_123"), Some(Tube::List("PLabc_123".into())));
        assert_eq!(youtube_link("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ"), v("dQw4w9WgXcQ"));
        assert_eq!(youtube_link("https://evil.com/watch?v=dQw4w9WgXcQ"), None);
        assert_eq!(youtube_link("https://youtube.com/watch?v=\"><script>"), None);
        assert_eq!(iso_seconds("PT1H2M3S"), 3723.0);
    }

    #[test]
    fn reads_vimeo_and_archive_links() {
        assert_eq!(vimeo_id("https://vimeo.com/76979871").as_deref(), Some("76979871"));
        assert_eq!(vimeo_id("https://vimeo.com/76979871/abc123").as_deref(), Some("76979871/abc123"));
        assert_eq!(vimeo_id("https://player.vimeo.com/video/76979871?h=ff00").as_deref(), Some("76979871/ff00"));
        assert_eq!(archive_id("https://archive.org/details/MIT6.042/lec1.mp4").as_deref(), Some("MIT6.042"));
        assert_eq!(archive_id("../../etc"), None);
    }

    #[test]
    fn groups_archive_files_by_quality() {
        let m = json!({"files":[
            {"name":"Lesson 10.mp4","source":"original","height":"720","size":"900","length":"600.5"},
            {"name":"Lesson 2.avi","source":"original","title":"Type","length":"10:30"},
            {"name":"Lesson 2.mp4","source":"derivative","original":"Lesson 2.avi","height":"480","size":"500"},
            {"name":"Lesson 2_512kb.mp4","source":"derivative","original":"Lesson 2.avi","height":"240","size":"100"},
            {"name":"Lesson 2.mp3","source":"derivative","original":"Lesson 2.avi","size":"20"},
            {"name":"theme.mp3","source":"original","size":"1"},
            {"name":"hidden.mp4","source":"original","private":"true"},
            {"name":"thumb.jpg","source":"original"}]});
        let l = archive_lessons("item", &m);
        assert_eq!(l.iter().map(|x| x.title.as_str()).collect::<Vec<_>>(), ["Type", "Lesson 10"]);
        assert_eq!(l[0].duration, 630.0);
        assert_eq!(l[0].variants.iter().map(|v| v.label.as_str()).collect::<Vec<_>>(), ["480p", "240p", "Audio only"]);
        assert_eq!(l[0].variants[1].url, "https://archive.org/download/item/Lesson%202_512kb.mp4");
    }

    #[test]
    fn checks_direct_links() {
        let p = direct("https://example.org/a/01_shape-and%20space.mp4\nhttps://example.org/live.m3u8").unwrap();
        assert_eq!(p.lessons[0].title, "01 shape and space");
        assert_eq!(p.lessons[1].kind, "hls");
        assert!(direct("http://example.org/a.mp4").is_err());
        assert!(direct("https://example.org/page").is_err());
        assert!(direct("https://youtu.be/dQw4w9WgXcQ").is_err());
        assert!(direct("").is_err());
    }

    #[test]
    fn sorts_folders_like_people_do() {
        let mut v = vec!["10 b.mp4", "2 a.mp4", "1 z.mp4", "intro.mp4"];
        v.sort_by_cached_key(|s| natural(s));
        assert_eq!(v, ["1 z.mp4", "2 a.mp4", "10 b.mp4", "intro.mp4"]);
    }

    /// Writes a file at `root`/`rel`, joining each `/`-separated part on its own so the
    /// result uses the platform's own separator throughout, not a literal "/" baked into
    /// one path component (which Windows doesn't normalise on its own).
    fn write(root: &Path, rel: &str, bytes: u8, len: usize) -> std::path::PathBuf {
        let p = rel.split('/').fold(root.to_path_buf(), |acc, part| acc.join(part));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, vec![bytes; len]).unwrap();
        p
    }

    #[test]
    fn a_moved_or_reorganised_folder_is_matched_by_path_then_name_and_size() {
        let base = std::env::temp_dir().join(format!("studyshelf-match-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let old = base.join("old");
        let intro = write(&old, "Week 1/intro.mp4", 1, 100);
        let outro = write(&old, "Week 1/outro.mp4", 2, 50);
        let lessons = [(1i64, intro.to_string_lossy().into_owned(), 100i64), (2i64, outro.to_string_lossy().into_owned(), 50i64)];

        // The whole folder moved, same layout inside: matched by path.
        let moved = base.join("moved");
        write(&moved, "Week 1/intro.mp4", 1, 100);
        let moved_outro = write(&moved, "Week 1/outro.mp4", 2, 50);
        let m = match_folder(old.to_str().unwrap(), &lessons, moved.to_str().unwrap());
        assert_eq!(m.iter().find(|x| x.lesson_id == 2).unwrap().url, moved_outro.to_string_lossy());
        assert_eq!(m.len(), 2);

        // Reorganised: outro.mp4 is now somewhere else, matched by name alone.
        let renamed_dir = base.join("renamed-dir");
        let renamed_outro = write(&renamed_dir, "Week 2/outro.mp4", 2, 50);
        let m = match_folder(old.to_str().unwrap(), &lessons, renamed_dir.to_str().unwrap());
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].lesson_id, m[0].url.as_str()), (2, renamed_outro.to_string_lossy().as_ref()));

        // Two files share outro.mp4's name: only the one whose size also matches is trusted.
        let one_right_size = base.join("one-right-size");
        write(&one_right_size, "a/outro.mp4", 9, 999);
        let right_size = write(&one_right_size, "b/outro.mp4", 2, 50);
        let m = match_folder(old.to_str().unwrap(), &lessons, one_right_size.to_str().unwrap());
        assert_eq!((m.len(), m[0].lesson_id), (1, 2));
        assert_eq!(m[0].url, right_size.to_string_lossy());

        // Two files share both the name and the size: too ambiguous to guess, so no match.
        let ambiguous = base.join("ambiguous");
        write(&ambiguous, "a/outro.mp4", 2, 50);
        write(&ambiguous, "b/outro.mp4", 2, 50);
        assert!(match_folder(old.to_str().unwrap(), &lessons, ambiguous.to_str().unwrap()).is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_single_file_is_never_claimed_by_two_lessons() {
        let base = std::env::temp_dir().join(format!("studyshelf-match-dup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let old = base.join("old");
        let a = write(&old, "Week 1/outro.mp4", 2, 50);
        let b = write(&old, "Week 2/outro.mp4", 2, 50);
        let lessons = [(2i64, a.to_string_lossy().into_owned(), 50i64), (3i64, b.to_string_lossy().into_owned(), 50i64)];
        let new = base.join("new");
        write(&new, "outro.mp4", 2, 50);
        let m = match_folder(old.to_str().unwrap(), &lessons, new.to_str().unwrap());
        assert_eq!(m.len(), 1, "only one lesson can claim the single file that's left");
        let _ = std::fs::remove_dir_all(&base);
    }
}
