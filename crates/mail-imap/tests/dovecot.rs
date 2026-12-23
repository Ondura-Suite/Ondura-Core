//! Integration test against a real IMAP server (e.g. a local Dovecot).
//!
//! Ignored by default. Run with:
//! ```sh
//! ONDURA_IMAP_TEST_PORT=10993 ONDURA_IMAP_TEST_USER=test@localhost ONDURA_IMAP_TEST_PASS=secret \
//! ONDURA_IMAP_TEST_CA=/tmp/imaptest/ca.pem cargo test -p ondura-mail-imap --test dovecot -- --ignored --test-threads=1
//! ```
//! The INBOX must contain at least three messages and the server must offer
//! `Archive`, `Trash`, `Sent` and `Drafts` folders (special-use).

use std::sync::Arc;
use std::time::Duration;

use ondura_mail_core::model::{Account, AccountKind, Address, FolderRole, ImapConfig, OutgoingMessage, Security};
use ondura_mail_core::provider::MailProvider;
use ondura_mail_core::{Store, SyncEngine, SyncEvent};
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
    Arc::new(
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth(),
    )
}

fn config(port: u16, security: Security) -> ImapConfig {
    ImapConfig {
        imap_host: env("ONDURA_IMAP_TEST_HOST", "localhost"),
        imap_port: port,
        imap_security: security,
        smtp_host: "localhost".into(),
        smtp_port: 25,
        smtp_security: Security::StartTls,
        username: env("ONDURA_IMAP_TEST_USER", "test@localhost"),
    }
}

fn provider() -> (Arc<ImapProvider>, ImapConfig) {
    let tls = tls_with_ca(&env("ONDURA_IMAP_TEST_CA", "/tmp/imaptest/ca.pem"));
    let port: u16 = env("ONDURA_IMAP_TEST_PORT", "10993").parse().unwrap();
    let cfg = config(port, Security::Tls);
    let from = Address::new(Some("Test".into()), "test@localhost");
    (ImapProvider::with_tls_config(cfg.clone(), from, env("ONDURA_IMAP_TEST_PASS", "secret"), tls), cfg)
}

fn engine_for(provider: Arc<ImapProvider>, cfg: &ImapConfig) -> (Arc<SyncEngine>, Arc<Store>, Account) {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let account = Account {
        id: "acc".into(),
        display_name: "Test".into(),
        email: "test@localhost".into(),
        kind: AccountKind::Imap(cfg.clone()),
        color: None,
        signature: None,
        dav: None,
    };
    store.upsert_account(&account).unwrap();
    let engine = SyncEngine::new(store.clone());
    engine.register("acc", provider, false);
    (engine, store, account)
}

