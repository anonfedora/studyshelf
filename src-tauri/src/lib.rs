mod ai;
mod backup;
mod db;
mod downloads;
mod keys;
mod media;
mod sources;
mod study;

use db::{e, Res};
use parking_lot::Mutex;
use rusqlite::{params, Connection};
use serde::Serialize;
use sources::{NewLesson, Preview};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicI64, Ordering},
    Arc,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

/// Everything the commands, the downloader and the media server share.
pub struct Shared {
    db: Mutex<Connection>,
    dir: PathBuf,
    http: reqwest::Client,
    ai: reqwest::Client,
    token: String,
    paused: AtomicBool,
    current: AtomicI64,
    wake: Notify,
    app: Option<AppHandle>,
    /// A backup file picked for import, held between showing what's inside it and confirming.
    pending_import: Mutex<Option<Vec<u8>>>,
    /// A folder picked for a broken folder course, held between showing how many lessons
    /// matched and confirming: the course, the new root, and the matches themselves.
    pending_folder: Mutex<Option<(i64, String, Vec<sources::Relinked>)>>,
}

impl Shared {
    /// Tells the window that downloads moved on.
    fn changed(&self) {
        if let Some(a) = &self.app {
            let _ = a.emit("downloads", ());
        }
    }
}

type App<'a> = State<'a, Arc<Shared>>;

struct Base(String);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    has_key: bool,
    /// Whether the YouTube key, if there is one, is in the computer's secure storage
    /// rather than sitting in the library file because that storage wasn't available.
    key_secure: bool,
    quality: String,
    auto_remove: bool,
    keep_free: i64,
    ai_ready: bool,
    ai_kind: String,
    ai_model: String,
    ai_base: String,
    has_ai_key: bool,
    ai_key_secure: bool,
}

#[derive(Serialize)]
struct Boot {
    base: String,
    learners: Vec<db::Learner>,
    settings: Settings,
}

fn settings(c: &Connection) -> Settings {
    let s = ai::service(c);
    Settings {
        has_key: keys::load(c, "youtubeKey").is_some(),
        key_secure: db::setting(c, "youtubeKey").filter(|v| !v.is_empty()).is_none(),
        quality: db::setting(c, "quality").unwrap_or_else(|| "480p".into()),
        auto_remove: db::setting(c, "autoRemove").as_deref() == Some("true"),
        keep_free: db::setting(c, "keepFree").and_then(|v| v.parse().ok()).unwrap_or(10),
        ai_ready: s.ready(),
        ai_kind: if s.claude { "claude" } else { "other" }.into(),
        has_ai_key: !s.key.is_empty(),
        ai_key_secure: db::setting(c, if s.claude { "aiKey" } else { "aiKeyOther" }).filter(|v| !v.is_empty()).is_none(),
        ai_model: s.model,
        ai_base: db::setting(c, "aiBase").unwrap_or_default(),
    }
}

#[tauri::command(async)]
fn boot(s: App, base: State<Base>) -> Res<Boot> {
    let c = s.db.lock();
    Ok(Boot { base: base.0.clone(), learners: db::learners(&c)?, settings: settings(&c) })
}

#[tauri::command(async)]
fn setting_save(s: App, key: String, value: String) -> Res<Settings> {
    let ok = match key.as_str() {
        "youtubeKey" => value.len() < 200,
        "quality" => ["360p", "480p", "720p", "1080p"].contains(&value.as_str()),
        "autoRemove" => value == "true" || value == "false",
        "keepFree" => value.parse::<u64>().is_ok_and(|v| v <= 500),
        "aiKind" => value == "claude" || value == "other",
        "aiKey" | "aiKeyOther" | "aiModel" | "aiModelOther" | "aiBase" => value.len() < 400 && !value.trim().contains(char::is_whitespace),
        _ => false,
    };
    if !ok {
        return Err("That setting can't be saved.".into());
    }
    let c = s.db.lock();
    if keys::SECRET_SETTINGS.contains(&key.as_str()) {
        keys::save(&c, &key, value.trim())?;
    } else {
        db::set_setting(&c, &key, value.trim())?;
    }
    Ok(settings(&c))
}

