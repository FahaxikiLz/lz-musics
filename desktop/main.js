'use strict';

/**
 * 音乐站 桌面端主进程
 *
 * 两种运行模式：
 *   remote（默认）：直接加载 GitHub Pages 上的线上页面，改完网页推上去，桌面端刷新即生效。
 *   local（--local）：加载打包进 resources/web/index.html 的本地副本，断网也能开界面。
 *
 * 关键点：local 模式不用 file://，而是注册自定义标准协议 app://。原因是 file:// 的 origin
 * 是 null，localStorage 行为不稳定、fetch 带自定义头会被当成跨域，而自定义协议声明成
 * standard + secure 后就是一个正常的 origin，网页里所有 fetch / localStorage 逻辑原样可用。
 */

const { app, BrowserWindow, Menu, shell, ipcMain, protocol, net, powerSaveBlocker, globalShortcut, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// 线上页面地址。允许用环境变量覆盖，方便验证失败页、或指向自己的镜像 / 本地 http 服务。
const REMOTE_URL = process.env.LZ_MUSICS_URL || 'https://fahaxikilz.github.io/lz-musics/';
const LOCAL_SCHEME = 'app';
const LOCAL_HOST = 'music';
const BG_COLOR = '#02030a';

const isLocalMode = process.argv.includes('--local');

let mainWindow = null;
let sleepBlockerId = null;

/* ---------------------------------------------------------------- 单实例 */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

/* ------------------------------------------------------- 本地资源根目录 */

function resolveAppRoot() {
  // 打包后：resources/web/{index.html,pikachu.gif}
  //
  // 注意目录名不能叫 app：Electron 启动时会优先把 resources/app 当成解包后的
  // 应用目录去读 package.json，而那里只有网页文件，结果主进程还没跑起来就崩。
  // 所以网页资源统一放在 resources/web 下。
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'web');
    if (fs.existsSync(path.join(packaged, 'index.html'))) return packaged;
  }
  // 开发时：仓库根目录
  return path.join(__dirname, '..');
}

/* ------------------------------------------------------- 自定义协议注册 */

protocol.registerSchemesAsPrivileged([
  {
    scheme: LOCAL_SCHEME,
    privileges: {
      standard: true,      // 有正常 origin，localStorage / 相对路径 / 同源判断都按标准来
      secure: true,        // 视为安全上下文，避免部分 Web API 被禁用
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      allowServiceWorkers: false,
    },
  },
]);

function registerLocalProtocol() {
  const root = path.resolve(resolveAppRoot());

  protocol.handle(LOCAL_SCHEME, async (request) => {
    let filePath;
    try {
      const url = new URL(request.url);
      // app://music/  → index.html
      let rel = decodeURIComponent(url.pathname);
      if (!rel || rel === '/') rel = '/index.html';
      filePath = path.resolve(root, '.' + rel);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    // 目录穿越防护：解析后必须仍落在 root 之内
    const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
    if (filePath !== root && !filePath.startsWith(rootWithSep)) {
      return new Response('Forbidden', { status: 403 });
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return new Response('Not Found', { status: 404 });
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });
}

/* ------------------------------------------------------------- 窗口创建 */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: BG_COLOR,
    show: false,
    autoHideMenuBar: false,
    title: '音乐站',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // 后台不节流，避免最小化后 timeupdate / 歌词滚动被降频
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  /* 加载失败兜底：远程页面在断网 / GitHub Pages 抽风时，Chromium 会显示自己的
     "无法访问此网站"错误页，深色主题里突兀且没有重试入口。这里拦下来换成内置失败页。
     只处理主框架（isMainFrame）且是真正的网络失败，子资源失败不影响整页。 */
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    // -3 是 ABORTED，通常由我们主动 loadURL 覆盖引起，不算失败
    if (errorCode === -3) return;
    console.error(`[load-failed] ${errorCode} ${errorDescription} ${validatedURL}`);
    showLoadFailure();
  });

  // 站内 window.open（下载按钮走的就是这条）一律交给系统浏览器，不在应用内开新窗
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 页面内跳到站外域名时也交给系统浏览器，避免应用被导航走成白屏
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 本站自身的地址必须放行：失败页上的「重试」按钮就是跳回 REMOTE_URL，
    // 若在这里拦成"外部打开"，用户点重试会跑到浏览器里去，应用内还停在失败页。
    if (url === REMOTE_URL || url.startsWith(REMOTE_URL) || url.startsWith(`${LOCAL_SCHEME}://${LOCAL_HOST}/`)) return;
    const current = mainWindow.webContents.getURL();
    if (safeOrigin(url) !== safeOrigin(current) && /^https?:/i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // 渲染进程崩了给个明确提示，而不是静默白屏
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    dialog.showErrorBox('页面进程异常退出', `原因：${details.reason}\n\n可以尝试：菜单「视图 → 重新加载」。`);
  });

  loadTarget();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function loadTarget() {
  if (!mainWindow) return;
  if (isLocalMode) {
    mainWindow.loadURL(`${LOCAL_SCHEME}://${LOCAL_HOST}/index.html`);
    return;
  }
  mainWindow.loadURL(REMOTE_URL, { extraHeaders: 'pragma: no-cache\r\n' });
}

