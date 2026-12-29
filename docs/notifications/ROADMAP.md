# DSH Pocket 通知系统路线图

当前已实现的能力与限制见 [README.md](README.md)。

以下为不接第三方推送 SDK 后仍未实现、或必须依赖外部平台/真机验证的事项。

## P0：上线前必须补

- [ ] 接小米 MiPush SDK：Android 推送 token（regId）注册、MiPush Receiver、token 轮换/注销
- [ ] 实现小米推送服务器适配：Relay Push Gateway 通过小米推送 API 发 opaque tickle（只带 eventId/endpointId）
- [ ] 向小米申请并开通「焦点通知 / 超级岛」权限，真机验证 `miui.focus.param` 模板字段
- [ ] 真实 Android 16 设备验证 Live Updates（`POST_PROMOTED_NOTIFICATIONS`、`android.requestPromotedOngoing`）
- [ ] Android 推送唤醒：系统 push Receiver + WorkManager/回前台补拉调度（无 SDK 时只能靠前台服务保活）
- [ ] FGS 类型架构改造：`dataSync` 在 Android 15 的 24h/6h 超时问题
- [ ] 多设备后台隧道的功耗与连接数预算：设备多时限制并发隧道数量

## P1：事件覆盖

- [ ] `jobs.events settled` 后台任务完成/失败通知
- [ ] `tools/result` / `tool/result` 工具失败通知
- [ ] `workflow/end` completed/error/cancelled 的普通提醒（当前只有 live 取消）
- [ ] `im/message` 入站消息
- [ ] `action-cards/decision`
- [ ] `plugin-manager/update-state` 更新结果
- [ ] 文件传输通知（设置已有 file 开关，但事件桥未接）
- [ ] 连接断开/重连状态通知（当前只有现有 FGS 常驻通知）

## P1：交互缺口

- [ ] 多问题批次的逐题作答（当前只对单问题提供选项按钮与内联回复，多问题走通知点击回 App）
- [ ] 通知点击定位到具体会话（当前按 hostId 切到对应设备，会话内定位未接）
- [ ] 通知历史/通知中心，支持查看已错过事件
- [ ] 通知权限被拒后的引导页/「打开系统通知设置」入口
- [ ] 内联回复的多轮续答（回答被判不合格时的追加输入）

## P2：可靠性与工程

- [ ] 去重、实时状态聚合和 pending action 跨进程持久化（当前内存态）
- [ ] 通知投递指标/日志：发送成功率、失败率、重试次数、TTL 丢弃统计
- [ ] Android 12–16 / HyperOS / 华为 / OPPO / vivo 真机与仪器测试矩阵
- [ ] Doze、低电、锁屏、免打扰、重启、后台冻结场景验收
- [ ] Play Console FGS 类型申报与厂商通道合规材料

## 本轮已完成（不接 SDK 可做项，不计入待办）

- 子智能体运行/完成/失败/目标事件静默，只保留其审批并归到根会话
- 审批/问答通知带会话标题、问题正文与前两个选项的快捷按钮，支持通知栏内联文字回复
- 通知动作走后台广播，不打开 App；超时、被取消或已处理时插件发 `notify-dismiss` 撤销手机通知
- 每台已绑定设备独立通知隧道（`HostNotificationHub`），切设备或退桌面仍能收通知，正文带设备名
- 实时状态跨设备汇总为一条常驻通知，小米超级岛只显示星芒与总任务数，展开后按设备列出明细
- 设置页隐藏 Push Gateway 配置入口并停掉回前台拉取
- 小米焦点通知覆盖一次性通知
- 独立 `xiaomiIsland` 开关、权限状态与系统通知设置入口
- 设置页 10 类通知开关 + 总开关
