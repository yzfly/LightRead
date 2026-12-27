//! API 语音 (用户自带 Key): MiniMax、火山豆包与阿里云百炼 (Qwen3-TTS) 的语音合成.
//! 接口文档: platform.minimax.cn/docs/api-reference/speech-t2a-http、docs.volcengine.com/docs/6561/1598757、
//! help.aliyun.com/zh/model-studio/qwen-tts-api (百炼的协议要点与核对日期见 docs/tts-online-voices.md)
//! 错误统一成 `cloud_tts:<类别>:<服务商说明>`, 前端按类别显示 (见 src/services/cloudTts.ts); Key 不进错误信息和日志。

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

use crate::local_llm::speech_cache;
use crate::local_llm::stretch;
use crate::openai_tts;

const MINIMAX_CN: &str = "https://api.minimax.cn";
const MINIMAX_GLOBAL: &str = "https://api.minimax.io";
const DOUBAO: &str = "https://openspeech.bytedance.com";
const MINIMAX_PATH: &str = "/v1/t2a_v2";
const DOUBAO_PATH: &str = "/api/v3/tts/unidirectional";
/// MiMo addresses (mimo.mi.com/docs, checked 2026-12-26): one for pay-as-you-go keys, one per Token Plan cluster
fn mimo_host(region: Option<&str>) -> &'static str {
    match region {
        Some("cn") => "https://token-plan-cn.xiaomimimo.com",
        Some("sgp") => "https://token-plan-sgp.xiaomimimo.com",
        Some("ams") => "https://token-plan-ams.xiaomimimo.com",
        _ => "https://api.xiaomimimo.com",
    }
}
const MIMO_PATH: &str = "/v1/chat/completions";
/// Give up on a connection that has gone silent. A phone that changes network, or a VPN that drops a flow, gives no
/// error: the request just hung until the overall limit while the audio ran out (2026-12-26). It covers the wait
/// for the first byte too: MiMo starts to answer within 6 to 9 s, whether the text has 60 or 400 characters. With 45 s
/// a hung request outlasted the audio in stock and left 41 s of silence (K30, 2026-12-27).
const IDLE_LIMIT: Duration = Duration::from_secs(20);
const DOUBAO_OK: i64 = 20_000_000;
/// 百炼的 DashScope 域名: 只凭 API Key 就能调用 (业务空间专属域名还要读者再填一个业务空间 ID)
const BAILIAN_CN: &str = "https://dashscope.aliyuncs.com";
const BAILIAN_INTL: &str = "https://dashscope-intl.aliyuncs.com";
const BAILIAN_PATH: &str = "/api/v1/services/aigc/multimodal-generation/generation";
/// 单次请求最多 600 字符。文档没说这个上限怎么数汉字, 按计费口径 (一个汉字 2 个字符) 从严算
const BAILIAN_MAX_UNITS: usize = 600;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTtsRequest {
    provider: String,
    api_key: String,
    voice: String,
    text: String,
    rate: f64,
    model: Option<String>,
    region: Option<String>,
    app_id: Option<String>,
    resource_id: Option<String>,
    proxy: Option<String>,
    endpoint: Option<String>,
}

pub(crate) fn fail(code: &str, detail: impl std::fmt::Display) -> String {
    let detail: String = detail.to_string().chars().take(200).collect();
    format!("cloud_tts:{code}:{detail}")
}

fn status_error(status: u16, detail: &str) -> Option<String> {
    match status {
        200..=299 => None,
        401 | 403 => Some(fail("auth", detail)),
        402 => Some(fail("quota", detail)),
        429 => Some(fail("rate", detail)),
        500..=599 => Some(fail("server", detail)),
        _ => Some(fail("bad_response", format!("HTTP {status} {detail}"))),
    }
}

fn hex_decode(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    text.as_bytes()
        .chunks_exact(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}

fn minimax_body(req: &CloudTtsRequest) -> Value {
    json!({
        "model": req.model.as_deref().unwrap_or("speech-2.8-turbo"),
        "text": req.text,
        "stream": false,
        "output_format": "hex",
        "voice_setting": { "voice_id": req.voice, "speed": req.rate.clamp(0.5, 2.0) },
        "audio_setting": { "sample_rate": 32000, "bitrate": 128000, "format": "mp3", "channel": 1 },
    })
}

/// MP3 is about 7 times smaller than the WAV MiMo also offers. As base64 WAV one second of speech is 64 KB, more than
/// a phone on a slow route downloads in a second, so listening always ran dry (measured on a K30, 2026-12-26).
fn mimo_body(req: &CloudTtsRequest) -> Value {
    json!({
        "model": req.model.as_deref().unwrap_or("mimo-v2.5-tts"),
        "messages": [
            { "role": "user", "content": "请自然、清晰地朗读下面的文字。" },
            { "role": "assistant", "content": req.text },
        ],
        "audio": { "format": "mp3", "voice": req.voice },
        "stream": false,
    })
}

fn is_wav(bytes: &[u8]) -> bool {
    bytes.len() > 44 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE"
}

fn is_mp3(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() > 4 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
}

/// Decode speech (mono; stereo is mixed down) so that its speed can be changed on the device
fn mp3_to_wav(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = nanomp3::Decoder::new();
    let mut pcm = [0f32; nanomp3::MAX_SAMPLES_PER_FRAME];
    let mut samples: Vec<i16> = Vec::new();
    let mut sample_rate = 0;
    let mut rest = bytes;
    while !rest.is_empty() {
        let (used, frame) = decoder.decode(rest, &mut pcm);
        if let Some(frame) = frame {
            let channels = frame.channels.num() as usize;
            sample_rate = frame.sample_rate;
            samples.extend(
                pcm[..frame.samples_produced * channels]
                    .chunks_exact(channels)
                    .map(|c| (c.iter().sum::<f32>() / channels as f32 * 32767.0).clamp(-32768.0, 32767.0) as i16),
            );
        }
        if used == 0 {
            break;
        }
        rest = &rest[used.min(rest.len())..];
    }
    (!samples.is_empty() && sample_rate > 0).then(|| stretch::write_wav(&samples, sample_rate))
}

fn custom_endpoint(req: &CloudTtsRequest) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(req.endpoint.as_deref().unwrap_or_default())
        .map_err(|_| fail("config", "invalid endpoint"))?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some() || !url.path().ends_with("/audio/speech")
        || req.voice.trim().is_empty() || req.model.as_deref().unwrap_or_default().trim().is_empty()
    {
        return Err(fail("config", "invalid speech settings"));
    }
    Ok(url)
}