#[tokio::test]
#[ignore]
async fn full_sync_roundtrip() {
    let (provider, cfg) = provider();
    let (engine, store, _) = engine_for(provider.clone(), &cfg);
    let mut events = engine.subscribe();
    tokio::spawn(async move {
        while let Ok(e) = events.recv().await {
            if let SyncEvent::Error { message, .. } = e {
                eprintln!("sync error: {message}");
            }
        }
    });

    // Initial sync
    engine.sync_account("acc").await.unwrap();
    let folders = store.list_folders("acc").unwrap();
    let role = |r| folders.iter().find(|f| f.role == r).unwrap_or_else(|| panic!("missing {r:?}")).clone();
    let inbox = role(FolderRole::Inbox);
    let archive = role(FolderRole::Archive);
    let trash = role(FolderRole::Trash);
    let drafts = role(FolderRole::Drafts);
    assert_eq!(inbox.name, "Posteingang");

    let msgs = store.list_messages(&inbox.id, 0, 100).unwrap();
    assert!(msgs.len() >= 3, "expected at least three messages in INBOX, got {}", msgs.len());
    let first = msgs.iter().find(|m| !m.is_read && !m.is_flagged).expect("an unread, unflagged message").clone();
    assert!(!first.subject.is_empty());
    assert!(!first.preview.is_empty(), "batch body prefetch should fill the preview");
    assert!(!store.search("nachricht", None, 10).unwrap().is_empty(), "bodies are indexed");

    // Server-side search (IMAP SEARCH over all folders) finds the message by subject.
    let word = first.subject.split_whitespace().last().unwrap().to_string();
    let hits = engine.search_server(&word, 20).await.unwrap();
    assert!(hits.iter().any(|h| h.id == first.id), "server search should find {word:?}");

    // Body + flags: applied locally at once, queued for the server.
    let detail = engine.get_message(&first.id).await.unwrap();
    assert!(detail.body.text.is_some() || detail.body.html.is_some());
    engine.set_read(&first.id, true).await.unwrap();
    engine.set_flagged(&first.id, true).await.unwrap();
    assert!(store.get_message(&first.id).unwrap().is_read);
    assert_eq!(store.op_counts("acc").unwrap().pending, 2);
    engine.flush_account("acc").await.unwrap();
    assert_eq!(store.op_counts("acc").unwrap().pending, 0);

    // A fresh store must see the flags coming from the server.
    let (engine2, store2, _) = engine_for(provider.clone(), &cfg);
    engine2.sync_account("acc").await.unwrap();
    let again = store2.get_message(&first.id).unwrap();
    assert!(again.is_read && again.is_flagged, "flags must round-trip through the server");

    // Load older: start with a store that only knows the newest message.
    let oldest_before = store2.list_messages(&inbox.id, 0, 100).unwrap().len();
    let newest = store2.list_messages(&inbox.id, 0, 1).unwrap()[0].remote_id.clone();
    let keep = vec![newest];
    store2
        .apply_changes(&inbox, &ondura_mail_core::FolderChanges { present: Some(keep), ..Default::default() })
        .unwrap();
    assert_eq!(store2.count_messages(&inbox.id).unwrap(), 1);
    let loaded = engine2.load_older(&inbox.id, 100).await.unwrap();
    assert_eq!(loaded, oldest_before - 1);
    assert_eq!(engine2.load_older(&inbox.id, 100).await.unwrap(), 0, "nothing older left");

    // Move to archive, then delete (→ trash), then delete permanently.
    engine.move_message(&first.id, &archive.id).await.unwrap();
    assert!(store.get_message(&first.id).is_err(), "removed locally at once");
    engine.flush_account("acc").await.unwrap();
    let archived = store.list_messages(&archive.id, 0, 10).unwrap();
    assert_eq!(archived.len(), 1);
    engine.delete_message(&archived[0].id).await.unwrap();
    engine.flush_account("acc").await.unwrap();
    let trashed = store.list_messages(&trash.id, 0, 10).unwrap();
    assert_eq!(trashed.len(), 1);
    engine.delete_message(&trashed[0].id).await.unwrap();
    engine.flush_account("acc").await.unwrap();
    engine.sync_folder(&trash.id).await.unwrap();
    assert!(store.list_messages(&trash.id, 0, 10).unwrap().is_empty());

    // Drafts: save, then replace (old draft is removed).
    let draft = OutgoingMessage {
        to: vec![Address::new(None, "someone@example.com")],
        subject: "Entwurf Test".into(),
        body_html: "<p>Hallo</p>".into(),
        ..Default::default()
    };
    engine.save_draft("acc", &draft).await.unwrap();
    engine.flush_account("acc").await.unwrap();
    let saved = store.list_messages(&drafts.id, 0, 10).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].subject, "Entwurf Test");
    let replaced = OutgoingMessage { subject: "Entwurf Test 2".into(), draft_id: Some(saved[0].id.clone()), ..draft };
    engine.save_draft("acc", &replaced).await.unwrap();
    engine.flush_account("acc").await.unwrap();
    engine.sync_folder(&drafts.id).await.unwrap();
    let saved = store.list_messages(&drafts.id, 0, 10).unwrap();
    assert_eq!(saved.len(), 1, "old draft replaced");
    assert_eq!(saved[0].subject, "Entwurf Test 2");
    engine.delete_message(&saved[0].id).await.unwrap();
    engine.flush_account("acc").await.unwrap();

    // A compose window saving automatically: one draft, always the latest.
    let window = |subject: &str| OutgoingMessage { draft_key: Some("compose-1".into()), to: vec![Address::new(None, "someone@example.com")], bcc: vec![Address::new(None, "hidden@example.com")], subject: subject.into(), body_html: "<p>x</p>".into(), ..Default::default() };
    for v in 1..=3 {
        engine.save_draft("acc", &window(&format!("Autosave {v}"))).await.unwrap();
        engine.flush_account("acc").await.unwrap();
    }
    engine.flush_account("acc").await.unwrap();
    engine.sync_folder(&drafts.id).await.unwrap();
    let saved: Vec<String> = store.list_messages(&drafts.id, 0, 10).unwrap().into_iter().map(|m| m.subject).collect();
    assert_eq!(saved, ["Autosave 3"], "older autosaves are gone");
    // Bcc stays in the draft.
    let d = store.list_messages(&drafts.id, 0, 10).unwrap().remove(0);
    assert_eq!(engine.draft_bcc(&d.id).await.unwrap()[0].email, "hidden@example.com");
    // Discarding the window removes its draft.
    engine.finish_draft("acc", "compose-1").unwrap();
    engine.flush_account("acc").await.unwrap();
    engine.sync_folder(&drafts.id).await.unwrap();
    assert!(store.list_messages(&drafts.id, 0, 10).unwrap().is_empty());
}

