//! Recognising an Ondura Server.
//!
//! Ondura Server (Ondura-Suite/Ondura-Server) speaks EWS, so an account for
//! it is an EWS account; mail goes over the server's native client API where
//! it has one (`ondura-mail-ondura`). The server identifies itself: every HTTP response
//! carries `X-Ondura-Server: Ondura-Server/<version>`, and
//! `GET /.well-known/ondura-server` returns, without signing in,
//!
//! ```json
//! { "identifier": "ondura-server", "version": "0.1.0", "hostname": "mail.example.com",
//!   "endpoints": { "ews": "https://mail.example.com/EWS/Exchange.asmx", "webmail": "…" } }
//! ```
//!
//! The automatic setup looks for it next to the e-mail domain, the manual
//! setup asks for its name, and an EWS account added for an Ondura Server is
//! marked as one (`EwsConfig::product`).

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// What an Ondura Server says about itself.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OnduraServer {
    pub version: String,
    pub hostname: String,
    pub ews_url: String,
    pub webmail_url: Option<String>,
}

#[derive(Deserialize)]
struct Identity {
    identifier: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    hostname: String,
    #[serde(default)]
    endpoints: Endpoints,
}

#[derive(Deserialize, Default)]
struct Endpoints {
    ews: Option<String>,
    webmail: Option<String>,
}

const HEADER: &str = "x-ondura-server";