#[tauri::command(async)]
fn learner_save(s: App, id: Option<i64>, name: String) -> Res<Vec<db::Learner>> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 {
        return Err("Type a name of up to 40 letters.".into());
    }
    let c = s.db.lock();
    match id {
        Some(id) => c.execute("UPDATE learner SET name=?2 WHERE id=?1", params![id, name]),
        None => c.execute("INSERT INTO learner(name) VALUES(?1)", [name]),
    }.map_err(e)?;
    db::learners(&c)
}

#[derive(Serialize)]
struct Shelf {
    courses: Vec<db::Course>,
    /// The lesson to carry on with, from the course opened last
    resume: Option<db::Lesson>,
}

#[tauri::command(async)]
fn shelf(s: App, learner: i64) -> Res<Shelf> {
    let c = s.db.lock();
    let courses = db::courses(&c, learner)?;
    let resume = match courses.first() {
        Some(k) => db::resume(&c, learner, k.id)?,
        None => None,
    };
    Ok(Shelf { courses, resume })
}

#[derive(Serialize)]
struct Opened {
    course: db::Course,
    lessons: Vec<db::Lesson>,
    resume: Option<i64>,
}

#[tauri::command(async)]
fn course_open(s: App, learner: i64, id: i64) -> Res<Opened> {
    let c = s.db.lock();
    Ok(Opened { course: db::course(&c, learner, id)?, lessons: db::lessons(&c, learner, id)?, resume: db::resume(&c, learner, id)?.map(|l| l.id) })
}

fn key(s: &Shared) -> Option<String> {
    keys::load(&s.db.lock(), "youtubeKey")
}

