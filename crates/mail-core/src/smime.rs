//! S/MIME keyring of the running app and the hooks used by message parsing
//! and the adapters' send paths.
//!
//! The keyring holds the user's own identities (private key + certificate,
//! imported from PKCS#12) and certificates of other people, learned from
//! signed messages they sent. It is process-wide like the trusted TLS
//! certificates in [`crate::net`], because parsing happens deep inside the
//! adapters.
//!
//! Anybody can sign a message with a certificate that names somebody else.
//! So a certificate is only learned for addresses it is proven for: all it
//! names if a known authority issued it, otherwise the one the user trusts
//! it for. Mail encrypted for that address could else be read by whoever
//! sent the certificate.

use std::sync::{LazyLock, RwLock};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::{DateTime, Utc};
use ondura_smime::{Purpose, Trust, cert::chain_trust};
use serde::{Deserialize, Serialize};

pub use ondura_smime::{CertInfo, Certificate, Identity, SecurityInfo, SignatureInfo};

use crate::error::{Error, Result};
use crate::model::OutgoingMessage;
use crate::store::Store;

/// Setting: what the user trusts, a JSON list of `fingerprint|address`. A
/// bare fingerprint (from versions up to 1.1.106) covers the certificate
/// with all its addresses.
const TRUSTED_KEY: &str = "smime.trusted";
/// Setting: certificates of other people ([`StoredCertificate`]).
const KNOWN_KEY: &str = "smime.verifiedCertificates";
/// Setting of versions up to 1.1.106: certificates of every valid signature,
/// also self-made ones.
const UNPROVEN_KEY: &str = "smime.knownCertificates";

#[derive(Serialize, Deserialize)]
struct StoredCertificate {
    /// Base64 DER.
    certificate: String,
    /// The addresses it is proven for.
    emails: Vec<String>,
}

/// Certificates of other people, each with the addresses it is proven for.
#[derive(Default)]
struct Known(Vec<(Certificate, Vec<String>)>);

impl Known {
    /// Returns `true` if there was something new.
    fn add(&mut self, cert: &Certificate, emails: &[String]) -> bool {
        let emails: Vec<String> = emails.iter().filter(|e| cert.has_email(e)).map(|e| e.to_lowercase()).collect();
        if emails.is_empty() {
            return false;
        }
        let at = self.0.iter().position(|(c, _)| c.der == cert.der).unwrap_or_else(|| {
            self.0.push((cert.clone(), Vec::new()));
            self.0.len() - 1
        });
        let list = &mut self.0[at].1;
        let before = list.len();
        for e in emails {
            if !list.contains(&e) {
                list.push(e);
            }
        }
        list.len() > before
    }

    fn newest(&self, email: &str, at: DateTime<Utc>) -> Option<&Certificate> {
        newest(self.0.iter().filter(|(_, l)| l.iter().any(|e| e.eq_ignore_ascii_case(email))).map(|(c, _)| c), at)
    }

    fn load(store: &Store, trusted: &[String]) -> Self {
        let mut known = Self::default();
        let list: Vec<StoredCertificate> = stored(store, KNOWN_KEY);
        for s in &list {
            if let Some(cert) = decoded(&s.certificate) {
                known.add(&cert, &s.emails);
            }
        }
        // What earlier versions learned counts only where it can be proven;
        // the others are learned again from the next signed message.
        let unproven: Vec<Certificate> = stored::<Vec<String>>(store, UNPROVEN_KEY).iter().filter_map(|c| decoded(c)).collect();
        if !unproven.is_empty() {
            for cert in &unproven {
                if chain_trust(cert, &unproven, trusted, Purpose::Mail, Utc::now()) == Trust::Trusted {
                    known.add(cert, &cert.emails);
                }
            }
            if known.save(store).is_ok() {
                let _ = store.set_setting(UNPROVEN_KEY, "[]");
            }
        }
        known
    }

