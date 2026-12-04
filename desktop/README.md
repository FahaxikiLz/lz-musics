# 音乐站 桌面端（Electron）

把 `index.html` 这个单文件网页装进一个独立窗口，得到托盘图标、全局媒体键、系统休眠抑制、独立任务栏条目。

## 两种运行模式

| 模式 | 启动 | 加载内容 | 适合场景 |
| --- | --- | --- | --- |
| 在线（默认） | `npm start` | `https://fahaxikilz.github.io/lz-musics/` | 日常用。改完网页推上去，桌面端刷新即生效，不用重新打包 |
| 本地副本 | `npm run start:local` | 打包进安装包的 `web/index.html` | 断网可用；或想锁定某个版本不被线上更新影响 |

切换方式：启动参数 `--local`，或菜单「视图」里看当前模式。

## 为什么在线模式不是「把网址丢进 loadURL」就完事

`loadURL` 一行确实能跑起来，但要当桌面播放器用，还得补这些：

1. **本地存储是分源的**。网页的收藏、歌单、语言、云同步 token 全在 `localStorage` 里，而 `localStorage` 按 origin 隔离。浏览器里 origin 是 `https://fahaxikilz.github.io`，桌面端如果加载 `file://`，origin 变成 `null` —— 用户一打开就是空库，看起来像数据丢了。所以本项目的本地模式走自定义协议 `app://music/`（声明为 `standard + secure`），给它一个正常 origin。
2. **下载按钮会开出新窗口**。`handleDownloadCurrent()` 用的是 `window.open(url, '_blank')`，在 Electron 里默认会弹一个裸浏览器窗口。主进程用 `setWindowOpenHandler` 全部拦成 `shell.openExternal`，交给系统浏览器。
3. **`file://` 下 fetch 带自定义头会被当跨域**。本地模式必须走自定义协议，不能图省事用 `file://`。
4. **白闪**。窗口默认白底，加载深色页面前会闪一下。`BrowserWindow` 的 `backgroundColor` 设成页面主题色 `#02030a`。
5. **媒体键**。页面的 MediaSession 在部分 Windows 环境拿不到硬件媒体键，主进程额外用 `globalShortcut` 注册 MediaPlayPause / MediaNextTrack / MediaPreviousTrack / MediaStop 作为兜底。
6. **后台节流**。窗口最小化后 Chromium 会降低定时器频率，歌词滚动和时间轴会卡。`webPreferences.backgroundThrottling: false` 关掉。

顺带还做了：播放时阻止系统休眠（`powerSaveBlocker`，靠预加载脚本上报 `<audio>` 状态）、单实例锁（第二次启动聚焦已有窗口）、跨域导航拦截、渲染进程崩溃提示、只放行播放器需要的权限。

## 目录

```
desktop/
├── main.js              主进程：窗口、自定义协议、菜单、媒体键、休眠抑制
├── preload.js           预加载：把 <audio> 播放状态报给主进程
├── package.json         依赖与 electron-builder 打包配置
└── build/
    ├── make-icon.py     从 docs/logo.png 生成图标（只取左侧猫形图标）
    ├── icon.ico         打包用图标（已生成，7 个尺寸）
    └── icon.png         1024x1024 预览图（已忽略，不进版本库）
```

## 常用命令

```bash
cd desktop

npm install            # 装依赖（首次会下载约 100MB 的 Electron 二进制）
npm start              # 在线模式
npm run start:local    # 本地副本模式

npm run icon           # 改了 docs/logo.png 后重新生成图标
npm run dist           # 打 Windows 安装包（NSIS + 便携版），输出到 desktop/release/
npm run dist:dir       # 只解包不封装，用来快速验证打包结果
```

## 打包说明

- `extraResources` 会把仓库根的 `index.html` 和 `pikachu.gif` 复制到安装包的 `resources/web/`，本地模式从这里读。
  **目录名必须是 `web` 而不是 `app`**：Electron 启动时会优先把 `resources/app` 当成解包后的应用目录去读 `package.json`，那里只有网页文件，主进程还没跑起来就崩（表现为 exe 双击后一闪就退出、无任何报错）。
- 产物在 `desktop/release/`，已被 `.gitignore` 忽略。
- 图标生成依赖 Pillow。没装的话：`pip install pillow`，或用 DSH 内置 python：
  `"C:/Users/L Z/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe" build/make-icon.py`
- 打正式安装包时如果 Windows 报「未知发布者」，是因为没有代码签名证书；个人使用可以忽略，或改用便携版。

## 已知限制

- 在线模式依赖网络，断网时显示内置的失败页，可以点「重试」或切本地模式。
- 在线模式与浏览器版本共用同一份云端歌单（GitHub Gist 同步），但 `localStorage` 与浏览器不共享 —— 想同步收藏和歌单，需要在桌面端重新配置一次云同步 token，之后靠 Gist 双向同步。
- 全局媒体键是应用级注册（`globalShortcut`），只要应用在运行就生效，包括窗口在后台时。
