//! The Ondura account: signing in to an Ondura Server with its address and
//! password (or an app password).
//!
//! It is the suite's primary account. With it the client reaches
//! everything the server's web app offers, through the native API
//! (`/api/v1`, HTTP Basic, see the server's `docs/client-api.md`): mail
//! (added as an Ondura Server mail account), files and libraries (the
//! office apps' cloud, see `cloud.rs`), Ondura Meet (chat, calls,
//! meetings). Everything else in Ondura works without it; a Microsoft
//! account can be signed in besides.
//!
//! The accounts are kept in the settings (`ondura.accounts`), the
//! passwords in the system's credential store.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use ondura_mail_core::model::{Account, AccountKind};
use ondura_mail_core::{SecretStore, Store};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;

use crate::state::AppState;

type CmdResult<T> = Result<T, String>;

const ACCOUNTS_KEY: &str = "ondura.accounts";
/// Key prefix of Ondura accounts (also in cloud paths, see `cloud.rs`).
pub const PREFIX: &str = "u-";

/// A signed-in Ondura account.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OnduraAccount {
    pub key: String,
    /// `https://host[:port]`
    pub server: String,
    pub email: String,
    pub name: String,
    /// The account's numeric id on the server.
    #[serde(default)]
    pub user_id: i64,
    /// What the server and account offer.
    #[serde(default)]
    pub mail: bool,
    #[serde(default)]
    pub cloud: bool,
    #[serde(default)]
    pub collab: bool,
}

struct Hub {
    store: Arc<Store>,
    secrets: Arc<dyn SecretStore>,
}

static HUB: OnceLock<Hub> = OnceLock::new();

/// Called once at startup.
pub fn init(store: Arc<Store>, secrets: Arc<dyn SecretStore>) {
    let _ = HUB.set(Hub { store, secrets });
}

fn hub() -> CmdResult<&'static Hub> {
    HUB.get().ok_or_else(|| "not ready".to_string())
}

fn secret_key(key: &str) -> String {
    format!("ondura-account:{key}")
}

pub fn accounts() -> Vec<OnduraAccount> {
    let Ok(h) = hub() else { return Vec::new() };
    h.store.setting(ACCOUNTS_KEY).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn save(list: &[OnduraAccount]) -> CmdResult<()> {
    hub()?.store.set_setting(ACCOUNTS_KEY, &serde_json::to_string(list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    // Ondura Meet runs in the background while an account is signed in.
    #[cfg(not(test))]
    crate::meet_bg::accounts_saved();
    Ok(())
}

pub fn account(key: &str) -> CmdResult<OnduraAccount> {
    accounts().into_iter().find(|a| a.key == key).ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto ist nicht mehr angemeldet."))
}

/// HTTP client with the certificates the user trusts (a self-hosted server
/// often has its own). Long polls (chat, calls) wait up to a minute on the
/// server, so the timeout is longer than that.
fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .tls_backend_preconfigured((*ondura_mail_core::net::tls_client_config()).clone())
            .redirect(ondura_mail_core::net::redirects())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .user_agent(concat!("Ondura/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("reqwest client")
    })
}

/// The installation's headers (see `net::client_device_headers`) and
/// whether `account` is the main account here (the first one signed in)
/// and what the person chose for updates managed by its server.
fn device_headers(account: &OnduraAccount) -> reqwest::header::HeaderMap {
    let mut h = reqwest::header::HeaderMap::new();
    for (k, v) in ondura_mail_core::net::client_device_headers() {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&v) {
            h.insert(k, v);
        }
    }
    if !h.is_empty() {
        let main = accounts().first().is_some_and(|a| a.key == account.key);
        h.insert("X-Ondura-Main-Account", reqwest::header::HeaderValue::from_static(if main { "1" } else { "0" }));
        h.insert("X-Ondura-Updates", reqwest::header::HeaderValue::from_static(crate::managed_updates::header_value(&account.server)));
    }
    h
}

/// A setting of the store the accounts are kept in.
pub fn setting(key: &str) -> Option<String> {
    hub().ok()?.store.setting(key).ok().flatten()
}

pub fn set_setting(key: &str, value: &str) -> CmdResult<()> {
    hub()?.store.set_setting(key, value).map_err(|e| e.to_string())
}

/// Random id of this installation, made on first start and kept in the
/// settings (all apps of the installation share them).
pub fn device_id(store: &Store) -> String {
    const KEY: &str = "client.deviceId";
    if let Some(id) = store.setting(KEY).ok().flatten().filter(|v| !v.is_empty()) {
        return id;
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let _ = store.set_setting(KEY, &id);
    id
}

/// The computer's name for the server's client list. macOS keeps it
/// outside the environment ("Niklas' MacBook Pro").
pub fn device_name() -> String {
    #[cfg(target_os = "macos")]
    if let Some(n) = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|n| !n.is_empty()) {
        return n;
    }
    crate::drive_sync::computer_name()
}

/// What a request says that came too late: what it was meant for is another
/// one by now, or in the recycle bin.
pub fn changed_meanwhile() -> String {
    ondura_i18n::tr!("Das hat inzwischen jemand anderes geändert oder gelöscht.")
}

/// A path below `/api/v1`, as it goes out: starts with `/`, no way up (the
/// URL parser reads `%2e%2e` and `\` like `..` and `/`, and drops tabs and
/// line ends), no scheme.
fn api_path(path: &str) -> CmdResult<&str> {
    let up = |part: &str| matches!(part.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | "..");
    let plain = path.split('?').next().unwrap_or_default();
    if !path.starts_with('/') || plain.split(['/', '\\']).any(up) || path.contains("://") || path.contains('#') || path.chars().any(char::is_control) {
        return Err(format!("invalid path: {path}"));
    }
    Ok(path)
}

/// Why there is no (whole) answer, for the user: without the address, which
/// reqwest puts into its own texts. Those go to the log.
fn failed(e: reqwest::Error) -> String {
    let e = e.without_url();
    let causes = std::iter::successors(std::error::Error::source(&e), |c| c.source()).map(|c| format!(": {c}")).collect::<String>();
    tracing::debug!("no answer from the Ondura Server: {e}{causes}");
    if e.is_timeout() {
        ondura_i18n::tr!("Der Ondura Server antwortet nicht.")
    } else if e.is_connect() {
        ondura_i18n::tr!("Der Ondura Server ist nicht erreichbar.")
    } else if e.is_builder() || e.is_redirect() {
        format!("{e}{causes}")
    } else {
        ondura_i18n::tr!("Die Verbindung zum Ondura Server wurde unterbrochen.")
    }
}

/// Whether the server closed the connection without taking the request: a
/// proxy does that with an HTTP/2 connection after an hour or a thousand
/// requests, and what was on its way just then has to be sent again. reqwest
/// does so itself (by the same rule), but only with a body it can copy. Any
/// other failure may come after the server did what it was asked to.
fn not_taken(e: &reqwest::Error) -> bool {
    std::iter::successors(std::error::Error::source(e), |c| c.source()).filter_map(|c| c.downcast_ref::<h2::Error>()).any(|e| {
        e.is_remote() && (e.is_go_away() && e.reason() == Some(h2::Reason::NO_ERROR) || e.is_reset() && e.reason() == Some(h2::Reason::REFUSED_STREAM))
    })
}

/// Sends `data` with the request `post` makes of a body and tells `sent` how
/// many more bytes were handed on.
async fn send_told(post: impl Fn(reqwest::Body) -> CmdResult<reqwest::RequestBuilder>, data: bytes::Bytes, sent: impl Fn(u64) + Send + Sync + Unpin + 'static) -> CmdResult<reqwest::Response> {
    let first = post(reqwest::Body::wrap(Told { data: data.clone(), sent }))?.send().await;
    // Such a body goes out only once: not to where a redirect leads, and not
    // over a new connection.
    let again = match &first {
        Ok(resp) => resp.status().is_redirection(),
        Err(e) => not_taken(e),
    };
    if again { post(data.into())?.send().await } else { first }.map_err(failed)
}

/// One request against the account's server.
pub struct Request<'a> {
    pub account: &'a OnduraAccount,
    pub password: String,
}