fn custom_body(req: &CloudTtsRequest) -> Value {
    json!({"model": req.model.as_deref().unwrap_or("tts-1"), "input": req.text, "voice": req.voice, "response_format": "wav", "speed": req.rate.clamp(0.5, 2.0)})
}

fn mimo_audio(body: &[u8]) -> Result<Vec<u8>, String> {
    let value: Value = serde_json::from_slice(body).map_err(|e| fail("bad_response", format!("JSON: {e}")))?;
    let data = value["choices"][0]["message"]["audio"]["data"].as_str()
        .ok_or_else(|| fail("bad_response", "MiMo 未返回音频"))?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data)
        .map_err(|e| fail("bad_response", format!("MiMo 音频 base64 无效: {e}")))?;
    if bytes.is_empty() { return Err(fail("bad_response", "MiMo 返回空音频")); }
    Ok(bytes)
}

fn minimax_audio(body: &[u8]) -> Result<Vec<u8>, String> {
    let value: Value =
        serde_json::from_slice(body).map_err(|e| fail("bad_response", format!("JSON: {e}")))?;
    let code = value["base_resp"]["status_code"].as_i64().unwrap_or(-1);
    let message = value["base_resp"]["status_msg"].as_str().unwrap_or("");
    match code {
        0 => {}
        1002 | 1039 => return Err(fail("rate", message)),
        1004 | 2049 => return Err(fail("auth", message)),
        1008 => return Err(fail("quota", message)),
        1042 => return Err(fail("text", message)),
        2013 | 2054 => return Err(fail("voice", message)),
        1000 | 1001 | 1024 | 1033 => return Err(fail("server", message)),
        _ => return Err(fail("bad_response", format!("{code} {message}"))),
    }
    let audio = value["data"]["audio"].as_str().unwrap_or("");
    let bytes = hex_decode(audio).ok_or_else(|| fail("bad_response", "音频不是有效的 hex"))?;
    if bytes.is_empty() {
        return Err(fail("bad_response", "服务未返回音频"));
    }
    Ok(bytes)
}

/// 豆包 speech_rate: -50 为 0.5 倍速, 0 为原速, 100 为 2 倍速
fn doubao_speech_rate(rate: f64) -> i64 {
    (((rate - 1.0) * 100.0).round() as i64).clamp(-50, 100)
}

fn doubao_body(req: &CloudTtsRequest) -> Value {
    json!({
        "user": { "uid": "lightread" },
        "req_params": {
            "text": req.text,
            "speaker": req.voice,
            "audio_params": {
                "format": "mp3",
                "sample_rate": 24000,
                "speech_rate": doubao_speech_rate(req.rate),
            },
        },
    })
}

fn doubao_error(code: i64, message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("quota") || lower.contains("balance") {
        return fail("quota", message);
    }
    if lower.contains("concurrency") || lower.contains("too many") {
        return fail("rate", message);
    }
    match code {
        40_402_003 => fail("text", message),
        45_000_000 => fail("voice", message),
        45_000_010 | 45_000_011 => fail("auth", message),
        55_000_000 => fail("server", message),
        _ => fail("bad_response", format!("{code} {message}")),
    }
}

/// 响应是一串相接的 JSON: 音频块 code 为 0, data 是 base64; 结束块 code 为 20000000
fn doubao_audio(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut audio = Vec::new();
    let mut finished = false;
    for item in serde_json::Deserializer::from_slice(body).into_iter::<Value>() {
        let item = item.map_err(|e| fail("bad_response", format!("JSON: {e}")))?;
        let code = item["code"].as_i64().unwrap_or(-1);
        let message = item["message"].as_str().unwrap_or("");
        if code == DOUBAO_OK {
            finished = true;
            break;
        }
        if code != 0 {
            return Err(doubao_error(code, message));
        }
        if let Some(data) = item["data"].as_str().filter(|d| !d.is_empty()) {
            let chunk = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|e| fail("bad_response", format!("base64: {e}")))?;
            audio.extend_from_slice(&chunk);
        }
    }
    if !finished {
        // 连接中途断开: 半截音频不能当成功, 否则这一块后面的内容会被直接跳过
        return Err(fail("network", "响应提前结束"));
    }
    if audio.is_empty() {
        return Err(fail("bad_response", "服务未返回音频"));
    }
    Ok(audio)
}

/// 百炼计费口径的字符数: 汉字记 2, 其余记 1。这里把所有东亚文字与全角标点都记 2, 只会多算不会少算
fn bailian_units(ch: char) -> usize {
    if ch as u32 >= 0x2E80 { 2 } else { 1 }
}

/// 把超过单次上限的文本切成几段: 优先在句末断, 其次在逗号处, 再次在空格处, 都没有才硬切
fn bailian_pieces(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let mut units = 0;
        let (mut stop, mut soft, mut space, mut hard) = (None, None, None, rest.len());
        for (at, ch) in rest.char_indices() {
            units += bailian_units(ch);
            if units > BAILIAN_MAX_UNITS {
                hard = at;
                break;
            }
            let end = at + ch.len_utf8();
            if "。！？!?；;…\n".contains(ch) {
                stop = Some(end);
            } else if "，,、：:.".contains(ch) {
                soft = Some(end);
            } else if ch.is_whitespace() {
                space = Some(end);
            }
        }
        let cut = if hard == rest.len() { hard } else { stop.or(soft).or(space).unwrap_or(hard) };
        let (piece, tail) = rest.split_at(cut);
        if !piece.trim().is_empty() {
            pieces.push(piece.trim());
        }
        rest = tail.trim_start();
    }
    pieces
}

/// 整段只有汉字 (没有假名、谚文和西文字母) 时指明中文, 文档说比自动识别读得准; 其余交给自动识别
fn bailian_language(text: &str) -> &'static str {
    let han = |c: char| matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2FA1F);
    let other = |c: char| c.is_alphabetic() && !han(c);
    if text.chars().any(han) && !text.chars().any(other) { "Chinese" } else { "Auto" }
}

