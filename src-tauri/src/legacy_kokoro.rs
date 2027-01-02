//! 离线语音 Kokoro (sherpa-onnx) 已从所有平台去掉 (2026-12-11 用户决定), 离线朗读只有本机语音 QwenTTS (local_llm)。
//! 这里只剩一件事: 升级后启动时清掉以前下载到数据目录的语音包。旧版本把语音包、下载中的安装包、
//! 解压临时目录和闪退标记都放在 `tts-models/` 下, 名字以 `kokoro` 开头。

use std::path::Path;

const MODELS_DIR: &str = "tts-models";

/// 删掉以前下载的 Kokoro 语音包 (约 350MB, 新版本用不上了), 返回删掉了几项。
/// 只动数据目录下 `tts-models` 里名字以 `kokoro` 开头的文件和目录; 没有就什么也不做, 可以重复调用。
pub fn remove_legacy_pack(app_data: &Path) -> std::io::Result<usize> {
    let dir = app_data.join(MODELS_DIR);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    let mut removed = 0;
    for entry in entries {
        let entry = entry?;
        if !entry.file_name().to_string_lossy().starts_with("kokoro") {
            continue;
        }
        // 不跟随符号链接: 链接本身当文件删
        if entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        } else {
            std::fs::remove_file(entry.path())?;
        }
        removed += 1;
    }
    // 空了才删得掉; 里面还有别的东西就留着
    let _ = std::fs::remove_dir(&dir);
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::remove_legacy_pack;

    #[test]
    fn removes_only_kokoro_entries_and_is_idempotent() {
        let data =
            std::env::temp_dir().join(format!("lightread-kokoro-cleanup-{}", uuid::Uuid::new_v4()));
        let models = data.join("tts-models");
        std::fs::create_dir_all(models.join("kokoro-multi-lang-v1_1/espeak-ng-data")).unwrap();
        std::fs::write(models.join("kokoro-multi-lang-v1_1/model.onnx"), b"model").unwrap();
        std::fs::create_dir_all(models.join("kokoro-unpack.partial")).unwrap();
        std::fs::write(models.join("kokoro-download.tar.bz2"), b"archive").unwrap();
        std::fs::write(models.join("kokoro-engine.running"), b"1").unwrap();
        std::fs::write(models.join("other.bin"), b"keep").unwrap();
        std::fs::create_dir_all(data.join("llm-models/qwen")).unwrap();
        std::fs::write(
            data.join("kokoro-notes.txt"),
            b"outside the model directory",
        )
        .unwrap();

        assert_eq!(remove_legacy_pack(&data).unwrap(), 4);
        assert_eq!(std::fs::read_dir(&models).unwrap().count(), 1);
        assert!(models.join("other.bin").exists());
        assert!(data.join("llm-models/qwen").is_dir());
        assert!(data.join("kokoro-notes.txt").exists());
        assert_eq!(remove_legacy_pack(&data).unwrap(), 0);

        // 只有语音包时连空目录一起收走; 目录不存在也不算错
        std::fs::remove_file(models.join("other.bin")).unwrap();
        std::fs::create_dir_all(models.join("kokoro-multi-lang-v1_1")).unwrap();
        assert_eq!(remove_legacy_pack(&data).unwrap(), 1);
        assert!(!models.exists());
        assert_eq!(remove_legacy_pack(&data).unwrap(), 0);
        std::fs::remove_dir_all(&data).unwrap();
    }
}
