//! Files and libraries of an Ondura account for the office apps (open,
//! save, versions, share links), the counterpart of OneDrive in `cloud.rs`.
//!
//! The server's file API is the web app's (`docs/cloud.md` of the server),
//! reached through `/api/v1/cloud/…`. Uploading a file of the same name
//! into a folder replaces it and keeps the old contents as a version, so an
//! item id in a cloud path carries its folder: `<item>@<folder>` (the
//! folder is empty at the top of a drive). Collaborative documents
//! (`doc` items) are the web app's own format and are left out here.

use chrono::{TimeZone, Utc};
use ondura_mail_graph::drive::{DriveInfo, DriveItem, DriveVersion};
use serde_json::{Value, json};

use crate::ondura_account::{Request, query, request};

type CmdResult<T> = Result<T, String>;

/// `(item, folder)` of an id `<item>@<folder>`.
fn split(id: &str) -> (&str, Option<&str>) {
    match id.split_once('@') {
        Some((item, folder)) => (item, Some(folder).filter(|f| !f.is_empty())),
        None => (id, None),
    }
}

fn iso(ts: Option<i64>) -> Option<String> {
    ts.and_then(|t| Utc.timestamp_opt(t, 0).single()).map(|d| d.to_rfc3339())
}

/// A drive item of the server as the office apps see it. Shared documents
/// of the web app get the id `doc:<doc>:<item>@<folder>`: the office apps
/// hand them to Ondura Sites, which edits them.
fn item(v: &Value, drive: &str) -> Option<DriveItem> {
    let kind = v["kind"].as_str().unwrap_or("file");
    let id = v["id"].as_i64()?;
    let parent = v["parent"].as_i64().map(|p| p.to_string()).unwrap_or_default();
    let id = match (kind, v["doc"].as_i64()) {
        ("doc", Some(doc)) => format!("doc:{doc}:{id}"),
        ("doc", None) => return None,
        _ => id.to_string(),
    };
    let drive = v["driveId"].as_i64().or(v["drive"].as_i64()).map(|d| d.to_string()).unwrap_or_else(|| drive.to_string());
    Some(DriveItem {
        id: format!("{id}@{parent}"),
        drive_id: drive,
        name: v["name"].as_str().unwrap_or_default().to_string(),
        folder: kind == "folder",
        size: v["size"].as_u64().unwrap_or(0),
        modified: iso(v["updated"].as_i64()),
        modified_by: None,
        web_url: None,
        child_count: None,
    })
}

fn items(v: &Value, drive: &str) -> Vec<DriveItem> {
    v["items"].as_array().map(|a| a.iter().filter_map(|i| item(i, drive)).collect()).unwrap_or_default()
}

fn req(key: &str) -> CmdResult<(crate::ondura_account::OnduraAccount, String)> {
    request(key)
}