function showLoadFailure() {
  if (!mainWindow) return;
  const localHint = isLocalMode
    ? '本地副本也读不到，多半是安装文件缺失，建议重新安装。'
    : '想离线使用，可以关掉本窗口，用 <code>npm run start:local</code> 启动本地副本模式。';
  const html = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">
<title>加载失败</title>
<style>
  html,body{height:100%;margin:0;background:${BG_COLOR};color:#e8ecf6;
    font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
    display:flex;align-items:center;justify-content:center}
  .box{max-width:560px;text-align:center;padding:32px}
  h1{font-size:20px;font-weight:600;margin:0 0 12px}
  p{color:#9aa6bd;line-height:1.8;margin:0 0 24px;font-size:14px}
  code{background:rgba(255,255,255,.08);padding:2px 6px;border-radius:4px;font-size:13px}
  button{background:#f5c84c;color:#1a1400;border:0;border-radius:999px;
    padding:10px 26px;font-size:14px;font-weight:600;cursor:pointer}
  button:active{transform:translateY(1px)}
</style></head><body><div class="box">
<h1>没能加载到页面</h1>
<p>当前模式：${isLocalMode ? '本地副本' : '在线页面'}<br>
<code>${isLocalMode ? `${LOCAL_SCHEME}://${LOCAL_HOST}/index.html` : REMOTE_URL}</code><br>
检查网络后可以重试。${localHint}</p>
<button id="retry">重试</button>
</div>
<script>
  document.getElementById('retry').addEventListener('click', function () {
    location.href = ${JSON.stringify(isLocalMode ? `${LOCAL_SCHEME}://${LOCAL_HOST}/index.html` : REMOTE_URL)};
  });
</script>
</body></html>`;
  mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

/* ------------------------------------------------------------- 播放器联动 */

function setSleepBlocker(on) {
  if (on) {
    if (sleepBlockerId === null || !powerSaveBlocker.isStarted(sleepBlockerId)) {
      sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
    }
  } else if (sleepBlockerId !== null) {
    if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId);
    sleepBlockerId = null;
  }
}

ipcMain.on('player-state', (_event, playing) => {
  setSleepBlocker(!!playing);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(playing ? '音乐站 · 播放中' : '音乐站');
  }
});

/* 全局媒体键：页面里的 MediaSession 在部分 Windows 环境拿不到硬件键，这里补一层 */
function runInPage(code) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.executeJavaScript(code, true).catch(() => {});
}

function registerMediaKeys() {
  const map = {
    MediaPlayPause: `(function(){var a=document.getElementById('audio');if(!a||!a.getAttribute('src'))return;if(a.paused)a.play().catch(function(){});else a.pause();})()`,
    MediaNextTrack: `(function(){if(typeof playNext==='function')playNext('next');})()`,
    MediaPreviousTrack: `(function(){if(typeof playNext==='function')playNext('prev');})()`,
    MediaStop: `(function(){var a=document.getElementById('audio');if(a)a.pause();})()`,
  };
  for (const [accel, code] of Object.entries(map)) {
    try {
      globalShortcut.register(accel, () => runInPage(code));
    } catch {
      /* 某些环境不支持该媒体键，忽略即可，页面内 MediaSession 仍是主路径 */
    }
  }
}

/* ------------------------------------------------------------------ 菜单 */

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '在浏览器中打开',
          click: () => shell.openExternal(REMOTE_URL),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', accelerator: 'F5', click: () => loadTarget() },
        { label: '强制重新加载', accelerator: 'CmdOrCtrl+F5', click: () => mainWindow?.webContents.reloadIgnoringCache() },
        { type: 'separator' },
        {
          label: isLocalMode ? '当前：本地副本' : '当前：在线页面',
          enabled: false,
        },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于 音乐站',
              message: '音乐站 桌面端',
              detail: [
                `版本：${app.getVersion()}`,
                `Electron：${process.versions.electron}`,
                `Chromium：${process.versions.chrome}`,
                `模式：${isLocalMode ? '本地副本' : '在线页面'}`,
                `页面：${isLocalMode ? `${LOCAL_SCHEME}://${LOCAL_HOST}/index.html` : REMOTE_URL}`,
              ].join('\n'),
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ 生命周期 */

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-features', 'HardwareMediaKeyHandling');

app.whenReady().then(() => {
  app.setAppUserModelId('com.fahaxikilz.lzmusics');

  if (isLocalMode) registerLocalProtocol();

  // 只放行播放器用得到的权限，其余一律拒掉
  const allowedPermissions = new Set(['media', 'fullscreen', 'clipboard-sanitized-write']);
  require('electron').session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowedPermissions.has(permission));
  });

  createWindow();
  buildMenu();
  registerMediaKeys();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  setSleepBlocker(false);
});
