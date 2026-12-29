use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum IdentityError {
    #[error("identity file I/O: {0}")]
    Io(#[from] io::Error),
    #[error("identity file must contain exactly 64 hexadecimal characters")]
    InvalidFormat,
}

fn decode_secret(raw: &str) -> Result<[u8; 32], IdentityError> {
    let raw = raw.trim();
    if raw.len() != 64 || !raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(IdentityError::InvalidFormat);
    }
    let mut secret = [0u8; 32];
    for (index, byte) in secret.iter_mut().enumerate() {
        let pair = &raw[index * 2..index * 2 + 2];
        *byte = u8::from_str_radix(pair, 16).map_err(|_| IdentityError::InvalidFormat)?;
    }
    Ok(secret)
}

fn encode_secret(secret: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for byte in secret {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn read_secret(path: &Path) -> Result<[u8; 32], IdentityError> {
    decode_secret(&fs::read_to_string(path)?)
}

/// 读取持久 Ed25519 种子；文件不存在时生成一次并独占创建，已有文件绝不覆盖。
pub fn load_or_create_secret(path: &Path) -> Result<[u8; 32], IdentityError> {
    if let Ok(secret) = fs::read_to_string(path) {
        return decode_secret(&secret);
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret)
        .map_err(|error| io::Error::other(format!("random source failed: {error}")))?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(path) {
        Ok(mut file) => {
            file.write_all(encode_secret(&secret).as_bytes())?;
            file.sync_all()?;
            Ok(secret)
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => read_secret(path),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_a_stable_secret_without_overwriting_it() {
        let directory = std::env::temp_dir().join(format!(
            "dsh-pocket-identity-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("endpoint.secret");
        let first = load_or_create_secret(&path).unwrap();
        let second = load_or_create_secret(&path).unwrap();
        assert_eq!(first, second);
        assert_eq!(fs::read_to_string(&path).unwrap().len(), 64);
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn rejects_a_truncated_secret_file() {
        let directory = std::env::temp_dir().join(format!(
            "dsh-pocket-identity-test-bad-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("endpoint.secret");
        fs::write(&path, "not-a-key").unwrap();
        assert!(matches!(
            load_or_create_secret(&path),
            Err(IdentityError::InvalidFormat)
        ));
        let _ = fs::remove_dir_all(&directory);
    }
}