#[tokio::test]
#[ignore]
async fn idle_reports_new_mail() {
    let (provider, _) = provider();
    let (watcher, _) = self::provider();
    // Make sure the inbox exists, then wait for a change while another
    // connection appends a message.
    let waiter = tokio::spawn(async move { watcher.wait_for_change("INBOX", Duration::from_secs(20)).await });
    tokio::time::sleep(Duration::from_secs(2)).await;
    let draft = OutgoingMessage { subject: "IDLE".into(), body_html: "<p>x</p>".into(), ..Default::default() };
    provider.list_folders().await.unwrap();
    let raw = ondura_mail_imap::build_message(&Address::new(None, "a@b.c"), &draft, &[]).unwrap().formatted();
    provider.append_for_test("INBOX", &raw).await.unwrap();
    let changed = waiter.await.unwrap().unwrap();
    assert!(changed, "IDLE should report the appended message");
}

#[tokio::test]
#[ignore]
async fn starttls_login() {
    let tls = tls_with_ca(&env("ONDURA_IMAP_TEST_CA", "/tmp/imaptest/ca.pem"));
    let port: u16 = env("ONDURA_IMAP_TEST_STARTTLS_PORT", "10143").parse().unwrap();
    let provider = ImapProvider::with_tls_config(
        config(port, Security::StartTls),
        Address::new(None, "test@localhost"),
        env("ONDURA_IMAP_TEST_PASS", "secret"),
        tls,
    );
    provider.test_login().await.unwrap();
}

#[tokio::test]
#[ignore]
async fn trusted_certificate_pinning() {
    use ondura_mail_core::net::{self, ProbeMode};
    let host = env("ONDURA_IMAP_TEST_HOST", "127.0.0.1");
    let host = if host == "127.0.0.1" { "localhost".to_string() } else { host };
    // The test server uses a private CA, so the public roots reject it.
    let direct = net::probe_certificate(&host, 10993, ProbeMode::Direct).await.unwrap();
    assert!(direct.problem.is_some(), "private CA must not verify against the public roots");
    let starttls = net::probe_certificate(&host, 10143, ProbeMode::ImapStartTls).await.unwrap();
    assert_eq!(direct.fingerprint, starttls.fingerprint);

    let mut cfg = config(10993, Security::Tls);
    cfg.imap_host = host.clone();
    let from = Address::new(None, &cfg.username);
    let pass = env("ONDURA_IMAP_TEST_PASS", "secret");
    let provider = ImapProvider::new(cfg.clone(), from.clone(), pass.clone());
    assert!(provider.test_login().await.is_err(), "untrusted certificate must be rejected");

    net::set_trusted_certificates([net::trust_key(&host, &direct.fingerprint)]);
    let provider = ImapProvider::new(cfg, from, pass);
    provider.test_login().await.expect("pinned certificate accepted");
    net::set_trusted_certificates(Vec::<String>::new());
}

