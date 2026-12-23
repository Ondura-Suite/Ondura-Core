//! Microsoft Graph adapter (Microsoft 365 / Exchange Online).
//!
//! EWS is being switched off in Exchange Online (Oct 2026 – Apr 2027), so
//! Graph is the only long-term option for cloud mailboxes. Sync uses the
//! `messages/delta` endpoint; the delta link is stored as folder sync state.

pub mod auth;
pub mod drive;
pub mod pim;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use ondura_mail_core::model::{Address, AttachmentInfo, AutoReply, CategoryDef, DirectoryEntry, OrgInfo, Quota, ExternalAudience, FolderRole, FollowUp, Importance, MessageBody, OutgoingMessage, ResolvedAttachment};
use ondura_mail_core::preview::{MAX_EMBEDDED, MAX_INLINE_IMAGE, embed_images};
use ondura_mail_core::provider::{Ahead, FetchedBody, FolderChanges, MailProvider, RemoteFlags, RemoteFolder, RemoteMessage, add_body};
use ondura_mail_core::{Error, Result, SecretStore, smime};
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tracing::{debug, warn};

pub use auth::{TokenManager, TokenResponse, login_interactive, login_interactive_with_scopes};

pub(crate) const GRAPH: &str = "https://graph.microsoft.com/v1.0";
/// Initial sync only looks at messages from the last N days.
const INITIAL_DAYS: i64 = 90;
/// Attachments up to this total size are sent inline with the request;
/// larger ones go through an upload session.
const INLINE_ATTACHMENT_LIMIT: usize = 3 * 1024 * 1024;
/// Chunk size for upload sessions (must be a multiple of 320 KiB).
const UPLOAD_CHUNK: usize = 320 * 1024 * 12;
/// Largest file attachment Exchange Online accepts (upload session limit).
/// Bigger files are uploaded to the sender's OneDrive and shared as a link.
const MAX_ATTACHMENT: usize = 150 * 1024 * 1024;
/// Passed as `prefer` to send an `If-Match` header instead (Planner etags).
pub(crate) const IF_MATCH: &str = "If-Match:";
const PREFER_HTML: &str = "outlook.body-content-type=\"html\"";
const BODY_URL_SUFFIX: &str = "?$select=body,hasAttachments&$expand=attachments($select=id,name,contentType,size,isInline)";
const MESSAGE_SELECT: &str =
    "subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,isRead,flag,hasAttachments,importance,internetMessageId,categories,parentFolderId,inferenceClassification";

/// The size of a message (PidTagMessageSize) as an extended property.
const MESSAGE_SIZE: &str = "?$select=id&$expand=singleValueExtendedProperties($filter=id%20eq%20'Integer%200x0E08')";
/// Requests in one `$batch`; bodies are asked for in smaller ones.
const BATCH: usize = 20;

/// The address of a request: a path below `base`, or the address of the next
/// page as an earlier answer gave it. The token goes along with the request,
/// so only the server of `base` is asked.
pub(crate) fn address(base: &str, url: &str) -> Result<String> {
    if url.starts_with('/') {
        return Ok(format!("{base}{url}"));
    }
    let origin = |u: &str| reqwest::Url::parse(u).ok().map(|u| u.origin()).filter(|o| o.is_tuple());
    match origin(url) {
        Some(o) if Some(&o) == origin(base).as_ref() => Ok(url.to_string()),
        // "gone": a stored address like that is dropped, the sync starts over.
        _ => Err(Error::Protocol(format!("gone: {url} is not an address of {base}"))),
    }
}

