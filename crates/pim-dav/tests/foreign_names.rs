//! Every request to a calendar server carries the user's password. Names in
//! an invitation, written by its sender, must not lead it anywhere else.

use std::sync::{Arc, Mutex};

use ondura_mail_core::model::Address;
use ondura_pim_core::{CollectionKind, PimProvider, RemoteCollection};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// A server that writes down the first line of every request and whether a
/// password came along.
async fn server() -> (String, Arc<Mutex<Vec<(String, bool)>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut buf = vec![0; 64 * 1024];
            let n = socket.read(&mut buf).await.unwrap_or(0);
            let text = String::from_utf8_lossy(&buf[..n]).into_owned();
            log.lock().unwrap().push((text.lines().next().unwrap_or_default().to_string(), text.to_lowercase().contains("authorization: basic")));
            let _ = socket.write_all(b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        }
    });
    (address, seen)
}

#[tokio::test]
async fn the_password_stays_with_the_server() {
    let (own, own_seen) = server().await;
    let (other, other_seen) = server().await;
    let dav = ondura_pim_dav::provider(&own, "me", "secret", Address::new(None, "me@example.com")).unwrap();
    let col = RemoteCollection { remote_id: "/dav/me/cal/".into(), kind: CollectionKind::Calendar, name: "Kalender".into(), color: None, read_only: false, is_default: true };
    let uids = [format!("{other}/x?"), other.trim_start_matches("http:").to_string() + "/x", "../../anna/cal/x".into(), "/anna/x".into(), "a?b#c".into(), "ordinary@example.com".into()];
    for uid in &uids {
        let ics = format!("BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:20270101T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
        dav.import_ics(&col, &ics).await.unwrap();
    }
    assert!(other_seen.lock().unwrap().is_empty(), "{:?}", other_seen.lock().unwrap());
    let seen = own_seen.lock().unwrap();
    assert_eq!(seen.len(), uids.len());
    for (line, password) in seen.iter() {
        let name = line.strip_prefix("PUT /dav/me/cal/").and_then(|l| l.strip_suffix(" HTTP/1.1")).unwrap_or_else(|| panic!("{line}"));
        assert!(*password && name.ends_with(".ics") && !name.contains(['/', '?', '#', '%']), "{line}");
    }
    assert!(seen[5].0.contains("/ordinary@example.com.ics "));
}
