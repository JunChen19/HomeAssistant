# 栖家离线恢复与历史升级

普通更新使用 [HAOS 镜像发布](haos.md)。本页用于用户明确要求的应用专用备份恢复、回退或离线升级。Home Assistant 界面里的备份、上传、还原和启动由用户操作。Codex 核对版本和备份范围，并准备、校验所需材料。

## 恢复或回退现有备份

1. 从私有交接说明取得 Home Assistant 入口。在 `/config/app/local_nesthub_monitor/info` 核对已安装版本和运行状态。如果上线后已有新记录或配置变更，先请用户保留当前状态的应用专用备份。
2. 请用户在「我的备份」中选择已知可用、与目标状态匹配的备份，只还原 `local_nesthub_monitor`。按界面需求提供原备份密钥。若前次发布替换了共享清单，先核对要恢复的原文件与应用目录，再同步对应原版本文件。
3. 用户完成后，按 [HAOS 上线验收](haos.md#上线验收与故障定位) 核对版本、运行状态、网页和数据可见性。还原失败时，先查看 Supervisor 和应用日志，再决定下一步。

## 准备历史离线升级包

[历史组装脚本](../scripts/prepare-offline-upgrade.mjs) 适用于 Windows、Node.js 24、`tar.exe` 和旧的 HAOS amd64 本地镜像方式。它仅接受脚本内列出的一组旧 Dockerfile 指令、预先校验的 `node:24-bookworm-slim` Linux amd64 镜像快照，以及 HAOS v2 未加密的应用专用备份。其中的应用镜像名称应为 `local/amd64-addon-nesthub_monitor`。

当前仓库 Dockerfile 安装 FFmpeg、复制了更多运行模块，并通过 `haos-entrypoint.mjs` 启动，清单使用 GHCR 镜像。历史脚本会在读取备份前拒绝这个 Dockerfile。对于当前版本，应先按目标版本构建并验证完整 `linux/amd64` 镜像，以及备份格式和还原兼容性。用演示数据验证归档和数据完整性后，再考虑处理家庭备份。Mac 发布走标准 GHCR 流程。Mac 离线打包需要适配归档命令、验证输出格式和解析行为，或使用已验证的 Windows 环境处理受支持的旧版。

对于符合脚本条件的旧版，先请用户在 Home Assistant「开发者工具 → 动作」生成应用专用备份。以下是曾验证过的动作参数，使用前从目标实例核对字段。

```yaml
action: hassio.backup_partial
data:
  name: NestHub pre-deploy 目标版本
  apps:
    - local_nesthub_monitor
  homeassistant: false
```

从「我的备份」下载刚生成的备份，并保留 HAOS 中的原始备份。脚本需要未加密输入，原始文件和输出包都包含家庭数据与应用密钥，只留在私有目录，仅交给这台家庭 HAOS。若切换期间必须避免新数据丢失，先暂停栖家写入，再生成最终备份并切换。

```powershell
$cache = Join-Path $env:LOCALAPPDATA 'NestHubBuild/haos-offline'
$script = '<技能目录>/scripts/prepare-offline-upgrade.mjs'
node $script $workspace (Join-Path $cache 'node-base.tar') $freshBackup $targetVersion $cache
```

`$workspace` 指向已核对的旧版源码，`$freshBackup` 是刚下载的兼容备份，`$targetVersion` 高于备份版本。缓存目录需已存在，并持有来源已确认的镜像快照。脚本校验架构、镜像层、备份范围、SQLite 完整性及应用数据文件哈希。如果旧 Dockerfile 附带 Android 更新，脚本还会验证清单与 APK，发布前需确认该 APK 属于本次范围。

## 切换到经验证的历史离线升级包

1. 请用户通过「我的备份 → 上传备份」上传输出的 `nesthub-private-upgrade-版本.tar`，核对出现的目标条目。
2. 对于上述历史本地镜像方式，在原应用 SMB 目录备份会被替换的文件，再从暂存 `rootfs/app` 同步构建所用源码和对应旧 Dockerfile，逐项核对哈希。最后更新共享目录的 `config.yaml`，沿用同一应用身份与配置。
3. 用户在 HAOS 中只选择栖家应用并还原，查看目标版本，必要时自行启动。按 [HAOS 上线验收](haos.md#上线验收与故障定位) 确认运行状态。保留恢复前的备份和清单，直到上线验证完成。