    fn save(&self, store: &Store) -> Result<()> {
        let list: Vec<StoredCertificate> = self.0.iter().map(|(c, emails)| StoredCertificate { certificate: B64.encode(&c.der), emails: emails.clone() }).collect();
        store.set_setting(KNOWN_KEY, &serde_json::to_string(&list).map_err(|e| Error::Other(e.to_string()))?)
    }
}

fn newest<'a>(list: impl Iterator<Item = &'a Certificate>, at: DateTime<Utc>) -> Option<&'a Certificate> {
    list.filter(|c| c.valid_at(at)).max_by_key(|c| c.not_after)
}

fn stored<T: Default + serde::de::DeserializeOwned>(store: &Store, key: &str) -> T {
    store.setting(key).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn decoded(base64: &str) -> Option<Certificate> {
    Certificate::from_der(&B64.decode(base64).ok()?).ok()
}

#[derive(Default)]
struct Keyring {
    identities: Vec<Identity>,
    known: Known,
    /// See [`TRUSTED_KEY`].
    trusted: Vec<String>,
}

static KEYRING: LazyLock<RwLock<Keyring>> = LazyLock::new(Default::default);

/// Replace the own identities.
pub fn set_identities(identities: Vec<Identity>) {
    KEYRING.write().unwrap().identities = identities;
}

/// Read the certificates of other people and what the user trusts.
pub fn load(store: &Store) {
    let trusted: Vec<String> = stored(store, TRUSTED_KEY);
    let known = Known::load(store, &trusted);
    let mut k = KEYRING.write().unwrap();
    k.known = known;
    k.trusted = trusted;
}

/// What the user trusts, for checking a chain.
pub fn trusted() -> Vec<String> {
    KEYRING.read().unwrap().trusted.clone()
}

/// Keep the certificate of a signature for the addresses it is proven for,
/// so replies can be encrypted.
pub fn learn(store: &Store, sig: &mut SignatureInfo) {
    let Some(der) = sig.certificate.take() else { return };
    if !sig.valid {
        return;
    }
    let Ok(cert) = Certificate::from_der(&der) else { return };
    let emails = if sig.trusted { &cert.emails } else { &sig.trusted_for };
    let mut k = KEYRING.write().unwrap();
    if k.known.add(&cert, emails)
        && let Err(e) = k.known.save(store)
    {
        tracing::warn!(error = %e, "could not keep a certificate");
    }
}

/// Trust a certificate without a known issuer for one of its addresses.
pub fn trust(store: &Store, cert: &Certificate, email: &str) -> Result<()> {
    if !cert.has_email(email) {
        return Err(Error::NotFound(email.into()));
    }
    let entry = format!("{}|{}", cert.fingerprint(), email.to_lowercase());
    let mut k = KEYRING.write().unwrap();
    if !k.trusted.iter().any(|t| t.eq_ignore_ascii_case(&entry)) {
        k.trusted.push(entry);
        store.set_setting(TRUSTED_KEY, &serde_json::to_string(&k.trusted).map_err(|e| Error::Other(e.to_string()))?)?;
    }
    if k.known.add(cert, &[email.to_string()]) {
        k.known.save(store)?;
    }
    Ok(())
}

/// The known certificates of other people.
pub fn known() -> Vec<Certificate> {
    KEYRING.read().unwrap().known.0.iter().map(|(c, _)| c.clone()).collect()
}

/// Own identity for an address.
pub fn identity_for(email: &str) -> Option<Identity> {
    KEYRING.read().unwrap().identities.iter().find(|i| i.certificate().has_email(email)).cloned()
}

/// Newest valid certificate for an address: an own one, else a known one.
pub fn certificate_for(email: &str) -> Option<Certificate> {
    let k = KEYRING.read().unwrap();
    let now = Utc::now();
    let own = newest(k.identities.iter().filter_map(|i| i.chain.first()).filter(|c| c.has_email(email)), now);
    own.or_else(|| k.known.newest(email, now)).cloned()
}

/// Addresses without a usable certificate.
pub fn missing_certificates(emails: &[String]) -> Vec<String> {
    emails.iter().filter(|e| certificate_for(e).is_none()).cloned().collect()
}

/// Remove the S/MIME layers of a received message (decrypt, check
/// signatures). `None` if the message is not S/MIME.
pub fn unprotect(raw: &[u8]) -> Option<ondura_smime::Unprotected> {
    if !ondura_smime::is_protected(raw) {
        return None;
    }
    let k = KEYRING.read().unwrap();
    let pool: Vec<Certificate> = k.known.0.iter().map(|(c, _)| c.clone()).chain(k.identities.iter().flat_map(|i| i.chain.clone())).collect();
    ondura_smime::unprotect(raw, &k.identities, &pool, &k.trusted)
}

/// An outgoing message as [`protect_outgoing`] made it.
///
/// An encrypted message lists the certificates it can be opened with. A
/// hidden (Bcc) recipient would be on that list for all others to see, so
/// each of them gets a copy of their own (RFC 9787, 9.4.1).
#[derive(Debug)]
pub struct Outgoing {
    /// For To, Cc and `hidden`; the one to keep in "Sent".
    pub raw: Vec<u8>,
    /// Bcc recipients of `raw`. Nothing in it tells about them.
    pub hidden: Vec<String>,
    copies: Option<Copies>,
}

#[derive(Debug)]
struct Copies {
    plain: Vec<u8>,
    signer: Option<Identity>,
    /// Who can open every copy: the named recipients and the sender.
    named: Vec<Certificate>,
    to: Vec<(String, Certificate)>,
}

impl Outgoing {
    /// Everybody `raw` goes to.
    pub fn recipients(&self, m: &OutgoingMessage) -> Vec<String> {
        m.to.iter().chain(&m.cc).map(|a| a.email.clone()).chain(self.hidden.iter().cloned()).collect()
    }

    /// Whether further recipients get [`Self::copies`].
    pub fn has_copies(&self) -> bool {
        self.copies.is_some()
    }

    /// The other Bcc recipients and the copy for each, made one at a time.
    /// They go out before `raw`: when that is sent, everything is.
    pub fn copies(&self) -> impl Iterator<Item = Result<(&str, Vec<u8>)>> {
        self.copies.iter().flat_map(|c| {
            c.to.iter().map(|(address, own)| {
                let mut readers = c.named.clone();
                add_certificate(&mut readers, own.clone());
                Ok((address.as_str(), protect(&c.plain, c.signer.as_ref(), &readers)?))
            })
        })
    }
}

fn add_certificate(list: &mut Vec<Certificate>, cert: Certificate) {
    if !list.iter().any(|c| c.der == cert.der) {
        list.push(cert);
    }
}

fn protect(raw: &[u8], signer: Option<&Identity>, readers: &[Certificate]) -> Result<Vec<u8>> {
    ondura_smime::protect(raw, signer, readers, Utc::now()).map_err(|e| Error::Other(format!("S/MIME: {e}")))
}

/// Sign and/or encrypt an outgoing message as requested by its flags.
/// Encrypted messages are also encrypted for the sender, so the copy in
/// "Sent" stays readable.
pub fn protect_outgoing(raw: Vec<u8>, from_email: &str, m: &OutgoingMessage) -> Result<Outgoing> {
    let mut named: Vec<&str> = Vec::new();
    let mut hidden: Vec<&str> = Vec::new();
    for a in m.to.iter().chain(&m.cc) {
        named.push(&a.email);
    }
    for a in &m.bcc {
        if !named.iter().chain(&hidden).any(|n| n.eq_ignore_ascii_case(&a.email)) {
            hidden.push(&a.email);
        }
    }
    let owned = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<String>>();
    if !m.sign && !m.encrypt {
        return Ok(Outgoing { raw, hidden: owned(&hidden), copies: None });
    }
    let signer = if m.sign {
        Some(identity_for(from_email).ok_or_else(|| Error::Other(ondura_i18n::tr!("Für {0} ist kein S/MIME-Zertifikat eingerichtet", from_email)))?)
    } else {
        None
    };
    if !m.encrypt {
        return Ok(Outgoing { raw: protect(&raw, signer.as_ref(), &[])?, hidden: owned(&hidden), copies: None });
    }
    let missing: Vec<String> = missing_certificates(&owned(&[&named[..], &hidden[..], &[from_email]].concat()));
    let cannot = |missing: &[String]| {
        Error::Other(ondura_i18n::tr!("Verschlüsseln nicht möglich – kein Zertifikat für: {0}. Öffnen Sie eine signierte Nachricht der Person; ist der Aussteller unbekannt, wählen Sie dort „Vertrauen“.", missing.join(", ")))
    };
    if !missing.is_empty() {
        return Err(cannot(&missing));
    }
    let certificate = |a: &str| certificate_for(a).ok_or_else(|| cannot(&[a.to_string()]));
    let mut readers = Vec::new();
    for a in named.iter().copied().chain([from_email]) {
        add_certificate(&mut readers, certificate(a)?);
    }
    // Only hidden recipients: the message itself is the first one's copy.
    let first = if named.is_empty() && !hidden.is_empty() { vec![hidden.remove(0)] } else { Vec::new() };
    let mut own = readers.clone();
    for a in &first {
        add_certificate(&mut own, certificate(a)?);
    }
    let sealed = protect(&raw, signer.as_ref(), &own)?;
    let to = hidden.iter().map(|a| Ok((a.to_string(), certificate(a)?))).collect::<Result<Vec<_>>>()?;
    let copies = (!to.is_empty()).then_some(Copies { plain: raw, signer, named: readers, to });
    Ok(Outgoing { raw: sealed, hidden: owned(&first), copies })
}

/// A draft of a message to be encrypted, encrypted for its author: it is kept
/// on the mail server (RFC 9787, 9.5). Never signed. Without a certificate of
/// their own nobody can send encrypted mail, then it stays as it is.
pub fn protect_draft(raw: Vec<u8>, from_email: &str, m: &OutgoingMessage) -> Result<Vec<u8>> {
    match certificate_for(from_email) {
        Some(own) if m.encrypt => protect(&raw, None, &[own]),
        _ => Ok(raw),
    }
}

/// `raw` for services that take the recipients from the header: with a `Bcc`
/// line (which they don't pass on), and only for these if not `named`.
pub fn readdressed(raw: &[u8], named: bool, bcc: &[&str]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + 8 + bcc.iter().map(|a| a.len() + 4).sum::<usize>());
    let mut rest = raw;
    let mut drop = false;
    while let Some(end) = rest.iter().position(|b| *b == b'\n') {
        let line = &rest[..=end];
        if line == b"\r\n" || line == b"\n" {
            break;
        }
        if !line.starts_with(b" ") && !line.starts_with(b"\t") {
            let name = line.split(|b| *b == b':').next().unwrap_or_default().trim_ascii_end();
            drop = !named && (name.eq_ignore_ascii_case(b"to") || name.eq_ignore_ascii_case(b"cc"));
        }
        if !drop {
            out.extend_from_slice(line);
        }
        rest = &rest[end + 1..];
    }
    if !bcc.is_empty() {
        out.extend_from_slice(format!("Bcc: {}\r\n", bcc.join(",\r\n ")).as_bytes());
    }
    out.extend_from_slice(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Address;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../smime/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    /// Nobody can tell from an encrypted message who else got it hidden.
    fn hidden_recipients(me: &Identity) {
        let person = |n: &str| Identity::from_pkcs12(&fixture(&format!("{n}.p12")), "geheim").unwrap();
        let (anna, bert, clara) = (person("anna"), person("bert"), person("clara"));
        let all = [me, &anna, &bert, &clara];
        set_identities(all.map(Clone::clone).to_vec());
        let opened_by = |raw: &[u8]| {
            let ok = |i: &Identity| ondura_smime::unprotect(raw, std::slice::from_ref(i), &[], &[]).unwrap().info.decrypt_error.is_none();
            all.map(ok)
        };
        let mail = |a: &str| Address::new(None, a);
        let from = "niklas@example.com";
        let raw = b"From: niklas@example.com\r\nTo: anna@example.com\r\nSubject: x\r\nContent-Type: text/plain\r\n\r\nx\r\n".to_vec();
        let m = OutgoingMessage {
            to: vec![mail("anna@example.com")],
            // Anna is named, she gets no second copy.
            bcc: vec![mail("Anna@example.com"), mail("bert@example.com"), mail("clara@example.com"), mail("bert@example.com")],
            encrypt: true,
            ..Default::default()
        };
        let out = protect_outgoing(raw.clone(), from, &m).unwrap();
        assert_eq!(out.recipients(&m), ["anna@example.com"]);
        assert_eq!(opened_by(&out.raw), [true, true, false, false]);
        let copies: Vec<_> = out.copies().map(|c| c.unwrap()).map(|(a, raw)| (a, opened_by(&raw))).collect();
        assert_eq!(copies, [("bert@example.com", [true, true, true, false]), ("clara@example.com", [true, true, false, true])]);

        // Only hidden recipients: still one message each.
        let only = OutgoingMessage { to: Vec::new(), ..m.clone() };
        let out = protect_outgoing(raw.clone(), from, &OutgoingMessage { bcc: only.bcc[1..].to_vec(), ..only.clone() }).unwrap();
        assert_eq!(out.recipients(&only), ["bert@example.com"]);
        assert_eq!(opened_by(&out.raw), [true, false, true, false]);
        let copies: Vec<_> = out.copies().map(|c| c.unwrap()).map(|(a, raw)| (a, opened_by(&raw))).collect();
        assert_eq!(copies, [("clara@example.com", [true, false, false, true])]);

        // A signature names nobody: one message for all.
        let signed = OutgoingMessage { encrypt: false, sign: true, ..m.clone() };
        let out = protect_outgoing(raw.clone(), from, &signed).unwrap();
        assert!(!out.has_copies());
        assert_eq!(out.recipients(&signed), ["anna@example.com", "bert@example.com", "clara@example.com"]);

        // A draft lies on the server: only its author can read it.
        let draft = protect_draft(raw.clone(), from, &m).unwrap();
        assert_eq!(opened_by(&draft), [true, false, false, false]);
        assert_eq!(protect_draft(raw.clone(), from, &signed).unwrap(), raw);
        assert_eq!(protect_draft(raw.clone(), "nobody@example.com", &m).unwrap(), raw);
    }

    #[test]
    fn recipients_go_into_the_header() {
        let raw = b"From: a@x\r\nTo: b@x,\r\n c@x\r\ntopic: t\r\ncc: d@x\r\nSubject: s\r\n\r\nTo: e@x\r\n";
        let text = |named, bcc: &[&str]| String::from_utf8(readdressed(raw, named, bcc)).unwrap();
        assert_eq!(text(true, &[]).as_bytes(), raw);
        assert_eq!(text(false, &["f@x"]), "From: a@x\r\ntopic: t\r\nSubject: s\r\nBcc: f@x\r\n\r\nTo: e@x\r\n");
        assert_eq!(text(true, &["f@x", "g@x"]), "From: a@x\r\nTo: b@x,\r\n c@x\r\ntopic: t\r\ncc: d@x\r\nSubject: s\r\nBcc: f@x,\r\n g@x\r\n\r\nTo: e@x\r\n");
    }

    /// The keyring is global; everything runs in one test to avoid races.
    #[test]
    fn opens_and_protects_messages() {
        let id = Identity::from_pkcs12(&fixture("user-aes.p12"), "geheim").unwrap();
        set_identities(vec![id.clone()]);

        let body = crate::preview::parse_body(&fixture("encrypted-openssl.eml"));
        let sec = body.security.clone().unwrap();
        assert!(sec.encrypted && sec.decrypt_error.is_none());
        assert!(body.text.unwrap().contains("Geheime Nachricht"));

        let signed = crate::preview::parse_body(&fixture("signed-openssl.eml"));
        assert!(signed.security.unwrap().signature.unwrap().valid);
        assert!(signed.attachments.is_empty(), "smime.p7s is hidden");

        // Encrypting needs certificates of all recipients.
        let m = OutgoingMessage { to: vec![Address::new(None, "anna@example.com")], subject: "x".into(), body_html: "<p>x</p>".into(), encrypt: true, ..Default::default() };
        let raw = b"From: niklas@example.com\r\nTo: anna@example.com\r\nSubject: x\r\nContent-Type: text/plain\r\n\r\nx\r\n".to_vec();
        let e = protect_outgoing(raw.clone(), "niklas@example.com", &m).unwrap_err().to_string();
        assert!(e.contains("anna@example.com"), "{e}");
        let to_self = OutgoingMessage { to: vec![Address::new(None, "niklas@example.com")], sign: true, ..m };
        let out = protect_outgoing(raw, "niklas@example.com", &to_self).unwrap();
        assert!(!out.has_copies() && out.recipients(&to_self) == ["niklas@example.com"]);
        let back = crate::preview::parse_body(&out.raw);
        let sec = back.security.unwrap();
        assert!(sec.encrypted && sec.signature.unwrap().valid);

        hidden_recipients(&id);
        set_identities(Vec::new());

        // Somebody else's certificate from an unknown issuer: a valid
        // signature alone doesn't make it the one to encrypt with.
        let store = Store::open_in_memory().unwrap();
        let cert = id.certificate().clone();
        let mail = "niklas@example.com";
        let open = || {
            let mut sig = crate::preview::parse_body(&fixture("signed-openssl.eml")).security.unwrap().signature.unwrap();
            learn(&store, &mut sig);
            assert!(sig.valid && !sig.trusted && sig.certificate.is_none());
            sig
        };
        // Certificates earlier versions learned that way are dropped.
        store.set_setting(UNPROVEN_KEY, &serde_json::to_string(&[B64.encode(&cert.der)]).unwrap()).unwrap();
        load(&store);
        assert_eq!(store.setting(UNPROVEN_KEY).unwrap().as_deref(), Some("[]"));
        assert!(open().trusted_for.is_empty());
        assert_eq!(missing_certificates(&[mail.into()]), [mail]);
        // Trusted by the user, for the address asked about and no other.
        assert!(trust(&store, &cert, "chef@example.com").is_err());
        trust(&store, &cert, "Niklas@Example.com").unwrap();
        assert_eq!(open().trusted_for, [mail]);
        assert_eq!(certificate_for(mail).unwrap().der, cert.der);
        // It stays after a restart.
        load(&store);
        assert_eq!(open().trusted_for, [mail]);
        assert_eq!((known().len(), certificate_for(mail).unwrap().der), (1, cert.der.clone()));
        // A trust from earlier versions still counts.
        let store = Store::open_in_memory().unwrap();
        store.set_setting(TRUSTED_KEY, &serde_json::to_string(&[cert.fingerprint()]).unwrap()).unwrap();
        store.set_setting(UNPROVEN_KEY, &serde_json::to_string(&[B64.encode(&cert.der)]).unwrap()).unwrap();
        load(&store);
        assert_eq!(certificate_for(mail).unwrap().der, cert.der);
        load(&Store::open_in_memory().unwrap());
        assert!(known().is_empty() && trusted().is_empty());
    }

    #[test]
    fn a_certificate_counts_only_for_proven_addresses() {
        let cert = Identity::from_pkcs12(&fixture("user-aes.p12"), "geheim").unwrap().certificate().clone();
        let mut known = Known::default();
        assert!(!known.add(&cert, &["chef@example.com".into()]));
        assert!(known.0.is_empty());
        assert!(known.add(&cert, &["NIKLAS@example.com".into(), "chef@example.com".into()]));
        assert!(!known.add(&cert, &["niklas@example.com".into()]));
        assert!(known.newest("Niklas@example.com", Utc::now()).is_some() && known.newest("chef@example.com", Utc::now()).is_none());
        assert!(known.newest("niklas@example.com", cert.not_after + chrono::Duration::days(1)).is_none());
    }
}
