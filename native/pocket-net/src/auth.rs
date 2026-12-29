/// DSH 自己的线缆域分隔，采用独立的域前缀隔离鉴权摘要。
pub const AUTH_DOMAIN: &[u8] = b"dshpocket-auth-v1:";
/// 同账号信任路径使用的固定 credential；它不含秘密，只有 TLS 身份和白名单能授权。
pub const TRUSTED_PEER_CREDENTIAL: &[u8] = b"trusted-peer";

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AuthMethod {
    PairingCode,
    TrustedPeer,
}

/// 生成带 DSH 域分隔前缀的挑战响应摘要。
pub fn proof(server_nonce: &[u8; 32], client_nonce: &[u8; 16], credential: &[u8]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(AUTH_DOMAIN);
    hasher.update(server_nonce);
    hasher.update(client_nonce);
    hasher.update(credential);
    *hasher.finalize().as_bytes()
}

pub fn proof_for(
    method: AuthMethod,
    server_nonce: &[u8; 32],
    client_nonce: &[u8; 16],
    pairing_code: &str,
) -> [u8; 32] {
    let credential = match method {
        AuthMethod::PairingCode => pairing_code.as_bytes(),
        AuthMethod::TrustedPeer => TRUSTED_PEER_CREDENTIAL,
    };
    proof(server_nonce, client_nonce, credential)
}

/// 恒定时间比较完整摘要；长度不符直接失败，不读取候选切片之外的内存。
pub fn verify(expected: &[u8; 32], candidate: &[u8]) -> bool {
    if candidate.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&left, &right) in expected.iter().zip(candidate) {
        diff |= left ^ right;
    }
    diff == 0
}

/// 与现有插件/手机端的配对码格式一致：6–128 位 ASCII 字母、数字、下划线或连字符。
pub fn is_valid_pairing_code(code: &str) -> bool {
    (6..=128).contains(&code.len())
        && code
            .bytes()
            .all(|value| value.is_ascii_alphanumeric() || value == b'_' || value == b'-')
}
