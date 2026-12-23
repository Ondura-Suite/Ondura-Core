//! Calendar entries, tasks and contacts come from invitations, shared
//! calendars and imported files, so anybody may have written them. Whatever
//! stands in them, reading must neither end the program nor go on for ever:
//! one entry that does would stop the sync of all accounts at every start.

use std::time::Instant;

use chrono::{Datelike, Utc};
use ondura_pim_core::ical::{self, expand_events, parse_task};
use ondura_pim_core::vcard::{contact_vcard, parse_all, parse_contact};
use ondura_pim_core::*;

fn window() -> (chrono::DateTime<Utc>, chrono::DateTime<Utc>) {
    let now = Utc::now();
    (now - chrono::Duration::days(180), now + chrono::Duration::days(540))
}

fn day(offset: i64) -> String {
    (Utc::now() + chrono::Duration::days(offset)).format("%Y%m%d").to_string()
}

fn event(lines: &str) -> String {
    format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:1\r\n{lines}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
}

const EVENT: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a@b\r\nDTSTART;TZID=Europe/Berlin:{D}T090000\r\n\
DTEND;TZID=Europe/Berlin:{D}T100000\r\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL={U}T235959Z\r\nEXDATE;TZID=Europe/Berlin:{D}T090000\r\n\
SUMMARY:Jour fixe\\, Büro\r\nLOCATION:Raum 1\r\nDESCRIPTION:Text\\nmehr\r\nCATEGORIES:Rot,Blau\r\nTRANSP:OPAQUE\r\nX-MICROSOFT-CDO-BUSYSTATUS:OOF\r\n\
ORGANIZER;CN=\"Max; M\":mailto:max@example.com\r\nATTENDEE;CN=Anna;PARTSTAT=ACCEPTED;ROLE=OPT-PARTICIPANT:mailto:anna@example.com\r\n\
CLASS:PRIVATE\r\nSTATUS:CONFIRMED\r\nSEQUENCE:3\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1DT15M\r\nEND:VALARM\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:a@b\r\nRECURRENCE-ID;TZID=Europe/Berlin:{U}T090000\r\nDTSTART;VALUE=DATE:{U}\r\nDURATION:P1W\r\nSUMMARY:Ausnahme\r\nEND:VEVENT\r\n\
BEGIN:VTODO\r\nUID:t\r\nSUMMARY:Aufgabe\r\nDUE;VALUE=DATE:{U}\r\nCREATED:{D}T080000Z\r\nCOMPLETED:{D}T080000Z\r\nPRIORITY:5\r\nRRULE:FREQ=MONTHLY;COUNT=4\r\n\
X-ONDURA-STEP;X-DONE=TRUE:eins\r\nBEGIN:VALARM\r\nTRIGGER;VALUE=DATE-TIME:{D}T080000Z\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

const CARD: &str = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:42\r\nFN:Jürgen Müller\r\nN:Müller;Jürgen;;;\r\nORG:Firma;Vertrieb\r\n\
item1.EMAIL;TYPE=INTERNET,WORK:jm@example.com\r\nTEL;TYPE=CELL:+49 170 1234567\r\nADR;TYPE=WORK:;;Hauptstr. 1;Ort;;66111;Land\r\n\
BDAY:1980-02-29\r\nCATEGORIES:Freunde,Golf\r\nNOTE:Notiz\r\nPHOTO;ENCODING=b;TYPE=JPEG:AAAA\r\nEND:VCARD\r\n";

/// What the sync does with a calendar file or a card.
fn read_all(text: &str) -> Vec<Event> {
    let events = expand_events(text, "r.ics", window());
    for e in events.iter().take(3) {
        assert!((0..=9999).contains(&e.start.year()) && (0..=9999).contains(&e.end.year()), "{} – {}", e.start, e.end);
        let json = serde_json::to_string(e).unwrap();
        assert!(serde_json::from_str::<Event>(&json).is_ok(), "{json}");
    }
    let _ = (parse_task(text, "t.ics"), parse_contact(text, "c.vcf"));
    events
}

/// The same, and everything that can be done with it afterwards.
fn use_all(text: &str) {
    let events = read_all(text);
    for e in events.iter().take(2) {
        let input = EventInput { title: "Neu".into(), start: e.start, end: e.end, recurrence: e.recurrence.clone(), rrule: e.rrule.clone(), attendees: e.attendees.iter().map(|a| a.address.clone()).collect(), ..Default::default() };
        for scope in [EditScope::Occurrence, EditScope::Series] {
            let _ = ical::update_event_ics(text, e, &input, scope, e.organizer.as_ref());
        }
        let _ = ical::delete_occurrence_ics(text, e);
    }
    let _ = ical::set_partstat_ics(text, "anna@example.com", "DECLINED");
    let _ = ical::invitation_ics(text);
    if let Some(t) = parse_task(text, "t.ics") {
        if let (Some(rule), Some(due)) = (&t.recurrence, t.due) {
            let _ = rule.next_date(due);
        }
        let _ = ical::task_ics(Some(text), "t", &t);
    }
    if let Some(c) = parse_contact(text, "c.vcf") {
        let _ = contact_vcard(Some(text), "c", &c);
    }
    let _ = parse_all(text);
}

