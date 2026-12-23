//! Servers without the client API are used through the fallback (EWS); and
//! what goes to a (mock) server with it.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use ondura_mail_core::model::{Address, FolderRole, OutgoingMessage, ResolvedAttachment};
use ondura_mail_core::provider::{FetchedBody, FolderChanges, MailProvider, RemoteFolder, RemoteMessage};
use ondura_mail_core::smime::{Identity, set_identities};
use ondura_mail_core::{Error, Result};
use ondura_mail_ondura::OnduraProvider;
use serde_json::json;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[derive(Default)]
struct Fallback(AtomicUsize);

#[async_trait]
impl MailProvider for Fallback {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(vec![RemoteFolder { remote_id: "AAMk".into(), name: "Inbox".into(), parent_remote_id: None, role: FolderRole::Inbox, unread_count: 0, total_count: 0, selectable: true }])
    }
    async fn sync_folder(&self, _: &RemoteFolder, _: Option<&str>) -> Result<FolderChanges> {
        unimplemented!()
    }
    async fn fetch_body(&self, _: &str, _: &str) -> Result<FetchedBody> {
        unimplemented!()
    }
    async fn fetch_older(&self, _: &RemoteFolder, _: &HashSet<String>, _: Option<chrono::DateTime<chrono::Utc>>, _: usize) -> Result<Vec<RemoteMessage>> {
        unimplemented!()
    }
    async fn fetch_attachment(&self, _: &str, _: &str, _: &str) -> Result<Vec<u8>> {
        unimplemented!()
    }
    async fn set_flags(&self, _: &str, _: &str, _: Option<bool>, _: Option<bool>) -> Result<()> {
        unimplemented!()
    }
    async fn mark_folder_read(&self, _: &str) -> Result<()> {
        unimplemented!()
    }
    async fn empty_folder(&self, _: &str, _: Option<&str>) -> Result<()> {
        unimplemented!()
    }
    async fn move_message(&self, _: &str, _: &str, _: &str) -> Result<Option<String>> {
        unimplemented!()
    }
    async fn delete_message(&self, _: &str, _: &str) -> Result<()> {
        unimplemented!()
    }
    async fn send(&self, _: &OutgoingMessage, _: &[ResolvedAttachment]) -> Result<()> {
        unimplemented!()
    }
    async fn save_draft(&self, _: &OutgoingMessage, _: &[ResolvedAttachment]) -> Result<Option<String>> {
        unimplemented!()
    }
}

#[tokio::test]
async fn older_server_uses_ews() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/api/v1/identity")).respond_with(ResponseTemplate::new(404)).mount(&server).await;
    let fallback = Arc::new(Fallback::default());
    let p = OnduraProvider::new(&format!("{}/EWS/Exchange.asmx", server.uri()), "u", "p", Address::new(None, "u@x"), fallback.clone());
    assert!(!p.native().await.unwrap());
    assert_eq!(p.list_folders().await.unwrap()[0].remote_id, "AAMk");
    assert_eq!(fallback.0.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn unreachable_server_decides_nothing() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/api/v1/identity")).respond_with(ResponseTemplate::new(503)).mount(&server).await;
    let fallback = Arc::new(Fallback::default());
    let p = OnduraProvider::new(&server.uri(), "u", "p", Address::new(None, "u@x"), fallback.clone());
    // A temporary error is reported and asked again next time.
    assert!(matches!(p.list_folders().await, Err(Error::Network(_))));
    assert_eq!(fallback.0.load(Ordering::SeqCst), 0);
    server.reset().await;
    Mock::given(method("GET")).and(path("/api/v1/identity")).respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "api": "ondura-client" }))).mount(&server).await;
    assert!(p.native().await.unwrap());
}

/// A server with the client API, and the adapter for it.
async fn native() -> (MockServer, Arc<OnduraProvider>) {
    let server = MockServer::start().await;
    let identity = serde_json::json!({ "api": "ondura-client", "features": ["sendAt"] });
    Mock::given(method("GET")).and(path("/api/v1/identity")).respond_with(ResponseTemplate::new(200).set_body_json(identity)).mount(&server).await;
    let p = OnduraProvider::new(&server.uri(), "u", "p", Address::new(None, "niklas@example.com"), Arc::new(Fallback::default()));
    (server, p)
}

