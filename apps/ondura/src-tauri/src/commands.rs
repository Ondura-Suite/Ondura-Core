//! Tauri commands called from the frontend (see `src/lib/api.ts`).

use std::path::PathBuf;
use std::sync::Arc;

use ondura_mail_core::{MailProvider, OutboxItem};
use ondura_mail_core::model::*;
use ondura_mail_core::secrets::{password_key, refresh_token_key};
use ondura_mail_ews::EwsProvider;
use ondura_mail_graph::GraphProvider;
use ondura_mail_imap::ImapProvider;
use serde::Deserialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::state::{AppSettings, AppState};
use crate::windows;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Client id of the Entra ID app registration, injected at build time
/// (`ONDURA_GRAPH_CLIENT_ID=... cargo tauri build`). It never leaves the Rust
/// side: accounts that use it store an empty client id, and the UI only learns
/// *whether* a built-in id exists.
const DEFAULT_GRAPH_CLIENT_ID: Option<&str> = option_env!("ONDURA_GRAPH_CLIENT_ID");

fn builtin_client_id() -> Option<&'static str> {
    DEFAULT_GRAPH_CLIENT_ID.map(str::trim).filter(|s| !s.is_empty())
}

/// Client id to sign in with: the account's own one, or the built-in one.
pub fn effective_client_id(stored: &str) -> Result<String, String> {
    let stored = stored.trim();
    if !stored.is_empty() {
        return Ok(stored.to_string());
    }
    builtin_client_id().map(str::to_string).ok_or_else(|| ondura_i18n::tr!("Keine Anwendungs-ID (Client-ID) für Microsoft 365 hinterlegt"))
}

/// Hides the built-in client id from everything sent to the UI.
fn redact(mut account: Account) -> Account {
    if let AccountKind::Graph(cfg) = &mut account.kind
        && builtin_client_id().is_some_and(|id| id == cfg.client_id.trim())
    {
        cfg.client_id.clear();
    }
    account
}

const ACCOUNT_COLORS: [&str; 6] = ["#4f54d4", "#107c41", "#c239b3", "#ca5010", "#0e7a8a", "#6b4fbb"];

pub(crate) fn next_color(state: &AppState) -> String {
    let n = state.store().list_accounts().map(|a| a.len()).unwrap_or(0);
    ACCOUNT_COLORS[n % ACCOUNT_COLORS.len()].to_string()
}

// ------------------------------------------------------------------ accounts

/// Mail accounts (Ondura Mail).
#[tauri::command]
pub fn list_accounts(state: State<'_, AppState>) -> CmdResult<Vec<Account>> {
    Ok(state.store().list_accounts().map_err(err)?.into_iter().filter(Account::has_mail).map(redact).collect())
}

/// All accounts incl. calendar/contacts-only ones.
#[tauri::command]
pub fn list_all_accounts(state: State<'_, AppState>) -> CmdResult<Vec<Account>> {
    Ok(state.store().list_accounts().map_err(err)?.into_iter().map(redact).collect())
}

