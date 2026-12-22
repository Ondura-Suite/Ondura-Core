use ondura_office::docx::{self, Block, Inline, Paragraph};

fn sample() -> docx::Loaded {
    docx::read(include_bytes!("fixtures/sample.docx")).expect("parse fixture")
}

fn paragraphs(blocks: &[Block]) -> Vec<&Paragraph> {
    blocks
        .iter()
        .filter_map(|b| {
            if let Block::Paragraph(p) = b {
                Some(p)
            } else {
                None
            }
        })
        .collect()
}

fn text(p: &Paragraph) -> String {
    p.content
        .iter()
        .filter_map(|i| {
            if let Inline::Text { text, .. } = i {
                Some(text.as_str())
            } else {
                None
            }
        })
        .collect()
}

#[test]
fn reads_word_document() {
    let l = sample();
    let d = &l.document;
    assert_eq!(d.title, "Testdokument");
    assert!((d.page.width_mm - 210.0).abs() < 0.5 && (d.page.margin_right_mm - 20.0).abs() < 0.5);
    let ps = paragraphs(&d.blocks);
    assert_eq!(ps[0].style.as_deref(), Some("heading1"));
    assert_eq!(text(ps[0]), "Überschrift Eins");
    let p = ps[1];
    assert_eq!(p.align.as_deref(), Some("center"));
    let bold = p.content.iter().find_map(|i| match i {
        Inline::Text { text, marks } if marks.bold => Some(text.clone()),
        _ => None,
    });
    assert_eq!(bold.as_deref(), Some("fett"));
    assert!(p.content.iter().any(|i| matches!(i, Inline::Text { marks, .. } if marks.color.as_deref() == Some("#c00000") && marks.italic)));
    assert!(p.content.iter().any(|i| matches!(i, Inline::Text { marks, .. } if marks.size == Some(16.0) && marks.font.as_deref() == Some("Arial"))));

    let lists: Vec<_> = ps
        .iter()
        .filter_map(|p| p.list.map(|l| (text(p), l.ordered, l.level)))
        .collect();
    assert_eq!(
        lists,
        vec![
            ("Punkt A".into(), false, 0),
            ("Punkt B".into(), false, 0),
            ("Erstens".into(), true, 0)
        ]
    );

    let table = d
        .blocks
        .iter()
        .find_map(|b| {
            if let Block::Table(t) = b {
                Some(t)
            } else {
                None
            }
        })
        .expect("table");
    assert_eq!(table.rows.len(), 3);
    assert_eq!(table.rows[0].cells[0].col_span, 2);
    assert_eq!(table.rows[1].cells[2].row_span, 2);
    assert_eq!(table.rows[2].cells.len(), 2);

    let idx = d
        .blocks
        .iter()
        .position(|b| matches!(b, Block::PageBreak))
        .expect("page break");
    assert!(matches!(&d.blocks[idx - 1], Block::Paragraph(p) if text(p) == "Vor Umbruch"));
    assert!(matches!(&d.blocks[idx + 1], Block::Paragraph(p) if text(p) == "Nach Umbruch"));
    assert!(ps.iter().any(|p| p.content.iter().any(|i| matches!(i, Inline::Image { src, width, .. } if src.starts_with("data:image/png;base64,") && (*width - 75.6).abs() < 1.0))));
    assert_eq!(text(paragraphs(&d.header)[0]), "Kopfzeile Ondura");
}

#[test]
fn round_trip_is_lossless_for_the_model() {
    let mut d = sample().document;
    d.footer = vec![Block::Paragraph(Paragraph {
        align: Some("center".into()),
        content: vec![
            Inline::Text {
                text: "Seite ".into(),
                marks: Default::default(),
            },
            Inline::Field {
                field: "page".into(),
                result: String::new(),
            },
        ],
        ..Default::default()
    })];
    let bytes = docx::write(&d).expect("write");
    let again = docx::read(&bytes).expect("re-read").document;
    assert_eq!(again.blocks, d.blocks);
    assert_eq!(again.header, d.header);
    assert_eq!(again.footer, d.footer);
    assert_eq!(again.page, d.page);
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/roundtrip.docx"), &bytes).unwrap();
    }
}

