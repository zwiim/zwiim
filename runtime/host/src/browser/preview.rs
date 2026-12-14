//! Mobile preview (design 7.7): a tab shown as a phone or tablet would show
//! it. The engine gives the page the device's screen, pixel ratio, touch and
//! user agent, so a site serves its mobile layout. Viewers then get frames
//! that size, which they letterbox like any other page.
//!
//! A device whose browser is Chrome sends the engine's own client hints as
//! that device would; Safari sends none, so its previews send none either.

use serde_json::{json, Value};

use super::engine::cdp::Cdp;
use super::identity::Identity;
use super::service::BrowserError;

/// In a Chrome device's user agent, where the engine's major version goes.
const MAJOR: &str = "{major}";

/// One device a tab can be previewed as.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Preview {
    pub id: &'static str,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    /// Chrome's carry [`MAJOR`] for the engine's version.
    pub user_agent: &'static str,
    /// A Chrome device's `platform`, `platformVersion` and `model` client
    /// hints; none for Safari, which sends no client hints.
    pub hints: Option<(&'static str, &'static str, &'static str)>,
}

/// The devices offered. Clients name them; the SDK carries the same list.
pub const PREVIEWS: &[Preview] = &[
    Preview {
        id: "iphone",
        width: 393,
        height: 852,
        scale: 3.0,
        user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 \
                     (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        hints: None,
    },
    Preview {
        id: "android",
        width: 412,
        height: 915,
        scale: 2.625,
        user_agent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 \
                     (KHTML, like Gecko) Chrome/{major}.0.0.0 Mobile Safari/537.36",
        hints: Some(("Android", "15.0.0", "Pixel 8")),
    },
    Preview {
        id: "ipad",
        width: 820,
        height: 1180,
        scale: 2.0,
        user_agent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 \
                     (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        hints: None,
    },
];

pub fn find(id: &str) -> Option<&'static Preview> {
    PREVIEWS.iter().find(|p| p.id == id)
}

impl Preview {
    /// `Emulation.setUserAgentOverride`'s parameters for this device, given
    /// the engine's `identity` (its version when it could not be read).
    pub fn user_agent_override(&self, identity: Option<&Identity>) -> Value {
        let pinned = super::engine::install::VERSION.split('.').next().unwrap_or_default();
        let major = identity.map_or(pinned, Identity::major);
        let ua = self.user_agent.replace(MAJOR, major);
        let metadata = match (self.hints, identity) {
            (Some((platform, version, model)), Some(id)) => id.mobile_metadata(platform, version, model),
            _ => None,
        };
        match metadata {
            Some(metadata) => json!({ "userAgent": ua, "userAgentMetadata": metadata }),
            None => json!({ "userAgent": ua }),
        }
    }
}

/// Show the page in CDP session `session` as `preview`, or as a desktop page
/// with the engine's `identity` again. Back on the desktop, its size is the
/// viewer's to set again.
pub async fn apply(
    cdp: &Cdp,
    session: &str,
    preview: Option<&Preview>,
    identity: Option<&Identity>,
) -> Result<(), BrowserError> {
    let s = Some(session);
    match preview {
        Some(p) => {
            cdp.call(
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": p.width,
                    "height": p.height,
                    "deviceScaleFactor": p.scale,
                    "mobile": true,
                }),
                s,
            )
            .await?;
            cdp.call(
                "Emulation.setTouchEmulationEnabled",
                json!({ "enabled": true, "maxTouchPoints": 5 }),
                s,
            )
            .await?;
            cdp.call(
                "Emulation.setUserAgentOverride",
                p.user_agent_override(identity),
                s,
            )
            .await?;
        }
        None => {
            cdp.call("Emulation.clearDeviceMetricsOverride", json!({}), s)
                .await?;
            cdp.call(
                "Emulation.setTouchEmulationEnabled",
                json!({ "enabled": false }),
                s,
            )
            .await?;
            if let Some(id) = identity {
                cdp.call("Emulation.setUserAgentOverride", id.desktop(), s)
                    .await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_preview_is_found_by_its_id_and_is_a_mobile_agent() {
        for p in PREVIEWS {
            assert_eq!(find(p.id), Some(p));
            assert!(p.user_agent.contains("Mobile"), "{}", p.id);
            assert!(!p.user_agent.contains("  "), "{}", p.id);
        }
        assert_eq!(find("fridge"), None);
    }

    #[test]
    fn a_chrome_device_sends_the_engines_brands_and_safari_sends_none() {
        let hints = crate::browser::engine::fake::client_hints();
        let id = Identity::from_engine("UA", &hints).unwrap();
        for p in PREVIEWS {
            let o = p.user_agent_override(Some(&id));
            let ua = o["userAgent"].as_str().unwrap();
            assert!(!ua.contains(MAJOR), "{}", p.id);
            if ua.contains("Chrome/") {
                assert!(ua.contains("Chrome/157.0.0.0"), "{}", p.id);
                assert_eq!(o["userAgentMetadata"]["brands"], hints["brands"], "{}", p.id);
                assert_eq!(o["userAgentMetadata"]["mobile"], true, "{}", p.id);
            } else {
                assert!(o.get("userAgentMetadata").is_none(), "{}", p.id);
            }
        }
        let android = find("android").unwrap().user_agent_override(Some(&id));
        assert_eq!(android["userAgentMetadata"]["platform"], "Android");
        assert_eq!(android["userAgentMetadata"]["model"], "Pixel 8");
        // Without the engine's hints a Chrome device says only its version.
        let bare = find("android").unwrap().user_agent_override(None);
        assert!(bare["userAgent"].as_str().unwrap().contains("Chrome/157.0.0.0"));
        assert!(bare.get("userAgentMetadata").is_none());
    }
}
