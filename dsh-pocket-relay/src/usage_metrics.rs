//! 中继最小用量计数：活跃的 `/relay` WebSocket 隧道数与累计字节数。
//!
//! 只用于实例遥测的 `active_connections` / `bytes` 字段，不落盘、不含任何标识。

use std::sync::atomic::{AtomicI64, Ordering};

static ACTIVE_CONNECTIONS: AtomicI64 = AtomicI64::new(0);
static BYTES_TOTAL: AtomicI64 = AtomicI64::new(0);

/// 一条活跃隧道；Drop 时把活跃连接数减一。
pub struct ConnectionGuard;

pub fn connection_opened() -> ConnectionGuard {
    ACTIVE_CONNECTIONS.fetch_add(1, Ordering::Relaxed);
    ConnectionGuard
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        ACTIVE_CONNECTIONS.fetch_sub(1, Ordering::Relaxed);
    }
}

pub fn add_bytes(bytes: u64) {
    let clamped = bytes.min(i64::MAX as u64) as i64;
    BYTES_TOTAL.fetch_add(clamped, Ordering::Relaxed);
}

/// 返回 (当前活跃隧道数, 进程启动以来经隧道的字节总数)。
pub fn snapshot() -> (i64, i64) {
    (
        ACTIVE_CONNECTIONS.load(Ordering::Relaxed),
        BYTES_TOTAL.load(Ordering::Relaxed),
    )
}
