# 栖家 NestHub

栖家把 Home Assistant 已接入的家庭设备、状态和告警汇总到一个界面。网页和 Android 客户端共用同一套家庭账号、设备清单和历史。项目版本 **0.1.6** 对应 HAOS 应用安装版本 **1.4.7**。Android 客户端安装版本为 **1.4.6**。

## 最新页面预览

截图来自栖家网页，使用独立的演示数据。设备名、账号、房间、地图、告警和历史记录均为示例。

| 总览 | 设备清单 | 设置 |
| --- | --- | --- |
| <img src="docs/previews/overview.png" alt="总览和告警" width="234"> | <img src="docs/previews/devices.png" alt="设备清单和品牌筛选" width="234"> | <img src="docs/previews/settings.png" alt="设置与项目版本" width="234"> |

| 小佩双子星 | 小佩 MAX2 | 影像相册 |
| --- | --- | --- |
| <img src="docs/previews/petkit-feeder.png" alt="双粮仓与喂食计划" width="234"> | <img src="docs/previews/petkit-fountain.png" alt="饮水与维护记录" width="234"> | <img src="docs/previews/petkit-album.png" alt="每日回顾归档" width="234"> |

| 米家 | Neakasa | 石头 |
| --- | --- | --- |
| <img src="docs/previews/xiaomi.png" alt="米家设备状态与控制" width="234"> | <img src="docs/previews/neakasa.png" alt="猫砂盆状态和清洁操作" width="234"> | <img src="docs/previews/roborock-vacuum.png" alt="扫地机地图与控制" width="234"> |

[查看石头 Z1 洗护记录预览](docs/previews/roborock-washer.png)

[查看小佩事件片段播放页](docs/previews/petkit-player.png)

## 设备与控制

在「设备」连接品牌后，栖家会根据 Home Assistant 的设备和实体清单生成详情页。控件取决于具体型号、集成版本、账号权限、启用的实体以及设备在线状态。设备恢复在线后，点击「立即同步」可重新检查可用项。部分命令有状态回读，单向红外等操作只确认 Home Assistant 接收了指令。

