//! 整本翻译的译文库 (应用数据目录下的 translations.db): 一行一段译文, 主键 (译文包, 段落键)。
//! 译文包 = 书籍文件 SHA-256 + 目标语言 (src/services/bookTranslateCore.ts 的 PackId), 所以重新导入、
//! 换书库文件夹后译文都还在; 它是可以重建的缓存, 不进藏书包备份。前端经 src/storage/tauri.ts 调用。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, State};

const FILE: &str = "translations.db";
/// 一次查询的段落键上限 (SQLite 参数个数有上限, 分批查)
const CHUNK: usize = 400;

#[derive(Default)]
pub struct TranslationsDb {
    /// 测试时指定目录; 缺省为应用数据目录
    dir: Option<PathBuf>,
    conn: Mutex<Option<Connection>>,
}

impl TranslationsDb {
    #[cfg(test)]
    pub fn at(dir: PathBuf) -> Self {
        Self {
            dir: Some(dir),
            conn: Mutex::new(None),
        }
    }

    fn with<R: Runtime, T>(
        &self,
        app: &AppHandle<R>,
        f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
    ) -> Result<T, String> {
        let mut guard = self.conn.lock().map_err(|_| "译文库被占用".to_string())?;
        if guard.is_none() {
            let dir = match &self.dir {
                Some(d) => d.clone(),
                None => app.path().app_data_dir().map_err(|e| e.to_string())?,
            };
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            *guard = Some(open(&dir.join(FILE)).map_err(|e| format!("打开译文库失败: {e}"))?);
        }
        f(guard.as_mut().expect("opened above")).map_err(|e| format!("译文库读写失败: {e}"))
    }
}

fn open(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS seg (
       pack TEXT NOT NULL,
       seg TEXT NOT NULL,
       text TEXT NOT NULL,
       engine TEXT NOT NULL,
       quality TEXT NOT NULL CHECK (quality IN ('exact', 'degraded')),
       at INTEGER NOT NULL,
       PRIMARY KEY (pack, seg)
     ) WITHOUT ROWID;",
    )?;
    Ok(conn)
}

/// 一段译文 (前端 SegTranslation + 段落键)
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Entry {
    pub seg: String,
    pub text: String,
    pub engine: String,
    pub quality: String,
    pub at: i64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct PackStats {
    pub count: u64,
    pub bytes: u64,
}

/// 译文包名: `<64 位小写十六进制>|<语言>`
fn check_pack(pack: &str) -> Result<(), String> {
    let ok = pack.split_once('|').is_some_and(|(hash, lang)| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && !lang.is_empty()
            && lang.len() <= 16
            && lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    });
    if ok {
        Ok(())
    } else {
        Err(format!("译文包名不对: {pack}"))
    }
}

fn check_entry(e: &Entry) -> Result<(), String> {
    if e.seg.is_empty() || e.seg.len() > 64 {
        return Err("段落键不对".into());
    }
    if e.quality != "exact" && e.quality != "degraded" {
        return Err(format!("译文质量标记不对: {}", e.quality));
    }
    Ok(())
}