#[tauri::command]
async fn course_preview(s: App<'_>, source: String, input: String) -> Res<Preview> {
    if input.len() > 60_000 {
        return Err("That's too much text at once.".into());
    }
    match source.as_str() {
        "youtube" => {
            let k = key(&s);
            sources::youtube(&s.http, &input, k.as_deref()).await
        }
        "vimeo" => sources::vimeo(&s.http, &input).await,
        "archive" => sources::archive(&s.http, &input).await,
        "link" => sources::direct(&input),
        "folder" => tauri::async_runtime::spawn_blocking(move || sources::folder(&input)).await.map_err(e)?,
        "site" => sources::site(&input),
        _ => Err("Choose where the course is.".into()),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewCourse {
    title: String,
    source: String,
    url: String,
    licence: Option<String>,
    collection: String,
    cover: String,
    cover_credit: Option<String>,
    lessons: Vec<NewLesson>,
    /// How many lessons to save for offline, from the first
    save: usize,
    quality: String,
}

#[tauri::command(async)]
fn course_create(s: App, course: NewCourse) -> Res<i64> {
    let n = db::NewCourse {
        title: &course.title, source: &course.source, url: &course.url, cover: &course.cover, cover_credit: course.cover_credit.as_deref(),
        collection: &course.collection, licence: course.licence.as_deref(),
    };
    let mut c = s.db.lock();
    let id = db::create_course(&mut c, &n, &course.lessons)?;
    if course.save > 0 {
        let ids: Vec<i64> = db::lessons(&c, 0, id)?.iter().take(course.save).map(|l| l.id).collect();
        downloads::queue(&c, &ids, &course.quality)?;
    }
    drop(c);
    s.wake.notify_one();
    Ok(id)
}

#[tauri::command(async)]
fn course_update(s: App, id: i64, title: String, collection: String) -> Res<()> {
    if title.trim().is_empty() {
        return Err("Give the course a name.".into());
    }
    s.db.lock().execute("UPDATE course SET title=?2,collection=?3 WHERE id=?1", params![id, title.trim(), collection.trim()]).map_err(e)?;
    Ok(())
}

#[tauri::command(async)]
fn course_quality(s: App, id: i64, quality: Option<String>) -> Res<()> {
    s.db.lock().execute("UPDATE course SET quality=?2 WHERE id=?1", params![id, quality]).map_err(e)?;
    Ok(())
}

#[tauri::command(async)]
fn course_delete(s: App, id: i64) -> Res<()> {
    let ids: Vec<i64> = db::all(&s.db.lock(), "SELECT j.id FROM job j JOIN lesson l ON l.id=j.lesson_id WHERE l.course_id=?1", [id], |r| r.get(0))?;
    for j in ids {
        downloads::cancel(&s, j)?;
    }
    let c = s.db.lock();
    let k = db::course(&c, 0, id)?;
    let ids: Vec<i64> = db::lessons(&c, 0, id)?.iter().map(|l| l.id).collect();
    downloads::remove_saved(&c, &s.dir, &ids)?;
    c.execute("DELETE FROM course WHERE id=?1", [id]).map_err(e)?;
    if let Some(f) = k.cover.strip_prefix("file:").filter(|f| !f.contains(['/', '\\'])) {
        let _ = std::fs::remove_file(s.dir.join("covers").join(f));
    }
    Ok(())
}

/// YouTube asks apps not to keep its titles longer than 30 days without checking them again.
#[tauri::command]
async fn course_refresh(s: App<'_>, id: i64) -> Res<bool> {
    let k = db::course(&s.db.lock(), 0, id)?;
    if k.source != "youtube" || db::now() - k.refreshed_at < 25 * 86_400 {
        return Ok(false);
    }
    let yt = key(&s);
    let p = sources::youtube(&s.http, &k.url, yt.as_deref()).await?;
    db::refresh_course(&mut s.db.lock(), id, &p.lessons)?;
    Ok(true)
}

fn tidy(s: &Shared, c: &Connection, lesson: i64) {
    if db::setting(c, "autoRemove").as_deref() == Some("true") && db::finished_by_all(c, lesson).unwrap_or(false) {
        let _ = downloads::remove_saved(c, &s.dir, &[lesson]);
    }
}

#[tauri::command(async)]
fn progress_save(s: App, learner: i64, lesson: i64, position: f64, duration: f64, watched: f64) -> Res<bool> {
    db::save_progress(&s.db.lock(), learner, lesson, position, duration, watched, &db::today())
}

#[tauri::command(async)]
fn lesson_done(s: App, learner: i64, lesson: i64, done: bool) -> Res<()> {
    db::set_done(&s.db.lock(), learner, lesson, done)
}

/// Called when the player lets go of a lesson, so a finished file isn't deleted while it plays.
#[tauri::command(async)]
fn lesson_left(s: App, lesson: i64) {
    tidy(&s, &s.db.lock(), lesson);
}

#[tauri::command(async)]
fn lessons_add(s: App, course: i64, titles: Vec<String>) -> Res<()> {
    let mut c = s.db.lock();
    let k = db::course(&c, 0, course)?;
    if k.source != "site" {
        return Err("Lessons for this course come from its source.".into());
    }
    let tx = c.transaction().map_err(e)?;
    for t in titles.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).take(500) {
        tx.execute("INSERT INTO lesson(course_id,pos,title,kind,url) VALUES(?1,(SELECT ifnull(max(pos),-1)+1 FROM lesson WHERE course_id=?1),?2,'site',?3)", params![course, t, k.url]).map_err(e)?;
    }
    tx.commit().map_err(e)
}

#[tauri::command(async)]
fn notes(s: App, learner: i64, lesson: i64) -> Res<Vec<db::Note>> {
    db::notes(&s.db.lock(), learner, lesson)
}

#[tauri::command(async)]
fn note_add(s: App, learner: i64, lesson: i64, at: f64, text: String) -> Res<Vec<db::Note>> {
    let c = s.db.lock();
    if !text.trim().is_empty() {
        c.execute("INSERT INTO note(learner_id,lesson_id,at,text) VALUES(?1,?2,?3,?4)", params![learner, lesson, at.max(0.0), text.trim()]).map_err(e)?;
    }
    db::notes(&c, learner, lesson)
}

#[tauri::command(async)]
fn note_delete(s: App, learner: i64, lesson: i64, id: i64) -> Res<Vec<db::Note>> {
    let c = s.db.lock();
    c.execute("DELETE FROM note WHERE id=?1 AND learner_id=?2", [id, learner]).map_err(e)?;
    db::notes(&c, learner, lesson)
}

#[tauri::command(async)]
fn practice(s: App, learner: i64) -> Res<Vec<db::Practice>> {
    db::practice(&s.db.lock(), learner)
}

/// Exactly one of the two says where the questions live.
fn home(lesson: Option<i64>, deck: Option<i64>) -> Res<study::Home> {
    match (lesson, deck) {
        (Some(l), None) => Ok(study::Home::Lesson(l)),
        (None, Some(d)) => Ok(study::Home::Deck(d)),
        _ => Err("Choose a lesson or a deck.".into()),
    }
}

#[tauri::command(async)]
fn questions(s: App, learner: i64, lesson: Option<i64>, deck: Option<i64>) -> Res<Vec<db::Question>> {
    study::questions(&s.db.lock(), learner, &home(lesson, deck)?)
}

#[tauri::command(async)]
fn questions_mixed(s: App, learner: i64) -> Res<Vec<db::Question>> {
    study::mixed(&s.db.lock(), learner, 15)
}

#[tauri::command(async)]
fn questions_mistakes(s: App, learner: i64) -> Res<Vec<db::Question>> {
    study::mistakes(&s.db.lock(), learner)
}

#[tauri::command(async)]
fn mistakes_count(s: App, learner: i64) -> Res<i64> {
    Ok(study::mistakes(&s.db.lock(), learner)?.len() as i64)
}

/// Saves all the questions, or none of them.
#[tauri::command(async)]
fn questions_add(s: App, learner: i64, lesson: Option<i64>, deck: Option<i64>, list: Vec<study::NewQuestion>) -> Res<Vec<db::Question>> {
    let h = home(lesson, deck)?;
    let mut c = s.db.lock();
    let tx = c.transaction().map_err(e)?;
    for q in &list {
        study::add_question(&tx, &h, q)?;
    }
    tx.commit().map_err(e)?;
    study::questions(&c, learner, &h)
}

#[tauri::command(async)]
fn question_delete(s: App, id: i64) -> Res<()> {
    s.db.lock().execute("DELETE FROM question WHERE id=?1", [id]).map_err(e)?;
    Ok(())
}

#[tauri::command(async)]
fn answer_add(s: App, learner: i64, question: i64, correct: bool) -> Res<()> {
    s.db.lock().execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(?1,?2,?3,?4)", params![learner, question, correct, db::now()]).map_err(e)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Notebook {
    docs: Vec<study::DocRow>,
    lessons: Vec<study::LessonNotes>,
}

#[tauri::command(async)]
fn notebook(s: App, learner: i64) -> Res<Notebook> {
    let c = s.db.lock();
    Ok(Notebook { docs: study::docs(&c, learner)?, lessons: study::lesson_notes(&c, learner)? })
}

#[tauri::command(async)]
fn doc_open(s: App, learner: i64, id: i64) -> Res<study::Doc> {
    study::doc(&s.db.lock(), learner, id)
}

#[tauri::command(async)]
fn doc_save(s: App, learner: i64, doc: study::Doc) -> Res<i64> {
    study::save_doc(&s.db.lock(), learner, &doc)
}

#[tauri::command(async)]
fn doc_delete(s: App, learner: i64, id: i64) -> Res<()> {
    let c = s.db.lock();
    let d = study::doc(&c, learner, id)?;
    c.execute("DELETE FROM doc WHERE id=?1", [id]).map_err(e)?;
    for p in d.photos.iter().chain(&d.file).filter(|p| study::safe_name(p)) {
        let _ = std::fs::remove_file(s.dir.join("photos").join(p));
    }
    Ok(())
}

/// The window sends a photo it has already made smaller, as plain bytes.
#[tauri::command(async)]
fn photo_save(s: App, request: tauri::ipc::Request) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(b) = request.body() else {
        return Err("That photo couldn't be read.".into());
    };
    keep_photo(&s.dir, b)
}