| 品牌 | 设备和功能 | Home Assistant 集成 |
| --- | --- | --- |
| 小佩 PETKIT | 双子星显示两仓余粮、手动按仓加餐、喂食计划、相机单帧、日常设置和影像归档。MAX2 显示水位、水泵、滤芯、电量、近期饮水和维护记录，可使用集成提供的供水及滤芯操作。 | [Petkit Smart Devices](https://github.com/Jezza34000/homeassistant_petkit) 或 [RobertD502 PetKit](https://github.com/RobertD502/home-assistant-petkit)，择一使用。 |
| 米家 | 支持插座、音箱、空调、除湿机、取暖器、风扇、摄像机、门铃、电视红外等已接入设备。按实体显示电源、灯光、温度、湿度、风速、播放和其他支持的选项。摄像机和门铃显示集成提供的事件与参数，当前 Xiaomi Home 不提供实时画面。 | [小米官方 Xiaomi Home](https://github.com/XiaoMi/ha_xiaomi_home/blob/main/doc/README_zh.md)。 |
| Neakasa | 每台猫砂盆独立显示状态、猫砂、集便仓和可用的使用数据。清洁和平整取决于设备空闲、集便仓状态及按钮实体，操作前会再次检查状态。可修改已接入的童锁、自动清洁、自动掩埋、自动平整及静音设置。 | [兼容的 Neakasa 集成](https://github.com/tabascoz/hass-neakasa)，实体可用性取决于型号和版本。 |
| 石头 Roborock | P20 Pro 可查看地图、清扫状态、电量、耗材并使用集成支持的清扫指令。基座独立显示水箱、故障及集尘、洗拖布和烘干选项。Z1 显示洗护阶段、剩余时间、故障和逐次洗护记录，并按实机能力提供程序、温度、漂洗、脱水、烘干及启停操作。 | [Home Assistant Roborock](https://www.home-assistant.io/integrations/roborock/)，洗护控制需要集成实际注册对应实体。 |

在「设备 → 石头 Roborock → Z1 → 洗护记录」查看每次作业的开始、结束、结果及可读取的程序和参数，点击「更早记录」继续查看。栖家优先读取 Home Assistant Recorder 最近 10 天内仍可查询的实体历史，并持续用实体实时状态补记。数据保存在栖家服务端的 `nesthub.sqlite` 中。连接中断且 Recorder 没有保存对应状态时，可能漏记作业，或只显示首次观测时间及待确认的结束结果。

设备离线、无状态接口或集成尚未授权时，页面会显示对应提示。自动告警只使用有明确含义的信号，例如缺粮、缺水和集便仓已满。「设备」页支持按品牌筛选和隐藏设备，「记录」保留异常和恢复历史。隐藏设备可以随时恢复显示。

### 小佩喂食与相机

「喂食计划」显示上一次计划和接下来五次的日期、时间和两仓份量。设备支持单次取消时，点击餐次旁的「取消这次出粮」。当天餐次会立即提交，跨天餐次由栖家保留申请并在当天提交，提交前可以撤回。请在出粮时间前查看设备确认结果。上一次计划会显示设备可提供的执行状态，缺少历史数据时显示「执行状态未知」。

「查看相机」通过 Home Assistant 的 HLS 实时流取帧。每次点击「刷新画面」都会重新取帧。设备和 Home Assistant 直播流需要可用。

### 小佩影像相册

在 Petkit Smart Devices 的设备集成选项启用视频下载，选择出粮、进食和到访事件，并将媒体目录设为 `/media` 或 `/media/petkit`。小佩账号需要有对应设备的回放权限。栖家读取事件视频并归档为适合播放的 MP4，次日用 FFmpeg 合成最多 3 分钟的每日回顾。登录后即可播放当天片段与已归档回顾。

回顾日期按年、月、日联动筛选。选中年份后只列出对应月份，选中月份后只列出其中有视频的日期。今天即使还没有素材也可以选择。当天事件片段按最新到最早排列，每条在左侧显示从对应视频截取的缩略图。栖家归档时生成缩略图，也会在后台补齐已有片段的缩略图。打开片段后，在画面左右滑动，或用「较新片段」「较旧片段」切换同一天的视频。在栖家 Android 的播放页点击「保存到相册」，可查看视频传输进度并保存到手机系统相册。Android 8 和 9 首次保存需要写入权限。网页播放页支持下载 MP4。

手动导出的小佩原版可放在 `/media/petkit-vlog/<设备数字ID>/YYYY-MM-DD.mp4`。相册按北京时间索引，并优先展示原版。事件片段、回顾和缩略图保存在栖家的持久数据目录内，播放时直接读取本地文件。已归档的视频在会员到期后仍能回看，栖家也不再按日期自动清理。新片段仍取决于 Home Assistant 能否下载源视频。归档会持续占用本地磁盘空间，备份时请一并保留归档文件和 SQLite 索引。

## 安装与使用

### Home Assistant OS

1. 将 `config.yaml` 放到 HAOS 的 `/local_apps/nesthub_monitor/`。安装包中的 `release/` 可一同放入该目录，通过栖家向自家的 Android 客户端供应用更新。需要时通过 Samba 的 `local_apps` 共享传输。
2. 在 HAOS 应用商店检查更新，打开「栖家设备监控」，点击安装或更新。Supervisor 从 GitHub Container Registry 拉取与 `config.yaml` 版本一致的 amd64 镜像。更新现有本地应用时，继续使用原来的目录和应用标识。可在更新对话框里勾选更新前备份。
3. 首次启动前在应用配置页填写 `username` 和至少 10 个字符的 `initial_password`。已有部署沿用原账号。`ha_ui_url` 填写本机可访问的 Home Assistant 网页地址，以便从栖家打开品牌授权及相机页面。
4. 启动应用，通过 `http://<家庭服务器地址>:8787` 登录，打开「设备」并同步。先在 Home Assistant 安装对应集成并完成授权。

发布新版 HAOS 时，为对应源码推送 `haos-v<版本>` 标签，GitHub Actions 构建并测试镜像。确认 GHCR 上对应版本可匿名拉取后，把新版 `config.yaml` 放入原目录。首次发布需要在包设置中将镜像设为公开。HAOS 下一次检查更新时会显示新版本。

米家云端清单为可选项。将 `ha/custom_components/nesthub_inventory` 放入 Home Assistant 的 `custom_components/`，重启后添加「栖家 · 米家设备清单」。组件沿用 Xiaomi Home 的授权读取该账号可见的设备，令牌保存在 Home Assistant。已发现但缺少可控实体的设备依然可以列在清单里。

### DeepSeek 语音助手

「栖家 · DeepSeek 语音」作为 Home Assistant 自定义集成运行。Assist 可以先在本地匹配内置指令和自定义口令，未匹配的表达交给官方 DeepSeek API。DeepSeek 可以查询你选中的实体，并通过你选中的脚本执行预设动作。HA 原生 Assist 的实体开放设置与 DeepSeek 的脚本和查询清单分别配置。

1. 在 HAOS 中更新或安装「栖家设备监控」1.4.7 并启动应用。栖家会将随镜像提供的语音集成安装到 Home Assistant 的 `/config/custom_components/nesthub_voice`。确认栖家启动后，重启一次 Home Assistant Core，再到「设置 → 设备与服务 → 添加集成」搜索「栖家 · DeepSeek 语音」。独立安装时可以把 `ha/custom_components/nesthub_voice` 复制到同一目录。已有手动修改的同名集成时，以栖家应用日志里的安装提示为准。
2. 在集成表单填写为此助手单独创建的 DeepSeek API Key。凭据保存在 Home Assistant 的集成配置和相应备份中。请通过平时受信任的 HA 登录入口填写，并妥善保管备份。触发云端兜底时，DeepSeek 会收到转写后的指令、最近的对话文本，以及可用脚本和传感器的名称及实体 ID。最近的对话可能包含此前本地回复的状态信息。
3. 需要示例动作时，将 [语音示例包](ha/examples/nesthub_voice.yaml) 中的 `nesthub_demo_*` 实体 ID 替换成自己的实体，再保存到 `/config/packages/nesthub_voice.yaml`。可在「开发者工具 → 状态」查找实体 ID。按 [HA 配置包说明](https://www.home-assistant.io/docs/configuration/packages/) 在现有 `homeassistant:` 下启用 `packages: !include_dir_named packages`，或沿用已有的配置包目录。只安装所需设备的脚本和引用它们的口令自动化。先检查 HA 配置，再按需重载脚本和自动化或重启。
4. 在该集成的配置选项里勾选 DeepSeek 可以调用的脚本和可以读取的实体。动作脚本预先绑定目标，不接收模型参数。状态查询可选择实机可用的洗衣机剩余时间、喂食器缺粮、饮水机缺水、猫砂盆集便仓等实体。传感器缺失或不可用时，以助手提示为准。
5. 在「设置 → 语音助手」新增中文助手，会话代理选「栖家 · DeepSeek 语音」，启用「优先在本地处理命令」。给需要原生本地控制的实体启用 Assist，并配置中文别名。先在 Assist 对话框用文字测试，再配置中文语音识别和播报，在 Home Assistant Companion 手机端按键说话。

| 试说口令 | 预期行为 |
| --- | --- |
| 客厅空调设为二十六度制冷 | 示例的本地口令调用制冷脚本。 |
| 扫地机回去充电 | 示例的本地口令调用回充脚本。 |
| 能帮我把卧室风扇的风力放轻一档吗 | 本地未匹配时，DeepSeek 可调用已选中的降档脚本。脚本要求风扇正在运行。 |
| 洗衣机还要多久才结束 | 已选中洗衣机剩余时间实体时，可查询该实体的当前值。 |
| 把那个关了 | 目标不足以确定时应先追问。 |

自定义脚本可用 `stop` 和 `response_variable` 返回含 `status` 与 `message` 的映射，分别表示实际回读已确认（`confirmed`）、请求已提交（`accepted`）或操作被阻止（`blocked`）。单向红外等无法验证实际状态的动作可返回 `accepted`，并说明结果暂未确认。每个脚本应先验证设备状态与能力。喂食、猫砂盆清洁、洗护启动等动作首批建议保留在页面操作。

### Android

支持 Android 8.0 及以上。安装构建出的 APK，输入能访问的栖家服务地址并使用同一家庭账号登录。开启手机通知权限后，可在「设置」内测试通知。客户端需要能连接家庭服务才能接收告警。

当服务包含 `release/android-update.json` 和它对应的签名 APK 时，同签名 Android 客户端可以在「设置 → 应用更新」检查并下载安装。自行构建使用不同签名的 APK 需要单独安装，或沿用自己保存的原签名。

### 本地开发

需要 Node.js 24。以下是 PowerShell 中的本地启动示例，请按环境设置自己的测试密码。

```powershell
$env:NEST_USER = 'demo'
$env:NEST_PASSWORD = 'change-this-example-password'
node server.mjs
```

打开 `http://127.0.0.1:8787`，在「设置」配置 Home Assistant 地址与长期访问令牌。服务默认监听本机，数据目录默认为 `data/`。使用相机和影像归档时，应配置 `PETKIT_MEDIA_DIR` 并安装 FFmpeg。迁移数据时应从同一份备份恢复 SQLite 和 `master.key`，并单独保留 Home Assistant 的品牌授权。

```powershell
node --test
```

提交前应运行 API、设备实体映射、网页控制与媒体归档测试。媒体测试需要 `PATH` 中有 `ffmpeg`，也可用 `NEST_TEST_FFMPEG` 指定可执行文件。实机验收需要相应设备在线、集成授权有效、状态可读及该功能实际可执行。

Android 在 Windows 上使用 JDK 17、Android SDK Platform 35 和 Build Tools 35 构建。将下列路径换成对应目录。

```powershell
./android/build.ps1 -Jdk '<JDK 17 目录>' -BuildTools '<Build Tools 35 目录>' -Platform '<Android Platform 35 目录>' -Haos
```

脚本生成签名 APK、更新清单和 HAOS 安装包到 `release/`。首次运行会在当前 Windows 用户配置下生成签名材料，后续覆盖更新需沿用该签名。单独构建 Android 时可省略 `-Haos`。

## 版本记录

| 版本 | 新增与变更 |
| --- | --- |
| **项目 0.1.6 / HAOS 1.4.7** | 随栖家 HAOS 应用安装 DeepSeek 中文语音集成。Assist 优先在本地匹配常用口令，未匹配时可调用选定脚本并查询选定传感器。 |
| 项目 0.1.5 / 安装 1.4.6 | 小佩相册长期保留本地视频，提前生成缩略图，按有数据的年、月、日筛选，支持快速回到今天。 |
| 项目 0.1.4 / 安装 1.4.5 | 石头 Z1 增加逐次洗护记录，支持回填 Home Assistant 实体历史并在本地持续归档。 |
| 项目 0.1.3 / 安装 1.4.4 | 小佩相册每条事件片段显示视频缩略图。Android 保存视频到系统相册时显示传输进度。 |
| 项目 0.1.2 / 安装 1.4.3 | 小佩喂食器显示上一次和未来五次计划，支持取消单次出粮。相机通过实时流刷新画面。影像片段从新到旧排列，可在播放页切换、保存或下载。 |
| 项目 0.1.1 / 安装 1.4.2 | 设备列表将正常在线状态显示为「在线」。小佩相册兼容子目录和 AVI 事件素材，将已归档片段转为可播放的 MP4。Android 使用系统播放器，事件片段和每日回顾均可直接保存到手机系统相册。 |
| 项目 0.1.0 / 安装 1.4.1 | 设置页显示项目版本。完善双子星和 MAX2 的设备控制、计划及维护状态，修复 HA 按钮首次使用时被错误禁用的情况。新增米家和 Neakasa 分类详情、米家电视红外操作，补齐石头扫地机、基座及 Z1 洗护的能力适配。加入脱敏页面预览与发布验证流程。 |
| 安装 1.4.0 | 新增小佩双子星和 MAX2 专用页面、相机取帧、饮水趋势、维护记录与影像相册。支持事件归档、按日回顾及小佩原版导入。 |
| 安装 1.3.0 | 随安装包提供石头设备界面。Android 新增通过家庭服务检查和下载安装包。 |
| HAOS 1.2.2 | 新增石头扫地机地图、启动、暂停、回充与洗衣机状态。 |
| 安装 1.2.1 | 新增隐藏和恢复设备，保持各客户端的设备清单一致。 |
| 安装 1.2.0 | 新增基于 Home Assistant 能力的米家设备控制和前台状态刷新。 |
| Android 1.1.1 | 更新安装版本号，沿用 1.1.0 的设备功能。 |
| 安装 1.1.0 | 新增品牌授权、设备自动发现和品牌告警。米家清单 1.1.0 组件可补充云端设备列表。 |
| 安装 1.0.0 | 初版家庭登录、Home Assistant 数据连接、监控规则、告警历史与 Android 通知。 |

后续开发、实机自验证、文档更新与 GitHub 推送遵循 [AGENTS.md](AGENTS.md)。
