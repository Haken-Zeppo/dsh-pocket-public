# DSH Pocket Relay HTTP API（v1）

本文档描述 DSH Pocket Relay 的 HTTP JSON API。基础地址是部署的 HTTP(S) 根地址；默认本地监听 `http://127.0.0.1:21116`，公开部署通常由反向代理提供 HTTPS。响应使用 `Content-Type: application/json; charset=utf-8`。

## `GET /api/v1/health`

无需鉴权。返回服务状态及客户端需要的传输配置：

```json
{
  "status": "ok",
  "version": "0.1.0",
  "relay_url": "https://relay.example.com",
  "embedded_relay_enabled": true,
  "relay_quic_port": 7842,
  "relay_stun_ports": [3478, 3479],
  "relay_quic_cert_pem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n",
  "nat_discovery": {
    "version": 2,
    "stun_sites": [{ "id": "embedded", "host": "relay.example.com", "ports": [3478, 3479], "supports_rfc5780": false }],
    "qad": [{ "relay_url": "https://relay.example.com", "host": "relay.example.com", "port": 7842 }]
  }
}
```

- `relay_quic_cert_pem` 用于固定校验 QAD 证书；客户端不能跳过 TLS 校验。
- `nat_discovery` 是可选字段，读取其中的 STUN 站点、QAD 主机和端口；旧字段 `relay_quic_port` 与 `relay_stun_ports` 始终表示实际绑定端口。
- 禁用内置 Relay 时 `relay_url` 可为 `null`；禁用 QAD 时 `relay_quic_port` 为 `null`。

## `/relay`、`/ping` 与 `/generate_204`

内置 Relay 可用时，主 HTTP 端口提供同源的 `/relay`、`/relay/*`（含 WebSocket Upgrade）以及 `/ping`、`/generate_204`，用于 HTTP 反向代理下转发 Relay 和 captive-portal 探测；`/api/v1/health` 会报告客户端应连接的地址。

## 出站实例遥测（默认关闭）

relay 本身不提供遥测接收 API。仅在 `DSH_POCKET_RELAY_ANALYTICS=on` 时，后台任务才会向 `analytics_endpoint`（默认 `https://dshrelay.hakeno.xyz/api/v1/ingest/instances`）发送 `POST` 请求，`Content-Type: application/json`，配置 `analytics_token` 时附带 `Authorization: Bearer <token>`：

```json
{
  "instance_id": "11111111-1111-4111-8111-111111111111",
  "version": "0.2.0",
  "image_tag": "ghcr.io/example/relay:0.2.0",
  "public_url": "https://relay.example.com",
  "active_connections": 0,
  "bytes": 0
}
```

接收端返回 2xx 视为成功；非 2xx 或网络错误只记录警告并在下一轮重试。`active_connections` 与 `bytes` 当前固定为 `0`。字段与配置说明见 [README 的实例遥测小节](../README.md#实例遥测opt-in)。

部署与全部配置项见 [README](../README.md)。