/// Percent-encoding for a query parameter value.
pub(crate) fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// HTTP client configured with the shared rustls setup.
pub fn http_client() -> reqwest::Client {
    let mut tls = (*ondura_mail_core::net::tls_client_config()).clone();
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    reqwest::Client::builder()
        .tls_backend_preconfigured(tls)
        .redirect(ondura_mail_core::net::redirects())
        .user_agent(concat!("Ondura/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(60))
        .build()
        .expect("reqwest client")
}

// ------------------------------------------------------------------ JSON

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    value: Vec<T>,
    #[serde(rename = "@odata.nextLink")]
    next_link: Option<String>,
    #[serde(rename = "@odata.deltaLink")]
    delta_link: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GFolder {
    id: String,
    display_name: String,
    parent_folder_id: Option<String>,
    #[serde(default)]
    unread_item_count: u32,
    #[serde(default)]
    total_item_count: u32,
    #[serde(default)]
    child_folder_count: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GEmail {
    name: Option<String>,
    address: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GRecipient {
    email_address: GEmail,
}

impl GRecipient {
    fn to_address(&self) -> Option<Address> {
        Some(Address::new(self.email_address.name.clone(), self.email_address.address.clone()?))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GFlag {
    flag_status: Option<String>,
    start_date_time: Option<Value>,
    due_date_time: Option<Value>,
}

impl GFlag {
    fn follow_up(&self) -> FollowUp {
        // `dateTimeTimeZone`: the day is what Outlook shows.
        let day = |v: &Option<Value>| v.as_ref()?["dateTime"].as_str()?.get(..10)?.parse().ok();
        FollowUp { start: day(&self.start_date_time), due: day(&self.due_date_time), done: self.flag_status.as_deref() == Some("complete") }
    }
}

/// The `flag` of a follow-up for a PATCH. Graph needs a start date with a
/// due date, so a lone one is used for both.
fn graph_flag(f: &FollowUp, now: DateTime<Utc>) -> Value {
    let at = |d: chrono::NaiveDate| json!({ "dateTime": format!("{d}T00:00:00"), "timeZone": "UTC" });
    if f.done {
        return json!({ "flagStatus": "complete", "completedDateTime": { "dateTime": now.format("%Y-%m-%dT%H:%M:%S").to_string(), "timeZone": "UTC" } });
    }
    match (f.start.or(f.due), f.due.or(f.start)) {
        (Some(start), Some(due)) => json!({ "flagStatus": "flagged", "startDateTime": at(start), "dueDateTime": at(due) }),
        _ => json!({ "flagStatus": "flagged", "startDateTime": null, "dueDateTime": null }),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GMessage {
    id: String,
    subject: Option<String>,
    from: Option<GRecipient>,
    to_recipients: Option<Vec<GRecipient>>,
    cc_recipients: Option<Vec<GRecipient>>,
    received_date_time: Option<DateTime<Utc>>,
    body_preview: Option<String>,
    is_read: Option<bool>,
    flag: Option<GFlag>,
    has_attachments: Option<bool>,
    importance: Option<String>,
    internet_message_id: Option<String>,
    categories: Option<Vec<String>>,
    parent_folder_id: Option<String>,
    inference_classification: Option<String>,
    #[serde(rename = "@removed")]
    removed: Option<Value>,
}

impl GMessage {
    fn is_flagged(&self) -> bool {
        self.flag.as_ref().and_then(|f| f.flag_status.as_deref()) == Some("flagged")
    }

    fn into_remote(self) -> RemoteMessage {
        let recipients = |v: Option<Vec<GRecipient>>| v.unwrap_or_default().iter().filter_map(GRecipient::to_address).collect();
        RemoteMessage {
            is_flagged: self.is_flagged(),
            remote_id: self.id,
            subject: self.subject.unwrap_or_default(),
            from: self.from.as_ref().and_then(GRecipient::to_address),
            to: recipients(self.to_recipients),
            cc: recipients(self.cc_recipients),
            date: self.received_date_time.unwrap_or_else(Utc::now),
            preview: self.body_preview.unwrap_or_default(),
            is_read: self.is_read.unwrap_or(false),
            has_attachments: self.has_attachments.unwrap_or(false),
            importance: match self.importance.as_deref() {
                Some("high") => Importance::High,
                Some("low") => Importance::Low,
                _ => Importance::Normal,
            },
            internet_message_id: self.internet_message_id,
            categories: self.categories,
            focused: self.inference_classification.as_deref().map(|c| c == "focused"),
            follow_up: self.flag.as_ref().map(GFlag::follow_up),
            sender_verified: false,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GBody {
    content_type: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GAttachment {
    id: String,
    name: Option<String>,
    content_type: Option<String>,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    is_inline: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GFileAttachment {
    content_id: Option<String>,
    content_type: Option<String>,
    content_bytes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GFullMessage {
    body: Option<GBody>,
    #[serde(default)]
    attachments: Vec<GAttachment>,
}

/// Signed-in user, used during account setup.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Me {
    pub display_name: Option<String>,
    pub mail: Option<String>,
    pub user_principal_name: String,
}

impl Me {
    pub fn email(&self) -> String {
        self.mail.clone().unwrap_or_else(|| self.user_principal_name.clone())
    }
}

// ------------------------------------------------------------------ client

pub struct GraphProvider {
    http: reqwest::Client,
    tokens: TokenManager,
    base: String,
    /// `/me`, or `/users/<address>` for a shared mailbox.
    root: String,
    /// Token scope of every request (`None` = the default scopes).
    scope: Option<&'static str>,
}

/// Outlook's category colours `preset0`…`preset24`.
const PRESETS: [(&str, &str); 25] = [
    ("preset0", "#e05260"),
    ("preset1", "#e8873b"),
    ("preset2", "#a0703c"),
    ("preset3", "#e6b800"),
    ("preset4", "#3aa655"),
    ("preset5", "#17a2a2"),
    ("preset6", "#8a9a3b"),
    ("preset7", "#3b82c4"),
    ("preset8", "#9b59b6"),
    ("preset9", "#e0559b"),
    ("preset10", "#6c8ea4"),
    ("preset11", "#4b6475"),
    ("preset12", "#8a93a2"),
    ("preset13", "#5d6470"),
    ("preset14", "#2b2b2b"),
    ("preset15", "#a8323e"),
    ("preset16", "#b8601f"),
    ("preset17", "#6e4a24"),
    ("preset18", "#a68400"),
    ("preset19", "#23753a"),
    ("preset20", "#0e6f6f"),
    ("preset21", "#5f6b25"),
    ("preset22", "#24578a"),
    ("preset23", "#6c3483"),
    ("preset24", "#9c2f68"),
];

fn preset_hex(preset: &str) -> Option<String> {
    PRESETS.iter().find(|(k, _)| k.eq_ignore_ascii_case(preset)).map(|(_, h)| h.to_string())
}

fn preset_for(name: &str, color: Option<&str>) -> &'static str {
    let hex = color.unwrap_or_else(|| ondura_mail_core::categories::default_color(name));
    ondura_mail_core::categories::nearest(hex, &PRESETS).unwrap_or("preset7")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MasterCategory {
    id: String,
    display_name: String,
    #[serde(default)]
    color: String,
}

impl GraphProvider {
    /// The mailbox's category list (`/me/outlook/masterCategories`).
    async fn master_categories(&self) -> Result<Vec<MasterCategory>> {
        #[derive(Deserialize)]
        struct List {
            #[serde(default)]
            value: Vec<MasterCategory>,
        }
        let l: List = self.send(Method::GET, "/me/outlook/masterCategories", None, None, Some(auth::SETTINGS_SCOPE)).await?.json().await.map_err(Error::network)?;
        Ok(l.value)
    }

    pub fn new(tenant: String, client_id: String, secrets: Arc<dyn SecretStore>, secret_key: String) -> Arc<Self> {
        let http = http_client();
        let tokens = TokenManager::new(http.clone(), tenant, client_id, secrets, secret_key);
        Arc::new(Self { http, tokens, base: GRAPH.to_string(), root: "/me".into(), scope: None })
    }

    /// Adapter for a shared mailbox the signed-in user has access to. Paths
    /// are the same as for the own mailbox with `/me` replaced by
    /// `/users/<address>`; requests use the `.Shared` permissions.
    pub fn shared(tenant: String, client_id: String, secrets: Arc<dyn SecretStore>, secret_key: String, mailbox: &str) -> Arc<Self> {
        let http = http_client();
        let tokens = TokenManager::new(http.clone(), tenant, client_id, secrets, secret_key);
        Arc::new(Self { http, tokens, base: GRAPH.to_string(), root: format!("/users/{}", percent_encode(mailbox)), scope: Some(auth::SHARED_SCOPE) })
    }

    /// Point the adapter at another Graph endpoint (national clouds, tests).
    pub fn with_base_url(tenant: String, client_id: String, secrets: Arc<dyn SecretStore>, secret_key: String, base: String) -> Arc<Self> {
        let http = http_client();
        let tokens = TokenManager::new(http.clone(), tenant, client_id, secrets, secret_key);
        Arc::new(Self { http, tokens, base, root: "/me".into(), scope: None })
    }

    /// Same as [`Self::with_base_url`] for a shared mailbox (tests).
    pub fn shared_with_base_url(tenant: String, client_id: String, secrets: Arc<dyn SecretStore>, secret_key: String, base: String, mailbox: &str) -> Arc<Self> {
        let http = http_client();
        let tokens = TokenManager::new(http.clone(), tenant, client_id, secrets, secret_key);
        Arc::new(Self { http, tokens, base, root: format!("/users/{}", percent_encode(mailbox)), scope: Some(auth::SHARED_SCOPE) })
    }

    /// `true` for a shared mailbox.
    pub fn is_shared(&self) -> bool {
        self.root != "/me"
    }

    /// Map a `/me…` path onto the mailbox of this adapter. OneDrive stays
    /// with the signed-in user.
    pub(crate) fn path(&self, url: &str) -> String {
        match url.strip_prefix("/me") {
            Some(rest) if self.is_shared() && !rest.starts_with("/drive") && (rest.is_empty() || rest.starts_with(['/', '?'])) => format!("{}{rest}", self.root),
            _ => url.to_string(),
        }
    }

    pub fn tokens(&self) -> &TokenManager {
        &self.tokens
    }

    /// Send a request with auth, retrying once on 401 and on throttling (429/503).
    async fn request(&self, method: Method, url: &str, body: Option<&Value>, prefer: Option<&str>) -> Result<reqwest::Response> {
        self.send(method, url, body, prefer, self.scope).await
    }

    /// [`Self::request`] with a token for `scope` (`None` = default scopes).
    async fn send(&self, method: Method, url: &str, body: Option<&Value>, prefer: Option<&str>, scope: Option<&'static str>) -> Result<reqwest::Response> {
        let url = address(&self.base, &self.path(url))?;
        let mut attempts = 0;
        loop {
            attempts += 1;
            let token = match scope {
                Some(scope) => self.tokens.scoped_token(scope).await.map_err(|e| {
                    if auth::is_consent_error(&e) { Error::Auth(consent_message(scope)) } else { e }
                })?,
                None => self.tokens.access_token().await?,
            };
            let mut req = self.http.request(method.clone(), &url).bearer_auth(token);
            match prefer {
                // Planner needs the item's etag for changes.
                Some(p) if p.starts_with(IF_MATCH) => req = req.header("If-Match", &p[IF_MATCH.len()..]),
                Some(p) => req = req.header("Prefer", p),
                None => {}
            }
            if let Some(b) = body {
                req = req.json(b);
            }
            let resp = req.send().await.map_err(Error::network)?;
            match resp.status() {
                StatusCode::UNAUTHORIZED if attempts < 2 => {
                    self.tokens.invalidate().await;
                }
                StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE if attempts < 4 => {
                    let wait = resp
                        .headers()
                        .get("Retry-After")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(5u64);
                    warn!(wait, "Graph throttling, retrying");
                    tokio::time::sleep(Duration::from_secs(wait.min(60))).await;
                }
                s if s.is_success() => return Ok(resp),
                s => {
                    let text = resp.text().await.unwrap_or_default();
                    let msg = serde_json::from_str::<Value>(&text)
                        .ok()
                        .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
                        .unwrap_or(text);
                    return Err(match s {
                        StatusCode::NOT_FOUND => Error::NotFound(msg),
                        StatusCode::GONE => Error::Protocol(format!("gone: {msg}")),
                        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Error::Auth(msg),
                        _ => Error::Protocol(format!("{s}: {msg}")),
                    });
                }
            }
        }
    }

    async fn get_json<T: serde::de::DeserializeOwned>(&self, url: &str, prefer: Option<&str>) -> Result<T> {
        self.request(Method::GET, url, None, prefer).await?.json().await.map_err(Error::network)
    }

    pub async fn me(&self) -> Result<Me> {
        self.get_json("/me?$select=displayName,mail,userPrincipalName", None).await
    }

    async fn own_address(&self) -> Result<Address> {
        let me = self.me().await?;
        Ok(Address::new(me.display_name.clone(), me.email()))
    }

    /// Turn a Graph message (body + attachment list) into a [`MessageBody`],
    /// embedding inline images referenced as `cid:`.
    async fn to_body(&self, message_id: &str, m: GFullMessage) -> Result<MessageBody> {
        let (mut html, text) = match m.body {
            Some(b) if b.content_type.eq_ignore_ascii_case("html") => (Some(b.content), None),
            Some(b) => (None, Some(b.content)),
            None => (None, None),
        };
        let mut attachments: Vec<AttachmentInfo> = m
            .attachments
            .into_iter()
            .map(|a| AttachmentInfo {
                id: a.id,
                name: a.name.unwrap_or_else(|| ondura_i18n::tr!("Anhang")),
                content_type: a.content_type.unwrap_or_else(|| "application/octet-stream".into()),
                size: a.size,
                is_inline: a.is_inline,
                content_id: None,
            })
            .collect();
        if let Some(h) = html.as_mut().filter(|h| h.contains("cid:")) {
            let mut pictures: Vec<(usize, String, String, Vec<u8>)> = Vec::new();
            let mut room = MAX_EMBEDDED;
            for (i, a) in attachments.iter_mut().enumerate().filter(|(_, a)| a.is_inline && (a.size as usize) <= MAX_INLINE_IMAGE) {
                let Ok(full) = self.get_json::<GFileAttachment>(&format!("/me/messages/{message_id}/attachments/{}", a.id), None).await else {
                    continue;
                };
                let (Some(cid), Some(bytes)) = (full.content_id, full.content_bytes) else { continue };
                let Ok(data) = B64.decode(bytes) else { continue };
                let ct = full.content_type.unwrap_or_else(|| a.content_type.clone());
                a.content_id = Some(cid.clone());
                if !ct.starts_with("image/") {
                    continue;
                }
                let Some(left) = room.checked_sub(data.len()) else { break };
                room = left;
                pictures.push((i, cid.trim_start_matches('<').trim_end_matches('>').to_string(), ct, data));
            }
            let images = pictures.iter().map(|(i, cid, ct, data)| (cid.clone(), (*i, ct.as_str(), &data[..]))).collect();
            *h = embed_images(h, &images).0;
        }
        Ok(MessageBody { html, text, attachments, security: None })
    }

    /// Body of a message; S/MIME messages (which Graph shows as an
    /// `smime.p7m` attachment) are fetched as MIME and opened locally.
    async fn fetched(&self, message_id: &str, m: GFullMessage) -> Result<FetchedBody> {
        let smime = m.attachments.iter().any(|a| {
            a.name.as_deref().is_some_and(|n| n.eq_ignore_ascii_case("smime.p7m"))
                || a.content_type.as_deref().is_some_and(|c| c.contains("pkcs7-mime") || c.contains("multipart/signed"))
        });
        if smime {
            let raw = self.request(Method::GET, &format!("/me/messages/{message_id}/$value"), None, None).await?.bytes().await.map_err(Error::network)?.to_vec();
            return Ok(FetchedBody { body: ondura_mail_core::preview::parse_body(&raw), raw: Some(raw), recipients: None });
        }
        Ok(FetchedBody { body: self.to_body(message_id, m).await?, raw: None, recipients: None })
    }

    /// One `$batch` asking for messages; those the server answers with 200.
    async fn get_batch(&self, ids: &[String], query: &str, prefer: Option<&str>) -> Result<Vec<(String, Value)>> {
        let request = |id: &String| {
            let mut r = json!({ "id": id, "method": "GET", "url": self.path(&format!("/me/messages/{id}{query}")) });
            if let Some(p) = prefer {
                r["headers"] = json!({ "Prefer": p });
            }
            r
        };
        let requests: Vec<Value> = ids.iter().map(request).collect();
        let mut resp: Value = self.request(Method::POST, "/$batch", Some(&json!({ "requests": requests })), None).await?.json().await.map_err(Error::network)?;
        let answers = resp["responses"].as_array_mut().map(std::mem::take).unwrap_or_default();
        Ok(answers.into_iter().filter(|r| r["status"].as_u64() == Some(200)).filter_map(|mut r| Some((r["id"].as_str()?.to_string(), r["body"].take()))).collect())
    }

    /// The size of messages, as far as the server tells.
    async fn sizes(&self, ids: &[String]) -> HashMap<String, u64> {
        let mut out = HashMap::new();
        for ids in ids.chunks(BATCH) {
            match self.get_batch(ids, MESSAGE_SIZE, None).await {
                Ok(answers) => out.extend(answers.into_iter().filter_map(|(id, m)| Some((id, m["singleValueExtendedProperties"][0]["value"].as_str()?.parse().ok()?)))),
                Err(e) => debug!(error = %e, "message sizes not known"),
            }
        }
        out
    }

    /// Send a complete MIME message (used for S/MIME, which Graph's JSON
    /// messages cannot express).
    async fn send_mime(&self, raw: &[u8]) -> Result<()> {
        self.post_mime("/me/sendMail", raw).await.map(|_| ())
    }

    async fn post_mime(&self, path: &str, raw: &[u8]) -> Result<reqwest::Response> {
        let url = address(&self.base, &self.path(path))?;
        let body = B64.encode(raw);
        for attempt in 0..2 {
            let token = match self.scope {
                Some(scope) => self.tokens.scoped_token(scope).await?,
                None => self.tokens.access_token().await?,
            };
            let resp = self.http.post(&url).bearer_auth(token).header("Content-Type", "text/plain").body(body.clone()).send().await.map_err(Error::network)?;
            match resp.status() {
                StatusCode::UNAUTHORIZED if attempt == 0 => self.tokens.invalidate().await,
                s if s.is_success() => return Ok(resp),
                s => {
                    let text = resp.text().await.unwrap_or_default();
                    return Err(Error::Protocol(format!("{s}: {text}")));
                }
            }
        }
        Err(Error::Auth(ondura_i18n::tr!("Microsoft hat die Anmeldung abgelehnt")))
    }

    fn message_json(m: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Value {
        let recipients = |list: &[Address]| -> Vec<Value> {
            list.iter()
                .map(|a| json!({ "emailAddress": { "address": a.email, "name": a.name.clone().unwrap_or_default() } }))
                .collect()
        };
        let mut msg = json!({
            "subject": m.subject,
            "body": { "contentType": "HTML", "content": m.body_html },
            "toRecipients": recipients(&m.to),
            "ccRecipients": recipients(&m.cc),
            "bccRecipients": recipients(&m.bcc),
            "importance": match m.importance { Importance::High => "high", Importance::Low => "low", Importance::Normal => "normal" },
            "isReadReceiptRequested": m.read_receipt,
            "isDeliveryReceiptRequested": m.delivery_receipt,
        });
        if let Some(from) = &m.from {
            msg["from"] = json!({ "emailAddress": { "address": from.email, "name": from.name.clone().unwrap_or_default() } });
        }
        if !attachments.is_empty() {
            msg["attachments"] = attachments
                .iter()
                .map(|a| {
                    json!({
                        "@odata.type": "#microsoft.graph.fileAttachment",
                        "name": a.name,
                        "contentType": a.content_type,
                        "contentBytes": B64.encode(&a.data),
                    })
                })
                .collect();
        }
        msg
    }

    /// Create a draft in "Drafts"; large attachments are uploaded in chunks.
    /// Returns the id of the new message.
    async fn create_draft(&self, m: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<String> {
        let total: usize = attachments.iter().map(|a| a.data.len()).sum();
        let (small, large): (Vec<_>, Vec<_>) = if total <= INLINE_ATTACHMENT_LIMIT {
            (attachments.to_vec(), Vec::new())
        } else {
            attachments.iter().cloned().partition(|a| a.data.len() < 1024 * 1024)
        };
        let created: Value = self
            .request(Method::POST, "/me/messages", Some(&Self::message_json(m, &small)), None)
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        let id = created["id"].as_str().ok_or_else(|| Error::protocol("draft without id"))?.to_string();
        for a in &large {
            self.upload_attachment(&id, a).await?;
        }
        Ok(id)
    }

    /// Files too large for Exchange: upload them to OneDrive ("Ondura-Anlagen")
    /// and add sharing links to the message body.
    async fn share_large(&self, m: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<(OutgoingMessage, Vec<ResolvedAttachment>)> {
        let (huge, rest): (Vec<_>, Vec<_>) = attachments.iter().cloned().partition(|a| a.data.len() > MAX_ATTACHMENT);
        if huge.is_empty() {
            return Ok((m.clone(), rest));
        }
        let token = self.tokens.files_token().await?;
        let mut links = String::new();
        for a in &huge {
            let url = self.upload_to_onedrive(&token, a).await?;
            let mb = a.data.len() as f64 / 1024.0 / 1024.0;
            links.push_str(&format!(
                r#"<li><a href="{}">{}</a> ({:.0} MB)</li>"#,
                html_escape(&url),
                html_escape(&a.name),
                mb
            ));
        }
        let mut out = m.clone();
        out.body_html.push_str(&format!(
            r#"<div style="margin-top:16px;padding:10px 14px;border:1px solid #d1d1d1;border-radius:6px;font-family:Segoe UI,sans-serif;font-size:13px"><b>Über OneDrive geteilte Dateien</b><ul style="margin:6px 0 0;padding-left:18px">{links}</ul></div>"#
        ));
        Ok((out, rest))
    }

    /// Upload a file to OneDrive in chunks and return a sharing link.
    async fn upload_to_onedrive(&self, token: &str, a: &ResolvedAttachment) -> Result<String> {
        let name: String = a.name.chars().map(|c| if r#"\/:*?"<>|#%"#.contains(c) { '_' } else { c }).collect();
        let session: Value = self
            .http
            .post(format!("{}/me/drive/root:/Ondura-Anlagen/{}:/createUploadSession", self.base, urlencoding(&name)))
            .bearer_auth(token)
            .json(&json!({ "item": { "@microsoft.graph.conflictBehavior": "rename" } }))
            .send()
            .await
            .map_err(Error::network)?
            .error_for_status()
            .map_err(|e| Error::Protocol(format!("OneDrive: {e}")))?
            .json()
            .await
            .map_err(Error::network)?;
        let url = session["uploadUrl"].as_str().ok_or_else(|| Error::protocol("upload session without url"))?;
        let len = a.data.len();
        let mut item = Value::Null;
        for (i, chunk) in a.data.chunks(UPLOAD_CHUNK).enumerate() {
            let start = i * UPLOAD_CHUNK;
            let end = start + chunk.len() - 1;
            let resp = self
                .http
                .put(url)
                .header("Content-Range", format!("bytes {start}-{end}/{len}"))
                .header("Content-Length", chunk.len())
                .body(chunk.to_vec())
                .send()
                .await
                .map_err(Error::network)?;
            if !resp.status().is_success() {
                return Err(Error::Protocol(format!("OneDrive-Upload fehlgeschlagen: {}", resp.status())));
            }
            // The last chunk answers with the new drive item.
            if end + 1 == len {
                item = resp.json().await.unwrap_or(Value::Null);
            }
        }
        let id = item["id"].as_str().ok_or_else(|| Error::protocol("OneDrive upload without item"))?;
        // Organisation links for work accounts; personal accounts only know anonymous links.
        for scope in ["organization", "anonymous"] {
            let resp = self
                .http
                .post(format!("{}/me/drive/items/{id}/createLink", self.base))
                .bearer_auth(token)
                .json(&json!({ "type": "view", "scope": scope }))
                .send()
                .await
                .map_err(Error::network)?;
            if resp.status().is_success() {
                let link: Value = resp.json().await.map_err(Error::network)?;
                if let Some(url) = link["link"]["webUrl"].as_str() {
                    return Ok(url.to_string());
                }
            }
        }
        // Fall back to the item's own address (visible to the sender only).
        Ok(item["webUrl"].as_str().unwrap_or_default().to_string())
    }

    async fn upload_attachment(&self, message_id: &str, a: &ResolvedAttachment) -> Result<()> {
        let session: Value = self
            .request(
                Method::POST,
                &format!("/me/messages/{message_id}/attachments/createUploadSession"),
                Some(&json!({ "AttachmentItem": { "attachmentType": "file", "name": a.name, "size": a.data.len(), "contentType": a.content_type } })),
                None,
            )
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        let url = session["uploadUrl"].as_str().ok_or_else(|| Error::protocol("upload session without url"))?;
        let len = a.data.len();
        for (i, chunk) in a.data.chunks(UPLOAD_CHUNK).enumerate() {
            let start = i * UPLOAD_CHUNK;
            let end = start + chunk.len() - 1;
            // The upload URL is pre-authenticated; it must not get a bearer token.
            let resp = self
                .http
                .put(url)
                .header("Content-Range", format!("bytes {start}-{end}/{len}"))
                .header("Content-Length", chunk.len())
                .body(chunk.to_vec())
                .send()
                .await
                .map_err(Error::network)?;
            if !resp.status().is_success() {
                return Err(Error::Protocol(format!("attachment upload failed: {}", resp.status())));
            }
        }
        Ok(())
    }

    async fn collect_folders(&self, url: String, out: &mut Vec<GFolder>) -> Result<()> {
        let mut next = Some(url);
        while let Some(url) = next {
            let page: Page<GFolder> = self.get_json(&url, None).await?;
            next = page.next_link;
            for f in page.value {
                if f.child_folder_count > 0 {
                    Box::pin(self.collect_folders(
                        format!("/me/mailFolders/{}/childFolders?$top=250&includeHiddenFolders=false", f.id),
                        out,
                    ))
                    .await?;
                }
                out.push(f);
            }
        }
        Ok(())
    }

    /// Ids of the messages in a folder, all pages; `filter` is an OData
    /// `$filter` expression.
    async fn message_ids(&self, folder_id: &str, filter: Option<&str>) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        let mut next = Some(match filter {
            Some(f) => format!("/me/mailFolders/{folder_id}/messages?$select=id&$top=1000&$filter={f}"),
            None => format!("/me/mailFolders/{folder_id}/messages?$select=id&$top=1000"),
        });
        while let Some(url) = next.take() {
            let page: Value = self.get_json(&url, None).await?;
            ids.extend(page["value"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(str::to_string)));
            next = page["@odata.nextLink"].as_str().map(str::to_string);
        }
        Ok(ids)
    }

    /// Changes sent as `$batch` requests of 20 (the Graph limit). Throttled
    /// requests are sent again after the time Graph asks for; a message
    /// that is gone already (404) counts as done.
    async fn batch_writes(&self, requests: Vec<(Method, String, Option<Value>)>) -> Result<()> {
        for chunk in requests.chunks(20) {
            let mut todo: Vec<usize> = (0..chunk.len()).collect();
            for attempt in 0.. {
                let body: Vec<Value> = todo
                    .iter()
                    .map(|&i| {
                        let (m, url, b) = &chunk[i];
                        let mut r = json!({ "id": i.to_string(), "method": m.as_str(), "url": self.path(url) });
                        if let Some(b) = b {
                            r["body"] = b.clone();
                            r["headers"] = json!({ "Content-Type": "application/json" });
                        }
                        r
                    })
                    .collect();
                let resp: Value = self.request(Method::POST, "/$batch", Some(&json!({ "requests": body })), None).await?.json().await.map_err(Error::network)?;
                let mut retry = Vec::new();
                let mut wait = 0u64;
                for r in resp["responses"].as_array().into_iter().flatten() {
                    let Some(i) = r["id"].as_str().and_then(|i| i.parse::<usize>().ok()) else { continue };
                    match r["status"].as_u64().unwrap_or(0) {
                        200..=299 | 404 => {}
                        429 | 503 if attempt < 4 => {
                            retry.push(i);
                            let after = r["headers"]["Retry-After"].as_str().and_then(|v| v.parse().ok()).unwrap_or(5u64);
                            wait = wait.max(after);
                        }
                        s => {
                            let msg = r["body"]["error"]["message"].as_str().unwrap_or_default();
                            return Err(Error::Protocol(format!("{s}: {msg}")));
                        }
                    }
                }
                if retry.is_empty() {
                    break;
                }
                warn!(wait, count = retry.len(), "Graph batch throttled, retrying");
                tokio::time::sleep(Duration::from_secs(wait.min(60))).await;
                todo = retry;
            }
        }
        Ok(())
    }

    /// Resolve the ids of the well-known folders with a single `$batch` call.
    async fn well_known(&self) -> Result<Vec<(String, FolderRole)>> {
        let names = [
            ("inbox", FolderRole::Inbox),
            ("drafts", FolderRole::Drafts),
            ("sentitems", FolderRole::Sent),
            ("deleteditems", FolderRole::Trash),
            ("junkemail", FolderRole::Junk),
            ("archive", FolderRole::Archive),
        ];
        let requests: Vec<Value> = names
            .iter()
            .map(|(n, _)| json!({ "id": n, "method": "GET", "url": self.path(&format!("/me/mailFolders/{n}?$select=id")) }))
            .collect();
        let resp: Value = self
            .request(Method::POST, "/$batch", Some(&json!({ "requests": requests })), None)
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        let mut out = Vec::new();
        let mut failed = Vec::new();
        for r in resp["responses"].as_array().into_iter().flatten() {
            let Some((name, role)) = names.iter().find(|(n, _)| Some(*n) == r["id"].as_str()) else { continue };
            match (r["status"].as_u64(), r["body"]["id"].as_str()) {
                (Some(200), Some(id)) => out.push((id.to_string(), *role)),
                // No such folder (a mailbox without an archive).
                (Some(404), _) => {}
                // Throttled or failed: on its own, with the retries of `request`.
                _ => failed.push((*name, *role)),
            }
        }
        for (name, role) in failed {
            match self.get_json::<Value>(&format!("/me/mailFolders/{name}?$select=id"), None).await {
                Ok(v) => out.extend(v["id"].as_str().map(|id| (id.to_string(), role))),
                Err(e) => warn!(folder = name, error = %e, "well-known folder lookup failed"),
            }
        }
        Ok(out)
    }

    /// Ids of every unread message of a folder; `None` when there are too
    /// many to list in one request (the count from the folder list is used).
    async fn unread_ids(&self, folder_id: &str) -> Result<Option<Vec<String>>> {
        let page: Page<Value> = self
            .get_json(&format!("/me/mailFolders/{folder_id}/messages?$filter=isRead+eq+false&$select=id&$top=1000"), None)
            .await?;
        if page.next_link.is_some() {
            return Ok(None);
        }
        Ok(Some(page.value.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect()))
    }

    fn initial_delta_url(folder_id: &str) -> String {
        let since = (Utc::now() - chrono::Duration::days(INITIAL_DAYS)).format("%Y-%m-%dT%H:%M:%SZ");
        format!("/me/mailFolders/{folder_id}/messages/delta?$select={MESSAGE_SELECT}&$filter=receivedDateTime+ge+{since}")
    }

    async fn run_delta(&self, start: String, reset: bool) -> Result<FolderChanges> {
        let mut changes = FolderChanges { reset, ..Default::default() };
        let mut next = Some(start);
        while let Some(url) = next {
            let page: Page<GMessage> = self.get_json(&url, Some("odata.maxpagesize=100")).await?;
            for m in page.value {
                if m.removed.is_some() {
                    changes.removed.push(m.id);
                } else if m.subject.is_none() && m.received_date_time.is_none() {
                    // Partial update: only flags changed.
                    changes.flags.push(RemoteFlags {
                        is_flagged: m.is_flagged(),
                        is_read: m.is_read.unwrap_or(false),
                        remote_id: m.id,
                    });
                } else {
                    changes.upserted.push(m.into_remote());
                }
            }
            if page.delta_link.is_some() {
                changes.new_state = page.delta_link;
            }
            next = page.next_link;
        }
        debug!(upserted = changes.upserted.len(), removed = changes.removed.len(), "delta page set processed");
        Ok(changes)
    }
}

#[async_trait]
impl MailProvider for GraphProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let mut raw = Vec::new();
        self.collect_folders("/me/mailFolders?$top=250&includeHiddenFolders=false".into(), &mut raw).await?;
        let roles = self.well_known().await.unwrap_or_default();
        let ids: std::collections::HashSet<String> = raw.iter().map(|f| f.id.clone()).collect();
        Ok(raw
            .into_iter()
            .map(|f| RemoteFolder {
                role: roles.iter().find(|(id, _)| *id == f.id).map(|(_, r)| *r).unwrap_or(FolderRole::Other),
                parent_remote_id: f.parent_folder_id.filter(|p| ids.contains(p)),
                remote_id: f.id,
                name: f.display_name,
                unread_count: f.unread_item_count,
                total_count: f.total_item_count,
                selectable: true,
            })
            .collect())
    }

    async fn sync_folder(&self, folder: &RemoteFolder, state: Option<&str>) -> Result<FolderChanges> {
        let mut changes = match state {
            Some(delta_link) => match self.run_delta(delta_link.to_string(), false).await {
                // Expired / invalid delta token: start over.
                Err(Error::Protocol(m)) if m.starts_with("gone") || m.contains("syncStateNotFound") => {
                    self.run_delta(Self::initial_delta_url(&folder.remote_id), true).await
                }
                other => other,
            },
            None => self.run_delta(Self::initial_delta_url(&folder.remote_id), true).await,
        }?;
        // The delta only covers the last INITIAL_DAYS: list every unread
        // message, so older unread mail is fetched and read state changes of
        // older mail are noticed (otherwise the badge counts mail the list
        // does not show).
        match self.unread_ids(&folder.remote_id).await {
            Ok(ids) => changes.unread = ids,
            Err(e) => debug!(error = %e, "listing unread messages failed"),
        }
        Ok(changes)
    }

    async fn fetch_messages(&self, _folder: &RemoteFolder, message_remote_ids: &[String]) -> Result<Vec<RemoteMessage>> {
        let mut out = Vec::with_capacity(message_remote_ids.len());
        for ids in message_remote_ids.chunks(BATCH) {
            let answers = self.get_batch(ids, &format!("?$select={MESSAGE_SELECT}"), None).await?;
            out.extend(answers.into_iter().filter_map(|(_, body)| serde_json::from_value::<GMessage>(body).ok()).map(GMessage::into_remote));
        }
        Ok(out)
    }

    async fn fetch_body(&self, _folder: &str, message_remote_id: &str) -> Result<FetchedBody> {
        let m: GFullMessage = self.get_json(&format!("/me/messages/{message_remote_id}{BODY_URL_SUFFIX}"), Some(PREFER_HTML)).await?;
        self.fetched(message_remote_id, m).await
    }

    /// Bodies via `$batch`, as many at once as their sizes allow.
    async fn fetch_bodies(&self, _folder: &str, message_remote_ids: &[String]) -> Result<Vec<(String, FetchedBody)>> {
        let sizes = self.sizes(message_remote_ids).await;
        let mut out = Vec::with_capacity(message_remote_ids.len());
        for ids in Ahead::requests(message_remote_ids, BATCH, |id| sizes.get(id).copied().unwrap_or_default()) {
            let answers = match self.get_batch(&ids, BODY_URL_SUFFIX, Some(PREFER_HTML)).await {
                Err(e) if out.is_empty() => return Err(e),
                Err(e) => {
                    debug!(error = %e, "the rest follows with the next sync");
                    break;
                }
                Ok(answers) => answers,
            };
            for (id, body) in answers {
                let Ok(m) = serde_json::from_value::<GFullMessage>(body) else { continue };
                if !add_body(&mut out, &id, self.fetched(&id, m).await)? {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    async fn fetch_older(
        &self,
        folder: &RemoteFolder,
        known: &HashSet<String>,
        oldest_date: Option<DateTime<Utc>>,
        limit: usize,
    ) -> Result<Vec<RemoteMessage>> {
        // "le", not "lt": messages that arrived in the same second as the
        // oldest known one are not skipped; the known ones are left out.
        let mut url = format!(
            "/me/mailFolders/{}/messages?$select={MESSAGE_SELECT}&$orderby=receivedDateTime+desc&$top={}",
            folder.remote_id,
            (limit + known.len().min(50)).min(250)
        );
        if let Some(d) = oldest_date {
            url.push_str(&format!("&$filter=receivedDateTime+le+{}", d.format("%Y-%m-%dT%H:%M:%SZ")));
        }
        let page: Page<GMessage> = self.get_json(&url, None).await?;
        Ok(page.value.into_iter().map(GMessage::into_remote).filter(|m| !known.contains(&m.remote_id)).collect())
    }

    async fn fetch_attachment(&self, _folder: &str, message_remote_id: &str, attachment_id: &str) -> Result<Vec<u8>> {
        let resp = self
            .request(Method::GET, &format!("/me/messages/{message_remote_id}/attachments/{attachment_id}/$value"), None, None)
            .await?;
        Ok(resp.bytes().await.map_err(Error::network)?.to_vec())
    }

    async fn set_flags(&self, _folder: &str, message_remote_id: &str, read: Option<bool>, flagged: Option<bool>) -> Result<()> {
        let mut patch = serde_json::Map::new();
        if let Some(r) = read {
            patch.insert("isRead".into(), json!(r));
        }
        if let Some(f) = flagged {
            patch.insert("flag".into(), json!({ "flagStatus": if f { "flagged" } else { "notFlagged" } }));
        }
        self.request(Method::PATCH, &format!("/me/messages/{message_remote_id}"), Some(&Value::Object(patch)), None)
            .await?;
        Ok(())
    }

    async fn set_categories(&self, _folder: &str, message_remote_id: &str, categories: &[String]) -> Result<()> {
        self.request(Method::PATCH, &format!("/me/messages/{message_remote_id}"), Some(&json!({ "categories": categories })), None)
            .await?;
        Ok(())
    }

    async fn search(&self, query: &str, limit: usize) -> Result<Vec<(String, RemoteMessage)>> {
        let q = percent_encode(&format!("\"{}\"", query.replace('"', " ").trim()));
        let page: Value = self.get_json(&format!("/me/messages?$search={q}&$top={}&$select={MESSAGE_SELECT}", limit.min(250)), None).await?;
        let mut out: Vec<(String, RemoteMessage)> = page["value"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|v| serde_json::from_value::<GMessage>(v).ok())
            .filter_map(|m| Some((m.parent_folder_id.clone()?, m.into_remote())))
            .collect();
        out.sort_by_key(|h| std::cmp::Reverse(h.1.date));
        Ok(out)
    }

    async fn create_folder(&self, parent_remote_id: Option<&str>, name: &str) -> Result<()> {
        let path = match parent_remote_id {
            Some(id) => format!("/me/mailFolders/{id}/childFolders"),
            None => "/me/mailFolders".to_string(),
        };
        self.request(Method::POST, &path, Some(&json!({ "displayName": name })), None).await.map(|_| ())
    }

    async fn rename_folder(&self, remote_id: &str, name: &str) -> Result<()> {
        self.request(Method::PATCH, &format!("/me/mailFolders/{remote_id}"), Some(&json!({ "displayName": name })), None).await.map(|_| ())
    }

    async fn delete_folder(&self, remote_id: &str) -> Result<()> {
        self.request(Method::DELETE, &format!("/me/mailFolders/{remote_id}"), None, None).await.map(|_| ())
    }

    async fn set_follow_up(&self, _folder: &str, message_remote_id: &str, follow_up: &FollowUp) -> Result<()> {
        self.request(Method::PATCH, &format!("/me/messages/{message_remote_id}"), Some(&json!({ "flag": graph_flag(follow_up, Utc::now()) })), None)
            .await?;
        Ok(())
    }

    async fn mark_folder_read(&self, folder_remote_id: &str) -> Result<()> {
        // Graph has no folder-wide call: the unread ones, patched in batches.
        let ids = self.message_ids(folder_remote_id, Some("isRead+eq+false")).await?;
        let patch = json!({ "isRead": true });
        self.batch_writes(ids.into_iter().map(|id| (Method::PATCH, format!("/me/messages/{id}"), Some(patch.clone()))).collect())
            .await
    }

    async fn empty_folder(&self, folder_remote_id: &str, trash_remote_id: Option<&str>) -> Result<()> {
        let ids = self.message_ids(folder_remote_id, None).await?;
        let requests = ids
            .into_iter()
            .map(|id| match trash_remote_id {
                Some(trash) => (Method::POST, format!("/me/messages/{id}/move"), Some(json!({ "destinationId": trash }))),
                None => (Method::POST, format!("/me/messages/{id}/permanentDelete"), None),
            })
            .collect();
        self.batch_writes(requests).await
    }

    async fn move_message(&self, _folder: &str, message_remote_id: &str, target_folder_remote_id: &str) -> Result<Option<String>> {
        let resp: Value = self
            .request(
                Method::POST,
                &format!("/me/messages/{message_remote_id}/move"),
                Some(&json!({ "destinationId": target_folder_remote_id })),
                None,
            )
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        Ok(resp["id"].as_str().map(str::to_string))
    }

    async fn delete_message(&self, _folder: &str, message_remote_id: &str) -> Result<()> {
        self.request(Method::POST, &format!("/me/messages/{message_remote_id}/permanentDelete"), None, None)
            .await?;
        Ok(())
    }

    async fn send(&self, m: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<()> {
        if m.sign || m.encrypt {
            let from = self.own_address().await?;
            let raw = ondura_mail_imap::build_message(&from, m, attachments)?.formatted();
            let out = smime::protect_outgoing(raw, &from.email, m)?;
            // Graph sends to everybody in the header, also in `Bcc`, which it
            // doesn't pass on: a copy names nobody else.
            for copy in out.copies() {
                let (to, raw) = copy?;
                self.send_mime(&smime::readdressed(&raw, false, &[to])).await?;
            }
            let hidden: Vec<&str> = out.hidden.iter().map(String::as_str).collect();
            return self.send_mime(&smime::readdressed(&out.raw, true, &hidden)).await;
        }
        let (m, attachments) = self.share_large(m, attachments).await?;
        let (m, attachments) = (&m, attachments.as_slice());
        let total: usize = attachments.iter().map(|a| a.data.len()).sum();
        if total <= INLINE_ATTACHMENT_LIMIT {
            let body = json!({ "message": Self::message_json(m, attachments), "saveToSentItems": true });
            self.request(Method::POST, "/me/sendMail", Some(&body), None).await?;
        } else {
            // Large attachments: draft + upload sessions, then send the draft.
            let id = self.create_draft(m, attachments).await?;
            self.request(Method::POST, &format!("/me/messages/{id}/send"), None, None).await?;
        }
        Ok(())
    }

    async fn category_list(&self) -> Result<Vec<CategoryDef>> {
        Ok(self
            .master_categories()
            .await?
            .into_iter()
            .map(|c| CategoryDef { color: preset_hex(&c.color), name: c.display_name })
            .collect())
    }

    async fn upsert_category(&self, name: &str, color: Option<&str>) -> Result<()> {
        let preset = preset_for(name, color);
        match self.master_categories().await?.into_iter().find(|c| c.display_name.eq_ignore_ascii_case(name)) {
            Some(c) => self
                .send(Method::PATCH, &format!("/me/outlook/masterCategories/{}", c.id), Some(&json!({ "color": preset })), None, Some(auth::SETTINGS_SCOPE))
                .await
                .map(|_| ()),
            None => self
                .send(Method::POST, "/me/outlook/masterCategories", Some(&json!({ "displayName": name, "color": preset })), None, Some(auth::SETTINGS_SCOPE))
                .await
                .map(|_| ()),
        }
    }

    /// Microsoft 365 cannot rename a category: a new one with the same
    /// colour replaces it; messages are retagged by the engine.
    async fn rename_category(&self, old: &str, new: &str) -> Result<bool> {
        let list = self.master_categories().await?;
        let existing = list.iter().find(|c| c.display_name.eq_ignore_ascii_case(old));
        if !list.iter().any(|c| c.display_name.eq_ignore_ascii_case(new)) {
            let color = existing.map(|c| c.color.clone()).unwrap_or_else(|| preset_for(new, None).to_string());
            self.send(Method::POST, "/me/outlook/masterCategories", Some(&json!({ "displayName": new, "color": color })), None, Some(auth::SETTINGS_SCOPE)).await?;
        }
        if let Some(c) = existing {
            self.send(Method::DELETE, &format!("/me/outlook/masterCategories/{}", c.id), None, None, Some(auth::SETTINGS_SCOPE)).await?;
        }
        Ok(false)
    }

    async fn delete_category(&self, name: &str) -> Result<bool> {
        if let Some(c) = self.master_categories().await?.into_iter().find(|c| c.display_name.eq_ignore_ascii_case(name)) {
            self.send(Method::DELETE, &format!("/me/outlook/masterCategories/{}", c.id), None, None, Some(auth::SETTINGS_SCOPE)).await?;
        }
        // Messages keep the name; the engine removes it from them.
        Ok(false)
    }

    async fn auto_reply(&self) -> Result<AutoReply> {
        let v: Value = self
            .send(Method::GET, "/me/mailboxSettings/automaticRepliesSetting", None, None, Some(auth::SETTINGS_SCOPE))
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        Ok(parse_auto_reply(&v))
    }

    async fn set_auto_reply(&self, reply: &AutoReply) -> Result<()> {
        let body = json!({ "automaticRepliesSetting": auto_reply_json(reply) });
        self.send(Method::PATCH, "/me/mailboxSettings", Some(&body), None, Some(auth::SETTINGS_SCOPE)).await.map(|_| ())
    }

    async fn save_draft(&self, m: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<Option<String>> {
        if m.encrypt {
            let from = self.own_address().await?;
            if smime::certificate_for(&from.email).is_some() {
                let raw = ondura_mail_imap::build_draft(&from, m, attachments)?.formatted();
                let raw = smime::protect_draft(raw, &from.email, m)?;
                let created: Value = self.post_mime("/me/messages", &raw).await?.json().await.map_err(Error::network)?;
                return Ok(created["id"].as_str().map(str::to_string));
            }
        }
        let (m, attachments) = self.share_large(m, attachments).await?;
        self.create_draft(&m, &attachments).await.map(Some)
    }

    async fn fetch_raw(&self, _folder_remote_id: &str, message_remote_id: &str) -> Result<Vec<u8>> {
        Ok(self
            .request(Method::GET, &format!("/me/messages/{message_remote_id}/$value"), None, None)
            .await?
            .bytes()
            .await
            .map_err(Error::network)?
            .to_vec())
    }

    /// Graph creates messages from MIME only as drafts, so the message is
    /// rebuilt from its parts; PR_MESSAGE_FLAGS marks it as received (read
    /// or unread) and the delivery/submit times keep its date.
    async fn import_message(&self, folder_remote_id: &str, raw: &[u8], read: bool) -> Result<()> {
        let p = ondura_mail_core::preview::message_parts(raw);
        let addr = |a: &Address| json!({ "emailAddress": { "address": a.email, "name": a.name.clone().unwrap_or_default() } });
        let list = |l: &[Address]| l.iter().map(addr).collect::<Vec<_>>();
        let date = p.headers.date.unwrap_or_else(Utc::now).format("%Y-%m-%dT%H:%M:%SZ").to_string();
        let (content_type, content) = match (&p.html, &p.text) {
            (Some(h), _) => ("HTML", h.clone()),
            (None, Some(t)) => ("Text", t.clone()),
            (None, None) => ("Text", String::new()),
        };
        let mut msg = json!({
            "subject": p.headers.subject,
            "body": { "contentType": content_type, "content": content },
            "toRecipients": list(&p.headers.to),
            "ccRecipients": list(&p.headers.cc),
            "replyTo": list(&p.reply_to),
            "importance": if p.headers.high_importance { "high" } else if p.headers.low_importance { "low" } else { "normal" },
            "isRead": read,
            "singleValueExtendedProperties": [
                { "id": "Integer 0x0E07", "value": if read { "1" } else { "0" } },
                { "id": "SystemTime 0x0E06", "value": date },
                { "id": "SystemTime 0x0039", "value": date },
            ],
        });
        if let Some(from) = &p.headers.from {
            msg["from"] = addr(from);
            msg["sender"] = addr(from);
        }
        if let Some(id) = &p.headers.message_id {
            msg["internetMessageId"] = json!(id);
        }
        // Small attachments go with the message, large ones are uploaded.
        let total: usize = p.attachments.iter().map(|a| a.data.len()).sum();
        let (small, large): (Vec<_>, Vec<_>) = p.attachments.into_iter().partition(|a| total <= INLINE_ATTACHMENT_LIMIT || a.data.len() < 1024 * 1024);
        if !small.is_empty() {
            msg["attachments"] = small
                .iter()
                .map(|a| {
                    let mut j = json!({
                        "@odata.type": "#microsoft.graph.fileAttachment",
                        "name": a.name,
                        "contentType": a.content_type,
                        "contentBytes": B64.encode(&a.data),
                        "isInline": a.inline,
                    });
                    if let Some(cid) = &a.content_id {
                        j["contentId"] = json!(cid);
                    }
                    j
                })
                .collect();
        }
        let created: Value = self
            .request(Method::POST, &format!("/me/mailFolders/{folder_remote_id}/messages"), Some(&msg), None)
            .await?
            .json()
            .await
            .map_err(Error::network)?;
        let id = created["id"].as_str().ok_or_else(|| Error::protocol("message without id"))?.to_string();
        for a in large {
            self.upload_attachment(&id, &ResolvedAttachment { name: a.name, content_type: a.content_type, data: a.data }).await?;
        }
        Ok(())
    }

    async fn search_directory(&self, query: &str, limit: usize) -> Result<Vec<DirectoryEntry>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let mut out: Vec<DirectoryEntry> = Vec::new();
        // People: ranked by how often the user works with them (also finds
        // external contacts the user has mailed).
        let people = self
            .send(
                Method::GET,
                &format!("/me/people?$search=%22{}%22&$top={}", percent_encode(q), limit.min(25)),
                None,
                None,
                Some(auth::PEOPLE_SCOPE),
            )
            .await;
        if let Ok(resp) = people
            && let Ok(v) = resp.json::<Value>().await
        {
            for p in v["value"].as_array().into_iter().flatten() {
                let Some(email) = p["scoredEmailAddresses"][0]["address"].as_str() else { continue };
                out.push(DirectoryEntry {
                    name: p["displayName"].as_str().unwrap_or(email).to_string(),
                    email: email.to_string(),
                    job_title: p["jobTitle"].as_str().map(str::to_string),
                    department: p["department"].as_str().map(str::to_string),
                    office: p["officeLocation"].as_str().map(str::to_string),
                    phone: p["phones"][0]["number"].as_str().map(str::to_string),
                    is_group: p["personType"]["class"].as_str() == Some("Group"),
                });
            }
        }
        // Directory (global address list): users and groups.
        let filter = format!(
            "startswith(displayName,'{q}') or startswith(mail,'{q}') or startswith(givenName,'{q}') or startswith(surname,'{q}')",
            q = q.replace('\'', "''")
        );
        for (kind, select) in [("users", "displayName,mail,jobTitle,department,officeLocation,businessPhones"), ("groups", "displayName,mail")] {
            let url = format!("/{kind}?$filter={}&$select={select}&$top={}", percent_encode(&filter), limit.min(25));
            let Ok(resp) = self.send(Method::GET, &url, None, None, Some(auth::PEOPLE_SCOPE)).await else { continue };
            let Ok(v) = resp.json::<Value>().await else { continue };
            for u in v["value"].as_array().into_iter().flatten() {
                let Some(email) = u["mail"].as_str() else { continue };
                if out.iter().any(|e| e.email.eq_ignore_ascii_case(email)) {
                    continue;
                }
                out.push(DirectoryEntry {
                    name: u["displayName"].as_str().unwrap_or(email).to_string(),
                    email: email.to_string(),
                    job_title: u["jobTitle"].as_str().map(str::to_string),
                    department: u["department"].as_str().map(str::to_string),
                    office: u["officeLocation"].as_str().map(str::to_string),
                    phone: u["businessPhones"][0].as_str().map(str::to_string),
                    is_group: kind == "groups",
                });
            }
        }
        out.truncate(limit);
        Ok(out)
    }

    async fn org_info(&self, email: &str) -> Result<OrgInfo> {
        const SELECT: &str = "displayName,mail,jobTitle,department,officeLocation,businessPhones";
        let entry = |u: &Value| -> Option<DirectoryEntry> {
            let email = u["mail"].as_str().or(u["userPrincipalName"].as_str())?;
            Some(DirectoryEntry {
                name: u["displayName"].as_str().unwrap_or(email).to_string(),
                email: email.to_string(),
                job_title: u["jobTitle"].as_str().map(str::to_string),
                department: u["department"].as_str().map(str::to_string),
                office: u["officeLocation"].as_str().map(str::to_string),
                phone: u["businessPhones"][0].as_str().map(str::to_string),
                is_group: false,
            })
        };
        let user = format!("/users/{}", percent_encode(email.trim()));
        let get = |url: String| async move {
            self.send(Method::GET, &url, None, None, Some(auth::PEOPLE_SCOPE)).await?.json::<Value>().await.map_err(Error::network)
        };
        let person = get(format!("{user}?$select={SELECT}")).await?;
        let manager = get(format!("{user}/manager?$select={SELECT}")).await.ok();
        let reports = get(format!("{user}/directReports?$select={SELECT}")).await.ok();
        Ok(OrgInfo {
            person: entry(&person),
            manager: manager.as_ref().and_then(entry),
            reports: reports.map(|r| r["value"].as_array().into_iter().flatten().filter_map(entry).collect()).unwrap_or_default(),
        })
    }

    async fn quota(&self) -> Result<Quota> {
        // Exchange has no quota endpoint in Graph; the folder sizes
        // (PR_MESSAGE_SIZE_EXTENDED) add up to the mailbox size.
        const SIZE: &str = "Long 0x0E08";
        let mut used = 0u64;
        let mut next = Some(format!(
            "/me/mailFolders?$top=250&includeHiddenFolders=true&$select=id,childFolderCount&$expand=singleValueExtendedProperties($filter=id eq '{SIZE}')"
        ));
        let mut stack: Vec<String> = Vec::new();
        while let Some(url) = next.take().or_else(|| stack.pop()) {
            let page: Value = self.get_json(&url, None).await?;
            for f in page["value"].as_array().into_iter().flatten() {
                for p in f["singleValueExtendedProperties"].as_array().into_iter().flatten() {
                    used += p["value"].as_str().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
                }
                if f["childFolderCount"].as_u64().unwrap_or(0) > 0
                    && let Some(id) = f["id"].as_str()
                {
                    stack.push(format!(
                        "/me/mailFolders/{id}/childFolders?$top=250&includeHiddenFolders=true&$select=id,childFolderCount&$expand=singleValueExtendedProperties($filter=id eq '{SIZE}')"
                    ));
                }
            }
            next = page["@odata.nextLink"].as_str().map(str::to_string);
        }
        Ok(Quota { used, limit: None })
    }
}

/// Percent-encode a path segment (OneDrive file names).
fn graph_time(v: &Value) -> Option<DateTime<Utc>> {
    // Graph answers in the time zone it was given; Ondura always sends UTC.
    let text = v["dateTime"].as_str()?;
    let naive = chrono::NaiveDateTime::parse_from_str(text.trim_end_matches('Z'), "%Y-%m-%dT%H:%M:%S%.f").ok()?;
    Some(naive.and_utc())
}

fn parse_auto_reply(v: &Value) -> AutoReply {
    let status = v["status"].as_str().unwrap_or("disabled");
    let scheduled = status == "scheduled";
    AutoReply {
        enabled: status != "disabled",
        start: if scheduled { graph_time(&v["scheduledStartDateTime"]) } else { None },
        end: if scheduled { graph_time(&v["scheduledEndDateTime"]) } else { None },
        internal: v["internalReplyMessage"].as_str().unwrap_or_default().to_string(),
        external: v["externalReplyMessage"].as_str().unwrap_or_default().to_string(),
        external_audience: match v["externalAudience"].as_str() {
            Some("none") => ExternalAudience::None,
            Some("contactsOnly") => ExternalAudience::Known,
            _ => ExternalAudience::All,
        },
    }
}

fn auto_reply_json(r: &AutoReply) -> Value {
    let status = match (r.enabled, r.start.zip(r.end)) {
        (false, _) => "disabled",
        (true, Some(_)) => "scheduled",
        (true, None) => "alwaysEnabled",
    };
    let mut v = json!({
        "status": status,
        "externalAudience": match r.external_audience { ExternalAudience::None => "none", ExternalAudience::Known => "contactsOnly", ExternalAudience::All => "all" },
        "internalReplyMessage": r.internal,
        "externalReplyMessage": r.external,
    });
    if let Some((start, end)) = r.start.zip(r.end) {
        let t = |d: DateTime<Utc>| json!({ "dateTime": d.format("%Y-%m-%dT%H:%M:%S").to_string(), "timeZone": "UTC" });
        v["scheduledStartDateTime"] = t(start);
        v["scheduledEndDateTime"] = t(end);
    }
    v
}

/// Explanation for a permission that was never granted.
fn consent_message(scope: &str) -> String {
    if scope == auth::PLACES_SCOPE {
        "Die Raumliste braucht die Berechtigung „Place.Read.All“, die ein Administrator des Microsoft-365-Mandanten freigeben muss.".into()
    } else {
        "Für diese Funktion braucht Ondura eine zusätzliche Berechtigung – bitte melden Sie das Konto neu an (Konten › Neu anmelden).".into()
    }
}

fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn category_presets() {
        assert_eq!(preset_hex("preset0").as_deref(), Some("#e05260"));
        assert_eq!(preset_hex("none"), None);
        assert_eq!(preset_for("Rot", None), "preset0");
        assert_eq!(preset_for("x", Some("#3b82c4")), "preset7");
        assert_eq!(preset_for("x", Some("#3aa655")), "preset4");
    }

    #[test]
    fn follow_up_flags() {
        let d = |day| chrono::NaiveDate::from_ymd_opt(2026, 11, day);
        let now = Utc::now();
        let v = graph_flag(&FollowUp { start: None, due: d(27), done: false }, now);
        assert_eq!(v["flagStatus"], "flagged");
        assert_eq!(v["startDateTime"]["dateTime"], "2026-11-27T00:00:00");
        assert_eq!(v["dueDateTime"]["timeZone"], "UTC");
        assert_eq!(graph_flag(&FollowUp { done: true, ..Default::default() }, now)["flagStatus"], "complete");

        let m: GMessage = serde_json::from_value(json!({ "id": "M", "flag": { "flagStatus": "flagged",
            "startDateTime": { "dateTime": "2026-11-23T00:00:00.0000000", "timeZone": "UTC" },
            "dueDateTime": { "dateTime": "2026-11-27T00:00:00.0000000", "timeZone": "UTC" } } }))
        .unwrap();
        let r = m.into_remote();
        assert!(r.is_flagged);
        assert_eq!(r.follow_up, Some(FollowUp { start: d(23), due: d(27), done: false }));
    }

    #[test]
    fn encodes_onedrive_names() {
        assert_eq!(urlencoding("Bericht Q4 (final).pdf"), "Bericht%20Q4%20%28final%29.pdf");
        assert_eq!(urlencoding("Grüße.zip"), "Gr%C3%BC%C3%9Fe.zip");
    }

    #[test]
    fn parses_delta_page() {
        let json = r#"{
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/x/messages/delta?$deltatoken=abc",
          "value": [
            { "id": "A", "subject": "Hallo", "receivedDateTime": "2026-11-17T09:00:00Z", "isRead": false,
              "from": { "emailAddress": { "name": "Alice", "address": "alice@contoso.com" } },
              "toRecipients": [], "flag": { "flagStatus": "flagged" }, "importance": "high", "hasAttachments": true },
            { "id": "B", "@removed": { "reason": "deleted" } },
            { "id": "C", "isRead": true, "flag": { "flagStatus": "notFlagged" } }
          ]
        }"#;
        let page: Page<GMessage> = serde_json::from_str(json).unwrap();
        assert!(page.delta_link.is_some());
        let mut it = page.value.into_iter();
        let a = it.next().unwrap().into_remote();
        assert!(a.is_flagged && !a.is_read && a.has_attachments);
        assert_eq!(a.importance, Importance::High);
        assert_eq!(a.from.unwrap().email, "alice@contoso.com");
        assert!(it.next().unwrap().removed.is_some());
        let c = it.next().unwrap();
        assert!(c.subject.is_none() && c.is_read == Some(true));
    }

    #[test]
    fn auto_reply_round_trip() {
        let r = AutoReply {
            enabled: true,
            start: Some("2026-12-20T08:00:00Z".parse().unwrap()),
            end: Some("2027-01-06T17:00:00Z".parse().unwrap()),
            internal: "<p>Bin im Urlaub</p>".into(),
            external: "<p>Out of office</p>".into(),
            external_audience: ExternalAudience::Known,
        };
        let v = auto_reply_json(&r);
        assert_eq!(v["status"], "scheduled");
        assert_eq!(v["externalAudience"], "contactsOnly");
        assert_eq!(v["scheduledStartDateTime"]["dateTime"], "2026-12-20T08:00:00");
        assert_eq!(parse_auto_reply(&v), r);
        let off = parse_auto_reply(&json!({ "status": "disabled", "externalAudience": "all" }));
        assert!(!off.enabled && off.start.is_none());
    }

    #[test]
    fn shared_mailbox_paths() {
        let secrets: Arc<dyn SecretStore> = Arc::new(ondura_mail_core::MemorySecretStore::default());
        let g = GraphProvider::shared("common".into(), "id".into(), secrets, "k".into(), "team@example.com");
        assert_eq!(g.path("/me/mailFolders?$top=1"), "/users/team%40example.com/mailFolders?$top=1");
        assert_eq!(g.path("/me?$select=mail"), "/users/team%40example.com?$select=mail");
        assert_eq!(g.path("/me/drive/root"), "/me/drive/root");
        assert_eq!(g.path("/$batch"), "/$batch");
    }

    #[test]
    fn http_client_builds() {
        let _ = http_client();
    }
}
