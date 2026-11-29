//! Collaborative documents of an Ondura Server (`/collab`, see the server's
//! docs/collab.md): pages of shared notebooks and documents of its
//! libraries. Their text is Markdown, edited by everyone at once over a
//! WebSocket with operational transformation.
//!
//! [`get`] reads a document over REST. [`set`] writes a whole new text: it
//! joins the document's WebSocket, takes the current revision and text,
//! sends one operation from that text to the new one and waits until the
//! server confirms it. The server transforms the operation over anything
//! others committed meanwhile, so their edits are kept.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use futures::{SinkExt, StreamExt};
use ondura_mail_core::{Error, Result};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

use super::{CLIENT_HEADER, CLIENT_NAME};

/// A document as the REST API gives it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub name: String,
    pub revision: i64,
    pub content: String,
    pub can_write: bool,
}

fn auth(username: &str, password: &str) -> String {
    format!("Basic {}", B64.encode(format!("{username}:{password}")))
}

/// The document `id` (REST, `GET /collab/api/docs/<id>`).
pub async fn get(http: &reqwest::Client, origin: &str, username: &str, password: &str, id: i64) -> Result<Document> {
    let resp = http
        .get(format!("{origin}/collab/api/docs/{id}"))
        .header("Authorization", auth(username, password))
        .header(CLIENT_HEADER, CLIENT_NAME)
        .send()
        .await
        .map_err(|e| Error::Network(e.to_string()))?;
    match resp.status().as_u16() {
        401 => return Err(Error::Auth("collab".into())),
        404 => return Err(Error::NotFound(format!("document {id}"))),
        s if s >= 400 => return Err(Error::Other(format!("HTTP {s}"))),
        _ => {}
    }
    let v: Value = resp.json().await.map_err(|e| Error::Other(e.to_string()))?;
    Ok(Document {
        name: v["name"].as_str().unwrap_or_default().to_string(),
        revision: v["revision"].as_i64().unwrap_or(0),
        content: v["content"].as_str().unwrap_or_default().to_string(),
        can_write: v["canWrite"].as_bool().unwrap_or(false),
    })
}

/// The operation that turns `old` into `new`: keep the common start and
/// end, insert the middle of `new`, delete the middle of `old`. Lengths
/// count UTF-16 units, as the server and browsers do.
pub fn operation(old: &str, new: &str) -> Vec<Value> {
    let a: Vec<u16> = old.encode_utf16().collect();
    let b: Vec<u16> = new.encode_utf16().collect();
    let mut start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    // Never split a surrogate pair.
    if start > 0 && (0xD800..0xDC00).contains(&a[start - 1]) {
        start -= 1;
    }
    let mut end = a[start..].iter().rev().zip(b[start..].iter().rev()).take_while(|(x, y)| x == y).count();
    if end > 0 && (0xDC00..0xE000).contains(&a[a.len() - end]) {
        end -= 1;
    }
    let mut op = Vec::new();
    if start > 0 {
        op.push(json!(start));
    }
    let inserted = String::from_utf16_lossy(&b[start..b.len() - end]);
    if !inserted.is_empty() {
        op.push(json!(inserted));
    }
    let removed = a.len() - start - end;
    if removed > 0 {
        op.push(json!(-(removed as i64)));
    }
    if end > 0 {
        op.push(json!(end));
    }
    op
}

