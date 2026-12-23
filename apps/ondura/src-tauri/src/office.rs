//! Commands of the office apps (Ondura Text, Tabellen, Präsentation).

use ondura_office::{crypto, docx, odp, ods, odt, pptx, xlsx};
use tauri::AppHandle;

use crate::windows;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Open a document (or a new, empty one) in a new window of its app.
#[tauri::command]
pub async fn open_document(app: AppHandle, app_id: String, path: Option<String>) -> CmdResult<()> {
    let app_id = path.as_deref().and_then(windows::app_for_file).map(String::from).unwrap_or(app_id);
    windows::open_document_window(&app, &app_id, path.as_deref()).map_err(err)
}

/// Which of the given files still exist (recent lists mark the others).
/// Cloud paths count as present: checking them needs the network.
#[tauri::command]
pub async fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    let mut out = Vec::with_capacity(paths.len());
    for p in &paths {
        out.push(crate::cloud::is_cloud(p) || tokio::fs::try_exists(p).await.unwrap_or(true));
    }
    out
}

async fn read_file(path: &str) -> CmdResult<Vec<u8>> {
    if crate::cloud::is_cloud(path) {
        return crate::cloud::read(path).await;
    }
    tokio::fs::read(path).await.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ondura_i18n::tr!("Die Datei wurde nicht gefunden. Sie wurde möglicherweise verschoben oder gelöscht."),
        _ => ondura_i18n::tr!("Die Datei konnte nicht gelesen werden: {0}", e),
    })
}

/// Write via a temporary file, so a failed save never destroys the original.
async fn write_file(path: &str, bytes: &[u8]) -> CmdResult<()> {
    if crate::cloud::is_cloud(path) {
        return crate::cloud::write(path, bytes.to_vec()).await;
    }
    let (path, bytes) = (std::path::PathBuf::from(path), bytes.to_vec());
    tauri::async_runtime::spawn_blocking(move || replace_file(&path, &bytes)).await.map_err(err)?
}

/// Puts `bytes` in the place of the file at `path`, which keeps its rights
/// (a document only its owner may read stays that way). The temporary file
/// beside it is always a new one: in a folder others can write to, nobody
/// can have put a link there that leads somewhere else.
fn replace_file(path: &std::path::Path, bytes: &[u8]) -> CmdResult<()> {
    use std::io::Write;
    // A link stays one: what it leads to is saved.
    let real = std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()).then(|| std::fs::canonicalize(path).ok()).flatten();
    let path = real.as_deref().unwrap_or(path);
    let tmp = path.with_file_name(format!(".ondura-{}.tmp", uuid::Uuid::new_v4().simple()));
    let written = (|| {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        #[cfg(unix)]
        if let Ok(old) = std::fs::metadata(path) {
            let _ = file.set_permissions(old.permissions());
        }
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(ondura_i18n::tr!("Die Datei konnte nicht gespeichert werden: {0}", e));
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(ondura_i18n::tr!("Die Datei konnte nicht gespeichert werden (ist sie in einem anderen Programm geöffnet?): {0}", e));
    }
    Ok(())
}

/// Decrypt a password-protected Office file (other files pass through). With
/// it comes what the user should know about it.
async fn unlock(bytes: Vec<u8>, password: Option<String>) -> CmdResult<(Vec<u8>, Option<String>)> {
    if !crypto::is_encrypted(&bytes) {
        return Ok((bytes, None));
    }
    let open = blocking(move || crypto::decrypt(&bytes, password.as_deref())).await?;
    let changed = || ondura_i18n::tr!("Die Datei passt nicht zu ihrer Prüfsumme: Jemand ohne das Kennwort kann sie verändert haben. Fragen Sie im Zweifel den Absender.");
    Ok((open.package, (!open.intact).then(changed)))
}

/// Encrypt the saved package when the document has a password.
async fn lock(path: &str, bytes: Vec<u8>, password: Option<String>) -> CmdResult<Vec<u8>> {
    match password.filter(|p| !p.is_empty()) {
        None => Ok(bytes),
        Some(_) if [".odt", ".ods", ".odp"].iter().any(|e| path.to_ascii_lowercase().ends_with(e)) => {
            Err(ondura_i18n::tr!("Kennwortschutz ist nur im Office-Format (.docx, .xlsx, .pptx) möglich."))
        }
        Some(p) => blocking(move || crypto::encrypt(&bytes, &p)).await,
    }
}

/// OpenDocument file (by extension)?
fn is_odf(path: &str, ext: &str) -> bool {
    path.rsplit('.').next().is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

/// Run a converter off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> ondura_office::Result<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?.map_err(err)
}

/// Writes a file sent as base64 (exported videos). `received`: it came from
/// somebody else (an attachment of a OneNote page), like a download.
#[tauri::command]
pub async fn save_bytes(path: String, data: String, received: Option<bool>) -> CmdResult<()> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(err)?;
    write_file(&path, &bytes).await?;
    if received == Some(true) {
        crate::names::mark_downloaded(std::path::Path::new(&path));
    }
    Ok(())
}

