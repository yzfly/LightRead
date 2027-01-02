//! One window per book (desktop), so several books can be open at the same time.
//!
//! The main window holds the library and the background work (sync, updates, files the system hands over), so it has to
//! outlive the book windows: closing it while books are open only hides it, and closing the last book then ends the app.
//! A book has at most one window of its own; its label is `book-<book id>`.
#![cfg_attr(not(desktop), allow(dead_code))]

pub const PREFIX: &str = "book-";

/// Labels only allow a few characters. Book ids are UUIDs; anything else is refused.
fn label_of(id: &str) -> Option<String> {
    let ok = !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then(|| format!("{PREFIX}{id}"))
}

/// Only reading pages open in a window of their own
fn is_reader_route(route: &str, id: &str) -> bool {
    ["/read/", "/read-paper/", "/read-djvu/"]
        .iter()
        .any(|base| route.strip_prefix(base) == Some(id))
}

/// Top-left corner for a new window: a step away from the window it was opened from, kept inside the work area
/// (x, y, width, height)
fn cascade(
    from: (i32, i32),
    step: i32,
    size: (u32, u32),
    work: (i32, i32, u32, u32),
) -> (i32, i32) {
    let fit = |at: i32, len: u32, start: i32, room: u32| {
        (at + step).min(start + room as i32 - len as i32).max(start)
    };
    (
        fit(from.0, size.0, work.0, work.2),
        fit(from.1, size.1, work.1, work.3),
    )
}

#[cfg(desktop)]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{
        AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
        Window, WindowEvent,
    };

    /// The reader closed the main window while books were open
    static MAIN_CLOSED: AtomicBool = AtomicBool::new(false);

    fn has_books<R: Runtime>(app: &AppHandle<R>, except: &str) -> bool {
        app.webview_windows()
            .keys()
            .any(|label| label.starts_with(PREFIX) && label != except)
    }

    fn focus<R: Runtime>(window: &WebviewWindow<R>) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }

    pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
        MAIN_CLOSED.store(false, Ordering::SeqCst);
        if let Some(main) = app.get_webview_window("main") {
            focus(&main);
        }
    }

    pub fn main_closed() -> bool {
        MAIN_CLOSED.load(Ordering::SeqCst)
    }

    pub fn focus_book<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
        let window = label_of(id).and_then(|label| app.get_webview_window(&label));
        if let Some(window) = &window {
            focus(window);
        }
        window.is_some()
    }

    pub fn open<R: Runtime>(
        app: &AppHandle<R>,
        from: &WebviewWindow<R>,
        id: &str,
        route: &str,
        title: &str,
    ) -> Result<(), String> {
        if focus_book(app, id) {
            return Ok(());
        }
        let label = label_of(id)
            .filter(|_| is_reader_route(route, id))
            .ok_or("invalid book")?;
        // Same settings as the main window: size limits, transparency, and on Windows the browser arguments, which have to be
        // identical for every WebView2 that shares the data folder
        let mut config = app
            .config()
            .app
            .windows
            .first()
            .cloned()
            .ok_or("no window config")?;
        config.label = label;
        config.url = WebviewUrl::App(format!("index.html#{route}").into());
        config.title = title.chars().take(120).collect();
        config.visible = false;
        let window = WebviewWindowBuilder::from_config(app, &config)
            .and_then(|b| b.build())
            .map_err(|e| e.to_string())?;
        crate::window_chrome::setup(&window);
        if let (Ok(at), Ok(size), Ok(Some(monitor))) = (
            from.outer_position(),
            window.outer_size(),
            from.current_monitor(),
        ) {
            let area = monitor.work_area();
            let step = (32.0 * monitor.scale_factor()) as i32;
            let work = (
                area.position.x,
                area.position.y,
                area.size.width,
                area.size.height,
            );
            let (x, y) = cascade((at.x, at.y), step, (size.width, size.height), work);
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }
        focus(&window);
        Ok(())
    }

    pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
        let app = window.app_handle();
        match event {
            WindowEvent::CloseRequested { api, .. }
                if window.label() == "main" && has_books(app, "") =>
            {
                api.prevent_close();
                MAIN_CLOSED.store(true, Ordering::SeqCst);
                // The page saves its place and stops listening, as it would have on closing
                let _ = app.emit_to("main", "main-window-closed", ());
                // macOS leaves a black screen behind when a full-screen window is hidden: leave full screen first
                if cfg!(target_os = "macos") && window.is_fullscreen().unwrap_or(false) {
                    let _ = window.set_fullscreen(false);
                    let window = window.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1000));
                        if main_closed() {
                            let _ = window.hide();
                        }
                    });
                } else {
                    let _ = window.hide();
                }
            }
            WindowEvent::Destroyed if window.label().starts_with(PREFIX) => {
                crate::stealth::forget(app, window.label());
                if main_closed() && !has_books(app, window.label()) {
                    if let Some(main) = app.get_webview_window("main") {
                        let _ = main.destroy();
                    }
                }
            }
            _ => {}
        }
    }
}

#[cfg(target_os = "macos")]
pub use imp::main_closed;
#[cfg(desktop)]
pub use imp::{on_window_event, show_main};

/// Open a book in its own window, or bring that window to the front.
/// Async: on Windows, creating a window from a synchronous command deadlocks.
#[tauri::command]
pub async fn book_window_open<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    id: String,
    route: String,
    title: String,
) -> Result<(), String> {
    #[cfg(desktop)]
    return imp::open(&app, &window, &id, &route, &title);
    #[cfg(not(desktop))]
    {
        let _ = (app, window, id, route, title);
        Err("unsupported".into())
    }
}

/// Bring the book's own window to the front; false when it has none
#[tauri::command]
pub async fn book_window_focus<R: tauri::Runtime>(app: tauri::AppHandle<R>, id: String) -> bool {
    #[cfg(desktop)]
    return imp::focus_book(&app, &id);
    #[cfg(not(desktop))]
    {
        let _ = (app, id);
        false
    }
}

/// Called by a book window: show the library, and close the book window once its page has saved everything
#[tauri::command]
pub async fn book_window_leave<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    show_main: bool,
    close: bool,
) {
    #[cfg(desktop)]
    {
        if show_main {
            imp::show_main(&app);
        }
        if close && window.label().starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
    #[cfg(not(desktop))]
    let _ = (app, window, show_main, close);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_come_from_plain_ids_only() {
        assert_eq!(label_of("0b7e-4f").as_deref(), Some("book-0b7e-4f"));
        for id in ["", "a/b", "a b", "../x", "书"] {
            assert_eq!(label_of(id), None, "{id}");
        }
    }

    #[test]
    fn only_the_reading_page_of_that_book_opens() {
        assert!(
            is_reader_route("/read/a1", "a1")
                && is_reader_route("/read-paper/a1", "a1")
                && is_reader_route("/read-djvu/a1", "a1")
        );
        for route in [
            "/settings",
            "/read/a2",
            "/read/a1/x",
            "https://example.com/read/a1",
        ] {
            assert!(!is_reader_route(route, "a1"), "{route}");
        }
    }

    #[test]
    fn new_windows_step_away_and_stay_on_screen() {
        let work = (0, 25, 1440, 850);
        assert_eq!(cascade((100, 60), 32, (1180, 780), work), (132, 92));
        assert_eq!(cascade((250, 90), 32, (1180, 780), work), (260, 95));
        assert_eq!(cascade((0, 0), 32, (1600, 900), work), (0, 25));
    }
}
