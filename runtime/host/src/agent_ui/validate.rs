//! Checks an agent's `show_ui` call against A2UI 1.0 and Zwiim's catalog
//! (design §6.2, §6.3) before anything is kept or shown. Every mistake is
//! reported, in A2UI's validation error format, so the agent can fix them
//! all in one more call.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use super::catalog::{self, Kind};
use super::{calc, A2uiError, CATALOG_ID};

/// The most one call may carry, as JSON.
pub const MAX_CALL_BYTES: usize = 256 * 1024;
/// The most components one surface holds.
pub const MAX_COMPONENTS: usize = 300;
/// The most messages one call carries.
pub const MAX_MESSAGES: usize = 20;
/// The most rows one `series` makes.
pub const MAX_SERIES: u64 = 1000;
/// How deep `@call`s nest in one value (A2UI's maximum evaluation depth).
pub const MAX_CALL_DEPTH: usize = 8;
/// The messages an envelope may hold.
const MESSAGE_KINDS: &[&str] = &[
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
];
/// The longest `regex` pattern a surface may hold.
const MAX_PATTERN: usize = 200;
/// The most errors one answer lists.
const MAX_ERRORS: usize = 20;
const MAX_TITLE: usize = 80;
const MAX_SURFACE_ID: usize = 100;

/// What a valid call does, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    Create {
        surface_id: String,
        components: Vec<Value>,
        data_model: Value,
    },
    /// The update envelopes, as sent, for one surface.
    Update {
        surface_id: String,
        messages: Vec<Value>,
    },
    Delete {
        surface_id: String,
    },
}

/// Checks `show_ui`'s arguments. `existing` holds this chat's kept
/// surfaces' components by `surfaceId`; a surface not in it isn't this
/// chat's.
pub fn validate(
    args: &Value,
    existing: &HashMap<String, Value>,
) -> Result<Vec<Change>, Vec<A2uiError>> {
    let mut check = Check::default();
    check.call(args, existing);
    if check.errors.is_empty() {
        Ok(check.changes)
    } else {
        check.errors.truncate(MAX_ERRORS);
        Err(check.errors)
    }
}

/// `base` with `key` appended as a JSON Pointer token.
fn at(base: &str, key: impl std::fmt::Display) -> String {
    format!(
        "{base}/{}",
        key.to_string().replace('~', "~0").replace('/', "~1")
    )
}

/// Whether `pointer` is a JSON Pointer, absolute or relative to a template item.
fn is_pointer(pointer: &str) -> bool {
    let mut chars = pointer.chars();
    while let Some(c) = chars.next() {
        if c == '~' && !matches!(chars.next(), Some('0' | '1')) {
            return false;
        }
    }
    true
}

/// The component ids a component refers to, each with the pointer (below
/// the component) of the reference.
fn references(component: &Value) -> Vec<(String, String)> {
    let Some(spec) = component["component"].as_str().and_then(catalog::component) else {
        return Vec::new();
    };
    let mut refs = Vec::new();
    for prop in spec.props {
        let value = &component[prop.name];
        let here = at("", prop.name);
        match prop.kind {
            Kind::Child => {
                if let Some(id) = value.as_str() {
                    refs.push((id.to_string(), here));
                }
            }
            Kind::Children => match value {
                Value::Array(ids) => {
                    for (i, id) in ids.iter().enumerate() {
                        if let Some(id) = id.as_str() {
                            refs.push((id.to_string(), at(&here, i)));
                        }
                    }
                }
                Value::Object(template) => {
                    if let Some(id) = template.get("componentId").and_then(Value::as_str) {
                        refs.push((id.to_string(), at(&here, "componentId")));
                    }
                }
                _ => {}
            },
            Kind::Tabs => {
                for (i, tab) in value.as_array().into_iter().flatten().enumerate() {
                    if let Some(id) = tab["child"].as_str() {
                        refs.push((id.to_string(), at(&at(&here, i), "child")));
                    }
                }
            }
            _ => {}
        }
    }
    refs
}

