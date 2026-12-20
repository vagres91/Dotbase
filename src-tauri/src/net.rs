//! HTTP requests made from Rust, limited to the services DotBase uses.

use crate::util::{err, Res};
use serde_json::Value;
use std::{io::Read, time::Duration};

const HOSTS: [&str; 7] = [
    "api.open-meteo.com",
    "www.7timer.info",
    "api.spaceflightnewsapi.net",
    "www.lightpollutionmap.info",
    "www.youtube.com",
    "api.themoviedb.org",
    "celestrak.org",
];

fn allowed(url: &str) -> bool {
    url.strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .map_or(false, |host| HOSTS.contains(&host))
}

/// Plain text from an allowed service (satellite orbit data comes as text).
pub fn fetch_text(url: &str) -> Res<String> {
    if !allowed(url) {
        return Err("This address is not allowed".into());
    }
    let response = ureq::get(url)
        .set("User-Agent", "DotBase/2.6")
        .timeout(Duration::from_secs(20))
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("HTTP {code}"),
            ureq::Error::Transport(_) => "Network error".to_string(),
        })?;
    let mut text = String::new();
    response.into_reader().take(2 * 1024 * 1024).read_to_string(&mut text).map_err(err)?;
    Ok(text)
}

pub fn fetch_json(url: &str) -> Res<Value> {
    let allowed_host = allowed(url);
    if !allowed_host {
        return Err("This address is not allowed".into());
    }
    let response = ureq::get(url)
        .set("User-Agent", "DotBase/2.6")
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
