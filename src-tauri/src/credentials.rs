use security_framework::item::{ItemClass, ItemSearchOptions};
use security_framework::passwords::{
    PasswordOptions, delete_generic_password, generic_password, set_generic_password,
};
use serde::Serialize;
use std::env;

pub(crate) const KEY_ENV: &str = "DEEPGRAM_API_KEY";
const KEYCHAIN_SERVICE: &str = "local.fluentcopilot.desktop";
const KEYCHAIN_ACCOUNT: &str = "deepgram-api-key";

// Security/SecBase.h OSStatus values, returned by security-framework's Error::code().
const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
const ERR_SEC_USER_CANCELED: i32 = -128;
const ERR_SEC_AUTH_FAILED: i32 = -25293;
const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

pub(crate) const KEY_MISSING: &str =
    "No Deepgram API key is available. Save one in the macOS Keychain or set DEEPGRAM_API_KEY.";
pub(crate) const KEY_INVALID: &str = "The Deepgram API key contains invalid characters.";
pub(crate) const KEY_ENV_INVALID: &str = "DEEPGRAM_API_KEY is set but empty or invalid. Set a valid key or unset DEEPGRAM_API_KEY to use the saved macOS Keychain key.";
pub(crate) const KEYCHAIN_DENIED: &str =
    "macOS Keychain access was denied. Allow access or use DEEPGRAM_API_KEY in the environment.";
const KEYCHAIN_READ_FAILED: &str = "Could not read the saved Deepgram key from the macOS Keychain.";
const KEYCHAIN_SAVE_DENIED: &str = "macOS Keychain denied saving the Deepgram key.";
const KEYCHAIN_SAVE_FAILED: &str = "Could not save the Deepgram key in the macOS Keychain.";
const KEYCHAIN_DELETE_DENIED: &str = "macOS Keychain denied deleting the Deepgram key.";
const KEYCHAIN_DELETE_FAILED: &str = "Could not delete the Deepgram key from the macOS Keychain.";
const KEYCHAIN_STATUS_FAILED: &str = "Could not check the macOS Keychain credential status.";

pub(crate) fn check_key(value: Option<&str>) -> Result<String, &'static str> {
    let key = value.map(str::trim).unwrap_or_default();
    if key.is_empty() {
        return Err(KEY_MISSING);
    }
    if key.len() > 512 || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(KEY_INVALID);
    }
    Ok(key.to_owned())
}

fn check_env_override(value: &str) -> Result<String, &'static str> {
    check_key(Some(value)).map_err(|_| KEY_ENV_INVALID)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeychainError {
    Denied,
    Failed,
}

fn classify_status(status: i32) -> KeychainError {
    match status {
        ERR_SEC_AUTH_FAILED | ERR_SEC_USER_CANCELED | ERR_SEC_INTERACTION_NOT_ALLOWED => {
            KeychainError::Denied
        }
        _ => KeychainError::Failed,
    }
}

pub(crate) trait KeychainStore: Send + Sync {
    /// Metadata-only presence check; must never retrieve the stored secret.
    fn exists(&self, service: &str, account: &str) -> Result<bool, KeychainError>;
    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, KeychainError>;
    fn save(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), KeychainError>;
    fn delete(&self, service: &str, account: &str) -> Result<bool, KeychainError>;
}

struct MacKeychain;

