//! Folders only this user can read.
//!
//! On Linux `/tmp` belongs to everyone on the computer. A folder with a
//! fixed name there can be made by someone else first, who then owns what is
//! put into it: they could read an attachment saved there, or swap a
//! downloaded update between the signature check and the installation. And
//! files written there are readable by all. So temporary files go into a
//! folder that belongs to this user alone, and the data folder is closed to
//! others as well (mail, calendars and, without a keyring, the passwords).
//! Windows and macOS give every user their own temp folder already.

use std::path::{Path, PathBuf};

/// Makes `dir` if it is missing and closes it to other users.
pub fn keep_private(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The folder for this user's temporary files.
pub fn temp_dir() -> PathBuf {
    #[cfg(unix)]
    {
        let fallback = || directories::ProjectDirs::from("de", "MirraNET", "Ondura").map(|d| d.cache_dir().join("tmp"));
        if let Some(dir) = unix::temp_in(&std::env::temp_dir(), fallback) {
            return dir;
        }
    }
    std::env::temp_dir()
}

#[cfg(unix)]
pub mod unix {
    use std::path::{Path, PathBuf};

    unsafe extern "C" {
        fn getuid() -> u32;
    }

    pub fn uid() -> u32 {
        // SAFETY: getuid has no preconditions.
        unsafe { getuid() }
    }

    /// A real folder (no link) of this user that nobody else can enter.
    pub fn ours(dir: &Path) -> bool {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && m.uid() == uid() && m.permissions().mode() & 0o077 == 0)
    }

    /// `base` itself if it is private (macOS, a private `TMPDIR`), else
    /// `base/ondura-<uid>`, else `fallback` when someone else holds that name.
    pub fn temp_in(base: &Path, fallback: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
        if ours(base) {
            return Some(base.to_path_buf());
        }
        if let Some(dir) = own_in(base) {
            return Some(dir);
        }
        tracing::warn!(base = %base.display(), "the temp folder is not ours, using the cache folder");
        let dir = fallback()?;
        super::keep_private(&dir).ok()?;
        ours(&dir).then_some(dir)
    }

    /// `base/ondura-<uid>`, made if missing; `None` if it isn't a private
    /// folder of this user (someone else made it first).
    pub fn own_in(base: &Path) -> Option<PathBuf> {
        use std::os::unix::fs::DirBuilderExt;
        let dir = base.join(format!("ondura-{}", uid()));
        let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
        ours(&dir).then_some(dir)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::unix::{ours, temp_in, uid};
    use std::os::unix::fs::PermissionsExt;

    fn shared(name: &str) -> std::path::PathBuf {
        let base = std::env::temp_dir().join(format!("ondura-private-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        // Like /tmp: everyone may write.
        std::fs::set_permissions(&base, std::fs::Permissions::from_mode(0o1777)).unwrap();
        base
    }

    #[test]
    fn temporary_files_get_a_folder_of_their_own() {
        let base = shared("own");
        let dir = temp_in(&base, || None).unwrap();
        assert_eq!(dir, base.join(format!("ondura-{}", uid())));
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        // A second call finds the same folder.
        assert_eq!(temp_in(&base, || None).unwrap(), dir);
        // A private base is used as it is.
        assert_eq!(temp_in(&dir, || None).unwrap(), dir);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_folder_someone_else_can_write_is_not_used() {
        let base = shared("open");
        let name = base.join(format!("ondura-{}", uid()));
        // Made before us, open to all.
        std::fs::create_dir(&name).unwrap();
        std::fs::set_permissions(&name, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(!ours(&name));
        assert_eq!(temp_in(&base, || None), None);
        let own = base.join("cache").join("tmp");
        assert_eq!(temp_in(&base, || Some(own.clone())).unwrap(), own);
        assert!(ours(&own));
        // A link to a folder of ours is not the folder itself.
        std::fs::remove_dir(&name).unwrap();
        std::os::unix::fs::symlink(&own, &name).unwrap();
        assert!(!ours(&name));
        assert_eq!(temp_in(&base, || None), None);
        let _ = std::fs::remove_dir_all(&base);
    }
}
