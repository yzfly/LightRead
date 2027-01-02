use super::{install, remove, status, Status, CHARSET, DETECTOR, RECOGNIZER, WEIGHTS};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{codecs::png::PngDecoder, DynamicImage, Limits};
use ocr_rs::{DetOptions, OcrEngine, OcrEngineConfig};
use serde::Serialize;
use std::{
    io::Cursor,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::sync::Mutex;

struct Session {
    engine: OcrEngine,
    threads: rayon::ThreadPool,
}

// 一次只保留一个模型实例。下载、识别、移除共用同一把锁，取消下载独立于它。
static SESSION: Mutex<Option<Session>> = Mutex::const_new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|p| p.join("pdf-ocr"))
        .map_err(|_| "OCR_STORAGE".into())
}

#[tauri::command]
pub async fn pdf_ocr_status(app: AppHandle) -> Result<Status, String> {
    let dir = root(&app)?;
    tokio::task::spawn_blocking(move || status(&dir, WEIGHTS))
        .await
        .map_err(|_| "OCR_STORAGE".into())
}

#[tauri::command]
pub async fn pdf_ocr_install(
    app: AppHandle,
    proxy: Option<String>,
    progress: Channel<u64>,
) -> Result<(), String> {
    let mut guard = SESSION.try_lock().map_err(|_| "OCR_BUSY")?;
    CANCEL.store(false, Ordering::SeqCst);
    *guard = None;
    install(
        &root(&app)?,
        WEIGHTS,
        super::SOURCES,
        proxy.as_deref(),
        &CANCEL,
        |n| {
            let _ = progress.send(n);
        },
    )
    .await
}

#[tauri::command]
pub fn pdf_ocr_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn pdf_ocr_remove(app: AppHandle) -> Result<(), String> {
    let mut guard = SESSION.try_lock().map_err(|_| "OCR_BUSY")?;
    *guard = None;
    remove(&root(&app)?)
}

#[tauri::command]
pub async fn pdf_ocr_release() {
    *SESSION.lock().await = None;
}

#[derive(Serialize)]
pub struct Line {
    text: String,
    score: f32,
    r#box: [i32; 4],
}

impl Session {
    fn open(dir: &Path) -> Result<Self, String> {
        let det = DetOptions::new()
            .with_max_side_len(960)
            .with_box_threshold(0.6)
            .with_box_border(0);
        let count = std::thread::available_parallelism().map_or(2, |n| n.get().min(4));
        let engine = OcrEngine::from_bytes(
            &DETECTOR.load(dir).ok_or("OCR_MODEL")?,
            &RECOGNIZER.load(dir).ok_or("OCR_MODEL")?,
            &CHARSET.load(dir).ok_or("OCR_MODEL")?,
            Some(
                OcrEngineConfig::new()
                    .with_threads(count as i32)
                    .with_det_options(det),
            ),
        )
        .map_err(|_| "OCR_MODEL")?;
        let threads = rayon::ThreadPoolBuilder::new()
            .num_threads(count)
            .build()
            .map_err(|_| "OCR_THREADS")?;
        Ok(Self { engine, threads })
    }

    fn read(&self, image: &DynamicImage) -> Result<Vec<Line>, String> {
        let lines = self
            .threads
            .install(|| self.engine.recognize(image))
            .map_err(|_| "OCR_INFERENCE")?;
        Ok(lines
            .into_iter()
            .map(|line| {
                let r = line.bbox.rect;
                Line {
                    text: line.text,
                    score: line.confidence,
                    r#box: [r.left(), r.top(), r.right() + 1, r.bottom() + 1],
                }
            })
            .collect())
    }
}

#[tauri::command]
pub async fn pdf_ocr_recognize(app: AppHandle, png_base64: String) -> Result<Vec<Line>, String> {
    const MAX_BYTES: usize = 8 * 1024 * 1024;
    if png_base64.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("OCR_IMAGE".into());
    }
    let dir = root(&app)?;
    let mut guard = SESSION.lock().await;
    tokio::task::spawn_blocking(move || {
        let bytes = STANDARD.decode(png_base64).map_err(|_| "OCR_IMAGE")?;
        let mut limits = Limits::default();
        limits.max_image_width = Some(1600);
        limits.max_image_height = Some(1600);
        limits.max_alloc = Some(32 * 1024 * 1024);
        let decoder =
            PngDecoder::with_limits(Cursor::new(bytes), limits).map_err(|_| "OCR_IMAGE")?;
        let page = DynamicImage::from_decoder(decoder).map_err(|_| "OCR_IMAGE")?;
        let session = match guard.as_ref() {
            Some(session) => session,
            None => guard.insert(Session::open(&dir)?),
        };
        session.read(&page)
    })
    .await
    .map_err(|_| "OCR_INFERENCE")?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真实模型识别一组页面 PNG, 结果写成同名 .json, 供 scripts/test-pdf-ocr-web.mjs 与网页版对照。
    /// LIGHTREAD_OCR_MODELS=<识别包目录> LIGHTREAD_OCR_PAGES=<PNG 目录> cargo test pdf_ocr -- --ignored
    #[test]
    #[ignore = "需要已下载的识别包和页面图片"]
    fn real_model_reads_pages() {
        let session =
            Session::open(Path::new(&std::env::var("LIGHTREAD_OCR_MODELS").unwrap())).unwrap();
        let mut total = 0;
        for entry in std::fs::read_dir(std::env::var("LIGHTREAD_OCR_PAGES").unwrap()).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|ext| ext != "png") {
                continue;
            }
            let page = image::open(&path).unwrap();
            let started = std::time::Instant::now();
            let lines = session.read(&page).unwrap();
            println!(
                "{}: {} 行, {:?}",
                path.display(),
                lines.len(),
                started.elapsed()
            );
            std::fs::write(
                path.with_extension("json"),
                serde_json::to_vec(&lines).unwrap(),
            )
            .unwrap();
            total += lines.len();
        }
        assert!(total > 0);
    }
}
