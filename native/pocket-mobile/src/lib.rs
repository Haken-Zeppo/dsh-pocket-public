use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use jni::JNIEnv;
use jni::JavaVM;
use jni::objects::{GlobalRef, JByteArray, JClass, JObject, JString, JValue};
use jni::sys::{JNI_FALSE, JNI_TRUE, jboolean, jlong};
use pocket_net::{
    ClientConnection, PathSnapshot, connect_client, connect_client_with_addrs, connect_lan_first,
    fetch_health, load_or_create_secret, set_keep_alive_ms,
};
use tokio::runtime::Runtime;
use tokio::sync::mpsc;

enum Command {
    SendText(String),
    SendBinary(Vec<u8>),
    RequestUpgrade,
    Close,
}

static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
static NEXT_HANDLE: AtomicI64 = AtomicI64::new(1);
static HANDLES: OnceLock<StdMutex<HashMap<jlong, mpsc::UnboundedSender<Command>>>> =
    OnceLock::new();

fn runtime() -> Result<&'static Runtime, String> {
    RUNTIME
        .get_or_init(|| Runtime::new().map_err(|error| error.to_string()))
        .as_ref()
        .map_err(Clone::clone)
}

fn handles() -> &'static StdMutex<HashMap<jlong, mpsc::UnboundedSender<Command>>> {
    HANDLES.get_or_init(|| StdMutex::new(HashMap::new()))
}

fn java_error(error: jni::errors::Error) -> String {
    error.to_string()
}

/// 每台主机使用独立的端点种子目录，避免多台设备并发建连时争用同一个 identity 文件。
fn host_state_dir(state_dir: &str, host_endpoint_id: &str) -> PathBuf {
    let mut key = String::new();
    for ch in host_endpoint_id.chars().take(64) {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            key.push(ch);
        }
    }
    if key.is_empty() {
        key.push_str("default");
    }
    PathBuf::from(state_dir).join(key)
}

fn read_string(env: &mut JNIEnv, value: &JString) -> Result<String, String> {
    let text = env.get_string(value).map_err(java_error)?;
    Ok(String::from(text))
}

fn check_exception(env: &mut JNIEnv, callback: &str) -> Result<(), String> {
    if env.exception_check().map_err(java_error)? {
        let _ = env.exception_clear();
        Err(format!("Java callback {callback} threw an exception"))
    } else {
        Ok(())
    }
}

fn emit_ready(vm: &JavaVM, callback: &GlobalRef, endpoint_id: &str) -> Result<(), String> {
    let mut env = vm.attach_current_thread().map_err(java_error)?;
    let value = env.new_string(endpoint_id).map_err(java_error)?;
    env.call_method(
        callback.as_obj(),
        "onReady",
        "(Ljava/lang/String;)V",
        &[JValue::Object(&JObject::from(value))],
    )
    .map_err(java_error)?;
    check_exception(&mut env, "onReady")
}

fn emit_text(vm: &JavaVM, callback: &GlobalRef, text: &str) -> Result<(), String> {
    let mut env = vm.attach_current_thread().map_err(java_error)?;
    let value = env.new_string(text).map_err(java_error)?;
    env.call_method(
        callback.as_obj(),
        "onText",
        "(Ljava/lang/String;)V",
        &[JValue::Object(&JObject::from(value))],
    )
    .map_err(java_error)?;
    check_exception(&mut env, "onText")
}

fn emit_binary(vm: &JavaVM, callback: &GlobalRef, bytes: &[u8]) -> Result<(), String> {
    let mut env = vm.attach_current_thread().map_err(java_error)?;
    let value = env.byte_array_from_slice(bytes).map_err(java_error)?;
    env.call_method(
        callback.as_obj(),
        "onBinary",
        "([B)V",
        &[JValue::Object(&JObject::from(value))],
    )
    .map_err(java_error)?;
    check_exception(&mut env, "onBinary")
}

fn emit_path(vm: &JavaVM, callback: &GlobalRef, json: &str) -> Result<(), String> {
    let mut env = vm.attach_current_thread().map_err(java_error)?;
    let value = env.new_string(json).map_err(java_error)?;
    env.call_method(
        callback.as_obj(),
        "onPath",
        "(Ljava/lang/String;)V",
        &[JValue::Object(&JObject::from(value))],
    )
    .map_err(java_error)?;
    check_exception(&mut env, "onPath")
}

