//! The Ondura agent: a service of the operating system that keeps a direct
//! line to the organisation's Ondura server, also while no Ondura app is
//! open.
//!
//! It exists only where the person agreed that the organisation manages
//! Ondura on this computer (`managed_updates.rs`): an app then enrolls the
//! computer and hands the agent an id and a secret of its own
//! (`agent_setup.rs`). Without an enrolled server the service is switched
//! off. It never has a password of the account.
//!
//! * Windows: service `OnduraAgent`, `ondura.exe --agent`, running as
//!   `NT SERVICE\OnduraAgent`, an account with hardly any rights.
//! * Linux (.deb/.rpm): `ondura-agent.service`, closed off by systemd.
//!
//! The server can ask for two things: a version of Ondura to be installed
//! and the computer's data (`hardware.rs`). An update comes from Ondura's
//! own releases and goes through the update helper (`update_helper.rs`),
//! which checks its signature again; the agent itself could not install
//! anything. While an Ondura app is open, the app installs the update: it
//! knows about calls and unsaved work.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tracing::{info, warn};

use crate::agent_setup::{self, Change, Entry};
use crate::update::{CURRENT, newer, plain_version};

/// How long a server may take to answer while the line is set up.
const HANDSHAKE: Duration = Duration::from_secs(30);
const PING_EVERY: Duration = Duration::from_secs(45);
/// No frame at all for this long: the line is dead.
const SILENCE: Duration = Duration::from_secs(120);
/// The computer's data goes out again after this long (free space changes).
const REPORT_EVERY: Duration = Duration::from_secs(12 * 60 * 60);
/// An Ondura app is open: looked at again after this long.
const APP_OPEN: Duration = Duration::from_secs(60);
/// An update that failed is tried again after this long.
const TRY_AGAIN: Duration = Duration::from_secs(30 * 60);
/// How long an installation may take; it ends this process.
const INSTALLING: Duration = Duration::from_secs(20 * 60);
const MAX_MESSAGE: usize = 64 << 10;

/// Entry point of `ondura --agent`.
pub fn run() -> i32 {
    let _ = tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::new("info")).with_ansi(false).with_writer(std::io::stderr).try_init();
    #[cfg(windows)]
    {
        service::run()
    }
    #[cfg(not(windows))]
    {
        match runtime() {
            Ok(rt) => {
                rt.block_on(serve());
                0
            }
            Err(e) => {
                warn!(error = %e, "agent can't start");
                1
            }
        }
    }
}

fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread().enable_all().build()
}

/// Keeps a line to every enrolled server; ends when there is none.
async fn serve() {
    let entries = agent_setup::entries();
    if entries.is_empty() {
        info!("no server manages this computer");
        return;
    }
    ondura_mail_core::net::set_trusted_certificates(entries.iter().flat_map(|e| e.certs.clone()));
    // (The server knows the installation from the enrollment.)
    ondura_mail_core::net::set_client_device(ondura_mail_core::net::ClientDevice { id: "agent".into(), name: crate::drive_sync::computer_name() });
    let lines = entries.into_iter().map(|e| {
        let line = Arc::new(Line { entry: e, want: watch::Sender::new(String::new()), state: watch::Sender::new(State::default()) });
        async move {
            tokio::select! {
                () = stay_connected(&line) => {}
                () = follow(&line) => {}
            }
        }
    });
    futures::future::join_all(lines).await;
}

/// Where an update stands, as the Admin Center shows it.
#[derive(Debug, Clone, Default, PartialEq)]
struct State {
    /// `waiting`, `loading`, `installing`, `failed` or empty.
    state: &'static str,
    text: String,
}

struct Line {
    entry: Entry,
    /// The version the server asks for; empty: none.
    want: watch::Sender<String>,
    state: watch::Sender<State>,
}