#[test]
fn ordered_lists_restart() {
    let p = |t: &str, ordered: bool| {
        Block::Paragraph(Paragraph {
            list: Some(docx::ListRef { ordered, level: 0 }),
            content: vec![Inline::Text {
                text: t.into(),
                marks: Default::default(),
            }],
            ..Default::default()
        })
    };
    let d = docx::Document {
        blocks: vec![
            p("a", true),
            p("b", true),
            Block::Paragraph(Paragraph::default()),
            p("c", true),
        ],
        ..Default::default()
    };
    let bytes = docx::write(&d).unwrap();
    let xml = String::from_utf8(read_part(&bytes, "word/document.xml")).unwrap();
    assert_eq!(xml.matches(r#"<w:numId w:val="2"/>"#).count(), 2);
    assert_eq!(xml.matches(r#"<w:numId w:val="3"/>"#).count(), 1);
}

fn read_part(bytes: &[u8], name: &str) -> Vec<u8> {
    use std::io::Read;
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut f = z.by_name(name).unwrap();
    let mut v = Vec::new();
    f.read_to_end(&mut v).unwrap();
    v
}

#[test]
fn comments_footnotes_revisions_toc_and_first_page() {
    use docx::{Comment, Marks, Revision, TocEntry};
    let t = |text: &str, marks: Marks| Inline::Text {
        text: text.into(),
        marks,
    };
    let rev = Revision {
        author: "Niklas".into(),
        date: "2026-11-18T07:00:00Z".into(),
    };
    let para = |content: Vec<Inline>| {
        Block::Paragraph(Paragraph {
            content,
            ..Default::default()
        })
    };
    let doc = docx::Document {
        blocks: vec![
            Block::Toc {
                title: Some("Inhalt".into()),
                entries: vec![
                    TocEntry {
                        level: 1,
                        text: "Einleitung".into(),
                        page: 1,
                    },
                    TocEntry {
                        level: 2,
                        text: "Details".into(),
                        page: 2,
                    },
                ],
                caption: None,
            },
            Block::Paragraph(Paragraph {
                style: Some("heading1".into()),
                content: vec![t("Einleitung", Marks::default())],
                ..Default::default()
            }),
            para(vec![
                t("Ein ", Marks::default()),
                t(
                    "kommentierter",
                    Marks {
                        comment: Some(1),
                        ..Default::default()
                    },
                ),
                t(
                    " Satz",
                    Marks {
                        comment: Some(1),
                        bold: true,
                        ..Default::default()
                    },
                ),
                Inline::Footnote {
                    text: "Quelle: Handbuch".into(),
                    endnote: false,
                },
                t(" mit ", Marks::default()),
                t(
                    "neuem",
                    Marks {
                        ins: Some(rev.clone()),
                        ..Default::default()
                    },
                ),
                t(
                    "altem",
                    Marks {
                        del: Some(rev.clone()),
                        ..Default::default()
                    },
                ),
                t(" Text.", Marks::default()),
            ]),
            para(vec![t(
                "Über zwei Absätze",
                Marks {
                    comment: Some(2),
                    ..Default::default()
                },
            )]),
            para(vec![t(
                "kommentiert.",
                Marks {
                    comment: Some(2),
                    ..Default::default()
                },
            )]),
        ],
        comments: vec![
            Comment {
                id: 1,
                parent: None,
                done: true,
                author: "Niklas Linz".into(),
                date: "2026-11-18T07:00:00Z".into(),
                text: "Bitte prüfen".into(),
            },
            Comment {
                id: 2,
                parent: None,
                done: false,
                author: "Niklas Linz".into(),
                date: String::new(),
                text: "Zweizeilig\nZweite Zeile".into(),
            },
            Comment {
                id: 3,
                parent: Some(1),
                done: false,
                author: "Anna".into(),
                date: "2026-11-18T09:00:00Z".into(),
                text: "Erledigt, siehe oben".into(),
            },
        ],
        different_first: true,
        header: vec![para(vec![t("Kopf", Marks::default())])],
        header_first: vec![para(vec![t("Titelseite", Marks::default())])],
        ..Default::default()
    };
    let bytes = docx::write(&doc).unwrap();
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/features.docx"), &bytes).unwrap();
    }
    let again = docx::read(&bytes).unwrap();
    assert!(again.warnings.is_empty(), "{:?}", again.warnings);
    let d = again.document;
    assert_eq!(d.blocks, doc.blocks);
    assert_eq!(d.comments, doc.comments);
    assert!(d.different_first);
    assert_eq!(d.header_first, doc.header_first);
    assert_eq!(d.header, doc.header);
}

/// A comment inside the text of another one: each has one range, also in
/// columns and in a link.
#[test]
fn comments_inside_comments() {
    use docx::{Comment, Marks};
    let t = |text: &str, comment: Option<u32>, link: Option<&str>| Inline::Text {
        text: text.into(),
        marks: Marks {
            comment,
            link: link.map(Into::into),
            ..Default::default()
        },
    };
    let para = |content: Vec<Inline>| {
        Block::Paragraph(Paragraph {
            content,
            ..Default::default()
        })
    };
    let comment = |id: u32, parent: Option<u32>| Comment {
        id,
        parent,
        author: "Niklas".into(),
        text: format!("Kommentar {id}"),
        ..Default::default()
    };
    let address = Some("https://mirranet.de/");
    let doc = docx::Document {
        blocks: vec![
            para(vec![
                t("eins ", Some(1), None),
                t("zwei ", Some(2), None),
                t("drei", Some(1), None),
                t(" vier", None, None),
            ]),
            para(vec![
                t("fünf ", Some(4), address),
                t("sechs", Some(5), address),
                t(" sieben", Some(4), None),
            ]),
        ],
        comments: vec![
            comment(1, None),
            comment(2, None),
            comment(3, Some(1)),
            comment(4, None),
            comment(5, None),
        ],
        ..Default::default()
    };
    let bytes = docx::write(&doc).unwrap();
    let again = docx::read(&bytes).unwrap().document;
    assert_eq!(again.blocks, doc.blocks);
    assert_eq!(again.comments, doc.comments);
    let xml = String::from_utf8(read_part(&bytes, "word/document.xml")).unwrap();
    for id in 1..=5 {
        for mark in ["commentRangeStart", "commentRangeEnd", "commentReference"] {
            assert_eq!(
                xml.matches(&format!(r#"<w:{mark} w:id="{id}"/>"#)).count(),
                1,
                "{mark} {id}"
            );
        }
    }
    // OpenDocument has no numbers for them; what is said about which text?
    let about = |d: &docx::Document| -> Vec<(String, Option<String>)> {
        let runs = d.blocks.iter().flat_map(|b| match b {
            Block::Paragraph(p) => p.content.as_slice(),
            _ => &[],
        });
        runs.filter_map(|i| match i {
            Inline::Text { text, marks } => {
                let comment = d.comments.iter().find(|c| Some(c.id) == marks.comment);
                Some((text.clone(), comment.map(|c| c.text.clone())))
            }
            _ => None,
        })
        .collect()
    };
    let bytes = ondura_office::odt::write(&doc).unwrap();
    let again = ondura_office::odt::read(&bytes).unwrap().document;
    assert_eq!(about(&again), about(&doc));
    assert_eq!(again.comments.len(), 5);
    // In a section with columns.
    let columns = docx::Document {
        blocks: vec![Block::Columns {
            count: 2,
            gap_mm: 12.5,
            line: false,
            blocks: doc.blocks.clone(),
        }],
        ..doc
    };
    let again = docx::read(&docx::write(&columns).unwrap())
        .unwrap()
        .document;
    assert_eq!(again.comments, columns.comments);
}

#[test]
fn sections_and_endnotes() {
    use docx::{Marks, PageSetup};
    let t = |text: &str| Inline::Text {
        text: text.into(),
        marks: Marks::default(),
    };
    let para = |content: Vec<Inline>| {
        Block::Paragraph(Paragraph {
            content,
            ..Default::default()
        })
    };
    let landscape = PageSetup {
        width_mm: 297.0,
        height_mm: 210.0,
        ..Default::default()
    };
    let doc = docx::Document {
        blocks: vec![
            para(vec![
                t("Hochformat"),
                Inline::Footnote {
                    text: "Fußnote".into(),
                    endnote: false,
                },
            ]),
            Block::SectionBreak {
                page: PageSetup::default(),
            },
            para(vec![
                t("Querformat"),
                Inline::Footnote {
                    text: "Endnote eins".into(),
                    endnote: true,
                },
            ]),
            Block::SectionBreak {
                page: landscape.clone(),
            },
            para(vec![
                t("Wieder hoch"),
                Inline::Footnote {
                    text: "Endnote zwei".into(),
                    endnote: true,
                },
            ]),
        ],
        header: vec![para(vec![t("Kopf")])],
        ..Default::default()
    };
    let bytes = docx::write(&doc).expect("write");
    let back = docx::read(&bytes).expect("read");
    assert!(back.warnings.is_empty(), "{:?}", back.warnings);
    let breaks: Vec<_> = back
        .document
        .blocks
        .iter()
        .filter_map(|b| {
            if let Block::SectionBreak { page } = b {
                Some(page.clone())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(breaks.len(), 2);
    assert!((breaks[1].width_mm - 297.0).abs() < 0.5);
    let notes: Vec<(String, bool)> = back
        .document
        .blocks
        .iter()
        .filter_map(|b| {
            if let Block::Paragraph(p) = b {
                Some(p)
            } else {
                None
            }
        })
        .flat_map(|p| p.content.iter())
        .filter_map(|i| {
            if let Inline::Footnote { text, endnote } = i {
                Some((text.clone(), *endnote))
            } else {
                None
            }
        })
        .collect();
    assert_eq!(
        notes,
        vec![
            ("Fußnote".into(), false),
            ("Endnote eins".into(), true),
            ("Endnote zwei".into(), true)
        ]
    );
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/sections.docx"), &bytes).unwrap();
    }
}

#[test]
fn captions_references_index_bibliography() {
    use docx::{IndexEntry, Source, TocEntry};
    let t = |s: &str| Inline::Text {
        text: s.into(),
        marks: Default::default(),
    };
    let field = |f: &str, r: &str| Inline::Field {
        field: f.into(),
        result: r.into(),
    };
    let mut doc = docx::Document::default();
    doc.sources.push(Source {
        tag: "Lin26".into(),
        kind: "book".into(),
        author: "Linz, Niklas; Muster, Max".into(),
        title: "Office in Rust".into(),
        year: "2026".into(),
        publisher: "MirraNET".into(),
        city: "Niederwürzbach".into(),
        ..Default::default()
    });
    doc.blocks = vec![
        Block::Paragraph(Paragraph {
            style: Some("caption".into()),
            content: vec![
                Inline::Bookmark {
                    name: "_Ref1".into(),
                    end: false,
                },
                t("Abbildung "),
                field("seq Abbildung", "1"),
                Inline::Bookmark {
                    name: "_Ref1".into(),
                    end: true,
                },
                t(": Übersicht"),
            ],
            ..Default::default()
        }),
        Block::Paragraph(Paragraph {
            content: vec![
                t("Siehe "),
                field("ref _Ref1", "Abbildung 1"),
                t(" und "),
                field("cite Lin26", "(Linz, 2026)"),
                field("xe Rust", ""),
                t(", Stand "),
                field("date", "18.11.2026"),
                t(", "),
                field("merge Vorname", ""),
            ],
            ..Default::default()
        }),
        Block::Toc {
            title: Some("Abbildungsverzeichnis".into()),
            entries: vec![TocEntry {
                level: 1,
                text: "Abbildung 1: Übersicht".into(),
                page: 1,
            }],
            caption: Some("Abbildung".into()),
        },
        Block::Index {
            entries: vec![IndexEntry {
                term: "Rust".into(),
                pages: "1".into(),
            }],
        },
        Block::Bibliography {
            title: Some("Literaturverzeichnis".into()),
            entries: vec![
                "Linz, N., & Muster, M. (2026). Office in Rust. Niederwürzbach: MirraNET.".into(),
            ],
        },
    ];
    let bytes = docx::write(&doc).unwrap();
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/refs.docx"), &bytes).unwrap();
    }
    let back = docx::read(&bytes).unwrap().document;
    assert_eq!(back.sources, doc.sources);
    let p0 = match &back.blocks[0] {
        Block::Paragraph(p) => p,
        b => panic!("{b:?}"),
    };
    assert_eq!(p0.style.as_deref(), Some("caption"));
    assert!(p0.content.contains(&Inline::Bookmark {
        name: "_Ref1".into(),
        end: false
    }));
    assert!(p0.content.contains(&field("seq Abbildung", "1")));
    let p1 = match &back.blocks[1] {
        Block::Paragraph(p) => p,
        b => panic!("{b:?}"),
    };
    for f in [
        "ref _Ref1",
        "cite Lin26",
        "xe Rust",
        "date",
        "merge Vorname",
    ] {
        assert!(
            p1.content
                .iter()
                .any(|i| matches!(i, Inline::Field { field, .. } if field == f)),
            "{f}: {:?}",
            p1.content
        );
    }
    assert!(p1.content.contains(&field("ref _Ref1", "Abbildung 1")));
    assert!(
        back.blocks
            .iter()
            .any(|b| matches!(b, Block::Index { entries } if entries[0].term == "Rust"))
    );
    assert!(
        back.blocks
            .iter()
            .any(|b| matches!(b, Block::Bibliography { entries, .. } if entries.len() == 1))
    );

    let odt = ondura_office::odt::write(&doc).unwrap();
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/refs.odt"), &odt).unwrap();
    }
    let o = ondura_office::odt::read(&odt).unwrap().document;
    assert_eq!(o.sources.len(), 1);
    assert_eq!(o.sources[0].title, "Office in Rust");
    let q0 = match &o.blocks[0] {
        Block::Paragraph(p) => p,
        b => panic!("{b:?}"),
    };
    assert_eq!(q0.style.as_deref(), Some("caption"));
    assert!(q0.content.contains(&field("seq Abbildung", "1")));
    assert!(
        o.blocks
            .iter()
            .any(|b| matches!(b, Block::Toc { caption: Some(c), .. } if c == "Abbildung"))
    );
    assert!(o.blocks.iter().any(
        |b| matches!(b, Block::Index { entries } if entries.iter().any(|e| e.term == "Rust"))
    ));
    assert!(
        o.blocks
            .iter()
            .any(|b| matches!(b, Block::Bibliography { .. }))
    );
}

fn controls() -> Vec<Inline> {
    let c = |kind: &str, title: &str, value: &str| Inline::Control {
        kind: kind.into(),
        title: title.into(),
        value: value.into(),
        checked: false,
        items: vec![],
        format: String::new(),
        placeholder: false,
        marks: Default::default(),
    };
    let mut check = c("checkbox", "Zustimmung", "");
    if let Inline::Control { checked, .. } = &mut check {
        *checked = true;
    }
    let mut list = c("dropdown", "Abteilung", "Technik");
    if let Inline::Control { items, .. } = &mut list {
        *items = vec!["Technik".into(), "Vertrieb".into()];
    }
    let mut date = c("date", "Datum", "18.11.2026");
    if let Inline::Control { format, .. } = &mut date {
        *format = "dd.MM.yyyy".into();
    }
    let mut empty = c("text", "Name", "Klicken Sie hier, um Text einzugeben.");
    if let Inline::Control { placeholder, .. } = &mut empty {
        *placeholder = true;
    }
    vec![c("text", "Firma", "MirraNET"), check, list, date, empty]
}

#[test]
fn content_controls() {
    let doc = docx::Document {
        blocks: vec![Block::Paragraph(Paragraph {
            content: controls(),
            ..Default::default()
        })],
        ..Default::default()
    };
    let bytes = docx::write(&doc).unwrap();
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/controls.docx"), &bytes).unwrap();
    }
    let back = docx::read(&bytes).unwrap().document;
    let p = paragraphs(&back.blocks)[0];
    assert_eq!(p.content, controls());
}

fn styled() -> Vec<docx::StyleDef> {
    vec![
        docx::StyleDef {
            id: "heading1".into(),
            font: Some("Georgia".into()),
            size: Some(24.0),
            color: Some("#c00000".into()),
            bold: Some(false),
            space_before: Some(12.0),
            ..Default::default()
        },
        docx::StyleDef {
            id: "normal".into(),
            space_after: Some(6.0),
            align: Some("justify".into()),
            ..Default::default()
        },
        docx::StyleDef {
            id: "quote".into(),
            italic: Some(false),
            align: Some("left".into()),
            ..Default::default()
        },
    ]
}

#[test]
fn modified_styles() {
    let doc = docx::Document {
        styles: styled(),
        ..Default::default()
    };
    let bytes = docx::write(&doc).unwrap();
    if let Ok(dir) = std::env::var("ONDURA_OFFICE_OUT") {
        std::fs::write(format!("{dir}/styles.docx"), &bytes).unwrap();
    }
    let mut back = docx::read(&bytes).unwrap().document.styles;
    back.sort_by(|a, b| a.id.cmp(&b.id));
    let mut want = styled();
    want.sort_by(|a, b| a.id.cmp(&b.id));
    assert_eq!(back, want);
    // A document with Ondura's own styles has no differences.
    let plain = docx::write(&docx::Document::default()).unwrap();
    assert!(docx::read(&plain).unwrap().document.styles.is_empty());
    println!("{:?}", sample().document.styles);
}

fn para(t: &str) -> Block {
    Block::Paragraph(Paragraph {
        content: vec![Inline::Text {
            text: t.into(),
            marks: Default::default(),
        }],
        ..Default::default()
    })
}

#[test]
fn layout_features_round_trip() {
    let mut doc = docx::Document {
        blocks: vec![
            Block::Paragraph(Paragraph {
                drop_cap: Some(3),
                content: vec![Inline::Text {
                    text: "Es war einmal".into(),
                    marks: Default::default(),
                }],
                ..Default::default()
            }),
            Block::Columns {
                count: 2,
                gap_mm: 10.0,
                line: false,
                blocks: vec![para("links"), para("rechts")],
            },
            Block::Paragraph(Paragraph {
                content: vec![
                    Inline::Math {
                        omml: "<m:oMath><m:r><m:t>x=1</m:t></m:r></m:oMath>".into(),
                        display: false,
                    },
                    Inline::Shape {
                        kind: "textBox".into(),
                        width_mm: 50.0,
                        height_mm: 20.0,
                        fill: Some("#ffeeaa".into()),
                        line: Some("#333333".into()),
                        text: "Hinweis".into(),
                        wrap: "right".into(),
                    },
                ],
                ..Default::default()
            }),
            para("danach"),
        ],
        ..Default::default()
    };
    doc.page_color = Some("#fdf6e3".into());
    doc.page_border = Some(docx::PageBorder {
        style: "double".into(),
        color: "#1f4e79".into(),
        width_pt: 1.5,
    });
    doc.watermark = Some(docx::Watermark {
        text: "ENTWURF".into(),
        color: "#c0c0c0".into(),
        diagonal: true,
    });
    doc.protection = Some(docx::Protection {
        edit: "readOnly".into(),
        password: Some("geheim".into()),
        ..Default::default()
    });
    let bytes = docx::write(&doc).unwrap();
    let back = docx::read(&bytes).unwrap().document;
    assert_eq!(back.page_color.as_deref(), Some("#fdf6e3"));
    assert_eq!(
        back.page_border.as_ref().map(|b| b.style.as_str()),
        Some("double")
    );
    assert_eq!(
        back.watermark.as_ref().map(|w| w.text.as_str()),
        Some("ENTWURF")
    );
    let prot = back.protection.clone().unwrap();
    assert_eq!(prot.edit, "readOnly");
    assert!(prot.check("geheim") && !prot.check("falsch"));
    let ps = paragraphs(&back.blocks);
    assert_eq!(ps[0].drop_cap, Some(3));
    assert_eq!(text(ps[0]), "Es war einmal");
    let cols = back.blocks.iter().find_map(|b| {
        if let Block::Columns { count, blocks, .. } = b {
            Some((*count, blocks.len()))
        } else {
            None
        }
    });
    assert_eq!(cols, Some((2, 2)));
    let inl = &ps
        .iter()
        .find(|p| p.content.iter().any(|i| matches!(i, Inline::Math { .. })))
        .unwrap()
        .content;
    assert!(matches!(&inl[0], Inline::Math { omml, .. } if omml.contains("x=1")));
    assert!(
        matches!(&inl[1], Inline::Shape { kind, wrap, text, .. } if kind == "textBox" && wrap == "right" && text == "Hinweis")
    );
    assert!(ps.iter().any(|p| text(p) == "danach"));
}

#[test]
fn page_setup_like_word() {
    use docx::{LineNumbers, Marks, PageSetup};
    let t = |text: &str| Inline::Text {
        text: text.into(),
        marks: Marks::default(),
    };
    let para = |content: Vec<Inline>| {
        Block::Paragraph(Paragraph {
            content,
            ..Default::default()
        })
    };
    let numbered = PageSetup {
        title_page: Some(true),
        gutter_mm: 10.0,
        v_align: Some("center".into()),
        line_numbers: Some(LineNumbers {
            count_by: 5,
            start: 3,
            distance_mm: Some(6.0),
            restart: "newSection".into(),
        }),
        ..Default::default()
    };
    let doc = docx::Document {
        page: PageSetup {
            start: Some("oddPage".into()),
            ..Default::default()
        },
        blocks: vec![
            Block::Paragraph(Paragraph {
                content: vec![t("Ohne Nummern")],
                suppress_line_numbers: true,
                border: Some("box".into()),
                right_indent_mm: 15.0,
                ..Default::default()
            }),
            Block::SectionBreak {
                page: numbered.clone(),
            },
            Block::Columns {
                count: 2,
                gap_mm: 10.0,
                line: true,
                blocks: vec![para(vec![t("Links"), Inline::ColumnBreak, t("Rechts")])],
            },
        ],
        header: vec![para(vec![t("Ungerade")])],
        header_even: vec![para(vec![t("Gerade")])],
        different_odd_even: true,
        mirror_margins: true,
        gutter_at_top: true,
        hyphenation: true,
        book_fold: true,
        book_fold_sheets: 3,
        two_on_one: true,
        ..Default::default()
    };
    let bytes = docx::write(&doc).expect("write");
    let back = docx::read(&bytes).expect("read").document;
    assert!(
        back.mirror_margins && back.gutter_at_top && back.hyphenation && back.different_odd_even
    );
    assert!(back.book_fold && back.two_on_one);
    assert_eq!(back.book_fold_sheets, 3);
    assert_eq!(text(paragraphs(&back.header_even)[0]), "Gerade");
    assert_eq!(text(paragraphs(&back.header)[0]), "Ungerade");
    let first = paragraphs(&back.blocks)[0];
    assert!(first.suppress_line_numbers);
    assert_eq!(first.border.as_deref(), Some("box"));
    assert!((first.right_indent_mm - 15.0).abs() < 0.1);
    let page = back
        .blocks
        .iter()
        .find_map(|b| {
            if let Block::SectionBreak { page } = b {
                Some(page)
            } else {
                None
            }
        })
        .expect("section break");
    assert!((page.gutter_mm - 10.0).abs() < 0.1);
    assert_eq!(page.v_align.as_deref(), Some("center"));
    assert_eq!(page.title_page, Some(true));
    assert_eq!(back.page.title_page, None);
    let ln = page.line_numbers.as_ref().expect("line numbers");
    assert_eq!(
        (ln.count_by, ln.start, ln.restart.as_str()),
        (5, 3, "newSection")
    );
    assert!((ln.distance_mm.unwrap() - 6.0).abs() < 0.1);
    let cols = back
        .blocks
        .iter()
        .find_map(|b| {
            if let Block::Columns { line, blocks, .. } = b {
                Some((line, blocks))
            } else {
                None
            }
        })
        .expect("columns");
    assert!(*cols.0);
    assert!(paragraphs(cols.1)[0].content.contains(&Inline::ColumnBreak));
    // The section after the columns (the last one) starts on an odd page.
    assert_eq!(back.page.start.as_deref(), Some("oddPage"));
}

#[test]
fn headers_per_section() {
    use docx::{Marks, PageSetup};
    let para = |s: &str| {
        Block::Paragraph(Paragraph {
            content: vec![Inline::Text {
                text: s.into(),
                marks: Marks::default(),
            }],
            ..Default::default()
        })
    };
    let doc = docx::Document {
        header: vec![para("Dokument")],
        blocks: vec![
            para("Eins"),
            Block::SectionBreak {
                page: PageSetup::default(),
            },
            para("Zwei"),
            Block::SectionBreak {
                page: PageSetup {
                    header: Some(vec![para("Kopf zwei")]),
                    ..Default::default()
                },
            },
            para("Drei"),
        ],
        page: PageSetup {
            footer: Some(vec![para("Fuß drei")]),
            ..Default::default()
        },
        ..Default::default()
    };
    let back = docx::read(&docx::write(&doc).expect("write"))
        .expect("read")
        .document;
    assert_eq!(text(paragraphs(&back.header)[0]), "Dokument");
    let pages: Vec<&PageSetup> = back
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::SectionBreak { page } => Some(page),
            _ => None,
        })
        .collect();
    assert_eq!(pages.len(), 2);
    assert!(pages[0].header.is_none());
    assert_eq!(
        text(paragraphs(pages[1].header.as_ref().expect("own header"))[0]),
        "Kopf zwei"
    );
    assert!(pages[1].footer.is_none());
    assert_eq!(
        text(paragraphs(back.page.footer.as_ref().expect("own footer"))[0]),
        "Fuß drei"
    );
}