impl Request<'_> {
    fn builder(&self, method: reqwest::Method, path: &str, query: &str) -> CmdResult<reqwest::RequestBuilder> {
        let path = api_path(path)?;
        let q = if query.is_empty() { String::new() } else { format!("?{}", query.trim_start_matches('?')) };
        Ok(http()
            .request(method, format!("{}/api/v1{path}{q}", self.account.server))
            .basic_auth(&self.account.email, Some(&self.password))
            .header("X-Ondura-Client", concat!("Ondura/", env!("CARGO_PKG_VERSION")))
            .headers(device_headers(self.account)))
    }

    async fn send(rb: reqwest::RequestBuilder) -> CmdResult<reqwest::Response> {
        Self::send_for(None, rb).await
    }

    /// `server`: the answer may carry an update the organisation asks for.
    async fn send_for(server: Option<&str>, rb: reqwest::RequestBuilder) -> CmdResult<reqwest::Response> {
        Self::answer(server, Self::ask(rb).await?).await
    }

    async fn ask(rb: reqwest::RequestBuilder) -> CmdResult<reqwest::Response> {
        rb.send().await.map_err(failed)
    }

    async fn answer(server: Option<&str>, resp: reqwest::Response) -> CmdResult<reqwest::Response> {
        // The organisation asks for an update (only followed where allowed).
        if let (Some(server), Some(v)) = (server, resp.headers().get("X-Ondura-Update").and_then(|v| v.to_str().ok())) {
            crate::managed_updates::server_asks(server, v);
        }
        let status = resp.status();
        if status.is_success() {
            return Ok(resp);
        }
        let body = resp.text().await.unwrap_or_default();
        let v = serde_json::from_str::<Value>(&body).unwrap_or(Value::Null);
        let msg = v["error"].as_str().map(str::to_string).filter(|m| !m.is_empty());
        Err(match status.as_u16() {
            401 => ondura_i18n::tr!("Die Anmeldung beim Ondura Server ist fehlgeschlagen. Bitte das Passwort prüfen."),
            // The password is right, but the account signs in to apps with app passwords only.
            403 if v["appPassword"] == true => ondura_i18n::tr!("Ihr Konto meldet sich in Programmen nur mit App-Passwörtern an (zum Beispiel, weil Zwei-Schritt-Anmeldung verlangt ist). Bitte „Im Browser anmelden“ wählen."),
            403 if v["network"] == true => ondura_i18n::tr!("Von diesem Netzwerk aus ist die Anmeldung für Ihr Konto nicht erlaubt."),
            404 if msg.is_none() => ondura_i18n::tr!("Diese Funktion bietet der Ondura Server nicht an."),
            410 | 412 => changed_meanwhile(),
            429 => ondura_i18n::tr!("Der Ondura Server sperrt die Anmeldung gerade, weil zu oft ein falsches Passwort versucht wurde. In 15 Minuten geht es wieder; mit „Im Browser anmelden“ bekommt dieses Gerät ein eigenes App-Passwort, das davon nicht betroffen ist."),
            _ => msg.unwrap_or_else(|| format!("HTTP {status}")),
        })
    }

    /// JSON call; `body` is sent as JSON for anything but GET.
    pub async fn json(&self, method: &str, path: &str, query: &str, body: Option<&Value>) -> CmdResult<Value> {
        let method = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes()).map_err(|e| e.to_string())?;
        let mut rb = self.builder(method.clone(), path, query)?;
        if method != reqwest::Method::GET {
            rb = rb.json(body.unwrap_or(&json!({})));
        }
        let resp = Self::send_for(Some(&self.account.server), rb).await?;
        let text = resp.text().await.map_err(failed)?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }

    /// Binary download: `(content type, bytes)`.
    pub async fn bytes(&self, path: &str, query: &str) -> CmdResult<(String, Vec<u8>)> {
        let resp = Self::send_for(Some(&self.account.server), self.builder(reqwest::Method::GET, path, query)?).await?;
        let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
        Ok((ct, resp.bytes().await.map_err(failed)?.to_vec()))
    }

    /// A picture of the server, `None` if it has none (which is not an error
    /// like a server that can't be reached).
    pub async fn picture(&self, path: &str) -> CmdResult<Option<(String, Vec<u8>)>> {
        let resp = Self::ask(self.builder(reqwest::Method::GET, path, "")?).await?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let resp = Self::answer(Some(&self.account.server), resp).await?;
        let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        // The server takes pictures of up to 1 MiB.
        let data = ondura_mail_core::net::read_up_to(resp, 4 * 1024 * 1024).await.map_err(|e| e.to_string())?;
        Ok(data.map(|data| (ct, data)))
    }

    /// The server's small preview of a file in the drive, `None` if it has
    /// none; an error is the status of the answer, 0 without one.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub async fn preview(&self, item: i64) -> Result<Option<Vec<u8>>, u16> {
        let ask = self.builder(reqwest::Method::GET, &format!("/cloud/thumb/{item}"), "").map_err(|_| 0u16)?;
        let resp = ask.timeout(Duration::from_secs(20)).send().await.map_err(|_| 0u16)?;
        match resp.status().as_u16() {
            200 => Ok(Some(resp.bytes().await.map_err(|_| 0u16)?.to_vec())),
            404 => Ok(None),
            status => Err(status),
        }
    }

    /// Binary download written piece by piece to `sink` as it arrives (big
    /// files never sit in memory as a whole); the number of bytes.
    pub async fn download_to(&self, path: &str, query: &str, mut sink: impl FnMut(&[u8]) -> CmdResult<()>) -> CmdResult<u64> {
        // A big file takes longer than the usual request timeout.
        let mut resp = Self::send_for(Some(&self.account.server), self.builder(reqwest::Method::GET, path, query)?.timeout(Duration::from_secs(6 * 3600))).await?;
        let mut total = 0u64;
        while let Some(chunk) = resp.chunk().await.map_err(|e| ondura_i18n::tr!("Der Download wurde unterbrochen: {0}", failed(e)))? {
            sink(&chunk)?;
            total += chunk.len() as u64;
        }
        Ok(total)
    }

    /// Binary upload (the body is the file); the answer is JSON.
    pub async fn upload(&self, path: &str, query: &str, content_type: &str, data: Vec<u8>) -> CmdResult<Value> {
        self.upload_told(path, query, content_type, data, |_| ()).await
    }

    /// `upload` that tells `sent` how many more bytes were handed on.
    pub async fn upload_told(&self, path: &str, query: &str, content_type: &str, data: Vec<u8>, sent: impl Fn(u64) + Send + Sync + Unpin + 'static) -> CmdResult<Value> {
        // Large bodies (pieces of big files) get time for slow connections.
        let slow = Duration::from_secs(120 + (data.len() as u64 / (64 * 1024)));
        let data = bytes::Bytes::from(data);
        let post = |body: reqwest::Body| Ok::<_, String>(self.builder(reqwest::Method::POST, path, query)?.timeout(slow).header(reqwest::header::CONTENT_TYPE, content_type).body(body));
        let resp = Self::answer(Some(&self.account.server), send_told(post, data, sent).await?).await?;
        let text = resp.text().await.map_err(failed)?;
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }
}

