//! Runs the real downloader and media server against a small, badly behaved web server.
use super::*;
use axum::{body::Body, extract::State as Ax, http::HeaderMap, response::Response, routing::get, Router};
use std::sync::atomic::AtomicUsize;
use std::time::Duration;

const SIZE: usize = 3_000_000;

fn data() -> Vec<u8> {
    (0..SIZE).map(|i| (i * 7 % 251) as u8).collect()
}

fn shared(name: &str) -> Arc<Shared> {
    let dir = std::env::temp_dir().join(format!("studyshelf-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let c = db::open(&dir).unwrap();
    db::set_setting(&c, "keepFree", "0").unwrap();
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    Arc::new(Shared { db: Mutex::new(c), dir, ai: http.clone(), http, token: "t".into(), paused: AtomicBool::new(false), current: AtomicI64::new(0), wake: Notify::new(), app: None, pending_import: Mutex::new(None), pending_folder: Mutex::new(None) })
}

/// Drops the connection halfway through the first answer, then honours Range.
async fn flaky(Ax(hits): Ax<Arc<AtomicUsize>>, h: HeaderMap) -> Response {
    let d = data();
    let n = hits.fetch_add(1, Ordering::SeqCst);
    let b = Response::builder().header("etag", "\"v1\"").header("content-type", "video/mp4");
    if n == 0 {
        let half = d[..SIZE / 2].to_vec();
        let s = futures_util::stream::iter(vec![Ok(half), Err(std::io::Error::other("cut"))]);
        return b.header("content-length", SIZE).body(Body::from_stream(s)).unwrap();
    }
    let from: usize = h.get("range").map(|r| r.to_str().unwrap().trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap()).unwrap_or(0);
    assert_eq!(h.get("if-range").unwrap(), "\"v1\"");
    assert!(from > 0, "should carry on, not start over");
    b.status(206).header("content-range", format!("bytes {from}-{}/{SIZE}", SIZE - 1)).body(Body::from(d[from..].to_vec())).unwrap()
}

async fn listen(r: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let a = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
    a
}

fn add(s: &Shared, url: &str) -> (i64, i64) {
    let v = vec![sources::Variant { label: "480p".into(), height: 480, url: url.into(), bytes: 0 }];
    let l = NewLesson { title: "One".into(), kind: "video".into(), url: url.into(), duration: 0.0, variants: v, bytes: 0 };
    let mut c = s.db.lock();
    let k = db::create_course(&mut c, &db::NewCourse { title: "C", source: "link", url, cover: "art:1", cover_credit: None, collection: "", licence: None }, &[l]).unwrap();
    let id = db::lessons(&c, 1, k).unwrap()[0].id;
    downloads::queue(&c, &[id], "720p").unwrap();
    (k, id)
}

async fn until(s: &Shared, f: impl Fn(&Connection) -> bool) {
    for _ in 0..150 {
        if f(&s.db.lock()) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("took too long: {:?}", downloads::jobs(&s.db.lock()).unwrap().iter().map(|j| (j.state.clone(), j.error.clone())).collect::<Vec<_>>());
}

#[tokio::test]
async fn download_survives_a_dropped_connection_and_plays_back() {
    let s = shared("resume");
    let web = listen(Router::new().route("/a.mp4", get(flaky)).with_state(Arc::new(AtomicUsize::new(0)))).await;
    let (k, id) = add(&s, &format!("{web}/a.mp4"));
    tokio::spawn(downloads::run(s.clone()));
    until(&s, |c| db::lessons(c, 1, k).unwrap()[0].saved).await;
    assert_eq!(std::fs::read(s.dir.join(format!("videos/{id}.mp4"))).unwrap(), data());
    assert!(downloads::jobs(&s.db.lock()).unwrap().is_empty());

    let base = listen(media::router(s.clone())).await;
    let r = s.http.get(format!("{base}/t/video/{id}")).header("range", "bytes=100-199").send().await.unwrap();
    assert_eq!(r.status(), 206);
    assert_eq!(r.bytes().await.unwrap().as_ref(), &data()[100..200]);
    for bad in ["/video/1", "/wrong/video/1", "/t/cover/..%2Fstudyshelf.db", "/t/youtube/short", "/t/youtube/aaaaaaaaaa'", "/t/video/999"] {
        assert_eq!(s.http.get(format!("{base}{bad}")).send().await.unwrap().status(), 404, "{bad}");
    }
    let yt = s.http.get(format!("{base}/t/youtube/dQw4w9WgXcQ")).send().await.unwrap();
    assert_eq!(yt.headers()["referrer-policy"], "strict-origin-when-cross-origin");

    downloads::remove_saved(&s.db.lock(), &s.dir, &[id]).unwrap();
    assert!(!s.dir.join(format!("videos/{id}.mp4")).exists());
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[tokio::test]
async fn web_pages_and_refusals_fail_clearly() {
    let s = shared("refuse");
    let web = listen(Router::new().route("/page.mp4", get(|| async { axum::response::Html("<p>Sign in</p>") }))).await;
    add(&s, &format!("{web}/page.mp4"));
    add(&s, &format!("{web}/missing.mp4"));
    tokio::spawn(downloads::run(s.clone()));
    until(&s, |c| downloads::jobs(c).unwrap().iter().all(|j| j.state == "failed")).await;
    let j = downloads::jobs(&s.db.lock()).unwrap();
    assert!(j[0].error.as_ref().unwrap().contains("web page"));
    assert!(j[1].error.as_ref().unwrap().contains("404"));
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn own_folders_are_never_deleted() {
    let s = shared("own");
    let mine = s.dir.join("mine.mp4");
    std::fs::write(&mine, "x").unwrap();
    let (_, id) = add(&s, "https://x.org/a.mp4");
    let c = s.db.lock();
    c.execute("UPDATE lesson SET saved_path=?1", [mine.to_string_lossy()]).unwrap();
    downloads::remove_saved(&c, &s.dir, &[id]).unwrap();
    assert!(mine.exists());
    drop(c);
    let _ = std::fs::remove_dir_all(&s.dir);
}

/// Stands in for both kinds of AI service. The model's name decides how it behaves.
async fn fake_ai(uri: axum::http::Uri, h: HeaderMap, axum::Json(b): axum::Json<serde_json::Value>) -> Response {
    use serde_json::json;
    let claude = uri.path() == "/v1/messages";
    let key = if claude { h.get("x-api-key").is_some_and(|k| k == "k") && h.contains_key("anthropic-version") } else { h.get("authorization").is_some_and(|k| k == "Bearer k") };
    let content = &b["messages"][0]["content"];
    let pictures = content.as_array().map_or(0, |c| c.iter().filter(|x| x["type"] == "image" || x["type"] == "image_url").count());
    let reply = |t: &str, stop: &str| if claude {
        json!({"content":[{"type":"thinking","thinking":"hidden"},{"type":"text","text":t}],"stop_reason":stop})
    } else {
        json!({"choices":[{"message":{"content":t},"finish_reason":stop}]})
    };
    let (code, body) = match b["model"].as_str().unwrap() {
        _ if !key => (401, json!({})),
        "busy" => (529, json!({})),
        "limit" => (429, json!({})),
        "poor" => (400, json!({"error":{"message":"Your credit balance is too low"}})),
        "away" => (302, json!({})),
        "cut" => (200, reply("half", if claude { "max_tokens" } else { "length" })),
        "no" => (200, reply("", if claude { "refusal" } else { "content_filter" })),
        "silent" => (200, reply(" ", "end_turn")),
        _ => (200, reply(&format!("pictures {pictures}"), "end_turn")),
    };
    Response::builder().status(code).header("location", "https://example.org/").header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn ai_services_answer_and_fail_clearly() {
    let web = listen(Router::new().fallback(axum::routing::post(fake_ai))).await;
    let http = ai::client();
    for claude in [true, false] {
        let s = |model: &str, key: &str| ai::Service { claude, base: web.clone(), model: model.into(), key: key.into() };
        assert_eq!(ai::ask(&http, &s("m", "k"), "hi", &[]).await.unwrap(), "pictures 0");
        assert_eq!(ai::ask(&http, &s("m", "k"), "hi", &[vec![1], vec![2]]).await.unwrap(), "pictures 2");
        for (model, want) in [("busy", "busy"), ("limit", "limit"), ("poor", "credit"), ("away", "error 302"), ("cut", "cut short"), ("no", "declined"), ("silent", "empty")] {
            let m = ai::ask(&http, &s(model, "k"), "hi", &[]).await.unwrap_err();
            assert!(m.contains(want), "{model}: {m}");
        }
        assert!(ai::ask(&http, &s("m", "wrong"), "hi", &[]).await.unwrap_err().contains("key"));
    }
    let plain = ai::Service { claude: false, base: "http://ai.example.org".into(), model: "m".into(), key: "secret".into() };
    assert!(ai::ask(&http, &plain, "hi", &[]).await.unwrap_err().contains("https://"));
}

#[test]
fn the_window_never_sees_a_key() {
    let _g = keys::test_guard();
    let s = shared("keys");
    let c = s.db.lock();
    assert!(!settings(&c).ai_ready);
    db::set_setting(&c, "aiKey", "sk-very-secret").unwrap();
    db::set_setting(&c, "youtubeKey", "yt-very-secret").unwrap();
    let shown = settings(&c);
    assert!(shown.ai_ready && shown.has_ai_key && shown.has_key);
    assert!(!serde_json::to_string(&shown).unwrap().contains("secret"));
    assert!(!shown.ai_key_secure && !shown.key_secure, "a key put straight into the database isn't protected yet");
    db::set_setting(&c, "aiKind", "other").unwrap();
    assert!(!settings(&c).has_ai_key, "each service has its own key");
    db::set_setting(&c, "aiBase", "http://localhost:11434/v1").unwrap();
    db::set_setting(&c, "aiModelOther", "small").unwrap();
    assert!(settings(&c).ai_ready, "an AI on this computer needs no key");
    drop(c);
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn unsaved_photos_are_cleared() {
    let s = shared("photos");
    let jpg = [0xff, 0xd8, 0xff, 0xe0, 1, 2];
    let (a, b) = (keep_photo(&s.dir, &jpg).unwrap(), { std::thread::sleep(Duration::from_millis(2)); keep_photo(&s.dir, &jpg).unwrap() });
    assert!(keep_photo(&s.dir, b"<svg onload=x>").is_err());
    let d = study::Doc { kind: "photo".into(), title: "T".into(), photos: vec![a.clone()], ..Default::default() };
    study::save_doc(&s.db.lock(), 1, &d).unwrap();
    std::thread::sleep(Duration::from_millis(2));
    let on_card = keep_photo(&s.dir, &jpg).unwrap();
    study::save_deck(&mut s.db.lock(), None, "D", "", None, &[], &[study::NewCard { back: "x".into(), picture: Some(on_card.clone()), ..Default::default() }]).unwrap();
    sweep_photos(&s.db.lock(), &s.dir);
    assert!(s.dir.join("photos").join(a).exists() && !s.dir.join("photos").join(b).exists());
    assert!(s.dir.join("photos").join(on_card).exists(), "a picture on a card is in use");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[tokio::test]
async fn web_pages_come_in_but_other_files_do_not() {
    let web = listen(Router::new().route("/a", get(|| async { axum::response::Html("<p>Hello</p>") })).route("/b.pdf", get(|| async { ([("content-type", "application/pdf")], "%PDF") }))).await;
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    assert!(sources::page(&http, &format!("{web}/a")).await.unwrap().html.contains("Hello"));
    assert!(sources::page(&http, &format!("{web}/b.pdf")).await.err().unwrap().contains("PDF"));
    assert!(sources::page(&http, &format!("{web}/none")).await.err().unwrap().contains("404"));
    assert!(sources::page(&http, "file:///etc/passwd").await.is_err());
}
