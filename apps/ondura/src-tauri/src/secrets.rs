//! Where passwords, sign-ins and private keys are kept: in the credential
//! store of the system, and in a file for what that one doesn't take.

use std::collections::HashMap;
use std::fs::{File, OpenOptions, TryLockError};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use ondura_mail_core::{Error, Result, SecretStore};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};

/// Keyring service name (changing it would lose every stored password and token).
const SERVICE: &str = "de.mirranet.office";

/// Entry of the credential store with the key the file is sealed with.
const FILE_KEY: &str = "__ondura_file_key__";

/// Marks the values in the file that are sealed. They count more than what
/// the credential store has under the same name: a value only gets there when
/// the credential store refused it.
const SEALED: &str = "sealed:";

/// How long another app may keep the lock without anything happening.
const PATIENCE: Duration = Duration::from_secs(3);

/// Windows Credential Manager / Secret Service (GNOME Keyring, KWallet).
pub struct KeyringSecretStore;

fn entry(key: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, key).map_err(|e| Error::Secrets(e.to_string()))
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        match entry(key)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(Error::Secrets(e.to_string())),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        entry(key)?.set_password(value).map_err(|e| Error::Secrets(e.to_string()))
    }

    fn delete(&self, key: &str) -> Result<()> {
        match entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(Error::Secrets(e.to_string())),
        }
    }
}

/// A JSON file only the user can read.
///
/// The Credential Manager of Windows refuses more than 1,280 characters, so
/// private keys of certificates and most Microsoft sign-ins are in here,
/// sealed with a key that lies in the credential store. On a computer without
/// a credential store everything is in here as it is; the settings of Ondura
/// Mail say so.
///
/// Every app of the suite is a process of its own and they share the file:
/// it is read again each time and changed under a lock, or one would write
/// back what it knew when it started and lose what another one has stored.
struct FileSecretStore {
    path: PathBuf,
    seal: Option<LessSafeKey>,
    turn: Mutex<()>,
}

impl FileSecretStore {
    fn failed(&self, e: impl std::fmt::Display) -> Error {
        Error::Secrets(format!("{}: {e}", self.path.display()))
    }

    /// Runs `f` while no other app touches the file, and tells it whether
    /// that is certain (see [`lock`]).
    fn alone<T>(&self, f: impl FnOnce(bool) -> T) -> T {
        let _turn = self.turn.lock().unwrap_or_else(|e| e.into_inner());
        let lock = lock(&self.path);
        f(lock.is_some())
    }

