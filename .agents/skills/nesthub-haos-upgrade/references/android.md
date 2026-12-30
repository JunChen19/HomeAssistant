# Android APK 构建与家庭服务器发布

从仓库根目录执行以下步骤。构建以 `android/AndroidManifest.xml` 为版本来源。保留包名 `cn.nesthub.home`、原签名、最低 SDK 26 和更新 API 约定。Android `versionCode` 必须大于手机已装版本和家庭服务器正在提供的版本。按 `AGENTS.md` 对齐 Android 的 `versionName` 与 HAOS 安装版本。

## 在 Mac 准备 SDK 和签名

用 Android Studio 的 SDK Manager 安装 Android SDK Platform 35、Build Tools 35.0.0 和需要验机时使用的 Platform-Tools。另装 JDK 17 和仓库使用的 Node.js。Mac 默认 SDK 在 `$HOME/Library/Android/sdk`，其他位置通过 `ANDROID_HOME` 指定。`JAVA_HOME` 指向 JDK 17。机器上已安装 Android SDK Command-Line Tools 时也可运行下面的 `sdkmanager` 命令。 [Android SDK Manager](https://developer.android.com/tools/sdkmanager)

```bash
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  --sdk_root="$ANDROID_HOME" 'platforms;android-35' 'build-tools;35.0.0' 'platform-tools'
```

从私有交接资料恢复原来的 `nesthub.p12` 和签名口令。默认位置是 `~/.config/nesthub/signing/nesthub.p12` 与 `~/.config/nesthub/signing/password.txt`，目录权限 `0700`、文件权限 `0600`。口令文件保存一行。需要时使用 `NEST_ANDROID_KEYSTORE` 和 `NEST_ANDROID_PASSWORD_FILE` 指定位置。Windows `password.dpapi` 依赖原 Windows 用户环境，Mac 使用从原账户恢复并安全转移的口令。密钥库别名是 `nesthub`。新建签名无法给现有客户端做覆盖更新。 [Android APK 签名工具](https://developer.android.com/tools/apksigner)

## 构建和验证 APK

设置上一期可信 APK 的路径，也可用私有交接资料中核验过的证书 SHA-256。这里的证书指纹用于验证签名连续性，`android-update.json` 里的 SHA-256 用于校验整份 APK。两者各有用途。

```bash
export NEST_ANDROID_BASELINE_APK='/path/to/trusted/NestHub-previous.apk'
# 或设置 NEST_ANDROID_SIGNER_SHA256 为已核验的原签名证书指纹
bash android/build-macos.sh
```

Mac 脚本按固定哈希下载或复用 sherpa-ncnn 运行库和中文离线模型，打包四种 ABI 及模型许可证。原 Windows 入口是 `android/build.ps1`，版本与依赖以仓库文件为准。调整语音依赖时同步检查 `android/prepare-offline-voice.ps1` 与 Mac 脚本中的哈希和归档布局。输出是 `release/NestHub-<版本>.apk` 及 `release/android-update.json`。脚本校验原签名、APK 对齐、包体 SHA-256 和 32 MiB 应用内更新上限。检查 `aapt2 dump badging` 中的包名和版本，必要时在授权测试设备上做同签名覆盖安装并确认账号和设置保留。语音变更要实际试一次长按录音、取消与端侧转写，并区分模拟器和真机的验收结果。

## 发布 APK 到家里并验收

按[家庭发布队列](queue.md)为每版保存独立构建快照。队列外只可预传按版本和摘要隔离的临时包。写入 `android-staged.json`、正式包更名、切换 `android-update.json` 及验收都由取得发布权的任务完成。以实际生效 APK 为基线，允许跳过中间版本。

HAOS 和 Android 同轮更新时，APK 内嵌 `public/` 并连接实际运行的服务端。用测试实例核对旧 APK 对新版服务及新 APK 对现网服务的受影响功能。若新 APK 需要新版服务，先准备并验签 APK，等栖家应用自动升级且服务验收通过，再切换 Android 更新清单。

1. 在发布前核对 GitHub 远端源码提交以及运行中栖家实际读取的 `NEST_ANDROID_RELEASE_DIR`。标准 HAOS 清单使用 `/local_apps/nesthub_monitor/release`。在 Mac Finder 连接 `smb://<HAOS 地址>/local_apps`，用已授权账号挂载，在实际挂载的 `nesthub_monitor/release` 操作。另一套实例按部署配置和实际挂载位置核实。
2. 备份服务端旧 `android-update.json`，保留其引用的旧版 APK。将新 APK 复制到目标目录的临时文件，核对大小和 SHA-256，再在同目录重命名为 `NestHub-<版本>.apk`。重试时若同名包已经存在，核对是否和本地完全一致，冲突时用新的版本号解决。APK 就绪后将新版 `android-update.json` 复制为目标目录内的临时文件，再用同目录重命名原子替换旧清单。HAOS 和 Android 同轮发布时，分别走 GHCR 镜像和 APK 的流程，家庭 APK 发布顺序仍以清单最后为准。
3. 使用已授权的栖家会话令牌，通过 `NEST_ANDROID_UPDATE_TOKEN` 验收手机实际使用的更新清单、下载接口和旧版客户端的更新通知。仅允许读回共享目录时，使用 `--published-dir` 进行目录级验证，交付时注明手机接口尚未验收。该脚本会校验版本、`versionCode`、字节数和 APK SHA-256。改动发布流程时，运行 `node --test test/haos-release.test.mjs test/android-update.test.mjs`。

```bash
node scripts/check-android-update.mjs --version "$NEST_RELEASE_VERSION" --build-dir "$NEST_RELEASE_BUILD_DIR" --server '<栖家地址>'
node scripts/check-android-update.mjs --version "$NEST_RELEASE_VERSION" --build-dir "$NEST_RELEASE_BUILD_DIR" --published-dir '<运行中的发布目录>'
```

手机使用「设置 → 应用更新」领取覆盖安装。交付报告写明源码提交、Android 版本和 `versionCode`、签名验证及家庭发布的验收结果。若用户只要源码或本地 APK，按其指定范围交付。`release/` 产物由项目忽略，家庭更新使用现有栖家 API。