impl Line {
    fn say(&self, state: &'static str, text: &str) {
        let new = State { state, text: text.to_string() };
        self.state.send_if_modified(|s| {
            let changed = *s != new;
            if changed {
                *s = new;
            }
            changed
        });
    }
}

/// How a connection ended.
#[derive(Debug, PartialEq)]
enum End {
    /// The server doesn't manage this computer any more.
    Gone,
    /// It was open for a while.
    Closed,
    Failed(String),
}

async fn stay_connected(line: &Line) {
    let mut failures = 0u32;
    loop {
        match connection(line).await {
            End::Gone => {
                info!(server = %line.entry.server, "the server no longer manages this computer");
                let id = line.entry.id.clone();
                // This ends the service or starts it anew without the entry.
                let done = tokio::task::spawn_blocking(move || agent_setup::hand_over(&Change::Remove { id })).await;
                if let Ok(Err(e)) = done {
                    warn!(error = %e, "could not switch off");
                }
                tokio::time::sleep(Duration::from_secs(60 * 60)).await;
            }
            End::Closed => failures = 0,
            End::Failed(e) => {
                failures += 1;
                info!(server = %line.entry.server, error = %e, failures, "no line to the server");
            }
        }
        tokio::time::sleep(pause(failures, uuid::Uuid::new_v4().as_bytes()[0])).await;
    }
}

/// Longer with every failure, and not the same for all computers: they
/// would all be back in the same second after a restart of the server.
fn pause(failures: u32, chance: u8) -> Duration {
    let base = (5 * 2u64.pow(failures.min(6))).min(300) * 1000;
    Duration::from_millis(base / 2 + base * u64::from(chance) / 255)
}

/// One connection until it ends.
async fn connection(line: &Line) -> End {
    match open(line).await {
        Ok(end) | Err(end) => end,
    }
}

async fn open(line: &Line) -> Result<End, End> {
    fn failed(e: impl std::fmt::Display) -> End {
        End::Failed(e.to_string())
    }
    let e = &line.entry;
    let ws_url = format!("{}/api/v1/agent/ws", e.server.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1));
    let url = url::Url::parse(&ws_url).map_err(failed)?;
    let host = url.host_str().ok_or_else(|| failed("no host"))?.trim_matches(['[', ']']).to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let mut req = ws_url.as_str().into_client_request().map_err(failed)?;
    let mut headers = vec![("Authorization", format!("Bearer {}.{}", e.id, e.secret)), ("X-Ondura-Client", format!("Ondura-Agent/{CURRENT}"))];
    headers.extend(ondura_mail_core::net::client_device_headers());
    for (k, v) in headers {
        req.headers_mut().insert(k, HeaderValue::from_str(&v).map_err(failed)?);
    }
    let refused = |e: WsError| match e {
        // Only the server's own word ends the management; a proxy in front
        // of it may answer anything.
        WsError::Http(r) if r.status().as_u16() == 410 && r.headers().get("X-Ondura-Agent").is_some_and(|v| v == "gone") => End::Gone,
        WsError::Http(r) => End::Failed(format!("HTTP {}", r.status().as_u16())),
        other => End::Failed(other.to_string()),
    };
    let silent = |_| failed("no answer");
    let config = Some(WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE)));
    let tcp = tokio::time::timeout(HANDSHAKE, TcpStream::connect((host.as_str(), port))).await.map_err(silent)?.map_err(failed)?;
    if url.scheme() == "wss" {
        let name = rustls::pki_types::ServerName::try_from(host).map_err(failed)?;
        let tls = tokio_rustls::TlsConnector::from(ondura_mail_core::net::tls_client_config()).connect(name, tcp);
        let tls = tokio::time::timeout(HANDSHAKE, tls).await.map_err(silent)?.map_err(failed)?;
        let (ws, _) = tokio::time::timeout(HANDSHAKE, tokio_tungstenite::client_async_with_config(req, tls, config)).await.map_err(silent)?.map_err(refused)?;
        Ok(talk(ws, line).await)
    } else {
        let (ws, _) = tokio::time::timeout(HANDSHAKE, tokio_tungstenite::client_async_with_config(req, tcp, config)).await.map_err(silent)?.map_err(refused)?;
        Ok(talk(ws, line).await)
    }
}

