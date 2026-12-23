//! Names of files that come from somewhere else: attachments, items of a
//! drive, documents of other people.

/// The longest name, in bytes: of a file on Linux, of an item in the drive.
pub const LONGEST: usize = 255;

/// A name that could lead out of the folder it belongs to (`..`, a path
/// separator), or that the file system reads as something else (on Windows
/// `a:b` is a stream of the file `a`). Ondura Server refuses such names
/// itself; the folders on this computer must not depend on that.
pub fn leads_out(name: &str) -> bool {
    name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) || name.chars().any(char::is_control) || (cfg!(windows) && name.contains(':'))
}

/// Whether a file can be kept under exactly this name, here and in a drive.
pub fn fits(name: &str) -> bool {
    !leads_out(name) && name.len() <= LONGEST && (!cfg!(windows) || fits_windows(name))
}

/// Whether an item of a drive has a name that can be the same here and
/// there. Letters turned around, which no real name has, aren't taken: the
/// Explorer would show a program as a PDF.
pub fn fits_drive(name: &str) -> bool {
    fits(name) && !name.contains(['\u{202D}', '\u{202E}'])
}

/// Windows refuses some characters, drops a dot or space at the end (the
/// file would then be missing under the name it was given) and keeps a few
/// names for devices.
fn fits_windows(name: &str) -> bool {
    !name.contains(['<', '>', ':', '"', '|', '?', '*']) && !name.ends_with(['.', ' ']) && !device(name)
}

/// `NUL`, `COM1` and the like, with any ending.
fn device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let numbered = |s: &str| matches!(s, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³");
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$") || stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT")).is_some_and(numbered)
}

/// Characters that turn the reading direction: `Rechnung[U+202E]fdp.exe`
/// would be shown as `Rechnungexe.pdf`.
fn turns_text(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// `name` for a new file on this computer: a single name that is allowed
/// everywhere, shows what it is, and leaves room for " (1)" behind it.
/// `fallback` stands in when nothing is left.
pub fn safe(name: &str, fallback: &str) -> String {
    let clean: String = name.chars().map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() || turns_text(c) { '_' } else { c }).collect();
    let clean = shorten(clean.trim().trim_start_matches('.').trim_end_matches(['.', ' ']).trim_start(), 200);
    if clean.is_empty() {
        fallback.to_string()
    } else if device(&clean) {
        format!("_{clean}")
    } else {
        clean
    }
}

/// `name` with at most `max` bytes; what is cut goes from before the ending.
pub fn shorten(name: &str, max: usize) -> String {
    if name.len() <= max {
        return name.to_string();
    }
    let (stem, ending) = match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 20.min(max) => name.split_at(dot),
        _ => (name, ""),
    };
    let mut end = max - ending.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ending}", stem[..end].trim_end())
}

/// Whether a file of this name starts a program or script when it is opened:
/// what Outlook blocks in mail, and the same for macOS and Linux.
pub fn runs_code(name: &str) -> bool {
    const TYPES: &[&str] = &[
        "action", "ade", "adp", "apk", "app", "appcontent-ms", "appimage", "appinstaller", "applescript", "application", "appref-ms", "appx", "appxbundle", "asp", "aspx", "asx", "bas", "bash", "bat",
        "bgi", "cab", "cdxml", "cer", "chm", "cjs", "cmd", "cnt", "com", "command", "cpl", "crt", "csh", "deb", "der", "deskthemepack", "desktop", "diagcab", "diagcfg", "diagpkg", "dll", "dmg", "dqy",
        "exe", "fileloc", "fish", "flatpak", "flatpakref", "flatpakrepo", "ftploc", "fxp", "gadget", "grp", "hlp", "hpj", "hta", "htc", "img", "inetloc", "inf", "ins", "iqy", "iso", "isp", "its", "jar",
        "jnlp", "job", "js", "jse", "ksh", "library-ms", "lnk", "mad", "maf", "mag", "mam", "maq", "mar", "mas", "mat", "mau", "mav", "maw", "mcf", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "mht",
        "mhtml", "mjs", "mpkg", "msc", "msh", "msh1", "msh1xml", "msh2", "msh2xml", "mshxml", "msi", "msix", "msixbundle", "msp", "mst", "msu", "ocx", "ops", "oqy", "osd", "pcd", "pif", "pkg", "pl",
        "plg", "ppkg", "prf", "prg", "printerexport", "ps1", "ps1xml", "ps2", "ps2xml", "psc1", "psc2", "psd1", "psdm1", "psm1", "pssc", "py", "pyc", "pyo", "pyw", "pyz", "pyzw", "rb", "rdp", "reg",
        "rpm", "rqy", "run", "scf", "scpt", "scptd", "scr", "sct", "search-ms", "searchconnector-ms", "service", "settingcontent-ms", "sh", "shb", "shs", "slk", "snap", "terminal", "theme", "themepack",
        "tool", "udl", "url", "vb", "vbe", "vbp", "vbs", "vhd", "vhdx", "vsix", "vsmacros", "vsw", "webloc", "webpnp", "website", "wll", "workflow", "ws", "wsb", "wsc", "wsf", "wsh", "xbap", "xla",
        "xlam", "xll", "xnk", "zsh",
    ];
    // Windows ignores dots and spaces at the end of a name ("a.exe. ").
    let name = name.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    name.rsplit_once('.').is_some_and(|(_, ending)| TYPES.binary_search(&ending).is_ok())
}