fn get(conn: &mut Connection, pack: &str, segs: &[String]) -> rusqlite::Result<Vec<Entry>> {
    let mut out = Vec::new();
    for chunk in segs.chunks(CHUNK) {
        let marks = vec!["?"; chunk.len()].join(",");
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT seg, text, engine, quality, at FROM seg WHERE pack = ? AND seg IN ({marks})"
        ))?;
        let args = std::iter::once(pack).chain(chunk.iter().map(String::as_str));
        let rows = stmt.query_map(rusqlite::params_from_iter(args), |r| {
            Ok(Entry {
                seg: r.get(0)?,
                text: r.get(1)?,
                engine: r.get(2)?,
                quality: r.get(3)?,
                at: r.get(4)?,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
    }
    Ok(out)
}

/// 同一段再写一次就覆盖 (重试得到更好的译文、换了模型); 一批在一个事务里
fn put(conn: &mut Connection, pack: &str, entries: &[Entry]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare_cached(
      "INSERT INTO seg (pack, seg, text, engine, quality, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (pack, seg) DO UPDATE SET text = excluded.text, engine = excluded.engine, quality = excluded.quality, at = excluded.at",
    )?;
        for e in entries {
            stmt.execute(params![pack, e.seg, e.text, e.engine, e.quality, e.at])?;
        }
    }
    tx.commit()
}

fn stats(conn: &mut Connection, pack: &str) -> rusqlite::Result<PackStats> {
    let (count, bytes): (i64, Option<i64>) = conn
    .query_row(
      "SELECT COUNT(*), SUM(length(CAST(text AS BLOB)) + length(seg) + length(engine) + 16) FROM seg WHERE pack = ?1",
      params![pack],
      |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .unwrap_or((0, None));
    Ok(PackStats {
        count: count as u64,
        bytes: bytes.unwrap_or(0) as u64,
    })
}

fn delete(conn: &mut Connection, pack: &str) -> rusqlite::Result<u64> {
    Ok(conn.execute("DELETE FROM seg WHERE pack = ?1", params![pack])? as u64)
}

/// 全部译文包合计 (设置 → 数据), 口径同 stats
fn total(conn: &mut Connection) -> rusqlite::Result<PackStats> {
    let (count, bytes): (i64, Option<i64>) = conn.query_row(
    "SELECT COUNT(*), SUM(length(CAST(text AS BLOB)) + length(seg) + length(engine) + 16) FROM seg",
    [],
    |r| Ok((r.get(0)?, r.get(1)?)),
  )?;
    Ok(PackStats {
        count: count as u64,
        bytes: bytes.unwrap_or(0) as u64,
    })
}

/// 删掉全部译文, 尽量把磁盘空间还回去 (VACUUM 失败不算删除失败)
fn clear(conn: &mut Connection) -> rusqlite::Result<u64> {
    let n = conn.execute("DELETE FROM seg", [])? as u64;
    let _ = conn.execute_batch("VACUUM;");
    Ok(n)
}

#[tauri::command(async)]
pub fn translations_get<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
    pack: String,
    segs: Vec<String>,
) -> Result<Vec<Entry>, String> {
    check_pack(&pack)?;
    if segs.is_empty() {
        return Ok(Vec::new());
    }
    db.with(&app, |c| get(c, &pack, &segs))
}

#[tauri::command(async)]
pub fn translations_put<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
    pack: String,
    entries: Vec<Entry>,
) -> Result<(), String> {
    check_pack(&pack)?;
    entries.iter().try_for_each(check_entry)?;
    if entries.is_empty() {
        return Ok(());
    }
    db.with(&app, |c| put(c, &pack, &entries))
}

#[tauri::command(async)]
pub fn translations_stats<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
    pack: String,
) -> Result<PackStats, String> {
    check_pack(&pack)?;
    db.with(&app, |c| stats(c, &pack))
}

#[tauri::command(async)]
pub fn translations_delete<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
    pack: String,
) -> Result<u64, String> {
    check_pack(&pack)?;
    db.with(&app, |c| delete(c, &pack))
}

#[tauri::command(async)]
pub fn translations_total<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
) -> Result<PackStats, String> {
    db.with(&app, total)
}

