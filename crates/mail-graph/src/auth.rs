//! OAuth 2.0 for the Microsoft identity platform: authorization code flow with
//! PKCE and a loopback redirect (`http://localhost:<random port>`), which is
//! what Microsoft recommends for desktop apps.

use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ondura_mail_core::{Error, Result, SecretStore};
use rand::Rng;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tracing::debug;

/// Delegated permissions requested at sign-in. Calendar and contacts are
/// requested up front so the other Ondura apps can reuse the account.
pub const SCOPES: &str = "offline_access openid profile email User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Contacts.ReadWrite Tasks.ReadWrite";

/// Scopes asked for at sign-in: [`SCOPES`] plus OneDrive access, used only
/// to share attachments that are too large for Exchange Online. Token
/// refreshes keep asking for [`SCOPES`] so accounts signed in before this
/// scope existed keep working.
///
/// Also asked for: mailbox settings (automatic replies) and the `.Shared`
/// permissions for shared mailboxes. Those features redeem their own
/// tokens (see [`TokenManager::scoped_token`]).
pub const LOGIN_SCOPES: &str = "offline_access openid profile email User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Contacts.ReadWrite Tasks.ReadWrite Files.ReadWrite MailboxSettings.ReadWrite Mail.ReadWrite.Shared Mail.Send.Shared Calendars.ReadWrite.Shared Contacts.ReadWrite.Shared People.Read User.ReadBasic.All";

/// Scope of the OneDrive token (see [`TokenManager::files_token`]).
pub const FILES_SCOPE: &str = "offline_access Files.ReadWrite";

/// Scope of automatic-reply requests (`mailboxSettings`).
pub const SETTINGS_SCOPE: &str = "offline_access MailboxSettings.ReadWrite";

/// Scope used for every request of a shared mailbox.
pub const SHARED_SCOPE: &str = "offline_access Mail.ReadWrite.Shared Mail.Send.Shared Calendars.ReadWrite.Shared Contacts.ReadWrite.Shared";

/// Scope of the room directory (`places`). It needs admin consent, so it is
/// never asked for at sign-in.
/// Recipient suggestions from the directory (global address list).
pub const PEOPLE_SCOPE: &str = "offline_access People.Read User.ReadBasic.All";

pub const PLACES_SCOPE: &str = "offline_access Place.Read.All";

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    pub expires_in: u64,
}

#[derive(Debug, Deserialize)]
struct TokenError {
    error: String,
    #[serde(default)]
    error_description: String,
}

fn random_string(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    let mut rng = rand::rng();
    (0..len).map(|_| CHARS[rng.random_range(0..CHARS.len())] as char).collect()
}

fn endpoint(tenant: &str, path: &str) -> String {
    format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0/{path}")
}

async fn token_request(http: &reqwest::Client, tenant: &str, form: &[(&str, &str)]) -> Result<TokenResponse> {
    let resp = http.post(endpoint(tenant, "token")).form(form).send().await.map_err(Error::network)?;
    let status = resp.status();
    let body = resp.text().await.map_err(Error::network)?;
    if status.is_success() {
        Ok(serde_json::from_str(&body)?)
    } else {
        let err: TokenError = serde_json::from_str(&body).unwrap_or(TokenError { error: status.to_string(), error_description: body });
        Err(Error::Auth(format!("{}: {}", err.error, err.error_description)))
    }
}

/// Interactive sign-in. `open_browser` receives the URL to open in the
/// user's default browser; the function then waits for the redirect.
pub async fn login_interactive(
    http: &reqwest::Client,
    tenant: &str,
    client_id: &str,
    open_browser: impl FnOnce(&str) -> std::result::Result<(), String>,
) -> Result<TokenResponse> {
    login_interactive_with_scopes(http, tenant, client_id, LOGIN_SCOPES, open_browser).await
}

/// [`login_interactive`] asking for other scopes (e.g. the OneDrive-only
/// sign-in of the office apps).
pub async fn login_interactive_with_scopes(
    http: &reqwest::Client,
    tenant: &str,
    client_id: &str,
    scopes: &str,
    open_browser: impl FnOnce(&str) -> std::result::Result<(), String>,
) -> Result<TokenResponse> {
    let verifier = random_string(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_string(24);

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let redirect_uri = format!("http://localhost:{}", listener.local_addr()?.port());

    let mut url = url::Url::parse(&endpoint(tenant, "authorize")).expect("static url");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_mode", "query")
        .append_pair("scope", scopes)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account");
    open_browser(url.as_str()).map_err(Error::Other)?;

    let code = tokio::time::timeout(LOGIN_TIMEOUT, wait_for_code(&listener, &state))
        .await
        .map_err(|_| Error::Auth("sign-in timed out".into()))??;

    token_request(
        http,
        tenant,
        &[
            ("client_id", client_id),
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect_uri),
            ("code_verifier", &verifier),
            ("scope", scopes),
        ],
    )
    .await
}

