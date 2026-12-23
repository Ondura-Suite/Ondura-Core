//! Microsoft Graph adapter against a mock Graph endpoint.

use std::collections::HashSet;
use std::sync::Arc;

use ondura_mail_core::model::{Address, FolderRole, OutgoingMessage, ResolvedAttachment};
use ondura_mail_core::provider::MailProvider;
use ondura_mail_core::smime::{Identity, set_identities};
use ondura_mail_core::{Error, MemorySecretStore, SecretStore};
use ondura_mail_graph::{GraphProvider, TokenResponse};
use serde_json::{Value, json};
use wiremock::matchers::{body_string_contains, header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn provider(server: &MockServer) -> Arc<GraphProvider> {
    let secrets: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::default());
    let p = GraphProvider::with_base_url("common".into(), "client".into(), secrets, "acc:rt".into(), format!("{}/v1.0", server.uri()));
    p.tokens()
        .store(&TokenResponse { access_token: "TOKEN".into(), refresh_token: Some("RT".into()), expires_in: 3600 })
        .await
        .unwrap();
    p
}

#[tokio::test]
async fn folders_delta_bodies_and_send() {
    let server = MockServer::start().await;
    let json_ok = |v: Value| ResponseTemplate::new(200).set_body_json(v);

    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders"))
        .and(header("Authorization", "Bearer TOKEN"))
        .respond_with(json_ok(json!({ "value": [
            { "id": "IN", "displayName": "Posteingang", "parentFolderId": "ROOT", "unreadItemCount": 2, "totalItemCount": 3, "childFolderCount": 1 },
            { "id": "SENT", "displayName": "Gesendete Elemente", "parentFolderId": "ROOT", "childFolderCount": 0 }
        ]})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/childFolders"))
        .respond_with(json_ok(json!({ "value": [ { "id": "SUB", "displayName": "Projekte", "parentFolderId": "IN", "childFolderCount": 0 } ]})))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1.0/$batch"))
        .and(body_string_contains("mailFolders/inbox"))
        .respond_with(json_ok(json!({ "responses": [
            { "id": "inbox", "status": 200, "body": { "id": "IN" } },
            { "id": "sentitems", "status": 200, "body": { "id": "SENT" } },
            { "id": "archive", "status": 404, "body": {} }
        ]})))
        .mount(&server)
        .await;

    // Delta: first page with nextLink, second with deltaLink.
    let next = format!("{}/v1.0/me/mailFolders/IN/messages/delta?$skiptoken=2", server.uri());
    let delta = format!("{}/v1.0/me/mailFolders/IN/messages/delta?$deltatoken=D1", server.uri());
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages/delta"))
        .and(query_param("$skiptoken", "2"))
        .respond_with(json_ok(json!({ "@odata.deltaLink": delta, "value": [
            { "id": "M2", "subject": "Zwei", "receivedDateTime": "2026-11-17T08:00:00Z", "isRead": true }
        ]})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages/delta"))
        .and(query_param("$deltatoken", "D1"))
        .respond_with(json_ok(json!({ "@odata.deltaLink": delta, "value": [ { "id": "M2", "@removed": { "reason": "deleted" } } ]})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages/delta"))
        .respond_with(json_ok(json!({ "@odata.nextLink": next, "value": [
            { "id": "M1", "subject": "Eins", "receivedDateTime": "2026-11-17T09:00:00Z", "isRead": false,
              "from": { "emailAddress": { "name": "Max", "address": "max@contoso.com" } }, "hasAttachments": true }
        ]})))
        .mount(&server)
        .await;

    // Bodies via $batch, with an inline image fetched separately.
    Mock::given(method("POST"))
        .and(path("/v1.0/$batch"))
        .and(body_string_contains("attachments($select"))
        .respond_with(json_ok(json!({ "responses": [
            { "id": "M1", "status": 200, "body": {
                "body": { "contentType": "html", "content": "<p>Hallo <img src=\"cid:logo\"></p>" },
                "attachments": [ { "id": "A1", "name": "logo.png", "contentType": "image/png", "size": 10, "isInline": true } ] } }
        ]})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/messages/M1/attachments/A1"))
        .respond_with(json_ok(json!({ "contentId": "logo", "contentType": "image/png", "contentBytes": "iVBORw0KGgo=" })))
        .mount(&server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1.0/me/sendMail"))
        .and(body_string_contains("\"contentBytes\":\"JVBERi0=\""))
        .respond_with(ResponseTemplate::new(202))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages"))
        .and(query_param("$orderby", "receivedDateTime desc"))
        .respond_with(json_ok(json!({ "value": [ { "id": "OLD", "subject": "Alt", "receivedDateTime": "2026-01-01T00:00:00Z" } ]})))
        .mount(&server)
        .await;

    let g = provider(&server).await;

    let folders = g.list_folders().await.unwrap();
    assert_eq!(folders.len(), 3);
    let inbox = folders.iter().find(|f| f.role == FolderRole::Inbox).unwrap();
    assert_eq!(inbox.unread_count, 2);
    assert_eq!(folders.iter().find(|f| f.remote_id == "SUB").unwrap().parent_remote_id.as_deref(), Some("IN"));
    assert_eq!(folders.iter().find(|f| f.remote_id == "SENT").unwrap().role, FolderRole::Sent);

    let changes = g.sync_folder(inbox, None).await.unwrap();
    assert!(changes.reset);
    assert_eq!(changes.upserted.len(), 2, "both delta pages are read");
    assert!(changes.new_state.as_deref().unwrap().contains("deltatoken=D1"));

    let again = g.sync_folder(inbox, changes.new_state.as_deref()).await.unwrap();
    assert!(!again.reset);
    assert_eq!(again.removed, vec!["M2".to_string()]);

    let bodies = g.fetch_bodies("IN", &["M1".into()]).await.unwrap();
    let html = bodies[0].1.body.html.clone().unwrap();
    assert!(html.contains("data:image/png;base64,iVBORw0KGgo="), "{html}");

    let msg = OutgoingMessage { to: vec![Address::new(None, "a@contoso.com")], subject: "Test".into(), body_html: "<p>x</p>".into(), ..Default::default() };
    let pdf = ResolvedAttachment { name: "a.pdf".into(), content_type: "application/pdf".into(), data: b"%PDF-".to_vec() };
    g.send(&msg, &[pdf]).await.unwrap();

    let older = g.fetch_older(inbox, &HashSet::new(), Some(chrono::Utc::now()), 50).await.unwrap();
    assert_eq!(older[0].remote_id, "OLD");
}

#[tokio::test]
async fn refreshes_token_after_401() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me"))
        .respond_with(ResponseTemplate::new(401).set_body_json(json!({ "error": { "message": "expired" } })))
        .mount(&server)
        .await;
    let g = provider(&server).await;
    // The refresh goes to login.microsoftonline.com, which is not reachable
    // here: the call must fail with an error, not hang or panic.
    let err = g.me().await.unwrap_err();
    assert!(matches!(err, ondura_mail_core::Error::Network(_) | ondura_mail_core::Error::Auth(_)), "{err:?}");
}

#[tokio::test]
async fn calendar_view_and_event_creation() {
    use ondura_pim_core::{CollectionKind, EventInput, PimEngine, PimStore};

    let server = MockServer::start().await;
    let json_ok = |v: Value| ResponseTemplate::new(200).set_body_json(v);
    Mock::given(method("GET"))
        .and(path("/v1.0/me/calendars"))
        .respond_with(json_ok(json!({ "value": [ { "id": "CAL", "name": "Kalender", "hexColor": "#0f6cbd", "canEdit": true, "isDefaultCalendar": true } ] })))
        .mount(&server)
        .await;
    Mock::given(method("GET")).and(path("/v1.0/me/contactFolders")).respond_with(json_ok(json!({ "value": [] }))).mount(&server).await;
    Mock::given(method("GET")).and(path("/v1.0/me/contacts")).respond_with(json_ok(json!({ "value": [] }))).mount(&server).await;
    Mock::given(method("GET")).and(path("/v1.0/me/todo/lists")).respond_with(ResponseTemplate::new(403)).mount(&server).await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/calendars/CAL/calendarView"))
        .and(|r: &wiremock::Request| r.headers.get("prefer").is_some_and(|v| v.to_str().unwrap_or("").contains("outlook.timezone=\"UTC\"")))
        .respond_with(json_ok(json!({ "value": [
            { "id": "E1", "subject": "Review", "start": { "dateTime": "2026-11-20T10:00:00.0000000" }, "end": { "dateTime": "2026-11-20T11:00:00.0000000" } },
            { "id": "E2", "subject": "Daily", "seriesMasterId": "M", "start": { "dateTime": "2026-11-21T08:00:00.0000000" }, "end": { "dateTime": "2026-11-21T08:15:00.0000000" } }
        ] })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1.0/$batch"))
        .and(body_string_contains("recurrence,start,end"))
        .respond_with(json_ok(json!({ "responses": [ { "id": "M", "status": 200, "body": {
            "recurrence": { "pattern": { "type": "daily", "interval": 1 }, "range": { "type": "noEnd", "startDate": "2026-11-01" } },
            "start": { "dateTime": "2026-11-01T08:00:00.0000000" } } } ] })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1.0/me/calendars/CAL/events"))
        .and(body_string_contains("\"subject\":\"Neu\""))
        .respond_with(json_ok(json!({ "id": "E3" })))
        .expect(1)
        .mount(&server)
        .await;

    let g = provider(&server).await;
    let engine = PimEngine::new(Arc::new(PimStore::open_in_memory().unwrap())).unwrap();
    engine.register("m365", g);
    engine.sync_account("m365").await.unwrap();
    let cols = engine.store().collections_of("m365").unwrap();
    assert!(cols.iter().any(|c| c.kind == CollectionKind::Calendar && c.is_default));
    assert!(!cols.iter().any(|c| c.kind == CollectionKind::Tasks), "no To Do without permission");
    let from = chrono::DateTime::parse_from_rfc3339("2026-11-19T00:00:00Z").unwrap().with_timezone(&chrono::Utc);
    let events = engine.store().events_between(from, from + chrono::Duration::days(5)).unwrap();
    assert_eq!(events.len(), 2);
    let daily = events.iter().find(|e| e.title == "Daily").unwrap();
    assert!(daily.is_recurring);
    assert_eq!(daily.recurrence.as_ref().unwrap().freq, ondura_pim_core::Freq::Daily);

    let cal = cols.iter().find(|c| c.kind == CollectionKind::Calendar).unwrap();
    let input = EventInput { title: "Neu".into(), start: from, end: from + chrono::Duration::hours(1), ..Default::default() };
    engine.create_event(&cal.id, &input).await.unwrap();
}

#[tokio::test]
async fn folder_wide_actions_use_batches() {
    let server = MockServer::start().await;
    let json_ok = |v: Value| ResponseTemplate::new(200).set_body_json(v);
    // Unread ids over two pages, all ids in one.
    let next = format!("{}/v1.0/me/mailFolders/IN/messages?page=2", server.uri());
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages"))
        .and(query_param("page", "2"))
        .respond_with(json_ok(json!({ "value": [ { "id": "U3" } ] })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages"))
        .and(query_param("$filter", "isRead eq false"))
        .respond_with(json_ok(json!({ "@odata.nextLink": next, "value": (1..=21).map(|i| json!({ "id": format!("U{i}") })).collect::<Vec<_>>() })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/OLD/messages"))
        .respond_with(json_ok(json!({ "value": [ { "id": "A" }, { "id": "B" } ] })))
        .mount(&server)
        .await;
    // The batch answers: one gone already (404), everything else fine.
    Mock::given(method("POST"))
        .and(path("/v1.0/$batch"))
        .respond_with(|r: &wiremock::Request| {
            let body: Value = serde_json::from_slice(&r.body).unwrap();
            let responses: Vec<Value> = body["requests"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
                .map(|(n, q)| json!({ "id": q["id"], "status": if n == 1 { 404 } else { 200 }, "body": {} }))
                .collect();
            ResponseTemplate::new(200).set_body_json(json!({ "responses": responses }))
        })
        .mount(&server)
        .await;

    let g = provider(&server).await;
    g.mark_folder_read("IN").await.unwrap();
    g.empty_folder("OLD", Some("TRASH")).await.unwrap();
    g.empty_folder("OLD", None).await.unwrap();

    let batches: Vec<Value> = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.url.path() == "/v1.0/$batch")
        .map(|r| serde_json::from_slice(&r.body).unwrap())
        .collect();
    assert_eq!(batches.len(), 4, "22 unread messages need two batches of at most 20");
    assert_eq!(batches[0]["requests"].as_array().unwrap().len(), 20);
    assert_eq!(batches[0]["requests"][0]["method"], "PATCH");
    assert_eq!(batches[0]["requests"][0]["url"], "/me/messages/U1");
    assert_eq!(batches[0]["requests"][0]["body"], json!({ "isRead": true }));
    assert_eq!(batches[1]["requests"].as_array().unwrap().len(), 2);
    assert_eq!(batches[2]["requests"][0]["url"], "/me/messages/A/move");
    assert_eq!(batches[2]["requests"][0]["body"], json!({ "destinationId": "TRASH" }));
    assert_eq!(batches[3]["requests"][1]["url"], "/me/messages/B/permanentDelete");
}

/// Graph takes the recipients of a MIME message from its header.
#[tokio::test]
async fn hidden_recipients_of_signed_and_encrypted_mail() {
    use base64::Engine;
    let server = MockServer::start().await;
    let json_ok = |v: Value| ResponseTemplate::new(200).set_body_json(v);
    Mock::given(method("GET")).and(path("/v1.0/me")).respond_with(json_ok(json!({ "displayName": "Niklas", "mail": "niklas@example.com", "userPrincipalName": "x" }))).mount(&server).await;
    Mock::given(method("POST")).and(path("/v1.0/me/sendMail")).and(header("Content-Type", "text/plain")).respond_with(ResponseTemplate::new(202)).mount(&server).await;
    Mock::given(method("POST")).and(path("/v1.0/me/messages")).and(header("Content-Type", "text/plain")).respond_with(json_ok(json!({ "id": "DRAFT" }))).mount(&server).await;
    let person = |n: &str| Identity::from_pkcs12(&std::fs::read(format!("{}/../smime/tests/fixtures/{n}.p12", env!("CARGO_MANIFEST_DIR"))).unwrap(), "geheim").unwrap();
    set_identities(vec![person("user-aes"), person("anna"), person("bert"), person("clara")]);
    let msg = OutgoingMessage {
        to: vec![Address::new(None, "anna@example.com")],
        bcc: vec![Address::new(None, "bert@example.com"), Address::new(None, "clara@example.com")],
        subject: "Vertraulich".into(),
        body_html: "<p>Streng geheim</p>".into(),
        sign: true,
        ..Default::default()
    };
    let g = provider(&server).await;
    g.send(&msg, &[]).await.unwrap();
    g.send(&OutgoingMessage { encrypt: true, ..msg.clone() }, &[]).await.unwrap();
    assert_eq!(g.save_draft(&OutgoingMessage { encrypt: true, ..msg }, &[]).await.unwrap().as_deref(), Some("DRAFT"));
    set_identities(Vec::new());

    let requests = server.received_requests().await.unwrap();
    let mime: Vec<String> = requests
        .iter()
        .filter(|r| r.method.as_str() == "POST")
        .map(|r| String::from_utf8(base64::engine::general_purpose::STANDARD.decode(&r.body).unwrap()).unwrap())
        .collect();
    let names = |m: &str| m.lines().take_while(|l| !l.is_empty()).filter(|l| l.contains("@example.com") && !l.starts_with("From:") && !l.starts_with("Message-ID:")).map(str::to_string).collect::<Vec<_>>();
    let all: Vec<_> = mime.iter().map(|m| names(m)).collect();
    assert_eq!(
        all,
        [
            vec!["To: anna@example.com", "Bcc: bert@example.com,", " clara@example.com"],
            vec!["Bcc: bert@example.com"],
            vec!["Bcc: clara@example.com"],
            vec!["To: anna@example.com"],
            vec!["To: anna@example.com", "Bcc: bert@example.com, clara@example.com"],
        ]
    );
    assert!(mime[0].contains("Streng geheim") && mime[1..].iter().all(|m| !m.contains("Streng geheim")));
}

/// Large mails wait until they are opened, one that can't be read doesn't
/// stop the others.
#[tokio::test]
async fn bodies_ahead_have_limits() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1.0/$batch"))
        .respond_with(|r: &wiremock::Request| {
            let body: Value = serde_json::from_slice(&r.body).unwrap();
            let answer = |q: &Value| {
                let id = q["id"].as_str().unwrap();
                let size = if id == "BIG" { 41 << 20 } else { 2000 };
                let body = if q["url"].as_str().unwrap().contains("singleValueExtendedProperties") {
                    json!({ "id": id, "singleValueExtendedProperties": [ { "id": "Integer 0xe08", "value": size.to_string() } ] })
                } else {
                    let attachments = if id == "SMIME" { json!([ { "id": "A", "name": "smime.p7m", "size": 5 } ]) } else { json!([]) };
                    json!({ "body": { "contentType": "html", "content": id }, "attachments": attachments })
                };
                json!({ "id": id, "status": 200, "body": body })
            };
            let responses: Vec<Value> = body["requests"].as_array().unwrap().iter().map(answer).collect();
            ResponseTemplate::new(200).set_body_json(json!({ "responses": responses }))
        })
        .mount(&server)
        .await;
    Mock::given(method("GET")).and(path("/v1.0/me/messages/SMIME/$value")).respond_with(ResponseTemplate::new(500)).mount(&server).await;
    let g = provider(&server).await;
    let bodies = g.fetch_bodies("IN", &["A".into(), "BIG".into(), "SMIME".into(), "B".into()]).await.unwrap();
    assert_eq!(bodies.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["A", "B"]);
}

/// The address of the next page comes with an answer: the token stays with
/// the server it is for.
#[tokio::test]
async fn the_token_goes_to_no_other_server() {
    let server = MockServer::start().await;
    let other = MockServer::start().await;
    let elsewhere = format!("{}/v1.0/me/mailFolders/IN/messages/delta?$skiptoken=2", other.uri());
    Mock::given(method("GET"))
        .and(path("/v1.0/me/mailFolders/IN/messages/delta"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "@odata.nextLink": elsewhere, "value": [] })))
        .mount(&server)
        .await;
    let inbox = ondura_mail_core::provider::RemoteFolder { remote_id: "IN".into(), name: "Inbox".into(), parent_remote_id: None, role: FolderRole::Inbox, unread_count: 0, total_count: 0, selectable: true };
    let g = provider(&server).await;
    assert!(matches!(g.sync_folder(&inbox, None).await, Err(Error::Protocol(_))));
    assert!(matches!(g.sync_folder(&inbox, Some(&elsewhere)).await, Err(Error::Protocol(_))));
    assert!(other.received_requests().await.unwrap().is_empty());
}
