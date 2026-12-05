use std::net::Ipv4Addr;

use tokio::net::TcpStream;

use super::MAX_APP_PORTS;
use crate::connectors::fake_mcp::{Era, FakeMcp};
use crate::connectors::runtime::tests::setup;

/// The port in an app's `http://127.0.0.1:<port>` proxy.
fn port(proxy: &str) -> u16 {
    proxy.rsplit(':').next().unwrap().parse().unwrap()
}

async fn listens(port: u16) -> bool {
    TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .is_ok()
}

#[tokio::test]
async fn an_app_gets_one_port_until_it_closes() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    let apps = &setup.connectors;
    let id = &setup.connector;

    let proxy = apps.open_app_port("app-1", id).await.unwrap();
    assert!(proxy.starts_with("http://127.0.0.1:"), "{proxy}");
    assert!(listens(port(&proxy)).await);
    // Opened again (the chat scrolled it back in): the same port.
    assert_eq!(apps.open_app_port("app-1", id).await.unwrap(), proxy);
    let other = apps.open_app_port("app-2", id).await.unwrap();
    assert_ne!(other, proxy);

    assert!(apps.close_app_port("app-1"));
    assert!(!apps.close_app_port("app-1"));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(!listens(port(&proxy)).await, "the port outlived its app");
    assert!(listens(port(&other)).await);
}

#[tokio::test]
async fn opening_one_app_too_many_closes_the_oldest() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    let apps = &setup.connectors;
    let mut proxies = Vec::new();
    for n in 0..=MAX_APP_PORTS {
        let proxy = apps
            .open_app_port(&format!("app-{n}"), &setup.connector)
            .await
            .unwrap();
        proxies.push(proxy);
    }
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(!listens(port(&proxies[0])).await, "the oldest stays open");
    assert!(listens(port(&proxies[MAX_APP_PORTS])).await);
    assert!(!apps.close_app_port("app-0"));
}