/// Reads a file as raw bytes (PDF documents); the frontend gets an
/// ArrayBuffer without base64 overhead.
#[tauri::command]
pub async fn read_bytes(path: String) -> CmdResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(read_file(&path).await?))
}

/// Reads a text file such as a CSV recipient list. UTF-8 is used when the
/// bytes are valid UTF-8, otherwise Windows-1252 (Excel's CSV default).
#[tauri::command]
pub async fn read_text_file(path: String) -> CmdResult<String> {
    let bytes = read_file(&path).await?;
    Ok(decode_text(&bytes))
}

fn decode_text(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_owned();
    }
    // Windows-1252: like Latin-1 except for 0x80..=0x9F.
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž',
        '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}',
        'ž', 'Ÿ',
    ];
    bytes.iter().map(|&b| if (0x80..0xa0).contains(&b) { HIGH[(b - 0x80) as usize] } else { b as char }).collect()
}

#[tauri::command]
pub async fn text_open(path: String, password: Option<String>) -> CmdResult<docx::Loaded> {
    let (bytes, warning) = unlock(read_file(&path).await?, password).await?;
    let mut loaded = if is_odf(&path, "odt") { blocking(move || odt::read(&bytes)).await } else { blocking(move || docx::read(&bytes)).await }?;
    loaded.warnings.splice(0..0, warning);
    Ok(loaded)
}

/// Saves as .docx or .odt; returns what the format could not keep.
#[tauri::command]
pub async fn text_save(path: String, mut document: docx::Document, password: Option<String>) -> CmdResult<Vec<String>> {
    document.template = path.to_lowercase().ends_with(".dotx");
    let lost = if is_odf(&path, "odt") { odt::losses(&document) } else { Vec::new() };
    let bytes = if is_odf(&path, "odt") { blocking(move || odt::write(&document)).await? } else { blocking(move || docx::write(&document)).await? };
    let bytes = lock(&path, bytes, password).await?;
    write_file(&path, &bytes).await?;
    Ok(lost)
}

/// `true` if `password` lifts the editing restriction of a document.
#[tauri::command]
pub async fn text_check_protection(protection: docx::Protection, password: String) -> CmdResult<bool> {
    blocking(move || Ok(protection.check(&password))).await
}

#[tauri::command]
pub async fn sheets_open(path: String, password: Option<String>) -> CmdResult<xlsx::Loaded> {
    let (bytes, warning) = unlock(read_file(&path).await?, password).await?;
    let mut loaded = if is_odf(&path, "ods") { blocking(move || ods::read(&bytes)).await } else { blocking(move || xlsx::read(&bytes)).await }?;
    loaded.warnings.splice(0..0, warning);
    Ok(loaded)
}

/// Saves as .xlsx or .ods; returns what the format could not keep.
#[tauri::command]
pub async fn sheets_save(path: String, workbook: xlsx::Workbook, password: Option<String>) -> CmdResult<Vec<String>> {
    let (bytes, lost) = if is_odf(&path, "ods") {
        let lost = ods::losses(&workbook);
        (blocking(move || ods::write(&workbook)).await?, lost)
    } else {
        (blocking(move || xlsx::write(&workbook)).await?, Vec::new())
    };
    let bytes = lock(&path, bytes, password).await?;
    write_file(&path, &bytes).await?;
    Ok(lost)
}

#[tauri::command]
pub async fn slides_open(path: String, password: Option<String>) -> CmdResult<pptx::Loaded> {
    let (bytes, warning) = unlock(read_file(&path).await?, password).await?;
    let mut loaded = if is_odf(&path, "odp") { blocking(move || odp::read(&bytes)).await } else { blocking(move || pptx::read(&bytes)).await }?;
    loaded.warnings.splice(0..0, warning);
    Ok(loaded)
}

/// Saves as .pptx or .odp; returns what the format could not keep.
#[tauri::command]
pub async fn slides_save(path: String, presentation: pptx::Presentation, password: Option<String>) -> CmdResult<Vec<String>> {
    let (bytes, lost) = if is_odf(&path, "odp") {
        let lost = odp::losses(&presentation);
        (blocking(move || odp::write(&presentation)).await?, lost)
    } else {
        (blocking(move || pptx::write(&presentation)).await?, Vec::new())
    };
    let bytes = lock(&path, bytes, password).await?;
    write_file(&path, &bytes).await?;
    Ok(lost)
}

#[cfg(test)]
mod tests {
    use super::decode_text;

    #[test]
    fn decodes_utf8_and_windows_1252() {
        assert_eq!(decode_text("Größe;Straße".as_bytes()), "Größe;Straße");
        assert_eq!(decode_text(&[0x47, 0x72, 0xf6, 0xdf, 0x65, 0x20, 0x80]), "Größe €");
    }
}