/// Every place of a file with other characters in it, and cut there.
#[test]
fn any_character_at_any_place() {
    let entry = EVENT.replace("{D}", &day(1)).replace("{U}", &day(400));
    for sample in [entry.as_str(), CARD] {
        let places: Vec<usize> = sample.char_indices().map(|(i, _)| i).collect();
        // Now and then the slower rest as well (all of it takes a minute).
        let with = ["ä", "9", "\u{1F600}", ";", "\"", "\n"];
        for (n, &i) in places.iter().enumerate() {
            let next = places.get(n + 1).copied().unwrap_or(sample.len());
            let changed = |with: &str| format!("{}{with}{}", &sample[..i], &sample[next..]);
            read_all(&changed(with[0]));
            read_all(&changed(with[1 + n % 5]));
            if n % 11 == 0 {
                use_all(&changed(with[0]));
                use_all(&sample[..i]);
            }
        }
    }
}

/// Odd values for every property.
#[test]
fn odd_values() {
    let values = [
        "", "ä", "ää", "2026122ä", "ääääääää", "aäääää", "99991231", "00000101", "99991231T235959", "99991231T235959Z", "+2621421231T000000", "20260230", "20261232T250000",
        "P99999999999999W", "P99999999999999999999D", "-P9223372036854775807D", "PT9223372036854775807S", "P106751991167D", "P2900000D", "P", "PT", "-", "PäD",
        "FREQ=DAILY;INTERVAL=4294967295", "FREQ=DAILY;INTERVAL=65535", "FREQ=DAILY;INTERVAL=0", "FREQ=YEARLY;INTERVAL=4294967295", "FREQ=WEEKLY;INTERVAL=4294967295;BYDAY=SU",
        "FREQ=DAILY;UNTIL=2026122ä", "FREQ=DAILY;COUNT=0", "FREQ=DAILY;COUNT=4294967295", "FREQ=MONTHLY;BYDAY=99MO", "FREQ=YEARLY;BYSETPOS=-999;BYDAY=MO", "FREQ=YEARLY;BYWEEKNO=53;BYDAY=MO",
        "FREQ=YEARLY;BYYEARDAY=-366", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=HOURLY;BYHOUR=25", "FREQ=DAILY\nDTSTART:19000101T000000Z", "4294967295", "99999999999999999999",
    ];
    for value in values {
        for name in ["DTSTART", "DTSTART;VALUE=DATE", "DTSTART;TZID=ä/ö", "DTEND", "DURATION", "RRULE", "EXDATE", "RECURRENCE-ID", "SEQUENCE", "ATTENDEE;CN=\"\"", "CATEGORIES", "URL"] {
            let start = if name.starts_with("DTSTART") { String::new() } else { format!("DTSTART:{}T090000Z\r\n", day(1)) };
            use_all(&event(&format!("{start}{name}:{value}")));
        }
        use_all(&event(&format!("DTSTART:{}T090000Z\r\nBEGIN:VALARM\r\nTRIGGER:{value}\r\nEND:VALARM", day(1))));
        for name in ["DUE", "DUE;VALUE=DATE", "RRULE", "CREATED", "COMPLETED", "PRIORITY"] {
            use_all(&format!("BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nDUE:{}\r\n{name}:{value}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n", day(1)));
        }
        for name in ["BDAY", "N", "PHOTO", "PHOTO;ENCODING=b", "TEL", "CATEGORIES"] {
            use_all(&format!("BEGIN:VCARD\r\nFN:x\r\n{name}:{value}\r\nEND:VCARD\r\n"));
        }
    }
}

/// Components inside each other, more than any calendar has.
#[test]
fn endless_nesting() {
    let deep = format!("{}{}", "BEGIN:VCALENDAR\r\n".repeat(200_000), "END:VCALENDAR\r\n".repeat(200_000));
    use_all(&deep);
    use_all(&"BEGIN:VEVENT\n".repeat(200_000));
    // What comes after it is read again.
    let after = format!("{deep}{CARD}");
    assert_eq!(parse_all(&after).len(), 1);
}