async fn talk<S>(ws: tokio_tungstenite::WebSocketStream<S>, line: &Line) -> End
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    info!(server = %line.entry.server, "connected");
    let (mut sink, mut stream) = ws.split();
    let mut ping = tokio::time::interval(PING_EVERY);
    // (The first one is due at once.)
    let mut report = tokio::time::interval(REPORT_EVERY);
    let mut state = line.state.subscribe();
    state.mark_changed();
    let mut heard = tokio::time::Instant::now();
    loop {
        let say = tokio::select! {
            msg = tokio::time::timeout_at(heard + SILENCE, stream.next()) => {
                heard = tokio::time::Instant::now();
                match msg {
                    Err(_) => return End::Failed("silent".into()),
                    Ok(None) | Ok(Some(Ok(Message::Close(_)))) => return End::Closed,
                    Ok(Some(Err(e))) => return End::Failed(e.to_string()),
                    Ok(Some(Ok(Message::Text(t)))) => {
                        let v: Value = serde_json::from_str(&t).unwrap_or_default();
                        match v["type"].as_str() {
                            Some("gone") => return End::Gone,
                            Some("update") => {
                                line.want.send_replace(v["version"].as_str().unwrap_or_default().to_string());
                                continue;
                            }
                            Some("report") => {
                                report.reset_immediately();
                                continue;
                            }
                            // Something a newer server says.
                            _ => continue,
                        }
                    }
                    Ok(Some(Ok(_))) => continue,
                }
            }
            _ = ping.tick() => Message::Ping(Vec::new().into()),
            _ = report.tick() => {
                let Ok(data) = tokio::task::spawn_blocking(crate::hardware::report).await else { continue };
                Message::text(json!({ "type": "report", "report": data }).to_string())
            }
            Ok(()) = state.changed() => {
                let s = state.borrow_and_update().clone();
                Message::text(json!({ "type": "state", "state": s.state, "text": s.text }).to_string())
            }
        };
        match tokio::time::timeout(HANDSHAKE, sink.send(say)).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => return End::Failed(e.to_string()),
            Err(_) => return End::Failed("silent".into()),
        }
    }
}

/// Installs what the server asks for, for as long as it asks.
async fn follow(line: &Line) {
    let mut want = line.want.subscribe();
    loop {
        let asked = want.borrow_and_update().clone();
        let version = plain_version(&asked).filter(|v| newer(v, CURRENT));
        let Some(version) = version else {
            line.say("", "");
            if want.changed().await.is_err() {
                return;
            }
            continue;
        };
        let again = match update(line, version).await {
            Ok(()) => APP_OPEN,
            Err(e) => {
                warn!(version, error = %e, "update asked for by the server failed");
                line.say("failed", &e);
                TRY_AGAIN
            }
        };
        tokio::select! {
            r = want.changed() => if r.is_err() { return },
            () = tokio::time::sleep(again) => {}
        }
    }
}

/// One attempt. `Ok`: it has to wait (an app is open, or the server took the
/// request back); a successful installation ends this process.
async fn update(line: &Line, version: &str) -> Result<(), String> {
    if app_open() {
        line.say("waiting", "");
        return Ok(());
    }
    // Two servers may ask at the same time.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    line.say("loading", "");
    let path = crate::update::fetch(version, &download_dir()).await?;
    if *line.want.borrow() != version {
        return Ok(());
    }
    if app_open() {
        line.say("waiting", "");
        return Ok(());
    }
    info!(version, "installing the update the server asked for");
    line.say("installing", "");
    // Told before the installation ends this process.
    tokio::time::sleep(Duration::from_secs(1)).await;
    install(path, version).await?;
    tokio::time::sleep(INSTALLING).await;
    Err(format!("{version} was not installed"))
}