    /// What is in the file, and the file as it is.
    fn read(&self) -> Result<(HashMap<String, String>, Vec<u8>)> {
        let text = match std::fs::read(&self.path) {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Default::default()),
            // Not the same as nothing in it: writing would lose all there is.
            Err(e) => return Err(self.failed(e)),
        };
        match serde_json::from_slice(&text) {
            Ok(map) => Ok((map, text)),
            Err(e) => {
                let aside = self.path.with_extension("damaged");
                tracing::warn!(error = %e, kept = %aside.display(), "the file with the passwords is damaged");
                std::fs::rename(&self.path, &aside).map_err(|e| self.failed(e))?;
                Ok(Default::default())
            }
        }
    }

    /// Replaces the file, unless it isn't as it was `before` any more
    /// (`false`): where somebody writes without the lock, here or in another
    /// app.
    fn write(&self, map: &HashMap<String, String>, before: &[u8], alone: bool) -> Result<bool> {
        let data = serde_json::to_vec(map)?;
        // Of two that write the same one, one would put half a file in place.
        let tmp = self.path.with_extension(if alone { "tmp".into() } else { format!("{}.tmp", uuid::Uuid::new_v4().simple()) });
        let _ = std::fs::remove_file(&tmp);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        // Closed to others from the first byte, not only once written.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = options.open(&tmp).and_then(|mut file| {
            file.write_all(&data)?;
            file.sync_all()
        });
        let mut tries = 0;
        let done = written.and_then(|()| {
            loop {
                if std::fs::read(&self.path).unwrap_or_default() != before {
                    return Ok(false);
                }
                match std::fs::rename(&tmp, &self.path) {
                    Err(e) if in_use(&e) && tries < 20 => tries += 1,
                    done => return done.map(|()| true),
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        if !matches!(done, Ok(true)) {
            let _ = std::fs::remove_file(&tmp);
        }
        done.map_err(|e| self.failed(e))
    }

    /// Changes what is in the file; `f` says whether it did. It is asked again
    /// when another app was faster.
    fn change(&self, f: impl Fn(&mut HashMap<String, String>) -> Result<bool>) -> Result<()> {
        self.alone(|alone| {
            loop {
                let (mut map, before) = self.read()?;
                if !f(&mut map)? || self.write(&map, &before, alone)? {
                    return Ok(());
                }
            }
        })
    }

    /// Takes away what apps left that ended while they wrote.
    fn tidy(&self) {
        let left = |e: &std::fs::DirEntry| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ours = self.path.file_stem().is_some_and(|stem| name.starts_with(&format!("{}.", stem.to_string_lossy()))) && name.ends_with(".tmp");
            ours && e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age > Duration::from_secs(24 * 3600)))
        };
        for e in self.path.parent().and_then(|dir| std::fs::read_dir(dir).ok()).into_iter().flatten().flatten().filter(left) {
            let _ = std::fs::remove_file(e.path());
        }
    }

    fn sealed(&self, name: &str, value: &str) -> Result<Option<String>> {
        let Some(seal) = &self.seal else { return Ok(None) };
        let failed = |_| self.failed("could not be encrypted");
        let mut nonce = [0; NONCE_LEN];
        SystemRandom::new().fill(&mut nonce).map_err(failed)?;
        let mut data = value.as_bytes().to_vec();
        seal.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(name), &mut data).map_err(failed)?;
        Ok(Some(B64.encode([&nonce[..], &data].concat())))
    }

    /// `None`: sealed with a key that is gone (the credential store has been
    /// cleared), so it is as good as deleted.
    fn unsealed(&self, name: &str, value: &str) -> Result<Option<String>> {
        let Some(seal) = &self.seal else { return Err(self.failed("the credential store of the system can't be reached")) };
        let open = || {
            let mut data = B64.decode(value).ok()?;
            let (nonce, data) = data.split_first_chunk_mut::<NONCE_LEN>()?;
            let text = seal.open_in_place(Nonce::assume_unique_for_key(*nonce), Aad::from(name), data).ok()?;
            String::from_utf8(text.to_vec()).ok()
        };
        let found = open();
        if found.is_none() {
            tracing::warn!(name, "a stored sign-in or key can't be opened any more");
        }
        Ok(found)
    }

    fn set(&self, name: &str, value: &str) -> Result<()> {
        self.change(|map| {
            forget(map, name);
            match self.sealed(name, value)? {
                Some(sealed) => map.insert(format!("{SEALED}{name}"), sealed),
                None => map.insert(name.into(), value.into()),
            };
            Ok(true)
        })
    }

    fn delete(&self, name: &str) -> Result<()> {
        self.change(|map| Ok(forget(map, name)))
    }

    /// Seals what older versions, or this one without a credential store,
    /// left in the file as it is.
    fn seal_all(&self, keyring: &dyn SecretStore) -> Result<()> {
        self.change(|map| {
            let open: Vec<String> = map.keys().filter(|k| !k.starts_with(SEALED)).cloned().collect();
            for name in &open {
                // The credential store was asked first so far.
                let known = map.contains_key(&format!("{SEALED}{name}")) || keyring.get(name)?.is_some();
                if let (false, Some(sealed)) = (known, self.sealed(name, &map[name])?) {
                    map.insert(format!("{SEALED}{name}"), sealed);
                }
                map.remove(name);
            }
            Ok(!open.is_empty())
        })
    }
}

/// Whether another program looks into the file right now, a virus scanner for
/// one. Windows doesn't replace or rename it then (access denied, sharing
/// violation).
fn in_use(e: &std::io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32))
}

/// Whether there was anything to take out.
fn forget(map: &mut HashMap<String, String>, name: &str) -> bool {
    let sealed = map.remove(&format!("{SEALED}{name}")).is_some();
    map.remove(name).is_some() || sealed
}

