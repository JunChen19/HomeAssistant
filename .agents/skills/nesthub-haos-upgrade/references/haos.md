# 栖家 HAOS 发布

## 确认版本和发布范围

- 从私有交接说明取得 Home Assistant、栖家和 SMB 入口，在家庭网络内核实目标主机和当前应用版本。HAOS 清单使用 `nesthub_monitor`，已安装的本地应用是 `local_nesthub_monitor`。沿用应用身份、数据、账号和品牌授权。
- Node 服务和网页随同一镜像发布。项目版本在 `public/app.js`。按 `AGENTS.md` 对齐 `config.yaml` 的 HAOS 安装版本与 Android 的 `versionName`，并维护 `README.md` 中的版本说明和受影响的演示预览。
- 使用 Node.js 24 和 FFmpeg，按仓库 `AGENTS.md` 运行 `node --test` 并从正常入口验收。FFmpeg 可以通过 `PATH` 或 `NEST_TEST_FFMPEG` 提供，确认本次涉及的归档测试实际执行。确认目标版高于当前安装版，标签与镜像版本尚未发布。如果目标版已运行，直接验收。

## 发布和核验镜像

1. 推送已完成审阅的源码提交并核对远端提交。目标提交的 `config.yaml` 顶级 `version` 使用带双引号的 `X.Y.Z`，`image` 使用 `ghcr.io/junchen19/homeassistant-haos`，`arch` 为 `amd64`。从发布提交创建并单独推送 `haos-vX.Y.Z` 标签。

   ```sh
   version='X.Y.Z'
   release_commit='<已核对的完整提交 SHA>'
   tag="haos-v$version"
   git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}"
   git tag -a "$tag" "$release_commit" -m "NestHub HAOS $version"
   git push origin "refs/tags/$tag"
   ```

   只有查询成功且远端没有同名标签时才创建。已经发布的版本沿用原提交和镜像，后续修复选用下一个版本。
2. 等待 `.github/workflows/haos-image.yml` 成功。工作流使用 Linux amd64 构建，检查 FFmpeg、运行 Node 测试和容器冒烟验证，再使用该工作流的 `GITHUB_TOKEN` 发布。Mac 本机无需复制 GHCR 发布凭据。在 Apple Silicon 上做本地容器验证时，显式指定 `--platform linux/amd64`。

   ```sh
   gh run list --workflow haos-image.yml --commit "$release_commit"
   gh run watch '<对应标签的运行 ID>' --exit-status
   node scripts/check-haos-release.mjs --version "$version"
   ```

   没有 `gh` 时可在 GitHub 查看对应标签与提交。校验器会从 `origin` 解析标签，匿名获取 GHCR 镜像清单和配置，验证 `linux/amd64`、HAOS 标签、OCI 版本和提交，并返回镜像摘要。换机后若目标提交还未下载，先 `git fetch origin --tags`。首次改变 GitHub 包可见性需获得对应授权。[HAOS 发布工作流](https://github.com/JunChen19/HomeAssistant/actions/workflows/haos-image.yml)

## 同步家庭服务器清单

以下写入和安装只能在[家庭发布队列](queue.md)的 `publish` 阶段执行。用队列传入的实际基线核对共享清单、已安装版本及生效 APK，跳过被替代版本。每次替换前确认清单仍与读回内容相同。

1. 镜像验收成功后，通过 Finder「前往 → 连接服务器」打开 `smb://<HAOS 主机>/local_apps`，按私有交接说明登录并核对实际挂载路径。常见挂载位置为 `/Volumes/local_apps`，重名时以 Finder 或当前挂载结果为准。目标文件是原有 `nesthub_monitor/config.yaml`。
2. 从发布标签导出清单，在同一共享目录暂存新文件，核对内容后替换。下面命令以独立 shell 执行。`share` 使用已核实的挂载位置。

   ```sh
   (
     set -eu
     share='/Volumes/local_apps/nesthub_monitor'
     test -n "$NEST_RELEASE_TARGET"
     test "$version" = "$NEST_RELEASE_VERSION"
     original=$(shasum -a 256 "$share/config.yaml")
     staged=$(mktemp "$share/.nesthub-config.XXXXXXXX")
     trap 'rm -f -- "$staged"' EXIT
     git show "${tag}:config.yaml" > "$staged"
     chmod "$(stat -f '%Lp' "$share/config.yaml")" "$staged"
     node scripts/check-haos-release.mjs --version "$version" --published-config "$staged"
     test "$original" = "$(shasum -a 256 "$share/config.yaml")"
     mv -f "$staged" "$share/config.yaml"
     node scripts/check-haos-release.mjs --version "$version" --published-config "$share/config.yaml"
   )
   ```

   最后一次检查会从共享目录读回，与 Git 标签中的清单比较 SHA-256，统一处理 CRLF 和 LF。独立发布 APK 时按 Android 流程更新 `release/`，目标由运行中的 `NEST_ANDROID_RELEASE_DIR` 决定。当前清单指向 `/local_apps/nesthub_monitor/release`。
3. 清单落盘后，刷新应用目录。使用已授权的 Home Assistant 会话，在「设置 → 应用」点击「检查更新」，打开栖家应用并核对更新弹窗中的安装版和最新版。有 Supervisor API 授权时，用 `check-haos-release.mjs --supervisor <Supervisor API 地址>` 回读 `version_latest` 和 `build: false`，通过环境变量 `SUPERVISOR_TOKEN` 提供令牌。只有共享目录访问时，记录目录待验。
4. 核对已安装的栖家应用、目标版本和可用更新。目标已运行时直接验收。需要升级时，使用已授权的 Home Assistant 会话对栖家对应的更新实体调用 `update.install`，传入 `backup: false`，沿用每日自动备份，无需用户确认。只升级栖家应用。请求超时先查询更新进度和运行版本，避免重复安装。

## 上线验收与故障定位

- 安装完成后，核对安装版本与运行状态。使用 `check-haos-release.mjs --server <栖家地址>` 比对运行中的首页、JavaScript 和 CSS 与发布标签的 SHA-256。有 Supervisor API 授权时可同时使用 `--supervisor` 核对运行状态。
- 有已登录的栖家会话时，只读检查变更页面、真实设备状态和可用控件。实际下发设备指令需用户授权。交付报告区分镜像和清单就绪、应用目录已确认、家庭实例已上线、页面已验收。
- Supervisor 日志出现 `Starting build` 或拉取 `docker:…-cli` 时，先核对共享清单和目录刷新。出现 `Downloading docker image ghcr.io/…` 时，检查镜像标签、主机网络与 GHCR 拉取日志。`github.com` 的应用仓库刷新和 `ghcr.io` 的镜像拉取分别排查。进度 0% 时同时检查备份和镜像拉取阶段。
- 用户明确要求离线恢复或回退时，参考[离线升级](offline.md)。现有组装脚本依赖 Windows `tar.exe`、旧 Dockerfile 及未加密的应用专用备份。当前 Dockerfile 已变更，先适配并验证，再用于真实备份。每次回退使用可用的配套应用备份，并保留上线后新产生的数据。
