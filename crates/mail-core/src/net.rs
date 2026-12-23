//! Shared networking helpers: one rustls configuration for every adapter,
//! plus user-approved certificates for servers with self-signed or
//! privately issued certificates.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use crate::{Error, Result};

/// Which installation of Ondura this is, as Ondura servers are told (the
/// Admin Center lists the clients using a server, with version and account).
#[derive(Debug, Clone, Default)]
pub struct ClientDevice {
    /// Random id of the installation, the same for all its apps.
    pub id: String,
    /// The computer's name.
    pub name: String,
}

static DEVICE: OnceLock<ClientDevice> = OnceLock::new();

/// Set once at start-up.
pub fn set_client_device(device: ClientDevice) {
    let _ = DEVICE.set(device);
}

/// Percent-encodes everything but visible ASCII, so any computer name fits
/// in a header.
fn header_text(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_graphic() && b != b'%' || b == b' ' { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The headers that tell an Ondura server which installation a request
/// comes from: `X-Ondura-Device`, `X-Ondura-Device-Name`, `X-Ondura-Platform`.
/// Empty before [`set_client_device`].
pub fn client_device_headers() -> Vec<(&'static str, String)> {
    let Some(d) = DEVICE.get().filter(|d| !d.id.is_empty()) else { return Vec::new() };
    vec![
        ("X-Ondura-Device", header_text(&d.id)),
        ("X-Ondura-Device-Name", header_text(&d.name)),
        ("X-Ondura-Platform", format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)),
    ]
}

fn trusted() -> &'static RwLock<HashSet<String>> {
    static TRUSTED: OnceLock<RwLock<HashSet<String>>> = OnceLock::new();
    TRUSTED.get_or_init(Default::default)
}

/// SHA-256 fingerprint as upper-case hex pairs separated by colons.
pub fn fingerprint(der: &[u8]) -> String {
    Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
}

/// How a trusted certificate is kept: `host|FINGERPRINT`. Trust is for the
/// server that showed the certificate, not for the certificate anywhere:
/// whoever holds the key of a self-signed certificate someone once accepted
/// for a home server could otherwise stand in for every other server too.
pub fn trust_key(host: &str, fp: &str) -> String {
    format!("{}|{}", host.trim().trim_end_matches('.').to_ascii_lowercase(), fp.trim().to_uppercase())
}

/// The host of a server name or URL (`mail.example.com:993`,
/// `https://mail.example.com/EWS/Exchange.asmx`), as [`trust_key`] wants it.
pub fn host_of(server: &str) -> Option<String> {
    let s = server.trim();
    let s = s.split_once("://").map(|(_, rest)| rest).unwrap_or(s);
    let s = s.split(['/', '?', '#']).next().unwrap_or(s);
    let s = s.rsplit_once('@').map(|(_, host)| host).unwrap_or(s);
    let host = match s.strip_prefix('[') {
        // [2001:db8::1]:993
        Some(v6) => v6.split(']').next().unwrap_or(v6),
        None => match s.rsplit_once(':') {
            Some((h, port)) if !h.contains(':') && port.chars().all(|c| c.is_ascii_digit()) => h,
            _ => s,
        },
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    (!host.is_empty()).then_some(host)
}

/// Replace the set of certificates the user explicitly trusts
/// ([`trust_key`] entries; anything else is ignored).
pub fn set_trusted_certificates<I: IntoIterator<Item = String>>(entries: I) {
    *trusted().write().unwrap() = entries.into_iter().filter_map(|e| e.split_once('|').map(|(host, fp)| trust_key(host, fp))).collect();
}

pub fn has_trusted_certificates() -> bool {
    !trusted().read().unwrap().is_empty()
}

/// Whether the user trusts this certificate for this server.
pub fn is_trusted_for(host: &str, fp: &str) -> bool {
    trusted().read().unwrap().contains(&trust_key(host, fp))
}

/// Web PKI verification with the Mozilla roots; a certificate the user has
/// approved for this server is accepted even if the chain or host name does
/// not verify.
#[derive(Debug)]
struct PinningVerifier {
    inner: Arc<WebPkiServerVerifier>,
}

impl ServerCertVerifier for PinningVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        match self.inner.verify_server_cert(end_entity, intermediates, server_name, ocsp, now) {
            Ok(v) => Ok(v),
            Err(e) if is_trusted_for(&server_name.to_str(), &fingerprint(end_entity)) => {
                tracing::debug!("accepting user-trusted certificate despite: {e}");
                Ok(ServerCertVerified::assertion())
            }
            Err(e) => Err(e),
        }
    }

    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(m, c, d)
    }

    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(m, c, d)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

