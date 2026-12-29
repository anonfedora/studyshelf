//! Saves videos one at a time, straight to disk. Survives lost connections, closing the app and power cuts:
//! the unfinished part stays on disk and the next try carries on from there.

use crate::db::{all, e, Res};
use crate::sources::Variant;
use crate::Shared;
use futures_util::StreamExt;
use reqwest::{header, StatusCode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use std::sync::{atomic::Ordering, Arc};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const GB: u64 = 1_000_000_000;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: i64,
    pub lesson_id: i64,
    pub lesson: String,
    pub course: String,
    pub cover: String,
    pub label: String,
    pub total: i64,
    pub done: i64,
    pub state: String,
    pub error: Option<String>,
}

pub fn jobs(c: &Connection) -> Res<Vec<Job>> {
    all(c, "SELECT j.id,l.id,l.title,k.title,k.cover,j.label,j.total,j.done,j.state,j.error FROM job j JOIN lesson l ON l.id=j.lesson_id JOIN course k ON k.id=l.course_id
        ORDER BY j.state!='running', j.id", [], |r| {
        Ok(Job { id: r.get(0)?, lesson_id: r.get(1)?, lesson: r.get(2)?, course: r.get(3)?, cover: r.get(4)?, label: r.get(5)?, total: r.get(6)?, done: r.get(7)?, state: r.get(8)?, error: r.get(9)? })
    })
}

/// The best size that isn't bigger than asked for; if all are bigger, the smallest.
pub fn choose<'a>(v: &'a [Variant], want: &str) -> Option<&'a Variant> {
    if let Some(x) = v.iter().find(|x| x.label == want) {
        return Some(x);
    }
    let h: i64 = want.trim_end_matches('p').parse().unwrap_or(480);
    let video: Vec<&Variant> = v.iter().filter(|x| x.label != "Audio only").collect();
    video.iter().filter(|x| x.height > 0 && x.height <= h).max_by_key(|x| x.height).copied()
        .or_else(|| video.iter().filter(|x| x.height > 0).min_by_key(|x| x.height).copied())
        .or_else(|| video.first().copied())
        .or_else(|| v.first())
}

