//! Ondura: the suite's backend. `run` is the whole program; the
//! executables (`ondura`, and on Windows `ondura-mail.exe`, `ondura-text.exe`,
//! … loading this code from `ondura_core.dll`) only call it.

#[cfg(any(windows, target_os = "linux"))]
mod agent;
mod agent_setup;
#[cfg(any(windows, target_os = "linux"))]
mod hardware;
mod instance;
mod notify;
mod office;
mod ondura_server;
mod package;
mod pdf;
mod printing;
mod private;
mod cloud;
mod ondura_account;
mod ondura_pim;
mod ondura_drive;
mod drive_sync;
mod drive_cloud;
mod drive_thumbs;
mod appdata;
mod autoconfig;
mod legal;
mod look;
mod macos;
mod managed_updates;
mod call_popup;
mod call_sound;
mod share_bar;
mod meet_bg;
mod meet_notice;
mod names;
mod commands;
mod pim_commands;
mod recovery;
mod secrets;
mod smime;
mod state;
mod textservices;
mod update;
mod update_helper;
mod weather;
mod windows;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use ondura_mail_core::{PhotoCache, SecretStore, Store, SyncEngine, SyncEvent};
use ondura_pim_core::{PimEngine, PimEvent, PimStore};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tracing::{error, info, warn};

use crate::secrets::{KeyringSecretStore, LayeredSecretStore};
use crate::state::AppState;