const DONE_PAGE: &str = "<!doctype html><html lang=\"de\"><meta charset=\"utf-8\"><title>Ondura</title>\
<body style=\"font-family:Segoe UI,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f5f5f5\">\
<div style=\"background:#fff;padding:32px 40px;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.12)\">\
<h2 style=\"margin:0 0 8px;color:#4f54d4\">Anmeldung abgeschlossen</h2>\
<p style=\"margin:0;color:#424242\">Sie k&ouml;nnen dieses Fenster jetzt schlie&szlig;en und zu Ondura zur&uuml;ckkehren.</p>\
</div></body></html>";

/// Waits for the browser to bring the answer of the sign-in. Any page open in
/// a browser can send requests to a local port: what doesn't carry the
/// `state` of this sign-in gets a 404 and changes nothing, neither ends the
/// sign-in nor has its text shown. Connections are read side by side, so one
/// that stays silent (browsers open some ahead) doesn't hold up the others.
async fn wait_for_code(listener: &TcpListener, expected_state: &str) -> Result<String> {
    let mut open = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((socket, _)) = accepted else {
                    // Out of file handles, say: it may work again in a moment.
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                if open.len() < MAX_WAITING {
                    let state = expected_state.to_string();
                    open.spawn(async move { tokio::time::timeout(READ_TIMEOUT, answer(socket, &state)).await.ok().flatten() });
                }
            }
            Some(done) = open.join_next(), if !open.is_empty() => {
                if let Ok(Some(result)) = done {
                    debug!("received the answer of the sign-in");
                    return result;
                }
            }
        }
    }
}

/// Connections of the browser read at the same time.
const MAX_WAITING: usize = 32;
/// How long a connection may take to say what it wants.
const READ_TIMEOUT: Duration = Duration::from_secs(20);

/// Reads one request; the code or the error it brings if it belongs to this
/// sign-in, `None` for anything else (`/favicon.ico`, other pages).
async fn answer(mut socket: tokio::net::TcpStream, expected_state: &str) -> Option<Result<String>> {
    // The first line is all that counts; an answer of Microsoft's stays far
    // below this size.
    let mut head = Vec::new();
    let mut buf = [0u8; 4096];
    while !head.contains(&b'\n') && head.len() < 32 * 1024 {
        match socket.read(&mut buf).await {
            Ok(n) if n > 0 => head.extend_from_slice(&buf[..n]),
            _ => return None,
        }
    }
    let result = String::from_utf8_lossy(&head).lines().next().and_then(|line| sign_in_answer(line, expected_state));
    let response = match &result {
        Some(_) => format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{DONE_PAGE}", DONE_PAGE.len()),
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
    };
    let _ = socket.write_all(response.as_bytes()).await;
    result
}

/// The code or the error in a request line (`GET /?code=…&state=… HTTP/1.1`),
/// if it answers the sign-in with this `state`.
fn sign_in_answer(line: &str, expected_state: &str) -> Option<Result<String>> {
    let target = line.strip_prefix("GET ")?.split(' ').next()?;
    let url = url::Url::parse(&format!("http://localhost{target}")).ok()?;
    let param = |k: &str| url.query_pairs().find(|(key, _)| key == k).map(|(_, v)| v.into_owned());
    if param("state").as_deref() != Some(expected_state) {
        return None;
    }
    if let Some(e) = param("error") {
        return Some(Err(Error::Auth(format!("{e}: {}", param("error_description").unwrap_or_default()))));
    }
    param("code").filter(|c| !c.is_empty()).map(Ok)
}

/// Holds the access token and refreshes it with the refresh token kept in
/// the [`SecretStore`].
pub struct TokenManager {
    http: reqwest::Client,
    tenant: String,
    client_id: String,
    secrets: Arc<dyn SecretStore>,
    secret_key: String,
    cached: Mutex<Option<(String, Instant)>>,
    /// Tokens redeemed for other scopes, by scope.
    scoped: Mutex<std::collections::HashMap<&'static str, (String, Instant)>>,
}

/// `true` if a token error means the permission was never granted.
pub fn is_consent_error(e: &Error) -> bool {
    matches!(e, Error::Auth(msg) if msg.contains("consent") || msg.contains("AADSTS65001") || msg.contains("invalid_grant") || msg.contains("AADSTS90094"))
}

impl TokenManager {
    pub fn new(http: reqwest::Client, tenant: String, client_id: String, secrets: Arc<dyn SecretStore>, secret_key: String) -> Self {
        Self { http, tenant, client_id, secrets, secret_key, cached: Mutex::new(None), scoped: Mutex::new(Default::default()) }
    }

    /// Access token for OneDrive (`Files.ReadWrite`), redeemed from the same
    /// refresh token. Fails with an explanation if the account was signed in
    /// before Ondura Mail asked for that permission.
    pub async fn files_token(&self) -> Result<String> {
        self.scoped_token(FILES_SCOPE).await.map_err(|e| {
            if is_consent_error(&e) {
                Error::Auth(
                    "Dateien über 150 MB werden über OneDrive geteilt. Dafür braucht Ondura Mail eine zusätzliche Berechtigung – bitte melden Sie das Konto neu an.".into(),
                )
            } else {
                e
            }
        })
    }

