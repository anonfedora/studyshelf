//! Everything StudyShelf remembers lives in one SQLite file.
//! Functions here take a plain `Connection`, so they can be tested without a window.

use crate::sources::{NewLesson, Variant};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::path::Path;

pub type Res<T> = Result<T, String>;

pub fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

pub(crate) const SCHEMA: &str = r#"
CREATE TABLE learner(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO learner(name) VALUES('Me');
CREATE TABLE course(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL, url TEXT NOT NULL,
  cover TEXT NOT NULL, cover_credit TEXT, collection TEXT NOT NULL DEFAULT '',
  licence TEXT, quality TEXT, created_at INTEGER NOT NULL, refreshed_at INTEGER NOT NULL);
CREATE TABLE lesson(
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, url TEXT NOT NULL,
  duration REAL NOT NULL DEFAULT 0, variants TEXT NOT NULL DEFAULT '[]',
  saved_path TEXT, saved_label TEXT, saved_bytes INTEGER NOT NULL DEFAULT 0);
CREATE INDEX lesson_course ON lesson(course_id, pos);
CREATE TABLE progress(
  learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES lesson(id) ON DELETE CASCADE,
  position REAL NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY(learner_id, lesson_id)) WITHOUT ROWID;
CREATE TABLE note(
  id INTEGER PRIMARY KEY, learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES lesson(id) ON DELETE CASCADE, at REAL NOT NULL, text TEXT NOT NULL);
CREATE TABLE question(
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lesson(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', options TEXT NOT NULL, answer INTEGER NOT NULL,
  why TEXT NOT NULL DEFAULT '', at REAL);
CREATE TABLE answer(
  id INTEGER PRIMARY KEY, learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES question(id) ON DELETE CASCADE, correct INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE watch(
  learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE, day TEXT NOT NULL,
  seconds REAL NOT NULL, PRIMARY KEY(learner_id, day)) WITHOUT ROWID;
CREATE TABLE job(
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL UNIQUE REFERENCES lesson(id) ON DELETE CASCADE,
  label TEXT NOT NULL, url TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'queued', error TEXT, etag TEXT);
CREATE TABLE setting(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

CREATE VIRTUAL TABLE find USING fts5(text, kind UNINDEXED, ref UNINDEXED, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
CREATE TRIGGER lesson_ai AFTER INSERT ON lesson BEGIN INSERT INTO find(text,kind,ref) VALUES(new.title,'lesson',new.id); END;
CREATE TRIGGER lesson_au AFTER UPDATE OF title ON lesson BEGIN UPDATE find SET text=new.title WHERE kind='lesson' AND ref=new.id; END;
CREATE TRIGGER lesson_ad AFTER DELETE ON lesson BEGIN DELETE FROM find WHERE kind='lesson' AND ref=old.id; END;
CREATE TRIGGER course_ai AFTER INSERT ON course BEGIN INSERT INTO find(text,kind,ref) VALUES(new.title,'course',new.id); END;
CREATE TRIGGER course_au AFTER UPDATE OF title ON course BEGIN UPDATE find SET text=new.title WHERE kind='course' AND ref=new.id; END;
CREATE TRIGGER course_ad AFTER DELETE ON course BEGIN DELETE FROM find WHERE kind='course' AND ref=old.id; END;
CREATE TRIGGER note_ai AFTER INSERT ON note BEGIN INSERT INTO find(text,kind,ref) VALUES(new.text,'note',new.id); END;
CREATE TRIGGER note_ad AFTER DELETE ON note BEGIN DELETE FROM find WHERE kind='note' AND ref=old.id; END;
PRAGMA user_version=1;
"#;

pub fn setup(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
         PRAGMA cache_size=-4000; PRAGMA temp_store=MEMORY; PRAGMA recursive_triggers=ON;",
    )?;
    let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if v == 0 {
        c.execute_batch(&format!("BEGIN;{SCHEMA}COMMIT;"))?;
    }
    if v < 2 {
        crate::study::upgrade(c)?;
    }
    if v < 3 {
        crate::study::upgrade_pictures(c)?;
    }
    if v < 4 {
        crate::study::upgrade_backup(c)?;
    }
    if v < 5 {
        crate::study::upgrade_folder_bytes(c)?;
    }
    if v < 6 {
        crate::study::upgrade_skills(c)?;
    }
    if v < 7 {
        crate::study::upgrade_streak(c)?;
    }
    // A download that was running when the app closed simply carries on.
    c.execute("UPDATE job SET state='queued' WHERE state='running'", [])?;
    Ok(())
}

/// Opens the library. If the file is damaged, it is set aside and the last daily copy is used.
pub fn open(dir: &Path) -> Res<Connection> {
    let main = dir.join("studyshelf.db");
    let copy = dir.join("studyshelf-backup.db");
    let attempt = |p: &Path| -> rusqlite::Result<Connection> {
        let c = Connection::open(p)?;
        // Keep the library as it was before an update changes how it is stored.
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let before = dir.join(format!("studyshelf-before-update-{v}.db"));
        if (1..crate::study::VERSION).contains(&v) && !before.exists() {
            c.execute("VACUUM INTO ?1", [before.to_string_lossy()])?;
        }
        setup(&c)?;
        let ok: String = c.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        if ok == "ok" {
            Ok(c)
        } else {
            Err(rusqlite::Error::InvalidQuery)
        }
    };
    let c = match attempt(&main) {
        Ok(c) => c,
        Err(err) => {
            let damaged = matches!(&err, rusqlite::Error::InvalidQuery)
                || matches!(err.sqlite_error_code(), Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt));
            if !damaged {
                return Err(format!("The library couldn't be opened: {err}"));
            }
            let stamp = now();
            for ext in ["", "-wal", "-shm"] {
                let from = dir.join(format!("studyshelf.db{ext}"));
                if from.exists() {
                    std::fs::rename(&from, dir.join(format!("damaged-{stamp}.db{ext}"))).map_err(e)?;
                }
            }
            if copy.exists() {
                std::fs::copy(&copy, &main).map_err(e)?;
            }
            attempt(&main).map_err(e)?
        }
    };
    let old = std::fs::metadata(&copy)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_none_or(|d| d.as_secs() > 86_400);
    if old {
        // Write beside the old copy first, so there is always one good copy.
        let tmp = dir.join("studyshelf-backup.tmp");
        let _ = std::fs::remove_file(&tmp);
        if c.execute("VACUUM INTO ?1", [tmp.to_string_lossy()]).is_ok() {
            let _ = std::fs::rename(&tmp, &copy);
        }
    }
    Ok(c)
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

#[derive(Serialize)]
pub struct Learner {
    pub id: i64,
    pub name: String,
}

pub fn learners(c: &Connection) -> Res<Vec<Learner>> {
    all(c, "SELECT id,name FROM learner ORDER BY id", [], |r| Ok(Learner { id: r.get(0)?, name: r.get(1)? }))
}

pub fn all<T, P: rusqlite::Params>(c: &Connection, sql: &str, p: P, f: impl FnMut(&Row) -> rusqlite::Result<T>) -> Res<Vec<T>> {
    let mut s = c.prepare_cached(sql).map_err(e)?;
    let rows = s.query_map(p, f).map_err(e)?.collect::<Result<Vec<_>, _>>().map_err(e)?;
    Ok(rows)
}

pub fn setting(c: &Connection, key: &str) -> Option<String> {
    c.query_row("SELECT value FROM setting WHERE key=?1", [key], |r| r.get(0)).optional().ok().flatten()
}

pub fn set_setting(c: &Connection, key: &str, value: &str) -> Res<()> {
    c.execute("INSERT INTO setting VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [key, value]).map_err(e)?;
    Ok(())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    pub id: i64,
    pub title: String,
    pub source: String,
    pub url: String,
    pub cover: String,
    pub cover_credit: Option<String>,
    pub collection: String,
    pub licence: Option<String>,
    pub quality: Option<String>,
    pub refreshed_at: i64,
    pub needs_folder: bool,
    pub lessons: i64,
    pub done: i64,
    pub saved: i64,
    pub saved_bytes: i64,
    pub right: i64,
    pub answered: i64,
    pub last_at: i64,
}

const COURSE_SQL: &str = "SELECT c.id,c.title,c.source,c.url,c.cover,c.cover_credit,c.collection,c.licence,c.quality,c.refreshed_at,c.needs_folder,
 (SELECT count(*) FROM lesson l WHERE l.course_id=c.id),
 (SELECT count(*) FROM lesson l JOIN progress p ON p.lesson_id=l.id WHERE l.course_id=c.id AND p.learner_id=?1 AND p.done=1),
 (SELECT count(*) FROM lesson l WHERE l.course_id=c.id AND l.saved_path IS NOT NULL),
 (SELECT ifnull(sum(saved_bytes),0) FROM lesson l WHERE l.course_id=c.id),
 (SELECT ifnull(sum(a.correct),0) FROM answer a JOIN question q ON q.id=a.question_id JOIN lesson l ON l.id=q.lesson_id WHERE l.course_id=c.id AND a.learner_id=?1),
 (SELECT count(*) FROM answer a JOIN question q ON q.id=a.question_id JOIN lesson l ON l.id=q.lesson_id WHERE l.course_id=c.id AND a.learner_id=?1),
 (SELECT ifnull(max(p.updated_at),0) FROM lesson l JOIN progress p ON p.lesson_id=l.id WHERE l.course_id=c.id AND p.learner_id=?1) AS last_at
 FROM course c";

fn course_row(r: &Row) -> rusqlite::Result<Course> {
    Ok(Course {
        id: r.get(0)?, title: r.get(1)?, source: r.get(2)?, url: r.get(3)?, cover: r.get(4)?, cover_credit: r.get(5)?,
        collection: r.get(6)?, licence: r.get(7)?, quality: r.get(8)?, refreshed_at: r.get(9)?, needs_folder: r.get(10)?, lessons: r.get(11)?,
        done: r.get(12)?, saved: r.get(13)?, saved_bytes: r.get(14)?, right: r.get(15)?, answered: r.get(16)?, last_at: r.get(17)?,
    })
}

/// Checks whether each folder course's folder can still be found, since it may have been
/// moved or renamed outside the app. Just looks for the folder itself, not every file in it.
pub fn check_folders(c: &Connection) -> Res<()> {
    let rows: Vec<(i64, String, bool)> = all(c, "SELECT id,url,needs_folder FROM course WHERE source='folder'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    for (id, url, needs) in rows {
        let missing = !Path::new(&url).is_dir();
        if missing != needs {
            c.execute("UPDATE course SET needs_folder=?2 WHERE id=?1", params![id, missing]).map_err(e)?;
        }
    }
    Ok(())
}

pub fn courses(c: &Connection, learner: i64) -> Res<Vec<Course>> {
    check_folders(c)?;
    all(c, &format!("{COURSE_SQL} ORDER BY last_at DESC, c.id DESC"), [learner], course_row)
}

pub fn course(c: &Connection, learner: i64, id: i64) -> Res<Course> {
    c.query_row(&format!("{COURSE_SQL} WHERE c.id=?2"), [learner, id], course_row).map_err(|_| "That course is no longer here.".into())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Lesson {
    pub id: i64,
    pub course_id: i64,
    pub pos: i64,
    pub title: String,
    pub kind: String,
    pub url: String,
    pub duration: f64,
    pub variants: Vec<Variant>,
    pub saved: bool,
    pub saved_label: Option<String>,
    pub saved_bytes: i64,
    pub position: f64,
    pub done: bool,
    pub questions: i64,
}

const LESSON_SQL: &str = "SELECT l.id,l.course_id,l.pos,l.title,l.kind,l.url,l.duration,l.variants,l.saved_path IS NOT NULL,l.saved_label,l.saved_bytes,
 ifnull(p.position,0),ifnull(p.done,0),(SELECT count(*) FROM question q WHERE q.lesson_id=l.id)
 FROM lesson l LEFT JOIN progress p ON p.lesson_id=l.id AND p.learner_id=?1";

fn lesson_row(r: &Row) -> rusqlite::Result<Lesson> {
    let v: String = r.get(7)?;
    Ok(Lesson {
        id: r.get(0)?, course_id: r.get(1)?, pos: r.get(2)?, title: r.get(3)?, kind: r.get(4)?, url: r.get(5)?, duration: r.get(6)?,
        variants: serde_json::from_str(&v).unwrap_or_default(), saved: r.get(8)?, saved_label: r.get(9)?, saved_bytes: r.get(10)?,
        position: r.get(11)?, done: r.get(12)?, questions: r.get(13)?,
    })
}

pub fn lessons(c: &Connection, learner: i64, course: i64) -> Res<Vec<Lesson>> {
    all(c, &format!("{LESSON_SQL} WHERE l.course_id=?2 ORDER BY l.pos"), [learner, course], lesson_row)
}

/// The lesson to open next: the one watched last if unfinished, otherwise the first unfinished one.
pub fn resume(c: &Connection, learner: i64, course: i64) -> Res<Option<Lesson>> {
    let last = c
        .query_row(&format!("{LESSON_SQL} WHERE l.course_id=?2 AND p.updated_at IS NOT NULL ORDER BY p.updated_at DESC, l.pos DESC LIMIT 1"), [learner, course], lesson_row)
        .optional().map_err(e)?;
    if let Some(l) = &last {
        if !l.done {
            return Ok(last);
        }
    }
    let after = last.as_ref().map_or(-1, |l| l.pos);
    let next = c
        .query_row(&format!("{LESSON_SQL} WHERE l.course_id=?2 AND ifnull(p.done,0)=0 ORDER BY l.pos<=?3, l.pos LIMIT 1"), [learner, course, after], lesson_row)
        .optional().map_err(e)?;
    Ok(next.or(last))
}

pub struct NewCourse<'a> {
    pub title: &'a str,
    pub source: &'a str,
    pub url: &'a str,
    pub cover: &'a str,
    pub cover_credit: Option<&'a str>,
    pub collection: &'a str,
    pub licence: Option<&'a str>,
}

pub fn create_course(c: &mut Connection, n: &NewCourse, lessons: &[NewLesson]) -> Res<i64> {
    if n.title.trim().is_empty() {
        return Err("Give the course a name.".into());
    }
    if lessons.is_empty() {
        return Err("This course has no lessons yet.".into());
    }
    let tx = c.transaction().map_err(e)?;
    tx.execute(
        "INSERT INTO course(title,source,url,cover,cover_credit,collection,licence,created_at,refreshed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)",
        params![n.title.trim(), n.source, n.url, n.cover, n.cover_credit, n.collection.trim(), n.licence, now()],
    ).map_err(e)?;
    let id = tx.last_insert_rowid();
    for (i, l) in lessons.iter().enumerate() {
        add_lesson(&tx, id, i as i64, l)?;
    }
    tx.commit().map_err(e)?;
    Ok(id)
}

fn add_lesson(c: &Connection, course: i64, pos: i64, l: &NewLesson) -> Res<()> {
    c.prepare_cached("INSERT INTO lesson(course_id,pos,title,kind,url,duration,variants,bytes) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)").map_err(e)?
        .execute(params![course, pos, l.title, l.kind, l.url, l.duration, serde_json::to_string(&l.variants).map_err(e)?, l.bytes]).map_err(e)?;
    Ok(())
}

/// Brings in new titles and lessons without touching progress, notes or saved files.
pub fn refresh_course(c: &mut Connection, id: i64, fresh: &[NewLesson]) -> Res<()> {
    let tx = c.transaction().map_err(e)?;
    let mut next: i64 = tx.query_row("SELECT ifnull(max(pos),-1)+1 FROM lesson WHERE course_id=?1", [id], |r| r.get(0)).map_err(e)?;
    for l in fresh {
        let n = tx.execute("UPDATE lesson SET title=?3,duration=?4 WHERE course_id=?1 AND url=?2", params![id, l.url, l.title, l.duration]).map_err(e)?;
        if n == 0 {
            add_lesson(&tx, id, next, l)?;
            next += 1;
        }
    }
    tx.execute("UPDATE course SET refreshed_at=?2 WHERE id=?1", [id, now()]).map_err(e)?;
    tx.commit().map_err(e)
}

/// Points a folder course at its folder's new location. Only each matched lesson's path
/// changes; progress, notes and questions are untouched, and a lesson that wasn't found
/// just keeps pointing at the old path.
pub fn relink_folder(c: &mut Connection, course: i64, new_root: &str, matched: &[crate::sources::Relinked]) -> Res<()> {
    let tx = c.transaction().map_err(e)?;
    for m in matched {
        tx.execute("UPDATE lesson SET url=?2,bytes=?3 WHERE id=?1", params![m.lesson_id, m.url, m.bytes]).map_err(e)?;
    }
    tx.execute("UPDATE course SET url=?2,needs_folder=0 WHERE id=?1", params![course, new_root]).map_err(e)?;
    tx.commit().map_err(e)
}

/// `watched` is the seconds of video actually played since the last save.
pub fn save_progress(c: &Connection, learner: i64, lesson: i64, position: f64, duration: f64, watched: f64, day: &str) -> Res<bool> {
    let ok = |x: f64| if x.is_finite() && x > 0.0 { x } else { 0.0 };
    let (position, duration, watched) = (ok(position), ok(duration), ok(watched).min(120.0));
    let finished = duration > 30.0 && position >= duration * 0.95;
    c.prepare_cached(
        "INSERT INTO progress VALUES(?1,?2,?3,?4,?5) ON CONFLICT(learner_id,lesson_id) DO UPDATE SET
         position=excluded.position, done=max(done,excluded.done), updated_at=excluded.updated_at").map_err(e)?
        .execute(params![learner, lesson, position, finished, now()]).map_err(e)?;
    if duration > 0.0 {
        c.prepare_cached("UPDATE lesson SET duration=?2 WHERE id=?1 AND abs(duration-?2)>1").map_err(e)?.execute(params![lesson, duration]).map_err(e)?;
    }
    if watched > 0.0 {
        c.prepare_cached("INSERT INTO watch VALUES(?1,?2,?3) ON CONFLICT(learner_id,day) DO UPDATE SET seconds=seconds+excluded.seconds").map_err(e)?
            .execute(params![learner, day, watched]).map_err(e)?;
    }
    if finished {
        bump_streak(c, learner, day)?;
    }
    Ok(finished)
}

pub fn set_done(c: &Connection, learner: i64, lesson: i64, done: bool) -> Res<()> {
    c.execute("INSERT INTO progress VALUES(?1,?2,0,?3,?4) ON CONFLICT(learner_id,lesson_id) DO UPDATE SET done=excluded.done, updated_at=excluded.updated_at",
        params![learner, lesson, done, now()]).map_err(e)?;
    if done {
        bump_streak(c, learner, &today())?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Streak {
    pub current: i64,
    pub longest: i64,
}

/// Whether `day` is the calendar day right after `prev` ("" never is, so a learner's first
/// completion, or one after a gap, always starts a fresh streak of 1).
fn is_day_after(prev: &str, day: &str) -> bool {
    let Ok(prev) = chrono::NaiveDate::parse_from_str(prev, "%Y-%m-%d") else { return false };
    let Ok(day) = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d") else { return false };
    day == prev + chrono::Duration::days(1)
}

/// Counts a day towards a learner's streak. Finishing several lessons on the same day
/// only counts once; a day missed breaks the streak back down to 1 on the next one.
fn bump_streak(c: &Connection, learner: i64, day: &str) -> Res<Streak> {
    let row: Option<(i64, i64, String)> = c
        .query_row("SELECT current, longest, last_day FROM streak WHERE learner_id=?1", [learner], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional().map_err(e)?;
    let (prev_current, prev_longest, last_day) = row.unwrap_or_default();
    if last_day == day {
        return Ok(Streak { current: prev_current, longest: prev_longest });
    }
    let current = if is_day_after(&last_day, day) { prev_current + 1 } else { 1 };
    let longest = prev_longest.max(current);
    c.execute(
        "INSERT INTO streak VALUES(?1,?2,?3,?4) ON CONFLICT(learner_id) DO UPDATE SET
         current=excluded.current, longest=excluded.longest, last_day=excluded.last_day",
        params![learner, current, longest, day],
    ).map_err(e)?;
    Ok(Streak { current, longest })
}

/// The streak to show the learner: 0 if a day was missed since the last completion,
/// without waiting for a new completion to notice.
pub fn streak(c: &Connection, learner: i64, today: &str) -> Res<Streak> {
    let row: Option<(i64, i64, String)> = c
        .query_row("SELECT current, longest, last_day FROM streak WHERE learner_id=?1", [learner], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional().map_err(e)?;
    let Some((current, longest, last_day)) = row else { return Ok(Streak { current: 0, longest: 0 }) };
    let current = if last_day == today || is_day_after(&last_day, today) { current } else { 0 };
    Ok(Streak { current, longest })
}

/// A saved video may go once everyone who started the lesson has finished it.
pub fn finished_by_all(c: &Connection, lesson: i64) -> Res<bool> {
    c.query_row("SELECT count(*)>0 AND min(done)=1 FROM progress WHERE lesson_id=?1", [lesson], |r| r.get::<_, Option<bool>>(0))
        .map(|x| x.unwrap_or(false)).map_err(e)
}

#[derive(Serialize)]
pub struct Note {
    pub id: i64,
    pub at: f64,
    pub text: String,
}

pub fn notes(c: &Connection, learner: i64, lesson: i64) -> Res<Vec<Note>> {
    all(c, "SELECT id,at,text FROM note WHERE learner_id=?1 AND lesson_id=?2 ORDER BY at,id", [learner, lesson], |r| {
        Ok(Note { id: r.get(0)?, at: r.get(1)?, text: r.get(2)? })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: i64,
    /// mcq, tf or gap
    pub kind: String,
    pub prompt: String,
    pub code: String,
    pub options: Vec<String>,
    pub answer: i64,
    pub why: String,
    pub at: Option<f64>,
    pub page: Option<i64>,
    pub doc_id: Option<i64>,
    pub picture: Option<String>,
    /// Shown with the answer, for example with its labels uncovered
    pub picture_after: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Practice {
    pub lesson_id: i64,
    pub lesson: String,
    pub course_id: i64,
    pub course: String,
    pub cover: String,
    pub questions: i64,
    pub answered: i64,
    pub right: i64,
}

/// Every lesson with questions, with the learner's latest answer to each question.
pub fn practice(c: &Connection, learner: i64) -> Res<Vec<Practice>> {
    all(c, "SELECT l.id,l.title,k.id,k.title,k.cover,count(q.id),count(a.correct),ifnull(sum(a.correct),0)
        FROM question q JOIN lesson l ON l.id=q.lesson_id JOIN course k ON k.id=l.course_id
        LEFT JOIN answer a ON a.id=(SELECT max(id) FROM answer WHERE question_id=q.id AND learner_id=?1)
        GROUP BY l.id ORDER BY count(a.correct)=count(q.id), k.title, l.pos", [learner], |r| {
        Ok(Practice { lesson_id: r.get(0)?, lesson: r.get(1)?, course_id: r.get(2)?, course: r.get(3)?, cover: r.get(4)?, questions: r.get(5)?, answered: r.get(6)?, right: r.get(7)? })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub kind: String,
    pub text: String,
    pub course_id: Option<i64>,
    pub course: Option<String>,
    pub lesson_id: Option<i64>,
    pub doc_id: Option<i64>,
    pub pos: Option<i64>,
    pub at: Option<f64>,
}

/// Turns what was typed into a safe prefix query: `own rust` finds "Ownership in Rust".
fn fts_query(q: &str) -> String {
    q.split(|ch: char| !ch.is_alphanumeric()).filter(|w| !w.is_empty()).map(|w| format!("\"{w}\"*")).collect::<Vec<_>>().join(" ")
}

pub fn search(c: &Connection, learner: i64, q: &str) -> Res<Vec<Hit>> {
    let q = fts_query(q);
    if q.is_empty() {
        return Ok(vec![]);
    }
    all(c, "SELECT f.kind,CASE f.kind WHEN 'doc' THEN d.title ELSE f.text END,k.id,k.title,l.id,l.pos,n.at,d.id FROM find f
        LEFT JOIN doc d ON f.kind='doc' AND d.id=f.ref
        LEFT JOIN note n ON f.kind='note' AND n.id=f.ref
        LEFT JOIN lesson l ON l.id=CASE f.kind WHEN 'lesson' THEN f.ref WHEN 'note' THEN n.lesson_id END
        LEFT JOIN course k ON k.id=CASE f.kind WHEN 'course' THEN f.ref ELSE l.course_id END
        WHERE find MATCH ?1 AND (n.id IS NULL OR n.learner_id=?2) AND (d.id IS NULL OR d.learner_id=?2) ORDER BY rank LIMIT 40", params![q, learner], |r| {
        Ok(Hit { kind: r.get(0)?, text: r.get(1)?, course_id: r.get(2)?, course: r.get(3)?, lesson_id: r.get(4)?, pos: r.get(5)?, at: r.get(6)?, doc_id: r.get(7)? })
    })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tip {
    pub title: String,
    pub why: String,
    pub course_id: i64,
    pub lesson_id: Option<i64>,
    pub cover: String,
}

pub fn recommend(c: &Connection, learner: i64) -> Res<Vec<Tip>> {
    let list = courses(c, learner)?;
    let mut tips = Vec::new();
    let pct = |k: &Course| if k.lessons > 0 { k.done * 100 / k.lessons } else { 0 };
    let going: Vec<&Course> = list.iter().filter(|k| k.last_at > 0 && k.done < k.lessons).collect();
    if let Some(k) = going.iter().filter(|k| pct(k) >= 50).max_by_key(|k| pct(k)) {
        let left = k.lessons - k.done;
        tips.push(Tip { title: format!("Finish {}", k.title), why: format!("You're {}% through, with {left} lesson{} left.", pct(k), if left == 1 { "" } else { "s" }), course_id: k.id, lesson_id: None, cover: k.cover.clone() });
    }
    for p in practice(c, learner)? {
        if p.answered >= 2 && p.right * 10 < p.answered * 7 {
            tips.push(Tip { title: format!("Watch {} again", p.lesson), why: format!("You got {} of {} questions right.", p.right, p.answered), course_id: p.course_id, lesson_id: Some(p.lesson_id), cover: p.cover });
        }
    }
    let week = now() - 7 * 86_400;
    if let Some(k) = going.iter().filter(|k| k.last_at < week).max_by_key(|k| k.last_at) {
        tips.push(Tip { title: format!("Pick up {}", k.title), why: "You haven't opened it for over a week.".into(), course_id: k.id, lesson_id: None, cover: k.cover.clone() });
    }
    let recent = list.iter().find(|k| k.last_at > 0).map(|k| k.collection.clone()).filter(|x| !x.is_empty());
    let fresh = |k: &&Course| k.last_at == 0;
    if let Some(k) = list.iter().filter(fresh).find(|k| Some(&k.collection) == recent.as_ref()) {
        tips.push(Tip { title: format!("Start {}", k.title), why: format!("It's in {}, like the course you opened last.", k.collection), course_id: k.id, lesson_id: None, cover: k.cover.clone() });
    } else if let Some(k) = list.iter().find(fresh) {
        tips.push(Tip { title: format!("Start {}", k.title), why: "It's on your shelf and not started yet.".into(), course_id: k.id, lesson_id: None, cover: k.cover.clone() });
    }
    let mut seen = std::collections::HashSet::new();
    tips.retain(|t| seen.insert((t.course_id, t.lesson_id)));
    tips.truncate(4);
    Ok(tips)
}

#[derive(Serialize)]
pub struct Day {
    pub day: String,
    pub minutes: i64,
}

pub fn week(c: &Connection, learner: i64) -> Res<Vec<Day>> {
    let t = chrono::Local::now().date_naive();
    (0..7).rev().map(|i| {
        let d = t - chrono::Duration::days(i);
        let s: Option<f64> = c.query_row("SELECT seconds FROM watch WHERE learner_id=?1 AND day=?2", params![learner, d.format("%Y-%m-%d").to_string()], |r| r.get(0)).optional().map_err(e)?;
        Ok(Day { day: d.format("%a").to_string(), minutes: (s.unwrap_or(0.0) / 60.0).round() as i64 })
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lesson(t: &str) -> NewLesson {
        NewLesson { title: t.into(), kind: "video".into(), url: format!("https://x.org/{t}.mp4"), duration: 100.0, variants: vec![], bytes: 0 }
    }

    fn seeded() -> (Connection, i64) {
        let mut c = Connection::open_in_memory().unwrap();
        setup(&c).unwrap();
        let n = NewCourse { title: "Rust", source: "link", url: "", cover: "art:0", cover_credit: None, collection: "Code", licence: None };
        let id = create_course(&mut c, &n, &[lesson("Strings"), lesson("Ownership"), lesson("Slices")]).unwrap();
        (c, id)
    }

    #[test]
    fn progress_finishes_and_resumes() {
        let (c, id) = seeded();
        let l = lessons(&c, 1, id).unwrap();
        assert_eq!(resume(&c, 1, id).unwrap().unwrap().title, "Strings");
        assert!(!save_progress(&c, 1, l[0].id, 40.0, 100.0, 40.0, "2026-12-27").unwrap());
        assert_eq!(resume(&c, 1, id).unwrap().unwrap().position, 40.0);
        assert!(save_progress(&c, 1, l[0].id, 97.0, 100.0, 57.0, "2026-12-27").unwrap());
        assert_eq!(resume(&c, 1, id).unwrap().unwrap().title, "Ownership");
        // Watching again from the start doesn't undo "done".
        save_progress(&c, 1, l[0].id, 5.0, 100.0, 5.0, "2026-12-27").unwrap();
        assert_eq!(course(&c, 1, id).unwrap().done, 1);
        let s: f64 = c.query_row("SELECT seconds FROM watch", [], |r| r.get(0)).unwrap();
        assert_eq!(s, 102.0);
        // NaN from a player that isn't ready is harmless.
        save_progress(&c, 1, l[1].id, f64::NAN, f64::NAN, f64::NAN, "2026-12-27").unwrap();
    }

    #[test]
    fn a_streak_grows_on_consecutive_days_and_breaks_on_a_gap() {
        let (c, id) = seeded();
        let l = lessons(&c, 1, id).unwrap();
        assert_eq!(streak(&c, 1, "2026-12-01").unwrap().current, 0, "nothing finished yet");
        save_progress(&c, 1, l[0].id, 97.0, 100.0, 97.0, "2026-12-01").unwrap();
        assert_eq!(streak(&c, 1, "2026-12-01").unwrap().current, 1);
        // Finishing a second lesson the same day doesn't double-count.
        save_progress(&c, 1, l[1].id, 97.0, 100.0, 97.0, "2026-12-01").unwrap();
        assert_eq!(streak(&c, 1, "2026-12-01").unwrap().current, 1);
        // set_done always uses the real "today", which isn't adjacent to 2026-12-01 here, so this is a gap.
        set_done(&c, 1, l[2].id, true).unwrap();
        assert_eq!(streak(&c, 1, &today()).unwrap().current, 1);
    }

    #[test]
    fn a_streak_resets_after_a_missed_day_and_tracks_its_longest() {
        let (c, id) = seeded();
        let l = lessons(&c, 1, id).unwrap()[0].id;
        save_progress(&c, 1, l, 97.0, 100.0, 97.0, "2026-12-01").unwrap();
        save_progress(&c, 1, l, 5.0, 100.0, 5.0, "2026-12-02").unwrap();
        let s = save_progress(&c, 1, l, 97.0, 100.0, 97.0, "2026-12-02").unwrap();
        assert!(s);
        assert_eq!(streak(&c, 1, "2026-12-02").unwrap().current, 2);
        // A missed day (12-04) breaks the streak back down to 1, not 0.
        save_progress(&c, 1, l, 97.0, 100.0, 97.0, "2026-12-04").unwrap();
        let after = streak(&c, 1, "2026-12-04").unwrap();
        assert_eq!(after.current, 1);
        assert_eq!(after.longest, 2, "the earlier 2-day run is remembered");
    }

    #[test]
    fn a_streak_shows_as_broken_without_a_new_completion() {
        let (c, id) = seeded();
        let l = lessons(&c, 1, id).unwrap()[0].id;
        save_progress(&c, 1, l, 97.0, 100.0, 97.0, "2000-01-01").unwrap();
        // Reading the streak long after, with nothing new finished, shows 0 - not a stale value.
        let s = streak(&c, 1, "2026-01-01").unwrap();
        assert_eq!(s.current, 0);
        assert_eq!(s.longest, 1);
    }

    #[test]
    fn learners_are_separate() {
        let (c, id) = seeded();
        c.execute("INSERT INTO learner(name) VALUES('Two')", []).unwrap();
        let l = lessons(&c, 1, id).unwrap()[0].id;
        set_done(&c, 1, l, true).unwrap();
        assert_eq!(course(&c, 1, id).unwrap().done, 1);
        assert_eq!(course(&c, 2, id).unwrap().done, 0);
        assert!(finished_by_all(&c, l).unwrap());
        save_progress(&c, 2, l, 10.0, 100.0, 10.0, "2026-12-27").unwrap();
        assert!(!finished_by_all(&c, l).unwrap());
        c.execute("INSERT INTO note(learner_id,lesson_id,at,text) VALUES(1,?1,5,'heap memory')", [l]).unwrap();
        assert_eq!(search(&c, 1, "heap").unwrap().len(), 1);
        assert_eq!(search(&c, 2, "heap").unwrap().len(), 0);
    }

    #[test]
    fn search_is_safe_and_follows_deletes() {
        let (c, id) = seeded();
        assert_eq!(search(&c, 1, "own").unwrap()[0].text, "Ownership");
        for q in ["\"", "own\" OR *", "a AND", "  ", "(:^"] {
            search(&c, 1, q).unwrap();
        }
        c.execute("DELETE FROM course WHERE id=?1", [id]).unwrap();
        assert!(search(&c, 1, "own").unwrap().is_empty());
        assert_eq!(c.query_row("SELECT count(*) FROM find", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn refresh_keeps_progress() {
        let (mut c, id) = seeded();
        let l = lessons(&c, 1, id).unwrap()[1].id;
        set_done(&c, 1, l, true).unwrap();
        let mut a = lesson("Ownership");
        a.title = "Ownership, revised".into();
        refresh_course(&mut c, id, &[a, lesson("Structs")]).unwrap();
        let after = lessons(&c, 1, id).unwrap();
        assert_eq!(after.len(), 4);
        assert!(after[1].done && after[1].title.ends_with("revised"));
    }

    #[test]
    fn advice_uses_scores_and_progress() {
        let (c, id) = seeded();
        assert!(recommend(&c, 1).unwrap()[0].title.starts_with("Start"));
        let l = lessons(&c, 1, id).unwrap();
        set_done(&c, 1, l[0].id, true).unwrap();
        set_done(&c, 1, l[1].id, true).unwrap();
        for i in 1..=2 {
            c.execute("INSERT INTO question(id,lesson_id,prompt,options,answer) VALUES(?1,?2,'?','[]',0)", [i, l[1].id]).unwrap();
            c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,?1,0,0)", [i]).unwrap();
        }
        let t = recommend(&c, 1).unwrap();
        assert_eq!(t[0].why, "You're 66% through, with 1 lesson left.");
        assert_eq!(t[1].title, "Watch Ownership again");
    }

    #[test]
    fn damaged_library_comes_back_from_copy() {
        let d = std::env::temp_dir().join(format!("studyshelf-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let c = open(&d).unwrap();
        c.execute("UPDATE learner SET name='Kept'", []).unwrap();
        drop(c);
        std::fs::remove_file(d.join("studyshelf-backup.db")).unwrap();
        drop(open(&d).unwrap());
        std::fs::write(d.join("studyshelf.db"), vec![7u8; 9000]).unwrap();
        assert_eq!(learners(&open(&d).unwrap()).unwrap()[0].name, "Kept");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_moved_folder_is_noticed_and_relinking_keeps_progress_and_notes() {
        let dir = std::env::temp_dir().join(format!("studyshelf-relink-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let old = dir.join("old");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("a.mp4"), vec![0u8; 10]).unwrap();

        let mut c = Connection::open_in_memory().unwrap();
        setup(&c).unwrap();
        let n = NewCourse { title: "Folder course", source: "folder", url: old.to_str().unwrap(), cover: "art:0", cover_credit: None, collection: "", licence: None };
        let l = NewLesson { title: "A".into(), kind: "file".into(), url: old.join("a.mp4").to_string_lossy().into_owned(), duration: 0.0, variants: vec![], bytes: 10 };
        let id = create_course(&mut c, &n, &[l]).unwrap();
        let lid = lessons(&c, 1, id).unwrap()[0].id;
        set_done(&c, 1, lid, true).unwrap();
        c.execute("INSERT INTO note(learner_id,lesson_id,at,text) VALUES(1,?1,0,'noted')", [lid]).unwrap();

        assert!(!course(&c, 1, id).unwrap().needs_folder, "the folder is right where it was left");
        std::fs::remove_dir_all(&old).unwrap(); // the folder "moves" (here, just vanishes)
        check_folders(&c).unwrap(); // runs as part of courses(), simulating the shelf being opened
        assert!(course(&c, 1, id).unwrap().needs_folder, "a missing folder is noticed next time the shelf is checked");

        let new = dir.join("new");
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("a.mp4"), vec![0u8; 10]).unwrap();
        let old_root = course(&c, 1, id).unwrap().url;
        let rows: Vec<(i64, String, i64)> = all(&c, "SELECT id,url,bytes FROM lesson WHERE course_id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let matched = crate::sources::match_folder(&old_root, &rows, new.to_str().unwrap());
        assert_eq!(matched.len(), 1);
        relink_folder(&mut c, id, new.to_str().unwrap(), &matched).unwrap();

        let k = course(&c, 1, id).unwrap();
        assert!(!k.needs_folder, "relinking clears the flag");
        assert_eq!(k.url, new.to_str().unwrap());
        assert!(lessons(&c, 1, id).unwrap()[0].done, "progress survives a relink");
        assert_eq!(notes(&c, 1, lid).unwrap().len(), 1, "notes survive a relink");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