/// HTTP client with the certificates the user trusts (a self-hosted server
/// often has its own certificate) and a short timeout: detection must not
/// hold up the setup.
fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .tls_backend_preconfigured((*ondura_mail_core::net::tls_client_config()).clone())
        .timeout(Duration::from_secs(5))
        .user_agent(concat!("Ondura/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("reqwest client")
}

/// `https://host[:port]` for a server name or any URL on the server.
pub fn origin(server: &str) -> Option<String> {
    let s = server.trim().trim_end_matches('/');
    if s.is_empty() || s.contains(char::is_whitespace) {
        return None;
    }
    let with_scheme = if s.contains("://") { s.to_string() } else { format!("https://{s}") };
    let url = reqwest::Url::parse(&with_scheme).ok()?;
    let host = url.host_str()?;
    Some(match url.port() {
        Some(p) => format!("{}://{host}:{p}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    })
}

/// The address to sign in at. The password goes along with every request,
/// so `http://` counts only on this computer and in the own network;
/// everywhere else it means `https://`.
pub fn sign_in_origin(server: &str) -> Option<String> {
    let origin = origin(server)?;
    match origin.split_once("://") {
        Some(("http", host)) if in_own_network(host) => Some(origin),
        Some((_, host)) => Some(format!("https://{host}")),
        None => None,
    }
}

/// An address or name (`host[:port]`) that only exists in the own network.
fn in_own_network(host: &str) -> bool {
    match reqwest::Url::parse(&format!("http://{host}")).ok().and_then(|u| u.host().map(|h| h.to_owned())) {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
        Some(url::Host::Domain(name)) => {
            let last = name.trim_end_matches('.').rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
            !name.trim_end_matches('.').contains('.') || matches!(last.as_str(), "local" | "localhost" | "lan" | "home" | "internal" | "intranet" | "corp") || name.ends_with(".home.arpa")
        }
        None => false,
    }
}

/// Parses the discovery document; `None` if it is not an Ondura Server's.
fn parse_identity(body: &str, origin: &str) -> Option<OnduraServer> {
    let id: Identity = serde_json::from_str(body).ok()?;
    if id.identifier != ondura_mail_core::ONDURA_SERVER {
        return None;
    }
    let hostname = if id.hostname.is_empty() { origin.split("://").nth(1).unwrap_or(origin).to_string() } else { id.hostname };
    Some(OnduraServer {
        ews_url: id.endpoints.ews.unwrap_or_else(|| format!("{origin}/EWS/Exchange.asmx")),
        webmail_url: id.endpoints.webmail,
        version: id.version,
        hostname,
    })
}

/// The Ondura Server at `server` (a name like `mail.example.com` or a URL).
pub async fn identify(server: &str) -> Option<OnduraServer> {
    let origin = origin(server)?;
    let http = client();
    let resp = http.get(format!("{origin}/.well-known/ondura-server")).send().await.ok()?;
    let header = resp.headers().get(HEADER).and_then(|v| v.to_str().ok()).map(str::to_string);
    if resp.status().is_success()
        && let Ok(body) = resp.text().await
        && let Some(found) = parse_identity(&body, &origin)
    {
        return Some(found);
    }
    // An older server or a proxy in front of the document: the header alone.
    let version = header?.strip_prefix("Ondura-Server/").map(str::to_string).unwrap_or_default();
    Some(OnduraServer {
        version,
        hostname: origin.split("://").nth(1).unwrap_or(&origin).to_string(),
        ews_url: format!("{origin}/EWS/Exchange.asmx"),
        webmail_url: None,
    })
}

/// The Ondura Server of a mail domain, found the ways mail programs find
/// their server:
///
/// 1. the usual names: `domain`, `mail.`, `autodiscover.`;
/// 2. the MX host (`mx`, looked up when not given);
/// 3. the SRV record `_autodiscover._tcp.<domain>`;
/// 4. the redirect of `http://autodiscover.<domain>/` to the server's own
///    name – for an `autodiscover` record whose name the server's
///    certificate doesn't cover.
///
/// Each candidate must identify itself as an Ondura Server over HTTPS with
/// a valid certificate (see [`identify`]). All are asked at once, the names
/// from DNS as soon as they are known, and the first one that answers wins:
/// every candidate leads to the same server, whose document names its own
/// endpoints. Waiting for all of them made the sign-in as slow as the
/// slowest name (one that drops connections costs the full timeout).
pub async fn find_for_domain(domain: &str, mx: Option<&str>) -> Option<OnduraServer> {
    use futures::stream::{FuturesUnordered, StreamExt};
    use std::future::Future;
    use std::pin::Pin;
    type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

    let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    let dns = crate::update::client(Some(Duration::from_secs(5)));
    let probe = |name: String| -> Boxed<'static, Option<OnduraServer>> { Box::pin(async move { identify(&name).await }) };
    let mut tried: Vec<String> = vec![domain.clone(), format!("mail.{domain}"), format!("autodiscover.{domain}")];
    let mut probes: FuturesUnordered<Boxed<'static, Option<OnduraServer>>> = tried.iter().cloned().map(probe).collect();
    let mut lookups: FuturesUnordered<Boxed<'_, Option<String>>> = FuturesUnordered::new();
    lookups.push(Box::pin(async {
        match mx {
            Some(m) => Some(m.trim_end_matches('.').to_ascii_lowercase()),
            None => crate::autoconfig::mx_host(&dns, &domain).await,
        }
    }));
    lookups.push(Box::pin(srv_host(&dns, &domain)));
    lookups.push(Box::pin(redirect_host(&domain)));
    loop {
        tokio::select! {
            Some(found) = probes.next() => {
                if found.is_some() {
                    return found;
                }
            }
            Some(name) = lookups.next() => {
                if let Some(name) = name
                    && !tried.contains(&name)
                {
                    tried.push(name.clone());
                    probes.push(probe(name));
                }
            }
            else => return None,
        }
    }
}

/// `host[:port]` of `_autodiscover._tcp.<domain>` (the record Outlook uses too).
async fn srv_host(http: &reqwest::Client, domain: &str) -> Option<String> {
    let mut records: Vec<(u32, String)> = crate::autoconfig::dns(http, &format!("_autodiscover._tcp.{domain}"), "SRV")
        .await
        .into_iter()
        .filter_map(|r| {
            let parts: Vec<&str> = r.split_whitespace().collect();
            let [prio, _weight, port, target] = parts[..] else { return None };
            let target = target.trim_end_matches('.').to_ascii_lowercase();
            let port: u16 = port.parse().ok()?;
            (!target.is_empty()).then(|| (prio.parse().unwrap_or(u32::MAX), if port == 443 { target } else { format!("{target}:{port}") }))
        })
        .collect();
    records.sort();
    records.into_iter().next().map(|(_, h)| h)
}

/// The host `http://autodiscover.<domain>/` redirects to, if it is an
/// `https` address within the mail domain. The plain-HTTP answer is not
/// protected, so only names of the domain itself are believed.
async fn redirect_host(domain: &str) -> Option<String> {
    // Our TLS configuration, as everywhere: without it reqwest has no crypto
    // provider and panics, which ended the sign-in task without an answer.
    let http = reqwest::Client::builder().tls_backend_preconfigured((*ondura_mail_core::net::tls_client_config()).clone()).redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(5)).user_agent(concat!("Ondura/", env!("CARGO_PKG_VERSION"))).build().ok()?;
    let resp = http.get(format!("http://autodiscover.{domain}/.well-known/ondura-server")).send().await.ok()?;
    if !resp.status().is_redirection() {
        return None;
    }
    let location = resp.headers().get(reqwest::header::LOCATION)?.to_str().ok()?;
    redirect_target(location, domain)
}

/// `host[:port]` of a redirect target, if it is `https` and within `domain`.
fn redirect_target(location: &str, domain: &str) -> Option<String> {
    let url = reqwest::Url::parse(location).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    if host != domain && !host.ends_with(&format!(".{domain}")) {
        return None;
    }
    Some(match url.port() {
        Some(p) => format!("{host}:{p}"),
        None => host,
    })
}

/// Manual setup: the Ondura Server at the name the user entered.
#[tauri::command]
pub async fn detect_ondura_server(server: String) -> Result<OnduraServer, String> {
    if origin(&server).is_none() {
        return Err(ondura_i18n::tr!("Bitte den Namen des Servers eingeben, z. B. mail.example.com."));
    }
    identify(&server).await.ok_or_else(|| ondura_i18n::tr!("Unter {0} wurde kein Ondura Server gefunden.", server.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirect_targets() {
        assert_eq!(redirect_target("https://ondura.minegaming.de/.well-known/ondura-server", "minegaming.de").as_deref(), Some("ondura.minegaming.de"));
        assert_eq!(redirect_target("https://minegaming.de:8443/x", "minegaming.de").as_deref(), Some("minegaming.de:8443"));
        // Plain http, or a name outside the mail domain, is not believed.
        assert_eq!(redirect_target("http://ondura.minegaming.de/", "minegaming.de"), None);
        assert_eq!(redirect_target("https://evil.example/", "minegaming.de"), None);
        assert_eq!(redirect_target("https://notminegaming.de/", "minegaming.de"), None);
    }

    #[test]
    fn origins() {
        assert_eq!(origin("mail.example.com").as_deref(), Some("https://mail.example.com"));
        assert_eq!(origin(" https://mail.example.com/EWS/Exchange.asmx ").as_deref(), Some("https://mail.example.com"));
        assert_eq!(origin("http://10.0.0.5:8080/").as_deref(), Some("http://10.0.0.5:8080"));
        assert_eq!(origin(""), None);
        assert_eq!(origin("mail example"), None);
    }

    #[test]
    fn passwords_go_out_encrypted() {
        let to = |s: &str| sign_in_origin(s).unwrap();
        assert_eq!(to("mail.example.com"), "https://mail.example.com");
        assert_eq!(to("http://mail.example.com"), "https://mail.example.com");
        assert_eq!(to("HTTP://mail.example.com:8443/EWS"), "https://mail.example.com:8443");
        assert_eq!(to("http://8.8.8.8"), "https://8.8.8.8");
        assert_eq!(to("ftp://mail.example.com"), "https://mail.example.com");
        assert_eq!(to("http://lan.example.com"), "https://lan.example.com");
        for own in ["http://10.0.0.5:8080", "http://127.0.0.1:8090", "http://[::1]:8080", "http://[fd00::1]", "http://nas", "http://ondura.fritz.lan:8080", "http://localhost:8080", "http://mail.home.arpa"] {
            assert_eq!(to(own), own);
        }
    }

    #[test]
    fn reads_the_discovery_document() {
        let body = r#"{"product":"Ondura Server","vendor":"Ondura","identifier":"ondura-server","version":"0.1.0","hostname":"mail.example.com",
            "protocols":["EWS"],"endpoints":{"ews":"https://mail.example.com/EWS/Exchange.asmx","activesync":"x","autodiscover":"y","webmail":null}}"#;
        let s = parse_identity(body, "https://example.com").unwrap();
        assert_eq!(s.version, "0.1.0");
        assert_eq!(s.hostname, "mail.example.com");
        assert_eq!(s.ews_url, "https://mail.example.com/EWS/Exchange.asmx");
        assert_eq!(s.webmail_url, None);
        assert!(parse_identity(r#"{"identifier":"something-else"}"#, "https://x").is_none());
        assert!(parse_identity("<html></html>", "https://x").is_none());
        let minimal = parse_identity(r#"{"identifier":"ondura-server"}"#, "https://mail.example.org").unwrap();
        assert_eq!(minimal.ews_url, "https://mail.example.org/EWS/Exchange.asmx");
        assert_eq!(minimal.hostname, "mail.example.org");
    }
}

#[cfg(test)]
mod no_panic {
    /// The plain-HTTP probe builds a client of its own: it must not panic
    /// (it did without a crypto provider, and the sign-in hung).
    #[tokio::test]
    async fn redirect_probe_builds_its_client() {
        assert_eq!(super::redirect_host("example.invalid").await, None);
    }
}
