// electron/installer-ui/renderer/app.js
// 安装/卸载自绘界面渲染逻辑（原生 JS，无外部依赖）。
// 视图：main / settings / location / installing / done / error / uninstall-confirm / uninstalling / uninstall-done。
(function () {
  'use strict';

  var api = window.mossSetup;
  function $(id) {
    return document.getElementById(id);
  }

  var STAGE_TEXT = {
    install: {
      prepare: '正在准备安装…',
      'close-app': '正在关闭正在运行的 MOSS…',
      'remove-old': '正在移除旧版本…',
      extract: '正在解压缩…',
      files: '正在安装应用文件…',
      uninstaller: '正在写入卸载程序…',
      registry: '正在写入安装信息…',
      shortcuts: '正在创建快捷方式…',
      taskbar: '正在固定到任务栏…',
      'data-dir': '正在配置数据目录…',
      done: '安装完成',
    },
    uninstall: {
      prepare: '正在准备卸载…',
      'close-app': '正在关闭正在运行的 MOSS…',
      files: '正在移除程序文件…',
      shortcuts: '正在移除快捷方式…',
      registry: '正在清理注册表与环境变量…',
      data: '正在删除用户数据…',
      done: '卸载完成',
    },
  };

  var ERROR_TEXT = {
    install: {
      'close-app': '无法完全关闭正在运行的 MOSS 进程，请手动结束后重试。',
      'remove-old': '无法移除已安装的旧版本，请关闭旧版本或相关占用程序后重试。',
      files: '应用文件安装失败，请确认目标磁盘空间充足、杀毒软件未拦截后重试。',
      uninstaller: '卸载程序写入失败，请确认安装目录可写后重试。',
      registry: '写入安装信息失败，请确认权限后重试。',
      shortcuts: '创建快捷方式失败，请确认桌面与开始菜单可写后重试。',
      spawn: '无法启动安装进程，请重新运行安装包。',
      timeout: '安装超时，请检查系统状态后重试。',
      unknown: '安装过程中发生未知错误，请关闭后重新运行安装包。',
    },
    uninstall: {
      'close-app': '无法完全关闭正在运行的 MOSS 进程，请手动结束后重试。',
      files: '移除程序文件失败，请关闭 MOSS 后重试。',
      shortcuts: '移除快捷方式失败。',
      registry: '清理注册表失败。',
      data: '删除用户数据失败，请确认数据目录未被占用。',
      spawn: '无法启动卸载进程。',
      start: '卸载程序未能正常启动，请重新运行卸载程序。',
      timeout: '卸载超时，请稍后重试。',
      unknown: '卸载过程中发生未知错误，请关闭后重试。',
    },
  };

  var state = {
    boot: null,
    mode: 'install',
    view: 'main',
    busy: false,
    canceling: false,
    agreed: false,
    lastRequest: null,
    progress: { target: 0, display: 0, stage: '', lastTarget: 0, lastChangeAt: 0 },
    animTimer: null,
    stallTimer: null,
    pendingFinish: null,
    toastTimer: null,
  };

  var AGREE_INPUTS = ['mainAgree', 'settingsAgree', 'locationAgree'];
  var AGREE_ERRORS = {
    main: 'mainAgreeError',
    settings: 'settingsAgreeError',
    location: 'locationAgreeError',
  };

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------

  function normalizeDirText(value) {
    var text = String(value == null ? '' : value).trim();
    if (
      (text.charAt(0) === '"' && text.charAt(text.length - 1) === '"') ||
      (text.charAt(0) === "'" && text.charAt(text.length - 1) === "'")
    ) {
      text = text.slice(1, -1).trim();
    }
    text = text.replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
    if (/^[A-Za-z]:\\?$/.test(text)) return text.slice(0, 2) + '\\';
    return text;
  }

  function displayDir(value) {
    var text = normalizeDirText(value);
    if (!/^[A-Za-z]:\\/.test(text)) return text;
    return text.charAt(text.length - 1) === '\\' ? text : text + '\\';
  }

  function showToast(message) {
    var el = $('toast');
    if (!el) return;
    el.textContent = String(message || '');
    el.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      el.hidden = true;
    }, 2200);
  }

  function applyThemeAttribute() {
    var dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  function showView(name) {
    var views = document.querySelectorAll('.view');
    var mainView = document.querySelector('.view-main');
    var isMain =
      name === 'main' || name === 'settings' || name === 'location' || name === 'installing';
    for (var i = 0; i < views.length; i += 1) {
      if (isMain) {
        views[i].hidden = views[i] !== mainView;
      } else {
        views[i].hidden = views[i].getAttribute('data-view') !== name;
      }
    }
    var panel = name === 'settings' || name === 'location' ? name : '';
    var phase = name === 'installing' ? 'installing' : '';
    var card = $('card');
    if (card) {
      card.setAttribute('data-view', name);
      card.setAttribute('data-panel', panel);
      card.setAttribute('data-phase', phase);
    }
    var drawers = document.querySelectorAll('.drawer-panel');
    for (var j = 0; j < drawers.length; j += 1) {
      drawers[j].hidden = drawers[j].getAttribute('data-drawer') !== panel;
    }
    state.view = name;
  }

  // -------------------------------------------------------------------------
  // 许可协议勾选
  // -------------------------------------------------------------------------

  function setAgreed(value) {
    state.agreed = !!value;
    for (var i = 0; i < AGREE_INPUTS.length; i += 1) {
      var input = $(AGREE_INPUTS[i]);
      if (input) input.checked = state.agreed;
    }
    if (state.agreed) {
      Object.keys(AGREE_ERRORS).forEach(function (view) {
        var err = $(AGREE_ERRORS[view]);
        if (err) err.hidden = true;
      });
    }
  }

  function showAgreeError(view) {
    var errorId = AGREE_ERRORS[view] || AGREE_ERRORS.main;
    var err = $(errorId);
    if (!err) return;
    err.hidden = false;
    var block = err.parentElement;
    if (block) {
      block.classList.remove('shake');
      // 触发重排以重新播放动画
      void block.offsetWidth;
      block.classList.add('shake');
      setTimeout(function () {
        block.classList.remove('shake');
      }, 420);
    }
    var inputId =
      view === 'settings' ? 'settingsAgree' : view === 'location' ? 'locationAgree' : 'mainAgree';
    var input = $(inputId);
    if (input) input.focus();
  }

  // -------------------------------------------------------------------------
  // 表单错误
  // -------------------------------------------------------------------------

  function setFieldError(field, message) {
    var input = $(field === 'dataDir' ? 'dataDirInput' : 'installDirInput');
    var err = $(field === 'dataDir' ? 'dataDirError' : 'installDirError');
    if (!input || !err) return;
    if (message) {
      input.classList.add('input-error');
      err.textContent = message;
      err.hidden = false;
    } else {
      input.classList.remove('input-error');
      err.textContent = '';
      err.hidden = true;
    }
  }

  function clearFieldErrors() {
    setFieldError('installDir', '');
    setFieldError('dataDir', '');
  }

  // -------------------------------------------------------------------------
  // 许可协议弹窗
  // -------------------------------------------------------------------------

  function openLicenseModal() {
    var modal = $('licenseModal');
    if (modal) modal.hidden = false;
  }

  function closeLicenseModal() {
    var modal = $('licenseModal');
    if (modal) modal.hidden = true;
  }

  // -------------------------------------------------------------------------
  // MOSS 风格确认弹窗（退出安装 / 取消安装 / 取消卸载共用）
  // -------------------------------------------------------------------------

  var CONFIRM_COPY = {
    exit: {
      title: '确定要退出安装程序吗？',
      desc: '安装尚未开始，退出后不会进行安装。你可以随时重新运行安装程序。',
      cancel: '取消',
      confirm: '退出安装',
    },
    cancelInstall: {
      title: '确定要取消安装吗？',
      desc: '取消后将中止安装并清理已写入的文件，需要重新运行安装程序。',
      cancel: '继续安装',
      confirm: '取消安装',
    },
    cancelUninstall: {
      title: '确定要取消卸载吗？',
      desc: '取消后将中止卸载，已移除的程序文件不会恢复，你可以稍后重新运行卸载程序。',
      cancel: '继续卸载',
      confirm: '取消卸载',
    },
  };

  var lastFocusBeforeConfirm = null;
  var pendingConfirmAction = null;
  var pendingConfirmKeepOpen = false;

  function isConfirmModalOpen() {
    var modal = $('confirmModal');
    return !!modal && !modal.hidden;
  }

  function openConfirmModal(copy, onConfirm, keepOpen) {
    var modal = $('confirmModal');
    if (!modal || !modal.hidden) return;
    lastFocusBeforeConfirm = document.activeElement;
    pendingConfirmAction = typeof onConfirm === 'function' ? onConfirm : null;
    pendingConfirmKeepOpen = !!keepOpen;
    var title = $('confirmTitle');
    var desc = $('confirmDesc');
    var cancelBtn = $('confirmCancelBtn');
    var confirmBtn = $('confirmConfirmBtn');
    if (title) title.textContent = copy.title;
    if (desc) desc.textContent = copy.desc;
    if (cancelBtn) {
      cancelBtn.textContent = copy.cancel;
      cancelBtn.disabled = false;
    }
    if (confirmBtn) {
      confirmBtn.textContent = copy.confirm;
      confirmBtn.disabled = false;
    }
    modal.hidden = false;
    if (cancelBtn) cancelBtn.focus();
  }

  function closeConfirmModal() {
    var modal = $('confirmModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    pendingConfirmAction = null;
    pendingConfirmKeepOpen = false;
    var cancelBtn = $('confirmCancelBtn');
    var confirmBtn = $('confirmConfirmBtn');
    if (cancelBtn) cancelBtn.disabled = false;
    if (confirmBtn) confirmBtn.disabled = false;
    var target = lastFocusBeforeConfirm;
    lastFocusBeforeConfirm = null;
    if (target && typeof target.focus === 'function' && document.contains(target)) {
      target.focus();
    } else {
      var closeBtn = $('closeBtn');
      if (closeBtn) closeBtn.focus();
    }
  }

  function handleConfirmAccept() {
    if (!isConfirmModalOpen()) return;
    var action = pendingConfirmAction;
    var keepOpen = pendingConfirmKeepOpen;
    pendingConfirmAction = null;
    pendingConfirmKeepOpen = false;
    if (keepOpen) {
      var cancelBtn = $('confirmCancelBtn');
      var confirmBtn = $('confirmConfirmBtn');
      if (cancelBtn) cancelBtn.disabled = true;
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      closeConfirmModal();
    }
    if (action) action();
  }

  function openExitConfirmModal() {
    openConfirmModal(
      CONFIRM_COPY.exit,
      function () {
        api.confirmClose();
      },
      true,
    );
  }

  // -------------------------------------------------------------------------
  // 进度（真实目标 + 逐百分比平滑动画）
  // -------------------------------------------------------------------------

  function progressEls(mode) {
    var suffix = mode === 'uninstall' ? 'uninstall' : 'install';
    return {
      fill: $(suffix + 'ProgressFill'),
      track: $(suffix + 'ProgressTrack'),
      percent: $(suffix + 'PercentText'),
      stage: $(suffix + 'StageText'),
    };
  }

  function stopProgressTimers() {
    if (state.animTimer) {
      clearInterval(state.animTimer);
      state.animTimer = null;
    }
    if (state.stallTimer) {
      clearInterval(state.stallTimer);
      state.stallTimer = null;
    }
  }

  function renderProgressDisplay() {
    var els = progressEls(state.mode);
    var shown = Math.round(state.progress.display);
    if (els.fill) els.fill.style.width = shown + '%';
    if (els.percent) els.percent.textContent = shown + '%';
  }

  function tickProgress() {
    var p = state.progress;
    if (p.display < p.target) {
      p.display = Math.min(p.target, p.display + 1);
      renderProgressDisplay();
    }
    if (state.pendingFinish && p.display >= 100) {
      var payload = state.pendingFinish;
      state.pendingFinish = null;
      completeFinished(payload);
    }
  }

  function resetProgress(mode) {
    stopProgressTimers();
    state.canceling = false;
    state.pendingFinish = null;
    state.progress = {
      target: 0,
      display: 0,
      stage: 'prepare',
      lastTarget: 0,
      lastChangeAt: Date.now(),
    };
    var els = progressEls(mode);
    if (els.fill) els.fill.style.width = '0%';
    if (els.track) els.track.classList.remove('stalled');
    if (els.percent) els.percent.textContent = '0%';
    if (els.stage) els.stage.textContent = STAGE_TEXT[mode].prepare;
    var cancelBtn = $(mode === 'uninstall' ? 'cancelUninstallBtn' : 'cancelInstallBtn');
    if (cancelBtn) cancelBtn.disabled = false;
    state.animTimer = setInterval(tickProgress, 30);
    state.stallTimer = setInterval(function () {
      if (!state.busy) return;
      var current = progressEls(state.mode);
      if (!current.track) return;
      if (Date.now() - state.progress.lastChangeAt > 700) {
        current.track.classList.add('stalled');
      }
    }, 250);
  }

  function applyProgress(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (typeof payload.error === 'string') return;
    var percent = Number(payload.percent);
    if (!isFinite(percent)) return;
    percent = Math.max(0, Math.min(100, Math.round(percent)));
    var p = state.progress;
    var els = progressEls(state.mode);
    if (percent > p.target) {
      p.target = percent;
      p.lastTarget = percent;
      p.lastChangeAt = Date.now();
      if (els.track) els.track.classList.remove('stalled');
    }
    var stage = typeof payload.stage === 'string' ? payload.stage : '';
    if (stage) p.stage = stage;
    var text = STAGE_TEXT[state.mode] && STAGE_TEXT[state.mode][stage];
    if (els.stage && text) els.stage.textContent = text;
  }

  function beginBusy() {
    state.busy = true;
    var card = $('card');
    if (card) card.classList.add('busy');
  }

  function endBusy() {
    state.busy = false;
    var card = $('card');
    if (card) card.classList.remove('busy');
    if (state.stallTimer) {
      clearInterval(state.stallTimer);
      state.stallTimer = null;
    }
  }

  function showError(payload) {
    var mode = state.mode;
    var code = (payload && payload.error) || 'unknown';
    var table = ERROR_TEXT[mode] || ERROR_TEXT.install;
    var text = table[code] || table.unknown;
    $('errorTitle').textContent = mode === 'install' ? '安装失败' : '卸载失败';
    $('errorText').textContent = text;
    $('retryBtn').hidden = !(payload && payload.retryable);
    showView('error');
  }

  function completeFinished(payload) {
    stopProgressTimers();
    endBusy();
    var mode = state.mode;
    if (payload && payload.ok) {
      if (mode === 'install') {
        $('doneTitle').textContent = '安装完成';
        $('launchBtn').hidden = false;
        showView('done');
      } else {
        showView('uninstall-done');
      }
      return;
    }
    showError(payload);
  }

  function handleFinished(payload) {
    if (isConfirmModalOpen()) closeConfirmModal();
    var mode = state.mode;
    if (payload && payload.ok) {
      state.progress.target = 100;
      state.pendingFinish = payload || {};
      if (!state.animTimer) {
        state.animTimer = setInterval(tickProgress, 30);
      }
      if (state.progress.display >= 100) {
        var donePayload = state.pendingFinish;
        state.pendingFinish = null;
        completeFinished(donePayload);
      }
      return;
    }
    stopProgressTimers();
    state.pendingFinish = null;
    endBusy();
    showError(payload);
  }

  function performCancel() {
    if (state.canceling) return;
    state.canceling = true;
    var mode = state.mode;
    var cancelBtn = $(mode === 'uninstall' ? 'cancelUninstallBtn' : 'cancelInstallBtn');
    if (cancelBtn) cancelBtn.disabled = true;
    var els = progressEls(mode);
    if (els.stage) {
      els.stage.textContent = mode === 'uninstall' ? '正在取消卸载…' : '正在取消安装…';
    }
    api.cancelRun();
  }

  function openCancelConfirmModal() {
    if (state.canceling) return;
    var isCancelView =
      (state.mode === 'install' && state.view === 'installing') ||
      (state.mode === 'uninstall' && state.view === 'uninstalling');
    if (!isCancelView) return;
    var copy =
      state.mode === 'uninstall' ? CONFIRM_COPY.cancelUninstall : CONFIRM_COPY.cancelInstall;
    openConfirmModal(copy, performCancel, false);
  }

  // -------------------------------------------------------------------------
  // 安装 / 卸载动作
  // -------------------------------------------------------------------------

  async function handleInstallClick() {
    if (state.busy) return;
    if (!state.agreed) {
      var view = state.view === 'settings' || state.view === 'location' ? state.view : 'main';
      showAgreeError(view);
      return;
    }
    clearFieldErrors();
    var request = {
      installDir: $('installDirInput').value,
      dataDir: $('dataDirInput').value,
      desktop: $('optDesktop').checked,
      startMenu: $('optStartMenu').checked,
      taskbar: $('optTaskbar').checked,
    };
    state.lastRequest = request;
    var res = await api.startInstall(request);
    if (!res || !res.ok) {
      if (res && (res.field === 'installDir' || res.field === 'dataDir')) {
        showView('location');
        setFieldError(res.field, res.message || '路径无效');
      } else {
        showToast((res && res.message) || '无法开始安装');
      }
      return;
    }
    beginBusy();
    showView('installing');
    resetProgress('install');
  }

  async function handleUninstallClick() {
    if (state.busy) return;
    var res = await api.startUninstall({ deleteData: $('unDeleteData').checked });
    if (!res || !res.ok) {
      showToast((res && res.message) || '无法开始卸载');
      return;
    }
    beginBusy();
    showView('uninstalling');
    resetProgress('uninstall');
  }

  async function handleRetry() {
    if (state.busy) return;
    if (state.mode !== 'install' || !state.lastRequest) return;
    var res = await api.startInstall(state.lastRequest);
    if (!res || !res.ok) {
      showToast((res && res.message) || '无法开始安装');
      return;
    }
    beginBusy();
    showView('installing');
    resetProgress('install');
  }

  async function pickFolder(kind) {
    var input = $(kind === 'data' ? 'dataDirInput' : 'installDirInput');
    if (!input || input.disabled) return;
    var picked = await api.pickFolder(kind, input.value);
    if (picked) {
      input.value = displayDir(picked);
      setFieldError(kind, '');
    }
  }

  // -------------------------------------------------------------------------
  // 事件绑定与初始化
  // -------------------------------------------------------------------------

  function bindStaticEvents() {
    $('closeBtn').addEventListener('click', function () {
      api.closeWindow();
    });

    var gotoButtons = document.querySelectorAll('[data-goto]');
    for (var i = 0; i < gotoButtons.length; i += 1) {
      gotoButtons[i].addEventListener('click', function (event) {
        var target = event.currentTarget.getAttribute('data-goto');
        if (target) {
          clearFieldErrors();
          showView(target);
        }
      });
    }

    var licenseButtons = document.querySelectorAll('[data-license]');
    for (var j = 0; j < licenseButtons.length; j += 1) {
      licenseButtons[j].addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openLicenseModal();
      });
    }

    $('licenseCloseX').addEventListener('click', closeLicenseModal);
    $('licenseCloseBtn').addEventListener('click', closeLicenseModal);
    $('licenseModal').addEventListener('click', function (event) {
      if (event.target === $('licenseModal')) closeLicenseModal();
    });
    $('confirmCancelBtn').addEventListener('click', closeConfirmModal);
    $('confirmConfirmBtn').addEventListener('click', handleConfirmAccept);
    document.addEventListener('keydown', function (event) {
      if (isConfirmModalOpen()) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeConfirmModal();
          return;
        }
        if (event.key === 'Tab') {
          var cancelBtn = $('confirmCancelBtn');
          var confirmBtn = $('confirmConfirmBtn');
          if (cancelBtn && confirmBtn) {
            event.preventDefault();
            var next = document.activeElement === cancelBtn ? confirmBtn : cancelBtn;
            next.focus();
          }
        }
        return;
      }
      if (event.key === 'Escape') closeLicenseModal();
    });

    $('mainInstallBtn').addEventListener('click', handleInstallClick);
    $('settingsInstallBtn').addEventListener('click', handleInstallClick);
    $('locationInstallBtn').addEventListener('click', handleInstallClick);

    $('installDirPick').addEventListener('click', function () {
      pickFolder('install');
    });
    $('dataDirPick').addEventListener('click', function () {
      pickFolder('data');
    });

    $('installDirInput').addEventListener('blur', function () {
      $('installDirInput').value = displayDir($('installDirInput').value);
    });
    $('dataDirInput').addEventListener('blur', function () {
      $('dataDirInput').value = displayDir($('dataDirInput').value);
    });
    $('installDirInput').addEventListener('input', function () {
      setFieldError('installDir', '');
    });
    $('dataDirInput').addEventListener('input', function () {
      setFieldError('dataDir', '');
    });

    $('uninstallBtn').addEventListener('click', handleUninstallClick);
    $('uninstallCancelBtn').addEventListener('click', function () {
      api.closeWindow();
    });

    $('launchBtn').addEventListener('click', async function () {
      try {
        await api.launchApp();
      } finally {
        api.closeWindow();
      }
    });
    $('doneCloseBtn').addEventListener('click', function () {
      api.closeWindow();
    });
    $('uninstallDoneCloseBtn').addEventListener('click', function () {
      api.closeWindow();
    });
    $('errorCloseBtn').addEventListener('click', function () {
      api.closeWindow();
    });
    $('retryBtn').addEventListener('click', handleRetry);

    $('cancelInstallBtn').addEventListener('click', openCancelConfirmModal);
    $('cancelUninstallBtn').addEventListener('click', openCancelConfirmModal);

    for (var k = 0; k < AGREE_INPUTS.length; k += 1) {
      (function (id) {
        var input = $(id);
        if (!input) return;
        input.addEventListener('change', function () {
          setAgreed(input.checked);
        });
      })(AGREE_INPUTS[k]);
    }
  }

  async function init() {
    applyThemeAttribute();
    if (window.matchMedia) {
      var media = window.matchMedia('(prefers-color-scheme: dark)');
      if (media.addEventListener) {
        media.addEventListener('change', applyThemeAttribute);
      } else if (media.addListener) {
        media.addListener(applyThemeAttribute);
      }
    }
    bindStaticEvents();
    api.onCloseConfirmRequest(openExitConfirmModal);
    api.onCancelConfirmRequest(openCancelConfirmModal);
    var boot;
    try {
      boot = await api.bootstrap();
    } catch (err) {
      console.error('[moss-setup] bootstrap failed:', err);
      return;
    }
    state.boot = boot;
    state.mode = boot.mode === 'uninstall' ? 'uninstall' : 'install';
    $('licenseText').textContent = boot.licenseText || '许可协议内容缺失。';

    if (state.mode === 'install') {
      $('mainVersion').textContent = '版本 ' + boot.version + ' · ' + boot.archLabel;
      $('installDirInput').value = displayDir(boot.install.installDir);
      $('dataDirInput').value = displayDir(boot.install.dataDir);
      $('optDesktop').checked = !!boot.install.shortcuts.desktop;
      $('optStartMenu').checked = !!boot.install.shortcuts.startMenu;
      $('optTaskbar').checked = !!boot.install.shortcuts.taskbar;
      if (boot.install.dataLocked) {
        $('dataDirInput').disabled = true;
        $('dataDirPick').disabled = true;
        $('dataLockHint').hidden = false;
      }
      showView('main');
    } else {
      $('unDataPath').textContent = '数据目录：' + displayDir(boot.uninstall.dataDir);
      showView('uninstall-confirm');
    }

    api.onProgress(function (payload) {
      if (payload && typeof payload === 'object') applyProgress(payload);
    });
    api.onFinished(function (payload) {
      handleFinished(payload || {});
    });
    api.onBusyNotice(function (message) {
      showToast(typeof message === 'string' ? message : '请稍候…');
    });
  }

  // 调试/截图验证钩子（本地页面内使用，不暴露额外能力）
  window.__mossUi = {
    showView: showView,
    previewProgress: applyProgress,
    previewFinished: handleFinished,
    getState: function () {
      return {
        mode: state.mode,
        view: state.view,
        busy: state.busy,
        agreed: state.agreed,
        boot: state.boot,
        progress: {
          target: state.progress.target,
          display: state.progress.display,
          stage: state.progress.stage,
        },
      };
    },
  };

  window.addEventListener('DOMContentLoaded', init);
})();
