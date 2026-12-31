//! Notes, decks, quiz questions and flashcards.

use crate::db::{all, e, now, Question, Res};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Version 2 of the library. Runs once on a library made by the first release.
pub fn upgrade(c: &Connection) -> rusqlite::Result<()> {
    // `question` is rebuilt so it can belong to a deck as well as a lesson. With foreign keys on,
    // dropping the old table would take every answer with it, so they are off for the swap.
    c.execute_batch("PRAGMA foreign_keys=OFF;")?;
    let r = c.execute_batch(
        r#"BEGIN;
CREATE TABLE doc(
  id INTEGER PRIMARY KEY, learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lesson(id) ON DELETE SET NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
  photos TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX doc_learner ON doc(learner_id, updated_at);
CREATE TABLE deck(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, cover TEXT NOT NULL,
  doc_id INTEGER REFERENCES doc(id) ON DELETE SET NULL, created_at INTEGER NOT NULL);
CREATE TABLE question2(
  id INTEGER PRIMARY KEY, lesson_id INTEGER REFERENCES lesson(id) ON DELETE CASCADE,
  deck_id INTEGER REFERENCES deck(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'mcq',
  prompt TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', options TEXT NOT NULL, answer INTEGER NOT NULL,
  why TEXT NOT NULL DEFAULT '', at REAL, page INTEGER, CHECK((lesson_id IS NULL) != (deck_id IS NULL)));
INSERT INTO question2(id,lesson_id,prompt,code,options,answer,why,at) SELECT id,lesson_id,prompt,code,options,answer,why,at FROM question;
DROP TABLE question;
ALTER TABLE question2 RENAME TO question;
CREATE INDEX question_lesson ON question(lesson_id);
CREATE INDEX question_deck ON question(deck_id);
CREATE INDEX answer_question ON answer(question_id, learner_id);
CREATE TABLE card(
  id INTEGER PRIMARY KEY, deck_id INTEGER NOT NULL REFERENCES deck(id) ON DELETE CASCADE,
  front TEXT NOT NULL, back TEXT NOT NULL, page INTEGER);
CREATE INDEX card_deck ON card(deck_id);
CREATE TABLE review(
  learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE, card_id INTEGER NOT NULL REFERENCES card(id) ON DELETE CASCADE,
  due TEXT NOT NULL, days REAL NOT NULL, ease REAL NOT NULL, PRIMARY KEY(learner_id, card_id)) WITHOUT ROWID;
CREATE TRIGGER doc_ai AFTER INSERT ON doc BEGIN INSERT INTO find(text,kind,ref) VALUES(new.title||' '||new.summary||' '||new.text,'doc',new.id); END;
CREATE TRIGGER doc_au AFTER UPDATE OF title,summary,text ON doc BEGIN UPDATE find SET text=new.title||' '||new.summary||' '||new.text WHERE kind='doc' AND ref=new.id; END;
CREATE TRIGGER doc_ad AFTER DELETE ON doc BEGIN DELETE FROM find WHERE kind='doc' AND ref=old.id; END;
PRAGMA user_version=2;
COMMIT;"#,
    );
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
    }
    c.execute_batch("PRAGMA foreign_keys=ON;")?;
    r
}

pub const VERSION: i64 = 7;

/// Version 3: pictures on questions and cards, and the PDF a note came from.
pub fn upgrade_pictures(c: &Connection) -> rusqlite::Result<()> {
    let r = c.execute_batch("BEGIN;
        ALTER TABLE question ADD COLUMN picture TEXT; ALTER TABLE question ADD COLUMN picture_after TEXT;
        ALTER TABLE card ADD COLUMN picture TEXT; ALTER TABLE card ADD COLUMN picture_after TEXT;
        ALTER TABLE doc ADD COLUMN file TEXT;
        PRAGMA user_version=3; COMMIT;");
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
    }
    r
}

/// Version 4: a folder course can be told it can't find its files, after a move or an import.
pub fn upgrade_backup(c: &Connection) -> rusqlite::Result<()> {
    let r = c.execute_batch("BEGIN; ALTER TABLE course ADD COLUMN needs_folder INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=4; COMMIT;");
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
    }
    r
}

/// Version 5: the size a folder video had, used later to find it again if its folder moves.
/// Filled in now for any file that's still where the library says it is.
pub fn upgrade_folder_bytes(c: &Connection) -> rusqlite::Result<()> {
    let r = c.execute_batch("BEGIN; ALTER TABLE lesson ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=5; COMMIT;");
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
        return r;
    }
    let mut stmt = c.prepare("SELECT id,url FROM lesson WHERE kind='file'")?;
    let rows: Vec<(i64, String)> = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    for (id, url) in rows {
        if let Ok(meta) = std::fs::metadata(&url) {
            let _ = c.execute("UPDATE lesson SET bytes=?2 WHERE id=?1", params![id, meta.len() as i64]);
        }
    }
    Ok(())
}

/// Version 6: a deck can be organised into units and skills, each with its own mastery per
/// learner, for a kind of practice that always picks the weakest skill rather than a fixed
/// quiz order. `question` is rebuilt to add `skill_id`, the same way it was rebuilt once
/// before to add `deck_id`.
pub fn upgrade_skills(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch("PRAGMA foreign_keys=OFF;")?;
    let r = c.execute_batch(
        r#"BEGIN;
CREATE TABLE unit(id INTEGER PRIMARY KEY, deck_id INTEGER NOT NULL REFERENCES deck(id) ON DELETE CASCADE, pos INTEGER NOT NULL, title TEXT NOT NULL);
CREATE INDEX unit_deck ON unit(deck_id, pos);
CREATE TABLE skill(id INTEGER PRIMARY KEY, unit_id INTEGER NOT NULL REFERENCES unit(id) ON DELETE CASCADE, pos INTEGER NOT NULL, title TEXT NOT NULL);
CREATE INDEX skill_unit ON skill(unit_id, pos);
CREATE TABLE mastery(
  learner_id INTEGER NOT NULL REFERENCES learner(id) ON DELETE CASCADE, skill_id INTEGER NOT NULL REFERENCES skill(id) ON DELETE CASCADE,
  level INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY(learner_id, skill_id)) WITHOUT ROWID;
CREATE TABLE question3(
  id INTEGER PRIMARY KEY, lesson_id INTEGER REFERENCES lesson(id) ON DELETE CASCADE,
  deck_id INTEGER REFERENCES deck(id) ON DELETE CASCADE, skill_id INTEGER REFERENCES skill(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'mcq', prompt TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', options TEXT NOT NULL, answer INTEGER NOT NULL,
  why TEXT NOT NULL DEFAULT '', at REAL, page INTEGER, picture TEXT, picture_after TEXT,
  CHECK((lesson_id IS NULL) != (deck_id IS NULL)), CHECK(skill_id IS NULL OR deck_id IS NOT NULL));
INSERT INTO question3(id,lesson_id,deck_id,kind,prompt,code,options,answer,why,at,page,picture,picture_after)
  SELECT id,lesson_id,deck_id,kind,prompt,code,options,answer,why,at,page,picture,picture_after FROM question;
DROP TABLE question;
ALTER TABLE question3 RENAME TO question;
CREATE INDEX question_lesson ON question(lesson_id);
CREATE INDEX question_deck ON question(deck_id);
CREATE INDEX question_skill ON question(skill_id);
PRAGMA user_version=6;
COMMIT;"#,
    );
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
    }
    c.execute_batch("PRAGMA foreign_keys=ON;")?;
    r
}