/// Waits until no other app has the lock for the file at `path`. Best effort:
/// one that hangs with it, or a disk that knows none, must not keep the others
/// from their passwords. While they take turns nobody hangs: the date of the
/// lock's file is that of the last turn.
fn lock(path: &Path) -> Option<File> {
    let file = OpenOptions::new().create(true).truncate(false).write(true).open(path.with_extension("lock")).ok()?;
    let turn = || file.metadata().and_then(|m| m.modified()).ok();
    let start = Instant::now();
    let (mut last, mut since) = (turn(), start);
    loop {
        match file.try_lock() {
            Ok(()) => {
                let _ = file.set_modified(SystemTime::now());
                return Some(file);
            }
            Err(TryLockError::WouldBlock) => {}
            Err(_) => return None,
        }
        let now = turn();
        if now != last {
            (last, since) = (now, Instant::now());
        }
        if since.elapsed() > PATIENCE || start.elapsed() > PATIENCE * 10 {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The key for the file, made the first time. An error means that there is no
/// credential store that keeps anything.
fn file_key(keyring: &dyn SecretStore) -> Result<LessSafeKey> {
    let open = |text: Option<String>| {
        let key = UnboundKey::new(&AES_256_GCM, &B64.decode(text?).ok()?).ok()?;
        Some(LessSafeKey::new(key))
    };
    if let Some(key) = open(keyring.get(FILE_KEY)?) {
        return Ok(key);
    }
    let mut new = [0; 32];
    SystemRandom::new().fill(&mut new).map_err(|_| Error::Secrets("no random numbers".into()))?;
    keyring.set(FILE_KEY, &B64.encode(new))?;
    // A credential store that has to be unlocked first lets all apps wait, and
    // then go on at the same moment, each with a key: the last one counts.
    std::thread::sleep(Duration::from_millis(500));
    open(keyring.get(FILE_KEY)?).ok_or_else(|| Error::Secrets("the credential store doesn't keep what it is given".into()))
}

/// The secret store of the suite.
pub struct LayeredSecretStore {
    keyring: Option<Box<dyn SecretStore>>,
    file: FileSecretStore,
}

impl LayeredSecretStore {
    pub fn open(path: PathBuf, keyring: Box<dyn SecretStore>) -> Self {
        let mut file = FileSecretStore { path, seal: None, turn: Mutex::new(()) };
        file.tidy();
        // One app at a time, or two that start together make a key each.
        match file.alone(|_| file_key(keyring.as_ref())) {
            Ok(key) => file.seal = Some(key),
            Err(e) => {
                tracing::warn!(error = %e, "no OS credential store available, using file fallback");
                return Self { keyring: None, file };
            }
        }
        if let Err(e) = file.seal_all(keyring.as_ref()) {
            tracing::warn!(error = %e, "stored sign-ins could not be sealed");
        }
        Self { keyring: Some(keyring), file }
    }

    /// `true` if the credential store of the system is used.
    pub fn has_keyring(&self) -> bool {
        self.keyring.is_some()
    }
}

impl SecretStore for LayeredSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let (mut map, _) = self.file.alone(|_| self.file.read())?;
        if let Some(value) = map.get(&format!("{SEALED}{key}")) {
            return self.file.unsealed(key, value);
        }
        if let Some(k) = &self.keyring
            && let Ok(Some(v)) = k.get(key)
        {
            return Ok(Some(v));
        }
        Ok(map.remove(key))
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        match &self.keyring {
            Some(k) if k.set(key, value).is_ok() => self.file.delete(key),
            _ => self.file.set(key, value),
        }
    }

    fn delete(&self, key: &str) -> Result<()> {
        let left = self.keyring.as_ref().map_or(Ok(()), |k| k.delete(key));
        self.file.delete(key).and(left)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ondura_mail_core::MemorySecretStore;
    use std::sync::Arc;

    /// Like the Credential Manager: nothing longer than 1,280 characters.
    #[derive(Default, Clone)]
    struct Short(Arc<MemorySecretStore>);

    impl SecretStore for Short {
        fn get(&self, key: &str) -> Result<Option<String>> {
            self.0.get(key)
        }
        fn set(&self, key: &str, value: &str) -> Result<()> {
            if value.len() > 1280 { Err(Error::Secrets("too long".into())) } else { self.0.set(key, value) }
        }
        fn delete(&self, key: &str) -> Result<()> {
            self.0.delete(key)
        }
    }

    /// No credential store.
    struct Nothing;

    impl SecretStore for Nothing {
        fn get(&self, _: &str) -> Result<Option<String>> {
            Err(Error::Secrets("none".into()))
        }
        fn set(&self, _: &str, _: &str) -> Result<()> {
            Err(Error::Secrets("none".into()))
        }
        fn delete(&self, _: &str) -> Result<()> {
            Err(Error::Secrets("none".into()))
        }
    }

    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("ondura-secrets-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn open(&self, keyring: impl SecretStore + 'static) -> LayeredSecretStore {
            LayeredSecretStore::open(self.0.join("secrets.json"), Box::new(keyring))
        }
        fn text(&self) -> String {
            std::fs::read_to_string(self.0.join("secrets.json")).unwrap_or_default()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn long(c: char) -> String {
        c.to_string().repeat(3000)
    }

    #[test]
    fn long_values_are_sealed_in_the_file() {
        let (dir, keyring) = (Folder::new(), Short::default());
        let store = dir.open(keyring.clone());
        assert!(store.has_keyring());
        store.set("a:password", "geheim").unwrap();
        assert_eq!((keyring.get("a:password").unwrap().as_deref(), dir.text().as_str()), (Some("geheim"), ""));
        // First short, then too long: the old value doesn't come back.
        store.set("b:refresh-token", "kurz").unwrap();
        store.set("b:refresh-token", &long('t')).unwrap();
        assert!(!dir.text().contains("ttt") && dir.text().contains("sealed:b:refresh-token"));
        let later = dir.open(keyring.clone());
        for s in [&store, &later] {
            assert_eq!(s.get("b:refresh-token").unwrap(), Some(long('t')));
            assert_eq!(s.get("a:password").unwrap().as_deref(), Some("geheim"));
            assert_eq!(s.get("c:password").unwrap(), None);
        }
        // A value can't be passed off as another one.
        let moved = dir.text().replace("sealed:b:refresh-token", "sealed:c:password");
        std::fs::write(dir.0.join("secrets.json"), moved).unwrap();
        assert_eq!(store.get("c:password").unwrap(), None);
        // And short again.
        store.set("c:password", "neu").unwrap();
        assert_eq!((later.get("c:password").unwrap().as_deref(), dir.text().as_str()), (Some("neu"), "{}"));
        store.set("d", &long('d')).unwrap();
        later.delete("d").unwrap();
        assert_eq!(store.get("d").unwrap(), None);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.0.join("secrets.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn apps_do_not_lose_what_another_one_has_stored() {
        let (dir, keyring) = (Folder::new(), Short::default());
        let (mail, drive) = (dir.open(keyring.clone()), dir.open(keyring));
        mail.set("smime-key:1", &long('k')).unwrap();
        drive.set("cloud:1", "short").unwrap();
        drive.set("cloud:2", &long('c')).unwrap();
        assert_eq!(mail.get("smime-key:1").unwrap(), Some(long('k')));
        assert_eq!(mail.get("cloud:2").unwrap(), Some(long('c')));
        // All at once.
        std::thread::scope(|s| {
            for (i, store) in [&mail, &drive].into_iter().enumerate() {
                s.spawn(move || (0..40).for_each(|n| store.set(&format!("{i}-{n}"), &long('x')).unwrap()));
            }
        });
        assert!((0..80).all(|n| mail.get(&format!("{}-{}", n / 40, n % 40)).unwrap() == Some(long('x'))));
    }

    /// One that has the lock and doesn't get on: the others don't wait for it
    /// for ever, and nobody loses what another one stores.
    #[test]
    fn an_app_that_hangs_costs_nothing() {
        let (dir, keyring) = (Folder::new(), Short::default());
        let (slow, other) = (dir.open(keyring.clone()), dir.open(keyring));
        let hangs = std::cell::Cell::new(true);
        slow.file
            .change(|map| {
                if hangs.take() {
                    other.set("other", &long('o'))?;
                }
                map.insert("slow".into(), "s".into());
                Ok(true)
            })
            .unwrap();
        assert_eq!((other.get("other").unwrap(), other.get("slow").unwrap().as_deref()), (Some(long('o')), Some("s")));
        let files: Vec<_> = std::fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(files.len(), 2, "{files:?}");
        // What one left that ended while it wrote is taken away, some time later.
        for (name, days) in [("secrets.1.tmp", 2), ("secrets.2.tmp", 0), ("secrets.tmp", 2), ("other.tmp", 2)] {
            let file = File::create(dir.0.join(name)).unwrap();
            file.set_modified(std::time::SystemTime::now() - Duration::from_secs(days * 24 * 3600 + 60)).unwrap();
        }
        slow.file.tidy();
        assert_eq!(["secrets.1.tmp", "secrets.2.tmp", "secrets.tmp", "other.tmp"].map(|f| dir.0.join(f).exists()), [false, true, false, true]);
    }

    #[cfg(windows)]
    #[test]
    fn a_virus_scanner_may_look_into_the_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, keyring) = (Folder::new(), Short::default());
        let store = dir.open(keyring);
        store.set("a", &long('a')).unwrap();
        // Others may read it meanwhile, no more.
        let scanner = OpenOptions::new().read(true).share_mode(1).open(dir.0.join("secrets.json")).unwrap();
        std::thread::scope(|s| {
            s.spawn(move || {
                std::thread::sleep(Duration::from_millis(80));
                drop(scanner);
            });
            store.set("a", &long('b')).unwrap();
        });
        assert_eq!(store.get("a").unwrap(), Some(long('b')));
    }

    /// Two apps that wait for the credential store to be unlocked and go on at
    /// the same moment.
    #[test]
    fn two_that_start_together_have_one_key() {
        #[derive(Clone)]
        struct Locked(Short, Arc<(std::sync::Barrier, std::sync::atomic::AtomicU32)>);
        impl SecretStore for Locked {
            fn get(&self, key: &str) -> Result<Option<String>> {
                let found = self.0.get(key);
                if self.1.1.fetch_add(1, std::sync::atomic::Ordering::Relaxed) < 2 {
                    self.1.0.wait();
                }
                found
            }
            fn set(&self, key: &str, value: &str) -> Result<()> {
                self.0.set(key, value)
            }
            fn delete(&self, key: &str) -> Result<()> {
                self.0.delete(key)
            }
        }
        let dir = Folder::new();
        let keyring = Locked(Short::default(), Arc::new((std::sync::Barrier::new(2), Default::default())));
        let open = || dir.open(keyring.clone());
        let (mail, drive) = std::thread::scope(|s| {
            let drive = s.spawn(open);
            (open(), drive.join().unwrap())
        });
        mail.set("smime-key:1", &long('k')).unwrap();
        assert_eq!(drive.get("smime-key:1").unwrap(), Some(long('k')));
        assert_eq!(open().get("smime-key:1").unwrap(), Some(long('k')));
    }

    #[test]
    fn values_of_older_versions_get_sealed() {
        let (dir, keyring) = (Folder::new(), Short::default());
        let old = serde_json::json!({ "smime-key:1": long('k'), "a:password": "stale", "b:password": "geheim" });
        std::fs::write(dir.0.join("secrets.json"), old.to_string()).unwrap();
        keyring.set("a:password", "used").unwrap();
        let store = dir.open(keyring.clone());
        assert!(!dir.text().contains("kkk") && !dir.text().contains("geheim") && !dir.text().contains("a:password"));
        assert_eq!(store.get("smime-key:1").unwrap(), Some(long('k')));
        assert_eq!(store.get("a:password").unwrap().as_deref(), Some("used"));
        assert_eq!(store.get("b:password").unwrap().as_deref(), Some("geheim"));
        // The credential store has been cleared: signed out, and in again.
        let cleared = dir.open(Short::default());
        assert_eq!(cleared.get("smime-key:1").unwrap(), None);
        cleared.set("smime-key:1", &long('n')).unwrap();
        assert_eq!(cleared.get("smime-key:1").unwrap(), Some(long('n')));
        // Not there right now: not the same as signed out.
        assert!(dir.open(Nothing).get("smime-key:1").is_err());
    }

    #[test]
    fn without_a_credential_store() {
        let dir = Folder::new();
        let store = dir.open(Nothing);
        assert!(!store.has_keyring());
        store.set("a:password", "geheim").unwrap();
        assert_eq!(dir.open(Nothing).get("a:password").unwrap().as_deref(), Some("geheim"));
        // Installed later.
        let store = dir.open(Short::default());
        assert!(store.has_keyring() && !dir.text().contains("geheim"));
        assert_eq!(store.get("a:password").unwrap().as_deref(), Some("geheim"));
    }

    #[test]
    fn a_file_that_cannot_be_read_is_not_overwritten() {
        let (dir, keyring) = (Folder::new(), Short::default());
        let store = dir.open(keyring);
        // Cut short, as by a power failure.
        std::fs::write(dir.0.join("secrets.json"), r#"{"a:password":"gehe"#).unwrap();
        assert_eq!(store.get("a:password").unwrap(), None);
        store.set("b", &long('b')).unwrap();
        assert_eq!(store.get("b").unwrap(), Some(long('b')));
        assert!(std::fs::read_to_string(dir.0.join("secrets.damaged")).unwrap().contains("gehe"));
        // Not readable at all, here because it is a folder.
        std::fs::remove_file(dir.0.join("secrets.json")).unwrap();
        std::fs::create_dir(dir.0.join("secrets.json")).unwrap();
        assert!(store.get("b").is_err() && store.set("c", &long('c')).is_err() && dir.0.join("secrets.json").is_dir());
    }
}