/// The address to sign in at. The password goes along with every request,
/// so `http://` counts only on this computer and in the own network;
/// everywhere else it means `https://`.
pub fn sign_in_url(url: &str) -> String {
    let url = url.trim();
    if let Ok(mut u) = reqwest::Url::parse(url)
        && u.scheme() == "http"
        && !in_own_network(&u)
        && u.set_scheme("https").is_ok()
    {
        return u.to_string();
    }
    url.to_string()
}

/// An address or name that only exists in the own network (or in the
/// encrypted one of a VPN: 100.64.0.0/10 and `ts.net`).
fn in_own_network(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches([']', '.']).to_ascii_lowercase();
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || (ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
        Err(_) => {
            let last = host.rsplit('.').next().unwrap_or_default();
            !host.contains('.') || matches!(last, "local" | "localhost" | "lan" | "home" | "internal" | "intranet" | "corp") || host.ends_with(".home.arpa") || host.ends_with(".ts.net")
        }
    }
}

/// The body of an answer, `None` if it is longer than `max` bytes.
pub async fn read_up_to(mut resp: reqwest::Response, max: usize) -> Result<Option<Vec<u8>>> {
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(part) = resp.chunk().await.map_err(Error::network)? {
        if bytes.len() + part.len() > max {
            return Ok(None);
        }
        bytes.extend_from_slice(&part);
    }
    Ok(Some(bytes))
}

/// Redirects for every web request: followed like a browser does, but never
/// from an encrypted address to an unencrypted one, where anybody on the way
/// could read the request or write the answer.
pub fn redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|next| {
        if !stays_encrypted(next.previous(), next.url()) {
            next.error("redirected to an address without encryption")
        } else if next.previous().len() > 10 {
            next.error("too many redirects")
        } else {
            next.follow()
        }
    })
}

fn stays_encrypted(previous: &[reqwest::Url], next: &reqwest::Url) -> bool {
    next.scheme() == "https" || !previous.iter().any(|u| u.scheme() == "https")
}

/// A rustls client configuration using the `ring` provider and the Mozilla
/// root store (`webpki-roots`), so behaviour is identical on Windows and Linux.
pub fn tls_client_config() -> Arc<ClientConfig> {
    let roots = Arc::new(rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()));
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let inner = WebPkiServerVerifier::builder_with_provider(roots, Arc::clone(&provider)).build().expect("web pki verifier");
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(PinningVerifier { inner }))
        .with_no_client_auth();
    Arc::new(config)
}

/// How to reach the TLS layer of a server for [`probe_certificate`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeMode {
    /// TLS from the first byte (IMAPS 993, SMTPS 465, HTTPS).
    Direct,
    ImapStartTls,
    SmtpStartTls,
}

/// The certificate a server presented.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateInfo {
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    /// `None` if the certificate verifies against the public roots.
    pub problem: Option<String>,
    pub trusted: bool,
}

/// Records the certificate and the verdict of the normal verifier, then
/// lets the handshake continue so the certificate can be shown to the user.
#[derive(Debug)]
struct CaptureVerifier {
    inner: Arc<WebPkiServerVerifier>,
    seen: Mutex<Option<(String, Option<String>)>>,
}

impl ServerCertVerifier for CaptureVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        let problem = self.inner.verify_server_cert(end_entity, intermediates, server_name, ocsp, now).err().map(|e| e.to_string());
        *self.seen.lock().unwrap() = Some((fingerprint(end_entity), problem));
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(m, c, d)
    }

    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(m, c, d)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

async fn read_reply(r: &mut BufReader<TcpStream>, smtp: bool) -> Result<String> {
    let mut all = String::new();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await.map_err(Error::network)? == 0 {
            return Err(Error::Network("Verbindung vom Server geschlossen".into()));
        }
        all.push_str(&line);
        // SMTP multi-line replies use "250-"; the last line has a space.
        if !smtp || line.as_bytes().get(3) != Some(&b'-') {
            return Ok(all);
        }
    }
}

