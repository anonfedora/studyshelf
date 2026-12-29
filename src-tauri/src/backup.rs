//! Exporting and importing the whole library as one file: a database copy, with the
//! AI and YouTube keys taken out, plus the covers and photos it points to. Saved videos
//! are left out, since they're large and can always be saved again.
//!
//! The file is a small format of our own, not a zip: a 4-byte mark, a format number,
//! then one entry after another, each a kind byte, a name and its bytes. That keeps
//! the app from needing a compression library it doesn't otherwise use.

use crate::db::{e, now, Res};
use crate::keys::SECRET_SETTINGS;
use crate::study;
use crate::Shared;
use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

const MAGIC: &[u8; 4] = b"SSBK";
const FORMAT_VERSION: u32 = 1;

struct Parsed {
    db: Vec<u8>,
    /// (folder, file name, bytes)
    files: Vec<(&'static str, String, Vec<u8>)>,
}

fn write_entry(out: &mut Vec<u8>, kind: u8, name: &str, data: &[u8]) {
    out.push(kind);
    out.extend((name.len() as u16).to_le_bytes());
    out.extend(name.as_bytes());
    out.extend((data.len() as u64).to_le_bytes());
    out.extend(data);
}

fn read(buf: &[u8], at: &mut usize, n: usize) -> Res<std::ops::Range<usize>> {
    if *at + n > buf.len() {
        return Err("That backup is damaged or incomplete.".into());
    }
    let r = *at..*at + n;
    *at += n;
    Ok(r)
}

fn parse(bytes: &[u8]) -> Res<Parsed> {
    if bytes.len() < 8 || &bytes[0..4] != MAGIC {
        return Err("That doesn't look like a StudyShelf backup.".into());
    }
    if u32::from_le_bytes(bytes[4..8].try_into().unwrap()) != FORMAT_VERSION {
        return Err("This backup was made by a version of StudyShelf that doesn't match, and can't be read.".into());
    }
    let mut at = 8;
    let (mut db, mut files) = (None, Vec::new());
    while at < bytes.len() {
        let kind = bytes[read(bytes, &mut at, 1)?][0];
        let nlen = u16::from_le_bytes(bytes[read(bytes, &mut at, 2)?].try_into().unwrap()) as usize;
        let name = String::from_utf8(bytes[read(bytes, &mut at, nlen)?].to_vec()).map_err(e)?;
        let dlen = u64::from_le_bytes(bytes[read(bytes, &mut at, 8)?].try_into().unwrap()) as usize;
        let data = bytes[read(bytes, &mut at, dlen)?].to_vec();
        match kind {
            0 if db.is_none() => db = Some(data),
            1 | 2 if study::safe_name(&name) => files.push((if kind == 1 { "covers" } else { "photos" }, name, data)),
            _ => return Err("That backup is damaged.".into()),
        }
    }
    Ok(Parsed { db: db.ok_or("That backup has no library in it.")?, files })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub learners: i64,
    pub courses: i64,
    pub lessons: i64,
    pub docs: i64,
    pub decks: i64,
    pub cover_files: i64,
    pub photo_files: i64,
}

/// Checks the file and reports what's inside, without changing anything on disk.
pub fn inspect(bytes: &[u8]) -> Res<Manifest> {
    let p = parse(bytes)?;
    let tmp = std::env::temp_dir().join(format!("studyshelf-inspect-{}-{}.db", now(), std::process::id()));
    std::fs::write(&tmp, &p.db).map_err(e)?;
    let result = (|| -> Res<Manifest> {
        let c = Connection::open(&tmp).map_err(e)?;
        crate::db::setup(&c).map_err(e)?;
        let ok: String = c.query_row("PRAGMA quick_check(1)", [], |r| r.get(0)).map_err(e)?;
        if ok != "ok" {
            return Err("That backup's library looks damaged.".into());
        }
        let one = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0)).map_err(e);
        Ok(Manifest {
            learners: one("SELECT count(*) FROM learner")?,
            courses: one("SELECT count(*) FROM course")?,
            lessons: one("SELECT count(*) FROM lesson")?,
            docs: one("SELECT count(*) FROM doc")?,
            decks: one("SELECT count(*) FROM deck")?,
            cover_files: p.files.iter().filter(|(f, _, _)| *f == "covers").count() as i64,
            photo_files: p.files.iter().filter(|(f, _, _)| *f == "photos").count() as i64,
        })
    })();
    let _ = std::fs::remove_file(&tmp);
    result
}

