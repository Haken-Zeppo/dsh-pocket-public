# 第三方软件声明

本项目包含第三方开源源码，并按 `GPL-3.0-or-later` 分发；完整条款见仓库根 [LICENSE](LICENSE)。下表保留原始来源、固定版本和许可信息。

| 来源 | 固定版本 | 许可 | 在本项目中的位置与说明 |
| --- | --- | --- | --- |
| [kongweiguang/nndesk](https://github.com/kongweiguang/nndesk/tree/1219a3ccede648e330a98b5df29a1a064bdb4d97) | `1219a3ccede648e330a98b5df29a1a064bdb4d97`（0.1.31） | GPL-3.0-or-later | `third_party/nndesk/crates/{domain,protocol,application,transport}`；传输依赖快照，来源与本地补丁见 [UPSTREAM.md](third_party/nndesk/UPSTREAM.md)。 |
| [kongweiguang/nndesk-server](https://github.com/kongweiguang/nndesk-server/tree/46f7a883938ebd6d2e8f9744aaa1e0c762a7a2b5) | `46f7a883938ebd6d2e8f9744aaa1e0c762a7a2b5`（0.1.7） | GPL-3.0-or-later | `dsh-pocket-relay/`；以 DSH Pocket Relay 名称随项目维护，包含包名、二进制名、配置项和接口说明的适配改动。 |
| [n0-computer/iroh](https://github.com/n0-computer/iroh)（crates.io `iroh 1.5.0`） | 校验和 `40ac5d8330439176254581b6db4bc6f1d947d7cc741fda4e04b96d758addf1db` | 上游声明 `MIT OR Apache-2.0`，保留随包 `LICENSE-BSD3` | `third_party/iroh-1.5.0`，仅移除未使用的 `cdylib` crate-type，以规避 Windows GNU PE 导出上限，见 [VENDOR.md](third_party/iroh-1.5.0/VENDOR.md)。 |
| [n0-computer/iroh-address-lookups](https://github.com/n0-computer/iroh-address-lookups)（crates.io `iroh-mdns-address-lookup 0.6.1`） | `0.6.1` | 上游声明 `MIT OR Apache-2.0` | `third_party/iroh-mdns-address-lookup`，mDNS 查询改为在所有非环回 IPv4 网卡上发出，见下方修改说明。 |

传输快照的本地修改：

- `third_party/nndesk/crates/transport/Cargo.toml` 移除了未启用的可选 `str0m` 依赖和 `webrtc-host` 的实际实现；`webrtc-host` 特性名保留为空列表。未修改传输算法源码。
- `third_party/nndesk/crates/protocol/src/frame.rs` 将两个 ALPN 改为 DSH 的命名空间。
- `third_party/nndesk/crates/protocol/src/control.rs` 追加 DSH 专用的 `DshLink` 控制消息及长度上限。
- `third_party/nndesk/crates/transport/src/discovery.rs` 将 mDNS 服务名改为 `dshpocket`。
- `third_party/iroh-mdns-address-lookup/src/lib.rs` 的 mDNS 查询改为用 `if-addrs` 枚举所有非环回 IPv4 网卡并通过 `with_multicast_interfaces_v4` 发出：手机同时有蜂窝和 Wi-Fi 时默认只往单张网卡发，同网段主机收不到查询。`Cargo.toml` 相应增加 `if-addrs 0.13` 依赖。
- `dsh-pocket-relay/` 中的服务端从上游 0.1.7 源码改名并适配 DSH Pocket；CLI 开关形式、API 路径和协议字段保持兼容。

完整本地补丁与核对方法见 [third_party/nndesk/UPSTREAM.md](third_party/nndesk/UPSTREAM.md)。其余 Rust 依赖的版本由仓库根 `Cargo.lock` 固定，其许可随各 crate 分发。

分发 APK、插件或其他衍生二进制时，分发者须同时提供与二进制对应的完整源码，并保留上述版权、许可和修改说明。
