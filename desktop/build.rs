fn main() {
    // An app manifest, so no command of ours is reachable from any page without a capability (src/notify.rs).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["notify"]))).expect("tauri build")
}
