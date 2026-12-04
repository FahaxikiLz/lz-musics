'use strict';

/**
 * 预加载脚本
 *
 * 只做一件事：把网页里 <audio id="audio"> 的播放状态告诉主进程，
 * 让主进程能据此阻止系统休眠、改窗口标题。
 *
 * 不改网页任何行为，也不向页面注入全局变量——页面代码完全不用知道自己在 Electron 里。
 */

const { ipcRenderer } = require('electron');

const AUDIO_ID = 'audio';

let bound = false;

function bind() {
  if (bound) return;
  const audio = document.getElementById(AUDIO_ID);
  if (!audio) return;

  bound = true;

  const report = (playing) => {
    try {
      ipcRenderer.send('player-state', playing);
    } catch {
      /* 主进程已退出，忽略 */
    }
  };

  audio.addEventListener('play', () => report(true));
  audio.addEventListener('playing', () => report(true));
  audio.addEventListener('pause', () => report(false));
  audio.addEventListener('ended', () => report(false));
  audio.addEventListener('emptied', () => report(false));

  report(!audio.paused);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bind, { once: true });
} else {
  bind();
}

// 页面可能整页重载（菜单里的「重新加载」），重载后预加载脚本会重新执行，bound 自然重置
window.addEventListener('pagehide', () => {
  bound = false;
});