#[derive(Default)]
struct Check {
    errors: Vec<A2uiError>,
    changes: Vec<Change>,
    /// The surface the message being checked is about.
    surface: String,
}

impl Check {
    fn fail(&mut self, path: &str, message: impl Into<String>) {
        self.errors.push(A2uiError {
            code: "VALIDATION_FAILED",
            surface_id: self.surface.clone(),
            path: path.to_string(),
            message: message.into(),
        });
    }

    fn call(&mut self, args: &Value, existing: &HashMap<String, Value>) {
        let Some(obj) = args.as_object() else {
            return self.fail("", "show_ui takes an object with title and messages.");
        };
        match obj.get("title").and_then(Value::as_str).map(str::trim) {
            Some(title) if !title.is_empty() && title.chars().count() <= MAX_TITLE => {}
            _ => self.fail(
                "/title",
                format!("title is a short name for the UI, 1 to {MAX_TITLE} characters."),
            ),
        }
        if serde_json::to_vec(args).map_or(0, |b| b.len()) > MAX_CALL_BYTES {
            return self.fail(
                "/messages",
                "This call is over 256 KiB; send a smaller surface, with data the UI works out itself.",
            );
        }
        let messages = match obj.get("messages").and_then(Value::as_array) {
            Some(m) if !m.is_empty() && m.len() <= MAX_MESSAGES => m,
            _ => {
                return self.fail(
                    "/messages",
                    format!("messages is a list of 1 to {MAX_MESSAGES} A2UI 1.0 envelopes."),
                )
            }
        };
        let mut known: HashMap<String, Vec<Value>> = existing
            .iter()
            .map(|(id, c)| (id.clone(), c.as_array().cloned().unwrap_or_default()))
            .collect();
        for (i, message) in messages.iter().enumerate() {
            self.message(message, &at("/messages", i), &mut known);
        }
    }

