#[cfg(not(feature = "mas"))]
mod agent;
#[cfg(not(feature = "mas"))]
mod app_update;
#[cfg(not(feature = "mas"))]
mod babeldoc;
#[cfg(not(feature = "mas"))]
mod background_process;
mod backup_zip;
mod book_stats;
mod book_windows;
mod calibre;
mod cloud_tts;
mod comic;
#[cfg(not(feature = "mas"))]
mod edge_tts;
mod epub_meta;
mod folder_scan;
mod fonts;
mod http_upload;
mod ios_shell;
mod openai_tts;
mod sapi_tts;
mod stealth;
mod window_chrome;
// 不在 Windows 编译: mock 运行时会链接菜单代码, 它导入 Common Controls v6 的函数, 而测试 exe 没有应用清单,
// 加载时绑定到系统的 comctl32 v5, 整个测试程序以 STATUS_ENTRYPOINT_NOT_FOUND 启动失败 (v2.2.0 CI 实测)。
// 契约只校验 IPC 参数映射, 与平台无关, Linux / macOS 覆盖即可。
mod diagnostics;
#[cfg(all(test, not(windows)))]
mod ipc_contract_tests;
mod legacy_kokoro;
mod library_files;
mod library_import;
mod local_llm;
mod media_controls;
mod model_download;
mod pdf_ocr;
mod plain_text;
mod sys_info;
mod translations;
mod txt_epub;

use std::{collections::HashSet, path::Path, sync::Mutex};
use tauri::{Emitter, Manager};

#[derive(Default)]
struct OpenFilesData {
    pending: Vec<String>,
    allowed: HashSet<String>,
}

#[derive(Default)]
struct OpenFilesState(Mutex<OpenFilesData>);

/// Files handed over by the system or the command line. Any existing file counts; `read_open_file` checks the
/// content and answers the reader. An extension list here silently dropped source code and logs.
fn existing_files(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .filter(|arg| Path::new(arg).is_file())
        .collect()
}

/// Files named on a command line. The first argument is the program itself, for a second launch as well:
/// without skipping it, starting LightRead again would try to open its own executable.
fn files_on_command_line(args: impl IntoIterator<Item = String>) -> Vec<String> {
    existing_files(args.into_iter().skip(1))
}

fn queue_open_files(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<OpenFilesState>();
    let mut data = state.0.lock().unwrap();
    for path in paths {
        data.allowed.insert(path.clone());
        if !data.pending.contains(&path) {
            data.pending.push(path);
        }
    }
    drop(data);
    let _ = app.emit("open-files", ());
    #[cfg(desktop)]
    book_windows::show_main(app);
}

#[tauri::command]
fn take_open_files(state: tauri::State<'_, OpenFilesState>) -> Vec<String> {
    std::mem::take(&mut state.0.lock().unwrap().pending)
}

#[tauri::command]
fn read_open_file(
    state: tauri::State<'_, OpenFilesState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let file = Path::new(&path);
    // Android「用轻阅打开」: 系统给的是 content:// 地址 (tao 交来的 Opened 事件里转不成文件路径),
    // MainActivity.kt 先把内容拷进 cache/open-inbox/, 网页经 LightReadOpen.take() 拿到路径再来读。
    // 扩展名由导入流程判断 (认不出的纯文本也能收), 这里只认收件箱位置。
    let android_inbox = is_android_inbox_copy(file);
    if !android_inbox && !state.0.lock().unwrap().allowed.contains(&path) {
        return Err("未获授权的文件".into());
    }
    if !file.is_file() {
        return Err("文件不存在或不是普通文件".into());
    }
    if !plain_text::is_readable_file(file).map_err(|error| format!("读取文件失败: {error}"))?
    {
        if is_ios_inbox_copy(file) || android_inbox {
            let _ = std::fs::remove_file(file);
        }
        // externalOpen.ts turns this into a message in the reader's language
        return Err("unsupported-file".into());
    }
    let bytes = std::fs::read(file).map_err(|error| format!("读取文件失败: {error}"))?;
    // iOS「用轻阅打开」交来的是系统拷进 Documents/Inbox 的副本, Android 是自己拷进 open-inbox 的副本:
    // 读完即删, 否则每打开一次多占一份空间
    if is_ios_inbox_copy(file) || android_inbox {
        state.0.lock().unwrap().allowed.remove(&path);
        let _ = std::fs::remove_file(file);
    }
    Ok(tauri::ipc::Response::new(bytes))
}