impl KeychainStore for MacKeychain {
    fn exists(&self, service: &str, account: &str) -> Result<bool, KeychainError> {
        let mut options = ItemSearchOptions::new();
        let result = options
            .class(ItemClass::generic_password())
            .service(service)
            .account(account)
            .load_attributes(true)
            .load_data(false)
            .search();
        match result {
            Ok(results) => Ok(!results.is_empty()),
            Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(false),
            Err(error) => Err(classify_status(error.code())),
        }
    }

    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, KeychainError> {
        let options = PasswordOptions::new_generic_password(service, account);
        match generic_password(options) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(classify_status(error.code())),
        }
    }

    fn save(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), KeychainError> {
        set_generic_password(service, account, secret)
            .map_err(|error| classify_status(error.code()))
    }

    fn delete(&self, service: &str, account: &str) -> Result<bool, KeychainError> {
        match delete_generic_password(service, account) {
            Ok(()) => Ok(true),
            Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(false),
            Err(error) => Err(classify_status(error.code())),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CredentialSource {
    Environment,
    Keychain,
    Unavailable,
    None,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct CredentialStatus {
    pub(crate) keychain_stored: bool,
    pub(crate) keychain_error: Option<&'static str>,
    pub(crate) env_override: bool,
    pub(crate) env_override_valid: bool,
    pub(crate) source: CredentialSource,
}

fn build_status(
    keychain_stored: bool,
    keychain_error: Option<&'static str>,
    env: Option<&str>,
) -> CredentialStatus {
    let env_override = env.is_some();
    let env_override_valid = env.is_some_and(|value| check_env_override(value).is_ok());
    let source = if env_override {
        CredentialSource::Environment
    } else if keychain_error.is_some() {
        CredentialSource::Unavailable
    } else if keychain_stored {
        CredentialSource::Keychain
    } else {
        CredentialSource::None
    };
    CredentialStatus {
        keychain_stored,
        keychain_error,
        env_override,
        env_override_valid,
        source,
    }
}

fn env_value() -> Option<String> {
    env::var_os(KEY_ENV).map(|value| value.into_string().unwrap_or_default())
}

pub(crate) fn resolve_key(
    store: &dyn KeychainStore,
    env: Option<&str>,
) -> Result<String, &'static str> {
    if let Some(value) = env {
        return check_env_override(value);
    }
    match store.read(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
        Ok(Some(bytes)) => {
            let key = match String::from_utf8(bytes) {
                Ok(key) => key,
                Err(error) => {
                    let mut bytes = error.into_bytes();
                    bytes.fill(0);
                    return Err(KEY_INVALID);
                }
            };
            check_key(Some(&key))
        }
        Ok(None) => Err(KEY_MISSING),
        Err(KeychainError::Denied) => Err(KEYCHAIN_DENIED),
        Err(KeychainError::Failed) => Err(KEYCHAIN_READ_FAILED),
    }
}

pub(crate) fn status_with(store: &dyn KeychainStore, env: Option<&str>) -> CredentialStatus {
    match store.exists(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
        Ok(stored) => build_status(stored, None, env),
        Err(KeychainError::Denied) => build_status(false, Some(KEYCHAIN_DENIED), env),
        Err(KeychainError::Failed) => build_status(false, Some(KEYCHAIN_STATUS_FAILED), env),
    }
}

pub(crate) fn save_key_with(
    store: &dyn KeychainStore,
    env: Option<&str>,
    raw: Option<&str>,
) -> Result<CredentialStatus, &'static str> {
    let key = check_key(raw)?;
    store
        .save(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, key.as_bytes())
        .map_err(|error| match error {
            KeychainError::Denied => KEYCHAIN_SAVE_DENIED,
            KeychainError::Failed => KEYCHAIN_SAVE_FAILED,
        })?;
    Ok(build_status(true, None, env))
}

pub(crate) fn delete_key_with(
    store: &dyn KeychainStore,
    env: Option<&str>,
) -> Result<CredentialStatus, &'static str> {
    store
        .delete(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
        .map_err(|error| match error {
            KeychainError::Denied => KEYCHAIN_DELETE_DENIED,
            KeychainError::Failed => KEYCHAIN_DELETE_FAILED,
        })?;
    Ok(build_status(false, None, env))
}

#[tauri::command]
pub async fn credential_status() -> Result<CredentialStatus, &'static str> {
    tauri::async_runtime::spawn_blocking(|| {
        let env = env_value();
        status_with(&MacKeychain, env.as_deref())
    })
    .await
    .map_err(|_| KEYCHAIN_STATUS_FAILED)
}

#[tauri::command]
pub async fn save_deepgram_key(key: String) -> Result<CredentialStatus, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let env = env_value();
        let result = save_key_with(&MacKeychain, env.as_deref(), Some(&key));
        drop(key);
        result
    })
    .await
    .map_err(|_| KEYCHAIN_SAVE_FAILED)?
}

#[tauri::command]
pub async fn delete_deepgram_key() -> Result<CredentialStatus, &'static str> {
    tauri::async_runtime::spawn_blocking(|| {
        let env = env_value();
        delete_key_with(&MacKeychain, env.as_deref())
    })
    .await
    .map_err(|_| KEYCHAIN_DELETE_FAILED)?
}

