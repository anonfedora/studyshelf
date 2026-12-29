//! Sends one request to the AI service the person chose. The key stays on this side; the window never sees it.

use crate::db::{setting, Res};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use serde_json::{json, Value};

pub const CLAUDE: &str = "https://api.anthropic.com";
pub const MODEL: &str = "claude-haiku-5-5";

#[derive(Clone)]
pub struct Service {
    pub claude: bool,
    pub base: String,
    pub model: String,
    pub key: String,
}

pub fn service(c: &Connection) -> Service {
    let get = |k| setting(c, k).unwrap_or_default();
    let claude = get("aiKind") != "other";
    let model = get(if claude { "aiModel" } else { "aiModelOther" });
    Service {
        claude,
        base: if claude { CLAUDE.into() } else { get("aiBase") },
        model: if model.is_empty() && claude { MODEL.into() } else { model },
        key: crate::keys::load(c, if claude { "aiKey" } else { "aiKeyOther" }).unwrap_or_default(),
    }
}

impl Service {
    fn local(&self) -> bool {
        url::Url::parse(&self.base).ok().and_then(|u| u.host_str().map(|h| matches!(h, "localhost" | "127.0.0.1"))).unwrap_or(false)
    }

    /// Ready when there's a key, or when the service runs on this computer.
    pub fn ready(&self) -> bool {
        !self.base.is_empty() && !self.model.is_empty() && (!self.key.is_empty() || (!self.claude && self.local()))
    }

    pub fn check(&self) -> Res<()> {
        if !self.ready() {
            return Err("Add an AI key first, or use copy and paste.".into());
        }
        let u = url::Url::parse(&self.base).map_err(|_| "The AI service's address isn't right.")?;
        // A key must never travel unprotected.
        if u.scheme() != "https" && !self.local() {
            return Err("The AI service's address has to start with https://".into());
        }
        Ok(())
    }
}

pub fn client() -> reqwest::Client {
    // Answers can take a while to start. Redirects are refused so the key can't be sent elsewhere.
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("web client")
}

pub async fn ask(http: &reqwest::Client, s: &Service, prompt: &str, photos: &[Vec<u8>]) -> Res<String> {
    s.check()?;
    let base = s.base.trim_end_matches('/');
    let pics = photos.iter().map(|p| STANDARD.encode(p));
    let r = if s.claude {
        let mut content: Vec<Value> = pics.map(|d| json!({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":d}})).collect();
        content.push(json!({"type":"text","text":prompt}));
        http.post(format!("{base}/v1/messages")).header("x-api-key", &s.key).header("anthropic-version", "2023-06-01")
            .json(&json!({"model": s.model, "max_tokens": 16000, "messages": [{"role":"user","content":content}]}))
    } else {
        let mut content: Vec<Value> = vec![json!({"type":"text","text":prompt})];
        content.extend(pics.map(|d| json!({"type":"image_url","image_url":{"url":format!("data:image/jpeg;base64,{d}")}})));
        // Many smaller services only take plain text, so only send parts when there's a picture.
        let content = if photos.is_empty() { json!(prompt) } else { json!(content) };
        let r = http.post(format!("{base}/chat/completions")).json(&json!({"model": s.model, "messages": [{"role":"user","content":content}]}));
        if s.key.is_empty() { r } else { r.bearer_auth(&s.key) }
    };
    let r = r.send().await.map_err(|x| if x.is_timeout() { "The AI took too long. Try fewer pages." } else { "Couldn't reach the AI service. Check your internet connection." }.to_string())?;
    let status = r.status().as_u16();
    let body: Value = r.json().await.unwrap_or_default();
    if status != 200 {
        let said = body["error"]["message"].as_str().unwrap_or("").chars().take(200).collect::<String>();
        return Err(match status {
            401 | 403 => "The AI service didn't accept the key. Check it in AI settings.".into(),
            402 => "The AI account is out of credit.".into(),
            404 => format!("The AI service doesn't know the model \"{}\". Check it in AI settings.", s.model),
            413 => "That's too much to send at once. Choose fewer pages.".into(),
            429 => "The AI service says you've reached a limit. Wait a little and try again.".into(),
            500.. => "The AI service is busy. Try again in a minute.".into(),
            _ if said.to_lowercase().contains("credit") => "The AI account is out of credit.".into(),
            _ => format!("The AI service refused the request (error {status}). {said}").trim().to_string(),
        });
    }
    let (text, stop) = if s.claude {
        // Skip any thinking blocks and keep the answer.
        let t: String = body["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect();
        (t, body["stop_reason"].as_str().unwrap_or("").to_string())
    } else {
        (body["choices"][0]["message"]["content"].as_str().unwrap_or("").to_string(), body["choices"][0]["finish_reason"].as_str().unwrap_or("").to_string())
    };
    match stop.as_str() {
        "refusal" | "content_filter" => Err("The AI declined to work on this text.".into()),
        "max_tokens" | "length" | "model_context_window_exceeded" => Err("The answer was cut short. Ask for fewer questions or pages.".into()),
        _ if text.trim().is_empty() => Err("The AI sent back an empty answer. Try again.".into()),
        _ => Ok(text),
    }
}