/// A request body that tells how much of it was handed on.
struct Told<F> {
    data: bytes::Bytes,
    sent: F,
}

impl<F: Fn(u64) + Unpin> http_body::Body for Told<F> {
    type Data = bytes::Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(mut self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
        if self.data.is_empty() {
            return std::task::Poll::Ready(None);
        }
        let n = self.data.len().min(64 * 1024);
        let piece = self.data.split_to(n);
        (self.sent)(n as u64);
        std::task::Poll::Ready(Some(Ok(http_body::Frame::data(piece))))
    }

    fn is_end_stream(&self) -> bool {
        self.data.is_empty()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        http_body::SizeHint::with_exact(self.data.len() as u64)
    }
}

/// The Ondura account a mail account signs in with: a mailbox of an Ondura
/// Server (the account's own or a shared one) under that account's address.
pub fn account_of_mailbox(account: &Account) -> Option<OnduraAccount> {
    let AccountKind::Ews(cfg) = &account.kind else { return None };
    if !cfg.is_ondura_server() {
        return None;
    }
    let login = if cfg.username.is_empty() { account.email.as_str() } else { cfg.username.as_str() };
    let origin = crate::ondura_server::sign_in_origin(&cfg.url)?;
    accounts().into_iter().find(|a| a.email.eq_ignore_ascii_case(login) && a.server == origin)
}

/// What each mailbox was last started with (a fingerprint of the secret).
fn started_with() -> &'static Mutex<HashMap<String, u64>> {
    static STARTED: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    STARTED.get_or_init(Default::default)
}

fn fingerprint(secret: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    secret.hash(&mut h);
    h.finish()
}

fn mailbox_secret(account: &Account) -> Option<String> {
    let acc = account_of_mailbox(account)?;
    hub().ok()?.secrets.get(&secret_key(&acc.key)).ok().flatten()
}

/// The password an Ondura Server mailbox signs in with: the one of the
/// suite's Ondura account, so Ondura Mail has no sign-in of its own to go
/// stale. `None` for every other mail account, and while no Ondura account
/// is signed in for it (the mailbox then uses the password stored with it).
pub fn mailbox_password(account: &Account) -> Option<String> {
    let pw = mailbox_secret(account)?;
    started_with().lock().unwrap_or_else(|e| e.into_inner()).insert(account.id.clone(), fingerprint(&pw));
    Some(pw)
}

/// Whether the Ondura account signed in anew since the mailbox was started.
fn mailbox_sign_in_changed(account: &Account) -> bool {
    let Some(pw) = mailbox_secret(account) else { return false };
    started_with().lock().unwrap_or_else(|e| e.into_inner()).get(&account.id) != Some(&fingerprint(&pw))
}

/// Starts the mailboxes again whose Ondura account signed in anew (in this
/// app or another), so they go on with its new sign-in.
pub fn refresh_mailboxes(state: &AppState) {
    for m in state.store().list_accounts().unwrap_or_default() {
        if !mailbox_sign_in_changed(&m) {
            continue;
        }
        match state.activate(&m) {
            Ok(()) if crate::windows::syncs() => {
                let _ = state.engine.retry_pending(&m.id);
                crate::commands::sync_now(state, m.id.clone());
            }
            Ok(()) => {}
            Err(e) => tracing::warn!(account = %m.email, error = %e, "the mailbox could not start with the new sign-in"),
        }
    }
}

/// A request for the account `key`.
pub fn request(key: &str) -> CmdResult<(OnduraAccount, String)> {
    let a = account(key)?;
    let pw = hub()?.secrets.get(&secret_key(key)).map_err(|e| e.to_string())?.ok_or_else(|| ondura_i18n::tr!("Das Passwort des Ondura-Kontos fehlt. Bitte neu anmelden."))?;
    Ok((a, pw))
}