fn bailian_body(req: &CloudTtsRequest, text: &str) -> Value {
    json!({
        "model": req.model.as_deref().unwrap_or("qwen3-tts-flash"),
        "input": { "text": text, "voice": req.voice, "language_type": bailian_language(text) },
    })
}

/// 错误体是 {"code":"InvalidApiKey","message":"…"}; 类别看 code, HTTP 状态码只作兜底 (欠费与参数错误都是 400)
fn bailian_error(status: u16, body: &[u8]) -> String {
    let value: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let code = value["code"].as_str().unwrap_or("");
    let message = value["message"].as_str().unwrap_or("");
    if code.is_empty() {
        return status_error(status, &String::from_utf8_lossy(body))
            .unwrap_or_else(|| fail("bad_response", "服务未返回音频"));
    }
    let detail = format!("{code} {message}");
    let lower = message.to_lowercase();
    let has = |part: &str| code.contains(part);
    let class = if has("InvalidApiKey") || has("invalid_api_key") {
        "auth"
    } else if has("Arrearage") || code.starts_with("AllocationQuota") || lower.contains("free allocated quota") {
        "quota"
    } else if has("Throttling") || has("LimitRequests") || has("limit_requests") || has("insufficient_quota") {
        "rate"
    } else if has("DataInspection") || has("data_inspection") {
        "text"
    } else if has("AccessDenied") || has("access_denied") {
        "auth"
    } else if has("InvalidParameter") && lower.contains("voice") {
        "voice"
    } else if has("InvalidParameter") && (lower.contains("length") || lower.contains("too long")) {
        "text"
    } else if has("InternalError") || has("Unavailable") || has("RequestTimeOut") || status >= 500 {
        "server"
    } else {
        "bad_response"
    };
    fail(class, detail)
}

/// 成功响应里取音频地址; 地址 24 小时后过期, 调用方立刻下载
fn bailian_audio_url(status: u16, body: &[u8]) -> Result<String, String> {
    let value: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let url = value["output"]["audio"]["url"].as_str().unwrap_or("");
    if !(200..300).contains(&status) || url.is_empty() {
        return Err(bailian_error(status, body));
    }
    // 文档示例里的地址是 http://…aliyuncs.com: 朗读内容不走明文, 对象存储同一域名支持 https
    match url.strip_prefix("http://") {
        Some(rest) if rest.split(['/', '?']).next().is_some_and(|host| host.ends_with(".aliyuncs.com")) => {
            Ok(format!("https://{rest}"))
        }
        _ if url.starts_with("http://") || url.starts_with("https://") => Ok(url.to_string()),
        _ => Err(fail("bad_response", "音频地址无效")),
    }
}

/// 几段 WAV 接成一段; 只有一段时原样返回 (不要求认得它的格式)
fn join_wavs(mut parts: Vec<Vec<u8>>) -> Result<Vec<u8>, String> {
    if parts.len() == 1 {
        return Ok(parts.remove(0));
    }
    let mut joined = Vec::new();
    let mut sample_rate = 0;
    for part in &parts {
        let (rate, samples) = stretch::parse_wav(part).ok_or_else(|| fail("bad_response", "音频不是 16 位单声道 WAV"))?;
        if sample_rate != 0 && rate != sample_rate {
            return Err(fail("bad_response", "各段音频采样率不一致"));
        }
        sample_rate = rate;
        joined.extend(samples);
    }
    if joined.is_empty() {
        return Err(fail("bad_response", "服务未返回音频"));
    }
    Ok(stretch::write_wav(&joined, sample_rate))
}

/// cache: 原始音频的缓存目录。百炼没有语速参数, 是合成后在本机变速的: 原始音频按 (地域, 模型, 音色, 文字) 存下,
/// 改语速时直接用它重新变速, 不再向服务商付一次钱 (2026-12-12 回顾)
async fn bailian_synthesize(http: &reqwest::Client, req: &CloudTtsRequest, base: Option<&str>, cache: Option<&Path>) -> Result<Vec<u8>, String> {
    let rate = req.rate.clamp(0.5, 2.0) as f32;
    let region = req.region.as_deref().unwrap_or("cn");
    let model = req.model.as_deref().unwrap_or("qwen3-tts-flash");
    let cached = cache.map(|dir| speech_cache::entry(dir, &format!("bailian:{region}:{model}"), &req.voice, "", 1.0, &req.text));
    if let Some(raw) = cached.as_deref().and_then(speech_cache::read) {
        return Ok(stretch::stretch_wav(raw, rate));
    }
    let host = base.unwrap_or(if region == "intl" { BAILIAN_INTL } else { BAILIAN_CN });
    let mut parts = Vec::new();
    for piece in bailian_pieces(&req.text) {
        let builder = http
            .post(format!("{host}{BAILIAN_PATH}"))
            .bearer_auth(req.api_key.trim());
        let (status, body) = send(builder, &bailian_body(req, piece)).await?;
        let url = bailian_audio_url(status, &body)?;
        // 地址带签名: 出错时只留原因, 不留地址
        let response = http.get(url).send().await.map_err(|e| fail("network", e.without_url()))?;
        let status = response.status().as_u16();
        let audio = response.bytes().await.map_err(|e| fail("network", e.without_url()))?;
        if !(200..300).contains(&status) || audio.is_empty() {
            return Err(fail("server", format!("音频下载失败 HTTP {status}")));
        }
        parts.push(audio.to_vec());
    }
    // Qwen3-TTS 没有语速参数: 合成后在本机变速不变调, 与本机语音模型同一套
    let raw = join_wavs(parts)?;
    if let (Some(dir), Some(path)) = (cache, &cached) {
        speech_cache::write(dir, path, &raw);
    }
    Ok(stretch::stretch_wav(raw, rate))
}

/// Read at normal speed and kept like that: another speed is made on the device, without paying for the speech again
async fn openai_synthesize(req: &CloudTtsRequest, base: Option<&str>, cache: Option<&Path>) -> Result<Vec<u8>, String> {
    let model = req.model.as_deref().unwrap_or(openai_tts::DEFAULT_MODEL);
    let rate = req.rate.clamp(0.5, 2.0) as f32;
    let cached = cache.map(|dir| speech_cache::entry(dir, &format!("openai:{model}"), &req.voice, "", 1.0, &req.text));
    if let Some(raw) = cached.as_deref().and_then(speech_cache::read) {
        return Ok(stretch::stretch_wav(raw, rate));
    }
    let speech = openai_tts::Speech { key: req.api_key.trim(), model, voice: &req.voice, proxy: req.proxy.as_deref(), idle: IDLE_LIMIT };
    let raw = stretch::write_wav(&openai_tts::read_aloud(&speech, &req.text, base).await?, openai_tts::SAMPLE_RATE);
    if let (Some(dir), Some(path)) = (cache, &cached) {
        speech_cache::write(dir, path, &raw);
    }
    Ok(stretch::stretch_wav(raw, rate))
}

