//! 离线朗读的提前缓存 (2026-12-12 用户要求「像看在线视频那样」, 可提前缓存到 1 小时)。
//!
//! 每一块合成好的音频 (已按语速变速的 WAV) 存成缓存目录里的一个文件, 文件名是
//! 「模型 | 音色 | 语言 | 语速 | 文字」的 SHA-256。听书时离播放点远的块只合成进文件、不经 IPC 传回
//! (`keep = false`, 网页层只记时长, 1 小时的音频放在内存里要七百多 MB); 播到附近再读文件, 不用排队等引擎。
//! 同一段文字用同样的设置再听一遍也直接读文件。目录超过 [`MAX_BYTES`] 时删最早用过的文件。

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// 缓存目录的上限: 1 小时的 24 kHz 单声道 16 位音频约 170 MB, 最长可设 3 小时 (约 510 MB), 留出余量给重听与换设置
pub(crate) const MAX_BYTES: u64 = 1 << 30;

/// 一块音频在缓存里的路径
pub(crate) fn entry(
    dir: &Path,
    model: &str,
    voice: &str,
    lang: &str,
    rate: f32,
    text: &str,
) -> PathBuf {
    let mut h = Sha256::new();
    for part in [model, voice, lang, &format!("{rate:.3}"), text] {
        h.update(part.as_bytes());
        h.update([0u8]);
    }
    let digest: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    dir.join(format!("{digest}.wav"))
}

/// 读缓存; 读到时更新修改时间 (淘汰按最近使用)
pub(crate) fn read(path: &Path) -> Option<Vec<u8>> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" {
        let _ = std::fs::remove_file(path);
        return None;
    }
    if let Ok(f) = std::fs::File::options().write(true).open(path) {
        let _ = f.set_modified(std::time::SystemTime::now());
    }
    Some(bytes)
}

/// 存储剩下不到这么多时不再写缓存 (缓存是锦上添花, 不能把手机存满)
pub(crate) const MIN_FREE: u64 = 512 << 20;

/// 写入 (先写临时文件再改名, 中途退出不留半个文件), 然后按上限淘汰; 存储快满时不写
pub(crate) fn write(dir: &Path, path: &Path, wav: &[u8]) {
    if crate::sys_info::free_disk(dir).is_some_and(|free| free < MIN_FREE + wav.len() as u64) {
        return;
    }
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let tmp = path.with_extension("part");
    if std::fs::write(&tmp, wav).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    trim(dir, MAX_BYTES);
}

/// 目录超过 max 字节时从最早用过的删起
pub(crate) fn trim(dir: &Path, max: u64) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = read
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            meta.is_file().then(|| {
                (
                    meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                    meta.len(),
                    e.path(),
                )
            })
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= max {
        return;
    }
    files.sort_by_key(|f| f.0);
    for (_, len, path) in files {
        if total <= max {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

/// 缓存占了多少字节 (只算缓存文件)
pub(crate) fn size(dir: &Path) -> u64 {
    let Ok(read) = std::fs::read_dir(dir) else {
        return 0;
    };
    read.flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

/// 清空缓存 (用户点「清除缓存」、删掉离线语音时)
pub(crate) fn clear(dir: &Path) {
    if let Ok(read) = std::fs::read_dir(dir) {
        for e in read.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// WAV 的播放时长 (毫秒), 只合成不传回时交给网页层记账
pub(crate) fn wav_ms(wav: &[u8]) -> u32 {
    if wav.len() < 44 {
        return 0;
    }
    let rate = u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]) as u64;
    let block = u16::from_le_bytes([wav[32], wav[33]]) as u64;
    if rate == 0 || block == 0 {
        return 0;
    }
    ((wav.len() as u64 - 44) * 1000 / (rate * block)) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(samples: usize) -> Vec<u8> {
        let mut v = b"RIFF".to_vec();
        v.resize(44, 0);
        v[24..28].copy_from_slice(&24000u32.to_le_bytes());
        v[32..34].copy_from_slice(&2u16.to_le_bytes());
        v.resize(44 + samples * 2, 0);
        v
    }

    #[test]
    fn same_settings_hit_and_any_change_misses() {
        let dir = std::env::temp_dir().join(format!("lr-speech-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p = entry(&dir, "m", "zh_female", "zh", 1.0, "正义是什么？");
        assert!(read(&p).is_none());
        write(&dir, &p, &wav(24000));
        assert_eq!(read(&p).unwrap().len(), 44 + 48000);
        assert_ne!(p, entry(&dir, "m", "zh_male", "zh", 1.0, "正义是什么？"));
        assert_ne!(p, entry(&dir, "m", "zh_female", "zh", 1.25, "正义是什么？"));
        assert_ne!(p, entry(&dir, "m", "zh_female", "zh", 1.0, "正义是什么"));
        // 坏文件当没有, 并删掉
        std::fs::write(&p, b"oops").unwrap();
        assert!(read(&p).is_none() && !p.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn over_the_limit_the_least_recently_used_go_first() {
        let dir = std::env::temp_dir().join(format!("lr-speech-trim-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        for (i, name) in ["a", "b", "c"].iter().enumerate() {
            let p = dir.join(format!("{name}.wav"));
            std::fs::write(&p, wav(1000)).unwrap();
            let f = std::fs::File::options().write(true).open(&p).unwrap();
            f.set_modified(old + std::time::Duration::from_secs(i as u64))
                .unwrap();
        }
        assert!(read(&dir.join("a.wav")).is_some()); // a 刚用过
        trim(&dir, 2 * (44 + 2000));
        assert!(
            dir.join("a.wav").exists() && !dir.join("b.wav").exists() && dir.join("c.wav").exists()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn size_and_clear() {
        let dir = std::env::temp_dir().join(format!("lr-speech-size-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(size(&dir), 0);
        write(&dir, &entry(&dir, "m", "v", "zh", 1.0, "一"), &wav(1000));
        write(&dir, &entry(&dir, "m", "v", "zh", 1.0, "二"), &wav(1000));
        assert_eq!(size(&dir), 2 * (44 + 2000));
        clear(&dir);
        assert_eq!(size(&dir), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn duration_comes_from_the_header() {
        assert_eq!(wav_ms(&wav(24000)), 1000);
        assert_eq!(wav_ms(&wav(12000)), 500);
        assert_eq!(wav_ms(b"RIFF"), 0);
    }
}
