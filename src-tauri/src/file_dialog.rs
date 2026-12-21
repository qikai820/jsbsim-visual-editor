use gtk::prelude::*;
use std::ffi::OsString;
use std::io::{self, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use tauri::Manager;
use webkit2gtk::{FileChooserRequestExt, WebViewExt};

fn history_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|directory| directory.join("file-dialog-directory"))
}

fn last_directory(history: &Path) -> Option<PathBuf> {
    let folder = PathBuf::from(OsString::from_vec(std::fs::read(history).ok()?));
    (folder.is_absolute() && folder.is_dir()).then_some(folder)
}

fn remember_directory(history: &Path, folder: &Path) -> io::Result<()> {
    let config = history
        .parent()
        .expect("history is inside the app config directory");
    std::fs::create_dir_all(config)?;
    let mut temp = tempfile::NamedTempFile::new_in(config)?;
    temp.write_all(folder.as_os_str().as_bytes())?;
    temp.persist(history)?;
    Ok(())
}

async fn run(dialog: gtk::FileChooserNative, history: Option<&Path>) -> Vec<PathBuf> {
    if let Some(folder) = history.and_then(last_directory) {
        dialog.set_current_folder(folder);
    }
    let selected = if dialog.run_future().await == gtk::ResponseType::Accept {
        dialog.filenames()
    } else {
        Vec::new()
    };
    let directory = selected.first().and_then(|path| {
        if dialog.action() == gtk::FileChooserAction::SelectFolder {
            Some(path.as_path())
        } else {
            path.parent()
        }
    });
    dialog.destroy();
    if let (Some(history), Some(directory)) = (history, directory) {
        if let Err(error) = remember_directory(history, directory) {
            eprintln!("Could not remember the file chooser directory: {error}");
        }
    }
    selected
}

pub(crate) async fn choose_paths(
    window: &tauri::WebviewWindow,
    dialog: gtk::FileChooserNative,
) -> Vec<PathBuf> {
    run(dialog, history_path(window.app_handle()).as_deref()).await
}

pub(crate) async fn choose_path(
    window: &tauri::WebviewWindow,
    dialog: gtk::FileChooserNative,
) -> Option<PathBuf> {
    choose_paths(window, dialog).await.into_iter().next()
}

pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("remember-file-dialog-directory")
        .on_webview_ready(|webview| {
            let history = history_path(webview.app_handle());
            // HTML file inputs use WebKit's chooser. Keep handing WebKit the
            // selected files so the existing input events and File objects work.
            if let Err(error) = webview.with_webview(move |platform| {
                platform
                    .inner()
                    .connect_run_file_chooser(move |view, request| {
                        let parent = view.toplevel().and_downcast::<gtk::Window>();
                        let multiple = request.selects_multiple();
                        let title = gtk::glib::dgettext(
                            Some("WebKitGTK-4.1"),
                            if multiple {
                                "Select Files"
                            } else {
                                "Select File"
                            },
                        );
                        let dialog = gtk::FileChooserNative::new(
                            Some(title.as_str()),
                            parent.as_ref(),
                            gtk::FileChooserAction::Open,
                            None,
                            None,
                        );
                        dialog.set_modal(true);
                        dialog.set_select_multiple(multiple);
                        if let Some(filter) = request.mime_types_filter() {
                            dialog.set_filter(&filter);
                        }
                        if let Some(folder) = request
                            .selected_files()
                            .first()
                            .and_then(|path| Path::new(path.as_str()).parent())
                            .filter(|path| path.is_dir())
                        {
                            dialog.set_current_folder(folder);
                        }

                        let request = request.clone();
                        let history = history.clone();
                        gtk::glib::MainContext::default().spawn_local(async move {
                            let selected = run(dialog, history.as_deref()).await;
                            if let Some(paths) = selected
                                .iter()
                                .map(|path| path.to_str())
                                .collect::<Option<Vec<_>>>()
                                .filter(|paths| !paths.is_empty())
                            {
                                request.select_files(&paths);
                            } else {
                                request.cancel();
                            }
                        });
                        true
                    });
            }) {
                eprintln!("Could not attach the WebKit file chooser: {error}");
            }
        })
        .build()
}