/// The personal drive first, then the libraries.
pub async fn locations(key: &str) -> CmdResult<Vec<DriveInfo>> {
    let (a, pw) = req(key)?;
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/drives", "", None).await?;
    Ok(v["drives"]
        .as_array()
        .map(|d| {
            d.iter()
                .filter_map(|d| {
                    let personal = d["kind"].as_str() == Some("personal");
                    Some(DriveInfo {
                        id: d["id"].as_i64()?.to_string(),
                        name: if personal { ondura_i18n::tr!("Meine Dateien") } else { d["name"].as_str().unwrap_or_default().to_string() },
                        site: (!personal).then(|| "Ondura".to_string()),
                        web_url: Some(format!("{}/files", a.server)),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub async fn children(key: &str, drive: &str, folder: Option<&str>) -> CmdResult<Vec<DriveItem>> {
    let (a, pw) = req(key)?;
    let mut q = vec![("drive", drive.to_string())];
    if let Some(f) = folder {
        q.push(("parent", split(f).0.to_string()));
    }
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/items", &query(&q), None).await?;
    Ok(items(&v, drive))
}

pub async fn recent(key: &str) -> CmdResult<Vec<DriveItem>> {
    let (a, pw) = req(key)?;
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/recent", "limit=50", None).await?;
    Ok(items(&v, ""))
}

pub async fn search(key: &str, text: &str) -> CmdResult<Vec<DriveItem>> {
    let (a, pw) = req(key)?;
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/search", &query(&[("q", text.to_string())]), None).await?;
    Ok(items(&v, ""))
}

/// Library folders shared with the account (documents of the web app are
/// left out).
pub async fn shared_with_me(key: &str) -> CmdResult<Vec<DriveItem>> {
    let (a, pw) = req(key)?;
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/shared-with-me", "", None).await?;
    Ok(v["items"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter(|i| i["kind"].as_str() == Some("folder"))
                .filter_map(|i| {
                    Some(DriveItem {
                        id: format!("{}@", i["item"].as_i64()?),
                        drive_id: i["drive"].as_i64()?.to_string(),
                        name: i["name"].as_str().unwrap_or_default().to_string(),
                        folder: true,
                        size: 0,
                        modified: iso(i["updated"].as_i64()),
                        modified_by: i["owner"].as_str().map(str::to_string),
                        web_url: None,
                        child_count: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub async fn create_folder(key: &str, drive: &str, parent: Option<&str>, name: &str) -> CmdResult<DriveItem> {
    let (a, pw) = req(key)?;
    let parent_id = parent.map(|p| split(p).0.parse::<i64>().map_err(|e| e.to_string())).transpose()?;
    let v = Request { account: &a, password: pw }.json("POST", "/cloud/folder", "", Some(&json!({ "drive": drive.parse::<i64>().map_err(|e| e.to_string())?, "parent": parent_id, "name": name, "existing": true }))).await?;
    let id = v["id"].as_i64().ok_or("no id")?;
    Ok(DriveItem {
        id: format!("{id}@{}", parent_id.map(|p| p.to_string()).unwrap_or_default()),
        drive_id: drive.to_string(),
        name: name.to_string(),
        folder: true,
        size: 0,
        modified: None,
        modified_by: None,
        web_url: None,
        child_count: Some(0),
    })
}

pub async fn child_by_name(key: &str, drive: &str, folder: Option<&str>, name: &str) -> CmdResult<Option<DriveItem>> {
    Ok(children(key, drive, folder).await?.into_iter().find(|i| i.name.eq_ignore_ascii_case(name)))
}

/// Uploads `data` as `name` into the folder (replacing a file of that name).
async fn put(key: &str, drive: &str, folder: Option<&str>, name: &str, data: Vec<u8>) -> CmdResult<DriveItem> {
    let (a, pw) = req(key)?;
    let mut q = vec![("drive", drive.to_string()), ("name", name.to_string())];
    if let Some(f) = folder {
        q.push(("parent", f.to_string()));
    }
    let ct = mime_guess(name);
    let size = data.len() as u64;
    let v = Request { account: &a, password: pw }.upload("/cloud/upload", &query(&q), ct, data).await?;
    let id = v["id"].as_i64().ok_or_else(|| v["error"].as_str().unwrap_or("upload failed").to_string())?;
    Ok(DriveItem {
        id: format!("{id}@{}", folder.unwrap_or_default()),
        drive_id: drive.to_string(),
        name: name.to_string(),
        folder: false,
        size,
        modified: iso(Some(Utc::now().timestamp())),
        modified_by: None,
        web_url: None,
        child_count: None,
    })
}

/// A new, empty file to save into.
pub async fn create(key: &str, drive: &str, folder: Option<&str>, name: &str) -> CmdResult<DriveItem> {
    put(key, drive, folder.map(|f| split(f).0), name, Vec::new()).await
}

pub async fn download(key: &str, item_id: &str) -> CmdResult<Vec<u8>> {
    let (a, pw) = req(key)?;
    let (_, data) = Request { account: &a, password: pw }.bytes(&format!("/cloud/download/{}", split(item_id).0), "").await?;
    Ok(data)
}

pub async fn upload(key: &str, drive: &str, item_id: &str, name: &str, data: Vec<u8>) -> CmdResult<()> {
    put(key, drive, split(item_id).1, name, data).await.map(|_| ())
}

/// The item as it is now (found in its folder).
pub async fn info(key: &str, drive: &str, item_id: &str) -> CmdResult<DriveItem> {
    let (id, folder) = split(item_id);
    children(key, drive, folder)
        .await?
        .into_iter()
        .find(|i| split(&i.id).0 == id)
        .ok_or_else(|| ondura_i18n::tr!("Die Datei wurde auf dem Ondura Server nicht gefunden (gelöscht oder verschoben?)."))
}

pub async fn versions(key: &str, item_id: &str) -> CmdResult<Vec<DriveVersion>> {
    let (a, pw) = req(key)?;
    let v = Request { account: &a, password: pw }.json("GET", "/cloud/versions", &query(&[("item", split(item_id).0.to_string())]), None).await?;
    Ok(v["versions"]
        .as_array()
        .map(|l| l.iter().filter_map(|x| Some(DriveVersion { id: x["id"].as_i64()?.to_string(), modified: iso(x["created"].as_i64()), modified_by: x["by"].as_str().map(str::to_string), size: x["size"].as_u64().unwrap_or(0) })).collect())
        .unwrap_or_default())
}

pub async fn restore_version(key: &str, item_id: &str, version: &str) -> CmdResult<()> {
    let (a, pw) = req(key)?;
    let item: i64 = split(item_id).0.parse().map_err(|e: std::num::ParseIntError| e.to_string())?;
    let version: i64 = version.parse().map_err(|e: std::num::ParseIntError| e.to_string())?;
    Request { account: &a, password: pw }.json("POST", "/cloud/version/restore", "", Some(&json!({ "item": item, "version": version }))).await.map(|_| ())
}

pub async fn version_content(key: &str, version: &str) -> CmdResult<Vec<u8>> {
    let (a, pw) = req(key)?;
    let (_, data) = Request { account: &a, password: pw }.bytes("/cloud/version/download", &query(&[("version", version.to_string())])).await?;
    Ok(data)
}

/// A share link (view or edit) that opens in the browser, also for guests.
pub async fn share_link(key: &str, item_id: &str, edit: bool) -> CmdResult<String> {
    let (a, pw) = req(key)?;
    let item: i64 = split(item_id).0.parse().map_err(|e: std::num::ParseIntError| e.to_string())?;
    let v = Request { account: &a, password: pw }.json("POST", "/cloud/link", "", Some(&json!({ "item": item, "write": edit, "expires_days": 0 }))).await?;
    let token = v["token"].as_str().ok_or("no link")?;
    Ok(format!("{}/mail#s={token}", a.server))
}

/// The account's own picture as `(content type, bytes)`, if it has one.
pub async fn photo(key: &str) -> CmdResult<Option<(String, Vec<u8>)>> {
    let (a, pw) = req(key)?;
    // Accounts saved without their id (older sign-ins) are found by address.
    let who = if a.user_id > 0 { a.user_id.to_string() } else { a.email.replace('/', "") };
    match (Request { account: &a, password: pw }).bytes(&format!("/avatar/{who}"), "").await {
        Ok((ct, data)) if !data.is_empty() && ct.starts_with("image/") => Ok(Some((ct, data))),
        _ => Ok(None),
    }
}

fn mime_guess(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "pdf" => "application/pdf",
        "txt" | "md" => "text/plain",
        "csv" => "text/csv",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_carry_their_folder() {
        let v = json!({ "items": [
            { "id": 7, "drive": 2, "parent": 3, "kind": "file", "name": "a.docx", "size": 10, "updated": 1_700_000_000 },
            { "id": 8, "drive": 2, "parent": null, "kind": "folder", "name": "F" },
            { "id": 9, "drive": 2, "kind": "doc", "name": "Notes", "doc": 4 }
        ]});
        let list = items(&v, "2");
        assert_eq!(list.len(), 3);
        assert_eq!(list[2].id, "doc:4:9@", "shared documents are marked for Ondura Sites");
        assert_eq!(list[0].id, "7@3");
        assert_eq!(split(&list[0].id), ("7", Some("3")));
        assert_eq!(list[1].id, "8@");
        assert_eq!(split(&list[1].id), ("8", None));
        assert!(list[1].folder);
        assert!(list[0].modified.as_deref().unwrap().starts_with("2023-11-14"));
    }

    /// Against a running Ondura Server (`ONDURA_SERVER_TEST=http://127.0.0.1:8080:user@example.com:password`):
    /// `cargo test -p ondura ondura_drive -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn files_on_a_server() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = std::sync::Arc::new(ondura_mail_core::Store::open_in_memory().unwrap());
        let secrets: std::sync::Arc<dyn ondura_mail_core::SecretStore> = std::sync::Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let drives = locations(&key).await.unwrap();
        let drive = &drives[0].id;
        let name = format!("Bericht {}.txt", std::process::id());
        let file = create(&key, drive, None, &name).await.unwrap();
        upload(&key, drive, &file.id, &name, b"eins".to_vec()).await.unwrap();
        upload(&key, drive, &file.id, &name, b"zwei".to_vec()).await.unwrap();
        assert_eq!(download(&key, &file.id).await.unwrap(), b"zwei");
        assert_eq!(info(&key, drive, &file.id).await.unwrap().name, name);
        let v = versions(&key, &file.id).await.unwrap();
        assert!(!v.is_empty(), "overwriting keeps versions");
        let folder = create_folder(&key, drive, None, &format!("Ordner {}", std::process::id())).await.unwrap();
        let inner = create(&key, drive, Some(&folder.id), "a.txt").await.unwrap();
        upload(&key, drive, &inner.id, "a.txt", b"x".to_vec()).await.unwrap();
        assert_eq!(children(&key, drive, Some(&folder.id)).await.unwrap().len(), 1);
        assert!(share_link(&key, &file.id, false).await.unwrap().contains("/mail#s="));
        assert!(search(&key, "Bericht").await.unwrap().iter().any(|i| i.name == name));
    }
}