pub fn queue(c: &Connection, lessons: &[i64], want: &str) -> Res<usize> {
    let mut n = 0;
    for id in lessons {
        let row: Option<(String, String)> = c.query_row("SELECT kind,variants FROM lesson WHERE id=?1 AND saved_path IS NULL", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(e)?;
        let Some((kind, v)) = row else { continue };
        // Only plain video files are ever saved. YouTube, Vimeo and live streams stay online.
        if kind != "video" {
            continue;
        }
        let v: Vec<Variant> = serde_json::from_str(&v).map_err(e)?;
        if let Some(x) = choose(&v, want) {
            n += c.execute("INSERT INTO job(lesson_id,label,url,total) VALUES(?1,?2,?3,?4) ON CONFLICT(lesson_id) DO UPDATE SET state='queued',error=NULL", params![id, x.label, x.url, x.bytes]).map_err(e)?;
        }
    }
    Ok(n)
}

enum End {
    Done,
    /// Paused, cancelled or the app is closing
    Stopped,
    /// Worth another try by itself
    Again(String),
    Failed(String),
}

pub async fn run(s: Arc<Shared>) {
    let mut tries = (0i64, 0u32);
    loop {
        let next: Option<(i64, i64, String, String, Option<String>)> = if s.paused.load(Ordering::Relaxed) { None } else {
            s.db.lock().query_row("SELECT id,lesson_id,url,label,etag FROM job WHERE state='queued' ORDER BY id LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).optional().unwrap_or(None)
        };
        let Some((job, lesson, url, label, etag)) = next else {
            s.wake.notified().await;
            continue;
        };
        if tries.0 != job {
            tries = (job, 0);
        }
        s.current.store(job, Ordering::Relaxed);
        set(&s, job, "running", None);
        let end = fetch(&s, job, lesson, &url, &label, etag).await;
        s.current.store(0, Ordering::Relaxed);
        match end {
            Ok(End::Done) => {}
            Ok(End::Stopped) => {
                set_if_running(&s, job, "queued", None);
                // Cancelled: Windows couldn't delete the part while it was still open.
                let gone = s.db.lock().query_row("SELECT 1 FROM job WHERE id=?1", [job], |_| Ok(())).optional().is_ok_and(|x| x.is_none());
                if gone {
                    let _ = std::fs::remove_file(s.dir.join("videos").join(format!("{job}.part")));
                }
            }
            Ok(End::Again(m)) if tries.1 < 5 => {
                tries.1 += 1;
                set_if_running(&s, job, "queued", Some(&format!("{m} Trying again.")));
                s.changed();
                tokio::time::sleep(Duration::from_secs(2u64.pow(tries.1))).await;
            }
            Ok(End::Again(m)) | Ok(End::Failed(m)) | Err(m) => set_if_running(&s, job, "failed", Some(&m)),
        }
        s.changed();
    }
}

fn set(s: &Shared, job: i64, state: &str, error: Option<&str>) {
    let _ = s.db.lock().execute("UPDATE job SET state=?2,error=?3 WHERE id=?1", params![job, state, error]);
    s.changed();
}

fn set_if_running(s: &Shared, job: i64, state: &str, error: Option<&str>) {
    let _ = s.db.lock().execute("UPDATE job SET state=?2,error=?3 WHERE id=?1 AND state='running'", params![job, state, error]);
}

fn extension(url: &str) -> &'static str {
    let p = url.split(['?', '#']).next().unwrap_or("").to_lowercase();
    ["mp4", "m4v", "webm", "mov", "mp3", "m4a"].into_iter().find(|x| p.ends_with(&format!(".{x}"))).unwrap_or("mp4")
}

async fn fetch(s: &Shared, job: i64, lesson: i64, url: &str, label: &str, etag: Option<String>) -> Res<End> {
    let dir = s.dir.join("videos");
    tokio::fs::create_dir_all(&dir).await.map_err(e)?;
    let part = dir.join(format!("{job}.part"));
    let mut have = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    // Without a fingerprint from the server we can't be sure the file is still the same one.
    if etag.is_none() {
        have = 0;
    }
    let mut req = s.http.get(url);
    if have > 0 {
        req = req.header(header::RANGE, format!("bytes={have}-")).header(header::IF_RANGE, etag.clone().unwrap_or_default());
    }
    let r = match req.send().await {
        Ok(r) => r,
        Err(_) => return Ok(End::Again("Couldn't reach the site.".into())),
    };
    let status = r.status();
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = tokio::fs::remove_file(&part).await;
        return Ok(End::Again("Starting this video over.".into()));
    }
    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
        return Ok(End::Again("The site is busy.".into()));
    }
    if !status.is_success() {
        return Ok(End::Failed(format!("The site refused to send this video (error {}).", status.as_u16())));
    }
    let kind = r.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
    if kind.starts_with("text/") {
        return Ok(End::Failed("The link leads to a web page, not a video.".into()));
    }
    if status != StatusCode::PARTIAL_CONTENT {
        have = 0;
    }
    let total = r.content_length().map_or(0, |n| n + have);
    let tag = r.headers().get(header::ETAG).and_then(|v| v.to_str().ok()).filter(|t| !t.starts_with("W/"))
        .or_else(|| r.headers().get(header::LAST_MODIFIED).and_then(|v| v.to_str().ok())).map(String::from);
    let keep = keep_free(&s.db.lock());
    let free = fs4::available_space(&dir).unwrap_or(u64::MAX);
    if free < total.saturating_sub(have) + keep {
        return Ok(End::Failed(format!("Not enough space. This needs {:.1} GB and you asked to keep {} GB free.", (total - have) as f64 / GB as f64, keep / GB)));
    }
    let _ = s.db.lock().execute("UPDATE job SET total=?2,done=?3,etag=?4 WHERE id=?1", params![job, total as i64, have as i64, tag]);
    let file = tokio::fs::OpenOptions::new().create(true).write(true).append(have > 0).truncate(have == 0).open(&part).await.map_err(e)?;
    let mut out = tokio::io::BufWriter::with_capacity(256 * 1024, file);
    let mut body = r.bytes_stream();
    let (mut done, mut told, mut checked) = (have, Instant::now(), have);
    while let Some(chunk) = body.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(_) => {
                out.flush().await.map_err(e)?;
                note(s, job, done);
                return Ok(End::Again("The connection dropped.".into()));
            }
        };
        out.write_all(&chunk).await.map_err(e)?;
        done += chunk.len() as u64;
        if s.paused.load(Ordering::Relaxed) || s.current.load(Ordering::Relaxed) != job {
            out.flush().await.map_err(e)?;
            note(s, job, done);
            return Ok(End::Stopped);
        }
        if told.elapsed() > Duration::from_millis(700) {
            told = Instant::now();
            note(s, job, done);
            s.changed();
        }
        if done - checked > 64_000_000 {
            checked = done;
            if fs4::available_space(&dir).unwrap_or(u64::MAX) < keep {
                out.flush().await.map_err(e)?;
                return Ok(End::Failed("The laptop is nearly full, so this stopped.".into()));
            }
        }
    }
    out.flush().await.map_err(e)?;
    out.get_ref().sync_all().await.map_err(e)?;
    drop(out);
    if total > 0 && done != total {
        return Ok(End::Again("The video came through incomplete.".into()));
    }
    let to = dir.join(format!("{lesson}.{}", extension(url)));
    let mut c = s.db.lock();
    // The course may have been removed while the last piece arrived.
    let tx = c.transaction().map_err(e)?;
    if tx.execute("DELETE FROM job WHERE id=?1", [job]).map_err(e)? == 0 {
        drop(tx);
        let _ = std::fs::remove_file(&part);
        return Ok(End::Stopped);
    }
    std::fs::rename(&part, &to).map_err(e)?;
    tx.execute("UPDATE lesson SET saved_path=?2,saved_label=?3,saved_bytes=?4 WHERE id=?1", params![lesson, to.to_string_lossy(), label, done as i64]).map_err(e)?;
    tx.commit().map_err(e)?;
    Ok(End::Done)
}

