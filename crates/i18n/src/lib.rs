//! Translations of the messages the Rust side shows to users (errors,
//! notifications, compatibility notes).
//!
//! German is the source language: the German text is the key, the catalogs
//! in `locales/` map it to the other languages; missing entries fall back to
//! English, then German. The frontend sets the language ([`set_language`]) to the one of
//! its user interface.
//!
//! ```
//! use ondura_i18n::tr;
//! let e = "timeout";
//! let msg = tr!("Der Download ist fehlgeschlagen: {0}", e);
//! assert!(msg.ends_with("timeout"));
//! ```

use std::collections::HashMap;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU8, Ordering};

/// User interface language.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    De,
    En,
    Fr,
    Es,
    It,
    Nl,
    Pt,
    Pl,
    Cs,
    Ru,
    Uk,
    Tr,
    Sv,
    Da,
    Nb,
    Fi,
}

/// All languages, in the order of their numbers below.
const ALL: [Lang; 16] = [Lang::De, Lang::En, Lang::Fr, Lang::Es, Lang::It, Lang::Nl, Lang::Pt, Lang::Pl, Lang::Cs, Lang::Ru, Lang::Uk, Lang::Tr, Lang::Sv, Lang::Da, Lang::Nb, Lang::Fi];

impl Lang {
    /// Parses a language code ("de", "en-US", "no" for Bokmål …).
    pub fn parse(code: &str) -> Option<Lang> {
        let base = code.get(..2)?.to_ascii_lowercase();
        let base = if base == "no" || base == "nn" { "nb".to_string() } else { base };
        ALL.into_iter().find(|l| l.code() == base)
    }

    pub fn code(self) -> &'static str {
        match self {
            Lang::De => "de",
            Lang::En => "en",
            Lang::Fr => "fr",
            Lang::Es => "es",
            Lang::It => "it",
            Lang::Nl => "nl",
            Lang::Pt => "pt",
            Lang::Pl => "pl",
            Lang::Cs => "cs",
            Lang::Ru => "ru",
            Lang::Uk => "uk",
            Lang::Tr => "tr",
            Lang::Sv => "sv",
            Lang::Da => "da",
            Lang::Nb => "nb",
            Lang::Fi => "fi",
        }
    }
}

// 0 = not set yet (German), else the position in ALL plus one.
static LANG: AtomicU8 = AtomicU8::new(0);

/// Sets the language of all following messages.
pub fn set_language(lang: Lang) {
    let n = ALL.iter().position(|l| *l == lang).unwrap_or(0) as u8 + 1;
    LANG.store(n, Ordering::Relaxed);
}

/// The current language (German until [`set_language`] is called).
pub fn language() -> Lang {
    match LANG.load(Ordering::Relaxed) {
        0 => Lang::De,
        n => ALL.get(n as usize - 1).copied().unwrap_or(Lang::De),
    }
}

/// The catalog JSON of a language, if there is one.
fn catalog_json(lang: Lang) -> Option<&'static str> {
    Some(match lang {
        Lang::En => include_str!("../locales/en.json"),
        Lang::Fr => include_str!("../locales/fr.json"),
        Lang::Es => include_str!("../locales/es.json"),
        Lang::It => include_str!("../locales/it.json"),
        Lang::Nl => include_str!("../locales/nl.json"),
        Lang::Pt => include_str!("../locales/pt.json"),
        Lang::Pl => include_str!("../locales/pl.json"),
        Lang::Cs => include_str!("../locales/cs.json"),
        Lang::Ru => include_str!("../locales/ru.json"),
        Lang::Uk => include_str!("../locales/uk.json"),
        Lang::Tr => include_str!("../locales/tr.json"),
        Lang::Sv => include_str!("../locales/sv.json"),
        Lang::Da => include_str!("../locales/da.json"),
        Lang::Nb => include_str!("../locales/nb.json"),
        Lang::Fi => include_str!("../locales/fi.json"),
        _ => return None,
    })
}

fn catalog(lang: Lang) -> Option<&'static HashMap<String, String>> {
    static CELLS: [OnceLock<HashMap<String, String>>; 16] = [const { OnceLock::new() }; 16];
    let json = catalog_json(lang)?;
    let i = ALL.iter().position(|l| *l == lang)?;
    Some(CELLS[i].get_or_init(|| serde_json::from_str(json).unwrap_or_default()))
}

/// Translates a German text into the current language. A language without
/// the text (or without a catalog) shows the English one, then German.
pub fn translate(text: &str) -> String {
    let lang = language();
    if lang == Lang::De {
        return text.to_string();
    }
    catalog(lang)
        .and_then(|c| c.get(text))
        .or_else(|| catalog(Lang::En).and_then(|c| c.get(text)))
        .cloned()
        .unwrap_or_else(|| text.to_string())
}

/// Replaces `{0}`, `{1}` … in `template` by `args`.
pub fn fill(template: &str, args: &[String]) -> String {
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after
            .find('}')
            .and_then(|end| after[..end].parse::<usize>().ok().map(|i| (i, end)))
        {
            Some((i, end)) if i < args.len() => {
                out.push_str(&args[i]);
                rest = &after[end + 1..];
            }
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// `tr!("German text {0}", arg)` → translated `String`; arguments are
/// formatted with `Display`.
#[macro_export]
macro_rules! tr {
    ($text:literal) => {
        $crate::translate($text)
    };
    ($text:literal, $($arg:expr),+ $(,)?) => {
        $crate::fill(&$crate::translate($text), &[$(format!("{}", $arg)),+])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_placeholders() {
        assert_eq!(fill("{0} von {1}", &["a".into(), "b".into()]), "a von b");
        assert_eq!(fill("{x} {0} {9}", &["a".into()]), "{x} a {9}");
    }

    #[test]
    fn catalogs_parse() {
        for lang in ALL.into_iter().filter(|l| catalog_json(*l).is_some()) {
            let c = catalog(lang).unwrap();
            assert!(c.len() > 100, "{lang:?} catalog is empty or invalid");
            // Placeholders must survive the translation.
            for (k, v) in c {
                let ph = |s: &str| {
                    let mut p: Vec<String> = (0..10)
                        .map(|i| format!("{{{i}}}"))
                        .filter(|p| s.contains(p.as_str()))
                        .collect();
                    p.sort();
                    p
                };
                assert_eq!(ph(k), ph(v), "{lang:?}: {k}");
            }
        }
    }
}
