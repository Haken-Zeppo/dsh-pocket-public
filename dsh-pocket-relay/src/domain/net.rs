//! IPv4/IPv6 无类别域间路由（CIDR）网段值对象，用于可信反向代理来源匹配。

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    str::FromStr,
};

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::ServerError;

/// IPv4/IPv6 无类别域间路由（CIDR）网段值对象，支持单个 IP（自动按 `/32` 或 `/128` 解释）与网段匹配。
///
/// 设计说明：以纯标准库位掩码实现 CIDR 校验与包含判定，避免引入额外外部依赖；
/// 匹配时自动执行 `IpAddr::to_canonical()`，确保双栈套接字上的 IPv4-mapped IPv6（如 `::ffff:127.0.0.1`）
/// 能够正确命中 `127.0.0.1/32`。
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct IpCidr {
    network: IpAddr,
    prefix_len: u8,
}

impl IpCidr {
    /// 构造规范化后的 `IpCidr`，自动校验前缀长度上限并将主机位清零。
    pub fn new(ip: IpAddr, prefix_len: u8) -> Result<Self, ServerError> {
        let canonical = ip.to_canonical();
        match canonical {
            IpAddr::V4(v4) => {
                if prefix_len > 32 {
                    return Err(ServerError::Config(format!(
                        "IPv4 CIDR 前缀长度 `{prefix_len}` 超出 0..=32 范围"
                    )));
                }
                let masked = Ipv4Addr::from(u32::from(v4) & ipv4_mask(prefix_len));
                Ok(Self {
                    network: IpAddr::V4(masked),
                    prefix_len,
                })
            }
            IpAddr::V6(v6) => {
                if prefix_len > 128 {
                    return Err(ServerError::Config(format!(
                        "IPv6 CIDR 前缀长度 `{prefix_len}` 超出 0..=128 范围"
                    )));
                }
                let masked = Ipv6Addr::from(u128::from(v6) & ipv6_mask(prefix_len));
                Ok(Self {
                    network: IpAddr::V6(masked),
                    prefix_len,
                })
            }
        }
    }

    /// 判断给定 IP（自动规范化 IPv4-mapped IPv6）是否落在当前 CIDR 网段内。
    pub fn contains(&self, ip: IpAddr) -> bool {
        let canonical = ip.to_canonical();
        match (self.network, canonical) {
            (IpAddr::V4(net), IpAddr::V4(target)) => {
                let mask = ipv4_mask(self.prefix_len);
                (u32::from(target) & mask) == u32::from(net)
            }
            (IpAddr::V6(net), IpAddr::V6(target)) => {
                let mask = ipv6_mask(self.prefix_len);
                (u128::from(target) & mask) == u128::from(net)
            }
            _ => false,
        }
    }

    /// 返回主机位已清零的网络地址。
    pub const fn network(&self) -> IpAddr {
        self.network
    }

    /// 返回前缀位宽（IPv4 为 `0..=32`，IPv6 为 `0..=128`）。
    pub const fn prefix_len(&self) -> u8 {
        self.prefix_len
    }
}

impl FromStr for IpCidr {
    type Err = ServerError;

    /// 解析 `IP/PREFIX` 或单个 `IP`（自动视作 `/32` 或 `/128`）为 `IpCidr`。
    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ServerError::Config("CIDR 网段不能为空".to_owned()));
        }
        if let Some((ip_str, prefix_str)) = trimmed.split_once('/') {
            let ip = IpAddr::from_str(ip_str.trim()).map_err(|err| {
                ServerError::Config(format!("非法 CIDR IP 地址 `{trimmed}`：{err}"))
            })?;
            let prefix_len = prefix_str
                .trim()
                .parse::<u8>()
                .map_err(|_| ServerError::Config(format!("非法 CIDR 前缀长度 `{trimmed}`")))?;
            Self::new(ip, prefix_len)
        } else {
            let ip = IpAddr::from_str(trimmed)
                .map_err(|err| ServerError::Config(format!("非法代理 IP `{trimmed}`：{err}")))?;
            let canonical = ip.to_canonical();
            let prefix_len = match canonical {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            Self::new(canonical, prefix_len)
        }
    }
}

impl fmt::Display for IpCidr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.network, self.prefix_len)
    }
}

impl Serialize for IpCidr {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for IpCidr {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        raw.parse().map_err(serde::de::Error::custom)
    }
}

/// 计算 IPv4 前缀位掩码，安全处理 `prefix_len == 0` 避免移位溢出。
const fn ipv4_mask(prefix_len: u8) -> u32 {
    if prefix_len == 0 {
        0
    } else {
        u32::MAX << (32 - prefix_len)
    }
}

/// 计算 IPv6 前缀位掩码，安全处理 `prefix_len == 0` 避免移位溢出。
const fn ipv6_mask(prefix_len: u8) -> u128 {
    if prefix_len == 0 {
        0
    } else {
        u128::MAX << (128 - prefix_len)
    }
}