fn client(proxy: Option<&str>, fixed_endpoint: bool, idle: Duration) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(idle)
        .timeout(Duration::from_secs(90));
    if fixed_endpoint {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    if let Some(proxy) = proxy.map(str::trim).filter(|p| !p.is_empty()) {
        let proxy = reqwest::Proxy::all(proxy).map_err(|e| fail("config", format!("代理地址无效: {e}")))?;
        builder = builder.proxy(proxy);
    }
    builder.build().map_err(|e| fail("config", e))
}

async fn send(builder: reqwest::RequestBuilder, body: &Value) -> Result<(u16, Vec<u8>), String> {
    // without_url: reqwest 的错误不带地址, 日志里只留原因
    let response = builder
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| fail("network", e.without_url()))?;
    let status = response.status().as_u16();
    let bytes = response
        .bytes()
        .await
        .map_err(|e| fail("network", e.without_url()))?;
    Ok((status, bytes.to_vec()))
}

async fn post(builder: reqwest::RequestBuilder, body: &Value) -> Result<Vec<u8>, String> {
    let (status, bytes) = send(builder, body).await?;
    if let Some(error) = status_error(status, &String::from_utf8_lossy(&bytes)) {
        return Err(error);
    }
    Ok(bytes)
}

async fn synthesize_at(req: &CloudTtsRequest, base: Option<&str>, cache: Option<&Path>) -> Result<Vec<u8>, String> {
    if req.text.trim().is_empty() {
        return Err(fail("text", "文本为空"));
    }
    if req.api_key.trim().is_empty() {
        return Err(fail("missing_key", ""));
    }
    let http = client(req.proxy.as_deref(), matches!(req.provider.as_str(), "custom" | "mimo"), if req.provider == "mimo" { IDLE_LIMIT } else { Duration::from_secs(90) })?;
    match req.provider.as_str() {
        "mimo" => {
            let host = base.unwrap_or_else(|| mimo_host(req.region.as_deref()));
            let builder = http.post(format!("{host}{MIMO_PATH}")).header("api-key", req.api_key.trim());
            let (status, bytes) = send(builder, &mimo_body(req)).await?;
            if let Some(error) = status_error(status, "") {
                return Err(error);
            }
            let audio = mimo_audio(&bytes)?;
            let rate = req.rate.clamp(0.5, 2.0) as f32;
            if is_wav(&audio) {
                return Ok(stretch::stretch_wav(audio, rate));
            }
            if !is_mp3(&audio) {
                return Err(fail("bad_response", "invalid MiMo audio"));
            }
            if (rate - 1.0).abs() < 0.02 {
                return Ok(audio);
            }
            let wav = mp3_to_wav(&audio).ok_or_else(|| fail("bad_response", "invalid MiMo MP3"))?;
            Ok(stretch::stretch_wav(wav, rate))
        }
        "custom" => {
            let endpoint = custom_endpoint(req)?;
            // base 只由回环测试注入，不能从 IPC 指定。
            let url = match base {
                Some(host) => format!("{host}{}", endpoint.path()),
                None => endpoint.to_string(),
            };
            let mut response = http.post(url).bearer_auth(req.api_key.trim())
                .header("Content-Type", "application/json")
                .body(custom_body(req).to_string()).send().await
                .map_err(|_| fail("network", "speech request failed"))?;
            if let Some(error) = status_error(response.status().as_u16(), "") {
                return Err(error);
            }
            let mime = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("");
            if !mime.to_ascii_lowercase().starts_with("audio/") {
                return Err(fail("bad_response", "expected audio"));
            }
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| fail("network", "speech response failed"))? {
                if body.len() + chunk.len() > 32 * 1024 * 1024 {
                    return Err(fail("bad_response", "audio too large"));
                }
                body.extend_from_slice(&chunk);
            }
            if !is_wav(&body) {
                return Err(fail("bad_response", "expected WAV"));
            }
            // 服务端已处理 speed，不再在客户端二次变速。
            Ok(body)
        }
        "minimax" => {
            let host = base.unwrap_or(if req.region.as_deref() == Some("global") { MINIMAX_GLOBAL } else { MINIMAX_CN });
            let builder = http
                .post(format!("{host}{MINIMAX_PATH}"))
                .bearer_auth(req.api_key.trim());
            minimax_audio(&post(builder, &minimax_body(req)).await?)
        }
        "doubao" => {
            let host = base.unwrap_or(DOUBAO);
            let mut builder = http
                .post(format!("{host}{DOUBAO_PATH}"))
                .header("X-Api-Resource-Id", req.resource_id.as_deref().unwrap_or("seed-tts-2.0"));
            // 新版控制台只有 API Key; 旧版控制台是 App ID + Access Token
            builder = match req.app_id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
                Some(app_id) => builder
                    .header("X-Api-App-Id", app_id)
                    .header("X-Api-Access-Key", req.api_key.trim()),
                None => builder.header("X-Api-Key", req.api_key.trim()),
            };
            doubao_audio(&post(builder, &doubao_body(req)).await?)
        }
        "bailian" => bailian_synthesize(&http, req, base, cache).await,
        "openai" => openai_synthesize(req, base, cache).await,
        other => Err(fail("bad_response", format!("未知服务商 {other}"))),
    }
}