fn emit_closed(vm: &JavaVM, callback: &GlobalRef, reason: &str) {
    let result = (|| -> Result<(), String> {
        let mut env = vm.attach_current_thread().map_err(java_error)?;
        let value = env.new_string(reason).map_err(java_error)?;
        env.call_method(
            callback.as_obj(),
            "onClosed",
            "(Ljava/lang/String;)V",
            &[JValue::Object(&JObject::from(value))],
        )
        .map_err(java_error)?;
        check_exception(&mut env, "onClosed")
    })();
    if let Err(error) = result {
        eprintln!("dsh-pocket-mobile: onClosed failed: {error}");
    }
}

fn path_json(snapshot: &PathSnapshot) -> String {
    serde_json::json!({
        "path": format!("{:?}", snapshot.path_kind),
        "upgrade": format!("{:?}", snapshot.upgrade_phase),
        "rttMs": snapshot.rtt_ms,
        "remoteAddr": snapshot.remote_addr,
        "diagnostic": snapshot.diagnostic,
    })
    .to_string()
}

#[allow(clippy::too_many_arguments)]
async fn run_session(
    vm: &JavaVM,
    callback: &GlobalRef,
    state_dir: String,
    server_url: String,
    relay_only: bool,
    pairing_code: String,
    host_endpoint_id: String,
    direct_addrs: Vec<String>,
    mut commands: mpsc::UnboundedReceiver<Command>,
) -> Result<(), String> {
    let secret_path = host_state_dir(&state_dir, &host_endpoint_id).join("endpoint.secret");
    let secret = tokio::task::spawn_blocking(move || load_or_create_secret(&secret_path))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    // 有主机上报过的直连地址就直接用，跳过 mDNS/中继候选；否则同网段先试局域网，
    // 局域网发现不到再回退中继。
    let mut connection: ClientConnection = if !relay_only && !direct_addrs.is_empty() {
        let health = fetch_health(&server_url)
            .await
            .map_err(|error| error.to_string())?;
        connect_client_with_addrs(
            secret,
            &health,
            relay_only,
            &host_endpoint_id,
            &pairing_code,
            direct_addrs.clone(),
            Instant::now() + Duration::from_secs(6),
        )
        .await
        .map_err(|error| error.to_string())?
    } else if relay_only {
        let health = fetch_health(&server_url)
            .await
            .map_err(|error| error.to_string())?;
        connect_client(
            secret,
            &health,
            relay_only,
            &host_endpoint_id,
            &pairing_code,
            Instant::now() + Duration::from_secs(10),
        )
        .await
        .map_err(|error| error.to_string())?
    } else {
        match connect_lan_first(
            secret,
            &host_endpoint_id,
            &pairing_code,
            Instant::now() + Duration::from_secs(20),
        )
        .await
        {
            Ok(connection) => connection,
            Err(_) => {
                let health = fetch_health(&server_url)
                    .await
                    .map_err(|error| error.to_string())?;
                connect_client(
                    secret,
                    &health,
                    relay_only,
                    &host_endpoint_id,
                    &pairing_code,
                    Instant::now() + Duration::from_secs(10),
                )
                .await
                .map_err(|error| error.to_string())?
            }
        }
    };
    emit_ready(vm, callback, connection.local_endpoint_id().as_str())?;

    let mut interval = tokio::time::interval(Duration::from_millis(500));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_path = String::new();

    let result: Result<(), String> = async {
        loop {
            tokio::select! {
                command = commands.recv() => {
                    match command {
                        Some(Command::SendText(text)) => {
                            connection.send_text(text).await.map_err(|error| error.to_string())?;
                        }
                        Some(Command::SendBinary(data)) => {
                            connection.send_binary(data).await.map_err(|error| error.to_string())?;
                        }
                        Some(Command::RequestUpgrade) => {
                            let _ = connection.request_upgrade();
                        }
                        Some(Command::Close) | None => break,
                    }
                }
                incoming = connection.recv_link() => {
                    match incoming.map_err(|error| error.to_string())? {
                        Some(message) => match message.kind() {
                            pocket_net::MessageKind::Text => {
                                let text = std::str::from_utf8(message.payload())
                                    .map_err(|error| error.to_string())?;
                                emit_text(vm, callback, text)?;
                            }
                            pocket_net::MessageKind::Binary => {
                                emit_binary(vm, callback, message.payload())?;
                            }
                        },
                        None => break,
                    }
                }
                _ = interval.tick() => {
                    let json = path_json(&connection.path_snapshot());
                    if json != last_path {
                        emit_path(vm, callback, &json)?;
                        last_path = json;
                    }
                }
            }
        }
        Ok(())
    }
    .await;

    let _ = connection.shutdown(Duration::from_millis(800)).await;
    result
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_start<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    state_dir: JString<'local>,
    server_url: JString<'local>,
    relay_only: jboolean,
    pairing_code: JString<'local>,
    host_endpoint_id: JString<'local>,
    direct_addrs: JString<'local>,
    callback: JObject<'local>,
) -> jlong {
    let parsed = (|| -> Result<_, String> {
        let state_dir = read_string(&mut env, &state_dir)?;
        let server_url = read_string(&mut env, &server_url)?;
        let pairing_code = read_string(&mut env, &pairing_code)?;
        let host_endpoint_id = read_string(&mut env, &host_endpoint_id)?;
        let direct_addrs = read_string(&mut env, &direct_addrs)?
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let vm = env.get_java_vm().map_err(java_error)?;
        let callback = env.new_global_ref(&callback).map_err(java_error)?;
        let runtime = runtime()?;
        Ok((
            state_dir,
            server_url,
            pairing_code,
            host_endpoint_id,
            direct_addrs,
            vm,
            callback,
            runtime,
        ))
    })();
    let (
        state_dir,
        server_url,
        pairing_code,
        host_endpoint_id,
        direct_addrs,
        vm,
        callback,
        runtime,
    ) = match parsed {
        Ok(parts) => parts,
        Err(error) => {
            eprintln!("dsh-pocket-mobile: start rejected: {error}");
            return 0;
        }
    };

    let id = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = mpsc::unbounded_channel();
    handles()
        .lock()
        .expect("handles poisoned")
        .insert(id, sender);
    runtime.spawn(async move {
        let outcome = run_session(
            &vm,
            &callback,
            state_dir,
            server_url,
            relay_only != 0,
            pairing_code,
            host_endpoint_id,
            direct_addrs,
            receiver,
        )
        .await;
        let reason = match outcome {
            Ok(()) => "connection closed".to_owned(),
            Err(error) => error,
        };
        emit_closed(&vm, &callback, &reason);
        handles().lock().expect("handles poisoned").remove(&id);
    });
    id
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_sendText<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
    text: JString<'local>,
) -> jboolean {
    let Ok(text) = read_string(&mut env, &text) else {
        return JNI_FALSE;
    };
    let sent = handles()
        .lock()
        .ok()
        .and_then(|handles| handles.get(&handle)?.send(Command::SendText(text)).ok())
        .is_some();
    if sent { JNI_TRUE } else { JNI_FALSE }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_sendBinary<'local>(
    env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
    data: JByteArray<'local>,
) -> jboolean {
    let Ok(bytes) = env.convert_byte_array(&data) else {
        return JNI_FALSE;
    };
    let sent = handles()
        .lock()
        .ok()
        .and_then(|handles| handles.get(&handle)?.send(Command::SendBinary(bytes)).ok())
        .is_some();
    if sent { JNI_TRUE } else { JNI_FALSE }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_requestUpgrade(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) -> jboolean {
    let sent = handles()
        .lock()
        .ok()
        .and_then(|handles| handles.get(&handle)?.send(Command::RequestUpgrade).ok())
        .is_some();
    if sent { JNI_TRUE } else { JNI_FALSE }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_close(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    if let Ok(handles) = handles().lock()
        && let Some(sender) = handles.get(&handle)
    {
        let _ = sender.send(Command::Close);
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_dshmobile_pocket_NativePocket_setKeepAlive(
    _env: JNIEnv,
    _class: JClass,
    ms: jlong,
) {
    set_keep_alive_ms(ms.max(0) as u64);
}
