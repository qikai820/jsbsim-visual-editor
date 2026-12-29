#![allow(dead_code)]
#[path = "../src/sim_client/instance.rs"] mod sim_client;
#[path = "../src/sim_backend.rs"] mod sim_backend;
#[path = "../src/dialog_language.rs"] mod dialog_language;
#[cfg(target_os = "linux")]
#[path = "../src/file_dialog.rs"] mod file_dialog;
async fn run_blocking<T, F>(operation: F) -> Result<T, String>
where T: Send + 'static, F: FnOnce() -> Result<T, String> + Send + 'static {
    tauri::async_runtime::spawn_blocking(operation).await.map_err(|e| e.to_string())?
}
#[path = "../src/local_sim.rs"] mod local_sim;

#[path = "../src/builtin_sim.rs"] mod builtin_sim;
#[path = "../src/px4_sitl.rs"] mod px4_sitl;