/// Builds the backup file. Returns it with the number of saved-video bytes left out of it.
pub fn export(c: &Connection, dir: &Path) -> Res<(Vec<u8>, i64)> {
    let tmp = dir.join(format!("studyshelf-export-{}.db", now()));
    let _ = std::fs::remove_file(&tmp);
    c.execute("VACUUM INTO ?1", [tmp.to_string_lossy()]).map_err(e)?;
    let result = (|| -> Res<Vec<u8>> {
        let copy = Connection::open(&tmp).map_err(e)?;
        for k in SECRET_SETTINGS {
            copy.execute("DELETE FROM setting WHERE key=?1", [k]).map_err(e)?;
        }
        // A plain DELETE leaves the old bytes sitting in freed pages; VACUUM rewrites
        // the file from scratch so a removed key can't be found in it by any means.
        copy.execute_batch("VACUUM;").map_err(e)?;
        drop(copy);
        let db_bytes = std::fs::read(&tmp).map_err(e)?;
        let mut out = Vec::new();
        out.extend(MAGIC);
        out.extend(FORMAT_VERSION.to_le_bytes());
        write_entry(&mut out, 0, "studyshelf.db", &db_bytes);
        for (kind, folder) in [(1u8, "covers"), (2u8, "photos")] {
            for f in std::fs::read_dir(dir.join(folder)).into_iter().flatten().flatten() {
                let name = f.file_name().to_string_lossy().to_string();
                if f.file_type().is_ok_and(|t| t.is_file()) && study::safe_name(&name) {
                    write_entry(&mut out, kind, &name, &std::fs::read(f.path()).map_err(e)?);
                }
            }
        }
        Ok(out)
    })();
    let _ = std::fs::remove_file(&tmp);
    let saved: i64 = c.query_row("SELECT ifnull(sum(saved_bytes),0) FROM lesson", [], |r| r.get(0)).map_err(e)?;
    Ok((result?, saved))
}

fn valid_library(path: &Path) -> bool {
    Connection::open(path).is_ok_and(|c| {
        crate::db::setup(&c).is_ok() && c.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)).is_ok_and(|x| x == "ok")
    })
}

fn remove_db_files(dir: &Path) {
    for ext in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(dir.join(format!("studyshelf.db{ext}")));
    }
}