#[tokio::test]
#[ignore]
async fn folder_wide_actions() {
    let (imap, _) = provider();
    let name = format!("Bulk{}", std::process::id());
    imap.create_folder(None, &name).await.unwrap();
    let raw = b"From: a@localhost\r\nTo: test@localhost\r\nSubject: Bulk\r\n\r\nx\r\n";
    for _ in 0..3 {
        imap.import_message(&name, raw, false).await.unwrap();
    }
    let folder = |list: Vec<ondura_mail_core::provider::RemoteFolder>, id: &str| list.into_iter().find(|f| f.remote_id == id).unwrap();

    imap.mark_folder_read(&name).await.unwrap();
    let changes = imap.sync_folder(&folder(imap.list_folders().await.unwrap(), &name), None).await.unwrap();
    assert_eq!(changes.upserted.len(), 3);
    assert!(changes.upserted.iter().all(|m| m.is_read));

    let trash_before = imap.sync_folder(&folder(imap.list_folders().await.unwrap(), "Trash"), None).await.unwrap().upserted.len();
    imap.empty_folder(&name, Some("Trash")).await.unwrap();
    assert!(imap.sync_folder(&folder(imap.list_folders().await.unwrap(), &name), None).await.unwrap().upserted.is_empty());
    let trash = imap.sync_folder(&folder(imap.list_folders().await.unwrap(), "Trash"), None).await.unwrap();
    assert_eq!(trash.upserted.len(), trash_before + 3, "moved into the trash");

    imap.empty_folder("Trash", None).await.unwrap();
    assert!(imap.sync_folder(&folder(imap.list_folders().await.unwrap(), "Trash"), None).await.unwrap().upserted.is_empty());
    imap.empty_folder(&name, None).await.unwrap();
    imap.delete_folder(&name).await.unwrap();
}

/// Drop every server-side connection of the test user (like a server
/// restart, a connection limit or a NAT timeout would).
fn kick_connections() {
    let conf = env("ONDURA_IMAP_TEST_DOVECOT_CONF", "/tmp/imaptest/dovecot.conf");
    let user = env("ONDURA_IMAP_TEST_USER", "test@localhost");
    let status = std::process::Command::new("doveadm").args(["-c", &conf, "kick", &user]).status().expect("run doveadm");
    assert!(status.success(), "doveadm kick failed");
}

#[tokio::test]
#[ignore]
async fn recovers_from_dropped_connections() {
    let (provider, cfg) = provider();
    let (engine, store, _) = engine_for(provider.clone(), &cfg);
    engine.sync_account("acc").await.unwrap();
    let inbox = store.folder_by_role("acc", FolderRole::Inbox).unwrap().unwrap();
    let first = store.list_messages(&inbox.id, 0, 1).unwrap().remove(0);

    // Both lanes are connected now; the server closes them.
    provider.fetch_body(&inbox.remote_id, &first.remote_id).await.unwrap();
    kick_connections();
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The very next calls must reconnect transparently.
    provider.fetch_body(&inbox.remote_id, &first.remote_id).await.expect("interactive lane reconnects");
    engine.set_read(&first.id, !first.is_read).await.unwrap();
    engine.flush_account("acc").await.unwrap();
    assert_eq!(store.op_counts("acc").unwrap().pending, 0, "queued flag change reached the server");
    engine.sync_account("acc").await.expect("sync lane reconnects");
    let status = engine.statuses().into_iter().find(|s| s.account_id == "acc").unwrap();
    assert_eq!(status.error, None);
    engine.set_read(&first.id, first.is_read).await.unwrap();
    engine.flush_account("acc").await.unwrap();

    // A connection that sat unused is checked before reuse, so even an
    // operation that is never retried (APPEND) gets a working connection.
    kick_connections();
    tokio::time::sleep(Duration::from_secs(21)).await;
    let raw = format!("From: a@localhost\r\nTo: test@localhost\r\nSubject: Probe\r\nMessage-ID: <probe.{}@localhost>\r\n\r\nx\r\n", std::process::id());
    provider.append_for_test("INBOX", raw.as_bytes()).await.expect("stale connection replaced before APPEND");
    engine.sync_folder(&inbox.id).await.unwrap();
    let probe = store.list_messages(&inbox.id, 0, 100).unwrap().into_iter().find(|m| m.subject == "Probe").expect("appended once");
    provider.delete_message(&inbox.remote_id, &probe.remote_id).await.unwrap();
}