pub(crate) async fn resolve_for_start() -> Result<String, &'static str> {
    tauri::async_runtime::spawn_blocking(|| {
        let env = env_value();
        resolve_key(&MacKeychain, env.as_deref())
    })
    .await
    .map_err(|_| KEYCHAIN_READ_FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct FakeState {
        entries: HashMap<(String, String), Vec<u8>>,
        existence_checks: usize,
        reads: usize,
        saves: usize,
        deletes: usize,
    }

    struct FakeStore {
        state: Mutex<FakeState>,
        read_error: Option<KeychainError>,
        save_error: Option<KeychainError>,
        delete_error: Option<KeychainError>,
    }

    impl FakeStore {
        fn new() -> Self {
            Self {
                state: Mutex::new(FakeState::default()),
                read_error: None,
                save_error: None,
                delete_error: None,
            }
        }

        fn with_errors(
            read_error: Option<KeychainError>,
            save_error: Option<KeychainError>,
            delete_error: Option<KeychainError>,
        ) -> Self {
            Self {
                state: Mutex::new(FakeState::default()),
                read_error,
                save_error,
                delete_error,
            }
        }

        fn insert(&self, service: &str, account: &str, secret: &[u8]) {
            self.state
                .lock()
                .unwrap()
                .entries
                .insert((service.into(), account.into()), secret.to_vec());
        }

        fn stored(&self, service: &str, account: &str) -> Option<Vec<u8>> {
            self.state
                .lock()
                .unwrap()
                .entries
                .get(&(service.into(), account.into()))
                .cloned()
        }

        fn counts(&self) -> (usize, usize, usize) {
            let state = self.state.lock().unwrap();
            (state.reads, state.saves, state.deletes)
        }

        fn existence_checks(&self) -> usize {
            self.state.lock().unwrap().existence_checks
        }
    }

    impl KeychainStore for FakeStore {
        fn exists(&self, service: &str, account: &str) -> Result<bool, KeychainError> {
            let mut state = self.state.lock().unwrap();
            state.existence_checks += 1;
            if let Some(error) = self.read_error {
                return Err(error);
            }
            Ok(state
                .entries
                .contains_key(&(service.into(), account.into())))
        }

        fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, KeychainError> {
            let mut state = self.state.lock().unwrap();
            state.reads += 1;
            if let Some(error) = self.read_error {
                return Err(error);
            }
            Ok(state
                .entries
                .get(&(service.into(), account.into()))
                .cloned())
        }

        fn save(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), KeychainError> {
            let mut state = self.state.lock().unwrap();
            state.saves += 1;
            if let Some(error) = self.save_error {
                return Err(error);
            }
            state
                .entries
                .insert((service.into(), account.into()), secret.to_vec());
            Ok(())
        }

        fn delete(&self, service: &str, account: &str) -> Result<bool, KeychainError> {
            let mut state = self.state.lock().unwrap();
            state.deletes += 1;
            if let Some(error) = self.delete_error {
                return Err(error);
            }
            Ok(state
                .entries
                .remove(&(service.into(), account.into()))
                .is_some())
        }
    }

    #[test]
    fn fixed_keychain_identifiers_are_app_specific_and_status_never_contains_a_key() {
        assert_eq!(KEYCHAIN_SERVICE, "local.fluentcopilot.desktop");
        assert_eq!(KEYCHAIN_ACCOUNT, "deepgram-api-key");
        let store = FakeStore::new();
        store.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, b"synthetic-stored-key");
        let status = status_with(&store, None);
        assert!(status.keychain_stored);
        assert_eq!(status.source, CredentialSource::Keychain);
        let json = serde_json::to_string(&status).unwrap();
        assert!(!json.contains("synthetic-stored-key"));
        assert!(json.contains("\"keychain_stored\":true"));
        assert!(json.contains("\"source\":\"keychain\""));
        assert_eq!(
            store.counts(),
            (0, 0, 0),
            "status must not retrieve the secret"
        );
        assert_eq!(store.existence_checks(), 1);
    }

    #[test]
    fn osstatus_codes_map_to_static_denied_or_failed_categories() {
        assert_eq!(ERR_SEC_ITEM_NOT_FOUND, -25300);
        for status in [
            ERR_SEC_USER_CANCELED,
            ERR_SEC_AUTH_FAILED,
            ERR_SEC_INTERACTION_NOT_ALLOWED,
        ] {
            assert_eq!(classify_status(status), KeychainError::Denied);
        }
        assert_eq!(classify_status(-50), KeychainError::Failed);
        assert_eq!(classify_status(1), KeychainError::Failed);
    }

    #[test]
    fn env_override_takes_precedence_without_reading_or_importing_keychain() {
        let store = FakeStore::new();
        store.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, b"synthetic-stored-key");
        assert_eq!(
            resolve_key(&store, Some(" synthetic-env-key ")),
            Ok("synthetic-env-key".into())
        );
        assert_eq!(store.counts(), (0, 0, 0));
        let status = status_with(&store, Some("synthetic-env-key"));
        assert!(status.env_override);
        assert!(status.env_override_valid);
        assert_eq!(status.source, CredentialSource::Environment);
        assert_eq!(store.counts(), (0, 0, 0));
        assert_eq!(store.existence_checks(), 1);
        assert_eq!(
            resolve_key(&store, Some("synthetic env key")),
            Err(KEY_ENV_INVALID)
        );
        assert_eq!(store.counts(), (0, 0, 0));
        assert_eq!(
            store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
            Some(b"synthetic-stored-key".to_vec())
        );
        let invalid = status_with(&store, Some("synthetic env key"));
        assert!(invalid.env_override);
        assert!(!invalid.env_override_valid);
        assert_eq!(invalid.source, CredentialSource::Environment);
        assert!(
            !serde_json::to_string(&invalid)
                .unwrap()
                .contains("synthetic env key")
        );
    }

    #[test]
    fn present_empty_or_whitespace_env_override_is_invalid_not_missing_or_fallback() {
        let store = FakeStore::new();
        store.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, b"synthetic-stored-key");
        for empty in ["", " ", "   \t\n"] {
            assert_eq!(resolve_key(&store, Some(empty)), Err(KEY_ENV_INVALID));
            assert_eq!(store.counts(), (0, 0, 0));
            let status = status_with(&store, Some(empty));
            assert!(status.env_override);
            assert!(!status.env_override_valid);
            assert_eq!(status.source, CredentialSource::Environment);
            assert_eq!(store.counts(), (0, 0, 0));
        }
        assert_eq!(
            store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
            Some(b"synthetic-stored-key".to_vec())
        );
        assert!(KEY_ENV_INVALID.contains("unset"));
        assert!(KEY_ENV_INVALID.contains("Keychain"));
        assert_ne!(KEY_ENV_INVALID, KEY_MISSING);
        assert_eq!(
            check_env_override(" synthetic-env-key "),
            Ok("synthetic-env-key".into())
        );
        assert_eq!(
            check_env_override("synthetic env key"),
            Err(KEY_ENV_INVALID)
        );
    }

    #[test]
    fn keychain_resolution_reads_once_and_never_falls_back_on_errors() {
        let store = FakeStore::new();
        store.insert(
            KEYCHAIN_SERVICE,
            KEYCHAIN_ACCOUNT,
            b" synthetic-keychain-key ",
        );
        assert_eq!(
            resolve_key(&store, None),
            Ok("synthetic-keychain-key".into())
        );
        assert_eq!(store.counts(), (1, 0, 0));

        let empty = FakeStore::new();
        assert_eq!(resolve_key(&empty, None), Err(KEY_MISSING));

        let denied = FakeStore::with_errors(Some(KeychainError::Denied), None, None);
        assert_eq!(resolve_key(&denied, None), Err(KEYCHAIN_DENIED));

        let failed = FakeStore::with_errors(Some(KeychainError::Failed), None, None);
        assert_eq!(resolve_key(&failed, None), Err(KEYCHAIN_READ_FAILED));

        let invalid = FakeStore::new();
        invalid.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, &[0xff, 0xfe]);
        assert_eq!(resolve_key(&invalid, None), Err(KEY_INVALID));
        let blank = FakeStore::new();
        blank.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, b"   ");
        assert_eq!(resolve_key(&blank, None), Err(KEY_MISSING));
    }

    #[test]
    fn save_replaces_only_the_app_entry_and_never_echoes_the_key() {
        let store = FakeStore::new();
        store.insert("other.service", "api-key", b"synthetic-other-secret");
        let status = save_key_with(&store, None, Some(" synthetic-key-one ")).unwrap();
        assert!(status.keychain_stored);
        assert_eq!(status.source, CredentialSource::Keychain);
        assert_eq!(
            store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
            Some(b"synthetic-key-one".to_vec())
        );
        assert_eq!(
            store.stored("other.service", "api-key"),
            Some(b"synthetic-other-secret".to_vec())
        );
        let replaced = save_key_with(&store, None, Some("synthetic-key-two")).unwrap();
        assert!(replaced.keychain_stored);
        assert_eq!(
            store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
            Some(b"synthetic-key-two".to_vec())
        );
        assert_eq!(store.counts(), (0, 2, 0));
        let json = serde_json::to_string(&replaced).unwrap();
        assert!(!json.contains("synthetic-key-two"));
        assert!(!json.contains("synthetic-key-one"));

        let denied = FakeStore::with_errors(None, Some(KeychainError::Denied), None);
        assert_eq!(
            save_key_with(&denied, None, Some("synthetic-key-three")),
            Err(KEYCHAIN_SAVE_DENIED)
        );
        let failed = FakeStore::with_errors(None, Some(KeychainError::Failed), None);
        assert_eq!(
            save_key_with(&failed, None, Some("synthetic-key-three")),
            Err(KEYCHAIN_SAVE_FAILED)
        );
        assert_eq!(
            save_key_with(&store, None, Some("synthetic key bad")),
            Err(KEY_INVALID)
        );
        assert_eq!(store.counts(), (0, 2, 0));
        let before = store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
        assert_eq!(before, Some(b"synthetic-key-two".to_vec()));
    }

    #[test]
    fn delete_removes_only_the_app_entry_and_keeps_env_override() {
        let store = FakeStore::new();
        store.insert(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, b"synthetic-key");
        store.insert("other.service", "deepgram-api-key", b"synthetic-other");
        let status = delete_key_with(&store, None).unwrap();
        assert!(!status.keychain_stored);
        assert_eq!(status.source, CredentialSource::None);
        assert_eq!(store.stored(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT), None);
        assert_eq!(
            store.stored("other.service", "deepgram-api-key"),
            Some(b"synthetic-other".to_vec())
        );
        assert_eq!(store.counts(), (0, 0, 1));
        let missing = delete_key_with(&store, None).unwrap();
        assert!(!missing.keychain_stored);
        let with_env = delete_key_with(&store, Some("synthetic-env-key")).unwrap();
        assert!(with_env.env_override);
        assert_eq!(with_env.source, CredentialSource::Environment);

        let denied = FakeStore::with_errors(None, None, Some(KeychainError::Denied));
        assert_eq!(delete_key_with(&denied, None), Err(KEYCHAIN_DELETE_DENIED));
        let failed = FakeStore::with_errors(None, None, Some(KeychainError::Failed));
        assert_eq!(delete_key_with(&failed, None), Err(KEYCHAIN_DELETE_FAILED));
    }

    #[test]
    fn status_reports_keychain_errors_and_env_source_without_secret_material() {
        let denied = FakeStore::with_errors(Some(KeychainError::Denied), None, None);
        let status = status_with(&denied, None);
        assert!(!status.keychain_stored);
        assert_eq!(status.source, CredentialSource::Unavailable);
        assert_eq!(status.keychain_error, Some(KEYCHAIN_DENIED));
        assert_eq!(denied.counts(), (0, 0, 0));
        let failed = FakeStore::with_errors(Some(KeychainError::Failed), None, None);
        let status = status_with(&failed, None);
        assert_eq!(status.source, CredentialSource::Unavailable);
        assert_eq!(status.keychain_error, Some(KEYCHAIN_STATUS_FAILED));
        assert_eq!(failed.counts(), (0, 0, 0));
        let missing = status_with(&FakeStore::new(), None);
        assert_eq!(missing.source, CredentialSource::None);
        assert!(!missing.env_override);
        let env = status_with(&FakeStore::new(), Some("synthetic-env-key"));
        assert_eq!(env.source, CredentialSource::Environment);
        assert!(env.env_override_valid);
        let invalid = status_with(&FakeStore::new(), Some("   "));
        assert!(invalid.env_override);
        assert!(!invalid.env_override_valid);
        assert_eq!(invalid.source, CredentialSource::Environment);
        let json = serde_json::to_string(&env).unwrap();
        assert!(!json.contains("synthetic-env-key"));
    }

    #[test]
    fn key_validation_rejects_empty_or_non_graphic_values_without_echo() {
        assert_eq!(check_key(None), Err(KEY_MISSING));
        assert_eq!(check_key(Some("   ")), Err(KEY_MISSING));
        assert_eq!(
            check_key(Some("bad key synthetic-secret")),
            Err(KEY_INVALID)
        );
        assert_eq!(check_key(Some("bad\nkey")), Err(KEY_INVALID));
        assert_eq!(check_key(Some(" test-key ")), Ok("test-key".into()));
        assert_eq!(check_key(Some(&"a".repeat(513))), Err(KEY_INVALID));
    }
}
