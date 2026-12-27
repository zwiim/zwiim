//! What Claude is writing into a file, while it writes it.
//!
//! claude-agent-acp passes an edit's input on once a field of it is whole, so
//! the new text comes only when all of it is there. The raw SDK messages it
//! mirrors (`_claude/sdkMessage`) carry the input as the model produces it:
//! JSON, in pieces cut anywhere. [`ClaudeWriting`] reads the file, the text to
//! replace and the new text so far out of them.
//!
//! It is a preview: nothing is stored, and what is written in the end comes
//! with the tool call and from the disk, as for every agent.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::types::AcpEvent;

/// The least time between two events for one edit.
const EVERY: Duration = Duration::from_millis(100);
/// An input larger than this is not previewed past it.
const MOST: usize = 512 * 1024;

/// The tools previewed, the field with the new text, and whether the file is
/// changed in place (`old_string`) or written whole.
fn field_of(tool: &str) -> Option<(&'static str, bool)> {
    match tool {
        "Edit" => Some(("new_string", true)),
        "Write" => Some(("content", false)),
        _ => None,
    }
}

#[derive(Debug)]
struct Input {
    tool_call_id: String,
    field: &'static str,
    in_place: bool,
    json: String,
    /// Bytes of the new text already told; `None` before the first event.
    told: Option<usize>,
    last: Option<Instant>,
}

/// The edits being written on one connection, by the message they are in (its
/// sub-agent's tool call, or none) and their place in it.
#[derive(Debug, Default)]
pub struct ClaudeWriting {
    inputs: HashMap<(Option<String>, u64), Input>,
}

/// Whether `message` can say anything here: checked before any lock is taken,
/// as one comes with every word.
pub fn is_input(message: &Value) -> bool {
    let Some(event) = stream_event(message) else {
        return false;
    };
    match event["type"].as_str() {
        Some("content_block_start") => event["content_block"]["type"] == "tool_use",
        Some("content_block_delta") => event["delta"]["type"] == "input_json_delta",
        Some("content_block_stop" | "message_start") => true,
        _ => false,
    }
}

fn stream_event(message: &Value) -> Option<&Value> {
    (message["type"] == "stream_event").then(|| &message["event"])
}

impl ClaudeWriting {
    /// What `message` adds to an edit, when it is time to tell.
    pub fn read(&mut self, message: &Value, now: Instant) -> Option<AcpEvent> {
        let event = stream_event(message)?;
        let lane = message["parent_tool_use_id"].as_str().map(str::to_string);
        if event["type"] == "message_start" {
            // What an earlier message left unfinished never will be.
            self.inputs.retain(|(of, _), _| *of != lane);
            return None;
        }
        let key = (lane, event["index"].as_u64()?);
        match event["type"].as_str()? {
            "content_block_start" => {
                let block = &event["content_block"];
                let (field, in_place) = field_of(block["name"].as_str()?)?;
                self.inputs.insert(
                    key,
                    Input {
                        tool_call_id: block["id"].as_str()?.to_string(),
                        field,
                        in_place,
                        json: String::new(),
                        told: None,
                        last: None,
                    },
                );
                None
            }
            "content_block_delta" => {
                let input = self.inputs.get_mut(&key)?;
                input.json.push_str(event["delta"]["partial_json"].as_str()?);
                if input.json.len() > MOST {
                    self.inputs.remove(&key);
                    return None;
                }
                if input.last.is_some_and(|last| now.duration_since(last) < EVERY) {
                    return None;
                }
                input.tell(now)
            }
            "content_block_stop" => self.inputs.remove(&key)?.tell(now),
            _ => None,
        }
    }
}