    /// Access token for `scope`, redeemed from the same refresh token. Fails
    /// with an `Auth` error (see [`is_consent_error`]) if the permission was
    /// never granted.
    pub async fn scoped_token(&self, scope: &'static str) -> Result<String> {
        let mut cached = self.scoped.lock().await;
        if let Some((token, expires)) = cached.get(scope)
            && *expires > Instant::now() + Duration::from_secs(60)
        {
            return Ok(token.clone());
        }
        let refresh = self.secrets.get(&self.secret_key)?.ok_or_else(|| Error::Auth("not signed in".into()))?;
        let token = token_request(
            &self.http,
            &self.tenant,
            &[("client_id", self.client_id.as_str()), ("grant_type", "refresh_token"), ("refresh_token", refresh.as_str()), ("scope", scope)],
        )
        .await?;
        if let Some(rt) = &token.refresh_token {
            self.secrets.set(&self.secret_key, rt)?;
        }
        cached.insert(scope, (token.access_token.clone(), Instant::now() + Duration::from_secs(token.expires_in)));
        Ok(token.access_token)
    }

    /// Seed the manager with a fresh sign-in result.
    pub async fn store(&self, token: &TokenResponse) -> Result<()> {
        if let Some(rt) = &token.refresh_token {
            self.secrets.set(&self.secret_key, rt)?;
        }
        *self.cached.lock().await = Some((token.access_token.clone(), Instant::now() + Duration::from_secs(token.expires_in)));
        Ok(())
    }

    /// A valid access token, refreshed if it expires within a minute.
    pub async fn access_token(&self) -> Result<String> {
        let mut cached = self.cached.lock().await;
        if let Some((token, expires)) = cached.as_ref()
            && *expires > Instant::now() + Duration::from_secs(60)
        {
            return Ok(token.clone());
        }
        let refresh = self
            .secrets
            .get(&self.secret_key)?
            .ok_or_else(|| Error::Auth("not signed in".into()))?;
        let token = token_request(
            &self.http,
            &self.tenant,
            &[
                ("client_id", self.client_id.as_str()),
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh.as_str()),
                ("scope", SCOPES),
            ],
        )
        .await?;
        if let Some(rt) = &token.refresh_token {
            self.secrets.set(&self.secret_key, rt)?;
        }
        *cached = Some((token.access_token.clone(), Instant::now() + Duration::from_secs(token.expires_in)));
        Ok(token.access_token)
    }

    /// Force a refresh on the next call (after a 401).
    pub async fn invalidate(&self) {
        *self.cached.lock().await = None;
        self.scoped.lock().await.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_answer_to_this_sign_in_counts() {
        let get = |target: &str| sign_in_answer(&format!("GET {target} HTTP/1.1"), "st4te");
        assert_eq!(get("/?code=abc&state=st4te").unwrap().unwrap(), "abc");
        assert_eq!(get("/?error=access_denied&error_description=No&state=st4te").unwrap().unwrap_err().to_string(), Error::Auth("access_denied: No".into()).to_string());
        // From other pages: neither a code nor the end of the sign-in.
        for other in ["/?code=abc&state=other", "/?code=abc", "/?error=server_error&error_description=Call%20us", "/favicon.ico", "/?state=st4te", "/?code=&state=st4te", "@evil.example/?code=a", "//["] {
            assert!(get(other).is_none(), "{other}");
        }
        assert!(sign_in_answer("POST /?code=abc&state=st4te HTTP/1.1", "st4te").is_none());
        assert!(sign_in_answer("", "st4te").is_none());
    }

    #[tokio::test]
    async fn silent_and_foreign_connections_do_not_hold_up_the_sign_in() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let waiting = tokio::spawn(async move { wait_for_code(&listener, "st4te").await });
        // A browser opens connections ahead and says nothing on them.
        let _silent = tokio::net::TcpStream::connect(addr).await.unwrap();
        let ask = |request: &'static str| async move {
            let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
            s.write_all(request.as_bytes()).await.unwrap();
            let mut answer = String::new();
            s.read_to_string(&mut answer).await.unwrap();
            answer
        };
        assert!(ask("GET /?error=x&error_description=Your%20account%20is%20locked HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 404"));
        assert!(ask("GET /favicon.ico HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 404"));
        // The request may arrive in pieces.
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        s.write_all(b"GET /?code=abc").await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        s.write_all(b"&state=st4te HTTP/1.1\r\nHost: localhost\r\n\r\n").await.unwrap();
        let mut answer = String::new();
        s.read_to_string(&mut answer).await.unwrap();
        assert!(answer.starts_with("HTTP/1.1 200") && answer.contains("Anmeldung abgeschlossen"));
        assert_eq!(tokio::time::timeout(Duration::from_secs(5), waiting).await.unwrap().unwrap().unwrap(), "abc");
    }
}
