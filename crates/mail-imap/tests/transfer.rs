//! Mailbox export and import over IMAP against a real server (ignored by
//! default). Two accounts on the same server, the first with mail in its
//! INBOX; the test exports the first and imports the archive into the second:
//! ```sh
//! ONDURA_IMAP_TEST_PORT=10993 ONDURA_IMAP_TEST_CA=/tmp/imaptest/ca.pem \
//! ONDURA_IMAP_TEST_USER=a@example.com ONDURA_IMAP_TEST_USER2=b@example.com ONDURA_IMAP_TEST_PASS=secret \
//! cargo test -p ondura-mail-imap --test transfer -- --ignored
//! ```

use std::sync::Arc;

use ondura_mail_core::model::{Account, AccountKind, Address, FolderRole, ImapConfig, Security};
use ondura_mail_core::provider::MailProvider;
use ondura_mail_core::{Store, SyncEngine};
use ondura_mail_imap::ImapProvider;

fn env(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn tls_with_ca(path: &str) -> Arc<rustls::ClientConfig> {
    let mut roots = rustls::RootCertStore::empty();
    let pem = std::fs::read(path).expect("read CA");
    for cert in rustls_pemfile::certs(&mut pem.as_slice()) {
        roots.add(cert.unwrap()).unwrap();
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Arc::new(rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth())
}

fn account(engine: &Arc<SyncEngine>, store: &Store, id: &str, user: &str) -> Arc<ImapProvider> {
    let cfg = ImapConfig {
        imap_host: env("ONDURA_IMAP_TEST_HOST", "localhost"),
        imap_port: env("ONDURA_IMAP_TEST_PORT", "10993").parse().unwrap(),
        imap_security: Security::Tls,
        smtp_host: "localhost".into(),
        smtp_port: 25,
        smtp_security: Security::StartTls,
        username: user.into(),
    };
    let p = ImapProvider::with_tls_config(cfg.clone(), Address::new(None, user), env("ONDURA_IMAP_TEST_PASS", "secret"), tls_with_ca(&env("ONDURA_IMAP_TEST_CA", "/tmp/imaptest/ca.pem")));
    store.upsert_account(&Account { id: id.into(), display_name: user.into(), email: user.into(), kind: AccountKind::Imap(cfg), color: None, signature: None, dav: None }).unwrap();
    engine.register(id, p.clone(), false);
    p
}

#[tokio::test]
#[ignore]
async fn export_one_account_and_import_into_another() {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = SyncEngine::new(store.clone());
    let a = account(&engine, &store, "a", &env("ONDURA_IMAP_TEST_USER", "a@example.com"));
    let b = account(&engine, &store, "b", &env("ONDURA_IMAP_TEST_USER2", "b@example.com"));
    let inbox = |f: &Vec<ondura_mail_core::RemoteFolder>| f.iter().find(|x| x.role == FolderRole::Inbox).unwrap().clone();

    // A message without Message-ID (cron mail, some notifications): it must
    // not come back on every import either.
    let a_inbox = inbox(&a.list_folders().await.unwrap());
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    a.import_message(&a_inbox.remote_id, format!("From: cron@example.com\r\nSubject: Cron {stamp}\r\nDate: Tue, 3 Mar 2020 10:00:00 +0100\r\n\r\nok\r\n").as_bytes(), true).await.unwrap();
    let src = a.fetch_older(&a_inbox, &Default::default(), None, 1000).await.unwrap();
    assert!(!src.is_empty(), "the first account needs mail in its INBOX");
    // One flagged and read, to see the flags come along.
    a.set_flags(&a_inbox.remote_id, &src[0].remote_id, Some(true), Some(true)).await.unwrap();

    let dir = std::env::temp_dir().join(format!("ondura-transfer-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let zip = dir.join("a.zip");
    let out = engine.export_mailbox("a", &zip).await.unwrap();
    assert!(out.done as usize >= src.len());

    let first = engine.import_mailbox("b", std::slice::from_ref(&zip)).await.unwrap();
    assert!((first.done + first.skipped) as usize >= src.len(), "{first:?}");
    let again = engine.import_mailbox("b", std::slice::from_ref(&zip)).await.unwrap();
    assert_eq!(again.done, 0, "{again:?}");

    let b_inbox = inbox(&b.list_folders().await.unwrap());
    let got = b.fetch_older(&b_inbox, &Default::default(), None, 1000).await.unwrap();
    for m in &src {
        let twin = got.iter().find(|g| g.internet_message_id == m.internet_message_id).expect("imported");
        assert_eq!(twin.date, m.date, "arrival time kept");
    }
    let flagged = got.iter().find(|g| g.internet_message_id == src[0].internet_message_id).unwrap();
    assert!(flagged.is_flagged && flagged.is_read);

    // An mbox file goes into a folder of its name.
    let mbox = dir.join("Alt.mbox");
    let mid = format!("<mbox-{}@y>", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
    std::fs::write(&mbox, format!("From x@y Tue Mar  3 09:00:00 2020\nFrom: x@y.org\nSubject: Aus mbox\nMessage-ID: {mid}\nStatus: RO\n\nZeile\n")).unwrap();
    assert_eq!(engine.import_mailbox("b", &[mbox]).await.unwrap().done, 1);
    let folders = b.list_folders().await.unwrap();
    let alt = folders.iter().find(|f| f.name == "Alt").expect("folder Alt");
    let m = b.fetch_older(alt, &Default::default(), None, 100).await.unwrap();
    let m = m.iter().find(|m| m.internet_message_id.as_deref() == Some(mid.as_str())).expect("mbox message");
    assert_eq!(m.date.timestamp(), 1_583_226_000);
    assert!(m.is_read);
    std::fs::remove_dir_all(&dir).ok();
}