/// Quit Ondura for real (closing windows only hides to the tray otherwise).
pub(crate) fn request_quit(app: &AppHandle) {
    app.state::<AppState>().quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Runs Ondura; returns the exit code.
pub fn run() -> i32 {
    // Privileged update helpers (see update_helper.rs) run without any UI.
    #[cfg(windows)]
    if std::env::args_os().any(|a| a == "--update-service") {
        update_helper::run_service();
        return 0;
    }
    #[cfg(target_os = "linux")]
    if std::env::args_os().any(|a| a == "--apply-update") {
        return update_helper::apply_linux_requests();
    }
    // The background service that keeps the line to the organisation's server.
    #[cfg(any(windows, target_os = "linux"))]
    if std::env::args_os().nth(1).is_some_and(|a| a == "--agent") {
        return agent::run();
    }
    init_logging();
    // Previews of online-only files, started by COM for the Explorer.
    #[cfg(windows)]
    if std::env::args_os().nth(1).is_some_and(|a| a == drive_thumbs::ARGUMENT) {
        return match open_for_previews() {
            Ok(()) => drive_thumbs::run(),
            Err(e) => {
                tracing::warn!(error = %e, "previews for the Explorer");
                1
            }
        };
    }

    // Which app this process is: the program (`ondura-text`) unless the
    // command line names another app or a document.
    // (`args` would end the program over a file name that isn't UTF-8.)
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    let mut launch = windows::launch_from_args(&args);
    let program = windows::exe_app();
    if !launch.explicit
        && let Some(p) = program
    {
        launch.app = p.to_string();
    }
    // Only Ondura Mail lives in the tray (versions up to 0.1.5 restart
    // `ondura --tray` after an update).
    if !launch.explicit && args.iter().any(|a| a == "--tray") {
        launch.app = "mail".into();
    }
    let process = windows::owner_of(&launch.app);
    if windows::per_app() && program != Some(process) && windows::hand_over(process, &args) {
        return 0;
    }
    windows::set_process_app(process);

    // One instance per app: a second launch hands over its command line.
    let mut listener = None;
    for _ in 0..3 {
        if let Some(l) = instance::claim(process) {
            listener = Some(l);
            break;
        }
        if instance::send(process, &instance::Message::Open { args: args.clone() }) {
            return 0;
        }
        // The other instance is just ending.
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    if listener.is_none() {
        warn!(app = process, "no instance endpoint, running without");
    }
    info!(app = process, "starting");
    migrate_webview_profile();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("stay-in-app")
                .on_navigation(|webview, url| {
                    if stays_in_app(url) {
                        return true;
                    }
                    // A link in a message, note or document that nothing
                    // else caught: the browser shows it, not this window.
                    warn!(window = webview.label(), scheme = url.scheme(), host = url.host_str().unwrap_or(""), "kept a window from leaving the app");
                    if matches!(url.scheme(), "http" | "https") {
                        use tauri_plugin_opener::OpenerExt;
                        let _ = webview.app_handle().opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .build(),
        )
        .setup(move |app| {
            let data_dir = data_dir().ok_or("no home directory")?;
            let db = data_dir.join("mail.sqlite");
            info!(path = %db.display(), "opening mail store");

            let secrets = LayeredSecretStore::open(data_dir.join("secrets.json"), Box::new(KeyringSecretStore));
            let keyring_available = secrets.has_keyring();
            let secrets: Arc<dyn SecretStore> = Arc::new(secrets);

            let store = Arc::new(Store::open(&db)?);
            // Language of the last session until a window reports its own.
            if let Some(l) = store.setting("ui.language").ok().flatten().and_then(|c| ondura_i18n::Lang::parse(&c)) {
                ondura_i18n::set_language(l);
            }
            ondura_mail_core::net::set_trusted_certificates(commands::load_trusted(&store, &ondura_servers(&store)));
            let photos = Arc::new(PhotoCache::open(&data_dir.join("photos.sqlite")));
            let engine = SyncEngine::with_photos(Arc::clone(&store), Arc::clone(&photos));
            let pim = PimEngine::new(Arc::new(PimStore::open(data_dir.join("pim.sqlite"))?))?;
            smime::load(&store, secrets.as_ref());
            cloud::init(Arc::clone(&store), Arc::clone(&secrets), photos);
            ondura_account::init(Arc::clone(&store), Arc::clone(&secrets));
            ondura_mail_core::net::set_client_device(ondura_mail_core::net::ClientDevice { id: ondura_account::device_id(&store), name: ondura_account::device_name() });
            appdata::init(data_dir.clone());
            drive_sync::init(Arc::clone(&store), &data_dir);
            // Ondura Drive syncs the folders of the computer with the Ondura
            // account; its process lives in the tray (macOS: the suite).
            let drives = matches!(windows::process_app(), "drive" | "suite") && windows::installed("drive");
            if drives {
                drive_sync::start(app.handle().clone(), Arc::clone(&store), data_dir.clone());
                if windows::process_app() == "drive"
                    && let Err(e) = build_drive_tray(app.handle())
                {
                    warn!(error = %e, "tray icon unavailable");
                }
            }
            app.manage(AppState { engine: Arc::clone(&engine), pim, secrets, keyring_available, quitting: AtomicBool::new(false) });
            // Ondura Meet keeps running in the background while an Ondura
            // account is signed in (messages, calls, presence); the other
            // apps start it when it doesn't run yet.
            meet_bg::init(Arc::clone(&store));
            meet_bg::start(app.handle());
            meet_bg::ensure_running();

            if let Some(listener) = listener {
                let handle = app.handle().clone();
                instance::serve(listener, move |message| on_message(&handle, message));
            }

            // Looks for updates shortly after the start and installs them
            // by itself (not for the Microsoft Store package).
            update::start_auto(app.handle());
            managed_updates::start();

            // Accounts, background sync and the event bridge need the async
            // runtime. Only Ondura Mail syncs; the other apps read the shared
            // store and reach the servers only for what they open themselves.
            let syncs = windows::syncs();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<AppState>();
                // The mailboxes of Ondura accounts, also of those signed in
                // from another app (Ondura Mail is the one that adds them).
                if syncs {
                    // Once per account: an app password instead of the account password.
                    ondura_account::upgrade_to_app_passwords(&state).await;
                    // The server may know the account by a new primary address.
                    ondura_account::refresh_identities(&state).await;
                    ondura_account::ensure_mail_accounts(&state);
                }
                for account in state.store().list_accounts().unwrap_or_default() {
                    if let Err(e) = state.activate(&account) {
                        error!(account = %account.email, error = %e, "could not activate account");
                    }
                }
                if syncs {
                    state.engine.start();
                    state.pim.start();
                    tauri::async_runtime::spawn(forward_pim_events(handle.clone(), state.pim.subscribe()));
                    tauri::async_runtime::spawn(watch_unread(handle.clone()));
                    forward_events(handle.clone(), state.engine.subscribe()).await;
                }
            });

            // The tray icon belongs to Ondura Mail (none with the office apps only).
            if syncs
                && windows::installed("mail")
                && let Err(e) = build_tray(app.handle())
            {
                warn!(error = %e, "tray icon unavailable");
            }

            #[cfg(target_os = "macos")]
            macos::install_menu(app.handle())?;

            // `--tray`: restarted after an automatic update while Ondura Mail
            // was running in the tray without a window; it stays there.
            // `--background`: Ondura Drive started at sign-in, in the tray.
            // `--share` / `--online`: context menu of the Explorer.
            let handled = windows::process_app() == "drive" && drive_sync::handle_args(app.handle(), &args);
            if !handled && !args.iter().any(|a| a == "--tray" || a == "--background") {
                windows::open_launch(app.handle(), &launch)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                recovery::window_closed(window.label());
                update::window_gone(window.label());
                // Last window closed, Ondura stays in the tray: a good moment
                // for a downloaded update (nothing open, nothing unsaved).
                let handle = window.app_handle();
                let in_tray = windows::syncs() && windows::installed("mail") && handle.try_state::<AppState>().is_some_and(|s| s.settings().run_in_background);
                if in_tray && handle.webview_windows().keys().all(|l| l == window.label()) {
                    update::install_pending(handle, true);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            update::update_check,
            managed_updates::managed_updates_pending,
            managed_updates::managed_updates_answer,
            managed_updates::managed_updates_overview,
            update::update_via_store,
            update::update_download,
            update::update_install,
            update::update_schedule,
            update::update_busy,
            set_language,
            legal::legal_text,
            commands::list_accounts,
            commands::list_all_accounts,
            commands::add_dav_account,
            commands::has_builtin_graph_client_id,
            commands::add_imap_account,
            autoconfig::discover_mail_settings,
            ondura_server::detect_ondura_server,
            commands::add_graph_account,
            commands::add_shared_mailbox,
            commands::get_auto_reply,
            smime::smime_identities,
            ondura_account::ondura_accounts,
            look::look_changed,
            ondura_account::ondura_sign_in,
            ondura_account::ondura_sign_in_browser,
            ondura_account::ondura_sign_out,
            ondura_account::ondura_make_primary,
            ondura_account::ondura_api,
            ondura_account::ondura_download,
            ondura_account::ondura_download_to,
            ondura_account::ondura_upload,
            ondura_account::ondura_notify,
            meet_bg::meet_presence,
            call_popup::meet_ring_answer,
            call_popup::meet_ring_decline,
            call_popup::meet_ring_dismiss,
            call_popup::meet_take_answer,
            meet_notice::meet_note_close,
            meet_notice::meet_note_height,
            meet_notice::meet_note_open,
            meet_notice::meet_note_reply,
            meet_notice::meet_note_join,
            meet_notice::meet_take_chat,
            share_bar::meet_share_bar,
            share_bar::meet_share_action,
            meet_bg::meet_set_presence,
            meet_bg::meet_viewing,
            meet_bg::meet_background,
            meet_bg::meet_set_background,
            ondura_account::ondura_doc_get,
            ondura_account::ondura_doc_set,
            ondura_account::ondura_collab,
            ondura_account::ondura_collab_export,
            drive_sync::drive_info,
            drive_sync::drive_configure,
            drive_sync::drive_sync_now,
            drive_sync::drive_open,
            drive_sync::drive_open_online,
            drive_sync::drive_open_trash,
            drive_sync::drive_open_settings,
            drive_sync::drive_item_of,
            drive_sync::drive_sync_library,
            drive_sync::drive_add_shortcut,
            drive_sync::drive_open_activity,
            drive_sync::drive_activity_tool,
            drive_sync::drive_is_synced,
            drive_sync::drive_share_link,
            drive_sync::drive_mass_delete,
            drive_sync::drive_keep,
            drive_sync::drive_quit,
            drive_sync::drive_folders,
            cloud::cloud_accounts,
            cloud::cloud_sign_in,
            cloud::cloud_sign_out,
            cloud::cloud_locations,
            cloud::cloud_list,
            cloud::cloud_recent,
            cloud::cloud_shared,
            cloud::cloud_search,
            cloud::cloud_create_folder,
            cloud::cloud_reserve,
            cloud::cloud_info,
            cloud::cloud_share,
            cloud::cloud_copy,
            cloud::cloud_photo,
            cloud::cloud_versions,
            cloud::cloud_restore_version,
            cloud::cloud_version_copy,
            smime::smime_import,
            smime::smime_remove,
            smime::smime_trust,
            smime::smime_missing,
            smime::smime_can_sign,
            smime::pdf_sign,
            smime::pdf_verify,
            commands::set_auto_reply,
            commands::add_ews_account,
            commands::update_account,
            commands::update_password,
            commands::reauth_graph,
            commands::account_statuses,
            commands::remove_account,
            commands::reorder_accounts,
            commands::list_folders,
            commands::list_messages,
            commands::load_older,
            commands::search_messages,
            commands::search_server,
            commands::attachment_text,
            commands::conversation,
            commands::thread_counts,
            commands::set_categories,
            commands::categories,
            commands::rules,
            commands::save_rules,
            commands::get_message,
            commands::open_attachment,
            commands::set_read,
            commands::set_flagged,
            commands::set_follow_up,
            commands::focus_unread,
            commands::set_focused,
            commands::set_pinned,
            commands::snooze_message,
            commands::snoozed_messages,
            commands::ignore_conversation,
            commands::sweep,
            commands::block_sender,
            commands::search_people,
            commands::mailbox_quota,
            commands::person_photo,
            commands::sender_logo,
            commands::discard_draft,
            commands::save_category,
            commands::rename_category,
            commands::delete_category,
            commands::draft_bcc,
            commands::set_account_photo,
            commands::org_info,
            commands::flagged_messages,
            commands::move_message,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::mark_folder_read,
            commands::mark_account_read,
            commands::empty_folder,
            commands::copy_message,
            commands::save_message_eml,
            commands::open_files,
            commands::drag_prepare_attachment,
            commands::drag_prepare_message,
            commands::drag_out,
            commands::import_messages,
            commands::export_mailbox,
            commands::import_mailbox,
            commands::cancel_mailbox_transfer,
            commands::delete_message,
            commands::archive_message,
            commands::bulk_messages,
            commands::send_message,
            commands::save_draft,
            commands::outbox,
            commands::cancel_scheduled,
            commands::unsend_message,
            commands::retry_pending,
            commands::discard_pending,
            commands::sync_account,
            commands::sync_folder,
            commands::get_settings,
            commands::save_settings,
            commands::open_external,
            commands::open_app,
            commands::open_message_window,
            commands::open_meet_chat_window,
            commands::installed_apps,
            office::open_document,
            office::paths_exist,
            office::read_text_file,
            office::save_bytes,
            office::read_bytes,
            office::text_open,
            office::text_save,
            office::sheets_open,
            office::sheets_save,
            office::slides_open,
            office::slides_save,
            pdf::export_pdf,
            appdata::store_list,
            appdata::store_read,
            appdata::store_write,
            appdata::store_delete,
            appdata::graph_request,
            appdata::graph_grant,
            printing::printers_list,
            printing::print_page,
            printing::print_pdf_file,
            printing::temp_file,
            printing::temp_remove,
            commands::probe_certificate,
            commands::trusted_certificates,
            commands::set_certificate_trust,
            pim_commands::pim_collections,
            pim_commands::pim_open_shared_calendar,
            pim_commands::pim_close_shared_calendar,
            pim_commands::pim_is_shared_calendar,
            pim_commands::pim_calendar_permissions,
            pim_commands::pim_share_calendar,
            pim_commands::pim_unshare_calendar,
            pim_commands::pim_propose_time,
            weather::weather_forecast,
            textservices::grammar_check,
            textservices::fetch_text,
            textservices::translate_text,
            textservices::speak,
            textservices::speaking,
            textservices::speak_stop,
            textservices::start_dictation,
            office::text_check_protection,
            recovery::recovery_save,
            recovery::recovery_clear,
            recovery::recovery_list,
            recovery::recovery_take,
            pim_commands::pim_set_visible,
            pim_commands::pim_set_color,
            pim_commands::pim_create_collection,
            pim_commands::pim_delete_collection,
            pim_commands::pim_sync,
            pim_commands::pim_events,
            pim_commands::pim_search_events,
            pim_commands::pim_create_event,
            pim_commands::pim_update_event,
            pim_commands::pim_move_event,
            pim_commands::pim_delete_event,
            pim_commands::pim_respond_event,
            pim_commands::pim_free_busy,
            pim_commands::pim_rooms,
            pim_commands::pim_import_ics,
            pim_commands::pim_invitation_ics,
            pim_commands::pim_export_contacts,
            pim_commands::pim_contacts,
            pim_commands::pim_save_contact,
            pim_commands::pim_delete_contact,
            pim_commands::pim_import_contacts,
            pim_commands::pim_suggest,
            pim_commands::pim_tasks,
            pim_commands::pim_save_task,
            pim_commands::pim_delete_task,
        ])
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            error!(error = %e, "could not start Ondura");
            return 1;
        }
    };

    app.run(|handle, event| match event {
        // Closing the last window keeps Ondura Mail in the tray (setting
        // "run in background"), so new mail still arrives.
        RunEvent::ExitRequested { api, code: None, .. }
            if windows::syncs()
                && windows::installed("mail")
                && handle.try_state::<AppState>().is_some_and(|state| !state.quitting.load(Ordering::SeqCst) && state.settings().run_in_background) =>
        {
            api.prevent_exit();
        }
        // Ondura Drive keeps syncing without a window, until "Quit" in its tray.
        RunEvent::ExitRequested { api, code: None, .. }
            if windows::process_app() == "drive" && handle.try_state::<AppState>().is_some_and(|state| !state.quitting.load(Ordering::SeqCst)) =>
        {
            api.prevent_exit();
        }
        // Ondura Meet keeps watching for messages and calls while an Ondura
        // account is signed in, until "Quit" in its tray.
        RunEvent::ExitRequested { api, code: None, .. }
            if meet_bg::keeps_running() && handle.try_state::<AppState>().is_some_and(|state| !state.quitting.load(Ordering::SeqCst)) =>
        {
            api.prevent_exit();
        }
        // Really quitting: install a downloaded update on the way out.
        RunEvent::ExitRequested { .. } => {
            update::install_pending(handle, false);
        }
        // macOS: documents opened in Finder or dropped on the Dock icon.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => macos::open_urls(handle, &urls),
        // macOS: click on the Dock icon without open windows.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: false, .. } => {
            let _ = windows::open_app_window(handle, "home");
        }
        _ => {}
    });
    0
}

/// A message from another process of the suite (instance.rs).
fn on_message(handle: &AppHandle, message: instance::Message) {
    info!(message = message.name(), "message from another app");
    let h = handle.clone();
    let _ = handle.run_on_main_thread(move || match message {
        instance::Message::Open { args } if windows::process_app() == "drive" && drive_sync::handle_args(&h, &args) => {}
        // Started at sign-in while it already runs: nothing to show.
        instance::Message::Open { args } if args.iter().any(|a| a == "--background") => {}
        instance::Message::Open { args } => {
            if let Err(e) = windows::open_launch(&h, &windows::resolve_launch(&args)) {
                error!(error = %e, "could not open window");
            }
        }
        instance::Message::Ping | instance::Message::Idle => {}
        instance::Message::AccountsChanged => {
            pick_up_accounts(&h);
            meet_bg::accounts_changed(&h);
        }
        instance::Message::Look { theme, accent } => look::received(&h, theme, accent),
        instance::Message::Restart { version } => update::restart_for_update(&h, version.as_deref()),
    });
}

/// Starts the accounts another app added (and the mailboxes of new Ondura
/// accounts) and tells the windows to show them.
fn pick_up_accounts(handle: &AppHandle) {
    let state = handle.state::<AppState>();
    if windows::syncs() {
        ondura_account::ensure_mail_accounts(&state);
    }
    let running = state.engine.account_ids();
    for account in state.store().list_accounts().unwrap_or_default() {
        if !running.contains(&account.id)
            && let Err(e) = state.activate(&account)
        {
            error!(account = %account.email, error = %e, "could not activate account");
        }
    }
    // An Ondura account that signed in again in another app: its mailbox
    // goes on with the new sign-in.
    ondura_account::refresh_mailboxes(&state);
    let _ = handle.emit("mail-accounts-changed", ());
}

/// Relay engine events to all windows and show desktop notifications.
async fn forward_events(handle: AppHandle, mut events: tokio::sync::broadcast::Receiver<SyncEvent>) {
    loop {
        match events.recv().await {
            Ok(event) => {
                if let SyncEvent::NewMail { from, subject, count, message_id, .. } = &event
                    && handle.state::<AppState>().settings().notifications
                {
                    let title = if *count > 1 { ondura_i18n::tr!("{0} neue E-Mails", count) } else { ondura_i18n::tr!("Neue E-Mail von {0}", from) };
                    // One mail opens in its own window, several open Ondura Mail.
                    let target = if *count > 1 { notify::Target::App("mail") } else { notify::Target::Message { id: message_id.clone(), title: subject.clone() } };
                    notify::show(&handle, &title, subject, target);
                }
                let _ = handle.emit("mail-sync", event);
                refresh_mail_tray(&handle);
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => break,
        }
    }
}

/// Messages read in a window change no sync event; the tray looks again now and then.
async fn watch_unread(handle: AppHandle) {
    loop {
        refresh_mail_tray(&handle);
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
    }
}

/// The tray icon of Ondura Mail shows a dot while an inbox holds unread mail.
fn refresh_mail_tray(handle: &AppHandle) {
    static SHOWN: AtomicU32 = AtomicU32::new(u32::MAX);
    let Some(tray) = handle.tray_by_id("ondura") else { return };
    let state = handle.state::<AppState>();
    let store = state.store();
    let unread: u32 = store
        .list_accounts()
        .unwrap_or_default()
        .iter()
        .flat_map(|a| store.list_folders(&a.id).unwrap_or_default())
        .filter(|f| f.role == ondura_mail_core::model::FolderRole::Inbox)
        .map(|f| f.unread_count)
        .sum();
    if SHOWN.swap(unread, Ordering::Relaxed) == unread {
        return;
    }
    let (bytes, tip): (&[u8], String) = if unread > 0 {
        (include_bytes!("../icons/tray/mail-unread.png"), ondura_i18n::tr!("Ondura Mail – {0} ungelesen", unread))
    } else {
        (include_bytes!("../icons/tray/mail.png"), ondura_i18n::translate("Ondura Mail"))
    };
    if let Ok(icon) = tauri::image::Image::from_bytes(bytes) {
        let _ = tray.set_icon(Some(icon));
    }
    let _ = tray.set_tooltip(Some(tip));
}

/// Calendar/contacts/tasks events to all windows; reminders as notifications.
async fn forward_pim_events(handle: AppHandle, mut events: tokio::sync::broadcast::Receiver<PimEvent>) {
    loop {
        match events.recv().await {
            Ok(event) => {
                if let PimEvent::Reminder { title, start, location, all_day, .. } = &event
                    && handle.state::<AppState>().settings().notifications
                {
                    let when = if *all_day {
                        ondura_i18n::tr!("Heute (ganztägig)").to_string()
                    } else {
                        start.with_timezone(&chrono::Local).format("%H:%M Uhr").to_string()
                    };
                    let body = if location.is_empty() { when } else { format!("{when} · {location}") };
                    notify::show(&handle, title, &body, notify::Target::App("calendar"));
                }
                if let PimEvent::TaskReminder { title, due, .. } = &event
                    && handle.state::<AppState>().settings().notifications
                {
                    let body = due.map(|d| ondura_i18n::tr!("Aufgabe · fällig am {0}", d.format("%d.%m.%Y"))).unwrap_or_else(|| ondura_i18n::tr!("Aufgabe"));
                    notify::show(&handle, title, &body, notify::Target::App("tasks"));
                }
                let _ = handle.emit("pim-sync", event);
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => break,
        }
    }
}

/// Tray menu in the current language (rebuilt when the language changes).
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use ondura_i18n::tr;
    let open_mail = MenuItem::with_id(app, "mail", tr!("Ondura Mail öffnen"), true, None::<&str>)?;
    let open_calendar = MenuItem::with_id(app, "calendar", tr!("Kalender"), true, None::<&str>)?;
    let open_contacts = MenuItem::with_id(app, "contacts", tr!("Kontakte"), true, None::<&str>)?;
    let open_tasks = MenuItem::with_id(app, "tasks", tr!("Aufgaben"), true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", tr!("Ondura Mail beenden"), true, None::<&str>)?;
    Menu::with_items(app, &[&open_mail, &open_calendar, &open_contacts, &open_tasks, &separator, &quit])
}

/// Sets the language of backend messages (called by every window with its
/// UI language) and stores it for the next start.
#[tauri::command]
fn set_language(app: AppHandle, state: tauri::State<'_, AppState>, lang: String) {
    let Some(l) = ondura_i18n::Lang::parse(&lang) else { return };
    if ondura_i18n::language() == l && state.store().setting("ui.language").ok().flatten().as_deref() == Some(l.code()) {
        return;
    }
    ondura_i18n::set_language(l);
    let _ = state.store().set_setting("ui.language", l.code());
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("ondura"), tray_menu(&app)) {
        let _ = tray.set_menu(Some(menu));
    }
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("ondura-drive"), drive_tray_menu(&app)) {
        let _ = tray.set_menu(Some(menu));
    }
    meet_bg::refresh_tray(&app);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app)?;
    // The tray icon is Ondura Mail's: it keeps mail and reminders coming.
    let mut tray = TrayIconBuilder::with_id("ondura")
        .tooltip(ondura_i18n::translate("Ondura Mail"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => request_quit(app),
            // Items of the macOS menu bar (macos.rs) have their own handler.
            id if id.contains(':') => {}
            id => {
                let _ = windows::open_app_window(app, id);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let _ = windows::open_app_window(tray.app_handle(), "mail");
            }
        });
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray/mail.png")) {
        tray = tray.icon(icon);
    } else if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn drive_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use ondura_i18n::tr;
    let open = MenuItem::with_id(app, "drive", tr!("Ondura Drive öffnen"), true, None::<&str>)?;
    let folder = MenuItem::with_id(app, "folder", tr!("Ondura-Ordner öffnen"), true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", tr!("Jetzt synchronisieren"), true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", tr!("Ondura Drive beenden"), true, None::<&str>)?;
    Menu::with_items(app, &[&open, &folder, &sync, &separator, &quit])
}

