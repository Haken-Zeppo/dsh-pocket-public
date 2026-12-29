# 图标来源与许可

本项目界面图标与启动器图标中的部分图形取自 [Lucide Icons](https://lucide.dev/)，项目地址：<https://github.com/lucide-icons/lucide>。
0.8.14 新增的 chevron-up、arrow-left、ellipsis-vertical、x、qr-code、arrow-down-to-line、
circle-check、refresh-cw 取自 `lucide-static@0.544.0`（via <https://unpkg.com/lucide-static@0.544.0/icons/>）。

Lucide 图标采用 ISC License：

> ISC License
>
> Copyright (c) 2026 Lucide Icons and Contributors
>
> Permission to use, copy, modify, and/or distribute this software for any
> purpose with or without fee is hereby granted, provided that the above
> copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
> REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
> AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
> INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
> LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
> OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
> PERFORMANCE OF THIS SOFTWARE.

完整许可文本：<https://lucide.dev/license>

Lucide 官方许可说明中注明部分图标源自 Feather Icons（MIT License，Copyright (c) 2013-present Cole Bemis），相关版权与许可声明按其原文保留：<https://github.com/feathericons/feather/blob/main/LICENSE>

图标以 24×24 viewBox、2px 描边、round linecap/linejoin 的 SVG 路径转换为 Compose `ImageVector`，或写入 Android adaptive icon 的 vector drawable。启动器前景使用 Lucide `monitor-smartphone` 图形，背景色使用应用品牌紫色。

0.8.14 起界面中的返回、关闭、更多、扫码等图标也改用 Lucide 矢量路径，不再依赖
`androidx.compose.material:material-icons-extended`。品牌形状与扫码取景框为本项目自有功能图形。

## 设备图标（Phosphor Icons）

设备图标选择器的 20 枚预设图标取自 [Phosphor Icons](https://phosphoricons.com/) 的 Fill 字重，版本固定为 npm 包 `@phosphor-icons/core@2.1.1`，来源为 <https://unpkg.com/@phosphor-icons/core@2.1.1/assets/fill/> 下的 `*-fill.svg`。使用的 20 枚是：
`git-branch`（开发）、`flask`（实验）、`rocket`（上线）、`robot`（自动化）、`wrench`（维护）、
`briefcase`（工作）、`book-open`（学习）、`palette`（设计）、`pen-nib`（写作）、`camera`（摄影）、
`house`（居家）、`headphones`（音乐）、`film-strip`（影音）、`game-controller`（游戏）、`coffee`（咖啡）、
`shield-check`（安全）、`archive`（归档）、`globe`（网络）、`sparkle`（灵感）、`clock`（定时）。

这些图标仅将其 SVG 路径数据转换为 Android Compose `ImageVector` 与注入左侧栏的内联 SVG 路径，未修改图形。Phosphor Icons 采用 MIT License：

> MIT License
>
> Copyright (c) 2023 Phosphor Icons
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## 焦点通知运行图标

`android/app/src/main/res/drawable/ic_pocket_running.xml` 的 `spinner-gap` 图形取自同一
`@phosphor-icons/core@2.1.1` 的 `regular` 字重
（<https://unpkg.com/@phosphor-icons/core@2.1.1/assets/regular/spinner-gap.svg>），用于小米焦点通知的岛图标。
仅将 SVG 路径转换为 Android vector drawable，未修改图形；许可同上（Phosphor Icons，MIT）。