fn is_ios_inbox_copy(path: &Path) -> bool {
    cfg!(target_os = "ios") && is_inbox_path(path)
}

fn is_android_inbox_copy(path: &Path) -> bool {
    cfg!(target_os = "android") && is_android_inbox_path(path)
}

/// 应用缓存目录下 open-inbox/ 的直接子文件 (…/cache/open-inbox/<名字>), 路径里不许有 `..`
fn is_android_inbox_path(path: &Path) -> bool {
    use std::path::Component;
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return false;
    }
    let mut parents = path.parent().into_iter().flat_map(Path::ancestors);
    parents.next().and_then(Path::file_name) == Some("open-inbox".as_ref())
        && parents.next().and_then(Path::file_name) == Some("cache".as_ref())
}

fn is_inbox_path(path: &Path) -> bool {
    let mut parents = path.parent().into_iter().flat_map(Path::ancestors);
    parents.next().and_then(Path::file_name) == Some("Inbox".as_ref())
        && parents.next().and_then(Path::file_name) == Some("Documents".as_ref())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn any_existing_file_can_be_opened_but_not_folders_or_flags() {
        let dir = std::env::temp_dir().join(format!("lightread-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Books, text and source code, then names whose extension says nothing
        let exts = [
            "epub", "epup", "mobi", "azw", "azw3", "fb2", "fbz", "fb2.zip", "cbz", "cbr", "djvu",
            "djv", "pdf", "txt", "html", "htm", "xhtml", "md", "markdown", "py", "json", "log",
            "xyz",
        ];
        let names = exts.iter().map(|ext| format!("book.{ext}"));
        let files: Vec<String> = names
            .chain(["Dockerfile".to_string(), ".gitignore".to_string()])
            .map(|name| {
                let path = dir.join(name);
                std::fs::write(&path, b"text").unwrap();
                path.to_string_lossy().into_owned()
            })
            .collect();
        let mut args = files.clone();
        args.push(dir.to_string_lossy().into_owned());
        args.push(dir.join("missing.txt").to_string_lossy().into_owned());
        args.push("--flag".into());
        let found = super::existing_files(args);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found, files);
    }

    #[test]
    fn a_second_launch_does_not_open_the_program_itself() {
        let program = std::env::current_exe().unwrap();
        let program = program.to_string_lossy().into_owned();
        let book = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml").to_string();
        assert!(super::files_on_command_line([program.clone()]).is_empty());
        assert_eq!(
            super::files_on_command_line([program, book.clone()]),
            [book]
        );
    }

    #[test]
    fn only_direct_children_of_documents_inbox_count_as_inbox_copies() {
        use super::is_inbox_path;
        assert!(is_inbox_path(Path::new(
            "/var/mobile/Containers/Data/Application/X/Documents/Inbox/book.epub"
        )));
        assert!(!is_inbox_path(Path::new(
            "/var/mobile/Containers/Data/Application/X/Documents/book.epub"
        )));
        assert!(!is_inbox_path(Path::new("/Users/me/Inbox/book.epub")));
        assert!(!is_inbox_path(Path::new(
            "/x/Documents/Inbox/sub/book.epub"
        )));
    }

    // 样例是 Android 路径; Windows 不把没有盘符的「/data/…」当绝对路径
    #[cfg(unix)]
    #[test]
    fn android_open_inbox_only_accepts_direct_children_without_parent_dirs() {
        use super::is_android_inbox_path;
        assert!(is_android_inbox_path(Path::new(
            "/data/user/0/com.yzfly.lightread.debug/cache/open-inbox/1-book.azw3"
        )));
        assert!(is_android_inbox_path(Path::new(
            "/data/user/0/com.yzfly.lightread.debug/cache/open-inbox/笔记"
        )));
        assert!(!is_android_inbox_path(Path::new(
            "/data/user/0/com.yzfly.lightread.debug/cache/book.epub"
        )));
        assert!(!is_android_inbox_path(Path::new(
            "/data/user/0/x/cache/open-inbox/sub/book.epub"
        )));
        assert!(!is_android_inbox_path(Path::new(
            "/data/user/0/x/cache/open-inbox/../../files/library.db"
        )));
        assert!(!is_android_inbox_path(Path::new(
            "/sdcard/open-inbox/book.epub"
        )));
        assert!(!is_android_inbox_path(Path::new(
            "cache/open-inbox/book.epub"
        )));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Windows/Linux 会把关联文件作为新进程参数传入；把它转交给已经运行的主实例。
    #[cfg(desktop)]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // 再次启动轻阅: 把窗口找回来 (包括被摸鱼模式老板键藏起的窗口), 再处理要打开的文件
            stealth::reveal(app);
            queue_open_files(app, files_on_command_line(args));
        }))
        // 摸鱼模式的老板键 (stealth.rs)
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(desktop)]
    let builder = builder.on_window_event(book_windows::on_window_event);
    #[cfg(not(desktop))]
    let builder = tauri::Builder::default();

    // Mac App Store 版 (mas 特性) 不带调用本机程序的论文 Agent 与 BabelDOC: 沙盒里跑不起来, 审核也不接受
    #[cfg(not(feature = "mas"))]
    let builder = builder
        .manage(agent::ContextState::default())
        .manage(agent::AgentSupervisor::default())
        .manage(babeldoc::BabeldocState::default());

    let app = builder
        .manage(OpenFilesState::default())
        .manage(stealth::StealthState::default())
        .manage(translations::TranslationsDb::default())
        .invoke_handler(tauri::generate_handler![
            diagnostics::diagnostics_append,
            ios_shell::ios_shell,
            diagnostics::diagnostics_read_logs,
            diagnostics::diagnostics_system_info,
            take_open_files,
            read_open_file,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_snapshot_begin,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_snapshot_append_text,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_snapshot_finalize,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_snapshot_abort,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_cleanup_paper,
            #[cfg(not(feature = "mas"))]
            agent::context::agent_workspace_path,
            #[cfg(not(feature = "mas"))]
            agent::supervisor::agent_active_turn,
            #[cfg(not(feature = "mas"))]
            agent::supervisor::agent_replay_events,
            #[cfg(not(feature = "mas"))]
            agent::supervisor::agent_stop_turn,
            #[cfg(not(feature = "mas"))]
            agent::supervisor::agent_respond_interaction,
            #[cfg(not(feature = "mas"))]
            agent::engines::agent_engine_status,
            #[cfg(not(feature = "mas"))]
            agent::engines::agent_start_turn,
            #[cfg(not(feature = "mas"))]
            agent::engines::agent_reset_session,
            #[cfg(not(feature = "mas"))]
            agent::worksheet::agent_worksheet_load,
            #[cfg(not(feature = "mas"))]
            agent::worksheet::agent_worksheet_save_draft,
            #[cfg(not(feature = "mas"))]
            agent::worksheet::agent_worksheet_commit_human,
            cloud_tts::cloud_tts_synthesize,
            #[cfg(not(feature = "mas"))]
            edge_tts::edge_tts_synthesize,
            sapi_tts::sapi_tts_voices,
            sapi_tts::sapi_tts_synthesize,
            media_controls::media_controls_update,
            stealth::stealth_enter,
            window_chrome::window_chrome,
            book_windows::book_window_open,
            book_windows::book_window_focus,
            book_windows::book_window_leave,
            stealth::stealth_exit,
            fonts::list_system_fonts,
            folder_scan::folder_scan,
            http_upload::http_upload,
            http_upload::http_upload_file,
            library_import::library_import_scan,
            library_import::library_import_copy,
            library_files::library_file_sha256,
            library_files::library_file_download,
            library_files::library_file_rename,
            library_files::library_file_remove,
            library_files::library_file_size,
            library_files::library_file_remove_derived,
            library_files::library_file_write_chunk,
            library_files::library_restore_access,
            library_files::library_migrate,
            backup_zip::library_files_describe,
            backup_zip::backup_write_zip,
            backup_zip::backup_open,
            backup_zip::backup_verify,
            backup_zip::backup_extract,
            backup_zip::backup_read_entry,
            #[cfg(not(feature = "mas"))]
            app_update::update_download,
            #[cfg(not(feature = "mas"))]
            app_update::update_finish,
            calibre::calibre_list_books,
            comic::comic_cbr_cache,
            txt_epub::txt_epub_cache,
            epub_meta::epub_metadata,
            book_stats::book_text_stats,
            epub_meta::epub_read_entry,
            epub_meta::epub_read_range,
            calibre::calibre_read_file,
            local_llm::local_llm_status,
            local_llm::local_llm_download,
            local_llm::local_llm_cancel_download,
            local_llm::local_llm_remove,
            local_llm::local_llm_clear_crash,
            local_llm::local_llm_speech_cache,
            local_llm::local_llm_generate,
            local_llm::local_llm_speak,
            local_llm::local_llm_cancel,
            local_llm::local_llm_unload,
            pdf_ocr::native::pdf_ocr_status,
            pdf_ocr::native::pdf_ocr_install,
            pdf_ocr::native::pdf_ocr_cancel,
            pdf_ocr::native::pdf_ocr_remove,
            pdf_ocr::native::pdf_ocr_recognize,
            pdf_ocr::native::pdf_ocr_release,
            #[cfg(not(feature = "mas"))]
            babeldoc::babeldoc_status,
            #[cfg(not(feature = "mas"))]
            babeldoc::babeldoc_translate,
            #[cfg(not(feature = "mas"))]
            babeldoc::babeldoc_cancel,
            #[cfg(not(feature = "mas"))]
            babeldoc::babeldoc_read_output,
            translations::translations_get,
            translations::translations_put,
            translations::translations_stats,
            translations::translations_delete,
            translations::translations_total,
            translations::translations_clear
        ])
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    // iOS 原生壳 (plugins/ios-shell): 状态栏 / 沉浸 / 分享 / 存相册
    #[cfg(target_os = "ios")]
    let app = app.plugin(tauri_plugin_lightread_shell::init());
    let app = app
        .setup(|app| {
            // 老版本 (≤0.2.2) 的 PWA Service Worker 把旧界面缓存在 WebView2 数据目录;
            // WebView2 不把 SW 脚本更新请求交给 tauri.localhost 协议拦截器 (走真实网络
            // 必然失败), 前端侧的自毁 SW 永远送不到 — 只能在 webview 启动前从 Rust 侧
            // 直接删除 Service Worker 存储 (含 CacheStorage 里的旧界面缓存)。
            // 设置 (Local Storage)、书籍与进度 (SQLite/文件) 在其他目录, 不受影响。
            #[cfg(target_os = "windows")]
            {
                use tauri::Manager as _;
                if let Ok(dir) = app.path().app_local_data_dir() {
                    let sw_dir = dir.join("EBWebView").join("Default").join("Service Worker");
                    if sw_dir.exists() {
                        let _ = std::fs::remove_dir_all(&sw_dir);
                    }
                }
            }
            diagnostics::install(app.handle())?;
            // 以前下载的 Kokoro 离线语音包用不上了: 后台删掉, 不拖慢启动
            if let Ok(data) = app.path().app_data_dir() {
                std::thread::spawn(move || match legacy_kokoro::remove_legacy_pack(&data) {
                    Ok(0) => {}
                    Ok(n) => {
                        log::info!(target: "app", "removed legacy kokoro voice pack ({n} entries)")
                    }
                    Err(e) => {
                        log::warn!(target: "app", "legacy kokoro voice pack not removed: {e}")
                    }
                });
            }
            // Windows: 无系统标题栏 + 圆角 (与 macOS 对齐), 超出工作区的窗口缩进来
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                window_chrome::setup(&window);
            }
            // Windows/Linux 冷启动时，关联文件路径直接出现在进程参数中。
            queue_open_files(app.handle(), files_on_command_line(std::env::args()));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        #[cfg(not(feature = "mas"))]
        if matches!(
            &event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) {
            app_handle.state::<agent::AgentSupervisor>().stop_all();
        }
        // 正常退出时正在朗读不算闪退
        if let tauri::RunEvent::ExitRequested { code, .. } = &event {
            log::info!(target: "app", "exit requested code={code:?}");
        }
        if matches!(&event, tauri::RunEvent::Exit) {
            log::info!(target: "app", "exit");
            local_llm::shutdown(app_handle);
            // Windows: tao 0.35 的事件循环销毁后若还收到窗口消息 (退出途中 / 关机注销时的 WM_ENDSESSION),
            // 会 panic「cannot move state from Destroyed」(tauri-apps/tao#1310; 2026-11-15 用户诊断日志)。
            // 清理做完就直接结束进程, 不再回到已销毁的事件循环。应用不使用 restart, 不影响重启流程。
            #[cfg(windows)]
            {
                app_handle.cleanup_before_exit();
                log::logger().flush();
                std::process::exit(0);
            }
        }
        // Clicking the Dock icon brings back a main window that was closed while books stayed open
        #[cfg(target_os = "macos")]
        if matches!(&event, tauri::RunEvent::Reopen { .. }) && book_windows::main_closed() {
            book_windows::show_main(app_handle);
        }
        // macOS/移动端通过系统 Opened 事件交付关联文件；冷启动事件同样先进入队列。
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
        if let tauri::RunEvent::Opened { urls } = event {
            let paths = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .map(|path| path.to_string_lossy().into_owned());
            queue_open_files(app_handle, existing_files(paths));
        }
    });
}