/// Version 7: a day streak per learner, bumped once a day when a lesson is finished.
pub fn upgrade_streak(c: &Connection) -> rusqlite::Result<()> {
    let r = c.execute_batch(
        "BEGIN;
CREATE TABLE streak(learner_id INTEGER PRIMARY KEY REFERENCES learner(id) ON DELETE CASCADE,
  current INTEGER NOT NULL DEFAULT 0, longest INTEGER NOT NULL DEFAULT 0, last_day TEXT NOT NULL DEFAULT '');
PRAGMA user_version=7;
COMMIT;",
    );
    if r.is_err() {
        let _ = c.execute_batch("ROLLBACK;");
    }
    r
}

// ---------- Notes

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocRow {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub source: String,
    pub lesson: Option<String>,
    pub updated_at: i64,
}

pub fn docs(c: &Connection, learner: i64) -> Res<Vec<DocRow>> {
    all(c, "SELECT d.id,d.kind,d.title,d.source,CASE WHEN l.id IS NULL THEN NULL ELSE k.title||', lesson '||(l.pos+1) END,d.updated_at
        FROM doc d LEFT JOIN lesson l ON l.id=d.lesson_id LEFT JOIN course k ON k.id=l.course_id WHERE d.learner_id=?1 ORDER BY d.updated_at DESC, d.id DESC", [learner], |r| {
        Ok(DocRow { id: r.get(0)?, kind: r.get(1)?, title: r.get(2)?, source: r.get(3)?, lesson: r.get(4)?, updated_at: r.get(5)? })
    })
}

/// Lessons that have notes written while watching, shown beside the other notes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonNotes {
    pub lesson_id: i64,
    pub course_id: i64,
    pub title: String,
    pub course: String,
    pub count: i64,
}

pub fn lesson_notes(c: &Connection, learner: i64) -> Res<Vec<LessonNotes>> {
    all(c, "SELECT l.id,k.id,l.title,k.title,count(*) FROM note n JOIN lesson l ON l.id=n.lesson_id JOIN course k ON k.id=l.course_id
        WHERE n.learner_id=?1 GROUP BY l.id ORDER BY max(n.id) DESC", [learner], |r| {
        Ok(LessonNotes { lesson_id: r.get(0)?, course_id: r.get(1)?, title: r.get(2)?, course: r.get(3)?, count: r.get(4)? })
    })
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub id: Option<i64>,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub source: String,
    /// Pages are kept apart with a form feed
    pub text: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub photos: Vec<String>,
    pub lesson_id: Option<i64>,
    /// The PDF it came from, kept so its pages can be looked at again
    #[serde(default)]
    pub file: Option<String>,
}

pub fn doc(c: &Connection, learner: i64, id: i64) -> Res<Doc> {
    c.query_row("SELECT kind,title,source,text,summary,photos,lesson_id,file FROM doc WHERE id=?1 AND learner_id=?2", [id, learner], |r| {
        let p: String = r.get(5)?;
        Ok(Doc { id: Some(id), kind: r.get(0)?, title: r.get(1)?, source: r.get(2)?, text: r.get(3)?, summary: r.get(4)?, photos: serde_json::from_str(&p).unwrap_or_default(), lesson_id: r.get(6)?, file: r.get(7)? })
    }).map_err(|_| "That note is no longer here.".into())
}

pub fn save_doc(c: &Connection, learner: i64, d: &Doc) -> Res<i64> {
    if d.title.trim().is_empty() {
        return Err("Give the note a title.".into());
    }
    if d.text.len() > 20_000_000 {
        return Err("That's too much text for one note. Bring it in as smaller parts.".into());
    }
    if !["typed", "photo", "file", "web"].contains(&d.kind.as_str()) || d.photos.iter().chain(&d.file).any(|p| !safe_name(p)) {
        return Err("That note can't be saved.".into());
    }
    let photos = serde_json::to_string(&d.photos).map_err(e)?;
    if let Some(id) = d.id {
        let n = c.execute("UPDATE doc SET title=?3,text=?4,summary=?5,photos=?6,lesson_id=?7,updated_at=?8 WHERE id=?1 AND learner_id=?2",
            params![id, learner, d.title.trim(), d.text, d.summary, photos, d.lesson_id, now()]).map_err(e)?;
        return if n == 1 { Ok(id) } else { Err("That note is no longer here.".into()) };
    }
    c.execute("INSERT INTO doc(learner_id,lesson_id,kind,title,source,text,summary,photos,created_at,updated_at,file) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,?10)",
        params![learner, d.lesson_id, d.kind, d.title.trim(), d.source, d.text, d.summary, photos, now(), d.file]).map_err(e)?;
    Ok(c.last_insert_rowid())
}