impl Input {
    fn tell(&mut self, now: Instant) -> Option<AcpEvent> {
        let fields = strings(&self.json);
        let whole = |name: &str| {
            fields
                .iter()
                .find(|(key, _, whole)| key == name && *whole)
                .map(|(_, text, _)| text.clone())
        };
        let path = whole("file_path")?;
        let old_text = match self.in_place {
            true => Some(whole("old_string")?),
            false => None,
        };
        let (_, text, _) = fields.iter().find(|(key, ..)| key == self.field)?;
        let from = self.told.unwrap_or(0);
        let append = text.get(from..)?.to_string();
        let start = self.told.is_none();
        if append.is_empty() && !start {
            return None;
        }
        self.told = Some(text.len());
        self.last = Some(now);
        Some(AcpEvent::Writing {
            tool_call_id: self.tool_call_id.clone(),
            path,
            start,
            old_text: old_text.filter(|_| start),
            append,
        })
    }
}

/// The string fields of the object `json` begins, however far it goes:
/// `(name, text, whole)`. Text ends before an escape that is cut short.
fn strings(json: &str) -> Vec<(String, String, bool)> {
    let bytes = json.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    let mut depth = 0usize;
    let mut name: Option<String> = None;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                let (text, end) = string_at(json, at + 1);
                if depth == 1 {
                    match (name.take(), end) {
                        (Some(key), end) => out.push((key, text, end.is_some())),
                        (None, Some(end)) if rest_is_colon(bytes, end) => name = Some(text),
                        _ => {}
                    }
                }
                match end {
                    Some(end) => at = end,
                    None => break,
                }
                continue;
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth = depth.saturating_sub(1),
            b',' if depth == 1 => name = None,
            _ => {}
        }
        at += 1;
    }
    out
}

/// A name is followed by its colon; one not there yet is no name yet.
fn rest_is_colon(bytes: &[u8], from: usize) -> bool {
    bytes[from..]
        .iter()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|b| *b == b':')
}

/// The JSON string whose text begins at `from`, and where it ends; `None`
/// when it is cut short.
fn string_at(json: &str, from: usize) -> (String, Option<usize>) {
    let bytes = json.as_bytes();
    let mut end = from;
    // The last place the text can be cut at.
    let mut safe = from;
    while end < bytes.len() {
        match bytes[end] {
            b'"' => return (decoded(&json[from..end]), Some(end + 1)),
            b'\\' => {
                let len = match bytes.get(end + 1) {
                    None => break,
                    Some(b'u') => 6,
                    Some(_) => 2,
                };
                if end + len > bytes.len() {
                    break;
                }
                // The first half of a pair waits for the second.
                let half = len == 6 && matches!(&bytes[end + 2..end + 4], [b'd' | b'D', b'8'..=b'9' | b'a'..=b'b' | b'A'..=b'B']);
                end += len;
                if !half {
                    safe = end;
                }
            }
            _ => {
                end += 1;
                safe = end;
            }
        }
    }
    (decoded(&json[from..safe]), None)
}

