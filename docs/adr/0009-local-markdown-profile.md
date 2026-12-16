# ADR 0009 — Local Markdown profile for reply suggestions

Use one user-editable `profile.md` in Tauri's application data directory. This is a local CV, not an API credential. Keep API keys in Keychain. Use a fixed native path, refuse symlinks and non-files, bound UTF-8 reads, compare the editor's original contents before modifying a file, and replace it through a private temporary file. Only the main window can invoke the three profile commands.

Store the opt-in separately in local preferences, default off. Read the file off the async runtime for each opted-in reply so external edits apply without restarting. Include the profile and conversation as distinct untrusted input fields, never as instructions. Do not include profile text in history, logs, audio processing, translation or idea wording.
