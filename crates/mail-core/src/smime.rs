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

/// Sign and/or encrypt an outgoing message as requested by its flags.
/// Encrypted messages are also encrypted for the sender, so the copy in
/// "Sent" stays readable.
pub fn protect_outgoing(raw: Vec<u8>, from_email: &str, m: &OutgoingMessage) -> Result<Vec<u8>> {
    if !m.sign && !m.encrypt {
        return Ok(raw);
    }
    let signer = if m.sign {
        Some(identity_for(from_email).ok_or_else(|| Error::Other(ondura_i18n::tr!("Für {0} ist kein S/MIME-Zertifikat eingerichtet", from_email)))?)
    } else {
        None
    };
    let mut recipients = Vec::new();
    if m.encrypt {
        let mut addresses: Vec<String> = m.to.iter().chain(&m.cc).chain(&m.bcc).map(|a| a.email.clone()).collect();
        addresses.push(from_email.to_string());
        let missing = missing_certificates(&addresses);
        if !missing.is_empty() {
            return Err(Error::Other(ondura_i18n::tr!("Verschlüsseln nicht möglich – kein Zertifikat für: {0}. Öffnen Sie eine signierte Nachricht der Person; ist der Aussteller unbekannt, wählen Sie dort „Vertrauen“.", missing.join(", "))));
        }
        for a in &addresses {
            if let Some(c) = certificate_for(a)
                && !recipients.iter().any(|r: &Certificate| r.der == c.der)
            {
                recipients.push(c);
            }
        }
    }
    ondura_smime::protect(&raw, signer.as_ref(), &recipients, Utc::now()).map_err(|e| Error::Other(format!("S/MIME: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Address;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../smime/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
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
        let back = crate::preview::parse_body(&out);
        let sec = back.security.unwrap();
        assert!(sec.encrypted && sec.signature.unwrap().valid);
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