/// A series carries its texts again on every date, and some rules never find
/// a date at all.
#[test]
fn series_have_an_end() {
    let began = Instant::now();
    let long = expand_events(&event(&format!("DTSTART:{}T090000Z\r\nRRULE:FREQ=DAILY\r\nDESCRIPTION:{}", day(-10), "x".repeat(4 << 20))), "r.ics", window());
    assert!((5..20).contains(&long.len()), "{}", long.len());
    // As long as descriptions really are, all of them are there.
    let usual = expand_events(&event(&format!("DTSTART:{}T090000Z\r\nRRULE:FREQ=DAILY\r\nDESCRIPTION:{}", day(-10), "x".repeat(50_000))), "r.ics", window());
    assert!(usual.len() > 540, "{}", usual.len());
    let every_second = expand_events(&event(&format!("DTSTART:{}T090000Z\r\nRRULE:FREQ=SECONDLY", day(1))), "r.ics", window());
    assert!(every_second.len() <= 100_000);
    let never = format!("BEGIN:VEVENT\r\nDTSTART:{}T090000Z\r\nRRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30\r\nEND:VEVENT\r\n", day(1));
    assert!(read_all(&format!("BEGIN:VCALENDAR\r\n{}END:VCALENDAR\r\n", never.repeat(2000))).len() <= 2000);
    // Many changed dates, none of them of a series that is there.
    let changed: String = (0..20_000).map(|i| format!("BEGIN:VEVENT\r\nRECURRENCE-ID:{0}T{1:06}Z\r\nDTSTART:{0}T{1:06}Z\r\nEND:VEVENT\r\n", day(1), i % 60 + i / 60 % 60 * 100 + i / 3600 * 10_000)).collect();
    let series = format!("BEGIN:VEVENT\r\nDTSTART:{}T090000Z\r\nRRULE:FREQ=YEARLY\r\nEND:VEVENT\r\n", day(1)).repeat(2000);
    assert!(read_all(&format!("BEGIN:VCALENDAR\r\n{series}{changed}END:VCALENDAR\r\n")).len() <= 24_000);
    assert!(began.elapsed().as_secs() < 90, "{:?}", began.elapsed());
}

/// Series that began long ago, and two of them in one file.
#[test]
fn old_series_and_several_in_one_file() {
    let old = expand_events(&event("DTSTART;TZID=Europe/Berlin:20100104T090000\r\nRRULE:FREQ=DAILY"), "r.ics", window());
    assert!((719..=722).contains(&old.len()), "{}", old.len());
    assert!(old.iter().any(|e| e.start.date_naive() == Utc::now().date_naive()));
    let hourly = expand_events(&event(&format!("DTSTART:{}T000000Z\r\nRRULE:FREQ=HOURLY", day(-400))), "r.ics", window());
    assert!(hourly.len() > 17_000, "{}", hourly.len());
    let one = |uid: &str, title: &str| format!("BEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:{0}T0{uid}0000Z\r\nRRULE:FREQ=DAILY;COUNT=2\r\nSUMMARY:{title}\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nRECURRENCE-ID:{0}T0{uid}0000Z\r\nDTSTART:{0}T1{uid}0000Z\r\nSUMMARY:{title} später\r\nEND:VEVENT\r\n", day(3));
    let mut titles: Vec<String> = expand_events(&format!("BEGIN:VCALENDAR\r\n{}{}END:VCALENDAR\r\n", one("1", "A"), one("2", "B")), "r.ics", window()).into_iter().map(|e| e.title).collect();
    titles.sort();
    assert_eq!(titles, ["A", "A später", "B", "B später"]);
}

/// Names of people come from mails and contacts of others. Written into an
/// invitation they must not add lines or parameters of their own.
#[test]
fn names_stay_names() {
    let name = "Max\"; X=1:mailto:a@b\r\nATTENDEE:mailto:evil@example.com\r\nX-A:";
    let start = Utc::now() + chrono::Duration::days(1);
    let input = EventInput {
        title: "Titel\rATTENDEE:mailto:evil@example.com\nX-B:1".into(),
        start,
        end: start + chrono::Duration::hours(1),
        attendees: vec![ondura_mail_core::model::Address::new(Some(name.into()), "max@example.com")],
        ..Default::default()
    };
    let me = ondura_mail_core::model::Address::new(Some(name.into()), "me@example.com");
    let ics = ical::new_event_ics("u", &input, Some(&me));
    let events = read_all(&ics);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].attendees.iter().map(|a| a.address.email.as_str()).collect::<Vec<_>>(), ["max@example.com"]);
    assert_eq!(events[0].organizer.as_ref().unwrap().email, "me@example.com");
    let lines: Vec<&str> = ics.split(['\r', '\n']).filter(|l| !l.is_empty() && !l.starts_with(' ')).collect();
    assert!(!lines.iter().any(|l| l.starts_with("X-") && !l.starts_with("X-MICROSOFT")), "{ics}");
    assert_eq!(lines.iter().filter(|l| l.starts_with("ATTENDEE")).count(), 1);
}
