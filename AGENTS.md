# 栖家开发与发布

- 每次完成功能开发，先从正常入口自验证。运行 `node --test`，涉及影像时安装 FFmpeg 或设置 `NEST_TEST_FFMPEG`，让归档测试实际运行。
- 按受影响的品牌和设备逐项验收。核对设备发现、状态、离线或不支持时的提示、操作结果和状态回读。对接入的家庭设备，以 Home Assistant 实际暴露的能力为准。区分已在实机验证、已在测试环境验证和仍待验证的功能。
- 发布前更新设置页的项目版本和 `README.md` 中的版本记录、功能边界、使用说明和最新页面预览。HAOS 与 Android 的安装版本按各自升级规则递增。公开截图使用演示账号和演示设备数据。
- 只提交发布所需的源码、测试、文档和已确认可公开的素材。检查待提交差异和媒体文件，排除家庭域名、内网地址、房间与自定义设备名称、设备 ID、摄像影像、地图、账号、凭据、数据库和备份。
- 自验证与 README 更新完成后，使用 Git 将提交推送到 `git@github.com:JunChen19/HomeAssistant.git`，并核对远端提交。需要独立发布会话时，在交接中写明验证结果和待核实项。
- 交付 Android 新版本时，除非用户要求只交付源码或本地 APK，在同一轮完成家庭服务器发布和验收。发布时先验证同签名 APK，备份服务器旧清单，把目标版本 APK 放到运行中栖家配置的 `NEST_ANDROID_RELEASE_DIR`，核对 APK 后再原子替换 `android-update.json`。用 `node scripts/check-android-update.mjs --version <目标版本> --server <栖家地址>` 从手机使用的 API 验收。有家庭服务器共享目录但缺少已授权会话时，使用 `--published-dir <运行中的更新目录>` 核对读回的版本和 APK，并注明手机接口尚未验收。验收通过后才报告已发布到家庭服务器。
- 交付栖家 HAOS 新版本时，推送目标版本的 `haos-v<版本>` 标签，等发布工作流成功并验证 GHCR 镜像，再备份、同步家庭服务器的应用 `config.yaml`。运行 `node scripts/check-haos-release.mjs --version <目标版本> --published-config <共享目录中的配置>`，核对远端标签、可匿名访问的镜像、镜像架构和提交，以及共享清单。若能通过已授权的 Supervisor API 验证更新目录，回读 `version_latest` 和 `build: false`，否则注明目录尚待刷新确认。安装由用户在 Home Assistant 确认。
