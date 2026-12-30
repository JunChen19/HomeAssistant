# macOS 开发与 Git 推送

## 接手仓库

源码仓库是 `JunChen19/HomeAssistant`，代码从仓库根目录运行。已有克隆时，先核对 `git remote -v`、`git status --short --branch` 和 `git log -5 --oneline`，保留已有改动。新克隆可使用下列命令，GitHub 写权限按 Mac 上已授权的身份验证。

```bash
git clone git@github.com:JunChen19/HomeAssistant.git nesthub
cd nesthub
git status --short --branch
```

在 Mac 上管理 SSH 时，优先使用当前账号已授权的密钥，或生成这台 Mac 专用的 Ed25519 密钥并将公钥添加到 GitHub。使用带口令的密钥时，可以用 macOS 的 `ssh-add --apple-use-keychain` 保存口令。首次连接核对 GitHub 公布的主机指纹。`ssh -T git@github.com` 会提示认证账号，GitHub 的成功提示仍可伴随退出码 1。GitHub CLI 可用 `gh auth status` 核对运行查询的账号。[GitHub 的 Mac SSH 设置](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/generating-a-new-ssh-key-and-adding-it-to-the-ssh-agent?platform=mac) · [测试 GitHub SSH 连接](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/testing-your-ssh-connection)

从目标分支的 `AGENTS.md` 和 `README.md` 开始，跟踪 `server.mjs`（HTTP API、账号、SQLite 与静态资源）、`discovery.mjs` 和 `controls.mjs`（发现与控制）、品牌和语音模块、`public/`（网页及 Android 内嵌页面）和 `test/`。Node 服务与测试直接运行 `.mjs` 文件，无 npm 安装或前端打包步骤。

## 本地启动和自验证

使用与 `Dockerfile` 一致的 Node.js 24。已安装 Homebrew 时可用以下示例。Node 的版本化 formula 自带独立 `bin`，确保启动服务前 `node --version` 显示 `v24`。影像归档依赖支持 `libx264` 的 FFmpeg。[Homebrew Node.js 24](https://formulae.brew.sh/formula/node@24) · [Homebrew FFmpeg](https://formulae.brew.sh/formula/ffmpeg)

```bash
brew install node@24 ffmpeg
export PATH="$(brew --prefix node@24)/bin:$PATH"
node --version
ffmpeg -version
node --test
```

在仓库根目录启动独立实例。以下账号只用于本机演示，数据使用临时目录。默认监听回环地址的 8787 端口，端口占用时可另设 `PORT`。

```bash
nesthub_dev_data="$(mktemp -d "${TMPDIR:-/tmp}/nesthub-dev.XXXXXX")"
DATA_DIR="$nesthub_dev_data" NEST_USER=demo NEST_PASSWORD='nesthub-local-demo-password' node server.mjs
```

打开 `http://127.0.0.1:8787`，以演示账号进入受影响的功能。涉及 HA 数据时，在「设置」使用获准的测试 HA 实例、令牌及设备。涉及小佩相册时，为服务设置 `PETKIT_MEDIA_DIR` 指向测试媒体。若 FFmpeg 可执行文件需要显式指定，用 `NEST_TEST_FFMPEG='/实际路径/ffmpeg' node --test`，核对影像用例确实执行。迁移已有栖家数据时从同一份备份恢复 SQLite 和 `master.key`，在 Home Assistant 单独保留品牌授权。

受影响品牌按设备核对发现、状态、离线或不支持提示、操作结果及状态回读。以 HA 实际暴露的能力为准，现场设备指令须有用户授权。交付时区分实机、测试环境和待验证项。公开截图使用演示账号和演示设备数据，仓库预览在 `docs/previews/`。

## 提交和发布入口

1. 从正常用户入口复验，运行 `node --test`。发布功能版本时按 `AGENTS.md` 更新 `public/app.js` 的 `appVersion` 及 `README.md` 的版本记录、功能边界、用法和受影响的页面预览。发布新安装版本时对齐 HAOS 的 `version` 与 Android 的 `versionName`，并递增 Android 的 `versionCode`。
2. `git diff --check` 并检查 `git status --short`、`git diff`。逐个添加本次涉及的文件，复核 `git diff --cached --stat` 和 `git diff --cached`。检查媒体内容，排除家庭地址、房间和自定义设备名、设备 ID、摄像影像、地图、账号、凭据、数据库、备份和本地交接目录。
3. 提交并按当前任务确定的分支推送到 `origin`，例如在已核对的当前分支执行 `git push -u origin HEAD`。用 `git rev-parse HEAD` 取本地提交，用 `git ls-remote origin "refs/heads/$(git branch --show-current)"` 回查对应远端分支。远端已有新提交时先核对并整合，避免强制推送。需要分开继续发布时，记录分支、提交、测试结果和待验证项。
4. 源码推送完成后，核对标签、镜像和独立签名构建快照，通过[家庭发布队列](queue.md)统一发布 HAOS 和 APK。单独的文档、发布工具和技能交接无需增加安装版本或触发应用发布。
