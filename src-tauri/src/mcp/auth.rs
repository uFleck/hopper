//! Request gate for the MCP endpoint. `send` and secrets sit behind this port, so before any JSON is read:
//! the `Host` must be this server's loopback authority or an authority the operator allowed (blocks DNS
//! rebinding), a browser `Origin` is refused, and the bearer token must match (compared in constant time).
//! No CORS headers are ever sent, so browsers cannot read answers.

use axum::{
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};

const ALLOWED_HOSTS_ENV: &str = "HOPPER_MCP_ALLOWED_HOSTS";

#[derive(Clone)]
pub struct Gate {
    pub token: String,
    pub port: u16,
    pub allowed: AllowedHosts,
}

/// An entry may name just a host, which then accepts that host on whatever
/// port the gate itself listens on, so the setting survives port probing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllowedHost {
    name: String,
    port: Option<u16>,
}

/// Extra authorities the gate accepts besides its own loopback ones, from
/// `HOPPER_MCP_ALLOWED_HOSTS` (comma separated, `host` or `host:port`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AllowedHosts(Vec<AllowedHost>);

fn invalid(entry: &str) -> String {
    format!("{ALLOWED_HOSTS_ENV}: {entry:?} is not `host` or `host:port`")
}

/// Rejects anything that is not a plain `host` or `host:port`, so a pasted URL or an IPv6
/// literal fails loudly instead of turning into a name that can never match a `Host` header.
fn is_plain_authority(entry: &str) -> bool {
    !entry.contains("://")
        && !entry.contains('/')
        && !entry.contains('@')
        && !entry.contains('[')
        && !entry.contains(']')
        && !entry.chars().any(char::is_whitespace)
}

/// A `Host` header as its name and optional port. Names are compared case-insensitively.
fn authority_parts(authority: &str) -> (&str, Option<u16>) {
    let authority = authority.trim();
    match authority.rsplit_once(':') {
        Some((name, port)) => (name, port.parse().ok()),
        None => (authority, None),
    }
}

impl AllowedHosts {
    /// Reads `HOPPER_MCP_ALLOWED_HOSTS`; a missing or empty value allows nothing extra.
    pub fn from_env() -> Result<Self, String> {
        match std::env::var(ALLOWED_HOSTS_ENV) {
            Ok(raw) => Self::parse(&raw),
            Err(std::env::VarError::NotPresent) => Ok(Self::default()),
            Err(e) => Err(format!("{ALLOWED_HOSTS_ENV}: {e}")),
        }
    }

    /// Comma separated `host` or `host:port` entries; empty entries are skipped.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let mut hosts = Vec::new();
        for entry in raw.split(',').map(str::trim).filter(|e| !e.is_empty()) {
            if !is_plain_authority(entry) {
                return Err(invalid(entry));
            }
            let (name, port) = match entry.rsplit_once(':') {
                Some((name, port)) => (name, Some(port)),
                None => (entry, None),
            };
            if name.is_empty() {
                return Err(invalid(entry));
            }
            let port = match port {
                None => None,
                Some(p) => Some(
                    p.parse::<u16>()
                        .ok()
                        .filter(|&p| p != 0)
                        .ok_or_else(|| invalid(entry))?,
                ),
            };
            hosts.push(AllowedHost {
                name: name.to_ascii_lowercase(),
                port,
            });
        }
        Ok(Self(hosts))
    }

    /// Never matches on a name alone: an entry without a port still needs the gate's own port.
    fn allows(&self, host_header: &str, server_port: u16) -> bool {
        let (name, port) = authority_parts(host_header);
        let name = name.to_ascii_lowercase();
        self.0.iter().any(|allowed| {
            allowed.name == name
                && match allowed.port {
                    Some(p) => port == Some(p),
                    None => port == Some(server_port),
                }
        })
    }
}

/// Compares without an early exit on the first differing byte.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        diff |= usize::from(x ^ y);
    }
    std::hint::black_box(diff) == 0
}

fn host_name(authority: &str) -> &str {
    let rest = authority.split_once("://").map_or(authority, |(_, r)| r);
    let authority = rest.split('/').next().unwrap_or("");
    if let Some(end) = authority.strip_prefix('[').and_then(|a| a.find(']')) {
        return &authority[..end + 2];
    }
    authority.split(':').next().unwrap_or("")
}

fn is_loopback(value: &str) -> bool {
    matches!(host_name(value), "127.0.0.1" | "localhost" | "[::1]")
}

fn host_ok(headers: &HeaderMap, port: u16) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

fn origin_ok(headers: &HeaderMap) -> bool {
    headers
        .get(header::ORIGIN)
        .is_none_or(|v| v.to_str().is_ok_and(is_loopback))
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

/// What the gate decides for a request's headers.
pub fn check(headers: &HeaderMap, gate: &Gate) -> Result<(), StatusCode> {
    let host_allowed = || {
        headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|host| gate.allowed.allows(host, gate.port))
    };
    if !(host_ok(headers, gate.port) || host_allowed()) || !origin_ok(headers) {
        return Err(StatusCode::FORBIDDEN);
    }
    match bearer(headers) {
        Some(t) if ct_eq(t.as_bytes(), gate.token.as_bytes()) => Ok(()),
        _ => Err(StatusCode::UNAUTHORIZED),
    }
}

