use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use nndesk_domain::EndpointIdentity;
use pocket_net::transport::TransportError;
use pocket_net::{
    PocketEndpoint, PocketSession, close_bridge_socket, connect_bridge,
    endpoint_config_from_health, fetch_health_cached, host_authenticate, load_or_create_secret,
    pump_bridge,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, Notify, Semaphore};

#[derive(Deserialize)]
struct SidecarConfig {
    bridge_url: String,
    bridge_token: String,
    pairing_code: String,
    state_path: String,
    server_url: String,
    #[serde(default)]
    trusted_peers_path: Option<String>,
    #[serde(default = "default_relay_only")]
    relay_only: bool,
}

fn default_relay_only() -> bool {
    true
}

#[derive(Serialize)]
struct ReadyEvent<'a> {
    #[serde(rename = "type")]
    event_type: &'static str,
    endpoint_id: &'a str,
    peer_address: nndesk_application::ports::transport::PeerAddress,
}

#[derive(Default)]
struct PairingThrottle {
    failures: u32,
    blocked_until: Option<Instant>,
}

impl PairingThrottle {
    fn is_blocked(&mut self, now: Instant) -> bool {
        if self.blocked_until.is_some_and(|until| now < until) {
            return true;
        }
        self.blocked_until = None;
        false
    }

    fn failed(&mut self, now: Instant) {
        self.failures = self.failures.saturating_add(1);
        let exponent = self.failures.saturating_sub(1).min(5);
        let delay = Duration::from_secs(1u64 << exponent);
        self.blocked_until = Some(now + delay);
    }

    fn succeeded(&mut self) {
        self.failures = 0;
        self.blocked_until = None;
    }
}

type ThrottleMap = Arc<Mutex<std::collections::HashMap<String, PairingThrottle>>>;

#[derive(Clone)]
struct SidecarState {
    bridge_url: String,
    bridge_token: String,
    pairing_code: String,
    trusted_peers_path: Option<PathBuf>,
    throttle: ThrottleMap,
    pending: Arc<Semaphore>,
    tasks: Arc<Mutex<tokio::task::JoinSet<()>>>,
}

async fn close_with_reason(session: PocketSession, reason: &str) {
    if let Err(error) = session.close(reason, Duration::from_secs(2)).await {
        eprintln!("dsh-pocket-sidecar: closing session failed: {error}");
    }
}