/// Replaces the current library with the one in `bytes`. The current library is backed up
/// first; if anything here fails, that backup is put back and the old library keeps running.
pub fn import(s: &Shared, bytes: &[u8]) -> Res<()> {
    let p = parse(bytes)?;
    let incoming = s.dir.join("studyshelf-import-incoming.db");
    std::fs::write(&incoming, &p.db).map_err(e)?;
    if !valid_library(&incoming) {
        let _ = std::fs::remove_file(&incoming);
        return Err("That backup's library looks damaged.".into());
    }

    let mut c = s.db.lock();
    let before = s.dir.join(format!("studyshelf-before-import-{}.db", now()));
    c.execute("VACUUM INTO ?1", [before.to_string_lossy()]).map_err(e)?;

    let result: Res<()> = (|| {
        // The live connection is dropped first, so its file can be replaced on every platform.
        *c = Connection::open_in_memory().map_err(e)?;
        remove_db_files(&s.dir);
        std::fs::rename(&incoming, s.dir.join("studyshelf.db")).map_err(e)?;
        for (folder, name, data) in &p.files {
            let dir = s.dir.join(folder);
            std::fs::create_dir_all(&dir).map_err(e)?;
            std::fs::write(dir.join(name), data).map_err(e)?;
        }
        let fresh = crate::db::open(&s.dir)?;
        fresh.execute_batch(
            "UPDATE lesson SET saved_path=NULL, saved_label=NULL, saved_bytes=0;
             UPDATE course SET needs_folder=1 WHERE source='folder';",
        ).map_err(e)?;
        *c = fresh;
        Ok(())
    })();

    if let Err(err) = result {
        remove_db_files(&s.dir);
        let _ = std::fs::copy(&before, s.dir.join("studyshelf.db"));
        *c = crate::db::open(&s.dir).unwrap_or_else(|_| Connection::open_in_memory().unwrap());
        return Err(format!("The import didn't finish, so your old library was put back. {err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn shared(name: &str) -> Shared {
        let dir = std::env::temp_dir().join(format!("studyshelf-backup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let c = db::open(&dir).unwrap();
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        Shared {
            db: parking_lot::Mutex::new(c), dir, ai: http.clone(), http, token: "t".into(),
            paused: std::sync::atomic::AtomicBool::new(false), current: std::sync::atomic::AtomicI64::new(0),
            wake: tokio::sync::Notify::new(), app: None, pending_import: parking_lot::Mutex::new(None), pending_folder: parking_lot::Mutex::new(None),
        }
    }

    fn seed(s: &Shared) -> i64 {
        let mut c = s.db.lock();
        db::set_setting(&c, "youtubeKey", "secret-yt").unwrap();
        db::set_setting(&c, "aiKey", "secret-ai").unwrap();
        std::fs::create_dir_all(s.dir.join("covers")).unwrap();
        std::fs::write(s.dir.join("covers/a.jpg"), b"cover").unwrap();
        let l = crate::sources::NewLesson { title: "One".into(), kind: "video".into(), url: "u".into(), duration: 0.0, variants: vec![], bytes: 0 };
        let id = db::create_course(&mut c, &db::NewCourse { title: "Folder course", source: "folder", url: "/old/path", cover: "art:0", cover_credit: None, collection: "", licence: None }, &[l]).unwrap();
        let lesson = db::lessons(&c, 1, id).unwrap()[0].id;
        c.execute("UPDATE lesson SET saved_path='/old/path/one.mp4', saved_label='480p', saved_bytes=123 WHERE id=?1", [lesson]).unwrap();
        id
    }

    #[test]
    fn export_strips_keys_and_import_round_trips_without_losing_anything() {
        let s = shared("roundtrip");
        seed(&s);
        let (bytes, saved) = export(&s.db.lock(), &s.dir).unwrap();
        assert_eq!(saved, 123);

        let m = inspect(&bytes).unwrap();
        assert_eq!((m.learners, m.courses, m.lessons, m.cover_files), (1, 1, 1, 1));

        let other = shared("imported");
        import(&other, &bytes).unwrap();
        let c = other.db.lock();
        assert_eq!(db::setting(&c, "youtubeKey"), None, "keys never leave with the export");
        assert_eq!(db::setting(&c, "aiKey"), None);
        let k = db::courses(&c, 1).unwrap();
        assert_eq!(k[0].title, "Folder course");
        let l = db::lessons(&c, 1, k[0].id).unwrap();
        assert!(!l[0].saved, "a saved video's path doesn't carry over to another computer");
        let needs: bool = c.query_row("SELECT needs_folder FROM course WHERE id=?1", [k[0].id], |r| r.get(0)).unwrap();
        assert!(needs, "a folder course is flagged so it can be relinked");
        assert!(other.dir.join("covers/a.jpg").exists());
        let _ = std::fs::remove_dir_all(&s.dir);
        let _ = std::fs::remove_dir_all(&other.dir);
    }

    #[test]
    fn export_never_keeps_the_key_in_the_file_itself() {
        let s = shared("nokey");
        seed(&s);
        let (bytes, _) = export(&s.db.lock(), &s.dir).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("secret-yt"));
        assert!(!String::from_utf8_lossy(&bytes).contains("secret-ai"));
        let _ = std::fs::remove_dir_all(&s.dir);
    }

    #[test]
    fn a_damaged_file_is_refused_without_touching_anything() {
        for bad in [&b""[..], b"not a backup", &{ let mut v = MAGIC.to_vec(); v.extend(99u32.to_le_bytes()); v }] {
            assert!(inspect(bad).is_err());
        }
        let s = shared("refuse");
        seed(&s);
        let before = db::courses(&s.db.lock(), 1).unwrap();
        // A container that parses but whose embedded database is garbage.
        let mut bytes = Vec::new();
        bytes.extend(MAGIC);
        bytes.extend(FORMAT_VERSION.to_le_bytes());
        write_entry(&mut bytes, 0, "studyshelf.db", b"not a real database");
        assert!(import(&s, &bytes).is_err());
        assert_eq!(db::courses(&s.db.lock(), 1).unwrap().len(), before.len(), "the old library is untouched when import fails");
        let _ = std::fs::remove_dir_all(&s.dir);
    }
}