/// The file at `path` came from the internet, like a download of a browser:
/// Windows (SmartScreen, the protected view of Office) and macOS
/// (Gatekeeper) then ask before they run it. Linux knows no such mark.
pub fn mark_downloaded(path: &std::path::Path) {
    #[cfg(windows)]
    {
        let mut stream = path.as_os_str().to_os_string();
        stream.push(":Zone.Identifier");
        let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        // Flags (downloaded, not yet asked about), time, program, no id.
        let value = format!("0081;{now:08x};Ondura;");
        if let Ok(file) = std::ffi::CString::new(path.as_os_str().as_bytes()) {
            unsafe {
                libc::setxattr(file.as_ptr(), c"com.apple.quarantine".as_ptr(), value.as_ptr().cast(), value.len(), 0, 0);
            }
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = path;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_from_outside_stay_in_their_folder() {
        for n in ["", ".", "..", "a/b", "..\\start.bat", "a\nb.txt", "a\0"] {
            assert!(leads_out(n) && !fits(n), "{n:?}");
        }
        for n in ["Notizen v2 (final).txt", "…", ".profile", "Übersicht 2026.xlsx"] {
            assert!(!leads_out(n) && fits(n) && fits_windows(n), "{n}");
        }
        assert!(fits(&"ä".repeat(127)) && !fits(&"ä".repeat(128)));
        assert!(!fits_drive("Rechnung\u{202E}fdp.exe") && fits_drive("\u{2068}Max\u{2069}.vcf") && !fits_drive("a/b"));
    }

    #[test]
    fn names_windows_cannot_hold() {
        for n in ["Frage?.txt", "12:30.docx", "a*b", "<x>", "\"q\"", "a|b", "Akte.", "Akte ", "NUL", "nul.txt", "Con", "com1.log", "LPT³", "aux .txt"] {
            assert!(!fits_windows(n), "{n}");
        }
        for n in ["Konto.txt", "COM.txt", "com10.txt", "Null.txt", "a.b.c", "lpt"] {
            assert!(fits_windows(n), "{n}");
        }
    }

    #[test]
    fn programs_are_told_by_their_ending() {
        for n in ["Rechnung.exe", "invoice.pdf.EXE", "a.exe. ", "x.lnk", "y.ps1", "z.hta", "disk.iso", "run.sh", "Ordner.library-ms", "a.terminal", "b.rdp", "c.zsh", "d.ade"] {
            assert!(runs_code(n), "{n}");
        }
        for n in ["Rechnung.pdf", "Bild.jpg", "Tabelle.xlsx", "seite.html", "ohne-endung", "exe", ".exe.txt"] {
            assert!(!runs_code(n), "{n}");
        }
    }

    #[test]
    fn makes_names_for_new_files() {
        assert_eq!(safe("../../start.bat", "Anhang"), "_.._start.bat");
        assert_eq!(safe("C:\\Windows\\a.txt", "Anhang"), "C__Windows_a.txt");
        assert_eq!(safe(" a.exe. ", "Anhang"), "a.exe");
        assert_eq!(safe("...", "Anhang"), "Anhang");
        assert_eq!(safe("NUL.pdf", "Anhang"), "_NUL.pdf");
        assert_eq!(safe("Rechnung\u{202E}fdp.exe", "Anhang"), "Rechnung_fdp.exe");
        assert_eq!(safe("Bericht März.docx", "Anhang"), "Bericht März.docx");
        let long = safe(&format!("{}.pdf", "ß".repeat(300)), "Anhang");
        assert!(long.len() <= 200 && long.ends_with("ß.pdf"), "{long}");
        // No ending worth keeping: just cut.
        assert_eq!(shorten(&format!("a.{}", "b".repeat(300)), 50).len(), 50);
        assert_eq!(shorten("kurz.txt", 50), "kurz.txt");
        assert_eq!(shorten(&format!(".{}", "b".repeat(30)), 10), ".bbbbbbbbb");
        for n in ["a/b", "x\u{2066}y", "CON", "  .. ", "a. . .", "\u{85}"] {
            let s = safe(n, "Anhang");
            assert!(fits(&s) && fits_windows(&s) && !s.is_empty(), "{n:?} {s:?}");
        }
    }
}