/// Query string from pairs, percent-encoded.
pub fn query(pairs: &[(&str, String)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

// ----------------------------------------------------------- commands --

#[tauri::command]
pub fn ondura_accounts() -> Vec<OnduraAccount> {
    accounts()
}

/// The Ondura Server of a mail domain, for the sign-in: at most
/// `DISCOVERY_LIMIT`, then the user is asked for the server's name.
async fn discover(domain: &str) -> CmdResult<String> {
    let started = std::time::Instant::now();
    // On a task of its own: a panic in there ends with an error message
    // instead of a sign-in that never answers.
    let owned = domain.to_string();
    let search = tokio::spawn(async move { crate::ondura_server::find_for_domain(&owned, None).await });
    let found = tokio::time::timeout(DISCOVERY_LIMIT, search).await.ok().and_then(Result::ok).flatten();
    tracing::info!(domain, ms = started.elapsed().as_millis() as u64, found = ?found.as_ref().map(|f| &f.ews_url), "sign-in: server discovery");
    let found = found.ok_or_else(|| ondura_i18n::tr!("Für {0} wurde kein Ondura Server gefunden. Bitte die Adresse des Servers eingeben.", domain))?;
    crate::ondura_server::sign_in_origin(&found.ews_url).ok_or_else(|| "server".to_string())
}

/// Longest wait for the server discovery of a sign-in.
const DISCOVERY_LIMIT: Duration = Duration::from_secs(20);
/// Longest wait for the server's answer to the sign-in itself.
const SIGN_IN_LIMIT: Duration = Duration::from_secs(30);

/// Signs in to the Ondura Server: `server` may be empty (it is looked for
/// next to the address's domain). An account with a mailbox also gets its
/// mail account in Ondura Mail, unless there is one already.
#[tauri::command]
pub async fn ondura_sign_in(state: State<'_, AppState>, server: String, email: String, password: String) -> CmdResult<OnduraAccount> {
    sign_in(&state, server, email, password, false).await
}

/// The sign-in itself. `issued`: `password` is an app password the server
/// just made for this device (the browser sign-in), not one the person
/// typed.
async fn sign_in(state: &AppState, server: String, email: String, password: String, issued: bool) -> CmdResult<OnduraAccount> {
    let email = email.trim().to_string();
    if !email.contains('@') {
        return Err(ondura_i18n::tr!("Bitte die E-Mail-Adresse des Ondura-Kontos eingeben."));
    }
    let origin = if server.trim().is_empty() {
        let domain = email.rsplit('@').next().unwrap_or_default().to_string();
        discover(&domain).await?
    } else {
        crate::ondura_server::sign_in_origin(&server).ok_or_else(|| ondura_i18n::tr!("Bitte den Namen des Servers eingeben, z. B. mail.example.com."))?
    };
    // The address the server knows the account by may differ in case.
    let mut acc = OnduraAccount { key: String::new(), server: origin.clone(), email: email.clone(), name: String::new(), user_id: 0, mail: false, cloud: false, collab: false };
    tracing::info!(server = %origin, "sign-in: asking the server");
    let started = std::time::Instant::now();
    let me = tokio::time::timeout(SIGN_IN_LIMIT, Request { account: &acc, password: password.clone() }.json("GET", "/me", "", None)).await.map_err(|_| ondura_i18n::tr!("Der Ondura Server antwortet nicht."))?;
    tracing::info!(ms = started.elapsed().as_millis() as u64, ok = me.is_ok(), "sign-in: /me");
    let me = me?;
    acc.email = me["email"].as_str().unwrap_or(&email).to_string();
    acc.name = me["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&acc.email).to_string();
    acc.user_id = me["id"].as_i64().unwrap_or(0);
    acc.mail = me["mail"].as_bool().unwrap_or(true);
    acc.cloud = me["cloud"].as_bool().unwrap_or(false);
    acc.collab = me["collab"].as_bool().unwrap_or(false);
    // Keep an app password of this device rather than the account password.
    let (password, issued) = match trade_for_app_password(&acc, &password).await {
        Ok(Some(app)) => (app, true),
        _ => (password, issued),
    };
    tracing::info!(ms = started.elapsed().as_millis() as u64, "sign-in: app password");

    let h = hub()?;
    let mut list = accounts();
    // Signing in again replaces the old entry of the same address and server.
    let old: Vec<OnduraAccount> = list.iter().filter(|a| a.email.eq_ignore_ascii_case(&acc.email) && a.server == acc.server).cloned().collect();
    acc.key = old.first().map(|a| a.key.clone()).unwrap_or_else(|| format!("{PREFIX}{}", uuid::Uuid::new_v4()));
    // Only an app password the server made for this device is given back
    // below; one the person typed may be in use elsewhere.
    let previous = old.first().filter(|a| made_for_device(&a.key)).and_then(|a| h.secrets.get(&secret_key(&a.key)).ok().flatten()).filter(|p| *p != password);
    let place = list.iter().position(|a| a.email.eq_ignore_ascii_case(&acc.email) && a.server == acc.server);
    list.retain(|a| !(a.email.eq_ignore_ascii_case(&acc.email) && a.server == acc.server));
    h.secrets.set(&secret_key(&acc.key), &password).map_err(|e| e.to_string())?;
    // A new account becomes the primary one (it comes first); one that
    // signs in again keeps its place.
    list.insert(place.unwrap_or(0).min(list.len()), acc.clone());
    save(&list)?;
    set_made_for_device(&acc.key, issued);
    tracing::info!(ms = started.elapsed().as_millis() as u64, "sign-in: account saved");

    if acc.mail {
        // Signing in on purpose brings the mailbox back even if it was removed.
        forget_removed(&acc.email);
        if let Some(account) = create_mail_account(state, &acc, &password)
            && let Err(e) = state.activate(&account)
        {
            tracing::warn!(error = %e, "the Ondura mail account could not start");
        }
    }
    // Its mailboxes in Ondura Mail sign in with the account: they follow a
    // new sign-in, and keep it for the time the account is signed out.
    for m in state.store().list_accounts().unwrap_or_default() {
        if account_of_mailbox(&m).is_some_and(|a| a.key == acc.key) {
            let _ = state.secrets.set(&ondura_mail_core::secrets::password_key(&m.id), &password);
        }
    }
    refresh_mailboxes(state);
    // Ondura Mail runs in its own process when the sign-in was in another app.
    // Told in the background: the sign-in doesn't wait for it.
    if !crate::windows::syncs() {
        std::thread::spawn(|| crate::instance::send("mail", &crate::instance::Message::AccountsChanged));
    }
    // The app password this device used before goes back to the server, so
    // the account's list keeps one entry per device, not one per sign-in.
    // (An older server doesn't know the path; nothing is lost then.)
    if let Some(previous) = previous {
        let acc = acc.clone();
        tauri::async_runtime::spawn(async move {
            match (Request { account: &acc, password: previous }).json("POST", "/app-password/revoke", "", None).await {
                Ok(v) if v["revoked"] == true => tracing::info!(account = %acc.email, "the app password used before was given back"),
                Ok(_) => {}
                Err(e) => tracing::info!(account = %acc.email, error = %e, "the app password used before could not be given back"),
            }
        });
    }
    tracing::info!(ms = started.elapsed().as_millis() as u64, "sign-in: done");
    Ok(acc)
}

/// Signs in through the browser (`/api/v1/login/start`): the server's page
/// confirms with the web session (single sign-on, two-step sign-in) or asks
/// for the password; the app gets an app password of its own. Waits up to
/// ten minutes.
#[tauri::command]
pub async fn ondura_sign_in_browser(app: tauri::AppHandle, state: State<'_, AppState>, server: String, email: String) -> CmdResult<OnduraAccount> {
    use tauri_plugin_opener::OpenerExt;
    let email = email.trim().to_string();
    let origin = if !server.trim().is_empty() {
        crate::ondura_server::sign_in_origin(&server).ok_or_else(|| ondura_i18n::tr!("Bitte den Namen des Servers eingeben, z. B. mail.example.com."))?
    } else if email.contains('@') {
        let domain = email.rsplit('@').next().unwrap_or_default().to_string();
        discover(&domain).await?
    } else {
        return Err(ondura_i18n::tr!("Bitte die E-Mail-Adresse oder den Server eingeben."));
    };
    let client = concat!("Ondura/", env!("CARGO_PKG_VERSION"));
    let start: Value = http().post(format!("{origin}/api/v1/login/start")).header("X-Ondura-Client", client).send().await.map_err(failed)?.error_for_status().map_err(|_| ondura_i18n::tr!("Dieser Ondura Server bietet die Anmeldung im Browser noch nicht an."))?.json().await.map_err(failed)?;
    let (path, poll) = (start["path"].as_str().unwrap_or_default().to_string(), start["poll"].as_str().unwrap_or_default().to_string());
    if !path.starts_with("/app-login/") || poll.is_empty() {
        return Err("unexpected answer".into());
    }
    app.opener().open_url(format!("{origin}{path}"), None::<&str>).map_err(|e| e.to_string())?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
    while std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let r = http().post(format!("{origin}/api/v1/login/poll")).header("X-Ondura-Client", client).json(&json!({ "poll": poll })).send().await;
        let Ok(r) = r else { continue };
        if r.status().is_success() {
            let v: Value = r.json().await.map_err(failed)?;
            let (email, password) = (v["email"].as_str().unwrap_or_default().to_string(), v["appPassword"].as_str().unwrap_or_default().to_string());
            return sign_in(&state, origin, email, password, true).await;
        }
    }
    Err(ondura_i18n::tr!("Die Anmeldung im Browser wurde nicht abgeschlossen."))
}

const REMOVED_KEY: &str = "ondura.mailRemoved";

/// Addresses of Ondura mailboxes the user removed from Ondura Mail: they
/// are not added again by themselves (only by signing in again).
fn removed() -> Vec<String> {
    hub().ok().and_then(|h| h.store.setting(REMOVED_KEY).ok().flatten()).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn forget_removed(email: &str) {
    let mut list = removed();
    let before = list.len();
    list.retain(|e| !e.eq_ignore_ascii_case(email));
    if list.len() != before
        && let Ok(h) = hub()
    {
        let _ = h.store.set_setting(REMOVED_KEY, &serde_json::to_string(&list).unwrap_or_default());
    }
}

/// Remembers that the mail account `account` was removed, when it is the
/// mailbox of an Ondura account.
pub fn mail_account_removed(account: &Account) {
    let ondura = matches!(&account.kind, AccountKind::Ews(c) if c.mailbox.is_none() && c.product.as_deref() == Some(ondura_mail_core::ONDURA_SERVER));
    if !ondura || !accounts().iter().any(|a| a.email.eq_ignore_ascii_case(&account.email)) {
        return;
    }
    let mut list = removed();
    list.push(account.email.to_lowercase());
    if let Ok(h) = hub() {
        let _ = h.store.set_setting(REMOVED_KEY, &serde_json::to_string(&list).unwrap_or_default());
    }
}

/// Accounts whose password was already offered for an app password (keys).
const APP_PW_CHECKED_KEY: &str = "ondura.appPasswordChecked";
/// Accounts (keys) whose stored secret is an app password the server made
/// for this device, by the exchange or the browser sign-in.
const APP_PW_OWN_KEY: &str = "ondura.appPasswordOwn";

fn made_for_device(key: &str) -> bool {
    let Ok(h) = hub() else { return false };
    h.store.setting(APP_PW_OWN_KEY).ok().flatten().and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok()).unwrap_or_default().iter().any(|k| k == key)
}

fn set_made_for_device(key: &str, made: bool) {
    let Ok(h) = hub() else { return };
    let mut keys: Vec<String> = h.store.setting(APP_PW_OWN_KEY).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    keys.retain(|k| k != key);
    if made {
        keys.push(key.to_string());
    }
    let _ = h.store.set_setting(APP_PW_OWN_KEY, &serde_json::to_string(&keys).unwrap_or_default());
}

/// Asks the server for an app password of this device in exchange for the
/// password `acc` signed in with. `Ok(None)`: the password already is an app
/// password, or the server doesn't offer the exchange (older servers).
async fn trade_for_app_password(acc: &OnduraAccount, password: &str) -> CmdResult<Option<String>> {
    let name = format!("Ondura ({})", crate::drive_sync::computer_name());
    let req = Request { account: acc, password: password.to_string() };
    let resp = req.builder(reqwest::Method::POST, "/app-password", "")?.json(&json!({ "name": name })).timeout(Duration::from_secs(20)).send().await.map_err(failed)?;
    match resp.status().as_u16() {
        200 => {
            let v: Value = resp.json().await.map_err(failed)?;
            Ok(v["password"].as_str().filter(|p| p.len() >= 16).map(str::to_string))
        }
        // An older server doesn't know the path.
        404 | 405 => Ok(None),
        s => Err(format!("HTTP {s}")),
    }
}

/// Moves accounts signed in with the account password (before the client
/// did the exchange itself) to an app password of this device, once per
/// account. App passwords keep working when the account password changes
/// and when failed guesses by others lock sign-ins with the account
/// password. The Ondura Server mailbox in Ondura Mail that used the same
/// password gets the app password too.
pub async fn upgrade_to_app_passwords(state: &AppState) {
    let Ok(h) = hub() else { return };
    let mut checked: Vec<String> = h.store.setting(APP_PW_CHECKED_KEY).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let mut changed = false;
    let todo: Vec<OnduraAccount> = accounts().into_iter().filter(|a| !checked.contains(&a.key)).collect();
    for acc in todo {
        let Some(old) = h.secrets.get(&secret_key(&acc.key)).ok().flatten() else { continue };
        let new = match trade_for_app_password(&acc, &old).await {
            Ok(n) => n,
            // Not reachable or refused now: try again at the next start.
            Err(e) => {
                tracing::info!(account = %acc.email, error = %e, "app password not obtained yet");
                continue;
            }
        };
        if let Some(new) = new
            && h.secrets.set(&secret_key(&acc.key), &new).is_ok()
        {
            let store = state.store();
            for m in store.list_accounts().unwrap_or_default() {
                let ondura = matches!(&m.kind, AccountKind::Ews(c) if c.mailbox.is_none() && c.product.as_deref() == Some(ondura_mail_core::ONDURA_SERVER));
                let key = ondura_mail_core::secrets::password_key(&m.id);
                if ondura && m.email.eq_ignore_ascii_case(&acc.email) && state.secrets.get(&key).ok().flatten().as_deref() == Some(old.as_str()) {
                    let _ = state.secrets.set(&key, &new);
                }
            }
            set_made_for_device(&acc.key, true);
            tracing::info!(account = %acc.email, "signed in with an app password of this device now");
        }
        checked.push(acc.key.clone());
        changed = true;
    }
    if changed {
        let _ = h.store.set_setting(APP_PW_CHECKED_KEY, &serde_json::to_string(&checked).unwrap_or_default());
    }
}

/// Brings the stored address and name of each Ondura account up to date
/// with the server (`/me`): an administrator may have made another address
/// the primary one. The account's mailbox in Ondura Mail follows, so it is
/// not added a second time under the new address.
pub async fn refresh_identities(state: &AppState) {
    let Ok(h) = hub() else { return };
    let mut list = accounts();
    let mut changed = false;
    for acc in list.iter_mut() {
        let Some(password) = h.secrets.get(&secret_key(&acc.key)).ok().flatten() else { continue };
        let req = Request { account: acc, password };
        let Ok(Ok(me)) = tokio::time::timeout(Duration::from_secs(20), req.json("GET", "/me", "", None)).await else { continue };
        let email = me["email"].as_str().unwrap_or_default().to_string();
        let name = me["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&email).to_string();
        if email.is_empty() || (email == acc.email && name == acc.name) {
            continue;
        }
        if !email.eq_ignore_ascii_case(&acc.email) {
            tracing::info!(old = %acc.email, new = %email, "Ondura account has a new primary address");
            let store = state.store();
            for mut m in store.list_accounts().unwrap_or_default() {
                let ondura = matches!(&m.kind, AccountKind::Ews(c) if c.mailbox.is_none() && c.product.as_deref() == Some(ondura_mail_core::ONDURA_SERVER));
                if !ondura || !m.email.eq_ignore_ascii_case(&acc.email) {
                    continue;
                }
                m.email = email.clone();
                if let AccountKind::Ews(c) = &mut m.kind
                    && c.username.eq_ignore_ascii_case(&acc.email)
                {
                    c.username = email.clone();
                }
                let _ = store.upsert_account(&m);
            }
            let mut gone = removed();
            if let Some(e) = gone.iter_mut().find(|e| e.eq_ignore_ascii_case(&acc.email)) {
                *e = email.to_lowercase();
                let _ = h.store.set_setting(REMOVED_KEY, &serde_json::to_string(&gone).unwrap_or_default());
            }
        }
        acc.email = email;
        acc.name = name;
        changed = true;
    }
    if changed {
        let _ = save(&list);
    }
}

/// Brings the mailboxes of all signed-in Ondura accounts into Ondura Mail,
/// also of accounts signed in from another app or before this was done at
/// sign-in. Returns the mail accounts added (not started yet).
pub fn ensure_mail_accounts(state: &AppState) -> Vec<Account> {
    let Ok(h) = hub() else { return Vec::new() };
    let skip = removed();
    accounts()
        .into_iter()
        .filter(|a| a.mail && !skip.iter().any(|e| e.eq_ignore_ascii_case(&a.email)))
        .filter_map(|a| {
            let password = h.secrets.get(&secret_key(&a.key)).ok().flatten()?;
            create_mail_account(state, &a, &password)
        })
        .collect()
}

/// Adds the account's mailbox to Ondura Mail (an Ondura Server account), if
/// it isn't there yet, and returns it. A failure leaves the sign-in as it
/// is: mail can still be added by hand.
fn create_mail_account(state: &AppState, acc: &OnduraAccount, password: &str) -> Option<Account> {
    let store = state.store();
    let exists = store.list_accounts().unwrap_or_default().iter().any(|a| a.email.eq_ignore_ascii_case(&acc.email) && !matches!(&a.kind, AccountKind::Ews(c) if c.mailbox.is_some()));
    if exists {
        return None;
    }
    let config = ondura_mail_core::model::EwsConfig { url: format!("{}/EWS/Exchange.asmx", acc.server), username: acc.email.clone(), mailbox: None, product: Some(ondura_mail_core::ONDURA_SERVER.into()) };
    let account = Account {
        id: uuid::Uuid::new_v4().to_string(),
        display_name: acc.name.clone(),
        email: acc.email.clone(),
        kind: AccountKind::Ews(config),
        color: Some(crate::commands::next_color(state)),
        signature: None,
        dav: None,
    };
    let saved = state.secrets.set(&ondura_mail_core::secrets::password_key(&account.id), password).is_ok() && store.upsert_account(&account).is_ok();
    saved.then_some(account)
}

/// Signs out: forgets the account and its password. Its mail account stays
/// (it is removed in Ondura Mail like any other).
#[tauri::command]
pub fn ondura_sign_out(key: String) -> CmdResult<()> {
    crate::managed_updates::signing_out(&key);
    let mut list = accounts();
    list.retain(|a| a.key != key);
    save(&list)?;
    let _ = hub()?.secrets.delete(&secret_key(&key));
    set_made_for_device(&key, false);
    crate::cloud::forget(&key);
    Ok(())
}

/// Makes `key` the primary account (first in the list).
#[tauri::command]
pub fn ondura_make_primary(key: String) -> CmdResult<()> {
    let mut list = accounts();
    let Some(i) = list.iter().position(|a| a.key == key) else { return Ok(()) };
    let a = list.remove(i);
    list.insert(0, a);
    save(&list)
}

/// A JSON call of the server's API (`/api/v1<path>`), e.g. `GET /chats`.
#[tauri::command]
pub async fn ondura_api(key: String, method: String, path: String, query: Option<String>, body: Option<Value>) -> CmdResult<Value> {
    let (a, pw) = request(&key)?;
    Request { account: &a, password: pw }.json(&method, &path, query.as_deref().unwrap_or(""), body.as_ref()).await
}

/// A binary download (`/api/v1<path>`), as raw bytes.
#[tauri::command]
pub async fn ondura_download(key: String, path: String, query: Option<String>) -> CmdResult<tauri::ipc::Response> {
    let (a, pw) = request(&key)?;
    let (_, data) = Request { account: &a, password: pw }.bytes(&path, query.as_deref().unwrap_or("")).await?;
    Ok(tauri::ipc::Response::new(data))
}

/// A binary download saved to `target` (Save as…).
#[tauri::command]
pub async fn ondura_download_to(key: String, path: String, target: String, query: Option<String>) -> CmdResult<()> {
    let (a, pw) = request(&key)?;
    let (_, data) = Request { account: &a, password: pw }.bytes(&path, query.as_deref().unwrap_or("")).await?;
    std::fs::write(&target, data).map_err(|e| e.to_string())?;
    crate::names::mark_downloaded(std::path::Path::new(&target));
    Ok(())
}

/// A binary upload: the request body is the file; the account, path, query
/// and content type come as headers (`x-ondura-key`, `x-ondura-path`,
/// `x-ondura-query`, `x-ondura-type`, percent-encoded).
#[tauri::command]
pub async fn ondura_upload(request: tauri::ipc::Request<'_>) -> CmdResult<Value> {
    let h = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(urlencoding_decode).unwrap_or_default();
    let (key, path, query, content_type) = (h("x-ondura-key"), h("x-ondura-path"), h("x-ondura-query"), h("x-ondura-type"));
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("raw body expected".into()) };
    let (a, pw) = self::request(&key)?;
    let ct = if content_type.is_empty() { "application/octet-stream".to_string() } else { content_type };
    Request { account: &a, password: pw }.upload(&path, &query, &ct, data.clone()).await
}

/// Request to the server's document API (`/collab/api/docs/<id>/…`).
fn collab_builder(a: &OnduraAccount, pw: &str, method: reqwest::Method, path: &str, query: &str) -> CmdResult<reqwest::RequestBuilder> {
    let path = api_path(path)?;
    if !path.starts_with("/docs/") {
        return Err(format!("invalid path: {path}"));
    }
    let q = if query.is_empty() { String::new() } else { format!("?{}", query.trim_start_matches('?')) };
    Ok(http()
        .request(method, format!("{}/collab/api{path}{q}", a.server))
        .basic_auth(&a.email, Some(pw))
        .header("X-Ondura-Client", concat!("Ondura/", env!("CARGO_PKG_VERSION")))
        .header("X-Ondura-Collab", "1"))
}

/// A JSON call of the document API: comments, history, earlier revisions.
#[tauri::command]
pub async fn ondura_collab(key: String, method: String, path: String, body: Option<Value>) -> CmdResult<Value> {
    let (a, pw) = request(&key)?;
    let method = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes()).map_err(|e| e.to_string())?;
    let mut rb = collab_builder(&a, &pw, method.clone(), &path, "")?;
    if method == reqwest::Method::POST {
        rb = rb.json(body.as_ref().unwrap_or(&json!({})));
    }
    let resp = Request::send(rb).await?;
    let text = resp.text().await.map_err(failed)?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// A document exported by the server (`format` = docx, html, md, txt),
/// saved at `target`.
#[tauri::command]
pub async fn ondura_collab_export(key: String, id: i64, format: String, target: String) -> CmdResult<()> {
    let (a, pw) = request(&key)?;
    let rb = collab_builder(&a, &pw, reqwest::Method::GET, &format!("/docs/{id}/export"), &query(&[("format", format)]))?;
    let data = Request::send(rb).await?.bytes().await.map_err(failed)?;
    std::fs::write(&target, data).map_err(|e| e.to_string())
}

/// A collaborative document of the server (a notebook page): its Markdown.
#[tauri::command]
pub async fn ondura_doc_get(key: String, id: i64) -> CmdResult<ondura_mail_ondura::collab::Document> {
    let (a, pw) = request(&key)?;
    ondura_mail_ondura::collab::get(http(), &a.server, &a.email, &pw, id).await.map_err(|e| e.to_string())
}

/// Writes a document's whole text (merged with what others edit meanwhile);
/// returns the new revision.
#[tauri::command]
pub async fn ondura_doc_set(key: String, id: i64, content: String) -> CmdResult<i64> {
    let (a, pw) = request(&key)?;
    ondura_mail_ondura::collab::set(&a.server, &a.email, &pw, id, &content).await.map_err(|e| e.to_string())
}

/// A system notification of Ondura Meet (new message, call); a click
/// opens Ondura Meet.
#[tauri::command]
pub fn ondura_notify(app: tauri::AppHandle, title: String, body: String) {
    crate::notify::show(&app, &title, &body, crate::notify::Target::App("meet"));
}

/// Header values carry non-ASCII text percent-encoded.
fn urlencoding_decode(s: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", s.replace('+', "%2B")).as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default()
}

/// Stores an account without asking the server (tests).
#[cfg(test)]
pub fn test_account(server: &str, email: &str, password: &str) -> String {
    let key = format!("{PREFIX}test");
    let acc = OnduraAccount { key: key.clone(), server: server.to_string(), email: email.to_string(), name: email.to_string(), user_id: 1, mail: true, cloud: true, collab: true };
    save(&[acc]).unwrap();
    hub().unwrap().secrets.set(&secret_key(&key), password).unwrap();
    key
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_api_paths() {
        assert!(api_path("/chats").is_ok());
        assert!(api_path("/cloud/download/5").is_ok());
        assert!(api_path("chats").is_err());
        assert!(api_path("/files/Bericht..docx").is_ok() && api_path("/search?q=..").is_ok());
        for p in ["/../admin", "/x#y", "/%2e%2E/admin", "/x/.%2e/%2e./admin", "/..\\admin", "/x\\..\\y", "/.\t./admin", "/.\n./admin", "/x/.."] {
            assert!(api_path(p).is_err(), "{p:?}");
        }
        // What is let through stays below the API.
        for p in ["/chats/5", "/files/a..b/...", "/x%2f..%2fy", "/%252e%252e/x"] {
            let url = reqwest::Url::parse(&format!("https://mail.example.com/api/v1{}", api_path(p).unwrap())).unwrap();
            assert!(url.path().starts_with("/api/v1/"), "{url}");
        }
    }

    /// A server that speaks just enough HTTP/2: it closes the first
    /// connection without taking the request (as a proxy does after an hour)
    /// and answers on the next one. The bodies that came whole.
    async fn closes_the_first_connection(listener: tokio::net::TcpListener, reason: u8) -> Vec<usize> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let frame = |kind: u8, flags: u8, stream: u8, body: &[u8]| [&[0, 0, body.len() as u8, kind, flags, 0, 0, 0, stream][..], body].concat();
        let mut whole = Vec::new();
        for first in [true, false] {
            let Ok(Ok((mut c, _))) = tokio::time::timeout(Duration::from_secs(2), listener.accept()).await else { break };
            let mut preface = [0; 24];
            c.read_exact(&mut preface).await.unwrap();
            c.write_all(&frame(4, 0, 0, &[])).await.unwrap();
            let mut size = 0;
            loop {
                let mut head = [0; 9];
                c.read_exact(&mut head).await.unwrap();
                let mut body = vec![0; u32::from_be_bytes([0, head[0], head[1], head[2]]) as usize];
                c.read_exact(&mut body).await.unwrap();
                match (head[3], head[4] & 1 == 1) {
                    // The request: no stream was taken.
                    (1, _) if first => {
                        c.write_all(&frame(7, 0, 0, &[0, 0, 0, 0, 0, 0, 0, reason])).await.unwrap();
                        break;
                    }
                    (0, end) => {
                        size += body.len();
                        if end {
                            whole.push(size);
                            // ":status: 200", then the answer.
                            c.write_all(&[frame(1, 4, head[8], &[0x88]), frame(0, 1, head[8], b"{}")].concat()).await.unwrap();
                            break;
                        }
                    }
                    _ => {}
                }
            }
            // Until the client is done with it.
            let _ = tokio::time::timeout(Duration::from_secs(1), c.read_to_end(&mut Vec::new())).await;
        }
        whole
    }

    #[tokio::test]
    async fn an_upload_the_server_did_not_take_is_sent_again() {
        for (reason, taken) in [(0, true), (2, false)] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/upload?name=Geheim.png", listener.local_addr().unwrap());
            let server = tokio::spawn(closes_the_first_connection(listener, reason));
            let client = reqwest::Client::builder().tls_backend_preconfigured((*ondura_mail_core::net::tls_client_config()).clone()).no_proxy().http2_prior_knowledge().timeout(Duration::from_secs(10)).build().unwrap();
            let told = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let count = Arc::clone(&told);
            let answer = send_told(|body| Ok(client.post(&url).body(body)), vec![7; 40_000].into(), move |n| {
                count.fetch_add(n, std::sync::atomic::Ordering::Relaxed);
            })
            .await;
            if taken {
                assert_eq!(answer.unwrap().text().await.unwrap(), "{}");
                assert_eq!(told.load(std::sync::atomic::Ordering::Relaxed), 40_000);
            } else {
                // It may have been taken: not sent twice.
                let e = answer.unwrap_err();
                assert!(!e.contains("http") && !e.contains("Geheim"), "{e}");
            }
            drop(client);
            assert_eq!(server.await.unwrap(), if taken { vec![40_000] } else { vec![] });
        }
    }

    #[test]
    fn queries_and_headers() {
        assert_eq!(query(&[("drive", "3".into()), ("name", "Bericht März.docx".into())]), "drive=3&name=Bericht+M%C3%A4rz.docx");
        assert_eq!(urlencoding_decode("Bericht%20M%C3%A4rz.docx"), "Bericht März.docx");
        assert_eq!(urlencoding_decode("a+b"), "a+b");
    }

    /// The one test that uses the (process-wide) account store.
    #[test]
    fn a_mailbox_signs_in_as_its_ondura_account() {
        use ondura_mail_core::model::EwsConfig;
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        init(store, secrets);
        let key = test_account("https://mail.example.com", "anna@example.com", "abcdabcdabcdabcd");
        let mailbox = |email: &str, url: &str, username: &str, shared: Option<&str>, product: Option<&str>| Account {
            id: format!("{email}/{username}/{url}"),
            display_name: email.to_string(),
            email: email.to_string(),
            kind: AccountKind::Ews(EwsConfig { url: url.to_string(), username: username.to_string(), mailbox: shared.map(str::to_string), product: product.map(str::to_string) }),
            color: None,
            signature: None,
            dav: None,
        };
        let ews = "https://mail.example.com/EWS/Exchange.asmx";
        let ondura = Some(ondura_mail_core::ONDURA_SERVER);
        // The account's own mailbox and a shared one opened under its address.
        let own = mailbox("Anna@example.com", ews, "", None, ondura);
        assert_eq!(mailbox_password(&own).as_deref(), Some("abcdabcdabcdabcd"));
        assert_eq!(mailbox_password(&mailbox("team@example.com", ews, "anna@example.com", Some("team@example.com"), ondura)).as_deref(), Some("abcdabcdabcdabcd"));
        // Another person, another server, a plain Exchange server: their own password.
        assert!(mailbox_password(&mailbox("bert@example.com", ews, "", None, ondura)).is_none());
        assert!(mailbox_password(&mailbox("anna@example.com", ews, "bert@example.com", None, ondura)).is_none());
        assert!(mailbox_password(&mailbox("anna@example.com", "https://other.example.com/EWS/Exchange.asmx", "", None, ondura)).is_none());
        assert!(mailbox_password(&mailbox("anna@example.com", ews, "", None, None)).is_none());
        // A new sign-in of the account is noticed until the mailbox started with it.
        assert!(!mailbox_sign_in_changed(&own));
        hub().unwrap().secrets.set(&secret_key(&key), "wxyzwxyzwxyzwxyz").unwrap();
        assert!(mailbox_sign_in_changed(&own));
        assert_eq!(mailbox_password(&own).as_deref(), Some("wxyzwxyzwxyzwxyz"));
        assert!(!mailbox_sign_in_changed(&own));
        // Which app passwords the server made for this device.
        assert!(!made_for_device(&key));
        set_made_for_device(&key, true);
        set_made_for_device("u-other", true);
        assert!(made_for_device(&key));
        set_made_for_device(&key, false);
        assert!(!made_for_device(&key) && made_for_device("u-other"));
    }
}
