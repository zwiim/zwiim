use std::collections::HashMap;

use serde_json::{json, Value};

use super::*;

fn sip() -> Value {
    serde_json::from_str(include_str!("../fixtures/sip.json")).unwrap()
}

/// The SIP arguments with `edit` applied to its createSurface.
fn sip_with(edit: impl FnOnce(&mut Value)) -> Value {
    let mut args = sip();
    edit(&mut args["messages"][0]["createSurface"]);
    args
}

fn component_index(args: &Value, id: &str) -> usize {
    args["messages"][0]["createSurface"]["components"]
        .as_array()
        .unwrap()
        .iter()
        .position(|c| c["id"] == id)
        .unwrap()
}

/// The (code, path) of each error `args` gets, with no surfaces kept yet.
fn errors(args: &Value) -> Vec<(String, String)> {
    errors_with(args, &HashMap::new())
}

fn errors_with(args: &Value, existing: &HashMap<String, Value>) -> Vec<(String, String)> {
    match validate(args, existing) {
        Ok(_) => Vec::new(),
        Err(errors) => errors
            .into_iter()
            .map(|e| (e.code.to_string(), e.path))
            .collect(),
    }
}

fn failed(path: &str) -> (String, String) {
    ("VALIDATION_FAILED".to_string(), path.to_string())
}

const C: &str = "/messages/0/createSurface";

#[test]
fn the_sip_calculator_is_accepted() {
    let changes = validate(&sip(), &HashMap::new()).unwrap();
    let [Change::Create {
        surface_id,
        components,
        data_model,
    }] = changes.as_slice()
    else {
        panic!("one create, got {changes:?}");
    };
    assert_eq!(surface_id, "sip");
    assert_eq!(components.len(), 12);
    assert_eq!(data_model["monthly"], 10000);
}

#[test]
fn an_error_serializes_as_a2uis_validation_error() {
    let args = sip_with(|c| c["catalogId"] = json!("https://example.com/other"));
    let error = validate(&args, &HashMap::new()).unwrap_err().remove(0);
    let value = serde_json::to_value(&error).unwrap();
    assert_eq!(value["error"]["code"], "VALIDATION_FAILED");
    assert_eq!(value["error"]["surfaceId"], "sip");
    assert_eq!(value["error"]["path"], format!("{C}/catalogId"));
    assert!(value["error"]["message"].as_str().unwrap().len() > 10);
}

#[test]
fn only_version_1_0() {
    let mut args = sip();
    args["messages"][0]["version"] = json!("0.9");
    assert_eq!(errors(&args), vec![failed("/messages/0/version")]);
}

#[test]
fn an_envelope_holds_one_message() {
    let mut args = sip();
    args["messages"][0]["deleteSurface"] = json!({ "surfaceId": "sip" });
    assert_eq!(errors(&args), vec![failed("/messages/0")]);
}

#[test]
fn only_zwiims_catalog() {
    let args = sip_with(|c| c["catalogId"] = json!("https://example.com/other"));
    assert_eq!(errors(&args), vec![failed(&format!("{C}/catalogId"))]);
}

#[test]
fn an_unknown_component_is_refused() {
    let args = sip_with(|c| c["components"][1]["component"] = json!("Video"));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/component"))]
    );
}

#[test]
fn a_required_prop_is_needed() {
    let args = sip_with(|c| {
        c["components"][2].as_object_mut().unwrap().remove("value");
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/2/value"))]
    );
}

#[test]
fn a_prop_the_catalog_lacks_is_refused() {
    let args = sip_with(|c| c["components"][1]["color"] = json!("red"));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/color"))]
    );
}

#[test]
fn ids_are_unique() {
    let args = sip_with(|c| c["components"][2]["id"] = json!("intro"));
    let got = errors(&args);
    assert!(
        got.contains(&failed(&format!("{C}/components/2/id"))),
        "{got:?}"
    );
}

#[test]
fn a_surface_has_a_root() {
    let args = sip_with(|c| c["components"][0]["id"] = json!("top"));
    assert_eq!(errors(&args), vec![failed(&format!("{C}/components"))]);
}

