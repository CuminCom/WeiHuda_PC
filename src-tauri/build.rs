fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "auth_status", "login", "verify", "logout", "resume_login", "clear_session",
        "enable_auto_relogin", "set_auto_relogin_retention", "disable_auto_relogin", "evaluation_page", "query", "query_snapshot_read", "query_snapshot_write", "clear_query_snapshots", "open_reference", "save_diagnostics",
        "enrollment_live_start", "enrollment_live_cancel",
        "check_for_update", "install_update",
        "plugin_catalog", "plugin_list_installed", "plugin_install", "plugin_uninstall",
        "plugin_set_enabled", "plugin_set_permission", "plugin_runtime_context", "plugin_capability", "plugin_preview_read_only", "plugin_evaluation_preview_mode",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to build Tauri application manifest");
}
