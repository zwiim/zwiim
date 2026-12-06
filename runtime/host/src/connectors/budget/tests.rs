use serde_json::json;

use super::{estimate, first_on};
use crate::connectors::upstream::ToolDefinition;

/// A tool whose description is `bytes` long.
fn tool(name: &str, bytes: usize) -> ToolDefinition {
    ToolDefinition {
        name: name.into(),
        title: None,
        description: Some("x".repeat(bytes)),
        input_schema: json!({ "type": "object" }),
        output_schema: None,
        annotations: None,
        ui: None,
    }
}

#[test]
fn the_estimate_is_the_whole_definition_at_four_bytes_a_token() {
    let plain = tool("echo", 10);
    let json = serde_json::to_vec(&plain).unwrap();
    assert_eq!(estimate(&plain) as usize, json.len().div_ceil(4));

    let mut typed = plain.clone();
    typed.output_schema = Some(json!({
        "type": "object",
        "properties": { "text": { "type": "string" } },
    }));
    assert!(
        estimate(&typed) > estimate(&plain) + 10,
        "the output schema counts"
    );
}

#[test]
fn a_new_connector_starts_with_the_lightest_tools_that_fit() {
    // About 1,500, 1,000 and 1,000 token-equivalents: by name, alpha alone
    // would fit; lightest first, two tools do.
    let tools = [
        tool("alpha", 6_000),
        tool("charlie", 4_000),
        tool("bravo", 4_000),
    ];
    assert_eq!(first_on(&tools, 2_200), ["bravo", "charlie"]);
    assert_eq!(first_on(&tools, 4_000), ["bravo", "charlie", "alpha"]);
    assert!(first_on(&tools, 10).is_empty(), "nothing fits");
}