#[tauri::command(async)]
pub fn translations_clear<R: Runtime>(
    app: AppHandle<R>,
    db: State<'_, TranslationsDb>,
) -> Result<u64, String> {
    db.with(&app, clear)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACK: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|zh-Hans";

    fn entry(seg: &str, text: &str, quality: &str) -> Entry {
        Entry {
            seg: seg.into(),
            text: text.into(),
            engine: "local:hy-mt3-1.8b-q4@p1".into(),
            quality: quality.into(),
            at: 1,
        }
    }

    fn db() -> (Connection, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "lr-translations-{}-{}",
            std::process::id(),
            rand_suffix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        (open(&dir.join(FILE)).unwrap(), dir)
    }

    fn rand_suffix() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }

    #[test]
    fn put_get_overwrite_stats_delete() {
        let (mut c, dir) = db();
        put(
            &mut c,
            PACK,
            &[
                entry("v1:a", "<1>你</1>好{2}", "exact"),
                entry("v1:b", "世界", "degraded"),
            ],
        )
        .unwrap();
        let mut got = get(
            &mut c,
            PACK,
            &["v1:a".into(), "v1:b".into(), "v1:missing".into()],
        )
        .unwrap();
        got.sort_by(|a, b| a.seg.cmp(&b.seg));
        assert_eq!(
            got,
            vec![
                entry("v1:a", "<1>你</1>好{2}", "exact"),
                entry("v1:b", "世界", "degraded")
            ]
        );
        // 覆盖
        put(&mut c, PACK, &[entry("v1:b", "世界！", "exact")]).unwrap();
        assert_eq!(
            get(&mut c, PACK, &["v1:b".into()]).unwrap()[0].text,
            "世界！"
        );
        // 其他译文包看不到
        let other = PACK.replace("zh-Hans", "ja");
        assert!(get(&mut c, &other, &["v1:a".into()]).unwrap().is_empty());
        let s = stats(&mut c, PACK).unwrap();
        assert_eq!(s.count, 2);
        assert!(s.bytes > 0);
        assert_eq!(delete(&mut c, PACK).unwrap(), 2);
        assert_eq!(
            stats(&mut c, PACK).unwrap(),
            PackStats { count: 0, bytes: 0 }
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn total_and_clear_cover_every_pack() {
        let (mut c, dir) = db();
        let other = PACK.replace("zh-Hans", "ja");
        put(&mut c, PACK, &[entry("v1:a", "你好", "exact")]).unwrap();
        put(
            &mut c,
            &other,
            &[
                entry("v1:a", "こんにちは", "exact"),
                entry("v1:b", "x", "degraded"),
            ],
        )
        .unwrap();
        let all = total(&mut c).unwrap();
        assert_eq!(all.count, 3);
        assert_eq!(
            all.bytes,
            stats(&mut c, PACK).unwrap().bytes + stats(&mut c, &other).unwrap().bytes
        );
        assert_eq!(clear(&mut c).unwrap(), 3);
        assert_eq!(total(&mut c).unwrap(), PackStats { count: 0, bytes: 0 });
        // 清空后照常能写
        put(&mut c, PACK, &[entry("v1:c", "再来", "exact")]).unwrap();
        assert_eq!(total(&mut c).unwrap().count, 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn get_more_keys_than_one_query_holds() {
        let (mut c, dir) = db();
        let entries: Vec<Entry> = (0..1000)
            .map(|i| entry(&format!("v1:{i}"), "x", "exact"))
            .collect();
        put(&mut c, PACK, &entries).unwrap();
        let keys: Vec<String> = (0..1200).map(|i| format!("v1:{i}")).collect();
        assert_eq!(get(&mut c, PACK, &keys).unwrap().len(), 1000);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// IPC 契约: 用 src/storage/tauri.ts 实际发送的 JSON 走 Tauri 的真实反序列化
    /// (Windows 上不编译, 原因见 lib.rs 的 ipc_contract_tests)
    #[cfg(not(windows))]
    #[test]
    fn ipc_contract_translations() {
        use serde_json::{json, Value};
        use tauri::{
            ipc::{CallbackFn, InvokeBody},
            test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
            webview::InvokeRequest,
            WebviewWindowBuilder,
        };
        let (_, dir) = db();
        let app = mock_builder()
            .manage(TranslationsDb::at(dir.clone()))
            .invoke_handler(tauri::generate_handler![
                translations_get,
                translations_put,
                translations_stats,
                translations_delete,
                translations_total,
                translations_clear
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let w = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let call = |cmd: &str, args: Value| -> Result<Value, Value> {
            get_ipc_response(
                &w,
                InvokeRequest {
                    cmd: cmd.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: "tauri://localhost".parse().unwrap(),
                    body: InvokeBody::Json(args),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            )
            .map(|r| r.deserialize::<Value>().unwrap())
        };
        let e = json!({ "seg": "v1:abc-1", "text": "<1>你</1>好", "engine": "local:hy-mt3-1.8b-q4@p1", "quality": "exact", "at": 1_765_000_000_000i64 });
        call("translations_put", json!({ "pack": PACK, "entries": [e] })).expect("put");
        assert_eq!(
            call(
                "translations_get",
                json!({ "pack": PACK, "segs": ["v1:abc-1", "v1:none"] })
            )
            .unwrap(),
            json!([e])
        );
        assert_eq!(
            call("translations_stats", json!({ "pack": PACK })).unwrap()["count"],
            json!(1)
        );
        assert!(call(
            "translations_put",
            json!({ "pack": "book-uuid|zh-Hans", "entries": [e] })
        )
        .is_err());
        assert_eq!(
            call("translations_total", json!({})).unwrap()["count"],
            json!(1)
        );
        assert_eq!(
            call("translations_delete", json!({ "pack": PACK })).unwrap(),
            json!(1)
        );
        assert_eq!(
            call(
                "translations_get",
                json!({ "pack": PACK, "segs": ["v1:abc-1"] })
            )
            .unwrap(),
            json!([])
        );
        call("translations_put", json!({ "pack": PACK, "entries": [e] })).expect("put again");
        assert_eq!(call("translations_clear", json!({})).unwrap(), json!(1));
        assert_eq!(
            call("translations_total", json!({})).unwrap(),
            json!({ "count": 0, "bytes": 0 })
        );
        assert!(dir.join(FILE).exists(), "译文库在指定目录");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_bad_pack_and_entries() {
        assert!(check_pack(PACK).is_ok());
        assert!(
            check_pack("book-id|zh-Hans").is_err(),
            "本地书籍 id 不是文件指纹"
        );
        assert!(check_pack(&PACK.to_uppercase()).is_err());
        assert!(check_pack(&PACK.replace("zh-Hans", "zh'; DROP")).is_err());
        assert!(check_entry(&entry("v1:a", "x", "great")).is_err());
        assert!(check_entry(&entry("", "x", "exact")).is_err());
    }
}