/// Connect to a server and report the certificate it presents, including
/// why it would be rejected.
pub async fn probe_certificate(host: &str, port: u16, mode: ProbeMode) -> Result<CertificateInfo> {
    let run = async {
        let tcp = TcpStream::connect((host, port)).await.map_err(Error::network)?;
        let tcp = match mode {
            ProbeMode::Direct => tcp,
            ProbeMode::ImapStartTls => {
                let mut r = BufReader::new(tcp);
                read_reply(&mut r, false).await?;
                r.get_mut().write_all(b"a1 STARTTLS\r\n").await.map_err(Error::network)?;
                let reply = read_reply(&mut r, false).await?;
                if !reply.starts_with("a1 OK") {
                    return Err(Error::Protocol(format!("STARTTLS abgelehnt: {}", reply.trim())));
                }
                r.into_inner()
            }
            ProbeMode::SmtpStartTls => {
                let mut r = BufReader::new(tcp);
                read_reply(&mut r, true).await?;
                r.get_mut().write_all(b"EHLO ondura.local\r\n").await.map_err(Error::network)?;
                read_reply(&mut r, true).await?;
                r.get_mut().write_all(b"STARTTLS\r\n").await.map_err(Error::network)?;
                let reply = read_reply(&mut r, true).await?;
                if !reply.starts_with("220") {
                    return Err(Error::Protocol(format!("STARTTLS abgelehnt: {}", reply.trim())));
                }
                r.into_inner()
            }
        };
        let roots = Arc::new(rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()));
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let inner = WebPkiServerVerifier::builder_with_provider(roots, Arc::clone(&provider)).build().map_err(|e| Error::Other(e.to_string()))?;
        let capture = Arc::new(CaptureVerifier { inner, seen: Mutex::new(None) });
        let config = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| Error::Other(e.to_string()))?
            .dangerous()
            .with_custom_certificate_verifier(capture.clone())
            .with_no_client_auth();
        let name = ServerName::try_from(host.to_string()).map_err(|e| Error::Other(ondura_i18n::tr!("Ungültiger Servername: {0}", e)))?;
        let _ = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp).await;
        let (fp, problem) = capture.seen.lock().unwrap().clone().ok_or_else(|| Error::Network(ondura_i18n::tr!("Der Server hat kein Zertifikat gesendet")))?;
        Ok(CertificateInfo { host: host.to_string(), port, trusted: is_trusted_for(host, &fp), fingerprint: fp, problem })
    };
    tokio::time::timeout(Duration::from_secs(15), run).await.map_err(|_| Error::Network(ondura_i18n::tr!("Zeitüberschreitung beim Abrufen des Zertifikats")))?
}

/// `true` if an error message looks like a rejected server certificate.
pub fn is_certificate_error(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("certificate") || m.contains("unknownissuer") || m.contains("zertifikat")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirects_do_not_leave_encryption() {
        let url = |u: &str| reqwest::Url::parse(u).unwrap();
        let ok = |previous: &[&str], next: &str| stays_encrypted(&previous.iter().map(|u| url(u)).collect::<Vec<_>>(), &url(next));
        assert!(ok(&["https://a.example/"], "https://b.example/"));
        assert!(ok(&["http://a.example/"], "https://a.example/"));
        assert!(ok(&["http://192.168.1.2/"], "http://192.168.1.2/dav/"));
        assert!(!ok(&["https://a.example/"], "http://a.example/"));
        assert!(!ok(&["http://a.example/", "https://a.example/"], "http://a.example/x"));
    }

    #[test]
    fn passwords_go_out_encrypted() {
        for (typed, used) in [
            ("http://cloud.example.com/remote.php/dav", "https://cloud.example.com/remote.php/dav"),
            (" http://cloud.example.com:80/ ", "https://cloud.example.com/"),
            ("HTTP://mail.example.com:8080/EWS/Exchange.asmx", "https://mail.example.com:8080/EWS/Exchange.asmx"),
            ("http://lan.example.com/", "https://lan.example.com/"),
            ("http://100.128.0.1/", "https://100.128.0.1/"),
            ("http://[2001:db8::1]:5232/", "https://[2001:db8::1]:5232/"),
        ] {
            assert_eq!(sign_in_url(typed), used);
        }
        for own in [
            "https://cloud.example.com/dav",
            "http://192.168.1.2/dav",
            "http://10.0.0.5:5232/",
            "http://127.0.0.1:8080",
            "http://[::1]:8080/",
            "http://[fe80::1]/",
            "http://nas:5232",
            "http://cloud.fritz.box.lan/",
            "http://radicale.local./",
            "http://100.101.102.103:5232/",
            "http://nas.tail1234.ts.net/",
            "not an address",
        ] {
            assert_eq!(sign_in_url(own), own);
        }
    }

    #[test]
    fn computer_names_fit_in_a_header() {
        assert_eq!(header_text("NIKLAS-PC"), "NIKLAS-PC");
        assert_eq!(header_text("Niklas’ MacBook 100%"), "Niklas%E2%80%99 MacBook 100%25");
    }
}
