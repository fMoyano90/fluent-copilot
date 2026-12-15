use super::{Meter, Phase, device_error};
use cpal::traits::{DeviceTrait, HostTrait};
use macos_privacy::{AuthorizationStatus, Permission, Requestable};
use serde::Serialize;
use std::{
    hash::{BuildHasher, RandomState},
    sync::{Mutex, OnceLock, mpsc},
    time::Duration,
};

#[derive(Serialize)]
struct Input {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct Inputs {
    devices: Vec<Input>,
    permission: &'static str,
}

// CoreAudio UIDs may include serial numbers. Only expose a process-local key.
fn key(id: &cpal::DeviceId) -> String {
    static HASHER: OnceLock<RandomState> = OnceLock::new();
    format!(
        "{:016x}",
        HASHER.get_or_init(RandomState::new).hash_one(id.id())
    )
}

fn inputs(host: &cpal::Host) -> Result<impl Iterator<Item = (String, cpal::Device)>, &'static str> {
    Ok(host
        .input_devices()
        .map_err(device_error)?
        .filter_map(|device| {
            let id = device.id().ok()?;
            // The system spike's private tap also advertises itself as an input.
            if id
                .id()
                .starts_with("com.cpal.LoopbackRecordAggregateDevice.")
            {
                return None;
            }
            Some((key(&id), device))
        }))
}

fn access() -> Option<AuthorizationStatus> {
    macos_privacy::status(Permission::Microphone).known()
}

fn list() -> Result<Inputs, &'static str> {
    let host = cpal::default_host();
    let default = host
        .default_input_device()
        .and_then(|device| device.id().ok())
        .map(|id| key(&id));
    let mut devices: Vec<_> = inputs(&host)?
        .map(|(id, device)| Input {
            id,
            name: device
                .description()
                .map(|d| d.name().to_owned())
                .unwrap_or_else(|_| "Unnamed input".into()),
        })
        .collect();
    devices.sort_by_key(|input| Some(&input.id) != default.as_ref());
    let permission = match access() {
        Some(AuthorizationStatus::Authorized) => "authorized",
        Some(AuthorizationStatus::NotDetermined) => "undetermined",
        Some(AuthorizationStatus::Restricted) => "restricted",
        Some(AuthorizationStatus::Denied) => "denied",
        None => "unknown",
    };
    Ok(Inputs {
        devices,
        permission,
    })
}

#[tauri::command]
pub async fn microphone_inputs() -> Result<Inputs, &'static str> {
    tauri::async_runtime::spawn_blocking(list)
        .await
        .map_err(|_| "Cannot list audio inputs.")?
}

fn check(status: Option<AuthorizationStatus>) -> Result<(), &'static str> {
    match status {
        Some(AuthorizationStatus::Authorized) => Ok(()),
        Some(AuthorizationStatus::Denied) => Err(
            "Allow microphone access in System Settings → Privacy & Security → Microphone, then refresh.",
        ),
        Some(AuthorizationStatus::Restricted) => {
            Err("Microphone access is restricted by system policy.")
        }
        _ => Err("Microphone access could not be verified. Refresh and try again."),
    }
}

pub(super) fn verify_access() -> Result<(), &'static str> {
    check(access())
}

fn wait_for_access(
    answer: mpsc::Receiver<AuthorizationStatus>,
    meter: &Mutex<Meter>,
) -> Result<bool, &'static str> {
    loop {
        if meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping {
            return Ok(false);
        }
        match answer.recv_timeout(Duration::from_millis(100)) {
            Ok(status) => return check(Some(status)).map(|()| true),
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Permission request interrupted.");
            }
        }
    }
}

pub(super) fn open(
    host: &cpal::Host,
    selected: &str,
    meter: &Mutex<Meter>,
) -> Result<Option<cpal::Device>, &'static str> {
    if access() == Some(AuthorizationStatus::NotDetermined) {
        let (tx, rx) = mpsc::sync_channel(1);
        macos_privacy::request_with_callback(Requestable::Microphone, move |status| {
            let _ = tx.try_send(status);
        })
        .map_err(
            |_| "Could not request microphone access. Check the app's permission configuration.",
        )?;
        if !wait_for_access(rx, meter)? {
            return Ok(None);
        }
    }
    verify_access()?;
    // Re-resolve after the permission prompt; never substitute a different input.
    inputs(host)?
        .find(|(id, _)| id == selected)
        .map(|(_, device)| Some(device))
        .ok_or("Selected microphone unavailable. Reconnect it or choose another input.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_grant_authorizes_opening() {
        use AuthorizationStatus::*;
        for status in [None, Some(NotDetermined), Some(Restricted), Some(Denied)] {
            assert!(check(status).is_err());
        }
        assert!(check(Some(Authorized)).is_ok());
    }

    #[test]
    fn stop_cancels_pending_permission_even_if_a_grant_arrives() {
        let meter = Mutex::new(Meter {
            phase: Phase::Stopping,
            ..Meter::default()
        });
        let (tx, rx) = mpsc::sync_channel(1);
        tx.try_send(AuthorizationStatus::Authorized).unwrap();
        assert_eq!(wait_for_access(rx, &meter), Ok(false));
    }
}