#[cfg(windows)]
async fn install(path: PathBuf, _version: &str) -> Result<(), String> {
    tokio::task::spawn_blocking(move || crate::update_helper::start_service(&path)).await.map_err(|e| e.to_string())?
}

#[cfg(target_os = "linux")]
async fn install(path: PathBuf, version: &str) -> Result<(), String> {
    crate::update_helper::request_linux_update(&path).map_err(|e| e.to_string())?;
    crate::update_helper::wait_linux_update(version).await
}

/// A folder of the agent's own; the helper that installs reads the file only
/// once and checks what it read.
fn download_dir() -> PathBuf {
    if cfg!(target_os = "linux") { PathBuf::from("/var/lib/ondura/agent/download") } else { std::env::temp_dir().join("ondura-agent") }
}

/// Whether `program` (a file name or path) is one of the apps.
fn is_app(program: &str) -> bool {
    let name = program.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    // (`ondura-server` may run on the same computer.)
    name == "ondura" || name.strip_prefix("ondura-").is_some_and(|app| crate::windows::APPS.iter().any(|(id, _)| *id == app))
}

/// Whether anybody at this computer has an Ondura app open, in a window or
/// in the background.
#[cfg(target_os = "linux")]
fn app_open() -> bool {
    std::fs::read_dir("/proc").into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit())).any(|e| {
        let Ok(line) = std::fs::read(e.path().join("cmdline")) else { return false };
        let line = String::from_utf8_lossy(&line).into_owned();
        let mut args = line.split('\0');
        args.next().is_some_and(is_app) && !args.any(|a| a == "--agent" || a == "--apply-update")
    })
}

#[cfg(windows)]
fn app_open() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    // SAFETY: the handle is checked and closed, the struct is plain data
    // that carries its size.
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if list == INVALID_HANDLE_VALUE {
            // Not known: as if one were open, nothing is closed under it.
            return true;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        let mut more = Process32FirstW(list, &mut entry) != 0;
        while more && !found {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            found = entry.th32ProcessID != std::process::id() && is_app(&String::from_utf16_lossy(&entry.szExeFile[..end]));
            more = Process32NextW(list, &mut entry) != 0;
        }
        CloseHandle(list);
        found
    }
}

#[cfg(windows)]
mod service {
    use std::time::Duration;

    use windows_service::service::{ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType};
    use windows_service::service_control_handler::{self, ServiceControlHandlerResult};

    use crate::agent_setup::SERVICE;

    windows_service::define_windows_service!(ffi_agent_main, agent_main);

    pub fn run() -> i32 {
        i32::from(windows_service::service_dispatcher::start(SERVICE, ffi_agent_main).is_err())
    }

