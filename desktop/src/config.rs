//! The app's own settings: a small JSON file in the user's config folder, edited by hand for now
//! (`mvl-agents --server https://…` changes the server).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_SERVER: &str = "https://mennovanleeuwen.nl";
/// Three modifiers: desktops and other apps leave this one alone (Alt+Space and Ctrl+Alt+Space are taken by launchers and other assistants).
pub const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+Shift+A";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// The server's https origin.
    pub server: String,
    /// Shows and hides the window from anywhere (X11 and macOS). Empty: none.
    pub shortcut: String,
    /// Whether closing the window keeps the app in the tray, where there is one.
    pub close_to_tray: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config { server: DEFAULT_SERVER.into(), shortcut: DEFAULT_SHORTCUT.into(), close_to_tray: true }
    }
}

pub fn file(dir: &Path) -> PathBuf {
    dir.join("config.json")
}

/// The saved settings. A server address that isn't a plain https one never gets through: the default instead.
pub fn load(dir: &Path) -> Config {
    let mut c: Config = std::fs::read_to_string(file(dir)).ok().and_then(|s| serde_json::from_str(&s).map_err(|e| eprintln!("config.json: {e}; using the defaults")).ok()).unwrap_or_default();
    c.server = crate::server_url::normalize(&c.server).unwrap_or_else(|e| {
        eprintln!("config.json: server: {e}");
        DEFAULT_SERVER.into()
    });
    c
}

pub fn save(dir: &Path, c: &Config) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(file(dir), serde_json::to_string_pretty(c)? + "\n")
}