/// Many new messages arrive while the user keeps opening messages: the
/// account must not end up in an error state.
#[tokio::test]
#[ignore]
async fn burst_of_new_mail_while_reading() {
    let (provider, cfg) = provider();
    let (engine, store, _) = engine_for(provider.clone(), &cfg);
    engine.sync_account("acc").await.unwrap();
    let inbox = store.folder_by_role("acc", FolderRole::Inbox).unwrap().unwrap();

    // A second client delivers 300 messages (some with a large part).
    let (sender, _) = self::provider();
    let deliver = tokio::spawn(async move {
        let big = "x".repeat(76) + "\r\n";
        for i in 0..300 {
            let body = if i % 10 == 0 { big.repeat(4000) } else { format!("Nachricht {i}\r\n") };
            let raw = format!("From: Burst <burst@localhost>\r\nTo: test@localhost\r\nSubject: Burst {i}\r\nMessage-ID: <burst{i}.{}@localhost>\r\n\r\n{body}", std::process::id());
            sender.append_for_test("INBOX", raw.as_bytes()).await.unwrap();
        }
    });

    // Meanwhile: syncs and "clicks" on whatever is newest.
    let mut opened = 0;
    while !deliver.is_finished() {
        engine.sync_folder(&inbox.id).await.expect("inbox sync during the burst");
        for m in store.list_messages(&inbox.id, 0, 5).unwrap().into_iter().filter(|m| m.subject.starts_with("Burst ")) {
            engine.get_message(&m.id).await.expect("open a message during the burst");
            engine.set_read(&m.id, true).await.unwrap();
            opened += 1;
        }
        engine.flush_account("acc").await.unwrap();
    }
    deliver.await.unwrap();
    engine.sync_account("acc").await.expect("full sync after the burst");
    assert!(opened > 0);
    assert_eq!(store.op_counts("acc").unwrap().pending, 0);
    let status = engine.statuses().into_iter().find(|s| s.account_id == "acc").unwrap();
    assert_eq!(status.error, None);

    // Clean up the burst messages.
    let ids: Vec<_> = store.list_messages(&inbox.id, 0, 1000).unwrap().into_iter().filter(|m| m.subject.starts_with("Burst ")).map(|m| m.remote_id).collect();
    for uid in ids {
        provider.delete_message("INBOX", &uid).await.unwrap();
    }
}

/// Names with spaces and quotes reach the server as one name.
#[tokio::test]
#[ignore]
async fn folder_names_are_quoted() {
    let (imap, _) = provider();
    let parent = format!("Projekt \"A\" {}", std::process::id());
    imap.create_folder(None, &parent).await.unwrap();
    imap.create_folder(Some(&parent), "Unter ordner").await.unwrap();
    let find = |list: Vec<ondura_mail_core::provider::RemoteFolder>, name: &str| list.into_iter().find(|f| f.name == name);
    let child = find(imap.list_folders().await.unwrap(), "Unter ordner").expect("created below its parent");
    assert_eq!(child.parent_remote_id.as_deref(), Some(parent.as_str()));
    imap.rename_folder(&child.remote_id, "Neuer name").await.unwrap();
    let child = find(imap.list_folders().await.unwrap(), "Neuer name").expect("renamed");
    assert_eq!(child.parent_remote_id.as_deref(), Some(parent.as_str()), "it stays where it is");
    imap.import_message(&child.remote_id, b"From: a@localhost\r\nSubject: \"Suche\" nach\r\n\r\nx\r\n", false).await.unwrap();
    assert_eq!(imap.search("\"Suche\" nach", 10).await.unwrap().len(), 1);
    imap.delete_folder(&child.remote_id).await.unwrap();
    imap.delete_folder(&parent).await.unwrap();
}