    fn message(&mut self, message: &Value, base: &str, known: &mut HashMap<String, Vec<Value>>) {
        self.surface.clear();
        let Some(envelope) = message.as_object() else {
            return self.fail(
                base,
                "Each message is an object: {\"version\": \"1.0\", <one message>}.",
            );
        };
        if envelope.get("version").and_then(Value::as_str) != Some("1.0") {
            self.fail(&at(base, "version"), "version must be \"1.0\".");
        }
        let kinds: Vec<&String> = envelope.keys().filter(|k| *k != "version").collect();
        let [kind] = kinds.as_slice() else {
            return self.fail(
                base,
                "An envelope holds version and exactly one of createSurface, updateComponents, updateDataModel, deleteSurface.",
            );
        };
        let path = at(base, kind);
        if !MESSAGE_KINDS.contains(&kind.as_str()) {
            return self.fail(
                &path,
                format!(
                    "{kind} isn't an A2UI 1.0 message; use one of {}.",
                    MESSAGE_KINDS.join(", ")
                ),
            );
        }
        let Some(body) = envelope[kind.as_str()].as_object() else {
            return self.fail(&path, format!("{kind} is an object."));
        };
        let surface_id = body.get("surfaceId").and_then(Value::as_str).unwrap_or("");
        self.surface = surface_id.to_string();
        if surface_id.is_empty() || surface_id.len() > MAX_SURFACE_ID {
            return self.fail(
                &at(&path, "surfaceId"),
                "surfaceId is a short id you pick, like \"sip\".",
            );
        }
        let before = self.errors.len();
        match kind.as_str() {
            "createSurface" => {
                self.only(
                    body,
                    &path,
                    &["surfaceId", "catalogId", "components", "dataModel"],
                );
                if known.contains_key(surface_id) {
                    self.errors.push(A2uiError {
                        code: "INTEGRITY_ERROR",
                        surface_id: surface_id.to_string(),
                        path: at(&path, "surfaceId"),
                        message: format!(
                            "Surface {surface_id} already exists in this chat; update it, or delete it first."
                        ),
                    });
                }
                if body.get("catalogId").and_then(Value::as_str) != Some(CATALOG_ID) {
                    self.fail(
                        &at(&path, "catalogId"),
                        format!("catalogId must be \"{CATALOG_ID}\"."),
                    );
                }
                let Some(components) = body.get("components").and_then(Value::as_array) else {
                    return self.fail(
                        &at(&path, "components"),
                        "A new surface carries its components inline.",
                    );
                };
                self.components(&at(&path, "components"), components, &[]);
                if self.errors.len() == before {
                    known.insert(surface_id.to_string(), components.clone());
                    self.changes.push(Change::Create {
                        surface_id: surface_id.to_string(),
                        components: components.clone(),
                        data_model: body
                            .get("dataModel")
                            .cloned()
                            .unwrap_or(Value::Object(Map::new())),
                    });
                }
            }
            "updateComponents" => {
                self.only(body, &path, &["surfaceId", "components"]);
                let Some(kept) = self.kept(known, surface_id, &path) else {
                    return;
                };
                let Some(components) = body.get("components").and_then(Value::as_array) else {
                    return self.fail(&at(&path, "components"), "components is a list.");
                };
                self.components(&at(&path, "components"), components, &kept);
                if self.errors.len() == before {
                    let mut merged = kept;
                    for c in components {
                        match merged.iter_mut().find(|k| k["id"] == c["id"]) {
                            Some(slot) => *slot = c.clone(),
                            None => merged.push(c.clone()),
                        }
                    }
                    known.insert(surface_id.to_string(), merged);
                    self.update(surface_id, message);
                }
            }
            "updateDataModel" => {
                self.only(body, &path, &["surfaceId", "path", "value"]);
                if self.kept(known, surface_id, &path).is_none() {
                    return;
                }
                if let Some(pointer) = body.get("path") {
                    if !pointer
                        .as_str()
                        .is_some_and(|p| p.is_empty() || (p.starts_with('/') && is_pointer(p)))
                    {
                        self.fail(
                            &at(&path, "path"),
                            "path is a JSON Pointer such as \"/rate\".",
                        );
                    }
                }
                if self.errors.len() == before {
                    self.update(surface_id, message);
                }
            }
            "deleteSurface" => {
                self.only(body, &path, &["surfaceId"]);
                if self.kept(known, surface_id, &path).is_some() && self.errors.len() == before {
                    known.remove(surface_id);
                    self.changes.push(Change::Delete {
                        surface_id: surface_id.to_string(),
                    });
                }
            }
            _ => unreachable!("checked against MESSAGE_KINDS"),
        }
    }

    /// The kept components of `surface_id`, or an error at its `surfaceId`.
    fn kept(
        &mut self,
        known: &HashMap<String, Vec<Value>>,
        surface_id: &str,
        path: &str,
    ) -> Option<Vec<Value>> {
        let kept = known.get(surface_id).cloned();
        if kept.is_none() {
            self.fail(
                &at(path, "surfaceId"),
                format!(
                    "This chat has no surface {surface_id}; create it with createSurface first."
                ),
            );
        }
        kept
    }

    /// Joins an update to the previous one when it is for the same surface.
    fn update(&mut self, surface_id: &str, message: &Value) {
        if let Some(Change::Update {
            surface_id: last,
            messages,
        }) = self.changes.last_mut()
        {
            if last == surface_id {
                messages.push(message.clone());
                return;
            }
        }
        self.changes.push(Change::Update {
            surface_id: surface_id.to_string(),
            messages: vec![message.clone()],
        });
    }

    fn only(&mut self, body: &Map<String, Value>, path: &str, allowed: &[&str]) {
        for key in body.keys() {
            if !allowed.contains(&key.as_str()) {
                self.fail(
                    &at(path, key),
                    format!(
                        "{key} isn't part of this message; it takes {}.",
                        allowed.join(", ")
                    ),
                );
            }
        }
    }