fn keep_photo(dir: &std::path::Path, b: &[u8]) -> Res<String> {
    if !b.starts_with(&[0xff, 0xd8, 0xff]) || b.len() > 12_000_000 {
        return Err("That photo couldn't be read.".into());
    }
    let name = format!("{}.jpg", chrono::Utc::now().timestamp_micros());
    std::fs::create_dir_all(dir.join("photos")).map_err(e)?;
    std::fs::write(dir.join("photos").join(&name), b).map_err(e)?;
    Ok(name)
}

/// Keeps a copy of a PDF, so its pages can be read again or used for pictures.
#[tauri::command(async)]
fn file_save(s: App, request: tauri::ipc::Request) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(b) = request.body() else {
        return Err("That file couldn't be kept.".into());
    };
    if b.len() > 60_000_000 || !b[..b.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        return Err("Only a PDF of up to 60 MB can be kept.".into());
    }
    let name = format!("{}.pdf", chrono::Utc::now().timestamp_micros());
    std::fs::create_dir_all(s.dir.join("photos")).map_err(e)?;
    std::fs::write(s.dir.join("photos").join(&name), b).map_err(e)?;
    Ok(name)
}

#[tauri::command(async)]
fn doc_file(s: App, learner: i64, id: i64) -> Res<tauri::ipc::Response> {
    let f = study::doc(&s.db.lock(), learner, id)?.file.filter(|f| study::safe_name(f)).ok_or("This note has no PDF kept with it.")?;
    Ok(tauri::ipc::Response::new(std::fs::read(s.dir.join("photos").join(f)).map_err(|_| "The PDF is no longer here.")?))
}