#[tauri::command]
pub fn has_builtin_graph_client_id() -> bool {
    builtin_client_id().is_some()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewImapAccount {
    display_name: String,
    email: String,
    password: String,
    config: ImapConfig,
}

#[tauri::command]
pub async fn add_imap_account(state: State<'_, AppState>, input: NewImapAccount) -> CmdResult<Account> {
    let account = Account {
        id: uuid::Uuid::new_v4().to_string(),
        display_name: input.display_name.trim().to_string(),
        email: input.email.trim().to_string(),
        kind: AccountKind::Imap(input.config.clone()),
        color: Some(next_color(&state)),
        signature: None,
        dav: None,
    };
    // Verify the credentials before saving anything.
    let provider = ImapProvider::new(input.config, Address::new(Some(account.display_name.clone()), &account.email), input.password.clone());
    provider.test_login().await.map_err(|e| ondura_i18n::tr!("Anmeldung am IMAP-Server fehlgeschlagen: {0}", e))?;

    drop(provider);
    state.secrets.set(&password_key(&account.id), &input.password).map_err(err)?;
    state.store().upsert_account(&account).map_err(err)?;
    state.activate(&account).map_err(err)?;
    Ok(redact(account))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewEwsAccount {
    display_name: String,
    email: String,
    password: String,
    config: EwsConfig,
}

/// Exchange Server (on-premises) via EWS.
#[tauri::command]
pub async fn add_ews_account(state: State<'_, AppState>, mut input: NewEwsAccount) -> CmdResult<Account> {
    // An Ondura Server behind the address is marked as such.
    if input.config.product.is_none() && crate::ondura_server::identify(&input.config.url).await.is_some() {
        input.config.product = Some(ondura_mail_core::ONDURA_SERVER.into());
    }
    let ondura = input.config.is_ondura_server();
    let account = Account {
        id: uuid::Uuid::new_v4().to_string(),
        display_name: input.display_name.trim().to_string(),
        email: input.email.trim().to_string(),
        kind: AccountKind::Ews(input.config.clone()),
        color: Some(next_color(&state)),
        signature: None,
        dav: None,
    };
    let provider = EwsProvider::new(input.config, Address::new(Some(account.display_name.clone()), &account.email), input.password.clone());
    provider.test_login().await.map_err(|e| {
        if ondura {
            ondura_i18n::tr!("Verbindung zum Ondura Server fehlgeschlagen: {0}", e)
        } else {
            ondura_i18n::tr!("Verbindung zum Exchange-Server fehlgeschlagen: {0}", e)
        }
    })?;
    state.secrets.set(&password_key(&account.id), &input.password).map_err(err)?;
    state.store().upsert_account(&account).map_err(err)?;
    state.activate(&account).map_err(err)?;
    Ok(redact(account))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGraphAccount {
    tenant: String,
    client_id: String,
}

#[tauri::command]
pub async fn add_graph_account(app: AppHandle, state: State<'_, AppState>, input: NewGraphAccount) -> CmdResult<Account> {
    let id = uuid::Uuid::new_v4().to_string();
    // Empty = built-in id; it is resolved here and not stored with the account.
    let stored_client_id = input.client_id.trim().to_string();
    let client_id = effective_client_id(&stored_client_id)?;
    let http = ondura_mail_graph::http_client();
    let opener = app.clone();
    let token = ondura_mail_graph::login_interactive(&http, &input.tenant, &client_id, move |url| {
        opener.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Microsoft-Anmeldung fehlgeschlagen: {e}"))?;

    let provider = GraphProvider::new(input.tenant.clone(), client_id, Arc::clone(&state.secrets), refresh_token_key(&id));
    provider.tokens().store(&token).await.map_err(err)?;
    let me = provider.me().await.map_err(err)?;

    let account = Account {
        id,
        display_name: me.display_name.clone().unwrap_or_else(|| me.email()),
        email: me.email(),
        kind: AccountKind::Graph(GraphConfig { tenant: input.tenant, client_id: stored_client_id, mailbox: None }),
        color: Some(next_color(&state)),
        signature: None,
        dav: None,
    };
    drop(provider);
    state.store().upsert_account(&account).map_err(err)?;
    state.activate(&account).map_err(err)?;
    Ok(redact(account))
}

/// Open a shared mailbox with the rights of an existing Microsoft 365 or
/// Exchange account. The new account gets its own copy of the sign-in
/// (refresh token or password), so it can be removed independently.
#[tauri::command]
pub async fn add_shared_mailbox(app: AppHandle, state: State<'_, AppState>, parent_id: String, address: String, display_name: String) -> CmdResult<Account> {
    let address = address.trim().to_string();
    if !address.contains('@') {
        return Err(ondura_i18n::tr!("Bitte die E-Mail-Adresse des freigegebenen Postfachs angeben"));
    }
    let parent = state.store().get_account(&parent_id).map_err(err)?;
    let id = uuid::Uuid::new_v4().to_string();
    let name = if display_name.trim().is_empty() { address.clone() } else { display_name.trim().to_string() };
    let kind = match &parent.kind {
        AccountKind::Graph(cfg) => {
            let client_id = effective_client_id(&cfg.client_id)?;
            let refresh = state.secrets.get(&refresh_token_key(&parent_id)).map_err(err)?.ok_or_else(|| ondura_i18n::tr!("Das Konto ist nicht angemeldet"))?;
            state.secrets.set(&refresh_token_key(&id), &refresh).map_err(err)?;
            let probe = GraphProvider::shared(cfg.tenant.clone(), client_id.clone(), Arc::clone(&state.secrets), refresh_token_key(&id), &address);
            let mut test = probe.list_folders().await;
            if matches!(&test, Err(e) if matches!(e, ondura_mail_core::Error::Auth(_))) {
                // Signed in before Ondura asked for the `.Shared` permissions:
                // sign in again (this also refreshes the parent account).
                let http = ondura_mail_graph::http_client();
                let opener = app.clone();
                let token = ondura_mail_graph::login_interactive(&http, &cfg.tenant, &client_id, move |url| {
                    opener.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| format!("Microsoft-Anmeldung fehlgeschlagen: {e}"))?;
                if let Some(rt) = &token.refresh_token {
                    state.secrets.set(&refresh_token_key(&parent_id), rt).map_err(err)?;
                }
                probe.tokens().store(&token).await.map_err(err)?;
                probe.tokens().invalidate().await;
                test = probe.list_folders().await;
            }
            if let Err(e) = test {
                let _ = state.secrets.delete(&refresh_token_key(&id));
                return Err(ondura_i18n::tr!("Postfach {0} lässt sich nicht öffnen: {1}", address, e));
            }
            AccountKind::Graph(GraphConfig { tenant: cfg.tenant.clone(), client_id: cfg.client_id.clone(), mailbox: Some(address.clone()) })
        }
        AccountKind::Ews(cfg) => {
            let password = state.secrets.get(&password_key(&parent_id)).map_err(err)?.ok_or_else(|| ondura_i18n::tr!("Kein Passwort gespeichert"))?;
            let shared = EwsConfig { url: cfg.url.clone(), username: cfg.username.clone(), mailbox: Some(address.clone()), product: cfg.product.clone() };
            let probe = EwsProvider::new(shared.clone(), Address::new(Some(name.clone()), &address), password.clone());
            probe.list_folders().await.map_err(|e| ondura_i18n::tr!("Postfach {0} lässt sich nicht öffnen: {1}", address, e))?;
            state.secrets.set(&password_key(&id), &password).map_err(err)?;
            AccountKind::Ews(shared)
        }
        _ => return Err(ondura_i18n::tr!("Freigegebene Postfächer gibt es nur bei Microsoft-365- und Exchange-Konten")),
    };
    let account = Account { id, display_name: name, email: address, kind, color: Some(next_color(&state)), signature: None, dav: None };
    state.store().upsert_account(&account).map_err(err)?;
    state.activate(&account).map_err(err)?;
    Ok(redact(account))
}

/// Automatic replies (out of office) of an account.
#[tauri::command]
pub async fn get_auto_reply(state: State<'_, AppState>, account_id: String) -> CmdResult<ondura_mail_core::AutoReply> {
    state.engine.auto_reply(&account_id).await.map_err(auto_reply_err)
}

#[tauri::command]
pub async fn set_auto_reply(state: State<'_, AppState>, account_id: String, reply: ondura_mail_core::AutoReply) -> CmdResult<()> {
    state.engine.set_auto_reply(&account_id, &reply).await.map_err(auto_reply_err)
}

fn auto_reply_err(e: ondura_mail_core::Error) -> String {
    match e {
        ondura_mail_core::Error::Unsupported(msg) if msg == "automatic replies" => ondura_i18n::tr!("Dieses Konto unterstützt keine automatischen Antworten"),
        ondura_mail_core::Error::Unsupported(msg) => msg,
        other => other.to_string(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDavAccount {
    display_name: String,
    email: String,
    password: String,
    url: String,
    #[serde(default)]
    username: String,
}

/// Calendars, contacts and tasks from a CalDAV/CardDAV server (e.g. Nextcloud).
#[tauri::command]
pub async fn add_dav_account(state: State<'_, AppState>, input: NewDavAccount) -> CmdResult<Account> {
    let cfg = DavConfig { url: input.url.trim().to_string(), username: input.username.trim().to_string() };
    let user = if cfg.username.is_empty() { input.email.trim().to_string() } else { cfg.username.clone() };
    let owner = Address::new(Some(input.display_name.clone()), input.email.trim());
    let backend = ondura_pim_dav::DavBackend::new(&cfg.url, &user, &input.password, owner).map_err(err)?;
    let found = backend.test().await.map_err(|e| format!("Verbindung zum CalDAV-/CardDAV-Server fehlgeschlagen: {e}"))?;
    if found == 0 {
        return Err(ondura_i18n::tr!("Auf dem Server wurden keine Kalender oder Adressbücher gefunden"));
    }
    let account = Account {
        id: uuid::Uuid::new_v4().to_string(),
        display_name: input.display_name.trim().to_string(),
        email: input.email.trim().to_string(),
        kind: AccountKind::Dav(cfg),
        color: Some(next_color(&state)),
        signature: None,
        dav: None,
    };
    state.secrets.set(&password_key(&account.id), &input.password).map_err(err)?;
    state.store().upsert_account(&account).map_err(err)?;
    state.activate(&account).map_err(err)?;
    Ok(redact(account))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUpdate {
    display_name: String,
    signature: Option<String>,
    color: Option<String>,
}

#[tauri::command]
pub fn update_account(state: State<'_, AppState>, account_id: String, update: AccountUpdate) -> CmdResult<Account> {
    let mut account = state.store().get_account(&account_id).map_err(err)?;
    let name_changed = account.display_name != update.display_name.trim();
    account.display_name = update.display_name.trim().to_string();
    account.signature = update.signature.filter(|s| !s.trim().is_empty());
    if update.color.is_some() {
        account.color = update.color;
    }
    state.store().upsert_account(&account).map_err(err)?;
    if name_changed {
        // The sender name is baked into the IMAP adapter.
        let _ = state.activate(&account);
    }
    Ok(redact(account))
}

/// New password for an IMAP or Exchange account (after the server rejected the old one).
#[tauri::command]
pub async fn update_password(state: State<'_, AppState>, account_id: String, password: String) -> CmdResult<()> {
    let account = state.store().get_account(&account_id).map_err(err)?;
    let from = Address::new(Some(account.display_name.clone()), &account.email);
    let provider: Arc<dyn ondura_mail_core::MailProvider> = match &account.kind {
        AccountKind::Imap(cfg) => {
            let p = ImapProvider::new(cfg.clone(), from, password.clone());
            p.test_login().await.map_err(|e| format!("Anmeldung fehlgeschlagen: {e}"))?;
            p
        }
        AccountKind::Ews(cfg) => {
            let p = EwsProvider::new(cfg.clone(), from, password.clone());
            p.test_login().await.map_err(|e| format!("Anmeldung fehlgeschlagen: {e}"))?;
            p
        }
        AccountKind::Graph(_) => return Err(ondura_i18n::tr!("Microsoft-365-Konten melden sich im Browser an")),
        AccountKind::Dav(cfg) => {
            let user = if cfg.username.is_empty() { account.email.clone() } else { cfg.username.clone() };
            let backend = ondura_pim_dav::DavBackend::new(&cfg.url, &user, &password, from).map_err(err)?;
            backend.test().await.map_err(|e| format!("Anmeldung fehlgeschlagen: {e}"))?;
            state.secrets.set(&password_key(&account_id), &password).map_err(err)?;
            state.activate(&account).map_err(err)?;
            return Ok(());
        }
    };
    drop(provider);
    state.secrets.set(&password_key(&account_id), &password).map_err(err)?;
    state.activate(&account).map_err(err)?;
    state.engine.retry_pending(&account_id).map_err(err)?;
    sync_now(&state, account_id);
    Ok(())
}

/// Sign in to Microsoft again (expired or revoked refresh token).
#[tauri::command]
pub async fn reauth_graph(app: AppHandle, state: State<'_, AppState>, account_id: String) -> CmdResult<()> {
    let account = state.store().get_account(&account_id).map_err(err)?;
    let AccountKind::Graph(cfg) = &account.kind else {
        return Err(ondura_i18n::tr!("Nur für Microsoft-365-Konten"));
    };
    let http = ondura_mail_graph::http_client();
    let opener = app.clone();
    let client_id = effective_client_id(&cfg.client_id)?;
    let token = ondura_mail_graph::login_interactive(&http, &cfg.tenant, &client_id, move |url| {
        opener.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Microsoft-Anmeldung fehlgeschlagen: {e}"))?;
    let provider = GraphProvider::new(cfg.tenant.clone(), client_id, Arc::clone(&state.secrets), refresh_token_key(&account_id));
    provider.tokens().store(&token).await.map_err(err)?;
    drop(provider);
    state.activate(&account).map_err(err)?;
    state.engine.retry_pending(&account_id).map_err(err)?;
    sync_now(&state, account_id);
    Ok(())
}

#[tauri::command]
pub fn account_statuses(state: State<'_, AppState>) -> Vec<AccountStatus> {
    state.engine.statuses()
}

pub(crate) fn sync_now(state: &AppState, account_id: String) {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn(async move {
        let _ = engine.sync_account(&account_id).await;
    });
}

/// New order of the mail accounts (folder pane, sender list), shown in all windows.
#[tauri::command]
pub fn reorder_accounts(app: AppHandle, state: State<'_, AppState>, account_ids: Vec<String>) -> CmdResult<()> {
    state.store().reorder_accounts(&account_ids).map_err(err)?;
    let _ = tauri::Emitter::emit(&app, "mail-accounts-changed", ());
    Ok(())
}

#[tauri::command]
pub fn remove_account(state: State<'_, AppState>, account_id: String) -> CmdResult<()> {
    if let Ok(account) = state.store().get_account(&account_id) {
        crate::ondura_account::mail_account_removed(&account);
    }
    state.engine.unregister(&account_id);
    state.pim.unregister(&account_id).map_err(err)?;
    let _ = state.secrets.delete(&password_key(&account_id));
    let _ = state.secrets.delete(&refresh_token_key(&account_id));
    state.store().delete_account(&account_id).map_err(err)
}

// ------------------------------------------------------------------ reading

#[tauri::command]
pub fn list_folders(state: State<'_, AppState>, account_id: String) -> CmdResult<Vec<Folder>> {
    state.store().list_folders(&account_id).map_err(err)
}

#[tauri::command]
pub fn list_messages(state: State<'_, AppState>, folder_id: String, offset: u32, limit: u32, focused: Option<bool>) -> CmdResult<Vec<MessageSummary>> {
    state.engine.list_messages(&folder_id, offset, limit.min(1000), focused).map_err(err)
}

/// Unread counts of the "Focused" and "Other" tabs.
#[tauri::command]
pub fn focus_unread(state: State<'_, AppState>, folder_id: String) -> CmdResult<(u32, u32)> {
    state.engine.focus_unread(&folder_id).map_err(err)
}

#[tauri::command]
pub fn set_focused(state: State<'_, AppState>, message_id: String, focused: bool, always: bool) -> CmdResult<()> {
    state.engine.set_focused(&message_id, focused, always).map_err(err)
}

#[tauri::command]
pub fn set_pinned(state: State<'_, AppState>, message_id: String, pinned: bool) -> CmdResult<()> {
    state.engine.set_pinned(&message_id, pinned).map_err(err)
}

#[tauri::command]
pub async fn snooze_message(state: State<'_, AppState>, message_id: String, until: Option<chrono::DateTime<chrono::Utc>>) -> CmdResult<()> {
    state.engine.snooze(&message_id, until).await.map_err(err)
}

#[tauri::command]
pub fn snoozed_messages(state: State<'_, AppState>) -> CmdResult<Vec<MessageSummary>> {
    state.engine.snoozed().map_err(err)
}

#[tauri::command]
pub async fn ignore_conversation(state: State<'_, AppState>, message_id: String, ignore: bool) -> CmdResult<()> {
    state.engine.ignore_conversation(&message_id, ignore).await.map_err(err)
}

#[tauri::command]
pub async fn sweep(state: State<'_, AppState>, message_id: String, action: ondura_mail_core::sync::SweepAction) -> CmdResult<usize> {
    state.engine.sweep(&message_id, action).await.map_err(err)
}

#[tauri::command]
pub async fn block_sender(state: State<'_, AppState>, message_id: String) -> CmdResult<()> {
    state.engine.block_sender(&message_id).await.map_err(err)
}

/// Recipient suggestions from the global address list and frequent contacts.
#[tauri::command]
pub async fn search_people(state: State<'_, AppState>, query: String, limit: Option<usize>) -> CmdResult<Vec<DirectoryEntry>> {
    state.engine.search_people(&query, limit.unwrap_or(12).min(50)).await.map_err(err)
}

/// Manager and direct reports from the directory (Microsoft 365).
#[tauri::command]
pub async fn org_info(state: State<'_, AppState>, email: String) -> CmdResult<Option<OrgInfo>> {
    match state.engine.org_info(&email).await {
        Ok(i) => Ok(Some(i)),
        Err(ondura_mail_core::Error::Unsupported(_) | ondura_mail_core::Error::NotFound(_)) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// Flagged messages of all accounts.
#[tauri::command]
pub fn flagged_messages(state: State<'_, AppState>) -> CmdResult<Vec<MessageSummary>> {
    state.engine.flagged(500).map_err(err)
}

/// Profile picture of a person (from an Ondura Server account) as `data:` URL.
#[tauri::command]
pub async fn person_photo(state: State<'_, AppState>, email: String) -> CmdResult<Option<String>> {
    use base64::Engine;
    Ok(state.engine.person_photo(&email).await.map(|p| format!("data:{};base64,{}", p.content_type, base64::engine::general_purpose::STANDARD.encode(&p.data))))
}

/// BIMI logo of a sender domain (from an Ondura Server account) as `data:` URL.
#[tauri::command]
pub async fn sender_logo(state: State<'_, AppState>, domain: String) -> CmdResult<Option<String>> {
    use base64::Engine;
    Ok(state.engine.sender_logo(&domain).await.map(|p| format!("data:{};base64,{}", p.content_type, base64::engine::general_purpose::STANDARD.encode(&p.data))))
}

/// Sets (`data` = base64 image) or removes the account's own profile picture.
#[tauri::command]
pub async fn set_account_photo(state: State<'_, AppState>, account_id: String, data: Option<String>, content_type: Option<String>) -> CmdResult<()> {
    use base64::Engine;
    let photo = match data {
        Some(d) => Some(ondura_mail_core::model::Photo {
            content_type: content_type.unwrap_or_else(|| "image/png".into()),
            data: base64::engine::general_purpose::STANDARD.decode(d.as_bytes()).map_err(|e| e.to_string())?,
        }),
        None => None,
    };
    state.engine.set_photo(&account_id, photo.as_ref()).await.map_err(err)
}

#[tauri::command]
pub async fn mailbox_quota(state: State<'_, AppState>, account_id: String) -> CmdResult<Option<Quota>> {
    match state.engine.quota(&account_id).await {
        Ok(q) => Ok(Some(q)),
        Err(ondura_mail_core::Error::Unsupported(_)) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command]
pub fn search_messages(state: State<'_, AppState>, query: String) -> CmdResult<Vec<MessageSummary>> {
    state.store().search(&query, None, 200).map_err(err)
}

/// Search the mailboxes on the servers (hits are cached locally).
#[tauri::command]
pub async fn search_server(state: State<'_, AppState>, query: String) -> CmdResult<Vec<MessageSummary>> {
    state.engine.search_server(query.trim(), 50).await.map_err(err)
}

/// All messages of the conversation a message belongs to, oldest first.
#[tauri::command]
pub fn conversation(state: State<'_, AppState>, message_id: String) -> CmdResult<Vec<MessageSummary>> {
    state.engine.conversation(&message_id).map_err(err)
}

#[tauri::command]
pub fn thread_counts(state: State<'_, AppState>, account_id: String, keys: Vec<String>) -> CmdResult<std::collections::HashMap<String, u32>> {
    state.engine.thread_counts(&account_id, &keys).map_err(err)
}

#[tauri::command]
pub async fn set_categories(state: State<'_, AppState>, message_id: String, categories: Vec<String>) -> CmdResult<()> {
    state.engine.set_categories(&message_id, &categories).await.map_err(err)
}

/// Creates a category or changes its colour (`#rrggbb`).
#[tauri::command]
pub async fn save_category(state: State<'_, AppState>, name: String, color: Option<String>) -> CmdResult<()> {
    state.engine.upsert_category(&name, color.as_deref()).await.map_err(err)
}

#[tauri::command]
pub async fn rename_category(state: State<'_, AppState>, old_name: String, new_name: String) -> CmdResult<()> {
    state.engine.rename_category(&old_name, &new_name).await.map_err(err)
}

#[tauri::command]
pub async fn delete_category(state: State<'_, AppState>, name: String) -> CmdResult<()> {
    state.engine.delete_category(&name).await.map_err(err)
}

/// Known colour categories with the colours their servers give them.
#[tauri::command]
pub async fn categories(state: State<'_, AppState>) -> CmdResult<Vec<ondura_mail_core::model::CategoryDef>> {
    state.engine.category_list().await.map_err(err)
}

/// The app's rules and those the accounts' servers run.
#[tauri::command]
pub async fn rules(state: State<'_, AppState>) -> CmdResult<Vec<MailRule>> {
    state.engine.all_rules().await.map_err(err)
}

#[tauri::command]
pub async fn save_rules(state: State<'_, AppState>, rules: Vec<MailRule>) -> CmdResult<()> {
    state.engine.save_all_rules(&rules).await.map_err(err)
}

/// Fetch older messages from the server; returns how many were added.
#[tauri::command]
pub async fn load_older(state: State<'_, AppState>, folder_id: String, limit: usize) -> CmdResult<usize> {
    state.engine.load_older(&folder_id, limit.clamp(1, 500)).await.map_err(err)
}

#[tauri::command]
pub async fn get_message(state: State<'_, AppState>, message_id: String) -> CmdResult<MessageDetail> {
    state.engine.get_message(&message_id).await.map_err(err)
}

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() { "Anhang".into() } else { cleaned }
}

/// Unused path in `dir` for `name` ("file (1).pdf" if "file.pdf" exists).
fn unique_path(dir: &std::path::Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    (1..)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|p| !p.exists())
        .expect("infinite iterator")
}

/// Save an attachment to the Downloads folder and open it with the default app.
/// Text content of an attachment (e.g. an iCalendar invitation).
#[tauri::command]
pub async fn attachment_text(state: State<'_, AppState>, message_id: String, attachment_id: String) -> CmdResult<String> {
    let bytes = state.engine.get_attachment(&message_id, &attachment_id).await.map_err(err)?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("Anhang ist zu groß".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub async fn open_attachment(app: AppHandle, state: State<'_, AppState>, message_id: String, attachment_id: String, file_name: String) -> CmdResult<String> {
    let bytes = state.engine.get_attachment(&message_id, &attachment_id).await.map_err(err)?;
    let dir = directories::UserDirs::new()
        .and_then(|d| d.download_dir().map(PathBuf::from))
        .or_else(|| directories::UserDirs::new().map(|d| d.home_dir().to_path_buf()))
        .ok_or_else(|| ondura_i18n::tr!("Kein Download-Ordner gefunden"))?;
    let name = safe_file_name(&file_name);
    let path = unique_path(&dir, &name);
    std::fs::write(&path, bytes).map_err(err)?;
    // Marked as coming from the internet, like a browser download, so Windows
    // (SmartScreen, Office's Protected View) treats it with care.
    #[cfg(windows)]
    let _ = std::fs::write(format!("{}:Zone.Identifier", path.display()), "[ZoneTransfer]\r\nZoneId=3\r\n");
    let path_str = path.to_string_lossy().into_owned();
    // Programs and scripts from a mail are only saved, never started.
    if runs_code(&name) {
        return Err(ondura_i18n::tr!("Dieser Dateityp kann Programme starten und wird deshalb nicht geöffnet. Die Datei wurde im Download-Ordner gespeichert."));
    }
    app.opener().open_path(&path_str, None::<&str>).map_err(err)?;
    Ok(path_str)
}

/// File types that start programs or scripts when opened (what Outlook
/// blocks in mail), so an attachment of that kind is not opened.
fn runs_code(name: &str) -> bool {
    const TYPES: &[&str] = &[
        "ade", "adp", "app", "appimage", "application", "appref-ms", "appx", "appxbundle", "bas", "bat", "cer", "chm", "cmd", "com", "command", "cpl", "crt", "csh", "der", "desktop", "diagcab", "dll", "exe", "fxp",
        "gadget", "hlp", "hta", "inf", "ins", "iso", "img", "isp", "its", "jar", "jnlp", "js", "jse", "ksh", "lnk", "mad", "maf", "mag", "mam", "maq", "mar", "mas", "mat", "mau", "mav", "maw",
        "mcf", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "msc", "msh", "msh1", "msh2", "mshxml", "msi", "msix", "msixbundle", "msp", "mst", "ocx", "ops", "pcd", "pif", "pkg", "pl", "plg", "prf", "prg", "ps1",
        "ps1xml", "ps2", "psc1", "psd1", "psm1", "py", "pyc", "pyw", "rb", "reg", "run", "scf", "scr", "sct", "search-ms", "settingcontent-ms", "sh", "shb", "shs", "url", "vb", "vbe",
        "vbp", "vbs", "vhd", "vhdx", "vsmacros", "vsw", "webloc", "ws", "wsc", "wsf", "wsh", "xbap", "xll", "xnk",
    ];
    // Windows ignores dots and spaces at the end of a name ("a.exe. ").
    let name = name.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    name.rsplit_once('.').is_some_and(|(_, ext)| TYPES.contains(&ext))
}

// ------------------------------------------------- dragging out of a window

/// A fresh temporary folder for files dragged out of Ondura (older ones
/// are cleaned up on the way).
fn drag_dir() -> Result<PathBuf, String> {
    let base = crate::private::temp_dir().join("ondura-drag");
    if let Ok(entries) = std::fs::read_dir(&base) {
        for e in entries.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d.as_secs() > 24 * 3600));
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let dir = base.join(format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

/// An attachment as a file to drag out (onto the desktop, into Explorer).
#[tauri::command]
pub async fn drag_prepare_attachment(state: State<'_, AppState>, message_id: String, attachment_id: String, file_name: String) -> CmdResult<String> {
    let bytes = state.engine.get_attachment(&message_id, &attachment_id).await.map_err(err)?;
    let path = drag_dir()?.join(safe_file_name(&file_name));
    std::fs::write(&path, bytes).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// A message as `.eml` file to drag out.
#[tauri::command]
pub async fn drag_prepare_message(state: State<'_, AppState>, message_id: String, file_name: String) -> CmdResult<String> {
    let raw = state.engine.message_raw(&message_id).await.map_err(err)?;
    let name = safe_file_name(&file_name);
    let name = if name.to_ascii_lowercase().ends_with(".eml") { name } else { format!("{name}.eml") };
    let path = drag_dir()?.join(name);
    std::fs::write(&path, raw).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Starts a system drag of files out of the window (the mouse button is
/// still down from the drag that started in the page).
#[tauri::command]
pub fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> CmdResult<()> {
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let item = drag::DragItem::Files(paths.into_iter().map(PathBuf::from).collect());
            let image = drag::Image::Raw(include_bytes!("../icons/32x32.png").to_vec());
            let options = drag::Options::default();
            #[cfg(target_os = "linux")]
            let result = w.gtk_window().map_err(|e| e.to_string()).and_then(|gw| drag::start_drag(&gw, item, image, |_, _| {}, options).map_err(|e| e.to_string()));
            #[cfg(not(target_os = "linux"))]
            let result = drag::start_drag(&w, item, image, |_, _| {}, options).map_err(|e| e.to_string());
            if let Err(e) = result {
                tracing::warn!(error = %e, "drag out failed");
            }
        })
        .map_err(err)
}

// ------------------------------------------------------------------ actions

#[tauri::command]
pub async fn set_read(state: State<'_, AppState>, message_id: String, read: bool) -> CmdResult<()> {
    state.engine.set_read(&message_id, read).await.map_err(err)
}

#[tauri::command]
pub async fn set_flagged(state: State<'_, AppState>, message_id: String, flagged: bool) -> CmdResult<()> {
    state.engine.set_flagged(&message_id, flagged).await.map_err(err)
}

#[tauri::command]
pub async fn set_follow_up(state: State<'_, AppState>, message_id: String, follow_up: FollowUp) -> CmdResult<()> {
    state.engine.set_follow_up(&message_id, follow_up).await.map_err(err)
}

#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, account_id: String, parent_folder_id: Option<String>, name: String) -> CmdResult<()> {
    state.engine.create_folder(&account_id, parent_folder_id.as_deref(), &name).await.map_err(err)
}

#[tauri::command]
pub async fn rename_folder(state: State<'_, AppState>, folder_id: String, name: String) -> CmdResult<()> {
    state.engine.rename_folder(&folder_id, &name).await.map_err(err)
}

#[tauri::command]
pub async fn delete_folder(state: State<'_, AppState>, folder_id: String) -> CmdResult<()> {
    state.engine.delete_folder(&folder_id).await.map_err(err)
}

#[tauri::command]
pub async fn mark_folder_read(state: State<'_, AppState>, folder_id: String) -> CmdResult<()> {
    state.engine.mark_folder_read(&folder_id).await.map_err(err)
}

#[tauri::command]
pub async fn mark_account_read(state: State<'_, AppState>, account_id: String) -> CmdResult<usize> {
    state.engine.mark_account_read(&account_id).await.map_err(err)
}

#[tauri::command]
pub async fn empty_folder(state: State<'_, AppState>, folder_id: String) -> CmdResult<()> {
    state.engine.empty_folder(&folder_id).await.map_err(err)
}

#[tauri::command]
pub async fn move_message(state: State<'_, AppState>, message_id: String, target_folder_id: String) -> CmdResult<()> {
    state.engine.move_message(&message_id, &target_folder_id).await.map_err(err)
}

/// Copy (`keep`) or move a message into a folder of any account.
#[tauri::command]
pub async fn copy_message(state: State<'_, AppState>, message_id: String, target_folder_id: String, keep: bool) -> CmdResult<()> {
    state.engine.copy_message(&message_id, &target_folder_id, keep).await.map_err(err)
}

/// Open files dropped onto a window, each in its app; returns the names of
/// files no app opens.
/// Async: it may create windows (see `open_app`).
#[tauri::command]
pub async fn open_files(app: tauri::AppHandle, paths: Vec<String>) -> Vec<String> {
    crate::windows::open_files(&app, &paths)
}

/// Bcc recipients of a draft (opened again for editing).
#[tauri::command]
pub async fn draft_bcc(state: State<'_, AppState>, message_id: String) -> CmdResult<Vec<Address>> {
    state.engine.draft_bcc(&message_id).await.map_err(err)
}

/// Save a message as `.eml` file.
#[tauri::command]
pub async fn save_message_eml(state: State<'_, AppState>, message_id: String, path: String) -> CmdResult<()> {
    let raw = state.engine.message_raw(&message_id).await.map_err(err)?;
    tokio::fs::write(&path, raw).await.map_err(|e| e.to_string())
}

/// Import `.eml` messages (their bytes) into a folder.
#[tauri::command]
pub async fn import_messages(state: State<'_, AppState>, folder_id: String, messages: Vec<Vec<u8>>) -> CmdResult<()> {
    state.engine.import_messages(&folder_id, &messages).await.map_err(err)
}

/// Write every message of an account to a mailbox archive (ZIP) at `path`;
/// progress arrives as `mail-sync` events of type `transfer`.
#[tauri::command]
pub async fn export_mailbox(state: State<'_, AppState>, account_id: String, path: String) -> CmdResult<ondura_mail_core::TransferSummary> {
    state.engine.export_mailbox(&account_id, std::path::Path::new(&path)).await.map_err(err)
}

/// Import mailbox archives, `.mbox` and `.eml` files into an account.
#[tauri::command]
pub async fn import_mailbox(state: State<'_, AppState>, account_id: String, paths: Vec<String>) -> CmdResult<ondura_mail_core::TransferSummary> {
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(Into::into).collect();
    state.engine.import_mailbox(&account_id, &paths).await.map_err(err)
}

/// Stop a running mailbox export or import.
#[tauri::command]
pub fn cancel_mailbox_transfer(state: State<'_, AppState>) {
    state.engine.cancel_transfer();
}

#[tauri::command]
pub async fn delete_message(state: State<'_, AppState>, message_id: String) -> CmdResult<()> {
    state.engine.delete_message(&message_id).await.map_err(err)
}

#[tauri::command]
pub async fn archive_message(state: State<'_, AppState>, message_id: String) -> CmdResult<()> {
    state.engine.archive_message(&message_id).await.map_err(err)
}

/// Delete, archive or move many messages at once (`action`: "delete",
/// "archive" or "move" with `target_folder_id`).
#[tauri::command]
pub async fn bulk_messages(
    state: State<'_, AppState>,
    message_ids: Vec<String>,
    action: String,
    target_folder_id: Option<String>,
) -> CmdResult<ondura_mail_core::BulkOutcome> {
    use ondura_mail_core::BulkAction;
    let action = match (action.as_str(), target_folder_id.as_deref()) {
        ("delete", _) => BulkAction::Delete,
        ("archive", _) => BulkAction::Archive,
        ("move", Some(t)) => BulkAction::Move(t),
        _ => return Err(format!("unknown bulk action {action}")),
    };
    state.engine.bulk_messages(&message_ids, action).await.map_err(err)
}

/// Queues the message; the result arrives as `messageSent` / `sendFailed`.
/// The id of the queued action (for "Undo send").
#[tauri::command]
pub async fn send_message(state: State<'_, AppState>, account_id: String, message: OutgoingMessage) -> CmdResult<i64> {
    state.engine.send(&account_id, &message).await.map_err(err)
}

/// "Undo send": the message back, unless it is already on its way.
#[tauri::command]
pub fn unsend_message(state: State<'_, AppState>, account_id: String, op_id: i64) -> CmdResult<Option<OutgoingMessage>> {
    state.engine.unsend(&account_id, op_id).map_err(err)
}

/// Ends a compose session without sending: its automatically saved draft goes.
#[tauri::command]
pub fn discard_draft(state: State<'_, AppState>, account_id: String, draft_key: String) -> CmdResult<()> {
    state.engine.finish_draft(&account_id, &draft_key).map_err(err)
}

#[tauri::command]
pub async fn save_draft(state: State<'_, AppState>, account_id: String, message: OutgoingMessage) -> CmdResult<()> {
    state.engine.save_draft(&account_id, &message).await.map_err(err)
}

#[tauri::command]
pub async fn outbox(state: State<'_, AppState>, account_id: String) -> CmdResult<Vec<OutboxItem>> {
    state.engine.outbox(&account_id).await.map_err(err)
}

/// Takes a message back that the server keeps to send later (into Drafts).
#[tauri::command]
pub async fn cancel_scheduled(state: State<'_, AppState>, account_id: String, server_id: String) -> CmdResult<()> {
    state.engine.cancel_scheduled(&account_id, &server_id).await.map_err(err)
}

#[tauri::command]
pub fn retry_pending(state: State<'_, AppState>, account_id: String) -> CmdResult<()> {
    state.engine.retry_pending(&account_id).map_err(err)
}

#[tauri::command]
pub fn discard_pending(state: State<'_, AppState>, account_id: String, op_id: i64) -> CmdResult<()> {
    state.engine.discard_op(&account_id, op_id).map_err(err)
}

/// Starts a sync in the background; progress arrives as `mail-sync` events.
#[tauri::command]
pub fn sync_account(state: State<'_, AppState>, account_id: String) {
    sync_now(&state, account_id);
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> CmdResult<()> {
    state.save_settings(&settings).map_err(err)
}

#[tauri::command]
pub fn sync_folder(state: State<'_, AppState>, folder_id: String) {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn(async move {
        let _ = engine.sync_folder(&folder_id).await;
    });
}

// ------------------------------------------------------------------ shell

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> CmdResult<()> {
    let lower = url.to_ascii_lowercase();
    // ms-windows-store: the Store's update page (MSIX installations).
    if !(lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") || lower == "ms-windows-store://downloadsandupdates") {
        return Err("Nur http(s)- und mailto-Links werden geöffnet".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(err)
}

/// Must be async: creating a window from a synchronous command deadlocks
/// WebView2 on Windows and leaves the new window blank.
#[tauri::command]
pub async fn open_app(app: AppHandle, app_id: String) -> CmdResult<()> {
    windows::open_app_window(&app, &app_id).map_err(err)
}

/// Opens a message in its own window.
#[tauri::command]
pub async fn open_message_window(app: AppHandle, message_id: String, title: String) -> CmdResult<()> {
    windows::open_message_window(&app, &message_id, &title).map_err(err)
}

/// A Meet conversation in its own window.
#[tauri::command]
pub async fn open_meet_chat_window(app: AppHandle, chat_id: i64, title: String) -> CmdResult<()> {
    windows::open_meet_chat_window(&app, chat_id, &title).map_err(err)
}

/// Apps chosen in the installer (all of them outside Windows installs).
#[tauri::command]
pub fn installed_apps() -> Vec<&'static str> {
    windows::installed_apps()
}

// ---- user-trusted server certificates -----------------------------------

const TRUSTED_CERTS_KEY: &str = "trustedCertificates";

/// The trusted certificates, each for one server (`host|fingerprint`, see
/// `net::trust_key`).
///
/// Earlier versions kept the fingerprint alone and accepted the certificate
/// from any server. Such an entry becomes one entry per server of the
/// accounts set up here (`extra`: servers that are not in the mail store),
/// so nobody is asked again, and is no longer accepted anywhere else.
pub fn load_trusted(store: &ondura_mail_core::Store, extra: &[String]) -> Vec<String> {
    let kept: Vec<String> = store.setting(TRUSTED_CERTS_KEY).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    if kept.iter().all(|e| e.contains('|')) {
        return kept;
    }
    let mut hosts: Vec<String> = store.list_accounts().unwrap_or_default().iter().flat_map(|a| a.server_hosts()).collect();
    hosts.extend(extra.iter().filter_map(|s| ondura_mail_core::net::host_of(s)));
    let bound = bind_to_servers(&kept, &hosts);
    if let Ok(json) = serde_json::to_string(&bound) {
        let _ = store.set_setting(TRUSTED_CERTS_KEY, &json);
    }
    bound
}

fn bind_to_servers(kept: &[String], hosts: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for entry in kept {
        let entries = match entry.split_once('|') {
            Some((host, fp)) => vec![ondura_mail_core::net::trust_key(host, fp)],
            None => hosts.iter().map(|h| ondura_mail_core::net::trust_key(h, entry)).collect(),
        };
        for e in entries {
            if !out.contains(&e) {
                out.push(e);
            }
        }
    }
    out
}

/// Fetch the certificate of a server so the user can decide to trust it.
/// `mode`: "direct", "imapStartTls" or "smtpStartTls".
#[tauri::command]
pub async fn probe_certificate(host: String, port: u16, mode: String) -> CmdResult<ondura_mail_core::net::CertificateInfo> {
    use ondura_mail_core::net::ProbeMode;
    let mode = match mode.as_str() {
        "imapStartTls" => ProbeMode::ImapStartTls,
        "smtpStartTls" => ProbeMode::SmtpStartTls,
        _ => ProbeMode::Direct,
    };
    ondura_mail_core::net::probe_certificate(host.trim(), port, mode).await.map_err(err)
}

#[tauri::command]
pub fn trusted_certificates(state: State<'_, AppState>) -> Vec<String> {
    load_trusted(state.store(), &[])
}

/// Trust (or stop trusting) the certificate `fingerprint` for `host`, the
/// server that showed it.
#[tauri::command]
pub fn set_certificate_trust(state: State<'_, AppState>, host: String, fingerprint: String, trusted: bool) -> CmdResult<()> {
    let host = ondura_mail_core::net::host_of(&host).ok_or("no server name")?;
    let entry = ondura_mail_core::net::trust_key(&host, &fingerprint);
    let mut all = load_trusted(state.store(), &[]);
    all.retain(|e| e != &entry);
    if trusted {
        all.push(entry);
    }
    state.store().set_setting(TRUSTED_CERTS_KEY, &serde_json::to_string(&all).map_err(err)?).map_err(err)?;
    ondura_mail_core::net::set_trusted_certificates(all);
    Ok(())
}

#[cfg(test)]
mod trust_tests {
    use ondura_mail_core::net::{host_of, is_trusted_for, set_trusted_certificates, trust_key};

    #[test]
    fn a_trusted_certificate_is_for_its_server() {
        assert_eq!(host_of("https://Mail.Example.com:8443/EWS/Exchange.asmx").as_deref(), Some("mail.example.com"));
        assert_eq!(host_of("imap.example.com.").as_deref(), Some("imap.example.com"));
        assert_eq!(host_of("[2001:db8::1]:993").as_deref(), Some("2001:db8::1"));
        assert_eq!(host_of("2001:db8::1").as_deref(), Some("2001:db8::1"));
        assert_eq!(host_of("  "), None);
        // An entry of an earlier version: one for each server set up here.
        let hosts = ["imap.home.example".to_string(), "smtp.home.example".to_string()];
        let bound = super::bind_to_servers(&["aa:bb".to_string(), "Other.Example|cc:dd".to_string()], &hosts);
        assert_eq!(bound, ["imap.home.example|AA:BB", "smtp.home.example|AA:BB", "other.example|CC:DD"]);
        set_trusted_certificates(bound);
        assert!(is_trusted_for("IMAP.home.example", "aa:bb") && is_trusted_for("other.example", "CC:DD"));
        // The same certificate shown by another server is a stranger's.
        assert!(!is_trusted_for("login.microsoftonline.com", "AA:BB") && !is_trusted_for("imap.home.example", "CC:DD"));
        // A bare fingerprint no longer counts.
        set_trusted_certificates(["AA:BB".to_string(), trust_key("a.example", "11")]);
        assert!(!is_trusted_for("a.example", "AA:BB") && is_trusted_for("a.example", "11"));
        set_trusted_certificates(Vec::new());
    }
}

#[cfg(test)]
mod attachment_tests {
    #[test]
    fn programs_in_mail_are_not_opened() {
        for n in ["Rechnung.exe", "invoice.pdf.EXE", "a.exe. ", "x.lnk", "y.ps1", "z.hta", "disk.iso", "run.sh"] {
            assert!(super::runs_code(n), "{n}");
        }
        for n in ["Rechnung.pdf", "Bild.jpg", "Tabelle.xlsx", "seite.html", "ohne-endung"] {
            assert!(!super::runs_code(n), "{n}");
        }
    }
}