async fn posted(server: &MockServer, to: &str) -> Vec<serde_json::Value> {
    server.received_requests().await.unwrap().iter().filter(|r| r.url.path() == to).map(|r| serde_json::from_slice(&r.body).unwrap()).collect()
}

/// Everybody who gets an encrypted message sees whom it is encrypted for.
#[tokio::test]
async fn hidden_recipients_get_their_own_copy() {
    let (server, p) = native().await;
    let done = |v| ResponseTemplate::new(200).set_body_json(v);
    Mock::given(path("/api/v1/submit")).respond_with(done(serde_json::json!({ "scheduled": 1 }))).mount(&server).await;
    Mock::given(path("/api/v1/import")).respond_with(done(serde_json::json!({ "id": 7 }))).mount(&server).await;
    Mock::given(path("/api/v1/me")).respond_with(done(serde_json::json!({ "folders": [ { "id": 3, "name": "Drafts", "role": "drafts", "class": "mail" } ] }))).mount(&server).await;
    let person = |n: &str| Identity::from_pkcs12(&std::fs::read(format!("{}/../smime/tests/fixtures/{n}.p12", env!("CARGO_MANIFEST_DIR"))).unwrap(), "geheim").unwrap();
    set_identities(vec![person("user-aes"), person("anna"), person("bert"), person("clara")]);
    let msg = OutgoingMessage {
        to: vec![Address::new(None, "anna@example.com")],
        bcc: vec![Address::new(None, "bert@example.com"), Address::new(None, "clara@example.com")],
        subject: "Vertraulich".into(),
        body_html: "<p>Streng geheim</p>".into(),
        ..Default::default()
    };
    let encrypted = OutgoingMessage { encrypt: true, ..msg.clone() };
    p.send(&msg, &[]).await.unwrap();
    p.send(&encrypted, &[]).await.unwrap();
    // Several messages can't be taken back as one: they wait here.
    assert!(p.send_later(&msg, &[], i64::MAX).await.unwrap());
    assert!(!p.send_later(&encrypted, &[], i64::MAX).await.unwrap());
    p.save_draft(&encrypted, &[]).await.unwrap();
    set_identities(Vec::new());

    let sent: Vec<_> = posted(&server, "/api/v1/submit").await.into_iter().map(|b| (b["recipients"].clone(), b["saveCopy"].as_bool().unwrap())).collect();
    let all = serde_json::json!(["anna@example.com", "bert@example.com", "clara@example.com"]);
    assert_eq!(
        sent,
        [
            (all.clone(), true),
            (serde_json::json!(["bert@example.com"]), false),
            (serde_json::json!(["clara@example.com"]), false),
            (serde_json::json!(["anna@example.com"]), true),
            (all, true),
        ]
    );
    let draft = posted(&server, "/api/v1/import").await.remove(0);
    use base64::Engine;
    let draft = String::from_utf8(base64::engine::general_purpose::STANDARD.decode(draft["mime"].as_str().unwrap()).unwrap()).unwrap();
    assert!(draft.contains("smime.p7m") && draft.contains("Bcc: bert@example.com, clara@example.com") && !draft.contains("geheim"), "{draft}");
}

/// Large mails wait until they are opened, one that can't be read doesn't
/// stop the others.
#[tokio::test]
async fn bodies_ahead_have_limits() {
    let (server, p) = native().await;
    let raw = |id: i64| Mock::given(method("GET")).and(path(format!("/api/v1/message/{id}/raw")));
    raw(1).respond_with(ResponseTemplate::new(200).set_body_bytes(b"Subject: a\r\n\r\neins".to_vec())).mount(&server).await;
    raw(2).respond_with(ResponseTemplate::new(200).set_body_bytes(vec![b'x'; (40 << 20) + 1])).mount(&server).await;
    raw(3).respond_with(ResponseTemplate::new(404)).mount(&server).await;
    raw(4).respond_with(ResponseTemplate::new(200).set_body_bytes(b"Subject: b\r\n\r\nvier".to_vec())).mount(&server).await;
    let bodies = p.fetch_bodies("5", &["1".into(), "2".into(), "3".into(), "4".into()]).await.unwrap();
    assert_eq!(bodies.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["1", "4"]);
}

