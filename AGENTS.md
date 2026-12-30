# 栖家开发与发布

## 开发与验收

- 新增或变更功能时，同步核对并适配语音助手。按实际设备能力更新可查询状态、可执行动作、别名、参数范围、授权、确认、结果回读和操作手册示例，补充正常入口及异常场景测试。画面、地图、复杂表单等需要页面展示或操作的功能，先确认再跳转。无法接入的功能在 README 和交付中说明边界。
- 每次 UI 变化都要用演示账号和演示设备重新截取受影响页面，更新 README.md 对应的 UI 设计截图并检查实际显示效果。

- 设备页面大改前，先核对 Home Assistant 暴露的实际设备能力及现有交互，并与用户对齐设计后再实现。现有界面的小改动按本次需求直接处理。
- 每次完成功能开发，先从正常入口自验证。运行 `node --test`，涉及影像时安装 FFmpeg 或设置 `NEST_TEST_FFMPEG`，让归档测试实际运行。
- 按受影响的品牌和设备逐项验收，包括米家、小佩、Neakasa 和石头。从网页或 APK 的正常入口核对设备发现、状态、离线或不支持时的提示、操作结果和状态回读。设备列表文案以 Home Assistant 实际暴露的状态为准。区分自动化测试、模拟器或模拟服务、家庭实机的验证结果及待验项。实际出粮、设备动作和家庭配置变更按当次授权执行。
- Android 的小佩视频下载沿用「保存到相册」。改动语音输入时保留上划取消交互，并核对相关动作的确认和状态回读。

## 版本与发布

