//! HTTP requests made from Rust, limited to the services DotBase uses.

use crate::util::{err, Res};
use serde_json::Value;
use std::{io::Read, time::Duration};

const HOSTS: [&str; 5] = [
    "api.open-meteo.com",
    "www.7timer.info",
    "api.spaceflightnewsapi.net",
    "www.lightpollutionmap.info",
    "www.youtube.com",
];

pub fn fetch_json(url: &str) -> Res<Value> {
    let allowed = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .map_or(false, |host| HOSTS.contains(&host));
    if !allowed {
        return Err("This address is not allowed".into());
    }
    let response = ureq::get(url)
        .set("User-Agent", "DotBase/1.5")
        .timeout(Duration::from_secs(20))
        .call()
        // ureq errors include the URL, which can contain the user's API key.
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("HTTP {code}"),
            ureq::Error::Transport(_) => "Network error".to_string(),
        })?;
    let mut text = String::new();
    response
        .into_reader()
        .take(8 * 1024 * 1024)
        .read_to_string(&mut text)
        .map_err(err)?;
    serde_json::from_str(text.trim()).map_err(|_| "The service did not return valid data".to_string())
}
