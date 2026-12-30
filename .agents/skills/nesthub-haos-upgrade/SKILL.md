---
name: nesthub-haos-upgrade
description: 维护栖家 NestHub 项目，完成 Mac 或 Windows 上的功能开发、自验证、README 更新和 GitHub 推送，按任务需要发布 HAOS 服务端与网页或构建和发布同签名 Android APK。适用于栖家原生更新排查和明确要求的应用离线恢复。
metadata:
  short-description: 栖家开发、GitHub 推送、HAOS 与 Android APK 发布
---

# 栖家 NestHub 开发与发布

从栖家 Git 仓库根目录读取 `AGENTS.md` 和 `README.md`。有用户提供的本地交接 README 时，从中读取已授权的环境信息和项目偏好。每次从实际发布目标读回状态。HAOS 应用版本与 Android `versionName` 对齐，项目展示版本和 Android `versionCode` 单独维护。

- **开发、验证与推送**见 [开发与 Git](references/development.md)。从正常入口验收本次变更，更新版本记录与受影响的公开预览，检查待推送差异并回读远端提交。
- **所有家庭发布**先读 [家庭发布队列](references/queue.md)。同一发布机统一排队，已验证的新版自动替代等待中的旧版。以下两端的家庭写入都要在队列取得发布权后执行。
- **HAOS 服务端及网页**见 [HAOS 发布](references/haos.md)。先验证 GHCR 预构建镜像，再同步原应用的 `config.yaml` 并核对 Supervisor 更新目录。按 `AGENTS.md` 自动升级已安装的栖家应用并验收。沿用每日自动备份，无需再次确认或另做升级前备份。还原按离线恢复流程处理。
- **Android APK** 见 [Android 构建和发布](references/android.md)。重新使用现有签名，校验 APK 及更新清单。按 `AGENTS.md` 完成家庭服务器验收后再报告可更新。缺少原签名时暂停 APK 发布。
- **应用离线恢复或回退**仅在本次明确要求时使用 [离线升级](references/offline.md)。

交付时说清提交、版本、验证过的入口及仍需确认的项目。只将源码、脱敏截图和可公开文档提交到 GitHub。真实家庭配置、凭据、备份、签名材料和安装包按各自私有交付流程处理。
