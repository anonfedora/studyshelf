//! A tiny web server that only this computer can reach.
//! It streams saved videos straight from disk (never loading them into memory),
//! and hosts the page that holds the YouTube or Vimeo player. Those players refuse
//! to run without a normal web address around them, which is YouTube's "error 153".

use crate::{sources, Shared};
use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use rusqlite::OptionalExtension;
use std::sync::Arc;
use tower::ServiceExt;
use tower_http::services::ServeFile;

pub fn router(s: Arc<Shared>) -> Router {
    // The random part of the address keeps other programs and web pages out.
    let base = format!("/{}", s.token);
    Router::new()
        .route(&format!("{base}/video/{{id}}"), get(video))
        .route(&format!("{base}/cover/{{name}}"), get(cover))
        .route(&format!("{base}/photo/{{name}}"), get(photo))
        .route(&format!("{base}/youtube/{{id}}"), get(youtube))
        .route(&format!("{base}/vimeo/{{id}}"), get(vimeo))
        .route(&format!("{base}/vimeo/{{id}}/{{hash}}"), get(vimeo_hash))
        .with_state(s)
}

async fn serve(path: std::path::PathBuf, req: Request) -> Response {
    match ServeFile::new(path).oneshot(req).await {
        Ok(r) => r.map(Body::new).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn video(State(s): State<Arc<Shared>>, Path(id): Path<i64>, req: Request) -> Response {
    let path: Option<String> = s.db.lock()
        .query_row("SELECT CASE WHEN saved_path IS NOT NULL THEN saved_path WHEN kind='file' THEN url END FROM lesson WHERE id=?1", [id], |r| r.get(0))
        .optional().ok().flatten().flatten();
    match path {
        Some(p) => serve(p.into(), req).await,
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn cover(s: State<Arc<Shared>>, name: Path<String>, req: Request) -> Response {
    picture(s, "covers", name, req).await
}

async fn photo(s: State<Arc<Shared>>, name: Path<String>, req: Request) -> Response {
    picture(s, "photos", name, req).await
}

async fn picture(State(s): State<Arc<Shared>>, folder: &str, Path(name): Path<String>, req: Request) -> Response {
    if !crate::study::safe_name(&name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut r = serve(s.dir.join(folder).join(name), req).await;
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("max-age=604800"));
    r
}

const HEAD: &str = r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin">
<title>Player</title><style>html,body,#p,iframe{margin:0;width:100%;height:100%;border:0;background:#000;overflow:hidden}</style><div id="p"></div>
<script>const tell=(m)=>parent.postMessage({studyshelf:1,...m},'*');let api=null;
addEventListener('message',(ev)=>{if(ev.source===parent&&api&&ev.data&&typeof ev.data.seek==='number')api.seek(ev.data.seek)});
const start=Math.max(0,+(new URLSearchParams(location.search).get('t')||0)||0);
setTimeout(()=>{if(!api)tell({error:'offline'})},15000);</script>"#;

fn page(body: String) -> Response {
    let mut r = Html(format!("{HEAD}{body}")).into_response();
    r.headers_mut().insert(header::REFERRER_POLICY, HeaderValue::from_static("strict-origin-when-cross-origin"));
    r
}

async fn youtube(Path(id): Path<String>) -> Response {
    if !sources::is_video_id(&id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    page(format!(r#"<script>
function onYouTubeIframeAPIReady(){{
  const y=new YT.Player('p',{{videoId:'{id}',width:'100%',height:'100%',
    playerVars:{{start:Math.floor(start),playsinline:1,rel:0,origin:location.origin,widget_referrer:'https://app.studyshelf.desktop'}},
    events:{{onReady:()=>{{api={{seek:(t)=>{{y.seekTo(t,true);y.playVideo()}}}};tell({{ready:1}})}},
      onStateChange:(ev)=>{{send(ev.data);}},onError:(ev)=>tell({{error:ev.data}})}}}});
  const send=(s)=>tell({{at:y.getCurrentTime()||0,length:y.getDuration()||0,playing:s===1,ended:s===0}});
  setInterval(()=>{{if(api&&y.getPlayerState()===1)send(1)}},1000);
}}
</script><script src="https://www.youtube.com/iframe_api" onerror="tell({{error:'offline'}})"></script>"#))
}

fn vimeo_page(id: &str, hash: &str) -> Response {
    if !id.chars().all(|c| c.is_ascii_digit()) || !hash.chars().all(|c| c.is_ascii_alphanumeric()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let h = if hash.is_empty() { String::new() } else { format!("&h={hash}") };
    page(format!(r#"<script src="https://player.vimeo.com/api/player.js" onerror="tell({{error:'offline'}})"></script><script>
if(window.Vimeo){{
  const f=document.createElement('iframe');f.allow='autoplay; fullscreen; picture-in-picture';f.allowFullscreen=true;
  f.src='https://player.vimeo.com/video/{id}?dnt=1{h}';document.getElementById('p').replaceWith(f);
  const v=new Vimeo.Player(f);let last=0;
  v.ready().then(()=>{{api={{seek:(t)=>{{v.setCurrentTime(t);v.play()}}}};if(start)v.setCurrentTime(start);tell({{ready:1}})}}).catch(()=>tell({{error:101}}));
  const send=(d,p,x)=>tell({{at:d.seconds||0,length:d.duration||0,playing:p,ended:!!x}});
  v.on('timeupdate',(d)=>{{const n=Date.now();if(n-last>1000){{last=n;send(d,true)}}}});
  v.on('pause',(d)=>send(d,false));v.on('ended',(d)=>send(d,false,true));
}}
</script>"#))
}

async fn vimeo(Path(id): Path<String>) -> Response {
    vimeo_page(&id, "")
}

async fn vimeo_hash(Path((id, hash)): Path<(String, String)>) -> Response {
    vimeo_page(&id, &hash)
}
