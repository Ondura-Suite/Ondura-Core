//! Calendars, contacts and tasks of an Ondura Server account: calendars and
//! contacts over EWS (with meeting replies, free/busy, rooms and sharing),
//! task lists over CalDAV, which carries more of a task than EWS (repetition)
//! and is what other apps use too. The server keeps the steps of a task
//! itself and doesn't hand them out; the ones made here stay on this
//! computer.

use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ondura_mail_core::Result;
use ondura_mail_ews::EwsProvider;
use ondura_pim_core::provider::{Availability, EventResponse};
use ondura_pim_core::*;
use ondura_pim_dav::DavProvider;

pub struct OnduraPim {
    pub ews: Arc<EwsProvider>,
    pub dav: DavProvider,
}

#[async_trait]
impl PimProvider for OnduraPim {
    async fn list_collections(&self) -> Result<Vec<RemoteCollection>> {
        let mut out: Vec<RemoteCollection> = self.ews.list_collections().await?.into_iter().filter(|c| c.kind != CollectionKind::Tasks).collect();
        // Without the task lists the rest still works (a server before CalDAV tasks).
        match self.dav.list_collections().await {
            Ok(list) => out.extend(list.into_iter().filter(|c| c.kind == CollectionKind::Tasks)),
            Err(e) => tracing::warn!(error = %e, "no CalDAV task lists"),
        }
        Ok(out)
    }

    async fn sync_events(&self, col: &RemoteCollection, window: Window, state: Option<&str>, known: &Known) -> Result<Changes<EventResource>> {
        self.ews.sync_events(col, window, state, known).await
    }
    async fn create_event(&self, col: &RemoteCollection, input: &EventInput) -> Result<()> {
        self.ews.create_event(col, input).await
    }
    async fn update_event(&self, col: &RemoteCollection, event: &Event, input: &EventInput, scope: EditScope) -> Result<()> {
        self.ews.update_event(col, event, input, scope).await
    }
    async fn delete_event(&self, col: &RemoteCollection, event: &Event, scope: EditScope) -> Result<()> {
        self.ews.delete_event(col, event, scope).await
    }
    fn completes_recurring_tasks(&self) -> bool {
        self.dav.completes_recurring_tasks()
    }
    fn keeps_task_steps(&self) -> bool {
        false
    }
    async fn respond_event(&self, col: &RemoteCollection, event: &Event, response: EventResponse) -> Result<()> {
        self.ews.respond_event(col, event, response).await
    }
    async fn free_busy(&self, emails: &[String], start: DateTime<Utc>, end: DateTime<Utc>) -> Result<Vec<Availability>> {
        self.ews.free_busy(emails, start, end).await
    }
    async fn rooms(&self) -> Result<Vec<Room>> {
        self.ews.rooms().await
    }
    async fn open_shared_calendar(&self, email: &str) -> Result<RemoteCollection> {
        self.ews.open_shared_calendar(email).await
    }
    async fn calendar_permissions(&self, col: &RemoteCollection) -> Result<Vec<CalendarPermission>> {
        self.ews.calendar_permissions(col).await
    }
    async fn share_calendar(&self, col: &RemoteCollection, email: &str, role: &str) -> Result<()> {
        self.ews.share_calendar(col, email, role).await
    }
    async fn unshare_calendar(&self, col: &RemoteCollection, permission_id: &str) -> Result<()> {
        self.ews.unshare_calendar(col, permission_id).await
    }
    async fn propose_time(&self, col: &RemoteCollection, event: &Event, start: DateTime<Utc>, end: DateTime<Utc>, comment: &str) -> Result<()> {
        self.ews.propose_time(col, event, start, end, comment).await
    }
    async fn import_ics(&self, col: &RemoteCollection, ics: &str) -> Result<()> {
        self.ews.import_ics(col, ics).await
    }

    async fn sync_contacts(&self, col: &RemoteCollection, state: Option<&str>, known: &Known) -> Result<Changes<Contact>> {
        self.ews.sync_contacts(col, state, known).await
    }
    async fn save_contact(&self, col: &RemoteCollection, contact: &Contact) -> Result<()> {
        self.ews.save_contact(col, contact).await
    }
    async fn delete_contact(&self, col: &RemoteCollection, contact: &Contact) -> Result<()> {
        self.ews.delete_contact(col, contact).await
    }

    async fn sync_tasks(&self, col: &RemoteCollection, state: Option<&str>, known: &Known) -> Result<Changes<Task>> {
        self.dav.sync_tasks(col, state, known).await
    }
    async fn save_task(&self, col: &RemoteCollection, task: &Task) -> Result<()> {
        self.dav.save_task(col, task).await
    }
    async fn delete_task(&self, col: &RemoteCollection, task: &Task) -> Result<()> {
        self.dav.delete_task(col, task).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ondura_mail_core::model::{Address, EwsConfig};

    /// Against a local Ondura Server (`ONDURA_SERVER_TEST=http://127.0.0.1:8080:test@example.com:secret`).
    #[tokio::test]
    #[ignore]
    async fn task_lists_over_caldav() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let me = Address::new(None, email);
        let cfg = EwsConfig { url: format!("{server}/EWS/Exchange.asmx"), username: email.into(), mailbox: None, product: Some("ondura-server".into()) };
        let p = OnduraPim { ews: EwsProvider::new(cfg, me.clone(), password.into()), dav: ondura_pim_dav::provider(server, email, password, me).unwrap() };
        let cols = p.list_collections().await.unwrap();
        assert!(cols.iter().any(|c| c.kind == CollectionKind::Calendar), "calendars over EWS");
        let tasks = cols.iter().find(|c| c.kind == CollectionKind::Tasks).expect("a task list over CalDAV");
        assert!(tasks.remote_id.contains("/caldav/"), "{}", tasks.remote_id);

        let title = format!("CalDAV-Aufgabe {}", Utc::now().timestamp_millis());
        let rule = Recurrence { freq: Freq::Weekly, interval: 1, by_day: vec![], until: None, count: None };
        let task = Task { title: title.clone(), due: chrono::NaiveDate::from_ymd_opt(2026, 12, 7), recurrence: Some(rule.clone()), ..Default::default() };
        p.save_task(tasks, &task).await.unwrap();
        let got = p.sync_tasks(tasks, None, &Known::default()).await.unwrap().upserted.into_iter().find(|t| t.title == title).expect("created");
        assert_eq!(got.recurrence.as_ref().map(|r| r.freq), Some(Freq::Weekly), "repetition on the server");
        p.delete_task(tasks, &got).await.unwrap();
        assert!(!p.sync_tasks(tasks, None, &Known::default()).await.unwrap().upserted.iter().any(|t| t.title == title));
    }
}