/// Tray icon of Ondura Drive: the sync goes on with every window closed.
fn build_drive_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = drive_tray_menu(app)?;
    let mut tray = TrayIconBuilder::with_id("ondura-drive")
        .tooltip(ondura_i18n::translate("Ondura Drive"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => request_quit(app),
            "folder" => {
                let _ = drive_sync::drive_open(app.clone(), None);
            }
            "sync" => {
                let _ = drive_sync::drive_sync_now();
            }
            _ => {
                let _ = windows::open_app_window(app, "drive");
            }
        })
        .on_tray_icon_event(|tray, event| {
            // Like OneDrive: a click on the icon opens the panel next to it.
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                let _ = windows::open_drive_panel(tray.app_handle(), Some(rect));
            }
        });
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray/drive.png")) {
        tray = tray.icon(icon);
    }
    tray.build(app)?;
    Ok(())
}

/// The tray icon of Ondura Drive shows the state of the sync.
pub(crate) fn drive_tray(app: &AppHandle, state: &str, error: Option<&str>) {
    use ondura_i18n::tr;
    let Some(tray) = app.tray_by_id("ondura-drive") else { return };
    let (bytes, tip): (&[u8], String) = match state {
        "syncing" => (include_bytes!("../icons/tray/drive-sync.png"), tr!("Ondura Drive – wird synchronisiert …")),
        "paused" => (include_bytes!("../icons/tray/drive-paused.png"), tr!("Ondura Drive – angehalten")),
        "error" => (include_bytes!("../icons/tray/drive-error.png"), error.map(|e| format!("Ondura Drive – {e}")).unwrap_or_else(|| tr!("Ondura Drive – Fehler"))),
        "off" => (include_bytes!("../icons/tray/drive-paused.png"), tr!("Ondura Drive – nicht angemeldet")),
        _ => (include_bytes!("../icons/tray/drive.png"), tr!("Ondura Drive – auf dem neuesten Stand")),
    };
    if let Ok(icon) = tauri::image::Image::from_bytes(bytes) {
        let _ = tray.set_icon(Some(icon));
    }
    let tip: String = tip.chars().take(120).collect();
    let _ = tray.set_tooltip(Some(tip));
}