    /// Checks `components` (at `path`), added to `kept` when updating.
    fn components(&mut self, path: &str, components: &[Value], kept: &[Value]) {
        let mut merged: HashMap<String, &Value> = kept
            .iter()
            .filter_map(|c| Some((c["id"].as_str()?.to_string(), c)))
            .collect();
        // Which of the merged components came in this message, by index.
        let mut fresh: HashMap<String, usize> = HashMap::new();
        for (j, c) in components.iter().enumerate() {
            let here = at(path, j);
            self.component(c, &here);
            if let Some(id) = c["id"].as_str().filter(|id| !id.is_empty()) {
                if fresh.insert(id.to_string(), j).is_some() {
                    self.fail(
                        &at(&here, "id"),
                        format!("Another component already has id {id}."),
                    );
                }
                merged.insert(id.to_string(), c);
            }
        }
        if merged.len() > MAX_COMPONENTS {
            return self.fail(
                path,
                format!(
                    "A surface has at most {MAX_COMPONENTS} components; this one has {}.",
                    merged.len()
                ),
            );
        }
        if !merged.contains_key("root") {
            return self.fail(
                path,
                "A surface needs a component with id \"root\", drawn first.",
            );
        }
        let edges: HashMap<&str, Vec<(String, String)>> = merged
            .iter()
            .map(|(id, c)| (id.as_str(), references(c)))
            .collect();
        for (id, refs) in &edges {
            let Some(&j) = fresh.get(*id) else { continue };
            for (target, rel) in refs {
                if !merged.contains_key(target) {
                    self.fail(
                        &format!("{}{rel}", at(path, j)),
                        format!("No component has id {target}."),
                    );
                }
            }
        }
        // A loop: a reference back to a component still being walked.
        let mut done: HashSet<&str> = HashSet::new();
        let mut order: Vec<&str> = vec!["root"];
        let mut rest: Vec<&str> = edges.keys().copied().filter(|id| *id != "root").collect();
        rest.sort_unstable();
        order.extend(rest);
        for start in order {
            if done.contains(start) {
                continue;
            }
            let mut walking: Vec<&str> = Vec::new();
            if let Some((from, rel)) = find_loop(start, &edges, &mut walking, &mut done) {
                let where_ = match fresh.get(from) {
                    Some(&j) => format!("{}{rel}", at(path, j)),
                    None => path.to_string(),
                };
                return self.fail(&where_, "Components refer to each other in a loop.");
            }
        }
    }