/// A folder the server doesn't empty is given up, not asked forever.
#[tokio::test]
async fn emptying_a_folder_ends() {
    let (server, p) = native().await;
    let list = serde_json::json!({ "messages": [ { "id": 1 }, { "id": 2 } ] });
    Mock::given(path("/api/v1/messages")).respond_with(ResponseTemplate::new(200).set_body_json(list)).mount(&server).await;
    Mock::given(path("/api/v1/bulk")).respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).mount(&server).await;
    tokio::time::timeout(std::time::Duration::from_secs(20), p.empty_folder("5", Some("6"))).await.expect("it ends").unwrap();
    assert_eq!(posted(&server, "/api/v1/bulk").await.len(), 1);
}

/// A server that answers `/sync` with the given pieces, each for the place it
/// goes on from, and has one message.
async fn feeding(pieces: &[(i64, serde_json::Value)]) -> (MockServer, Arc<OnduraProvider>) {
    let server = MockServer::start().await;
    let get = |to: &str| Mock::given(method("GET")).and(path(to));
    let json = |v: serde_json::Value| ResponseTemplate::new(200).set_body_json(v);
    get("/api/v1/identity").respond_with(json(json!({ "api": "ondura-client", "features": [] }))).mount(&server).await;
    for (since, piece) in pieces {
        get("/api/v1/sync").and(query_param("since", since.to_string())).respond_with(json(piece.clone())).mount(&server).await;
    }
    let list = json!({ "messages": [{ "id": 31, "folder": 3, "kind": "mail", "subject": "Noch da", "date": 1_764_000_000 }] });
    get("/api/v1/messages").respond_with(json(list)).mount(&server).await;
    let p = OnduraProvider::new(&server.uri(), "u", "p", Address::new(None, "u@x"), Arc::new(Fallback::default()));
    (server, p)
}

fn folder(id: i64) -> RemoteFolder {
    RemoteFolder { remote_id: id.to_string(), name: "Projekt".into(), parent_remote_id: None, role: FolderRole::Other, unread_count: 0, total_count: 0, selectable: true }
}

fn ids(c: &FolderChanges) -> Vec<String> {
    let mut ids: Vec<_> = c.upserted.iter().map(|m| m.remote_id.clone()).collect();
    ids.sort();
    ids
}

#[tokio::test]
async fn pieces_of_a_feed_are_put_together() {
    let add = |id: i64, folder: i64| json!({ "type": "add", "folder": folder, "item": { "id": id, "folderId": folder, "kind": "mail", "received": 1_764_000_000 } });
    let (_server, p) = feeding(&[
        (5, json!({ "modseq": 8, "more": true, "reset": false, "changes": [add(1, 3), { "type": "delete", "id": 2, "modseq": 8 }] })),
        // Moved from folder 4 to folder 3.
        (8, json!({ "modseq": 11, "more": true, "reset": false, "changes": [{ "type": "delete", "id": 7, "modseq": 11 }, add(7, 3)] })),
        (11, json!({ "modseq": 12, "more": false, "reset": false, "changes": [add(9, 4)] })),
    ])
    .await;
    let c = p.sync_folder(&folder(3), Some("modseq:5")).await.unwrap();
    let mut removed = c.removed.clone();
    removed.sort();
    assert_eq!((ids(&c), removed, c.reset), (vec!["1".to_string(), "7".into()], vec!["2".to_string(), "9".into()], false));
    assert_eq!(c.new_state.as_deref(), Some("modseq:12"));
    assert_eq!(ids(&p.sync_folder(&folder(4), Some("modseq:5")).await.unwrap()), ["9"]);
}

/// A server that goes round in circles is asked once more, and that's it.
#[tokio::test]
async fn a_feed_goes_forward() {
    let (_server, p) = feeding(&[(5, json!({ "modseq": 8, "more": true, "changes": [] })), (8, json!({ "modseq": 8, "more": true, "changes": [] }))]).await;
    assert_eq!(p.sync_folder(&folder(3), Some("modseq:5")).await.unwrap().new_state.as_deref(), Some("modseq:8"));
}

#[tokio::test]
async fn a_folder_starts_over_when_the_server_says_so() {
    let (_server, p) = feeding(&[(5, json!({ "modseq": 90, "more": true, "reset": true, "changes": [] })), (i64::MAX, json!({ "modseq": 100, "more": false, "reset": false, "changes": [] }))]).await;
    let c = p.sync_folder(&folder(3), Some("modseq:5")).await.unwrap();
    assert_eq!((ids(&c), c.reset, c.new_state.as_deref()), (vec!["31".to_string()], true, Some("modseq:100")));
}