/// The servers of the signed-in Ondura accounts, kept in this store too.
fn ondura_servers(store: &Store) -> Vec<String> {
    store.setting("ondura.accounts").ok().flatten().and_then(|v| serde_json::from_str::<Vec<serde_json::Value>>(&v).ok()).unwrap_or_default().iter().filter_map(|a| a["server"].as_str().map(String::from)).collect()
}

/// What a process without windows needs to ask the server.
#[cfg(windows)]
fn open_for_previews() -> Result<(), String> {
    let data_dir = data_dir().ok_or("no home directory")?;
    let secrets: Arc<dyn SecretStore> = Arc::new(LayeredSecretStore::open(data_dir.join("secrets.json"), Box::new(KeyringSecretStore)));
    let store = Arc::new(Store::open(data_dir.join("mail.sqlite")).map_err(|e| e.to_string())?);
    ondura_mail_core::net::set_trusted_certificates(commands::load_trusted(&store, &ondura_servers(&store)));
    ondura_account::init(Arc::clone(&store), secrets);
    ondura_mail_core::net::set_client_device(ondura_mail_core::net::ClientDevice { id: ondura_account::device_id(&store), name: ondura_account::device_name() });
    drive_sync::init(store, &data_dir);
    Ok(())
}

/// Logs to stderr and, since a Windows app has no console, to
/// `<local data>/logs/ondura.log` (all apps of the suite append to it; it
/// starts over once it is larger than 5 MB). The file is what a user can
/// send when something hangs.
fn init_logging() {
    use tracing_subscriber::fmt::writer::MakeWriterExt;
    let filter = || tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,ondura=debug,ondura_app=debug".into());
    let file = directories::ProjectDirs::from("de", "MirraNET", "Ondura").and_then(|d| {
        let dir = d.data_local_dir().join("logs");
        private::keep_private(&dir).ok()?;
        let path = dir.join("ondura.log");
        let fresh = std::fs::metadata(&path).is_ok_and(|m| m.len() > 5 * 1024 * 1024);
        std::fs::OpenOptions::new().create(true).append(!fresh).write(true).truncate(fresh).open(path).ok()
    });
    let _ = match file {
        Some(file) => tracing_subscriber::fmt().with_env_filter(filter()).with_ansi(false).with_writer(std::io::stderr.and(std::sync::Mutex::new(file))).try_init(),
        None => tracing_subscriber::fmt().with_env_filter(filter()).try_init(),
    };
}

