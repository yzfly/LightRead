//! 扫描 PDF 的本机识别包。只有校验通过的模型文件才会交给推理引擎。
pub(crate) mod native;

use crate::model_download::{download_file, download_routes, normalize_proxy, DOWNLOAD_CANCELLED};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

const VERSION: &str = "ppocr-v6-small-1";
const SOURCES: &[&str] = &[
    "https://cdn.jsdelivr.net/gh/zibo-chen/ocr-rs@664a945953e46186b37203fa4902a20d60a32809/models",
    "https://raw.githubusercontent.com/zibo-chen/ocr-rs/664a945953e46186b37203fa4902a20d60a32809/models",
];

struct Weight {
    name: &'static str,
    size: u64,
    sha256: &'static str,
}

const DETECTOR: Weight = Weight {
    name: "PP-OCRv6_small_det.mnn",
    size: 4_965_224,
    sha256: "2c6277abbbddb4c77a790f4650cdd7f8ab33512db38fac372ed5471538070619",
};
const RECOGNIZER: Weight = Weight {
    name: "PP-OCRv6_small_rec.mnn",
    size: 10_646_760,
    sha256: "ed59cc294fe2d564bd64f929b5356b70abd0977f99e7e60e3b08cfeef4ef72be",
};
const CHARSET: Weight = Weight {
    name: "ppocr_keys_v6_small.txt",
    size: 74_947,
    sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
};
const WEIGHTS: &[Weight] = &[DETECTOR, RECOGNIZER, CHARSET];

impl Weight {
    fn partial(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.part", self.name))
    }

    fn load(&self, dir: &Path) -> Option<Vec<u8>> {
        let path = dir.join(self.name);
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.len() != self.size {
            return None;
        }
        let data = fs::read(path).ok()?;
        (format!("{:x}", Sha256::digest(&data)) == self.sha256).then_some(data)
    }
}

#[derive(Serialize)]
pub struct Status {
    version: &'static str,
    bytes: u64,
    installed: bool,
    downloaded: u64,
}

fn status(dir: &Path, weights: &[Weight]) -> Status {
    let mut installed = true;
    let mut downloaded = 0;
    for weight in weights {
        if weight.load(dir).is_some() {
            downloaded += weight.size;
        } else {
            installed = false;
            if let Ok(stat) = fs::metadata(weight.partial(dir)) {
                downloaded += stat.len().min(weight.size);
            }
        }
    }
    Status {
        version: VERSION,
        bytes: weights.iter().map(|w| w.size).sum(),
        installed,
        downloaded,
    }
}

async fn install(
    dir: &Path,
    weights: &[Weight],
    sources: &[&str],
    proxy: Option<&str>,
    cancel: &AtomicBool,
    progress: impl Fn(u64) + Send + Sync,
) -> Result<(), String> {
    let routes = download_routes(proxy.and_then(normalize_proxy));
    fs::create_dir_all(dir).map_err(|_| "OCR_STORAGE")?;
    let mut completed = 0;
    for weight in weights {
        if cancel.load(Ordering::SeqCst) {
            return Err(DOWNLOAD_CANCELLED.into());
        }
        let path = weight.partial(dir);
        let mut ready = weight.load(dir).is_some();
        if !ready {
            'download: for route in &routes {
                for base in sources {
                    let url = format!("{base}/{}", weight.name);
                    let emit = |bytes, _, _: &str| progress(completed + bytes);
                    let result = download_file(
                        &path,
                        &url,
                        weight.size,
                        weight.sha256,
                        route,
                        &emit,
                        cancel,
                    )
                    .await;
                    if cancel.load(Ordering::SeqCst) {
                        return Err(DOWNLOAD_CANCELLED.into());
                    }
                    if result.is_ok() {
                        fs::rename(&path, dir.join(weight.name)).map_err(|_| "OCR_STORAGE")?;
                        ready = true;
                        break 'download;
                    }
                }
            }
        }
        if !ready {
            return Err("OCR_DOWNLOAD".into());
        }
        completed += weight.size;
        progress(completed);
    }
    Ok(())
}

fn remove(dir: &Path) -> Result<(), String> {
    match fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("OCR_STORAGE".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::Mutex,
    };

    const TEST: Weight = Weight {
        name: "fixture",
        size: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };

    #[test]
    fn pack_is_pinned_and_does_not_install_itself() {
        let dir = std::env::temp_dir().join(format!("lr-scan-{}", uuid::Uuid::new_v4()));
        let pack = status(&dir, WEIGHTS);
        assert!(!pack.installed);
        assert_eq!(pack.downloaded, 0);
        assert!(pack.bytes > 0);
        assert!(WEIGHTS
            .iter()
            .all(|f| f.sha256.len() == 64 && f.sha256.chars().all(|c| c.is_ascii_hexdigit())));
        assert!(SOURCES.iter().all(|url| url.starts_with("https://")));
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn cancelled_install_resumes_replaces_corruption_and_can_be_removed() {
        let dir = std::env::temp_dir().join(format!("lr-scan-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(TEST.name), b"bad").unwrap();
        fs::write(TEST.partial(&dir), b"ab").unwrap();
        let pack = status(&dir, &[TEST]);
        assert!(!pack.installed);
        assert_eq!(pack.downloaded, 2);
        let cancel = AtomicBool::new(true);
        assert_eq!(
            install(&dir, &[TEST], &[], None, &cancel, |_| {})
                .await
                .unwrap_err(),
            DOWNLOAD_CANCELLED
        );
        cancel.store(false, Ordering::SeqCst);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut req = [0; 2048];
            let n = socket.read(&mut req).unwrap();
            assert!(String::from_utf8_lossy(&req[..n])
                .to_ascii_lowercase()
                .contains("range: bytes=2-"));
            socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-2/3\r\nContent-Length: 1\r\n\r\nc").unwrap();
        });
        let progress = Mutex::new(vec![]);
        install(&dir, &[TEST], &[&url], None, &cancel, |n| {
            progress.lock().unwrap().push(n)
        })
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(progress.into_inner().unwrap().last(), Some(&3));
        assert!(status(&dir, &[TEST]).installed);
        assert!(!TEST.partial(&dir).exists());
        install(&dir, &[TEST], &[], None, &cancel, |_| {})
            .await
            .unwrap();
        remove(&dir).unwrap();
        remove(&dir).unwrap();
        assert!(!dir.exists());
    }
}
