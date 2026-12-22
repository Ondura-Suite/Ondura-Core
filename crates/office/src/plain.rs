//! Values out of a file as the apps can use them. Colours and font names go
//! into style sheets and drawings, so nothing else may stand in them: a colour
//! is its hex digits, and a font name has no character that ends a string
//! there. Numbers are numbers: `NaN` and `inf` would not even survive the way
//! to the app and back.

/// `RRGGBB` → `#rrggbb`.
pub(crate) fn color(v: &str) -> Option<String> {
    (v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| format!("#{}", v.to_ascii_lowercase()))
}

/// `AARRGGBB` or `RRGGBB`, as spreadsheets write it → `#rrggbb`.
pub(crate) fn argb(v: &str) -> Option<String> {
    match v.len() {
        8 => color(v.get(2..)?),
        _ => color(v),
    }
}

/// A font name. Real ones are short and are names.
pub(crate) fn font(v: &str) -> Option<String> {
    let name: String = v
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '\\' | '<' | '>' | ';' | '{' | '}'))
        .take(100)
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// The value of a cell or a chart.
pub(crate) fn number(v: &str) -> Option<f64> {
    v.parse().ok().filter(|v: &f64| v.is_finite())
}

/// A size, a position or a duration. A slide is about ten million units
/// wide, so whatever is beyond this is none.
pub(crate) fn measure(v: &str) -> Option<f64> {
    number(v).filter(|v| v.abs() <= 1e12)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_colors_are_colors() {
        assert_eq!(color("FF8000").as_deref(), Some("#ff8000"));
        assert_eq!(argb("80FF8000").as_deref(), Some("#ff8000"));
        for v in ["", "auto", "red", "#ff8000", "ff80", "ff8000;x", "ää€", "url(x)"] {
            assert_eq!(color(v), None, "{v}");
        }
        for v in ["aäaaaaa", "ääää", "80ff800g"] {
            assert_eq!(argb(v), None, "{v}");
        }
    }

    #[test]
    fn font_names_stay_names() {
        for v in ["Calibri", "ＭＳ 明朝", "@MS Gothic", "Tom's Font & Co", "AR PL UMing (TW)"] {
            assert_eq!(font(v).as_deref(), Some(v));
        }
        assert_eq!(
            font("x\", serif} body{display:none;}\n").as_deref(),
            Some("x, serif bodydisplay:none")
        );
        assert_eq!(font(" \"\" "), None);
    }

    #[test]
    fn numbers_are_numbers() {
        assert_eq!(number("1e300"), Some(1e300));
        assert_eq!(measure("-12.5"), Some(-12.5));
        for v in ["NaN", "inf", "-infinity", "1e999", "", "12pt"] {
            assert_eq!(number(v), None, "{v}");
        }
        assert_eq!(measure("1e300"), None);
    }
}
