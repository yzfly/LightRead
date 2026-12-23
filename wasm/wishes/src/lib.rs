//! One private conversation per wish. The host authenticates principals and commits
//! this transition only if the stored revision still matches the snapshot.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Actor {
    Reader,
    Agent,
    Admin,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Invite,
    Draft,
    Send,
    Confirm,
    Reply,
    Discard,
}

#[derive(Deserialize, Serialize, PartialEq, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
enum State {
    Waiting,
    Draft,
    Sent,
    More,
    Planned,
    Done,
}

#[derive(Deserialize, Serialize)]
struct Attachment {
    id: String,
    name: String,
    size: u32,
    #[serde(default, skip_serializing)]
    header: Vec<u8>,
}

impl Attachment {
    fn valid(&self) -> bool {
        let b = &self.header;
        let name = &self.name;
        if self.size == 0
            || name.len() > 200
            || name.starts_with('.')
            || name
                .chars()
                .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        {
            return false;
        }
        match name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            Some("png") => b.starts_with(b"\x89PNG\r\n\x1a\n"),
            Some("jpg" | "jpeg") => b.starts_with(&[255, 216, 255]),
            Some("webp") => b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP"),
            Some("zip") => b.starts_with(b"PK\x03\x04") || b.starts_with(b"PK\x05\x06"),
            _ => false,
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Message {
    author: String,
    text: String,
    at: u64,
    files: Vec<Attachment>,
}

#[derive(Deserialize, Serialize)]
struct Thread {
    state: State,
    messages: Vec<Message>,
    expires: Option<u64>,
}

#[derive(Deserialize)]
struct Command {
    actor: Actor,
    action: Action,
    now: u64,
    thread: Option<Thread>,
    parent: Option<Thread>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    files: Vec<Attachment>,
    status: Option<State>,
}

fn transition(c: Command) -> Result<Option<Thread>, &'static str> {
    use Action::*;
    use Actor::*;
    use State::{Done, More, Planned, Sent, Waiting};
    let mut thread = c.thread;
    let state = thread.as_ref().map(|t| t.state);
    let expired = thread
        .as_ref()
        .and_then(|t| t.expires)
        .is_some_and(|end| c.now >= end);
    let published = matches!(state, Some(Sent | More | Planned | Done));
    let mut messages = thread.take().map(|t| t.messages).unwrap_or_default();
    let (next, author, expires) = match (c.actor, c.action, state) {
        (Reader, Invite, None) => {
            return Ok(Some(Thread {
                state: Waiting,
                messages,
                expires: Some(c.now + 900_000),
            }))
        }
        (Reader, Discard, Some(Waiting | State::Draft)) => return Ok(None),
        (Agent, Draft, Some(Waiting)) if !expired => {
            (State::Draft, "agent", Some(c.now + 86_400_000))
        }
        (Reader, Confirm, Some(State::Draft)) if !expired => {
            // Confirmation covers exactly the attachments delivered with this draft.
            let mut msg = messages.pop().ok_or("conflict")?;
            msg.text = checked_text(&c.text)?;
            msg.at = c.now;
            let mut history = match c.parent {
                Some(t) if t.expires.is_none() => t.messages,
                Some(_) => return Err("conflict"),
                None => Vec::new(),
            };
            if history.len() >= 64 {
                return Err("thread_full");
            }
            history.push(msg);
            return Ok(Some(Thread {
                state: Sent,
                messages: history,
                expires: None,
            }));
        }
        (Reader, Send, None) => (Sent, "reader", None),
        (Reader, Reply, _) if published => (Sent, "reader", None),
        (Admin, Reply, _) if published => match c.status {
            Some(s @ (More | Planned | Done)) => (s, "admin", None),
            _ => return Err("invalid_status"),
        },
        _ => return Err("conflict"),
    };
    if messages.len() >= 64 {
        return Err("thread_full");
    }
    if c.files.len() > 3
        || c.files.iter().map(|f| u64::from(f.size)).sum::<u64>() > 8 * 1024 * 1024
        || !c.files.iter().all(Attachment::valid)
    {
        return Err("invalid_file");
    }
    messages.push(Message {
        author: author.into(),
        text: checked_text(&c.text)?,
        at: c.now,
        files: c.files,
    });
    Ok(Some(Thread {
        state: next,
        messages,
        expires,
    }))
}

fn checked_text(text: &str) -> Result<String, &'static str> {
    let s = text.trim();
    if s.is_empty() || s.encode_utf16().count() > 4000 || s.contains('\0') {
        return Err("invalid_text");
    }
    Ok(s.into())
}

#[cfg(target_arch = "wasm32")]
mod worker {
    use super::*;
    use std::cell::RefCell;
    // One synchronous call per instance, no pointers across requests.
    thread_local! { static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

    #[no_mangle]
    pub extern "C" fn reserve(len: usize) -> *mut u8 {
        BUFFER.with_borrow_mut(|buf| {
            buf.resize(len, 0);
            buf.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn apply() -> usize {
        BUFFER.with_borrow_mut(|buf| {
            let result = serde_json::from_slice::<Command>(buf)
                .map_err(|_| "invalid_input")
                .and_then(transition);
            *buf = serde_json::to_vec(&result).unwrap();
            buf.len()
        })
    }
    #[no_mangle]
    pub extern "C" fn output() -> *const u8 {
        BUFFER.with_borrow(|buf| buf.as_ptr())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn apply(input: Value) -> Value {
        serde_json::to_value(transition(serde_json::from_value(input).unwrap())).unwrap()
    }
    #[test]
    fn grant_cannot_publish_or_write_twice() {
        let waiting = apply(json!({"actor":"reader","action":"invite","now":0}))["Ok"].clone();
        for (actor, action, now) in [
            ("agent", "send", 1),
            ("reader", "confirm", 1),
            ("admin", "reply", 1),
            ("agent", "draft", 900000),
        ] {
            assert_eq!(
                apply(json!({"actor":actor,"action":action,"now":now,"thread":waiting,"text":"x"}))
                    ["Err"],
                "conflict"
            );
        }
        let draft = apply(
            json!({"actor":"agent","action":"draft","now":1,"thread":waiting,"text":"original"}),
        )["Ok"]
            .clone();
        assert_eq!(
            apply(json!({"actor":"agent","action":"draft","now":2,"thread":draft,"text":"again"}))
                ["Err"],
            "conflict"
        );
        let sent = apply(
            json!({"actor":"reader","action":"confirm","now":3,"thread":draft,"text":"edited"}),
        );
        assert_eq!(sent["Ok"]["messages"][0]["text"], "edited");
        assert_eq!(sent["Ok"]["state"], "sent");
    }
    #[test]
    fn rejects_disguised_files() {
        for name in ["../a.zip", "a.png", "a.js"] {
            assert_eq!(
                apply(
                    json!({"actor":"reader","action":"send","now":1,"text":"x","files":[{"id":"1","name":name,"size":4,"header":[80,75,3,4]}]})
                )["Err"],
                "invalid_file"
            );
        }
    }
}
