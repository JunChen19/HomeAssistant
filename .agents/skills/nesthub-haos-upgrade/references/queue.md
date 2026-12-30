# 家庭发布队列

所有开发会话从仓库根目录用 Node.js 24 执行 `node scripts/release-queue.mjs status`。同一台发布机、同一用户下的克隆和工作树共用 `~/.config/nesthub/release-queue.sqlite`。队列只记录版本、提交、包摘要、状态及执行进程号。其他机器可以构建，家庭写入统一交给这台发布机。不要把 SQLite 放在 SMB 上，或在不同用户下各启动一个发布者。

## 交付一个版本

1. 按 [开发与 Git](development.md) 自验、合并改动并核对版本。每个版本用独立工作树或构建目录，保留原签名的 `NestHub-<版本>.apk` 和对应的 `android-update.json`。不允许另一任务改写这份快照。历史标签、镜像和安装包保持不变。
2. 确认新版可以从实际已安装版本直接升级。若有必须按序执行的迁移，先把迁移做成支持跨版，或等必经版本验收后再提交下一版。用构建工具核验 APK 原签名及包内的包名和版本，检查远端带说明标签、工作流及公开镜像。准备好本机的私有发布命令。家庭地址、会话和账号不写入仓库、队列或命令行。
3. 就绪后立即执行下面的 `run`。示例用私有 Bash 脚本，也可替换为本机的 Node 命令。队列会再次校验两个安装标签是否指向同一提交、GHCR 架构与版本、标签源码中 AndroidManifest.xml 的包名与版本号、APK 大小和整包 SHA-256。只有更高版本和更高 versionCode 且 Git 历史包含前版的候选才能替代等待任务。

```bash
node scripts/release-queue.mjs run --version "$version" --build-dir "$snapshot" -- bash "$driver"
```

`run` 同时负责登记和等待。跨会话交接时可先用 `enqueue --version "$version" --build-dir "$snapshot"` 只登记，接收方再执行 `run`。单独登记不会启动后台发布进程。保持 `run` 存活并监控结果。等待期间被替代会输出 `superseded`，以 20 退出。停止该版的独立预传、定时器及重试，保留已上传的临时文件，不能继续任何切换操作。

## 接入家庭发布命令

复用本机已授权的 HA 和共享目录访问。队列把阶段名追加到命令末尾，并设置 `NEST_RELEASE_VERSION` 和 `NEST_RELEASE_BUILD_DIR`。命令需要支持两个阶段。

- `inspect` 只读。核对 Supervisor 在途任务、栖家实际运行版本和状态、共享 `config.yaml` 和生效的 `android-update.json`。安装中或前序仍在验收时，标准输出只写 `{"busy":true}`，队列会再次检查。就绪时只输出以下结构的 JSON。版本号与摘要取自实际读回，日志写入标准错误。无法核实时以非零退出。
- `publish` 有且仅有一个任务可执行。读取 `NEST_RELEASE_TARGET` 中的 `version`、`versionCode`、`revision`、`sha256` 和 `NEST_RELEASE_BASELINE` 中刚读回的 JSON。只处理目标版本。核对共享状态未被其他操作改变，按[HAOS 发布](haos.md)和[APK 发布](android.md)完成两端的更新与回读。不得派生脱离队列的后台写入进程。使用实际基线，禁止推算上一个版本号或等待已取消版本的回执。

```json
{
  "busy": false,
  "installed": "1.4.40",
  "config": "1.4.40",
  "android": "1.4.40",
  "versionCode": 46,
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

队列外只允许并行上传按版本和摘要隔离的临时包。进入 `publish` 后才可写入共享暂存清单、同步 HAOS 配置并安装。HAOS 已处于目标版时只做验收。核对运行版本、网页和已暂存的完整 APK 后才能切换 Android 生效清单。验收后返回 0，队列还会调用 `inspect` 核对最终状态。家庭端清单和运行版本一致只代表两端已交付，手机接口与真机收件情况按实际结果单独报告。

## 中断和恢复

- `pending` 等待期间可被新版替代。若等待进程退出，重新执行同一版本的 `run`，已被替代的任务不会重新获得发布权。
- `running` 已进入家庭写入阶段。等待原任务完成，禁止抢占。新版本只替代 `pending`。
- `blocked` 或 `running` 的原进程异常退出时，先查原命令、子进程、Supervisor 更新任务及实际清单。确认没有仍在写入的进程后，用原命令将 `run` 改为 `resume`，继续同一版本尚未完成的步骤。不要删除数据库或重复调用安装。
- `done` 表示两端版本与目标摘要已回读。已完成版本不会被重复安装，`superseded` 的版本不会被自动恢复。

修改流程后运行 `node --test test/haos-release.test.mjs test/android-update.test.mjs test/release-candidate.test.mjs test/release-queue.test.mjs` 和完整 `node --test`。如果本地私有脚本被误识别为测试，在仅含本次待提交文件和依赖的干净目录复验。