fn decoded(raw: &str) -> String {
    serde_json::from_str(&format!("\"{raw}\"")).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(event: Value) -> Value {
        json!({ "type": "stream_event", "parent_tool_use_id": null, "event": event })
    }
    fn begin(index: u64, name: &str) -> Value {
        event(json!({ "type": "content_block_start", "index": index,
            "content_block": { "type": "tool_use", "id": format!("t{index}"), "name": name, "input": {} } }))
    }
    fn piece(index: u64, text: &str) -> Value {
        event(json!({ "type": "content_block_delta", "index": index,
            "delta": { "type": "input_json_delta", "partial_json": text } }))
    }

    /// Feed `input` in pieces of `size` characters, each when it is time.
    fn told(tool: &str, input: &str, size: usize) -> Vec<AcpEvent> {
        let mut writing = ClaudeWriting::default();
        let mut now = Instant::now();
        let mut out = Vec::new();
        let chars: Vec<char> = input.chars().collect();
        let pieces = chars.chunks(size).map(|c| piece(1, &c.iter().collect::<String>()));
        let stop = event(json!({ "type": "content_block_stop", "index": 1 }));
        for message in [begin(1, tool)].into_iter().chain(pieces).chain([stop]) {
            assert!(is_input(&message));
            now += EVERY;
            out.extend(writing.read(&message, now));
        }
        assert!(writing.inputs.is_empty());
        out
    }

    fn joined(events: &[AcpEvent]) -> (String, Option<String>, String) {
        let mut all = String::new();
        let mut first = None;
        for (n, e) in events.iter().enumerate() {
            let AcpEvent::Writing { path, start, old_text, append, .. } = e else {
                panic!("{e:?}")
            };
            assert_eq!(*start, n == 0);
            first.get_or_insert((path.clone(), old_text.clone()));
            all.push_str(append);
        }
        let (path, old) = first.expect("an event");
        (path, old, all)
    }

    #[test]
    fn a_string_cut_anywhere_is_read_so_far() {
        let old = "a \"quoted\"\n\tline \\ {";
        let new = "é 😀 \"x\": [1],\n\u{1}end\\";
        for ascii in [false, true] {
            // In the order the model writes them.
            let mut input = format!(r#"{{"file_path":"/w/a.ts","old_string":{},"new_string":{}}}"#, json!(old), json!(new));
            if ascii {
                input = input.replace('é', "\\u00e9").replace('😀', "\\ud83d\\ude00");
            }
            for size in 1..12 {
                let events = told("Edit", &input, size);
                assert_eq!(joined(&events), ("/w/a.ts".into(), Some(old.into()), new.into()), "{size}");
                assert!(size > 3 || events.len() > 3);
            }
        }
    }

    #[test]
    fn a_written_file_has_no_old_text_and_fields_come_in_any_order() {
        let input = r#"{"content":"one\ntwo\n","file_path":"/w/b.ts"}"#;
        assert_eq!(joined(&told("Write", input, 4)), ("/w/b.ts".into(), None, "one\ntwo\n".into()));
        let input = r#"{"replace_all": true, "x": {"new_string": "no"}, "file_path": "/w/b.ts", "new_string": "", "old_string": "gone"}"#;
        assert_eq!(joined(&told("Edit", input, 5)), ("/w/b.ts".into(), Some("gone".into()), String::new()));
    }

    #[test]
    fn other_tools_say_nothing() {
        assert!(told("Bash", r#"{"command":"sed -i s/a/b/ a.ts","file_path":"/w/a.ts","content":"x"}"#, 3).is_empty());
        for other in [
            json!({ "type": "assistant", "message": {} }),
            event(json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "hi" } })),
            event(json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text" } })),
            json!({}),
            Value::Null,
        ] {
            assert!(!is_input(&other), "{other}");
        }
    }

    #[test]
    fn it_tells_no_more_often_than_it_may_and_ends_with_all_of_it() {
        let mut writing = ClaudeWriting::default();
        let now = Instant::now();
        let mut events: Vec<AcpEvent> = Vec::new();
        writing.read(&begin(1, "Write"), now);
        events.extend(writing.read(&piece(1, r#"{"file_path":"/a","content":"0"#), now));
        for n in 1..100 {
            events.extend(writing.read(&piece(1, &n.to_string()), now + Duration::from_millis(n * 3)));
        }
        events.extend(writing.read(&event(json!({ "type": "content_block_stop", "index": 1 })), now + Duration::from_millis(301)));
        assert!((3..=5).contains(&events.len()), "{}", events.len());
        let expected: String = (0..100).map(|n| n.to_string()).collect();
        assert_eq!(joined(&events).2, expected);
    }

    #[test]
    fn two_agents_writing_at_once_are_told_apart() {
        let mut writing = ClaudeWriting::default();
        let now = Instant::now();
        let sub = |mut m: Value| {
            m["parent_tool_use_id"] = json!("task");
            m
        };
        writing.read(&begin(1, "Write"), now);
        writing.read(&sub(begin(1, "Write")), now);
        let one = writing.read(&piece(1, r#"{"file_path":"/a","content":"A"#), now);
        let two = writing.read(&sub(piece(1, r#"{"file_path":"/b","content":"B"#)), now);
        assert_eq!(joined(&[one.unwrap()]).0, "/a");
        assert_eq!(joined(&[two.unwrap()]).0, "/b");
        // A new message of one leaves the other's alone.
        writing.read(&event(json!({ "type": "message_start" })), now);
        assert_eq!(writing.inputs.len(), 1);
    }
}
