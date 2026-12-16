use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

pub(crate) const ERROR: &str = "No se pudo leer profile.md. Revisa Mi perfil en Configuración.";
const CHANGED: &str = "El archivo cambió fuera de la app. Vuelve a abrir Mi perfil.";
const LIMIT: usize = 8192;

fn path(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| ERROR)?
        .join("profile.md"))
}

fn read(path: &Path) -> Result<Option<String>, &'static str> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() => {}
        _ => return Err(ERROR),
    }
    let mut text = String::new();
    File::open(path)
        .map_err(|_| ERROR)?
        .take((LIMIT * 4 + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|_| ERROR)?;
    if text.chars().count() > LIMIT {
        return Err(ERROR);
    }
    Ok(Some(text))
}

fn update(path: &Path, original: Option<&str>, next: Option<&str>) -> Result<(), &'static str> {
    // Serialize the original-content check and replacement across editor commands.
    static NEXT_TEMP: Mutex<u64> = Mutex::new(0);
    let mut next_id = NEXT_TEMP.lock().map_err(|_| ERROR)?;
    if read(path)?.as_deref() != original {
        return Err(CHANGED);
    }
    let Some(text) = next else {
        return fs::remove_file(path).map_err(|_| ERROR);
    };
    if text.trim().is_empty() || text.chars().count() > LIMIT {
        return Err(ERROR);
    }
    fs::create_dir_all(path.parent().ok_or(ERROR)?).map_err(|_| ERROR)?;
    let (temp, mut file) = loop {
        let id = *next_id;
        *next_id = id.wrapping_add(1);
        let temp = path.with_file_name(format!(".profile-{}-{id}.tmp", std::process::id()));
        match OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temp)
        {
            Ok(file) => break (temp, file),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(ERROR),
        }
    };
    let result = file
        .write_all(text.as_bytes())
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
        return Err(ERROR);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn read_profile(app: tauri::AppHandle) -> Result<Option<String>, &'static str> {
    let file = path(&app)?;
    tauri::async_runtime::spawn_blocking(move || read(&file))
        .await
        .map_err(|_| ERROR)?
}

#[tauri::command]
pub(crate) async fn save_profile(
    app: tauri::AppHandle,
    original: Option<String>,
    text: String,
) -> Result<(), &'static str> {
    let file = path(&app)?;
    tauri::async_runtime::spawn_blocking(move || update(&file, original.as_deref(), Some(&text)))
        .await
        .map_err(|_| ERROR)?
}

#[tauri::command]
pub(crate) async fn delete_profile(
    app: tauri::AppHandle,
    original: String,
) -> Result<(), &'static str> {
    let file = path(&app)?;
    tauri::async_runtime::spawn_blocking(move || update(&file, Some(&original), None))
        .await
        .map_err(|_| ERROR)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn markdown_round_trip_preserves_external_changes_and_rejects_links() {
        let dir = std::env::temp_dir().join(format!("fluent-profile-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("profile.md");
        let orphan = dir.join(format!(".profile-{}-0.tmp", std::process::id()));
        fs::write(&orphan, "orphan").unwrap();
        let first = "# Perfil\n\n## Stack\nRust";
        update(&file, None, Some(first)).unwrap();
        assert_eq!(fs::read_to_string(&orphan).unwrap(), "orphan");
        fs::remove_file(orphan).unwrap();
        assert_eq!(read(&file).unwrap().as_deref(), Some(first));
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
        fs::write(&file, "Edited").unwrap();
        assert_eq!(update(&file, Some(first), Some("New")), Err(CHANGED));
        assert_eq!(update(&file, Some(first), None), Err(CHANGED));
        assert!(update(&file, Some("Edited"), Some(&"x".repeat(LIMIT + 1))).is_err());
        update(&file, Some("Edited"), None).unwrap();
        assert!(read(&file).unwrap().is_none());
        std::os::unix::fs::symlink("other.md", &file).unwrap();
        assert!(read(&file).is_err());
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