#[test]
fn every_child_resolves() {
    let args = sip_with(|c| c["components"][0]["children"][1] = json!("nowhere"));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/0/children/1"))]
    );
}

#[test]
fn children_make_no_loop() {
    let args = sip();
    let stats = component_index(&args, "stats");
    let args = sip_with(|c| c["components"][stats]["children"][0] = json!("root"));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/{stats}/children/0"))]
    );
}

#[test]
fn a_path_is_a_json_pointer() {
    let args = sip_with(|c| c["components"][2]["value"] = json!({ "@path": "/a~2b" }));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/2/value/@path"))]
    );
    let args = sip_with(|c| c["components"][2]["value"] = json!({ "@path": 5 }));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/2/value/@path"))]
    );
}

#[test]
fn a_call_names_a_catalog_function() {
    let args = sip_with(|c| c["components"][1]["text"] = json!({ "@call": "eval", "args": {} }));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/text/@call"))]
    );
}

#[test]
fn a_call_has_its_required_args() {
    let args = sip_with(|c| {
        c["components"][1]["text"] = json!({ "@call": "formatCurrency", "args": { "value": 1 } })
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/text/args/currency"))]
    );
}

#[test]
fn a_calc_expression_parses() {
    let total = component_index(&sip(), "total");
    let args = sip_with(|c| {
        c["components"][total]["value"]["args"]["value"]["args"]["expression"] =
            json!("p.constructor")
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!(
            "{C}/components/{total}/value/args/value/args/expression"
        ))]
    );
}

#[test]
fn a_calc_reads_only_its_own_args() {
    let total = component_index(&sip(), "total");
    let args = sip_with(|c| {
        c["components"][total]["value"]["args"]["value"]["args"]["expression"] = json!("p * months")
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!(
            "{C}/components/{total}/value/args/value/args/expression"
        ))]
    );
}

#[test]
fn a_series_item_parses_with_its_loop_variable() {
    let growth = component_index(&sip(), "growth");
    let args =
        sip_with(|c| c["components"][growth]["data"]["args"]["item"]["value"] = json!("${p * j}"));
    assert_eq!(
        errors(&args),
        vec![failed(&format!(
            "{C}/components/{growth}/data/args/item/value"
        ))]
    );
}

#[test]
fn a_series_is_at_most_1000_rows() {
    let growth = component_index(&sip(), "growth");
    let args = sip_with(|c| c["components"][growth]["data"]["args"]["count"] = json!(1001));
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/{growth}/data/args/count"))]
    );
}

#[test]
fn an_expression_is_at_most_1000_characters() {
    let total = component_index(&sip(), "total");
    let long = format!("p{}", " + 1".repeat(250));
    let args = sip_with(|c| {
        c["components"][total]["value"]["args"]["value"]["args"]["expression"] = json!(long)
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!(
            "{C}/components/{total}/value/args/value/args/expression"
        ))]
    );
}

#[test]
fn calls_nest_at_most_8_deep() {
    let mut call = json!(true);
    for _ in 0..9 {
        call = json!({ "@call": "not", "args": { "value": call } });
    }
    let args = sip_with(|c| c["components"][1]["text"] = call);
    let ninth = format!("{C}/components/1/text{}", "/args/value".repeat(8));
    assert_eq!(errors(&args), vec![failed(&ninth)]);
}