pub async fn gate(State(gate): State<Gate>, req: Request, next: Next) -> Response {
    match check(req.headers(), &gate) {
        Ok(()) => next.run(req).await,
        Err(StatusCode::UNAUTHORIZED) => (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            "missing or wrong bearer token",
        )
            .into_response(),
        Err(code) => (code, "hopper only answers local, non-browser requests").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(
                axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
                v.parse().unwrap(),
            );
        }
        h
    }

    fn g() -> Gate {
        Gate {
            token: "abc123".into(),
            port: 38517,
            allowed: AllowedHosts::default(),
        }
    }

    fn gate_allowing(list: &str) -> Gate {
        Gate {
            allowed: AllowedHosts::parse(list).unwrap(),
            ..g()
        }
    }

    #[test]
    fn constant_time_compare() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"abcd"));
        assert!(!ct_eq(b"", b"a"));
    }

    #[test]
    fn gate_rules() {
        let ok = [
            ("host", "127.0.0.1:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&ok), &g()), Ok(()));
        let local = [
            ("host", "localhost:38517"),
            ("authorization", "bearer abc123"),
        ];
        assert_eq!(check(&headers(&local), &g()), Ok(()));
        let wrong_host = [
            ("host", "evil.com:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(
            check(&headers(&wrong_host), &g()),
            Err(StatusCode::FORBIDDEN)
        );
        let wrong_port = [("host", "127.0.0.1:80"), ("authorization", "Bearer abc123")];
        assert_eq!(
            check(&headers(&wrong_port), &g()),
            Err(StatusCode::FORBIDDEN)
        );
        let origin = [
            ("host", "127.0.0.1:38517"),
            ("origin", "https://evil.com"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&origin), &g()), Err(StatusCode::FORBIDDEN));
        let no_token = [("host", "127.0.0.1:38517")];
        assert_eq!(
            check(&headers(&no_token), &g()),
            Err(StatusCode::UNAUTHORIZED)
        );
        let bad = [
            ("host", "127.0.0.1:38517"),
            ("authorization", "Bearer nope"),
        ];
        assert_eq!(check(&headers(&bad), &g()), Err(StatusCode::UNAUTHORIZED));
    }

    #[test]
    fn parse_accepts_hosts_and_optional_ports() {
        assert_eq!(
            AllowedHosts::parse("host.docker.internal").unwrap(),
            AllowedHosts(vec![AllowedHost {
                name: "host.docker.internal".into(),
                port: None,
            }])
        );
        assert_eq!(
            AllowedHosts::parse("host.docker.internal:38518").unwrap(),
            AllowedHosts(vec![AllowedHost {
                name: "host.docker.internal".into(),
                port: Some(38518),
            }])
        );
        assert_eq!(
            AllowedHosts::parse("  Host.Docker.Internal:8080 , Gateway , ").unwrap(),
            AllowedHosts(vec![
                AllowedHost {
                    name: "host.docker.internal".into(),
                    port: Some(8080),
                },
                AllowedHost {
                    name: "gateway".into(),
                    port: None,
                },
            ])
        );
        assert_eq!(AllowedHosts::parse("").unwrap(), AllowedHosts::default());
        assert_eq!(AllowedHosts::parse(",").unwrap(), AllowedHosts::default());
        assert_eq!(
            AllowedHosts::parse("host.docker.internal,").unwrap(),
            AllowedHosts::parse("host.docker.internal").unwrap()
        );
    }

    #[test]
    fn parse_rejects_urls_and_bad_ports() {
        for raw in [
            "http://host.docker.internal:38518",
            "host.docker.internal:38518/mcp",
            "host.docker.internal:",
            "host.docker.internal:0",
            "host.docker.internal:abc",
            "ho st",
            "[::1]:38518",
        ] {
            let err = AllowedHosts::parse(raw).unwrap_err();
            assert!(err.contains("host:port"), "{raw} -> {err}");
            assert!(err.contains(raw), "{raw} -> {err}");
        }
    }

    #[test]
    fn host_only_entry_needs_the_gate_port() {
        let gate = gate_allowing("host.docker.internal");
        let ok = [
            ("host", "host.docker.internal:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&ok), &gate), Ok(()));

        let other_port = [
            ("host", "host.docker.internal:38518"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(
            check(&headers(&other_port), &gate),
            Err(StatusCode::FORBIDDEN)
        );

        let no_port = [
            ("host", "host.docker.internal"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&no_port), &gate), Err(StatusCode::FORBIDDEN));

        let other_host = [
            ("host", "gateway.internal:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(
            check(&headers(&other_host), &gate),
            Err(StatusCode::FORBIDDEN)
        );

        // An allowlisted host does not get past the browser rule.
        let origin = [
            ("host", "host.docker.internal:38517"),
            ("origin", "https://evil.example"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&origin), &gate), Err(StatusCode::FORBIDDEN));

        // The token is still required.
        let no_token = [("host", "host.docker.internal:38517")];
        assert_eq!(
            check(&headers(&no_token), &gate),
            Err(StatusCode::UNAUTHORIZED)
        );

        // A `Host` header is a DNS name, so its case does not matter.
        let upper = [
            ("host", "Host.Docker.Internal:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&upper), &gate), Ok(()));
    }

    #[test]
    fn entry_with_a_port_matches_only_that_port() {
        let gate = gate_allowing("host.docker.internal:38518");
        let listed = [
            ("host", "host.docker.internal:38518"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(check(&headers(&listed), &gate), Ok(()));

        // The gate's own port is not covered by an explicit-port entry.
        let gate_port = [
            ("host", "host.docker.internal:38517"),
            ("authorization", "Bearer abc123"),
        ];
        assert_eq!(
            check(&headers(&gate_port), &gate),
            Err(StatusCode::FORBIDDEN)
        );
    }
}