async fn handle_session(
    mut session: PocketSession,
    state: SidecarState,
) -> Result<(), TransportError> {
    let remote: EndpointIdentity = session.remote_endpoint_id();
    {
        let mut throttle = state.throttle.lock().await;
        if throttle
            .entry(remote.as_str().to_owned())
            .or_default()
            .is_blocked(Instant::now())
        {
            drop(throttle);
            close_with_reason(session, "authentication throttled").await;
            return Ok(());
        }
    }

    let Ok(_permit) = state.pending.clone().try_acquire_owned() else {
        close_with_reason(session, "too many pending handshakes").await;
        return Ok(());
    };
    let trusted_peers = match &state.trusted_peers_path {
        Some(path) => tokio::fs::read_to_string(path)
            .await
            .ok()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .map(|ids| {
                ids.into_iter()
                    .filter_map(|id| EndpointIdentity::parse(id).ok())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let authentication = tokio::time::timeout(
        Duration::from_secs(10),
        host_authenticate(&mut session, &state.pairing_code, &trusted_peers),
    )
    .await;
    let authentication = match authentication {
        Ok(result) => result,
        Err(_) => {
            state
                .throttle
                .lock()
                .await
                .entry(remote.as_str().to_owned())
                .or_default()
                .failed(Instant::now());
            eprintln!("dsh-pocket-sidecar: authentication timed out");
            close_with_reason(session, "authentication timed out").await;
            return Ok(());
        }
    };
    match authentication {
        Ok(_) => {
            if let Some(entry) = state.throttle.lock().await.get_mut(remote.as_str()) {
                entry.succeeded();
            }
        }
        Err(error) => {
            state
                .throttle
                .lock()
                .await
                .entry(remote.as_str().to_owned())
                .or_default()
                .failed(Instant::now());
            eprintln!("dsh-pocket-sidecar: authentication failed: {error}");
            close_with_reason(session, "authentication failed").await;
            return Ok(());
        }
    }

    // 回环桥 token 只由 sidecar 持有，peer 查询参数因此可信地标识已鉴权的这一台手机。
    let separator = if state.bridge_url.contains('?') {
        '&'
    } else {
        '?'
    };
    let bridge_url = format!("{}{}peer={}", state.bridge_url, separator, remote.as_str());
    let bridge = tokio::time::timeout(
        Duration::from_secs(3),
        connect_bridge(&bridge_url, &state.bridge_token),
    )
    .await;
    let mut socket = match bridge {
        Ok(Ok(socket)) => socket,
        Ok(Err(error)) => {
            eprintln!("dsh-pocket-sidecar: local bridge unavailable: {error}");
            close_with_reason(session, "local bridge unavailable").await;
            return Ok(());
        }
        Err(_) => {
            eprintln!("dsh-pocket-sidecar: local bridge connection timed out");
            close_with_reason(session, "local bridge unavailable").await;
            return Ok(());
        }
    };
    let result = pump_bridge(&mut session, &mut socket).await;
    close_bridge_socket(&mut socket).await;
    let reason = match &result {
        Ok(_) => "bridge closed",
        Err(_) => "bridge failed",
    };
    close_with_reason(session, reason).await;
    result.map(|_| ()).map_err(|error| {
        eprintln!("dsh-pocket-sidecar: bridge session ended: {error}");
        TransportError::Upstream(error.to_string())
    })
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    let config: SidecarConfig = serde_json::from_str(&line)?;
    if config.bridge_token.is_empty()
        || config.state_path.is_empty()
        || config.server_url.is_empty()
    {
        return Err("bridge_token, state_path and server_url are required".into());
    }
    if !pocket_net::is_valid_pairing_code(&config.pairing_code) {
        return Err("pairing_code is missing or invalid".into());
    }
    let secret = load_or_create_secret(&PathBuf::from(&config.state_path))?;
    let cache_path = PathBuf::from(format!("{}.health.json", config.state_path));
    let (health, from_cache) = fetch_health_cached(&config.server_url, &cache_path).await?;
    if from_cache {
        eprintln!(
            "dsh-pocket-sidecar: server health unavailable; using cached Relay configuration"
        );
    }
    let endpoint_config = endpoint_config_from_health(&health, secret, config.relay_only)?;
    let endpoint = PocketEndpoint::bind(endpoint_config).await?;
    let endpoint_id = endpoint.local_endpoint_id();
    let peer_address = endpoint.local_peer_address()?;
    println!(
        "{}",
        serde_json::to_string(&ReadyEvent {
            event_type: "ready",
            endpoint_id: endpoint_id.as_str(),
            peer_address,
        })?
    );
    io::stdout().flush()?;

    let state = SidecarState {
        bridge_url: config.bridge_url,
        bridge_token: config.bridge_token,
        pairing_code: config.pairing_code,
        trusted_peers_path: config.trusted_peers_path.map(PathBuf::from),
        throttle: Arc::new(Mutex::new(std::collections::HashMap::new())),
        pending: Arc::new(Semaphore::new(8)),
        tasks: Arc::new(Mutex::new(tokio::task::JoinSet::new())),
    };

    // 父进程持有本进程 stdin 的写端；它退出后 stdin 读到 EOF，据此结束自身，避免残留成孤儿。
    let parent_gone = Arc::new(Notify::new());
    {
        let parent_gone = parent_gone.clone();
        std::thread::spawn(move || {
            let stdin = io::stdin();
            let mut buffer = String::new();
            loop {
                buffer.clear();
                match stdin.read_line(&mut buffer) {
                    Ok(0) => break,
                    Ok(_) => continue,
                    Err(_) => break,
                }
            }
            parent_gone.notify_one();
        });
    }

    loop {
        {
            let mut tasks = state.tasks.lock().await;
            while tasks.try_join_next().is_some() {}
        }
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            _ = parent_gone.notified() => {
                eprintln!("dsh-pocket-sidecar: parent process exited; shutting down");
                break;
            }
            accepted = endpoint.accept() => {
                match accepted {
                    Ok(session) => {
                        let state = state.clone();
                        let tasks = state.tasks.clone();
                        tasks.lock().await.spawn(async move {
                            if let Err(error) = handle_session(session, state).await {
                                eprintln!("dsh-pocket-sidecar: session task failed: {error}");
                            }
                        });
                    }
                    Err(error) => {
                        eprintln!("dsh-pocket-sidecar: endpoint accept failed: {error}");
                        break;
                    }
                }
            }
        }
    }

    state.tasks.lock().await.abort_all();
    endpoint
        .shutdown(Instant::now() + Duration::from_secs(3))
        .await?;
    Ok(())
}

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("dsh-pocket-sidecar: {error}");
        std::process::exit(1);
    }
}