/// A bare file name this app made itself, never a path.
pub fn safe_name(n: &str) -> bool {
    !n.is_empty() && n.len() < 80 && !n.starts_with('.') && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

// ---------- Decks

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckRow {
    pub id: i64,
    pub title: String,
    pub cover: String,
    pub source: Option<String>,
    pub questions: i64,
    pub answered: i64,
    pub right: i64,
    pub cards: i64,
    pub due: i64,
    /// A topic: broken into units and skills, practised by mastery rather than a fixed quiz.
    pub has_units: bool,
}

pub fn decks(c: &Connection, learner: i64, today: &str) -> Res<Vec<DeckRow>> {
    all(c, "SELECT d.id,d.title,d.cover,(SELECT kind FROM doc WHERE id=d.doc_id),
        (SELECT count(*) FROM question WHERE deck_id=d.id),
        (SELECT count(*) FROM question q WHERE q.deck_id=d.id AND EXISTS(SELECT 1 FROM answer a WHERE a.question_id=q.id AND a.learner_id=?1)),
        (SELECT ifnull(sum((SELECT correct FROM answer a WHERE a.question_id=q.id AND a.learner_id=?1 ORDER BY a.id DESC LIMIT 1)),0) FROM question q WHERE q.deck_id=d.id),
        (SELECT count(*) FROM card WHERE deck_id=d.id),
        (SELECT count(*) FROM card k LEFT JOIN review r ON r.card_id=k.id AND r.learner_id=?1 WHERE k.deck_id=d.id AND (r.due IS NULL OR r.due<=?2)),
        EXISTS(SELECT 1 FROM unit WHERE deck_id=d.id)
        FROM deck d ORDER BY d.id DESC", params![learner, today], |r| {
        Ok(DeckRow { id: r.get(0)?, title: r.get(1)?, cover: r.get(2)?, source: r.get(3)?, questions: r.get(4)?, answered: r.get(5)?, right: r.get(6)?, cards: r.get(7)?, due: r.get(8)?, has_units: r.get(9)? })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRow {
    pub id: i64,
    pub title: String,
    pub level: i64,
    pub mastered: bool,
    pub items: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitRow {
    pub title: String,
    pub skills: Vec<SkillRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub title: String,
    pub units: Vec<UnitRow>,
}

/// A topic's units and skills, with this learner's mastery of each skill.
pub fn topic(c: &Connection, learner: i64, deck: i64) -> Res<Topic> {
    let title: String = c.query_row("SELECT title FROM deck WHERE id=?1", [deck], |r| r.get(0)).map_err(|_| "That topic is no longer here.".to_string())?;
    let unit_rows: Vec<(i64, String)> = all(c, "SELECT id,title FROM unit WHERE deck_id=?1 ORDER BY pos", [deck], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let units = unit_rows.into_iter().map(|(unit_id, title)| -> Res<UnitRow> {
        let skills = all(
            c,
            "SELECT sk.id,sk.title,ifnull(m.level,0),(SELECT count(*) FROM question WHERE skill_id=sk.id)
             FROM skill sk LEFT JOIN mastery m ON m.skill_id=sk.id AND m.learner_id=?1 WHERE sk.unit_id=?2 ORDER BY sk.pos",
            params![learner, unit_id],
            |r| {
                let level: i64 = r.get(2)?;
                Ok(SkillRow { id: r.get(0)?, title: r.get(1)?, level, mastered: level >= MASTERED, items: r.get(3)? })
            },
        )?;
        Ok(UnitRow { title, skills })
    }).collect::<Res<Vec<_>>>()?;
    Ok(Topic { title, units })
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewQuestion {
    pub kind: String,
    pub prompt: String,
    #[serde(default)]
    pub code: String,
    pub options: Vec<String>,
    pub answer: usize,
    #[serde(default)]
    pub why: String,
    pub at: Option<f64>,
    pub page: Option<i64>,
    pub picture: Option<String>,
    pub picture_after: Option<String>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewCard {
    pub front: String,
    pub back: String,
    pub page: Option<i64>,
    pub picture: Option<String>,
    pub picture_after: Option<String>,
}

fn pictures(a: &Option<String>, b: &Option<String>) -> Res<()> {
    if a.iter().chain(b).all(|p| safe_name(p)) { Ok(()) } else { Err("That picture can't be used.".into()) }
}

pub enum Home {
    Lesson(i64),
    Deck(i64),
    /// (deck, skill): a skill's exercises are a deck's questions too, so every existing
    /// deck-scoped query still finds them.
    Skill(i64, i64),
}

pub fn add_question(c: &Connection, home: &Home, q: &NewQuestion) -> Res<()> {
    if q.prompt.trim().is_empty() {
        return Err("Write the question first.".into());
    }
    let filled = q.options.iter().all(|o| !o.trim().is_empty()) && q.answer < q.options.len();
    let ok = match q.kind.as_str() {
        "mcq" => filled && (2..=6).contains(&q.options.len()),
        "tf" => q.options.len() == 2 && filled,
        // For a gap, the options are the words that count as right.
        "gap" => filled && q.prompt.contains("___"),
        _ => false,
    };
    if !ok {
        return Err(if q.kind == "gap" { "Mark the gap with ___ and give the missing word." } else { "Fill in at least two answers and mark the right one." }.into());
    }
    pictures(&q.picture, &q.picture_after)?;
    let (lesson, deck, skill) = match home {
        Home::Lesson(i) => (Some(*i), None, None),
        Home::Deck(i) => (None, Some(*i), None),
        Home::Skill(d, s) => (None, Some(*d), Some(*s)),
    };
    let options: Vec<&str> = q.options.iter().map(|o| o.trim()).collect();
    c.prepare_cached("INSERT INTO question(lesson_id,deck_id,skill_id,kind,prompt,code,options,answer,why,at,page,picture,picture_after) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)").map_err(e)?
        .execute(params![lesson, deck, skill, q.kind, q.prompt.trim(), q.code.trim_end(), serde_json::to_string(&options).map_err(e)?, q.answer as i64, q.why.trim(), q.at, q.page, q.picture, q.picture_after]).map_err(e)?;
    Ok(())
}

pub fn add_card(c: &Connection, deck: i64, k: &NewCard) -> Res<()> {
    pictures(&k.picture, &k.picture_after)?;
    // A picture can stand in for the words on either side.
    if (k.front.trim().is_empty() && k.picture.is_none()) || (k.back.trim().is_empty() && k.picture_after.is_none()) {
        return Err("A card needs both sides.".into());
    }
    c.prepare_cached("INSERT INTO card(deck_id,front,back,page,picture,picture_after) VALUES(?1,?2,?3,?4,?5,?6)").map_err(e)?.execute(params![deck, k.front.trim(), k.back.trim(), k.page, k.picture, k.picture_after]).map_err(e)?;
    Ok(())
}

/// Adds to a deck, or makes a new one. All of it is saved, or none.
pub fn save_deck(c: &mut Connection, id: Option<i64>, title: &str, cover: &str, doc: Option<i64>, questions: &[NewQuestion], cards: &[NewCard]) -> Res<i64> {
    let tx = c.transaction().map_err(e)?;
    let id = match id {
        Some(id) => {
            tx.query_row("SELECT 1 FROM deck WHERE id=?1", [id], |_| Ok(())).map_err(|_| "That deck is no longer here.".to_string())?;
            id
        }
        None => {
            if title.trim().is_empty() {
                return Err("Give it a name.".into());
            }
            tx.execute("INSERT INTO deck(title,cover,doc_id,created_at) VALUES(?1,?2,?3,?4)", params![title.trim(), cover, doc, now()]).map_err(e)?;
            tx.last_insert_rowid()
        }
    };
    for q in questions {
        add_question(&tx, &Home::Deck(id), q)?;
    }
    for k in cards {
        add_card(&tx, id, k)?;
    }
    tx.commit().map_err(e)?;
    Ok(id)
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewSkill {
    pub title: String,
    pub items: Vec<NewQuestion>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewUnit {
    pub title: String,
    pub skills: Vec<NewSkill>,
}

/// Saves a whole topic in one go: the deck, its units and skills, and every skill's
/// exercises. All of it is saved, or none of it, the same as `save_deck`. A unit or skill
/// with nothing usable in it is simply left out, rather than failing the whole save.
pub fn save_topic(c: &mut Connection, title: &str, cover: &str, doc: Option<i64>, units: &[NewUnit]) -> Res<i64> {
    if title.trim().is_empty() {
        return Err("Give it a name.".into());
    }
    if !units.iter().any(|u| u.skills.iter().any(|s| !s.items.is_empty())) {
        return Err("There's nothing to save yet.".into());
    }
    let tx = c.transaction().map_err(e)?;
    tx.execute("INSERT INTO deck(title,cover,doc_id,created_at) VALUES(?1,?2,?3,?4)", params![title.trim(), cover, doc, now()]).map_err(e)?;
    let deck = tx.last_insert_rowid();
    let mut next_unit = 0i64;
    for u in units {
        if u.skills.iter().all(|s| s.items.is_empty()) {
            continue;
        }
        tx.execute("INSERT INTO unit(deck_id,pos,title) VALUES(?1,?2,?3)", params![deck, next_unit, u.title.trim()]).map_err(e)?;
        let unit_id = tx.last_insert_rowid();
        next_unit += 1;
        let mut next_skill = 0i64;
        for s in &u.skills {
            if s.items.is_empty() {
                continue;
            }
            tx.execute("INSERT INTO skill(unit_id,pos,title) VALUES(?1,?2,?3)", params![unit_id, next_skill, s.title.trim()]).map_err(e)?;
            let skill_id = tx.last_insert_rowid();
            next_skill += 1;
            for item in &s.items {
                add_question(&tx, &Home::Skill(deck, skill_id), item)?;
            }
        }
    }
    tx.commit().map_err(e)?;
    Ok(deck)
}

const QUESTION: &str = "SELECT q.id,q.kind,q.prompt,q.code,q.options,q.answer,q.why,q.at,q.page,
    (SELECT id FROM doc WHERE id=(SELECT doc_id FROM deck WHERE id=q.deck_id) AND learner_id=?1),q.picture,q.picture_after FROM question q";

pub fn questions(c: &Connection, learner: i64, home: &Home) -> Res<Vec<Question>> {
    let (w, id) = match home { Home::Lesson(i) => ("lesson_id", *i), Home::Deck(i) => ("deck_id", *i), Home::Skill(_, s) => ("skill_id", *s) };
    list(c, &format!("{QUESTION} WHERE q.{w}=?2 ORDER BY q.id"), params![learner, id])
}

/// A mix from every deck and lesson: missed ones first, then those not tried, then the rest.
pub fn mixed(c: &Connection, learner: i64, n: i64) -> Res<Vec<Question>> {
    list(c, &format!("{QUESTION} LEFT JOIN answer a ON a.id=(SELECT max(id) FROM answer WHERE question_id=q.id AND learner_id=?1)
        ORDER BY CASE a.correct WHEN 0 THEN 0 WHEN 1 THEN 2 ELSE 1 END, random() LIMIT ?2"), params![learner, n])
}

/// Every question this learner has ever gotten wrong, from decks and lessons alike.
/// It clears once the two most recent answers are both right, on two different days:
/// getting it right twice in one sitting doesn't count.
pub fn mistakes(c: &Connection, learner: i64) -> Res<Vec<Question>> {
    let ids: Vec<i64> = all(c, "SELECT DISTINCT question_id FROM answer WHERE learner_id=?1 AND correct=0", [learner], |r| r.get(0))?;
    let mut keep = Vec::new();
    for id in ids {
        let recent: Vec<(String, bool)> = all(
            c, "SELECT date(ts,'unixepoch','localtime'),correct FROM answer WHERE learner_id=?1 AND question_id=?2 ORDER BY ts DESC, id DESC LIMIT 2",
            params![learner, id], |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let cleared = recent.len() == 2 && recent[0].1 && recent[1].1 && recent[0].0 != recent[1].0;
        if !cleared {
            keep.push(id);
        }
    }
    if keep.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = keep.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    list(c, &format!("{QUESTION} WHERE q.id IN ({placeholders}) ORDER BY q.id"), rusqlite::params_from_iter(std::iter::once(learner).chain(keep.iter().copied())))
}

fn list(c: &Connection, sql: &str, p: impl rusqlite::Params) -> Res<Vec<Question>> {
    all(c, sql, p, |r| {
        let o: String = r.get(4)?;
        Ok(Question { id: r.get(0)?, kind: r.get(1)?, prompt: r.get(2)?, code: r.get(3)?, options: serde_json::from_str(&o).unwrap_or_default(), answer: r.get(5)?, why: r.get(6)?, at: r.get(7)?, page: r.get(8)?, doc_id: r.get(9)?, picture: r.get(10)?, picture_after: r.get(11)? })
    })
}

// ---------- Flashcards

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: i64,
    pub deck: String,
    pub front: String,
    pub back: String,
    pub page: Option<i64>,
    pub doc_id: Option<i64>,
    /// Days until each rating would bring it back: again, hard, good, easy
    pub next: [i64; 4],
    pub picture: Option<String>,
    pub picture_after: Option<String>,
}

/// Days to wait and the new ease. A smaller cousin of the SM-2 method.
pub fn schedule(days: f64, ease: f64, rating: i64) -> (f64, f64) {
    let new = days < 1.0;
    let (d, x) = match rating {
        0 => (0.0, ease - 0.2),
        1 => (if new { 1.0 } else { days * 1.2 }, ease - 0.15),
        2 => (if new { 3.0 } else { days * ease }, ease),
        _ => (if new { 7.0 } else { days * ease * 1.3 }, ease + 0.15),
    };
    // A year at most, so nothing is lost for good.
    (d.round().min(365.0).max(if rating == 0 { 0.0 } else { 1.0 }), x.clamp(1.3, 3.0))
}

/// Cards to go through now. `every` includes those not due yet.
pub fn cards(c: &Connection, learner: i64, deck: Option<i64>, every: bool, today: &str) -> Res<Vec<Card>> {
    all(c, "SELECT k.id,d.title,k.front,k.back,k.page,(SELECT id FROM doc WHERE id=d.doc_id AND learner_id=?1),ifnull(r.days,0),ifnull(r.ease,2.3),k.picture,k.picture_after
        FROM card k JOIN deck d ON d.id=k.deck_id LEFT JOIN review r ON r.card_id=k.id AND r.learner_id=?1
        WHERE (?2 IS NULL OR k.deck_id=?2) AND (?3 OR r.due IS NULL OR r.due<=?4) ORDER BY r.due IS NULL, r.due, k.id LIMIT 200", params![learner, deck, every, today], |r| {
        let (days, ease): (f64, f64) = (r.get(6)?, r.get(7)?);
        Ok(Card { id: r.get(0)?, deck: r.get(1)?, front: r.get(2)?, back: r.get(3)?, page: r.get(4)?, doc_id: r.get(5)?, next: [0, 1, 2, 3].map(|x| schedule(days, ease, x).0 as i64), picture: r.get(8)?, picture_after: r.get(9)? })
    })
}

pub fn rate(c: &Connection, learner: i64, card: i64, rating: i64, today: chrono::NaiveDate) -> Res<()> {
    if !(0..=3).contains(&rating) {
        return Err("Choose Again, Hard, Good or Easy.".into());
    }
    let (days, ease) = c.query_row("SELECT days,ease FROM review WHERE learner_id=?1 AND card_id=?2", [learner, card], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(e)?.unwrap_or((0.0, 2.3));
    let (days, ease) = schedule(days, ease, rating);
    let due = (today + chrono::Duration::days(days as i64)).format("%Y-%m-%d").to_string();
    c.execute("INSERT INTO review VALUES(?1,?2,?3,?4,?5) ON CONFLICT(learner_id,card_id) DO UPDATE SET due=excluded.due,days=excluded.days,ease=excluded.ease", params![learner, card, due, days, ease]).map_err(e)?;
    Ok(())
}

// ---------- Skills

/// The level a skill's mastery reaches before it's left alone: "the fog has lifted".
pub const MASTERED: i64 = 3;

/// Moves a skill's mastery after an answer: up a level on a right answer (capped at
/// mastered), down a level on a wrong one. `streak` counts the run of answers in a row,
/// positive for right, negative for wrong, so `stuck` below can tell a slip from a pattern.
pub fn mark_skill(c: &Connection, learner: i64, skill: i64, correct: bool) -> Res<(i64, i64)> {
    let (level, streak): (i64, i64) = c
        .query_row("SELECT level,streak FROM mastery WHERE learner_id=?1 AND skill_id=?2", params![learner, skill], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional().map_err(e)?.unwrap_or((0, 0));
    let (level, streak) = if correct {
        ((level + 1).min(MASTERED), if streak > 0 { streak + 1 } else { 1 })
    } else {
        ((level - 1).max(0), if streak < 0 { streak - 1 } else { -1 })
    };
    c.execute(
        "INSERT INTO mastery VALUES(?1,?2,?3,?4,?5) ON CONFLICT(learner_id,skill_id) DO UPDATE SET level=excluded.level,streak=excluded.streak,updated_at=excluded.updated_at",
        params![learner, skill, level, streak, now()],
    ).map_err(e)?;
    Ok((level, streak))
}

/// Two or more wrong answers in a row, with the skill still short of mastered: worth
/// showing the explanation instead of just moving on.
pub fn stuck(level: i64, streak: i64) -> bool {
    streak <= -2 && level < MASTERED
}

/// The next exercise to practise in a deck's skills: from whichever skill this learner has
/// mastered least so far, favouring a question they got wrong or haven't tried over one they
/// already got right. `None` once every skill in the deck is mastered.
pub fn next_exercise(c: &Connection, learner: i64, deck: i64) -> Res<Option<Question>> {
    let found = list(
        c,
        &format!(
            "{QUESTION} JOIN skill sk ON sk.id=q.skill_id LEFT JOIN mastery m ON m.skill_id=sk.id AND m.learner_id=?1
             LEFT JOIN answer a ON a.id=(SELECT max(id) FROM answer WHERE question_id=q.id AND learner_id=?1)
             WHERE q.deck_id=?2 AND q.skill_id IS NOT NULL AND ifnull(m.level,0)<?3
             ORDER BY ifnull(m.level,0), ifnull(m.updated_at,0), CASE a.correct WHEN 0 THEN 0 WHEN 1 THEN 2 ELSE 1 END, random() LIMIT 1"
        ),
        params![learner, deck, MASTERED],
    )?;
    Ok(found.into_iter().next())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn day(s: &str) -> chrono::NaiveDate {
        s.parse().unwrap()
    }

    fn q(kind: &str, prompt: &str, options: &[&str]) -> NewQuestion {
        NewQuestion { kind: kind.into(), prompt: prompt.into(), options: options.iter().map(|s| s.to_string()).collect(), answer: 0, page: Some(2), ..Default::default() }
    }

    fn card(f: &str) -> NewCard {
        NewCard { front: f.into(), back: "b".into(), ..Default::default() }
    }

    fn fresh() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        db::setup(&c).unwrap();
        c
    }

    fn note(title: &str, text: &str) -> Doc {
        Doc { kind: "typed".into(), title: title.into(), text: text.into(), ..Default::default() }
    }

    #[test]
    fn a_first_release_library_upgrades_without_losing_anything() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(db::SCHEMA).unwrap();
        c.execute_batch("INSERT INTO course(id,title,source,url,cover,created_at,refreshed_at) VALUES(1,'Rust','link','','art:data',0,0);
            INSERT INTO lesson(id,course_id,pos,title,kind,url) VALUES(5,1,0,'Ownership','video','u');
            INSERT INTO progress VALUES(1,5,42,1,9);
            INSERT INTO note(learner_id,lesson_id,at,text) VALUES(1,5,3,'moved');
            INSERT INTO question(id,lesson_id,prompt,options,answer,why,at) VALUES(7,5,'Why?','[\"a\",\"b\"]',1,'so',12);
            INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,7,1,0),(1,7,0,1);").unwrap();
        db::setup(&c).unwrap();
        db::setup(&c).unwrap(); // Opening again changes nothing.
        let n = |s: &str| c.query_row(s, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n("PRAGMA user_version"), VERSION);
        assert_eq!(n("PRAGMA foreign_keys"), 1);
        assert_eq!(n("SELECT count(*) FROM answer"), 2);
        assert_eq!(n("SELECT count(*) FROM pragma_foreign_key_check"), 0);
        let old = questions(&c, 1, &Home::Lesson(5)).unwrap();
        assert_eq!((old[0].id, old[0].kind.as_str(), old[0].answer, old[0].at), (7, "mcq", 1, Some(12.0)));
        assert_eq!(db::notes(&c, 1, 5).unwrap().len(), 1);
        // Deleting still cleans up through the rebuilt table.
        c.execute("DELETE FROM course", []).unwrap();
        assert_eq!(n("SELECT count(*) FROM answer"), 0);
    }

    #[test]
    fn upgrading_fills_in_a_folder_videos_size_when_it_can_still_be_found() {
        let dir = std::env::temp_dir().join(format!("studyshelf-bytes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.mp4");
        std::fs::write(&file, vec![0u8; 777]).unwrap();

        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(db::SCHEMA).unwrap();
        c.execute("INSERT INTO course(id,title,source,url,cover,created_at,refreshed_at) VALUES(1,'C','folder','','art:0',0,0)", []).unwrap();
        c.execute("INSERT INTO lesson(id,course_id,pos,title,kind,url) VALUES(1,1,0,'Here','file',?1)", [file.to_string_lossy().to_string()]).unwrap();
        c.execute("INSERT INTO lesson(id,course_id,pos,title,kind,url) VALUES(2,1,1,'Gone','file','/nowhere/gone.mp4')", []).unwrap();
        db::setup(&c).unwrap();

        let bytes = |id| c.query_row("SELECT bytes FROM lesson WHERE id=?1", [id], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(bytes(1), 777, "the file is still there, so its size is known already");
        assert_eq!(bytes(2), 0, "a file that's already missing is simply left unknown");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upgrading_adds_skills_without_disturbing_a_flat_deck() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(db::SCHEMA).unwrap();
        db::setup(&c).unwrap(); // a first-release library, brought all the way to the current version
        let id = save_deck(&mut c, None, "Biology", "art:leaf", None, &[q("mcq", "Where?", &["Thylakoid", "Stroma"])], &[card("1")]).unwrap();
        let before = questions(&c, 1, &Home::Deck(id)).unwrap();
        assert_eq!((before[0].kind.as_str(), before.len()), ("mcq", 1), "a flat deck's question is untouched by the skills tables existing");

        let n = |s: &str| c.query_row(s, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n("PRAGMA user_version"), VERSION);
        assert_eq!(n("SELECT count(*) FROM pragma_foreign_key_check"), 0);
        assert_eq!(n("SELECT count(*) FROM unit"), 0);
        assert_eq!(n("SELECT count(*) FROM skill"), 0);
    }

    #[test]
    fn a_skill_always_belongs_to_a_deck_and_can_have_its_own_mastery() {
        let c = fresh();
        c.execute("INSERT INTO deck(id,title,cover,created_at) VALUES(1,'Topic','art:leaf',0)", []).unwrap();
        c.execute("INSERT INTO unit(id,deck_id,pos,title) VALUES(1,1,0,'Factoring')", []).unwrap();
        c.execute("INSERT INTO skill(id,unit_id,pos,title) VALUES(1,1,0,'Greatest Common Factor')", []).unwrap();
        c.execute("INSERT INTO question(deck_id,skill_id,kind,prompt,options,answer) VALUES(1,1,'mcq','?','[\"a\",\"b\"]',0)", []).unwrap();
        c.execute("INSERT INTO mastery(learner_id,skill_id,level,streak,updated_at) VALUES(1,1,2,2,0)", []).unwrap();
        assert_eq!(c.query_row("SELECT level FROM mastery WHERE learner_id=1 AND skill_id=1", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        // A skill can't exist on a question that isn't also a deck question.
        assert!(c.execute("INSERT INTO question(skill_id,kind,prompt,options,answer) VALUES(1,'mcq','?','[\"a\",\"b\"]',0)", []).is_err());
    }

    /// A deck with two skills, A (one question) and B (two questions), nothing answered yet.
    /// Returns (connection, skill A, [skill B's two question ids]).
    fn skills_deck() -> (Connection, i64, [i64; 2]) {
        let c = fresh();
        c.execute("INSERT INTO deck(id,title,cover,created_at) VALUES(1,'Topic','art:leaf',0)", []).unwrap();
        c.execute("INSERT INTO unit(id,deck_id,pos,title) VALUES(1,1,0,'Unit')", []).unwrap();
        c.execute("INSERT INTO skill(id,unit_id,pos,title) VALUES(1,1,0,'A'),(2,1,1,'B')", []).unwrap();
        c.execute("INSERT INTO question(id,deck_id,skill_id,kind,prompt,options,answer) VALUES
            (1,1,1,'mcq','A1','[\"a\",\"b\"]',0),(2,1,2,'mcq','B1','[\"a\",\"b\"]',0),(3,1,2,'mcq','B2','[\"a\",\"b\"]',0)", []).unwrap();
        (c, 1, [2, 3])
    }

    #[test]
    fn mark_skill_moves_level_and_tracks_a_streak_both_ways() {
        let (c, skill, _) = skills_deck();
        assert_eq!(mark_skill(&c, 1, skill, true).unwrap(), (1, 1));
        let (level, streak) = mark_skill(&c, 1, skill, true).unwrap();
        assert_eq!((level, streak), (2, 2));
        assert!(!stuck(level, streak), "two rights in a row is progress, not stuck");
        let (level, streak) = mark_skill(&c, 1, skill, false).unwrap();
        assert_eq!((level, streak), (1, -1), "one slip doesn't mean stuck yet");
        assert!(!stuck(level, streak));
        let (level, streak) = mark_skill(&c, 1, skill, false).unwrap();
        assert_eq!((level, streak), (0, -2));
        assert!(stuck(level, streak), "two wrong in a row, still short of mastered");
        for _ in 0..5 {
            mark_skill(&c, 1, skill, true).unwrap();
        }
        let (level, _) = mark_skill(&c, 1, skill, true).unwrap();
        assert_eq!(level, MASTERED, "mastery doesn't climb past the cap");
        assert!(!stuck(MASTERED, 1), "a mastered skill is never stuck");
    }

    #[test]
    fn next_exercise_favours_the_weakest_skill_then_a_wrong_or_unanswered_question() {
        let (c, a, [b1, b2]) = skills_deck();
        // Skill A is mastered; skill B hasn't been touched, so B is what's offered.
        for _ in 0..MASTERED {
            mark_skill(&c, 1, a, true).unwrap();
        }
        assert!([b1, b2].contains(&next_exercise(&c, 1, 1).unwrap().unwrap().id), "both of B's questions are untried, so either can come up");
        // B1 gets answered right: B2, still untried, is now favoured over it.
        c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,?1,1,0)", [b1]).unwrap();
        assert_eq!(next_exercise(&c, 1, 1).unwrap().unwrap().id, b2);
        // B2 comes back wrong: a wrong answer outranks an untried question.
        c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,?1,0,1)", [b2]).unwrap();
        assert_eq!(next_exercise(&c, 1, 1).unwrap().unwrap().id, b2);
        // Mastering B too leaves nothing left to practise.
        mark_skill(&c, 1, 2, true).unwrap();
        mark_skill(&c, 1, 2, true).unwrap();
        mark_skill(&c, 1, 2, true).unwrap();
        assert!(next_exercise(&c, 1, 1).unwrap().is_none());
    }

    #[test]
    fn notes_save_search_and_stay_private() {
        let c = fresh();
        c.execute("INSERT INTO learner(name) VALUES('Two')", []).unwrap();
        let id = save_doc(&c, 1, &note("Photosynthesis", "Happens in the chloroplast\u{c}Page two")).unwrap();
        assert_eq!(db::search(&c, 1, "chloro").unwrap()[0].doc_id, Some(id));
        assert!(db::search(&c, 2, "chloro").unwrap().is_empty());
        assert!(doc(&c, 2, id).is_err());
        let mut d = doc(&c, 1, id).unwrap();
        d.text = "Something else".into();
        assert!(save_doc(&c, 2, &d).is_err(), "another learner can't change it");
        save_doc(&c, 1, &d).unwrap();
        assert!(db::search(&c, 1, "chloro").unwrap().is_empty());
        for bad in ["../x.jpg", ".hidden", "a/b", "c:\\x", ""] {
            d.photos = vec![bad.into()];
            assert!(save_doc(&c, 1, &d).is_err(), "{bad}");
        }
        assert!(save_doc(&c, 1, &note(" ", "x")).is_err());
    }

    #[test]
    fn decks_hold_all_three_kinds_and_save_whole_or_not_at_all() {
        let mut c = fresh();
        let d = save_doc(&c, 1, &note("Ch 4", "t")).unwrap();
        let qs = [q("mcq", "Where?", &["Thylakoid", "Stroma"]), q("tf", "It is green.", &["True", "False"]), q("gap", "The ___ is green.", &["leaf"])];
        let id = save_deck(&mut c, None, "Biology", "art:leaf", Some(d), &qs, &[card("1"), card("2")]).unwrap();
        let got = questions(&c, 1, &Home::Deck(id)).unwrap();
        assert_eq!(got.iter().map(|x| x.kind.as_str()).collect::<Vec<_>>(), ["mcq", "tf", "gap"]);
        assert_eq!((got[0].page, got[0].doc_id), (Some(2), Some(d)));
        assert_eq!(questions(&c, 2, &Home::Deck(id)).unwrap()[0].doc_id, None);
        for bad in [q("mcq", "?", &["one"]), q("mcq", "", &["a", "b"]), q("gap", "no gap", &["a"]), q("gap", "___", &[" "]), q("essay", "x", &["a", "b"])] {
            assert!(save_deck(&mut c, None, "Bad", "art:leaf", None, &[q("tf", "ok", &["True", "False"]), bad], &[]).is_err());
        }
        assert_eq!(decks(&c, 1, "2026-12-27").unwrap().len(), 1, "a failed save leaves nothing behind");
        let r = &decks(&c, 1, "2026-12-27").unwrap()[0];
        assert_eq!((r.questions, r.cards, r.due, r.answered), (3, 2, 2, 0));
        c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,?1,1,0)", [got[0].id]).unwrap();
        c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(1,?1,0,0)", [got[2].id]).unwrap();
        let m = mixed(&c, 1, 10).unwrap();
        assert_eq!(m.iter().map(|x| x.id).collect::<Vec<_>>(), [got[2].id, got[1].id, got[0].id]);
    }

    #[test]
    fn a_topic_saves_its_units_and_skills_whole_or_not_at_all_and_stays_a_deck_too() {
        let mut c = fresh();
        let units = [
            NewUnit { title: "Factoring".into(), skills: vec![
                NewSkill { title: "GCF".into(), items: vec![q("mcq", "GCF?", &["3", "6"])] },
                NewSkill { title: "Empty".into(), items: vec![] }, // no usable items: left out
            ] },
            NewUnit { title: "No skills".into(), skills: vec![] }, // left out entirely
        ];
        let id = save_topic(&mut c, "Quadratics", "art:leaf", None, &units).unwrap();
        // A topic is a deck underneath: the existing deck machinery finds it unmodified.
        assert_eq!(decks(&c, 1, "2026-12-27").unwrap()[0].questions, 1);
        let got = questions(&c, 1, &Home::Deck(id)).unwrap();
        assert_eq!(got.len(), 1, "the empty skill and the skill-less unit didn't make it in");
        let skill: i64 = c.query_row("SELECT skill_id FROM question WHERE id=?1", [got[0].id], |r| r.get(0)).unwrap();
        assert_eq!(questions(&c, 1, &Home::Skill(id, skill)).unwrap()[0].id, got[0].id);
        assert_eq!(c.query_row("SELECT count(*) FROM unit WHERE deck_id=?1", [id], |r| r.get::<_, i64>(0)).unwrap(), 1, "only the unit with a usable skill was kept");

        // A bad item fails the whole topic, leaving nothing behind.
        let bad = [NewUnit { title: "U".into(), skills: vec![NewSkill { title: "S".into(), items: vec![q("mcq", "?", &["one"])] }] }];
        assert!(save_topic(&mut c, "Bad", "art:leaf", None, &bad).is_err());
        assert_eq!(c.query_row("SELECT count(*) FROM deck", [], |r| r.get::<_, i64>(0)).unwrap(), 1, "the failed save left no half-made deck behind");

        assert!(save_topic(&mut c, "Nothing", "art:leaf", None, &[NewUnit { title: "U".into(), skills: vec![] }]).is_err());
    }

    #[test]
    fn pictures_are_kept_and_can_stand_alone() {
        let mut c = fresh();
        let p = |n: &str| Some(n.to_string());
        let mut x = q("mcq", "Which bone?", &["Femur", "Tibia"]);
        (x.picture, x.picture_after) = (p("1.jpg"), p("2.jpg"));
        let k = NewCard { picture: p("3.jpg"), picture_after: p("4.jpg"), ..Default::default() };
        let id = save_deck(&mut c, None, "Anatomy", "art:leaf", None, &[x], &[k]).unwrap();
        let got = &questions(&c, 1, &Home::Deck(id)).unwrap()[0];
        assert_eq!((got.picture.as_deref(), got.picture_after.as_deref()), (Some("1.jpg"), Some("2.jpg")));
        assert_eq!(cards(&c, 1, Some(id), true, "2026-12-27").unwrap()[0].picture_after.as_deref(), Some("4.jpg"));
        let mut bad = q("mcq", "?", &["a", "b"]);
        bad.picture = p("../secret");
        assert!(save_deck(&mut c, Some(id), "", "", None, &[bad], &[]).is_err());
        assert!(save_deck(&mut c, Some(id), "", "", None, &[], &[NewCard { front: "only words".into(), picture: p("3.jpg"), ..Default::default() }]).is_err());
    }

    #[test]
    fn hard_cards_come_back_sooner() {
        assert_eq!([0, 1, 2, 3].map(|r| schedule(0.0, 2.3, r).0), [0.0, 1.0, 3.0, 7.0]);
        let mut c = fresh();
        let id = save_deck(&mut c, None, "D", "art:leaf", None, &[], &[card("hard"), card("easy")]).unwrap();
        let t = day("2026-12-27");
        let k = cards(&c, 1, Some(id), false, "2026-12-27").unwrap();
        rate(&c, 1, k[0].id, 0, t).unwrap();
        rate(&c, 1, k[1].id, 3, t).unwrap();
        let due = |d: &str, who| cards(&c, who, None, false, d).unwrap().len();
        assert_eq!((due("2026-12-27", 1), due("2027-01-02", 1), due("2027-01-03", 1)), (1, 1, 2), "across the new year too");
        assert_eq!(due("2026-12-27", 2), 2, "each learner has their own schedule");
        assert_eq!(cards(&c, 1, Some(id), true, "2026-12-27").unwrap().len(), 2);
        let (mut days, mut ease) = (0.0, 2.3);
        for _ in 0..30 {
            (days, ease) = schedule(days, ease, 3);
        }
        assert_eq!((days, ease), (365.0, 3.0));
        for _ in 0..30 {
            (days, ease) = schedule(days, ease, 0);
        }
        assert_eq!((days, ease), (0.0, 1.3));
        assert!(rate(&c, 1, k[0].id, 9, t).is_err());
    }

    #[test]
    fn mistakes_list_tracks_wrong_answers_until_fixed_on_two_different_days() {
        let mut c = fresh();
        let d = save_deck(&mut c, None, "D", "art:leaf", None,
            &[q("mcq", "Never wrong", &["a", "b"]), q("mcq", "Only wrong", &["a", "b"]), q("mcq", "Fixed same day", &["a", "b"]), q("mcq", "Fixed on two days", &["a", "b"]), q("mcq", "Tied timestamp", &["a", "b"])],
            &[]).unwrap();
        let qs = questions(&c, 1, &Home::Deck(d)).unwrap();
        let (never, only_wrong, same_day, two_days, tied) = (qs[0].id, qs[1].id, qs[2].id, qs[3].id, qs[4].id);
        let mark = |c: &Connection, learner: i64, q: i64, correct: bool, ts: i64| {
            c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(?1,?2,?3,?4)", params![learner, q, correct, ts]).unwrap();
        };
        let ts_on = |date: &str| date.parse::<chrono::NaiveDate>().unwrap().and_hms_opt(12, 0, 0).unwrap().and_utc().timestamp();
        let (day1, day2) = (ts_on("2026-01-01"), ts_on("2026-01-03"));

        mark(&c, 1, never, true, day1);
        mark(&c, 1, only_wrong, false, day1);
        mark(&c, 1, same_day, false, day1);
        mark(&c, 1, same_day, true, day1 + 60);
        mark(&c, 1, same_day, true, day1 + 120);
        mark(&c, 1, two_days, false, day1);
        mark(&c, 1, two_days, true, day1 + 60);
        mark(&c, 1, two_days, true, day2);
        // The wrong and right answers land in the very same second; only insertion order tells them apart.
        mark(&c, 1, tied, false, day1);
        mark(&c, 1, tied, true, day1);
        mark(&c, 1, tied, true, day2);

        let ids = |learner| mistakes(&c, learner).unwrap().iter().map(|x| x.id).collect::<Vec<_>>();
        assert_eq!(ids(1), vec![only_wrong, same_day], "never wrong is never listed; two rights on the same day don't clear it, but two different days do, even when a tie needs breaking by insertion order");

        c.execute("INSERT INTO learner(name) VALUES('Two')", []).unwrap();
        mark(&c, 2, never, false, day1);
        assert_eq!(ids(2), vec![never], "each learner has their own mistakes");
        assert_eq!(ids(1), vec![only_wrong, same_day], "one learner's wrong answer doesn't add it to another's list");
    }
}