/// Whether a window may load `url`: the app's own pages and what they make
/// themselves (the mail frame is `about:srcdoc`, downloads are `blob:`).
/// A window that followed a link to a web page would show that page in
/// Ondura's frame, where "please sign in again" looks like it comes from
/// Ondura.
fn stays_in_app(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" => true,
        // Windows serves the app from http(s)://tauri.localhost; a
        // development build loads it from the dev server.
        "http" | "https" => url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost")),
        _ => false,
    }
}

/// Data directory of the suite.
fn data_dir() -> Option<std::path::PathBuf> {
    let dir = directories::ProjectDirs::from("de", "MirraNET", "Ondura")?.data_dir().to_path_buf();
    // Installations from before the rename ("Nexora") keep their accounts,
    // mail cache and calendars.
    if let Some(old) = directories::ProjectDirs::from("de", "MirraNET", "Nexora") {
        migrate_dir(old.data_dir(), &dir);
    }
    // Mail, calendars and (without a keyring) passwords: not for other
    // users of the computer, whatever the home folder allows.
    private::keep_private(&dir).ok()?;
    Some(dir)
}

/// Moves the web view profile (settings kept in local storage) of the
/// pre-rename identifier. Must run before the first window is created.
fn migrate_webview_profile() {
    if let Some(base) = directories::BaseDirs::new() {
        let root = base.data_local_dir();
        migrate_dir(&root.join("de.mirranet.nexora"), &root.join("de.mirranet.ondura"));
        // What the web view keeps (settings, cached pages of the apps) is
        // not for other users of the computer either.
        #[cfg(unix)]
        {
            let _ = private::keep_private(&root.join("de.mirranet.ondura"));
            let _ = private::keep_private(&base.cache_dir().join("de.mirranet.ondura"));
        }
    }
}

/// Renames `old` to `new` if only the old directory exists.
fn migrate_dir(old: &std::path::Path, new: &std::path::Path) {
    if new.exists() || !old.exists() {
        return;
    }
    if let Some(parent) = new.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::rename(old, new) {
        Ok(()) => info!(from = %old.display(), to = %new.display(), "migrated directory"),
        Err(e) => warn!(error = %e, from = %old.display(), "could not migrate directory"),
    }
}

#[cfg(test)]
mod tests {
    use super::stays_in_app;

    #[test]
    fn windows_load_the_app_and_nothing_else() {
        let ok = |u: &str| stays_in_app(&tauri::Url::parse(u).unwrap());
        assert!(ok("tauri://localhost/index.html") && ok("http://tauri.localhost/index.html") && ok("https://tauri.localhost/"));
        assert!(ok("about:srcdoc") && ok("about:blank") && ok("blob:tauri://localhost/0d6c7e1e"));
        for elsewhere in ["https://example.org/login", "http://tauri.localhost.example.org/", "https://example.org/tauri.localhost", "data:text/html,<h1>x</h1>", "file:///etc/passwd", "javascript:alert(1)", "ms-settings:x"] {
            assert!(!ok(elsewhere), "{elsewhere}");
        }
    }
}
