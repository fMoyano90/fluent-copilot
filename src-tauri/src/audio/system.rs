use super::{device_error, device_key};
use cpal::traits::{DeviceTrait, HostTrait};
use serde::Serialize;

pub(super) const DENIED: &str = "System audio access denied. Check System Settings → Privacy & Security → Screen & System Audio Recording, then restart capture.";
const UNAVAILABLE: &str =
    "Selected output unavailable. Reconnect it or refresh outputs and choose another device.";
const DUPLEX: &str =
    "Choose an output-only device. A duplex device could capture the microphone instead.";

#[derive(Serialize)]
pub struct Output {
    id: String,
    name: String,
    is_default: bool,
    unavailable: Option<&'static str>,
}

pub(super) fn require_output_only(has_input: bool) -> Result<(), &'static str> {
    if has_input { Err(DUPLEX) } else { Ok(()) }
}

fn outputs(
    host: &cpal::Host,
) -> Result<impl Iterator<Item = (String, cpal::Device)>, &'static str> {
    Ok(host
        .output_devices()
        .map_err(device_error)?
        .filter_map(|device| {
            let id = device.id().ok()?;
            Some((device_key(&id), device))
        }))
}

fn list() -> Result<Vec<Output>, &'static str> {
    let host = cpal::default_host();
    let default = host
        .default_output_device()
        .and_then(|device| device.id().ok())
        .map(|id| device_key(&id));
    let mut devices: Vec<_> = outputs(&host)?
        .map(|(id, device)| {
            let unavailable = match device.supported_input_configs() {
                Ok(mut configs) => require_output_only(configs.next().is_some()).err(),
                Err(_) => Some("Cannot verify that this device is output-only."),
            };
            Output {
                is_default: default.as_ref() == Some(&id),
                id,
                name: device
                    .description()
                    .map(|d| d.name().to_owned())
                    .unwrap_or_else(|_| "Unnamed output".into()),
                unavailable,
            }
        })
        .collect();
    devices.sort_by_key(|device| !device.is_default);
    Ok(devices)
}

#[tauri::command]
pub async fn system_outputs() -> Result<Vec<Output>, &'static str> {
    tauri::async_runtime::spawn_blocking(list)
        .await
        .map_err(|_| "Cannot list audio outputs.")?
}

pub(super) fn open(host: &cpal::Host, selected: &str) -> Result<cpal::Device, &'static str> {
    outputs(host)?
        .find(|(id, _)| id == selected)
        .map(|(_, device)| device)
        .ok_or(UNAVAILABLE)
}

pub(super) fn stream_error(error: cpal::Error) -> &'static str {
    match error.kind() {
        cpal::ErrorKind::PermissionDenied => DENIED,
        cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::DeviceNotAvailable => UNAVAILABLE,
        cpal::ErrorKind::BackendError => {
            "Could not open the CoreAudio tap. Check the output and Screen & System Audio Recording access."
        }
        _ => device_error(error),
    }
}

// Follow the chosen device, never an implicit change to the macOS default.
pub(super) fn verify_route(
    device: &cpal::Device,
    selected: &str,
    rate: u32,
    channels: u16,
) -> Result<(), &'static str> {
    let id = device.id().map_err(|_| UNAVAILABLE)?;
    let config = device.default_output_config().map_err(stream_error)?;
    check_route(
        selected,
        (rate, channels),
        &device_key(&id),
        (config.sample_rate(), config.channels()),
    )
}

fn check_route(
    selected: &str,
    format: (u32, u16),
    current: &str,
    observed: (u32, u16),
) -> Result<(), &'static str> {
    if current != selected {
        return Err(UNAVAILABLE);
    }
    if observed != format {
        return Err("Output format changed. Refresh outputs and restart system audio.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_changes_require_a_new_explicit_start() {
        let stereo = (48000, 2);
        assert!(check_route("usb", stereo, "usb", stereo).is_ok());
        assert_eq!(
            check_route("usb", stereo, "speakers", stereo),
            Err(UNAVAILABLE)
        );
        assert!(check_route("usb", stereo, "usb", (44100, 2)).is_err());
        assert!(check_route("usb", stereo, "usb", (48000, 1)).is_err());
    }

    #[test]
    fn system_audio_rejects_possible_microphone_routes() {
        assert_eq!(require_output_only(true), Err(DUPLEX));
        assert!(require_output_only(false).is_ok());
    }

    #[test]
    fn permission_and_route_failures_have_distinct_recovery_steps() {
        assert_eq!(
            stream_error(cpal::ErrorKind::PermissionDenied.into()),
            DENIED
        );
        assert_eq!(
            stream_error(cpal::ErrorKind::DeviceNotAvailable.into()),
            UNAVAILABLE
        );
        assert_ne!(stream_error(cpal::ErrorKind::BackendError.into()), DENIED);
    }
}