fn note(s: &Shared, job: i64, done: u64) {
    let _ = s.db.lock().execute("UPDATE job SET done=?2 WHERE id=?1", params![job, done as i64]);
}

fn keep_free(c: &Connection) -> u64 {
    crate::db::setting(c, "keepFree").and_then(|v| v.parse::<u64>().ok()).unwrap_or(10) * GB
}

pub fn cancel(s: &Shared, job: i64) -> Res<()> {
    s.db.lock().execute("DELETE FROM job WHERE id=?1", [job]).map_err(e)?;
    let _ = s.current.compare_exchange(job, 0, Ordering::Relaxed, Ordering::Relaxed);
    let _ = std::fs::remove_file(s.dir.join("videos").join(format!("{job}.part")));
    Ok(())
}

/// Deletes only files this app saved itself, never the person's own folders.
pub fn remove_saved(c: &Connection, dir: &Path, lessons: &[i64]) -> Res<()> {
    let videos = dir.join("videos");
    for id in lessons {
        let p: Option<String> = c.query_row("SELECT saved_path FROM lesson WHERE id=?1", [id], |r| r.get(0)).optional().map_err(e)?.flatten();
        let Some(p) = p else { continue };
        let p = Path::new(&p);
        if p.parent() == Some(videos.as_path()) {
            match std::fs::remove_file(p) {
                Ok(()) => {}
                Err(x) if x.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("That video is open right now. Close it and try again.".into()),
            }
        }
        c.execute("UPDATE lesson SET saved_path=NULL,saved_label=NULL,saved_bytes=0 WHERE id=?1", [id]).map_err(e)?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Storage {
    pub total: u64,
    pub free: u64,
    pub courses: i64,
}

pub fn storage(s: &Shared) -> Res<Storage> {
    let courses = s.db.lock().query_row("SELECT ifnull(sum(saved_bytes),0) FROM lesson", [], |r| r.get(0)).map_err(e)?;
    Ok(Storage { total: fs4::total_space(&s.dir).map_err(e)?, free: fs4::available_space(&s.dir).map_err(e)?, courses })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_a_sensible_size() {
        let v = |l: &str, h| Variant { label: l.into(), height: h, url: String::new(), bytes: 0 };
        let all = [v("1080p", 1080), v("576p", 576), v("360p", 360), v("Audio only", 0)];
        assert_eq!(choose(&all, "720p").unwrap().label, "576p");
        assert_eq!(choose(&all, "480p").unwrap().label, "360p");
        assert_eq!(choose(&all, "240p").unwrap().label, "360p");
        assert_eq!(choose(&all, "Audio only").unwrap().label, "Audio only");
        assert_eq!(choose(&[v("Original", 0)], "480p").unwrap().label, "Original");
    }
}
