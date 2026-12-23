//! Prepared messages and certificates: whom a signature may speak for, and
//! structures that must not end the program.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::{DateTime, Duration, Utc};
use ondura_smime::cert::{RSA_ENCRYPTION, chain_trust};
use ondura_smime::{Certificate, Identity, Purpose, Trust, cms, der, protect, unprotect};
use rsa::pkcs1::EncodeRsaPublicKey;
use rsa::pkcs1v15::Pkcs1v15Sign;
use sha2::Digest;

const SHA256_RSA: &str = "1.2.840.113549.1.1.11";

fn identity() -> Identity {
    Identity::from_pkcs12(&std::fs::read(format!("{}/tests/fixtures/user-aes.p12", env!("CARGO_MANIFEST_DIR"))).unwrap(), "geheim").unwrap()
}

/// A certificate for tests. All of them share one key, so who issued what
/// is a matter of the names and rules alone.
struct Draft {
    subject: &'static str,
    issuer: &'static str,
    /// The issuer's name as another certificate has it.
    issuer_name: Option<Vec<u8>>,
    emails: Vec<&'static str>,
    extensions: Vec<Vec<u8>>,
    from: DateTime<Utc>,
    until: DateTime<Utc>,
    sha1: bool,
}

fn draft(subject: &'static str, issuer: &'static str) -> Draft {
    let now = Utc::now();
    Draft { subject, issuer, issuer_name: None, emails: Vec::new(), extensions: Vec::new(), from: now - Duration::days(30), until: now + Duration::days(30), sha1: false }
}

fn extension(id: &str, critical: bool, value: &[u8]) -> Vec<u8> {
    if critical { der::seq(&[&der::oid(id), &der::tlv(der::BOOLEAN, &[0xff]), &der::octets(value)]) } else { der::seq(&[&der::oid(id), &der::octets(value)]) }
}