    fn agent_main(_: Vec<std::ffi::OsString>) {
        let stop = std::sync::Arc::new(tokio::sync::Notify::new());
        let asked = std::sync::Arc::clone(&stop);
        let Ok(handle) = service_control_handler::register(SERVICE, move |c| match c {
            ServiceControl::Stop | ServiceControl::Shutdown => {
                asked.notify_one();
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            _ => ServiceControlHandlerResult::NotImplemented,
        }) else {
            return;
        };
        let status = |state, accepted| ServiceStatus { service_type: ServiceType::OWN_PROCESS, current_state: state, controls_accepted: accepted, exit_code: ServiceExitCode::Win32(0), checkpoint: 0, wait_hint: Duration::from_secs(10), process_id: None };
        let _ = handle.set_service_status(status(ServiceState::Running, ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN));
        if let Ok(rt) = super::runtime() {
            rt.block_on(async {
                tokio::select! {
                    () = super::serve() => {}
                    () = stop.notified() => {}
                }
            });
            // A download or a look at the hardware doesn't hold the stop up.
            rt.shutdown_background();
        }
        let _ = handle.set_service_status(status(ServiceState::Stopped, ServiceControlAccept::empty()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_are_apps() {
        for yes in ["/usr/bin/ondura", "ondura-text", "/usr/bin/ondura-meet", r"C:\Program Files\Ondura\Ondura-Mail.exe", "ondura.exe"] {
            assert!(is_app(yes), "{yes}");
        }
        for no in ["", "/usr/bin/ondura-server", "ondura-update-19a.exe", "bash", "/home/ondura/tool", "ondurax"] {
            assert!(!is_app(no), "{no}");
        }
    }

    #[test]
    fn computers_come_back_one_after_the_other() {
        assert_eq!((pause(0, 0), pause(0, 255)), (Duration::from_millis(2500), Duration::from_millis(7500)));
        assert_eq!((pause(50, 0), pause(50, 255)), (Duration::from_secs(150), Duration::from_secs(450)));
    }

    fn line(server: String) -> Line {
        Line { entry: Entry { server, id: "ab12".into(), secret: "cd34".into(), certs: Vec::new() }, want: watch::Sender::new(String::new()), state: watch::Sender::new(State::default()) }
    }

    /// What the agent says and hears, with a server of the test's own.
    #[tokio::test]
    async fn it_reports_and_hears_what_is_asked_for() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let l = line(format!("http://{}", listener.local_addr().unwrap()));
        let server = async {
            let (tcp, _) = listener.accept().await.unwrap();
            #[allow(clippy::result_large_err)]
            let check = |req: &tokio_tungstenite::tungstenite::handshake::server::Request, resp| {
                assert_eq!(req.uri().path(), "/api/v1/agent/ws");
                assert_eq!(req.headers()["Authorization"], "Bearer ab12.cd34");
                assert!(req.headers()["X-Ondura-Client"].to_str().unwrap().starts_with("Ondura-Agent/"));
                Ok(resp)
            };
            let mut ws = tokio_tungstenite::accept_hdr_async(tcp, check).await.unwrap();
            let mut seen = Vec::new();
            while seen.len() < 2 {
                if let Message::Text(t) = ws.next().await.unwrap().unwrap() {
                    let v: Value = serde_json::from_str(&t).unwrap();
                    seen.push(v["type"].as_str().unwrap().to_string());
                    if v["type"] == "report" {
                        assert!(v["report"]["computer"].is_string() && v["report"]["serial"].is_string());
                    }
                }
            }
            seen.sort();
            assert_eq!(seen, ["report", "state"]);
            for m in [json!({ "type": "somethingNew" }), json!({ "type": "update", "version": "99.0.0" }), json!({ "type": "gone" })] {
                ws.send(Message::text(m.to_string())).await.unwrap();
            }
        };
        let (end, ()) = tokio::join!(connection(&l), server);
        assert_eq!(end, End::Gone);
        assert_eq!(*l.want.borrow(), "99.0.0");
    }

    /// Only the server's own answer ends the management.
    #[tokio::test]
    async fn a_proxy_doesnt_end_the_management() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for (answer, end) in [
            ("HTTP/1.1 410 Gone\r\nContent-Length: 0\r\n\r\n", End::Failed("HTTP 410".into())),
            ("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n", End::Failed("HTTP 401".into())),
            ("HTTP/1.1 503 Service Unavailable\r\nX-Ondura-Agent: gone\r\nContent-Length: 0\r\n\r\n", End::Failed("HTTP 503".into())),
            ("HTTP/1.1 410 Gone\r\nX-Ondura-Agent: gone\r\nContent-Length: 0\r\n\r\n", End::Gone),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let l = line(format!("http://{}", listener.local_addr().unwrap()));
            let server = async {
                let (mut tcp, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let _ = tcp.read(&mut buf).await;
                tcp.write_all(answer.as_bytes()).await.unwrap();
            };
            assert_eq!(tokio::join!(connection(&l), server).0, end);
        }
    }
}