/// Writes `content` as the document's whole text; returns the new revision.
pub async fn set(origin: &str, username: &str, password: &str, id: i64, content: &str) -> Result<i64> {
    let ws_url = format!("{}/collab/ws?doc={id}", origin.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1));
    let url = reqwest::Url::parse(&ws_url).map_err(|e| Error::Other(e.to_string()))?;
    let host = url.host_str().ok_or_else(|| Error::Other("no host".into()))?.to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let mut req = ws_url.as_str().into_client_request().map_err(|e| Error::Other(e.to_string()))?;
    req.headers_mut().insert("Authorization", HeaderValue::from_str(&auth(username, password)).map_err(|e| Error::Other(e.to_string()))?);
    req.headers_mut().insert(CLIENT_HEADER, HeaderValue::from_static(CLIENT_NAME));
    let tcp = tokio::time::timeout(Duration::from_secs(20), TcpStream::connect((host.as_str(), port)))
        .await
        .map_err(|_| Error::Network("connection timed out".into()))??;
    let refused = |e: tokio_tungstenite::tungstenite::Error| match e {
        tokio_tungstenite::tungstenite::Error::Http(r) if r.status().as_u16() == 401 => Error::Auth("collab".into()),
        tokio_tungstenite::tungstenite::Error::Http(r) if r.status().as_u16() == 404 => Error::NotFound(format!("document {id}")),
        other => Error::Network(other.to_string()),
    };
    let work = async {
        if url.scheme() == "wss" {
            let name = rustls::pki_types::ServerName::try_from(host.clone()).map_err(|e| Error::Network(e.to_string()))?;
            let tls = tokio_rustls::TlsConnector::from(ondura_mail_core::net::tls_client_config()).connect(name, tcp).await?;
            let (ws, _) = tokio_tungstenite::client_async(req, tls).await.map_err(refused)?;
            exchange(ws, content).await
        } else {
            let (ws, _) = tokio_tungstenite::client_async(req, tcp).await.map_err(refused)?;
            exchange(ws, content).await
        }
    };
    tokio::time::timeout(Duration::from_secs(30), work).await.map_err(|_| Error::Network("the document did not answer".into()))?
}

async fn exchange<S>(mut ws: tokio_tungstenite::WebSocketStream<S>, content: &str) -> Result<i64>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let init = loop {
        let m = recv(&mut ws).await?;
        if m["type"] == "init" {
            break m;
        }
    };
    if !init["write"].as_bool().unwrap_or(false) {
        let _ = ws.close(None).await;
        return Err(Error::Other("read-only document".into()));
    }
    let rev = init["rev"].as_i64().unwrap_or(0);
    let op = operation(init["content"].as_str().unwrap_or_default(), content);
    if op.is_empty() || (op.len() == 1 && op[0].is_number()) {
        let _ = ws.close(None).await;
        return Ok(rev);
    }
    ws.send(Message::Text(json!({ "type": "op", "rev": rev, "op": op }).to_string().into())).await.map_err(|e| Error::Network(e.to_string()))?;
    let done = loop {
        let m = recv(&mut ws).await?;
        match m["type"].as_str() {
            Some("ack") => break m["rev"].as_i64().unwrap_or(rev + 1),
            Some("error") => return Err(Error::Other(m["message"].as_str().unwrap_or("rejected").to_string())),
            _ => {}
        }
    };
    let _ = ws.close(None).await;
    Ok(done)
}

/// The next JSON message of the document.
async fn recv<S>(ws: &mut tokio_tungstenite::WebSocketStream<S>) -> Result<Value>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        match ws.next().await {
            None => return Err(Error::Network("the document closed the connection".into())),
            Some(Err(e)) => return Err(Error::Network(e.to_string())),
            Some(Ok(Message::Text(t))) => return serde_json::from_str::<Value>(&t).map_err(|e| Error::Other(e.to_string())),
            Some(Ok(_)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::operation;
    use serde_json::json;

    #[test]
    fn operations_keep_what_is_the_same() {
        assert_eq!(operation("Hallo Welt", "Hallo schöne Welt"), vec![json!(6), json!("schöne "), json!(4)]);
        assert_eq!(operation("abc", "abc"), vec![json!(3)]);
        assert_eq!(operation("abc", ""), vec![json!(-3)]);
        assert_eq!(operation("", "x"), vec![json!("x")]);
        assert_eq!(operation("a😀b", "a😃b"), vec![json!(1), json!("😃"), json!(-2), json!(1)]);
        assert_eq!(operation("ab", "axb"), vec![json!(1), json!("x"), json!(1)]);
    }

    /// Against a running Ondura Server with a document 1
    /// (`ONDURA_SERVER_TEST=http://127.0.0.1:8080:user@example.com:password`).
    #[tokio::test]
    #[ignore]
    async fn writes_a_document() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (origin, user) = rest.rsplit_once(':').unwrap();
        let http = crate::http_client();
        let text = format!("# Hallo\n\nGeändert {}", std::process::id());
        let rev = super::set(origin, user, password, 1, &text).await.unwrap();
        let doc = super::get(&http, origin, user, password, 1).await.unwrap();
        assert_eq!(doc.content, text);
        assert_eq!(doc.revision, rev);
    }
}
