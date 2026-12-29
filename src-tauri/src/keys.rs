//! Keeps the AI and YouTube keys out of the library file, in the operating system's own
//! secure storage: Keychain on a Mac, Credential Manager on Windows. If that store can't
//! be reached, a key stays in the library instead of being lost.

use crate::db::{set_setting, setting, Res};
use keyring::Entry;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

const SERVICE: &str = "app.studyshelf.desktop";
pub const SECRET_SETTINGS: [&str; 3] = ["youtubeKey", "aiKey", "aiKeyOther"];

/// Entries are kept around once made, rather than one per call: the platform stores don't
/// need that, but it lets a test's fake store remember what it was told across two calls.
fn cache() -> &'static Mutex<HashMap<String, Entry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_entry<T>(name: &str, f: impl FnOnce(&Entry) -> T) -> Option<T> {
    let mut map = cache().lock().unwrap();
    if !map.contains_key(name) {
        map.insert(name.to_string(), Entry::new(SERVICE, name).ok()?);
    }
    Some(f(map.get(name).unwrap()))
}

/// Saves a key to the secure store and reads it back, to make sure it really took.
/// `false` means the store can't be used right now.
fn set(name: &str, value: &str) -> bool {
    with_entry(name, |e| e.set_password(value).is_ok() && e.get_password().ok().as_deref() == Some(value)).unwrap_or(false)
}

fn get(name: &str) -> Option<String> {
    with_entry(name, |e| e.get_password().ok())?
}

fn forget_store(name: &str) {
    with_entry(name, |e| {
        let _ = e.delete_credential();
    });
}

fn forget_row(c: &Connection, name: &str) {
    let _ = c.execute("DELETE FROM setting WHERE key=?1", [name]);
}

/// The value for a key, wherever it's kept: the secure store first, then the library
/// file, for one that hasn't moved yet, or couldn't.
pub fn load(c: &Connection, name: &str) -> Option<String> {
    get(name).or_else(|| setting(c, name)).filter(|v| !v.is_empty())
}

/// Saves a key: into the secure store when that works, otherwise into the library file
/// as before, so it's never lost. An empty value clears it from both.
pub fn save(c: &Connection, name: &str, value: &str) -> Res<()> {
    forget_row(c, name);
    if value.is_empty() {
        forget_store(name);
        return Ok(());
    }
    if !set(name, value) {
        set_setting(c, name, value)?;
    }
    Ok(())
}

/// Moves a key already sitting in the library file into the secure store, once, at
/// startup, and scrubs it from the library's own backup copies on disk once it's safely
/// moved. Leaves a key alone if the store isn't available or the move can't be verified.
pub fn migrate(c: &Connection, dir: &Path) {
    let mut moved = false;
    for name in SECRET_SETTINGS {
        if let Some(value) = setting(c, name).filter(|v| !v.is_empty()) {
            if set(name, &value) {
                forget_row(c, name);
                moved = true;
            }
        }
    }
    if moved {
        scrub_backups(dir);
    }
}

fn scrub_backups(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for f in entries.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        if name == "studyshelf-backup.db" || (name.starts_with("studyshelf-before-update-") && name.ends_with(".db")) {
            if let Ok(c) = Connection::open(f.path()) {
                for key in SECRET_SETTINGS {
                    let _ = c.execute("DELETE FROM setting WHERE key=?1", [key]);
                }
                let _ = c.execute_batch("VACUUM;");
            }
        }
    }
}

/// Swaps in an in-memory fake store for the whole test binary, so no test ever touches the
/// computer's real Keychain or Credential Manager, and serializes callers against each other:
/// the fake store has no persistence of its own, so each test needs a clean cache, and the
/// three key names are fixed (`migrate` and `settings` always use the real ones), so two tests
/// running at once could otherwise see each other's keys.
#[cfg(test)]
pub(crate) fn test_guard() -> std::sync::MutexGuard<'static, ()> {
    static ONCE: std::sync::Once = std::sync::Once::new();
    static LOCK: Mutex<()> = Mutex::new(());
    ONCE.call_once(|| keyring::set_default_credential_builder(keyring::mock::default_credential_builder()));
    let guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    cache().lock().unwrap().clear();
    guard
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        crate::db::setup(&c).unwrap();
        c
    }

    #[test]
    fn a_key_moves_to_the_store_and_out_of_the_database() {
        let _g = test_guard();
        let c = fresh();
        set_setting(&c, "youtubeKey", "yt-secret-1").unwrap();
        let dir = std::env::temp_dir().join(format!("studyshelf-keys-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        migrate(&c, &dir);
        assert_eq!(setting(&c, "youtubeKey"), None, "the plaintext copy is gone");
        assert_eq!(load(&c, "youtubeKey").as_deref(), Some("yt-secret-1"), "but the key itself isn't lost");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_scrubs_existing_backup_copies_too() {
        let _g = test_guard();
        let dir = std::env::temp_dir().join(format!("studyshelf-keys-backup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let backup = Connection::open(dir.join("studyshelf-backup.db")).unwrap();
        crate::db::setup(&backup).unwrap();
        set_setting(&backup, "aiKey", "sk-in-the-backup").unwrap();
        drop(backup);

        let c = fresh();
        set_setting(&c, "aiKey", "sk-live").unwrap();
        migrate(&c, &dir);

        let backup = Connection::open(dir.join("studyshelf-backup.db")).unwrap();
        assert_eq!(setting(&backup, "aiKey"), None, "a key moved out of the live library is also wiped from its backup copy");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saving_and_clearing_a_key_goes_through_the_store() {
        let _g = test_guard();
        let c = fresh();
        save(&c, "aiKeyOther", "sk-123").unwrap();
        assert_eq!(setting(&c, "aiKeyOther"), None, "never left sitting in the database once protected");
        assert_eq!(load(&c, "aiKeyOther").as_deref(), Some("sk-123"));
        save(&c, "aiKeyOther", "").unwrap();
        assert_eq!(load(&c, "aiKeyOther"), None, "clearing it removes it from the store too");
    }

    #[test]
    fn a_store_that_refuses_keeps_the_key_in_the_database_instead() {
        let _g = test_guard();
        let c = fresh();
        // Priming the cache with an entry rigged to always fail stands in for a store
        // that can't be reached: every method on it returns an error.
        with_entry("youtubeKey", |e| {
            let mock: &keyring::mock::MockCredential = e.get_credential().downcast_ref().unwrap();
            mock.set_error(keyring::Error::NoStorageAccess(Box::new(std::io::Error::other("no store"))));
        });
        save(&c, "youtubeKey", "yt-secret-2").unwrap();
        assert_eq!(setting(&c, "youtubeKey").as_deref(), Some("yt-secret-2"), "kept in the library file instead of lost");
        assert_eq!(load(&c, "youtubeKey").as_deref(), Some("yt-secret-2"));
    }
}
