//! Tasks over EWS against a running Ondura Server (ignored by default; see
//! `crates/mail-ondura/tests/server.rs` for the local instance):
//!
//! ```sh
//! cargo test -p ondura-mail-ews --test ondura_tasks -- --ignored
//! ```
//!
//! `ONDURA_SERVER_TEST_URL` and `ONDURA_SERVER_TEST_PASS` name another
//! address and password, as there.

use chrono::NaiveDate;
use ondura_mail_core::model::{Address, EwsConfig};
use ondura_mail_ews::EwsProvider;
use ondura_pim_core::provider::PimProvider;
use ondura_pim_core::{CollectionKind, Known, Task, TaskImportance};

fn provider() -> std::sync::Arc<EwsProvider> {
    let base = std::env::var("ONDURA_SERVER_TEST_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".into());
    let cfg = EwsConfig { url: format!("{base}/EWS/Exchange.asmx"), username: "test@example.com".into(), mailbox: None, product: Some("ondura-server".into()) };
    let password = std::env::var("ONDURA_SERVER_TEST_PASS").unwrap_or_else(|_| "secret".into());
    EwsProvider::new(cfg, Address::new(None, "test@example.com"), password)
}

#[tokio::test]
#[ignore]
async fn tasks_round_trip() {
    let p = provider();
    let cols = p.list_collections().await.unwrap();
    let col = cols.iter().find(|c| c.kind == CollectionKind::Tasks && c.is_default).expect("default task list");
    let title = format!("EWS-Aufgabe {}", chrono::Utc::now().timestamp_millis());
    let due = NaiveDate::from_ymd_opt(2026, 12, 24).unwrap();
    let task = Task { title: title.clone(), notes: "Geschenke kaufen".into(), due: Some(due), importance: TaskImportance::High, ..Default::default() };
    p.save_task(col, &task).await.unwrap();

    let list = p.sync_tasks(col, None, &Known::default()).await.unwrap().upserted;
    let mut got = list.into_iter().find(|t| t.title == title).expect("created");
    assert_eq!(got.notes, "Geschenke kaufen");
    assert_eq!(got.due, Some(due));
    assert_eq!(got.importance, TaskImportance::High);
    assert!(!got.completed);

    got.completed = true;
    got.completed_at = Some(chrono::Utc::now());
    got.due = None;
    got.title = format!("{title} (erledigt)");
    p.save_task(col, &got).await.unwrap();
    let again = p.sync_tasks(col, None, &Known::default()).await.unwrap().upserted.into_iter().find(|t| t.remote_id == got.remote_id).unwrap();
    assert!(again.completed);
    assert_eq!(again.due, None);
    assert!(again.title.ends_with("(erledigt)"));

    // Reopened.
    let mut open = again.clone();
    open.completed = false;
    p.save_task(col, &open).await.unwrap();
    let reopened = p.sync_tasks(col, None, &Known::default()).await.unwrap().upserted.into_iter().find(|t| t.remote_id == got.remote_id).unwrap();
    assert!(!reopened.completed);

    p.delete_task(col, &reopened).await.unwrap();
    assert!(!p.sync_tasks(col, None, &Known::default()).await.unwrap().upserted.iter().any(|t| t.remote_id == got.remote_id));
}