/// A finished timed quiz. All its answers are saved together.
#[tauri::command(async)]
fn answers_add(s: App, learner: i64, list: Vec<(i64, bool)>) -> Res<()> {
    let mut c = s.db.lock();
    let tx = c.transaction().map_err(e)?;
    for (q, ok) in list {
        tx.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(?1,?2,?3,?4)", params![learner, q, ok, db::now()]).map_err(e)?;
    }
    tx.commit().map_err(e)
}

/// Photos that were taken but whose note was never saved. Cleared when the app starts.
fn sweep_photos(c: &Connection, dir: &std::path::Path) {
    let Ok(rows) = db::all(c, "SELECT photos FROM doc", [], |r| r.get::<_, String>(0)) else { return };
    let Ok(used) = db::all(c, "SELECT picture FROM question UNION SELECT picture_after FROM question UNION SELECT picture FROM card UNION SELECT picture_after FROM card UNION SELECT file FROM doc", [], |r| r.get::<_, Option<String>>(0)) else { return };
    let kept: std::collections::HashSet<String> = rows.iter().flat_map(|p| serde_json::from_str::<Vec<String>>(p).unwrap_or_default()).chain(used.into_iter().flatten()).collect();
    for f in std::fs::read_dir(dir.join("photos")).into_iter().flatten().flatten() {
        if !kept.contains(f.file_name().to_string_lossy().as_ref()) {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

#[tauri::command]
async fn web_page(s: App<'_>, url: String) -> Res<sources::Page> {
    sources::page(&s.http, &url).await
}

/// Asks where to put the file, then writes it. The window can't choose a path by itself.
#[tauri::command]
async fn note_export(app: AppHandle, name: String, ext: String, data: Vec<u8>) -> Res<bool> {
    use tauri_plugin_dialog::DialogExt;
    if !["txt", "docx"].contains(&ext.as_str()) {
        return Err("Choose Word or text.".into());
    }
    let name: String = name.chars().map(|c| if c.is_alphanumeric() || " -_".contains(c) { c } else { ' ' }).take(80).collect();
    let file = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_file_name(format!("{}.{ext}", name.trim())).add_filter(ext.to_uppercase(), &[ext.as_str()]).blocking_save_file()
    }).await.map_err(e)?;
    let Some(f) = file else { return Ok(false) };
    std::fs::write(f.into_path().map_err(e)?, data).map_err(|x| format!("The file couldn't be saved: {x}"))?;
    Ok(true)
}

/// Opens the system's print window, which can also save as PDF.
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Res<()> {
    window.print().map_err(e)
}

#[tauri::command]
async fn ai_ask(s: App<'_>, prompt: String, photos: Vec<String>) -> Res<String> {
    let service = ai::service(&s.db.lock());
    let mut pics = Vec::new();
    for p in photos.iter().take(10) {
        if !study::safe_name(p) {
            return Err("That photo can't be used.".into());
        }
        pics.push(tokio::fs::read(s.dir.join("photos").join(p)).await.map_err(|_| "That photo is no longer here.")?);
    }
    ai::ask(&s.ai, &service, &prompt, &pics).await
}

#[tauri::command(async)]
fn decks(s: App, learner: i64) -> Res<Vec<study::DeckRow>> {
    study::decks(&s.db.lock(), learner, &db::today())
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn deck_save(s: App, id: Option<i64>, title: String, cover: String, doc: Option<i64>, questions: Vec<study::NewQuestion>, cards: Vec<study::NewCard>) -> Res<i64> {
    study::save_deck(&mut s.db.lock(), id, &title, &cover, doc, &questions, &cards)
}

#[tauri::command(async)]
fn deck_rename(s: App, id: i64, title: String) -> Res<()> {
    if title.trim().is_empty() {
        return Err("Give it a name.".into());
    }
    s.db.lock().execute("UPDATE deck SET title=?2 WHERE id=?1", params![id, title.trim()]).map_err(e)?;
    Ok(())
}

#[tauri::command(async)]
fn deck_delete(s: App, id: i64) -> Res<()> {
    s.db.lock().execute("DELETE FROM deck WHERE id=?1", [id]).map_err(e)?;
    Ok(())
}

/// Saves a whole topic (a deck broken into units and skills) in one go.
#[tauri::command(async)]
fn topic_save(s: App, title: String, cover: String, doc: Option<i64>, units: Vec<study::NewUnit>) -> Res<i64> {
    study::save_topic(&mut s.db.lock(), &title, &cover, doc, &units)
}

#[tauri::command(async)]
fn topic_overview(s: App, learner: i64, deck: i64) -> Res<study::Topic> {
    study::topic(&s.db.lock(), learner, deck)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NextExercise {
    question: db::Question,
    skill: String,
}

/// The next skill exercise to practise in a topic, or `None` once every skill is mastered.
#[tauri::command(async)]
fn topic_next(s: App, learner: i64, deck: i64) -> Res<Option<NextExercise>> {
    let c = s.db.lock();
    let Some(question) = study::next_exercise(&c, learner, deck)? else { return Ok(None) };
    let skill: String = c.query_row("SELECT sk.title FROM skill sk JOIN question q ON q.skill_id=sk.id WHERE q.id=?1", [question.id], |r| r.get(0)).map_err(e)?;
    Ok(Some(NextExercise { question, skill }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SkillMoved {
    level: i64,
    mastered: bool,
    /// Two or more wrong in a row: worth showing the explanation instead of just moving on.
    stuck: bool,
}

/// Answers one skill exercise: records the answer and moves that skill's mastery.
#[tauri::command(async)]
fn skill_answer(s: App, learner: i64, question: i64, correct: bool) -> Res<SkillMoved> {
    let c = s.db.lock();
    let skill: Option<i64> = c.query_row("SELECT skill_id FROM question WHERE id=?1", [question], |r| r.get(0)).map_err(e)?;
    let skill = skill.ok_or("That question isn't part of a skill.")?;
    c.execute("INSERT INTO answer(learner_id,question_id,correct,ts) VALUES(?1,?2,?3,?4)", params![learner, question, correct, db::now()]).map_err(e)?;
    let (level, streak) = study::mark_skill(&c, learner, skill, correct)?;
    Ok(SkillMoved { level, mastered: level >= study::MASTERED, stuck: study::stuck(level, streak) })
}

#[tauri::command(async)]
fn cards(s: App, learner: i64, deck: Option<i64>, every: bool) -> Res<Vec<study::Card>> {
    study::cards(&s.db.lock(), learner, deck, every, &db::today())
}

#[tauri::command(async)]
fn card_rate(s: App, learner: i64, card: i64, rating: i64) -> Res<()> {
    study::rate(&s.db.lock(), learner, card, rating, chrono::Local::now().date_naive())
}

#[tauri::command(async)]
fn card_delete(s: App, id: i64) -> Res<()> {
    s.db.lock().execute("DELETE FROM card WHERE id=?1", [id]).map_err(e)?;
    Ok(())
}

/// Saves everything to one file the learner picks. `None` if they cancelled the file dialog;
/// otherwise the number of saved-video bytes left out of it, so the window can mention it.
#[tauri::command]
async fn library_export(app: AppHandle, s: App<'_>) -> Res<Option<i64>> {
    use tauri_plugin_dialog::DialogExt;
    let (bytes, saved) = backup::export(&s.db.lock(), &s.dir)?;
    let name = format!("studyshelf-backup-{}.ssbk", db::today());
    let file = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_file_name(name).add_filter("StudyShelf backup", &["ssbk"]).blocking_save_file()
    }).await.map_err(e)?;
    let Some(f) = file else { return Ok(None) };
    std::fs::write(f.into_path().map_err(e)?, &bytes).map_err(|x| format!("The backup couldn't be saved: {x}"))?;
    Ok(Some(saved))
}

/// Opens a backup file and reports what's inside, without changing the library yet.
/// `None` if the learner cancelled the file dialog.
#[tauri::command]
async fn library_import_pick(app: AppHandle, s: App<'_>) -> Res<Option<backup::Manifest>> {
    use tauri_plugin_dialog::DialogExt;
    let file = tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter("StudyShelf backup", &["ssbk"]).blocking_pick_file()).await.map_err(e)?;
    let Some(f) = file else { return Ok(None) };
    let bytes = std::fs::read(f.into_path().map_err(e)?).map_err(|x| format!("That file couldn't be read: {x}"))?;
    let manifest = backup::inspect(&bytes)?;
    *s.pending_import.lock() = Some(bytes);
    Ok(Some(manifest))
}

/// Forgets a picked backup without importing it.
#[tauri::command(async)]
fn library_import_cancel(s: App) {
    *s.pending_import.lock() = None;
}

/// Replaces the library with the one most recently picked. The current library is backed up
/// first, and put back if anything here goes wrong.
#[tauri::command(async)]
fn library_import_confirm(s: App) -> Res<()> {
    let bytes = s.pending_import.lock().take().ok_or("Choose a backup file first.")?;
    backup::import(&s, &bytes)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderMatch {
    matched: i64,
    total: i64,
}

/// Opens a folder picker and matches its videos against a folder course's lessons, without
/// changing anything yet. `None` if the learner cancelled the dialog.
#[tauri::command]
async fn folder_find(app: AppHandle, s: App<'_>, course: i64) -> Res<Option<FolderMatch>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder()).await.map_err(e)?;
    let Some(f) = picked else { return Ok(None) };
    let new_root = f.into_path().map_err(e)?.to_string_lossy().into_owned();
    let (old_root, lessons) = {
        let c = s.db.lock();
        let k = db::course(&c, 0, course)?;
        if k.source != "folder" {
            return Err("This isn't a folder course.".into());
        }
        (k.url, db::all(&c, "SELECT id,url,bytes FROM lesson WHERE course_id=?1", [course], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?)
    };
    let total = lessons.len() as i64;
    let matched = sources::match_folder(&old_root, &lessons, &new_root);
    let count = matched.len() as i64;
    *s.pending_folder.lock() = Some((course, new_root, matched));
    Ok(Some(FolderMatch { matched: count, total }))
}

/// Forgets a picked folder without relinking the course to it.
#[tauri::command(async)]
fn folder_find_cancel(s: App) {
    *s.pending_folder.lock() = None;
}

/// Points the course at the folder most recently picked. Progress, notes and questions are
/// kept; a lesson that wasn't found just keeps pointing at its old, missing path.
#[tauri::command(async)]
fn folder_find_confirm(s: App) -> Res<()> {
    let (course, new_root, matched) = s.pending_folder.lock().take().ok_or("Choose a folder first.")?;
    db::relink_folder(&mut s.db.lock(), course, &new_root, &matched)
}

#[tauri::command(async)]
fn week(s: App, learner: i64) -> Res<Vec<db::Day>> {
    db::week(&s.db.lock(), learner)
}

#[tauri::command(async)]
fn streak(s: App, learner: i64) -> Res<db::Streak> {
    db::streak(&s.db.lock(), learner, &db::today())
}

#[tauri::command(async)]
fn search_mine(s: App, learner: i64, q: String) -> Res<Vec<db::Hit>> {
    db::search(&s.db.lock(), learner, &q)
}

#[tauri::command]
async fn search_web(s: App<'_>, site: String, q: String) -> Res<Vec<sources::Found>> {
    match site.as_str() {
        "youtube" => {
            let k = key(&s).ok_or("Searching YouTube needs a free YouTube key.")?;
            sources::search_youtube(&s.http, &q, &k).await
        }
        _ => sources::search_archive(&s.http, &q).await,
    }
}

#[tauri::command(async)]
fn recommend(s: App, learner: i64) -> Res<Vec<db::Tip>> {
    db::recommend(&s.db.lock(), learner)
}

#[tauri::command]
async fn pictures(s: App<'_>, q: String) -> Res<Vec<sources::Picture>> {
    sources::pictures(&s.http, &q).await
}

#[tauri::command]
async fn picture_save(s: App<'_>, url: String) -> Res<String> {
    sources::save_picture(&s.http, &url, &s.dir.join("covers")).await
}

#[derive(Serialize)]
struct Offline {
    jobs: Vec<downloads::Job>,
    paused: bool,
    storage: downloads::Storage,
}

#[tauri::command(async)]
fn offline(s: App) -> Res<Offline> {
    let jobs = downloads::jobs(&s.db.lock())?;
    Ok(Offline { jobs, paused: s.paused.load(Ordering::Relaxed), storage: downloads::storage(&s)? })
}

#[tauri::command(async)]
fn download(s: App, lessons: Vec<i64>, quality: String) -> Res<usize> {
    let n = downloads::queue(&s.db.lock(), &lessons, &quality)?;
    s.wake.notify_one();
    s.changed();
    Ok(n)
}

#[tauri::command(async)]
fn downloads_pause(s: App, paused: bool) {
    s.paused.store(paused, Ordering::Relaxed);
    s.wake.notify_one();
    s.changed();
}

#[tauri::command(async)]
fn download_retry(s: App, id: i64) -> Res<()> {
    s.db.lock().execute("UPDATE job SET state='queued',error=NULL WHERE id=?1 AND state='failed'", [id]).map_err(e)?;
    s.wake.notify_one();
    s.changed();
    Ok(())
}

#[tauri::command(async)]
fn download_cancel(s: App, id: i64) -> Res<()> {
    downloads::cancel(&s, id)?;
    s.changed();
    Ok(())
}

#[tauri::command(async)]
fn saved_remove(s: App, course: i64) -> Res<()> {
    let c = s.db.lock();
    let ids: Vec<i64> = db::lessons(&c, 0, course)?.iter().filter(|l| l.saved).map(|l| l.id).collect();
    downloads::remove_saved(&c, &s.dir, &ids)
}

fn token() -> String {
    use std::hash::{BuildHasher, Hasher, RandomState};
    // Each RandomState is seeded by the operating system.
    (0..2).map(|_| format!("{:016x}", RandomState::new().build_hasher().finish())).collect()
}

fn start(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // STUDYSHELF_DIR lets you try the app with a separate, empty library.
    let dir = std::env::var_os("STUDYSHELF_DIR").map(PathBuf::from).map_or_else(|| app.path().app_data_dir(), Ok)?;
    std::fs::create_dir_all(&dir)?;
    let c = db::open(&dir)?;
    keys::migrate(&c, &dir);
    sweep_photos(&c, &dir);
    let shared = Arc::new(Shared {
        db: Mutex::new(c), dir, http: sources::client(), ai: ai::client(), token: token(), paused: AtomicBool::new(false), current: AtomicI64::new(0),
        wake: Notify::new(), app: Some(app.handle().clone()), pending_import: Mutex::new(None), pending_folder: Mutex::new(None),
    });
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    app.manage(Base(format!("http://localhost:{}/{}", listener.local_addr()?.port(), shared.token)));
    let routes = media::router(shared.clone());
    // "localhost" can mean either address, so answer on both where the computer has both.
    let port = listener.local_addr()?.port();
    let other = std::net::TcpListener::bind(("::1", port)).ok().filter(|l| l.set_nonblocking(true).is_ok());
    for l in [Some(listener), other].into_iter().flatten() {
        let routes = routes.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(l) = tokio::net::TcpListener::from_std(l) {
                let _ = axum::serve(l, routes).await;
            }
        });
    }
    tauri::async_runtime::spawn(downloads::run(shared.clone()));
    app.manage(shared);
    Ok(())
}

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| start(app))
        .invoke_handler(tauri::generate_handler![
            boot, setting_save, learner_save, shelf, course_open, course_preview, course_create, course_update, course_quality, course_delete,
            course_refresh, progress_save, lesson_done, lesson_left, lessons_add, notes, note_add, note_delete, practice, questions, questions_mixed, questions_mistakes, mistakes_count, questions_add,
            question_delete, answer_add, week, streak, search_mine, search_web, recommend, pictures, picture_save, offline, download, downloads_pause,
            download_retry, download_cancel, saved_remove, notebook, doc_open, doc_save, doc_delete, photo_save, web_page, note_export,
            print_page, file_save, doc_file, answers_add, ai_ask, decks, deck_save, deck_rename, deck_delete, cards, card_rate, card_delete,
            library_export, library_import_pick, library_import_cancel, library_import_confirm,
            folder_find, folder_find_cancel, folder_find_confirm,
            topic_save, topic_overview, topic_next, skill_answer
        ])
        .run(tauri::generate_context!());
    if let Err(err) = result {
        eprintln!("StudyShelf couldn't start: {err}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests;