#[test]
fn a_link_opens_only_from_a_click() {
    let args = sip_with(|c| {
        c["components"][1]["text"] =
            json!({ "@call": "openUrl", "args": { "url": "https://example.com" } })
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/text/@call"))]
    );
}

#[test]
fn a_format_string_reads_pointers_only() {
    let args = sip_with(|c| {
        c["components"][1]["text"] =
            json!({ "@call": "formatString", "args": { "value": "${now()}" } })
    });
    assert_eq!(
        errors(&args),
        vec![failed(&format!("{C}/components/1/text/args/value"))]
    );
}

#[test]
fn a_surface_has_at_most_300_components() {
    let args = sip_with(|c| {
        let list = c["components"].as_array_mut().unwrap();
        let mut children = Vec::new();
        for i in 0..290 {
            let id = format!("extra{i}");
            children.push(json!(id));
            list.push(json!({ "id": id, "component": "Divider" }));
        }
        list[0]["children"] = json!(children);
    });
    assert_eq!(errors(&args), vec![failed(&format!("{C}/components"))]);
}

#[test]
fn a_call_is_at_most_256_kib() {
    let args = sip_with(|c| c["dataModel"]["notes"] = json!("x".repeat(256 * 1024)));
    assert_eq!(errors(&args), vec![failed("/messages")]);
}

#[test]
fn creating_a_kept_surface_again_is_an_integrity_error() {
    let existing = HashMap::from([("sip".to_string(), json!([]))]);
    assert_eq!(
        errors_with(&sip(), &existing),
        vec![("INTEGRITY_ERROR".to_string(), format!("{C}/surfaceId"))]
    );
}

#[test]
fn an_update_names_a_surface_of_this_chat() {
    let args = json!({ "title": "SIP", "messages": [
        { "version": "1.0", "updateComponents": { "surfaceId": "elsewhere", "components": [] } }
    ]});
    assert_eq!(
        errors(&args),
        vec![failed("/messages/0/updateComponents/surfaceId")]
    );
}

#[test]
fn an_update_is_checked_against_the_kept_components() {
    let kept = sip()["messages"][0]["createSurface"]["components"].clone();
    let existing = HashMap::from([("sip".to_string(), kept)]);
    let ok = json!({ "title": "SIP", "messages": [
        { "version": "1.0", "updateComponents": { "surfaceId": "sip", "components": [
            { "id": "intro", "component": "Text", "text": "Plan your SIP." }
        ]}},
        { "version": "1.0", "updateDataModel": { "surfaceId": "sip", "path": "/rate", "value": 15 } }
    ]});
    let changes = validate(&ok, &existing).unwrap();
    let [Change::Update {
        surface_id,
        messages,
    }] = changes.as_slice()
    else {
        panic!("one update, got {changes:?}");
    };
    assert_eq!(surface_id, "sip");
    assert_eq!(messages.len(), 2);

    let broken = json!({ "title": "SIP", "messages": [
        { "version": "1.0", "updateComponents": { "surfaceId": "sip", "components": [
            { "id": "stats", "component": "Row", "children": ["gone"] }
        ]}}
    ]});
    assert_eq!(
        errors_with(&broken, &existing),
        vec![failed(
            "/messages/0/updateComponents/components/0/children/0"
        )]
    );
}

#[test]
fn delete_then_create_in_one_call_is_allowed() {
    let existing = HashMap::from([("sip".to_string(), json!([]))]);
    let mut args = sip();
    let create = args["messages"][0].clone();
    args["messages"] = json!([
        { "version": "1.0", "deleteSurface": { "surfaceId": "sip" } },
        create
    ]);
    let changes = validate(&args, &existing).unwrap();
    assert!(matches!(changes[0], Change::Delete { .. }));
    assert!(matches!(changes[1], Change::Create { .. }));
}

#[test]
fn an_unknown_message_type_is_refused_not_taken_as_a_delete() {
    let existing = HashMap::from([("sip".to_string(), json!([]))]);
    let args = json!({ "title": "SIP", "messages": [
        { "version": "1.0", "refreshSurface": { "surfaceId": "sip" } }
    ]});
    assert_eq!(
        errors_with(&args, &existing),
        vec![failed("/messages/0/refreshSurface")]
    );
}

#[test]
fn a_regex_that_could_hang_the_desktop_is_refused() {
    for pattern in ["^(a+)+$", "(x*)*y", "([a-z]+){2,}", "(", &"a".repeat(201)] {
        let args = sip_with(|c| {
            c["components"][1]["text"] =
                json!({ "@call": "regex", "args": { "value": "abc", "pattern": pattern } })
        });
        assert_eq!(
            errors(&args),
            vec![failed(&format!("{C}/components/1/text/args/pattern"))],
            "{pattern}"
        );
    }
    let fine = sip_with(|c| {
        c["components"][1]["text"] =
            json!({ "@call": "regex", "args": { "value": "abc", "pattern": "^\\d{10}$" } })
    });
    assert_eq!(errors(&fine), vec![]);
}

fn gallery() -> Value {
    serde_json::from_str(include_str!("../fixtures/gallery.json")).unwrap()
}

/// A surface whose root Column holds `component` (id `b`) and nothing else.
fn tiny_with(component: Value) -> Value {
    json!({
        "title": "Tiny",
        "messages": [{"version": "1.0", "createSurface": {
            "surfaceId": "t",
            "catalogId": CATALOG_ID,
            "dataModel": {},
            "components": [{"id": "root", "component": "Column", "children": ["b"]}, component],
        }}],
    })
}

#[test]
fn the_gallery_uses_every_component_and_is_accepted() {
    let args = gallery();
    assert_eq!(errors(&args), Vec::<(String, String)>::new());
    let used: std::collections::HashSet<&str> = args["messages"][0]["createSurface"]["components"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c["component"].as_str())
        .collect();
    for c in catalog::COMPONENTS {
        assert!(used.contains(c.name), "{} is not in the gallery", c.name);
    }
}

#[test]
fn new_props_are_checked() {
    for (component, prop) in [
        (
            json!({"id": "b", "component": "Badge", "text": "x", "tone": "pink"}),
            "tone",
        ),
        (
            json!({"id": "b", "component": "Rating", "value": 3, "max": "5"}),
            "max",
        ),
        (
            json!({"id": "b", "component": "Grid", "children": [], "minColumnWidth": "wide"}),
            "minColumnWidth",
        ),
        (
            json!({"id": "b", "component": "Chart", "kind": "bubble", "data": [], "x": "a", "series": []}),
            "kind",
        ),
        (json!({"id": "b", "component": "Link", "text": "x"}), "url"),
    ] {
        let errs = errors(&tiny_with(component));
        assert!(
            errs.iter().any(|(_, p)| p.ends_with(prop)),
            "{prop}: {errs:?}"
        );
    }
}

#[test]
fn an_accordion_item_must_name_a_component() {
    let errs = errors(&tiny_with(json!({
        "id": "b", "component": "Accordion", "items": [{"title": "A", "child": "missing"}],
    })));
    assert!(!errs.is_empty());
}

#[test]
fn filter_takes_rows_query_and_keys_only() {
    let call = |args: Value| {
        tiny_with(
            json!({"id": "b", "component": "Text", "text": {"@call": "filter", "args": args}}),
        )
    };
    assert!(errors(&call(json!({"rows": [], "query": "a", "keys": ["name"]}))).is_empty());
    assert!(!errors(&call(json!({"query": "a"}))).is_empty());
    assert!(!errors(&call(json!({"rows": [], "limit": 3}))).is_empty());
}

#[test]
fn filter_vectors_are_valid_calls() {
    let vectors: Vec<Value> =
        serde_json::from_str(include_str!("../fixtures/filter_vectors.json")).unwrap();
    for v in vectors {
        let args = tiny_with(
            json!({"id": "b", "component": "Text", "text": {"@call": "filter", "args": v["args"]}}),
        );
        assert_eq!(
            errors(&args),
            Vec::<(String, String)>::new(),
            "{}",
            v["why"]
        );
    }
}

#[test]
fn a_dropdown_is_one_choice_only() {
    let picker = |variant: Option<&str>| {
        let mut c = json!({
            "id": "b", "component": "ChoicePicker", "displayStyle": "dropdown",
            "options": [{"label": "A", "value": "a"}], "value": ["a"],
        });
        if let Some(v) = variant {
            c["variant"] = json!(v);
        }
        errors(&tiny_with(c))
    };
    assert!(picker(Some("mutuallyExclusive")).is_empty());
    assert!(picker(Some("multipleSelection"))
        .iter()
        .any(|(_, p)| p.ends_with("displayStyle")));
    assert!(picker(None)
        .iter()
        .any(|(_, p)| p.ends_with("displayStyle")));
}
