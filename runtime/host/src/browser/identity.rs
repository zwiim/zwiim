//! What the engine tells sites it is (design 5.3): its own user agent with
//! `HeadlessChrome` read as `Chrome`, always sent together with the client
//! hints (`userAgentMetadata`) the engine reports for itself. An override
//! without them would drop `Sec-CH-UA` and empty `navigator.userAgentData`,
//! which sites read as a bot. Nothing here hides automation.

use serde_json::{json, Value};

use super::engine::cdp::Cdp;

/// A page where `navigator.userAgentData` is there to read: it exists only
/// in a secure context, which a new tab's `about:blank` is not.
const PROBE_URL: &str = "chrome://version/";
/// The client hints read from that page, in `getHighEntropyValues`' names.
const HINTS: &str =
    r#"["architecture","bitness","fullVersionList","model","platformVersion","wow64"]"#;

/// The engine's user agent and client hints.
#[derive(Debug, Clone, PartialEq)]
pub struct Identity {
    pub user_agent: String,
    /// CDP `Emulation.UserAgentMetadata` for the desktop.
    pub metadata: Value,
}

impl Identity {
    /// From `Browser.getVersion`'s user agent and the hints a page read
    /// (`getHighEntropyValues`); none when the hints carry no brands.
    pub fn from_engine(user_agent: &str, hints: &Value) -> Option<Identity> {
        let brands = hints["brands"].as_array().filter(|b| !b.is_empty())?;
        let text = |key: &str| hints[key].as_str().unwrap_or_default();
        Some(Identity {
            user_agent: user_agent.replace("HeadlessChrome", "Chrome"),
            metadata: json!({
                "brands": brands,
                "fullVersionList": hints["fullVersionList"].as_array().cloned().unwrap_or_default(),
                "platform": text("platform"),
                "platformVersion": text("platformVersion"),
                "architecture": text("architecture"),
                "model": text("model"),
                "mobile": false,
                "bitness": text("bitness"),
                "wow64": hints["wow64"].as_bool().unwrap_or(false),
            }),
        })
    }

    /// `Emulation.setUserAgentOverride`'s parameters for a desktop page.
    pub fn desktop(&self) -> Value {
        json!({ "userAgent": self.user_agent, "userAgentMetadata": self.metadata })
    }

    /// The engine's major version, from its first brand (`157`).
    pub fn major(&self) -> &str {
        self.metadata["brands"][0]["version"]
            .as_str()
            .unwrap_or_default()
    }

    /// The same engine's hints as a phone or tablet of `platform`
    /// (`Android`), `platform_version` and `model` would send them.
    pub fn mobile_metadata(&self, platform: &str, platform_version: &str, model: &str) -> Value {
        let mut m = self.metadata.clone();
        m["platform"] = json!(platform);
        m["platformVersion"] = json!(platform_version);
        m["model"] = json!(model);
        m["mobile"] = json!(true);
        m["architecture"] = json!("");
        m["bitness"] = json!("");
        m["wow64"] = json!(false);
        m
    }
}

/// Read the engine's identity: its user agent from `Browser.getVersion`, and
/// its client hints from a hidden page in the default context, closed
/// after. None when either cannot be read; tabs then keep the engine's own,
/// unchanged user agent.
pub async fn read(cdp: &Cdp, user_agent: &str) -> Option<Identity> {
    let created = cdp
        .call(
            "Target.createTarget",
            json!({ "url": "about:blank", "background": true }),
            None,
        )
        .await
        .ok()?;
    let target = created["targetId"].as_str()?.to_string();
    let hints = hints_of(cdp, &target).await;
    let _ = cdp
        .call("Target.closeTarget", json!({ "targetId": target }), None)
        .await;
    match hints {
        Some(hints) => Identity::from_engine(user_agent, &hints),
        None => {
            tracing::warn!("could not read the browser engine's client hints");
            None
        }
    }
}

async fn hints_of(cdp: &Cdp, target: &str) -> Option<Value> {
    let attached = cdp
        .call(
            "Target.attachToTarget",
            json!({ "targetId": target, "flatten": true }),
            None,
        )
        .await
        .ok()?;
    let session = attached["sessionId"].as_str()?;
    // Answers once the page has committed, so the evaluation runs in it.
    cdp.call("Page.navigate", json!({ "url": PROBE_URL }), Some(session))
        .await
        .ok()?;
    let read = cdp
        .call(
            "Runtime.evaluate",
            json!({
                "expression": format!("navigator.userAgentData.getHighEntropyValues({HINTS})"),
                "awaitPromise": true,
                "returnByValue": true,
            }),
            Some(session),
        )
        .await
        .ok()?;
    Some(read["result"]["value"].clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hints() -> Value {
        crate::browser::engine::fake::client_hints()
    }

    #[test]
    fn the_user_agent_says_chrome_and_carries_the_engines_hints() {
        let ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/157.0.0.0 Safari/537.36";
        let id = Identity::from_engine(ua, &hints()).unwrap();
        assert!(id.user_agent.contains(" Chrome/157.0.0.0 "));
        assert!(!id.user_agent.contains("Headless"));
        let o = id.desktop();
        assert_eq!(o["userAgentMetadata"]["brands"], hints()["brands"]);
        assert_eq!(
            o["userAgentMetadata"]["fullVersionList"],
            hints()["fullVersionList"]
        );
        assert_eq!(o["userAgentMetadata"]["platform"], "macOS");
        assert_eq!(o["userAgentMetadata"]["platformVersion"], "26.5.2");
        assert_eq!(o["userAgentMetadata"]["architecture"], "arm");
        assert_eq!(o["userAgentMetadata"]["model"], "");
        assert_eq!(o["userAgentMetadata"]["mobile"], false);
        assert_eq!(id.major(), "157");
    }

    #[test]
    fn no_brands_is_no_identity() {
        assert_eq!(Identity::from_engine("UA", &json!({"brands": []})), None);
        assert_eq!(Identity::from_engine("UA", &Value::Null), None);
    }

    #[test]
    fn a_phone_keeps_the_brands_and_says_mobile() {
        let id = Identity::from_engine("UA", &hints()).unwrap();
        let m = id.mobile_metadata("Android", "15.0.0", "Pixel 8");
        assert_eq!(m["brands"], hints()["brands"]);
        assert_eq!(m["platform"], "Android");
        assert_eq!(m["model"], "Pixel 8");
        assert_eq!(m["mobile"], true);
    }
}