    fn component(&mut self, c: &Value, path: &str) {
        let Some(obj) = c.as_object() else {
            return self.fail(path, "A component is an object with id and component.");
        };
        if !obj
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| !id.is_empty())
        {
            self.fail(&at(path, "id"), "A component needs an id.");
        }
        let name = obj.get("component").and_then(Value::as_str).unwrap_or("");
        let Some(spec) = catalog::component(name) else {
            let names: Vec<&str> = catalog::COMPONENTS.iter().map(|c| c.name).collect();
            return self.fail(
                &at(path, "component"),
                format!(
                    "{name:?} isn't an Agent UI component; use one of {}.",
                    names.join(", ")
                ),
            );
        };
        for (key, value) in obj {
            if key == "id" || key == "component" {
                continue;
            }
            let here = at(path, key);
            if key == "@checks" {
                if spec.checkable {
                    self.checks(value, &here);
                } else {
                    self.fail(&here, format!("{name} takes no @checks."));
                }
                continue;
            }
            match spec
                .props
                .iter()
                .chain(catalog::COMMON)
                .find(|p| p.name == key)
            {
                Some(prop) => self.kind(prop.kind, value, &here, key),
                None => {
                    let props: Vec<&str> = spec.props.iter().map(|p| p.name).collect();
                    self.fail(
                        &here,
                        format!("{name} has no prop {key}; it takes {}.", props.join(", ")),
                    );
                }
            }
        }
        for prop in spec.props.iter().filter(|p| p.required) {
            if !obj.contains_key(prop.name) {
                self.fail(&at(path, prop.name), format!("{name} needs {}.", prop.name));
            }
        }
        // A dropdown holds one choice; the person couldn't see or keep a second.
        if name == "ChoicePicker"
            && obj.get("displayStyle").and_then(Value::as_str) == Some("dropdown")
            && obj.get("variant").and_then(Value::as_str) != Some("mutuallyExclusive")
        {
            self.fail(
                &at(path, "displayStyle"),
                "A dropdown is one choice: set variant mutuallyExclusive, or use chips or checkbox.",
            );
        }
    }

    fn checks(&mut self, value: &Value, path: &str) {
        let Some(list) = value.as_array() else {
            return self.fail(path, "@checks is a list of {condition, message}.");
        };
        for (i, check) in list.iter().enumerate() {
            let here = at(path, i);
            match check.as_object() {
                Some(c) if c.contains_key("condition") && c.contains_key("message") => {
                    self.dynamic(&c["condition"], &at(&here, "condition"), 0, false);
                    self.dynamic(&c["message"], &at(&here, "message"), 0, false);
                }
                _ => self.fail(&here, "A check is {condition, message}."),
            }
        }
    }

    fn kind(&mut self, kind: Kind, value: &Value, path: &str, name: &str) {
        let ok = match kind {
            Kind::Str => value.is_string(),
            Kind::Num => value.is_number(),
            Kind::Int => value.is_u64() || value.is_i64(),
            Kind::Bool => value.is_boolean(),
            Kind::Enum(options) => value.as_str().is_some_and(|v| options.contains(&v)),
            Kind::Dynamic | Kind::Any => {
                return self.dynamic(value, path, 0, false);
            }
            Kind::Child => value.as_str().is_some_and(|id| !id.is_empty()),
            Kind::Children => {
                return self.children(value, path);
            }
            Kind::Action => {
                return self.action(value, path);
            }
            Kind::Tabs => {
                return self.list_of(
                    value,
                    path,
                    &[("title", true), ("child", true)],
                    |check, key, v, here| {
                        if key == "child" && !v.is_string() {
                            check.fail(here, "child is a component id.");
                        } else if key == "title" {
                            check.dynamic(v, here, 0, false);
                        }
                    },
                );
            }
            Kind::Options => {
                return self.list_of(
                    value,
                    path,
                    &[("label", true), ("value", true)],
                    |check, key, v, here| {
                        if key == "value" && !v.is_string() {
                            check.fail(here, "An option's value is a string.");
                        } else if key == "label" {
                            check.dynamic(v, here, 0, false);
                        }
                    },
                );
            }
            Kind::Columns => {
                return self.list_of(
                    value,
                    path,
                    &[("field", true), ("label", false), ("format", false)],
                    |check, key, v, here| {
                        let ok = match key {
                            "format" => v
                                .as_str()
                                .is_some_and(|f| ["text", "number", "currency", "percent"].contains(&f)),
                            _ => v.is_string(),
                        };
                        if !ok {
                            check.fail(here, format!("A column's {key} is a string (format: text, number, currency or percent)."));
                        }
                    },
                );
            }
            Kind::ChartSeries => {
                if value.as_array().is_some_and(Vec::is_empty) {
                    return self.fail(path, "series lists at least one {field, label?}.");
                }
                return self.list_of(
                    value,
                    path,
                    &[("field", true), ("label", false)],
                    |check, key, v, here| {
                        if !v.is_string() {
                            check.fail(here, format!("A series' {key} is a string."));
                        }
                    },
                );
            }
        };
        if !ok {
            let want = match kind {
                Kind::Str => "a string".to_string(),
                Kind::Num => "a number".to_string(),
                Kind::Int => "a whole number".to_string(),
                Kind::Bool => "true or false".to_string(),
                Kind::Enum(options) => format!("one of {}", options.join(", ")),
                _ => "a component id".to_string(),
            };
            self.fail(path, format!("{name} must be {want}."));
        }
    }

    /// A list of objects with these keys (required or not) and no others.
    fn list_of(
        &mut self,
        value: &Value,
        path: &str,
        keys: &[(&str, bool)],
        mut each: impl FnMut(&mut Self, &str, &Value, &str),
    ) {
        let Some(list) = value.as_array() else {
            return self.fail(path, "This prop is a list.");
        };
        let names: Vec<&str> = keys.iter().map(|(k, _)| *k).collect();
        for (i, item) in list.iter().enumerate() {
            let here = at(path, i);
            let Some(obj) = item.as_object() else {
                self.fail(&here, format!("Each item is {{{}}}.", names.join(", ")));
                continue;
            };
            for (key, v) in obj {
                if names.contains(&key.as_str()) {
                    each(self, key, v, &at(&here, key));
                } else {
                    self.fail(&at(&here, key), format!("Items take {}.", names.join(", ")));
                }
            }
            for (key, required) in keys {
                if *required && !obj.contains_key(*key) {
                    self.fail(&at(&here, key), format!("Each item needs {key}."));
                }
            }
        }
    }

    fn children(&mut self, value: &Value, path: &str) {
        match value {
            Value::Array(ids) => {
                for (i, id) in ids.iter().enumerate() {
                    if !id.as_str().is_some_and(|id| !id.is_empty()) {
                        self.fail(&at(path, i), "A child is a component id.");
                    }
                }
            }
            Value::Object(template) => {
                if !template.get("componentId").is_some_and(Value::is_string) {
                    self.fail(
                        &at(path, "componentId"),
                        "A template names its componentId.",
                    );
                }
                if !template
                    .get("path")
                    .and_then(Value::as_str)
                    .is_some_and(is_pointer)
                {
                    self.fail(
                        &at(path, "path"),
                        "A template's path is a JSON Pointer to a list.",
                    );
                }
                for key in template.keys() {
                    if key != "componentId" && key != "path" {
                        self.fail(&at(path, key), "A template is {componentId, path}.");
                    }
                }
            }
            _ => self.fail(
                path,
                "children is a list of ids or a template {componentId, path}.",
            ),
        }
    }

    fn action(&mut self, value: &Value, path: &str) {
        let Some(obj) = value.as_object().filter(|o| o.len() == 1) else {
            return self.fail(path, "action is {\"event\": {name, context?, userMessage?}} or {\"functionCall\": {...}}.");
        };
        if let Some(event) = obj.get("event") {
            let here = at(path, "event");
            let Some(event) = event.as_object() else {
                return self.fail(&here, "event is {name, context?, userMessage?}.");
            };
            if !event
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| !n.is_empty())
            {
                self.fail(&at(&here, "name"), "An event has a name.");
            }
            for (key, v) in event {
                match key.as_str() {
                    "name" => {}
                    "userMessage" => self.dynamic(v, &at(&here, key), 0, false),
                    "context" => match v.as_object() {
                        Some(context) => {
                            for (k, v) in context {
                                self.dynamic(v, &at(&at(&here, "context"), k), 0, false);
                            }
                        }
                        None => self.fail(&at(&here, key), "context is an object of values."),
                    },
                    _ => self.fail(
                        &at(&here, key),
                        "An event takes name, context and userMessage.",
                    ),
                }
            }
        } else if let Some(call) = obj.get("functionCall") {
            let here = at(path, "functionCall");
            if call.get("@call").is_none() {
                return self.fail(&here, "functionCall is {\"@call\": ..., \"args\": {...}}.");
            }
            self.dynamic(call, &here, 0, true);
        } else {
            self.fail(
                path,
                "action is {\"event\": ...} or {\"functionCall\": ...}.",
            );
        }
    }

    /// A value that may hold bindings and calls, `depth` calls deep.
    fn dynamic(&mut self, value: &Value, path: &str, depth: usize, clicked: bool) {
        match value {
            Value::Array(items) => {
                for (i, v) in items.iter().enumerate() {
                    self.dynamic(v, &at(path, i), depth, clicked);
                }
            }
            Value::Object(obj) if obj.contains_key("@path") => {
                if !obj["@path"].as_str().is_some_and(is_pointer) {
                    self.fail(
                        &at(path, "@path"),
                        "@path is a JSON Pointer such as \"/rate\".",
                    );
                }
                if obj.len() > 1 {
                    self.fail(path, "A binding is just {\"@path\": ...}.");
                }
            }
            Value::Object(obj) if obj.contains_key("@call") => {
                self.call_fn(obj, path, depth, clicked)
            }
            Value::Object(obj) => {
                for (key, v) in obj {
                    if key.starts_with('@') && !key.starts_with("@@") {
                        self.fail(
                            &at(path, key),
                            format!("{key} isn't a binding; write @@ for a literal @."),
                        );
                    } else {
                        self.dynamic(v, &at(path, key), depth, clicked);
                    }
                }
            }
            _ => {}
        }
    }

    fn call_fn(&mut self, obj: &Map<String, Value>, path: &str, depth: usize, clicked: bool) {
        let name = obj["@call"].as_str().unwrap_or("");
        if name == "@index" {
            return;
        }
        let Some(spec) = catalog::function(name) else {
            let names: Vec<&str> = catalog::FUNCTIONS.iter().map(|f| f.name).collect();
            return self.fail(
                &at(path, "@call"),
                format!(
                    "{name:?} isn't an Agent UI function; use one of {}.",
                    names.join(", ")
                ),
            );
        };
        if spec.needs_click && !clicked {
            return self.fail(
                &at(path, "@call"),
                format!("{name} runs only from a click: put it in a Button's action.functionCall."),
            );
        }
        if depth + 1 > MAX_CALL_DEPTH {
            return self.fail(path, format!("Calls nest at most {MAX_CALL_DEPTH} deep."));
        }
        for key in obj.keys() {
            if key != "@call" && key != "args" && key != "catalogId" {
                self.fail(
                    &at(path, key),
                    "A call is {\"@call\": ..., \"args\": {...}}.",
                );
            }
        }
        let empty = Map::new();
        let args_path = at(path, "args");
        let args = match obj.get("args") {
            None => &empty,
            Some(Value::Object(args)) => args,
            Some(_) => return self.fail(&args_path, "args is an object of named values."),
        };
        for required in spec.required {
            if !args.contains_key(*required) {
                self.fail(
                    &at(&args_path, required),
                    format!("{name} needs {required}."),
                );
            }
        }
        // The names a calc or series expression may read: its own other args.
        let fixed: &[&str] = match name {
            "series" => &["count", "item", "variable", "start"],
            _ => &["expression"],
        };
        let mut names: Vec<&str> = args
            .keys()
            .map(String::as_str)
            .filter(|k| !fixed.contains(k))
            .collect();
        for (key, v) in args {
            let here = at(&args_path, key);
            let declared =
                spec.required.contains(&key.as_str()) || spec.optional.contains(&key.as_str());
            if !declared && !spec.named {
                self.fail(&here, format!("{name} takes no {key}."));
                continue;
            }
            match (name, key.as_str()) {
                ("calc", "expression") => match v.as_str() {
                    Some(expr) => {
                        if let Err(refusal) = calc::parse(expr, &names) {
                            self.fail(&here, refusal.message);
                        }
                    }
                    None => self.fail(&here, "A calc's expression is written out as a string."),
                },
                ("series", "count") => match v {
                    Value::Number(n) if n.as_u64().is_some_and(|n| n <= MAX_SERIES) => {}
                    Value::Number(_) => {
                        self.fail(&here, format!("A series makes 0 to {MAX_SERIES} rows."))
                    }
                    _ => self.dynamic(v, &here, depth + 1, clicked),
                },
                ("series", "item") => {
                    let variable = args.get("variable").and_then(Value::as_str).unwrap_or("i");
                    names.push(variable);
                    self.series_item(v, &here, &names, depth, clicked);
                    names.pop();
                }
                ("regex", "pattern") => {
                    if let Err(message) = safe_pattern(v) {
                        self.fail(&here, message);
                    }
                }
                ("series", "variable") if !v.is_string() => {
                    self.fail(&here, "variable is the loop variable's name, like \"i\".")
                }
                ("formatString", "value") => match v.as_str() {
                    Some(template) => {
                        if templates(template)
                            .any(|t| t.map_or(true, |t| t.contains('(') || !is_pointer(t.trim())))
                        {
                            self.fail(&here, "formatString fills ${/pointer} from the data; it calls no functions.");
                        }
                    }
                    None => self.dynamic(v, &here, depth + 1, clicked),
                },
                _ => self.dynamic(v, &here, depth + 1, clicked),
            }
        }
    }

    /// A series item: each `${expr}` in its strings is a calc over `names`.
    fn series_item(
        &mut self,
        item: &Value,
        path: &str,
        names: &[&str],
        depth: usize,
        clicked: bool,
    ) {
        match item {
            Value::String(s) => {
                for expr in templates(s) {
                    let refusal = match expr {
                        Some(expr) => calc::parse(expr, names).err().map(|r| r.message),
                        None => Some("A ${ is not closed.".to_string()),
                    };
                    if let Some(message) = refusal {
                        return self.fail(path, message);
                    }
                }
            }
            Value::Array(items) => {
                for (i, v) in items.iter().enumerate() {
                    self.series_item(v, &at(path, i), names, depth, clicked);
                }
            }
            Value::Object(obj) if obj.contains_key("@path") || obj.contains_key("@call") => {
                self.dynamic(item, path, depth + 1, clicked)
            }
            Value::Object(obj) => {
                for (k, v) in obj {
                    self.series_item(v, &at(path, k), names, depth, clicked);
                }
            }
            _ => {}
        }
    }
}