/// 合成一段文本, 返回音频字节流 (MiniMax / 豆包是 mp3, 百炼是 wav, MiMo 原速是 mp3、变速后是 wav)
#[tauri::command]
pub async fn cloud_tts_synthesize(app: tauri::AppHandle, request: CloudTtsRequest) -> Result<tauri::ipc::Response, String> {
    let cache = crate::local_llm::cloud_speech_cache_dir(&app).ok();
    Ok(tauri::ipc::Response::new(synthesize_at(&request, None, cache.as_deref()).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn request(provider: &str) -> CloudTtsRequest {
        CloudTtsRequest {
            provider: provider.into(),
            api_key: "secret-key".into(),
            voice: "voice-a".into(),
            text: "夜色像一块墨布。".into(),
            rate: 1.5,
            model: Some("speech-2.8-hd".into()),
            region: None,
            app_id: None,
            resource_id: Some("seed-tts-2.0".into()),
            proxy: None,
            endpoint: None,
        }
    }

    /// 回环服务: 收一个请求, 回固定响应, 把收到的原始请求交给断言
    async fn serve_once(status: &'static str, body: String) -> (String, tokio::task::JoinHandle<String>) {
        serve_bytes(status, body.into_bytes()).await
    }

    async fn serve_bytes(status: &'static str, body: Vec<u8>) -> (String, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = socket.read(&mut buf).await.unwrap();
                data.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&data);
                if let Some(at) = text.find("\r\n\r\n") {
                    let length = text[..at]
                        .lines()
                        .find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse::<usize>().unwrap()))
                        .unwrap_or(0);
                    if data.len() >= at + 4 + length {
                        break;
                    }
                }
            }
            let mime = if is_wav(&body) { "audio/wav" } else { "application/json" };
            let head = format!("HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            socket.write_all(head.as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
            String::from_utf8_lossy(&data).into_owned()
        });
        (base, handle)
    }

    #[test]
    fn hex_rejects_bad_input() {
        assert_eq!(hex_decode("ff00"), Some(vec![0xff, 0]));
        assert_eq!(hex_decode("f"), None);
        assert_eq!(hex_decode("zz"), None);
    }

    #[test]
    fn doubao_rate_matches_documented_scale() {
        assert_eq!(doubao_speech_rate(0.5), -50);
        assert_eq!(doubao_speech_rate(1.0), 0);
        assert_eq!(doubao_speech_rate(2.0), 100);
        assert_eq!(doubao_speech_rate(3.0), 100);
    }

    #[test]
    fn minimax_maps_status_codes() {
        let body = |code: i32| format!(r#"{{"data":null,"base_resp":{{"status_code":{code},"status_msg":"m"}}}}"#);
        assert!(minimax_audio(body(1004).as_bytes()).unwrap_err().starts_with("cloud_tts:auth:"));
        assert!(minimax_audio(body(1002).as_bytes()).unwrap_err().starts_with("cloud_tts:rate:"));
        assert!(minimax_audio(body(1008).as_bytes()).unwrap_err().starts_with("cloud_tts:quota:"));
        assert!(minimax_audio(body(2013).as_bytes()).unwrap_err().starts_with("cloud_tts:voice:"));
    }

    #[test]
    fn doubao_joins_chunks_and_requires_end_marker() {
        let joined = concat!(
            r#"{"code":0,"message":"","data":"AQI="}"#, "\n",
            r#"{"code":0,"message":"","data":null,"sentence":{"text":"x"}}"#, "\n",
            r#"{"code":0,"message":"","data":"Aw=="}"#, "\n",
            r#"{"code":20000000,"message":"OK","data":null}"#,
        );
        assert_eq!(doubao_audio(joined.as_bytes()).unwrap(), vec![1, 2, 3]);
        let cut = r#"{"code":0,"message":"","data":"AQI="}"#;
        assert!(doubao_audio(cut.as_bytes()).unwrap_err().starts_with("cloud_tts:network:"));
        let denied = r#"{"code":45000000,"message":"speaker permission denied"}"#;
        assert!(doubao_audio(denied.as_bytes()).unwrap_err().starts_with("cloud_tts:voice:"));
        let quota = r#"{"code":45000292,"message":"quota exceeded"}"#;
        assert!(doubao_audio(quota.as_bytes()).unwrap_err().starts_with("cloud_tts:quota:"));
    }

    #[tokio::test]
    async fn minimax_request_on_the_wire() {
        let body = r#"{"data":{"audio":"fffb"},"base_resp":{"status_code":0,"status_msg":"success"}}"#;
        let (base, seen) = serve_once("200 OK", body.into()).await;
        let audio = synthesize_at(&request("minimax"), Some(&base), None).await.unwrap();
        assert_eq!(audio, vec![0xff, 0xfb]);
        let raw = seen.await.unwrap();
        assert!(raw.starts_with("POST /v1/t2a_v2 "));
        assert!(raw.to_lowercase().contains("authorization: bearer secret-key"));
        let json: Value = serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(json["model"], "speech-2.8-hd");
        assert_eq!(json["voice_setting"]["voice_id"], "voice-a");
        assert_eq!(json["voice_setting"]["speed"], 1.5);
        assert_eq!(json["stream"], false);
    }

    #[tokio::test]
    async fn doubao_uses_api_key_or_legacy_headers() {
        let ok = r#"{"code":0,"data":"AQ=="}{"code":20000000,"message":"OK"}"#;
        let (base, seen) = serve_once("200 OK", ok.into()).await;
        synthesize_at(&request("doubao"), Some(&base), None).await.unwrap();
        let raw = seen.await.unwrap().to_lowercase();
        assert!(raw.starts_with("post /api/v3/tts/unidirectional "));
        assert!(raw.contains("x-api-key: secret-key"));
        assert!(raw.contains("x-api-resource-id: seed-tts-2.0"));
        assert!(!raw.contains("x-api-app-id"));

        let mut legacy = request("doubao");
        legacy.app_id = Some("12345".into());
        let (base, seen) = serve_once("200 OK", ok.into()).await;
        synthesize_at(&legacy, Some(&base), None).await.unwrap();
        let raw = seen.await.unwrap().to_lowercase();
        assert!(raw.contains("x-api-app-id: 12345"));
        assert!(raw.contains("x-api-access-key: secret-key"));
        assert!(!raw.contains("x-api-key:"));
    }

    fn wav(samples: &[i16]) -> Vec<u8> {
        stretch::write_wav(samples, 24_000)
    }

    /// 回环服务按顺序各答一个请求: 合成请求的响应里带着下一个服务 (音频地址) 的地址
    async fn serve_bailian(audio: Vec<u8>) -> (String, tokio::task::JoinHandle<String>, tokio::task::JoinHandle<String>) {
        let (audio_base, audio_seen) = serve_bytes("200 OK", audio).await;
        let reply = format!(
            r#"{{"status_code":200,"request_id":"r","code":"","message":"","output":{{"text":null,"finish_reason":"stop","choices":null,"audio":{{"data":"","url":"{audio_base}/1d/ab/x.wav?Expires=1&Signature=sig","id":"audio_r","expires_at":1766113409}}}},"usage":{{"input_tokens":0,"output_tokens":0,"characters":16}}}}"#
        );
        let (base, seen) = serve_once("200 OK", reply).await;
        (base, seen, audio_seen)
    }

    #[test]
    fn bailian_counts_and_splits_by_billing_characters() {
        assert_eq!("你好".chars().map(bailian_units).sum::<usize>(), 4);
        assert_eq!("中A文123".chars().map(bailian_units).sum::<usize>(), 8);
        assert_eq!(bailian_pieces("  短句。 "), vec!["短句。"]);

        let sentence = "夜色像一块浸了水的墨布，慢慢盖住了远处的山。";
        let long = sentence.repeat(40);
        let pieces = bailian_pieces(&long);
        assert!(pieces.len() > 1);
        assert_eq!(pieces.concat(), long);
        for piece in &pieces {
            assert!(piece.chars().map(bailian_units).sum::<usize>() <= BAILIAN_MAX_UNITS);
            assert!(piece.ends_with('。'), "应在句末断开: {piece}");
        }

        let english = "word ".repeat(300);
        for piece in bailian_pieces(&english) {
            assert!(piece.len() <= BAILIAN_MAX_UNITS);
            assert!(piece.ends_with("word"), "不在单词中间断开");
        }
        let solid = "字".repeat(700);
        let pieces = bailian_pieces(&solid);
        assert_eq!(pieces.iter().map(|p| p.chars().count()).collect::<Vec<_>>(), vec![300, 300, 100]);
    }

    #[test]
    fn bailian_names_the_language_only_when_sure() {
        assert_eq!(bailian_language("夜色像一块墨布，2024 年。"), "Chinese");
        assert_eq!(bailian_language("他说 hello。"), "Auto");
        assert_eq!(bailian_language("こんにちは、世界"), "Auto");
        assert_eq!(bailian_language("Plain English."), "Auto");
    }

    #[test]
    fn bailian_maps_error_codes() {
        let class = |status: u16, code: &str, message: &str| {
            let body = format!(r#"{{"request_id":"r","code":"{code}","message":"{message}"}}"#);
            let error = bailian_error(status, body.as_bytes());
            error.split(':').nth(1).unwrap().to_string()
        };
        assert_eq!(class(401, "InvalidApiKey", "Invalid API-key provided."), "auth");
        assert_eq!(class(403, "AccessDenied.Unpurchased", "Access to model denied."), "auth");
        assert_eq!(class(403, "Model.AccessDenied", "Model access denied."), "auth");
        assert_eq!(class(400, "Arrearage", "Access denied, please make sure your account is in good standing."), "quota");
        assert_eq!(class(403, "AllocationQuota.FreeTierOnly", "The free tier of the model has been exhausted."), "quota");
        assert_eq!(class(429, "Throttling.AllocationQuota", "Free allocated quota exceeded."), "quota");
        assert_eq!(class(429, "Throttling.RateQuota", "Requests rate limit exceeded, please try again later."), "rate");
        assert_eq!(class(429, "Throttling", "Requests throttling triggered."), "rate");
        assert_eq!(class(400, "DataInspectionFailed", "Input data may contain inappropriate content."), "text");
        assert_eq!(class(400, "InvalidParameter", "Input should be 'Cherry', 'Serena', 'Ethan' or 'Chelsie': parameters.audio.voice"), "voice");
        assert_eq!(class(400, "InvalidParameter", "Range of input length should be [1, 600]"), "text");
        assert_eq!(class(500, "InternalError.Algo.InvalidParameter", "Range of input length should be [1, 600]"), "text");
        assert_eq!(class(500, "InternalError", "Internal server error!"), "server");
        assert_eq!(class(503, "ModelUnavailable", "Model is unavailable, please try again later."), "server");
        assert_eq!(class(404, "ModelNotFound", "Model can not be found."), "bad_response");
        // 没有 code 的响应按 HTTP 状态码兜底
        assert!(bailian_error(401, b"denied").starts_with("cloud_tts:auth:"));
        assert!(bailian_error(502, b"<html>").starts_with("cloud_tts:server:"));
        assert!(bailian_error(200, b"{}").starts_with("cloud_tts:bad_response:"));
    }

    #[test]
    fn bailian_audio_url_is_fetched_over_https() {
        let body = |url: &str| format!(r#"{{"code":"","output":{{"audio":{{"data":"","url":"{url}"}}}}}}"#);
        let oss = "dashscope-result-bj.oss-cn-beijing.aliyuncs.com/1d/x.wav?Expires=1&Signature=s";
        assert_eq!(bailian_audio_url(200, body(&format!("http://{oss}")).as_bytes()).unwrap(), format!("https://{oss}"));
        assert_eq!(bailian_audio_url(200, body(&format!("https://{oss}")).as_bytes()).unwrap(), format!("https://{oss}"));
        assert!(bailian_audio_url(200, body("ftp://x/y.wav").as_bytes()).unwrap_err().starts_with("cloud_tts:bad_response:"));
        assert!(bailian_audio_url(200, body("").as_bytes()).unwrap_err().starts_with("cloud_tts:bad_response:"));
    }

    #[test]
    fn bailian_joins_pieces_into_one_wav() {
        let joined = join_wavs(vec![wav(&[1, 2]), wav(&[3])]).unwrap();
        assert_eq!(stretch::parse_wav(&joined), Some((24_000, vec![1, 2, 3])));
        // 只有一段时不解析: 服务换了格式也照样交给播放器
        assert_eq!(join_wavs(vec![b"ID3".to_vec()]).unwrap(), b"ID3");
        assert!(join_wavs(vec![wav(&[1]), b"ID3".to_vec()]).unwrap_err().starts_with("cloud_tts:bad_response:"));
        let other_rate = stretch::write_wav(&[1], 16_000);
        assert!(join_wavs(vec![wav(&[1]), other_rate]).unwrap_err().starts_with("cloud_tts:bad_response:"));
    }

    #[tokio::test]
    async fn bailian_request_on_the_wire() {
        let audio = wav(&[7, -7, 300, -300]);
        let (base, seen, audio_seen) = serve_bailian(audio.clone()).await;
        let mut req = request("bailian");
        req.voice = "Cherry".into();
        req.model = Some("qwen3-tts-flash".into());
        req.rate = 1.0;
        assert_eq!(synthesize_at(&req, Some(&base), None).await.unwrap(), audio);

        let raw = seen.await.unwrap();
        assert!(raw.starts_with("POST /api/v1/services/aigc/multimodal-generation/generation "));
        assert!(raw.to_lowercase().contains("authorization: bearer secret-key"));
        assert!(!raw.to_lowercase().contains("x-dashscope-sse"));
        let json: Value = serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(json, json!({
            "model": "qwen3-tts-flash",
            "input": { "text": "夜色像一块墨布。", "voice": "Cherry", "language_type": "Chinese" },
        }));

        let download = audio_seen.await.unwrap();
        assert!(download.starts_with("GET /1d/ab/x.wav?Expires=1&Signature=sig "));
        assert!(!download.to_lowercase().contains("authorization"), "下载地址自带签名, 不把 Key 发给对象存储");
    }

    #[tokio::test]
    async fn mimo_request_and_local_speed() {
        let mut req = request("mimo");
        req.model = None;
        req.rate = 2.0;
        let data = base64::engine::general_purpose::STANDARD.encode(wav(&vec![1; 24000]));
        let reply = json!({"choices":[{"message":{"audio":{"data":data}}}]}).to_string();
        let (base, seen) = serve_once("200 OK", reply).await;
        let output = synthesize_at(&req, Some(&base), None).await.unwrap();
        let (hz, samples) = stretch::parse_wav(&output).unwrap();
        assert_eq!(hz, 24000);
        assert!((9600..14400).contains(&samples.len()));
        let raw = seen.await.unwrap();
        let (headers, body) = raw.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with("POST /v1/chat/completions "));
        assert!(headers.to_lowercase().contains("api-key: secret-key"));
        assert!(!body.contains(&req.api_key));
        let payload: Value = serde_json::from_str(body).unwrap();
        assert_eq!(payload["model"], "mimo-v2.5-tts");
        assert_eq!(payload["audio"]["voice"], req.voice);
        assert_eq!(payload["audio"]["format"], "mp3");
        assert_eq!(payload["messages"][1]["content"], req.text);
    }

    /// testdata/mimo-hello.mp3: MiMo reading the app's own preview sentence
    #[tokio::test]
    async fn mimo_mp3_passes_through_and_changes_speed() {
        let mp3 = include_bytes!("testdata/mimo-hello.mp3").to_vec();
        let data = base64::engine::general_purpose::STANDARD.encode(&mp3);
        let reply = json!({"choices":[{"message":{"audio":{"data":data}}}]}).to_string();
        let mut req = request("mimo");
        req.rate = 1.0;
        let (base, _) = serve_once("200 OK", reply.clone()).await;
        assert_eq!(synthesize_at(&req, Some(&base), None).await.unwrap(), mp3);
        let (hz, normal) = stretch::parse_wav(&mp3_to_wav(&mp3).unwrap()).unwrap();
        assert_eq!(hz, 24000);
        assert!((8..30).contains(&(normal.len() / 24000)), "{} samples", normal.len());
        assert!(normal.iter().any(|s| s.unsigned_abs() > 3000), "not silence");
        req.rate = 1.5;
        let (base, _) = serve_once("200 OK", reply).await;
        let (_, fast) = stretch::parse_wav(&synthesize_at(&req, Some(&base), None).await.unwrap()).unwrap();
        assert!((normal.len() as f32 / fast.len() as f32 - 1.5).abs() < 0.1);
        assert!(mp3_to_wav(b"\xff\xfb").is_none());
    }

    #[test]
    fn mimo_has_one_address_per_plan_and_cluster() {
        assert_eq!(mimo_host(None), "https://api.xiaomimimo.com");
        assert_eq!(mimo_host(Some("api")), "https://api.xiaomimimo.com");
        for region in ["cn", "sgp", "ams"] {
            assert_eq!(mimo_host(Some(region)), format!("https://token-plan-{region}.xiaomimimo.com"));
        }
    }

    /// 2026-12-26: a connection that dies halfway without an error must fail soon, so that the retry can start
    #[tokio::test]
    async fn silent_connection_fails_as_network_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await;
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n{").await.unwrap();
            tokio::time::sleep(Duration::from_secs(20)).await;
        });
        let started = std::time::Instant::now();
        let http = client(None, true, Duration::from_millis(300)).unwrap();
        let error = send(http.post(url), &json!({})).await.unwrap_err();
        assert!(error.starts_with("cloud_tts:network:"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
        server.abort();
    }

    #[tokio::test]
    async fn custom_rejects_unsafe_url_and_echoed_errors() {
        let mut req = request("custom");
        for url in ["http://example.org/audio/speech", "https://name:key@example.org/audio/speech", "https://example.org/audio/speech?key=x"] {
            req.endpoint = Some(url.into());
            assert!(custom_endpoint(&req).is_err());
        }
        req.endpoint = Some("https://example.org/v1/audio/speech".into());
        for (status, code) in [("200 OK", "bad_response"), ("403 Forbidden", "auth")] {
            let (base, seen) = serve_once(status, req.api_key.clone()).await;
            let error = synthesize_at(&req, Some(&base), None).await.unwrap_err();
            seen.await.unwrap();
            assert!(error.starts_with(&format!("cloud_tts:{code}:")));
            assert!(!error.contains(&req.api_key));
        }
    }

    #[tokio::test]
    async fn custom_openai_audio_speech_request() {
        let audio = wav(&[1, 2, 3]);
        let (base, seen) = serve_bytes("200 OK", audio.clone()).await;
        let mut req = request("custom");
        req.endpoint = Some("https://example.org/v1/audio/speech".into());
        req.model = Some("tts-1".into());
        req.voice = "alloy".into();
        assert_eq!(synthesize_at(&req, Some(&base), None).await.unwrap(), audio);
        let raw = seen.await.unwrap();
        assert!(raw.starts_with("POST /v1/audio/speech "));
        assert!(raw.to_lowercase().contains("authorization: bearer secret-key"));
        let json: Value = serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert!(!json.to_string().contains(&req.api_key));
        assert_eq!(json["input"], req.text);
        assert_eq!(json["speed"], req.rate);
        assert_eq!(json["model"], "tts-1");
        assert_eq!(json["voice"], "alloy");
        assert_eq!(json["response_format"], "wav");
    }

    #[tokio::test]
    async fn bailian_changes_speed_on_device() {
        let samples: Vec<i16> = (0..24_000).map(|i| ((i as f32 / 20.0).sin() * 8000.0) as i16).collect();
        let (base, seen, audio_seen) = serve_bailian(wav(&samples)).await;
        let mut req = request("bailian");
        req.rate = 2.0;
        let fast = synthesize_at(&req, Some(&base), None).await.unwrap();
        seen.await.unwrap();
        audio_seen.await.unwrap();
        let (rate, out) = stretch::parse_wav(&fast).unwrap();
        assert_eq!(rate, 24_000);
        assert!((out.len() as f32 / samples.len() as f32 - 0.5).abs() < 0.1, "2 倍速后约一半长: {}", out.len());
    }

    /// 2026-12-12 回顾: 百炼按字计费, 改语速 (本机变速) 不该再付一次钱 —— 第二次从缓存的原始音频变速, 不发请求
    #[tokio::test]
    async fn bailian_speed_change_reuses_the_downloaded_audio() {
        let dir = std::env::temp_dir().join(format!("lr-cloud-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let samples: Vec<i16> = (0..24_000).map(|i| ((i as f32 / 20.0).sin() * 8000.0) as i16).collect();
        let (base, seen, audio_seen) = serve_bailian(wav(&samples)).await;
        let mut req = request("bailian");
        req.rate = 1.0;
        let normal = synthesize_at(&req, Some(&base), Some(&dir)).await.unwrap();
        seen.await.unwrap();
        audio_seen.await.unwrap();
        // 服务已经关了 (只回一次): 换成 2 倍速仍然拿得到, 说明没有再请求
        req.rate = 2.0;
        let fast = synthesize_at(&req, Some("http://127.0.0.1:9"), Some(&dir)).await.unwrap();
        let (_, a) = stretch::parse_wav(&normal).unwrap();
        let (_, b) = stretch::parse_wav(&fast).unwrap();
        assert!((b.len() as f32 / a.len() as f32 - 0.5).abs() < 0.1, "{} vs {}", b.len(), a.len());
        // 换音色、换地域或改了文字都要重新合成
        req.voice = "Ethan".into();
        assert!(synthesize_at(&req, Some("http://127.0.0.1:9"), Some(&dir)).await.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn bailian_error_body_decides_the_class() {
        let body = r#"{"request_id":"r","code":"Arrearage","message":"Access denied, please make sure your account is in good standing."}"#;
        let (base, seen) = serve_once("400 Bad Request", body.into()).await;
        let error = synthesize_at(&request("bailian"), Some(&base), None).await.unwrap_err();
        seen.await.unwrap();
        assert!(error.starts_with("cloud_tts:quota:Arrearage "), "{error}");
        assert!(!error.contains("secret-key"));
    }

    #[tokio::test]
    async fn bailian_failed_download_is_retryable_and_hides_the_signed_url() {
        let (audio_base, audio_seen) = serve_once("403 Forbidden", "expired".into()).await;
        let reply = format!(r#"{{"code":"","output":{{"audio":{{"url":"{audio_base}/x.wav?Signature=topsecret"}}}}}}"#);
        let (base, seen) = serve_once("200 OK", reply).await;
        let error = synthesize_at(&request("bailian"), Some(&base), None).await.unwrap_err();
        seen.await.unwrap();
        audio_seen.await.unwrap();
        assert!(error.starts_with("cloud_tts:server:"), "{error}");
        assert!(!error.contains("topsecret"));
    }

    /// 真实接口 (要花钱, 默认不跑): 每个填了 Key 的地域合成一句, 写到临时目录, 只打印状态与字节数。
    /// BAILIAN_API_KEY_CN=… BAILIAN_API_KEY_INTL=… cargo test --lib -- --ignored --nocapture bailian_live
    #[tokio::test]
    #[ignore]
    async fn bailian_live() {
        let mut ran = 0;
        for (region, var) in [("cn", "BAILIAN_API_KEY_CN"), ("intl", "BAILIAN_API_KEY_INTL")] {
            let Ok(key) = std::env::var(var) else {
                println!("bailian {region}: 跳过 (没有设置 {var})");
                continue;
            };
            ran += 1;
            let mut req = request("bailian");
            req.api_key = key;
            req.voice = std::env::var("BAILIAN_VOICE").unwrap_or_else(|_| "Cherry".into());
            req.model = None;
            req.region = Some(region.into());
            req.rate = 1.0;
            req.proxy = std::env::var("BAILIAN_PROXY").ok();
            match synthesize_at(&req, None, None).await {
                Ok(audio) => {
                    let path = std::env::temp_dir().join(format!("lightread-bailian-{region}.wav"));
                    std::fs::write(&path, &audio).unwrap();
                    let parsed = stretch::parse_wav(&audio).map(|(rate, s)| format!("{rate} Hz, {:.1} 秒", s.len() as f32 / rate as f32));
                    println!("bailian {region}: 成功, {} 字节, {}, 已写入 {}", audio.len(), parsed.unwrap_or_else(|| "不是 16 位单声道 WAV".into()), path.display());
                }
                Err(error) => panic!("bailian {region}: 失败 {error}"),
            }
        }
        assert!(ran > 0, "至少设置 BAILIAN_API_KEY_CN 或 BAILIAN_API_KEY_INTL 之一");
    }

    #[tokio::test]
    async fn errors_never_contain_the_key() {
        let (base, seen) = serve_once("401 Unauthorized", "invalid".into()).await;
        let error = synthesize_at(&request("minimax"), Some(&base), None).await.unwrap_err();
        seen.await.unwrap();
        assert!(error.starts_with("cloud_tts:auth:"));
        assert!(!error.contains("secret-key"));
    }

    #[tokio::test]
    async fn missing_key_fails_before_any_request() {
        let mut req = request("doubao");
        req.api_key = "  ".into();
        let error = synthesize_at(&req, Some("http://127.0.0.1:9"), None).await.unwrap_err();
        assert!(error.starts_with("cloud_tts:missing_key:"));
    }
}