impl Draft {
    fn emails(mut self, emails: &[&'static str]) -> Self {
        self.emails = emails.to_vec();
        self
    }

    fn with(mut self, id: &str, critical: bool, value: &[u8]) -> Self {
        self.extensions.push(extension(id, critical, value));
        self
    }

    fn ca(self, path_len: Option<u64>) -> Self {
        let yes = der::tlv(der::BOOLEAN, &[0xff]);
        let value = match path_len {
            Some(n) => der::seq(&[&yes, &der::int(n)]),
            None => der::seq(&[&yes]),
        };
        self.with("2.5.29.19", true, &value)
    }

    fn purposes(self, list: &[&str]) -> Self {
        let value = der::seq(&list.iter().map(|o| der::oid(o)).collect::<Vec<_>>().iter().map(Vec::as_slice).collect::<Vec<_>>());
        self.with("2.5.29.37", false, &value)
    }

    fn sign(self, key: &rsa::RsaPrivateKey) -> Certificate {
        let name = |n: &str| der::seq(&[&der::set_of(&[der::seq(&[&der::oid("2.5.4.3"), &der::tlv(der::UTF8_STRING, n.as_bytes())])])]);
        let time = |t: DateTime<Utc>| der::tlv(der::GENERALIZED_TIME, t.format("%Y%m%d%H%M%SZ").to_string().as_bytes());
        let public = key.to_public_key().to_pkcs1_der().unwrap();
        let spki = der::seq(&[&der::alg(RSA_ENCRYPTION, Some(&der::null())), &der::tlv(der::BIT_STRING, &[&[0u8][..], public.as_bytes()].concat())]);
        let alg = der::alg(if self.sha1 { "1.2.840.113549.1.1.5" } else { SHA256_RSA }, Some(&der::null()));
        let mut extensions = self.extensions;
        if !self.emails.is_empty() {
            let names: Vec<Vec<u8>> = self.emails.iter().map(|e| der::tlv(0x81, e.as_bytes())).collect();
            extensions.push(extension("2.5.29.17", false, &der::seq(&names.iter().map(Vec::as_slice).collect::<Vec<_>>())));
        }
        let list = der::seq(&extensions.iter().map(Vec::as_slice).collect::<Vec<_>>());
        let mut parts = vec![der::ctx(0, &der::int(2)), der::int(7), alg.clone(), self.issuer_name.unwrap_or_else(|| name(self.issuer)), der::seq(&[&time(self.from), &time(self.until)]), name(self.subject), spki];
        if !extensions.is_empty() {
            parts.push(der::ctx(3, &list));
        }
        let tbs = der::seq(&parts.iter().map(Vec::as_slice).collect::<Vec<_>>());
        let signature = if self.sha1 { key.sign(Pkcs1v15Sign::new::<sha1::Sha1>(), &sha1::Sha1::digest(&tbs)) } else { key.sign(Pkcs1v15Sign::new::<sha2::Sha256>(), &sha2::Sha256::digest(&tbs)) }.unwrap();
        Certificate::from_der(&der::seq(&[&tbs, &alg, &der::tlv(der::BIT_STRING, &[&[0u8][..], &signature].concat())])).unwrap()
    }
}

#[test]
fn only_authorities_issue_certificates() {
    let key = identity().key;
    let root = draft("Root", "Root").ca(None).sign(&key);
    let trusted = [root.fingerprint()];
    let person = || draft("Chef", "Zwischenstelle").emails(&["chef@example.com"]);
    let check = |leaf: &Certificate, between: &[Certificate], purpose| {
        let pool: Vec<Certificate> = between.iter().cloned().chain([root.clone()]).collect();
        chain_trust(leaf, &pool, &trusted, purpose, Utc::now())
    };
    let mail = |leaf: Draft, between: Vec<Draft>| check(&leaf.sign(&key), &between.into_iter().map(|d| d.sign(&key)).collect::<Vec<_>>(), Purpose::Mail);
    let between = || draft("Zwischenstelle", "Root");

    assert_eq!(mail(draft("Chef", "Root"), vec![]), Trust::Trusted);
    assert_eq!(mail(person(), vec![between().ca(None)]), Trust::Trusted);
    assert_eq!(mail(person(), vec![between().ca(Some(0)).purposes(&["1.3.6.1.5.5.7.3.4"])]), Trust::Trusted);
    assert_eq!(mail(person(), vec![draft("Zwischenstelle", "Stelle").ca(None), draft("Stelle", "Root").ca(Some(1))]), Trust::Trusted);
    // keyCertSign and cRLSign.
    assert_eq!(mail(person(), vec![between().ca(None).with("2.5.29.15", true, &[0x03, 0x02, 0x01, 0x06])]), Trust::Trusted);

    // An ordinary certificate can't vouch for another person.
    assert_eq!(mail(person(), vec![between()]), Trust::Unknown);
    assert_eq!(mail(person(), vec![between().with("2.5.29.19", true, &der::seq(&[]))]), Trust::Unknown);
    // A CA certificate whose key may only sign data.
    assert_eq!(mail(person(), vec![between().ca(None).with("2.5.29.15", true, &[0x03, 0x02, 0x07, 0x80])]), Trust::Unknown);
    // A person's key that may only encrypt, only sign documents, or both kinds of signing.
    for (usage, trust) in [(0x20, Trust::Unknown), (0x40, Trust::Trusted), (0xc0, Trust::Trusted)] {
        assert_eq!(mail(person().with("2.5.29.15", true, &[0x03, 0x02, 0x05, usage]), vec![between().ca(None)]), trust, "{usage:#x}");
    }
    // Statements about a qualified certificate don't change whom it speaks for.
    assert_eq!(mail(person().with("1.3.6.1.5.5.7.1.3", true, &der::seq(&[])), vec![between().ca(None)]), Trust::Trusted);
    // One issuer too many below a CA.
    assert_eq!(mail(person(), vec![draft("Zwischenstelle", "Stelle").ca(None), draft("Stelle", "Root").ca(Some(0))]), Trust::Unknown);
    // CAs and certificates for websites only.
    assert_eq!(mail(person(), vec![between().ca(None).purposes(&["1.3.6.1.5.5.7.3.1"])]), Trust::Unknown);
    assert_eq!(mail(draft("Chef", "Root").purposes(&["1.3.6.1.5.5.7.3.1"]), vec![]), Trust::Unknown);
    // Expired, limited to certain names, unknown critical rule, SHA-1.
    let mut old = between().ca(None);
    old.until = Utc::now() - Duration::days(1);
    assert_eq!(mail(person(), vec![old]), Trust::Unknown);
    assert_eq!(mail(person(), vec![between().ca(None).with("2.5.29.30", false, &der::seq(&[]))]), Trust::Unknown);
    assert_eq!(mail(person().with("1.2.3.4", true, &der::null()), vec![between().ca(None)]), Trust::Unknown);
    let mut weak = person();
    weak.sha1 = true;
    assert_eq!(mail(weak, vec![between().ca(None)]), Trust::Unknown);

    // Documents may also be signed with certificates made for that.
    let signer = draft("Chef", "Root").purposes(&["1.3.6.1.5.5.7.3.36"]).sign(&key);
    assert_eq!((check(&signer, &[], Purpose::Mail), check(&signer, &[], Purpose::Document)), (Trust::Unknown, Trust::Trusted));

    // Many issuers that vouch for each other don't keep the check busy.
    let circle: Vec<Certificate> = (0..40).map(|_| draft("Zwischenstelle", "Zwischenstelle").ca(None).sign(&key)).collect();
    assert_eq!(check(&person().sign(&key), &circle, Purpose::Mail), Trust::Unknown);
}

#[test]
fn structures_full_of_tiny_elements_are_refused() {
    let full = |n: usize| der::tlv(der::SEQUENCE, &der::null().repeat(n));
    assert_eq!(der::Tlv::parse(&full(40_000)).unwrap().children().unwrap().len(), 40_000);
    assert!(der::Tlv::parse(&full(100_000)).is_err());
    assert!(der::Tlv::parse(&der::seq(&[&full(30_000), &full(30_000)])).is_err());
    // Long content in small pieces is fine.
    let pieces = der::octets(&[7; 100]).repeat(200_000);
    let content = der::tlv(0x24, &pieces);
    assert_eq!(der::Tlv::parse(&content).unwrap().octets().unwrap().len(), 20_000_000);
}

#[test]
fn a_forged_sender_is_not_trusted() {
    // The holder of an ordinary certificate of a trusted CA issues one for
    // somebody else.
    let id = identity();
    let ca = id.chain[1].fingerprint();
    let raw = b"From: Chef <chef@example.com>\r\nSubject: Test\r\nContent-Type: text/plain\r\n\r\nHallo\r\n";
    let mut forged = draft("Chef", "").emails(&["chef@example.com"]);
    forged.issuer_name = Some(id.chain[0].subject.clone());
    let signer = Identity { key: id.key.clone(), chain: vec![forged.sign(&id.key), id.chain[0].clone(), id.chain[1].clone()] };
    let signed = protect(raw, Some(&signer), &[], Utc::now()).unwrap();
    let sig = unprotect(&signed, &[], &[], &[ca]).unwrap().info.signature.unwrap();
    assert!(sig.valid && !sig.trusted, "{sig:?}");
}

#[test]
fn trust_can_be_limited_to_an_address() {
    let id = identity();
    let cert = draft("Anna", "Anna").emails(&["anna@example.com", "chef@example.com"]).sign(&id.key);
    let signer = Identity { key: id.key.clone(), chain: vec![cert.clone()] };
    let signed = protect(b"From: anna@example.com\r\nContent-Type: text/plain\r\n\r\nHallo\r\n", Some(&signer), &[], Utc::now()).unwrap();
    let check = |trusted: &[String]| {
        let s = unprotect(&signed, &[], &[], trusted).unwrap().info.signature.unwrap();
        assert!(s.valid, "{s:?}");
        (s.trusted, s.trusted_for)
    };
    assert_eq!(check(&[]), (false, vec![]));
    assert_eq!(check(&[format!("{}|Anna@Example.com", cert.fingerprint())]), (false, vec!["anna@example.com".to_string()]));
    assert_eq!(check(&[cert.fingerprint()]), (true, vec![]));
}

#[test]
fn headers_of_the_signed_part_do_not_count() {
    let id = identity();
    let inner = b"From: chef@example.com\r\nSubject: anders\r\nContent-Type: text/plain\r\n\r\nHallo\r\n";
    let signature = cms::sign(inner, &id.key, &id.chain, Utc::now()).unwrap();
    let mut raw = b"From: niklas@example.com\r\nSubject: Test\r\nContent-Type: multipart/signed; protocol=\"application/pkcs7-signature\"; boundary=b\r\n\r\n--b\r\n".to_vec();
    raw.extend_from_slice(inner);
    raw.extend_from_slice(format!("\r\n--b\r\nContent-Type: application/pkcs7-signature\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n--b--\r\n", B64.encode(signature)).as_bytes());
    let u = unprotect(&raw, &[], &[], &[]).unwrap();
    assert!(u.info.signature.unwrap().valid);
    let text = String::from_utf8(u.raw).unwrap();
    assert_eq!(text, "From: niklas@example.com\r\nSubject: Test\r\nContent-Type: text/plain\r\n\r\nHallo\r\n");
}

#[test]
fn attributes_do_not_pass_as_content() {
    // The attributes of a signature, handed out as the content of another
    // one without attributes: the RSA signature would match.
    let id = identity();
    let real = cms::sign(b"Hallo", &id.key, &id.chain, Utc::now()).unwrap();
    let sd = der::Tlv::parse(&real).unwrap().child(1).unwrap().child(0).unwrap();
    let parts = sd.children().unwrap();
    let info = parts[4].child(0).unwrap().children().unwrap();
    let mut content = info[3].raw.to_vec();
    content[0] = der::SET;
    let bare = der::seq(&[info[0].raw, info[1].raw, info[2].raw, info[4].raw, info[5].raw]);
    let forged = der::seq(&[&der::oid("1.2.840.113549.1.7.2"), &der::ctx(0, &der::seq(&[parts[0].raw, parts[1].raw, parts[2].raw, parts[3].raw, &der::set_of(&[bare])]))]);
    let (check, _) = cms::verify(&forged, Some(&content), &[], &[], Purpose::Mail).unwrap();
    assert!(!check.valid);
}

#[test]
fn hashes_that_can_be_forged_do_not_count() {
    let id = identity();
    let real = cms::sign(b"Hallo", &id.key, &id.chain, Utc::now()).unwrap();
    let sd = der::Tlv::parse(&real).unwrap().child(1).unwrap().child(0).unwrap();
    let parts = sd.children().unwrap();
    let info = parts[4].child(0).unwrap().children().unwrap();
    // The same signature as an older program makes it, and one that names
    // its certificate by the key.
    let signed = |oid: &str, hash: &dyn Fn(&[u8]) -> Vec<u8>, scheme: Pkcs1v15Sign, who: &[u8]| {
        let attribute = |oid: &str, value: Vec<u8>| der::seq(&[&der::oid(oid), &der::set_of(&[value])]);
        let mut attributes = der::set_of(&[attribute("1.2.840.113549.1.9.3", der::oid("1.2.840.113549.1.7.1")), attribute("1.2.840.113549.1.9.4", der::octets(&hash(b"Hallo")))]);
        let value = der::octets(&id.key.sign(scheme, &hash(&attributes)).unwrap());
        attributes[0] = 0xa0;
        let info = der::seq(&[info[0].raw, who, &der::alg(oid, None), &attributes, &der::alg("1.2.840.113549.1.1.1", None), &value]);
        let all = der::seq(&[parts[0].raw, parts[1].raw, parts[2].raw, parts[3].raw, &der::set_of(&[info])]);
        cms::verify(&der::seq(&[&der::oid("1.2.840.113549.1.7.2"), &der::ctx(0, &all)]), Some(b"Hallo"), &[], &[], Purpose::Mail).unwrap().0
    };
    let sha256 = |d: &[u8]| sha2::Sha256::digest(d).to_vec();
    let sha1 = |d: &[u8]| sha1::Sha1::digest(d).to_vec();
    let new = || Pkcs1v15Sign::new::<sha2::Sha256>();
    assert!(signed("2.16.840.1.101.3.4.2.1", &sha256, new(), info[1].raw).valid);
    let by_key = der::tlv(0x80, id.certificate().key_id.as_deref().unwrap());
    assert!(signed("2.16.840.1.101.3.4.2.1", &sha256, new(), &by_key).valid);
    let old = signed("1.3.14.3.2.26", &sha1, Pkcs1v15Sign::new::<sha1::Sha1>(), info[1].raw);
    assert!(!old.valid && old.problem.unwrap().contains("fälschen"));
}

#[test]
fn endless_nesting_is_refused() {
    for unit in [&[0x30u8, 0x80][..], &[0xa0, 0x80], &[0x24, 0x80], &[0x31, 0x84, 0x00, 0xff, 0xff, 0xff]] {
        let deep = unit.repeat(400_000);
        assert!(der::read(&deep).is_err());
        let raw = [b"Content-Type: application/pkcs7-mime\r\nContent-Transfer-Encoding: base64\r\n\r\n".to_vec(), B64.encode(&deep).into_bytes()].concat();
        assert!(unprotect(&raw, &[], &[], &[]).is_some_and(|u| u.info.signature.is_none()));
    }
    // Nested with exact lengths, innermost first.
    let mut deep = der::octets(b"x");
    for _ in 0..5_000 {
        deep = der::tlv(0x24, &deep);
    }
    let t = der::Tlv::parse(&deep).unwrap();
    assert!(t.octets().is_err() && t.to_der().is_err());
}

#[test]
fn long_boundaries_do_not_hold_up() {
    let line = "-".repeat(1000);
    let body = format!("{line}\r\n").repeat(2000);
    let raw = format!("Content-Type: multipart/signed; protocol=\"application/pkcs7-signature\"; boundary=\"{}\"\r\n\r\n{body}", "-".repeat(500_000));
    let from = std::time::Instant::now();
    assert!(unprotect(raw.as_bytes(), &[], &[], &[]).is_some());
    assert!(from.elapsed() < std::time::Duration::from_secs(5));
}