/// A `regex` pattern the desktop may run on every change: written out,
/// short, valid, and without a repeated group that itself repeats
/// (`(a+)+`), which a backtracking engine can take seconds over.
fn safe_pattern(pattern: &Value) -> Result<(), String> {
    static NESTED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]").expect("valid")
    });
    let Some(pattern) = pattern.as_str() else {
        return Err("A regex's pattern is written out as a string.".to_string());
    };
    if pattern.len() > MAX_PATTERN {
        return Err(format!(
            "A regex's pattern is at most {MAX_PATTERN} characters."
        ));
    }
    if let Err(e) = regex::Regex::new(pattern) {
        return Err(format!("This pattern isn't a valid regex: {e}"));
    }
    if NESTED.is_match(pattern) {
        return Err(
            "A group that repeats can't itself repeat (like (a+)+); write the pattern without nesting repeats."
                .to_string(),
        );
    }
    Ok(())
}

/// The `${...}` expressions in `s`; `None` for one left open. `\${` is literal.
fn templates(s: &str) -> impl Iterator<Item = Option<&str>> {
    let mut rest = s;
    std::iter::from_fn(move || loop {
        let start = rest.find("${")?;
        if start > 0 && rest.as_bytes()[start - 1] == b'\\' {
            rest = &rest[start + 2..];
            continue;
        }
        let after = &rest[start + 2..];
        return match after.find('}') {
            Some(end) => {
                rest = &after[end + 1..];
                Some(Some(&after[..end]))
            }
            None => {
                rest = "";
                Some(None)
            }
        };
    })
}

/// Walks from `id`; the first reference back into the walk, as (from, pointer).
fn find_loop<'a>(
    id: &'a str,
    edges: &'a HashMap<&'a str, Vec<(String, String)>>,
    walking: &mut Vec<&'a str>,
    done: &mut HashSet<&'a str>,
) -> Option<(&'a str, &'a str)> {
    walking.push(id);
    for (target, rel) in edges.get(id).into_iter().flatten() {
        let Some((&target, _)) = edges.get_key_value(target.as_str()) else {
            continue;
        };
        if walking.contains(&target) {
            return Some((id, rel.as_str()));
        }
        if !done.contains(target) {
            if let Some(found) = find_loop(target, edges, walking, done) {
                return Some(found);
            }
        }
    }
    walking.pop();
    done.insert(id);
    None
}

#[cfg(test)]
mod tests;