- 所有开发会话、工作树及补发任务统一使用同一台发布机、同一用户的 [家庭发布队列](.agents/skills/nesthub-haos-upgrade/references/queue.md)。开始开发、选版本号和重试前运行 `node scripts/release-queue.mjs status`。可并行开发、构建、验证及上传独立临时包。只能在 `node scripts/release-queue.mjs run --version <安装版本> --build-dir <该版独立快照目录> -- <私有发布命令>` 调用的 `publish` 阶段写共享清单、触发安装或启用 APK，禁止各会话另开发布队列或定时重试旧版本。
- 通过测试、原签名检查、标签及镜像验证的新版就绪后立即入队。只有安装版本与 Android versionCode 均递增、Git 历史包含前版、可从实际版本直接升级时，才自动取消被覆盖的待发布版本，保留其提交、标签、镜像和签名包。收到 `superseded`（退出码 20）即停止该版的预传、排队和重试，不再切换 HAOS 或 APK 清单。不得因开发中、验证失败或分叉的版本取消可用版本。
- 已开始写共享清单或安装的版本由原任务完成两端验收，禁止中断、强制解锁或重复安装。随后按家庭端实际已安装版本和生效 APK 接续最新待发布版，跳过中间版，无需逐版等待回执。比如 1.4.40 安装中，1.4.41 排队，1.4.42 就绪，验收 1.4.40 后直接发 1.4.42。中断时核实在途任务及共享状态，以同版本 `resume` 恢复。发布流程改动同时运行 `node --test test/haos-release.test.mjs test/android-update.test.mjs test/release-candidate.test.mjs test/release-queue.test.mjs`。
- HAOS 和 Android APK 的发布由 Codex 在同一轮完成。沿用已授权的访问自行推送标签、同步家庭服务器、自动更新栖家应用并验收，无需用户确认。遇到访问阻塞时先排查并重试，只有需要用户恢复访问时才请用户处理。
- 在 Home Assistant 中更新已安装的栖家应用时，沿用每日自动备份，不另做升级前备份。通过栖家对应的更新实体调用 `update.install` 时设置 `backup: false`。此授权仅适用于栖家应用的正常升级，不包括升级 HAOS 操作系统、其他应用或执行还原。
- HAOS 和 Android APK 使用同一个安装版本号。发布时核对 `config.yaml` 的 `version` 与 `android/AndroidManifest.xml` 的 `versionName` 一致。发布全新版本时，共同版本号应高于两端已发布的安装版本，Android 的 `versionCode` 也应递增。给另一端补齐现有版本时，沿用已发布的标签和安装包。项目展示版本单独维护。
- 同步远端前检查 Git 状态和本地提交，保留已经完成的改动及尚未发布的版本号，再合并远端更新。
- 发布前核对设置页的项目版本，更新 `README.md` 中的版本记录、功能边界、使用说明和受影响的页面预览。公开截图使用演示账号和演示设备数据。
- 只提交发布所需的源码、测试、文档和已确认可公开的素材。检查待提交差异和媒体文件，排除家庭域名、内网地址、房间与自定义设备名称、设备 ID、摄像影像、地图、账号、凭据、数据库、备份、私有交接包和 APK 等发布产物。
- 自验证与 README 更新完成后，使用 Git 将提交推送到 `git@github.com:JunChen19/HomeAssistant.git`，并核对远端提交。需要独立发布会话时，在交接中写明验证结果和待核实项。
- 每次发布新版本，在实际发布的源码提交创建带说明的 Git 标签并推送。项目使用 `project-v<版本>`，Android 使用 `android-v<版本>`，HAOS 使用 `haos-v<版本>`。核对远端标签指向发布提交，并在交付中记录标签。已发布的标签保留原指向。
- 交付 Android 新版本时，除非用户要求只交付源码或本地 APK，在同一轮完成下方的家庭服务器分发和推送验收。
- 交付栖家 HAOS 新版本时，推送目标版本的 `haos-v<版本>` 标签，等发布工作流成功并验证 GHCR 镜像，再同步家庭服务器的应用 `config.yaml`。运行 `node scripts/check-haos-release.mjs --version <目标版本> --published-config <共享目录中的配置>`，核对远端标签、可匿名访问的镜像、镜像架构和提交，以及共享清单。
- HAOS 和 APK 发布验收须包含更新入口。同步 HAOS 清单后刷新应用目录，核对栖家应用详情中的 `version_latest` 与目标版本一致且 `build: false`。有对应更新时直接安装，已是目标版本时跳过安装。只有共享目录访问时，注明目录和安装待验。安装后核对实际版本与运行状态，用 `check-haos-release.mjs --server <栖家地址>` 比对运行中的网页资源。有授权时加 `--supervisor <Supervisor API 地址>` 核对目录和安装状态。修改发布流程时运行 `node --test test/haos-release.test.mjs test/android-update.test.mjs`。

### APK 分发和推送确认

- 验证目标 APK 的原签名、`versionName`、`versionCode`、大小和 SHA-256。将 APK 放到运行中的 HAOS 使用的 `NEST_ANDROID_RELEASE_DIR`。需要新版服务时，等 HAOS 安装并通过网页资源验收再启用 APK 更新。
- 备份生效中的 `android-update.json`，核对共享目录 APK 后原子替换清单。用 `check-android-update.mjs --published-dir` 读回生效的清单与 APK。清单仍提供旧版时，交付状态为「APK 已暂存」。
- 清单切换后，用已授权的栖家会话运行 `node scripts/check-android-update.mjs --version <目标版本> --server <栖家地址>`。更新检查、完整下载及 SHA-256、旧版客户端连接返回的 `androidUpdate` 都必须匹配同一个目标版本。三项均通过后可报告「家庭服务器推送接口通过」。缺少会话时在交付中标明「家庭服务器推送接口待验」。
- 有已登录、允许「应用更新」通知的旧版家庭手机时，确认收到目标版本的系统通知，并从通知进入新版检查页。交付中注明真机实收版本或「真机收件待验」。
- HAOS 镜像发布前运行容器测试，使用实际应用入口及 `config.yaml` 配置的只读 `local_apps` 挂载。验证暂存 APK 时继续提供旧版，原子切换清单后正在等待的旧客户端收到新版，且新版可下载并通过 SHA-256。
