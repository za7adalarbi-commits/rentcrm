/**
 * RENTAL GATE CRM — Authentication & Session Management
 */
(function (root) {
  'use strict';

  var currentUser = null;
  var pendingBootstrap = null;
  var restoredLayoutPrefs = null;
  var restoredUiConfig = null;
  var restoreSessionPromise = null;
  var loginInFlightPromise = null;
  var lastRestoreTransientError = '';

  function isExplicitUnauthorizedResult(resOrErr) {
    if (!resOrErr) return false;
    var errCode = String(resOrErr.error || resOrErr.code || '').toUpperCase();
    var msg = String(resOrErr.message || '');
    var status = Number(resOrErr.status || resOrErr.statusCode || 0);
    if (status === 401 || status === 403) return true;
    if (errCode.indexOf('UNAUTHORIZED') === 0 || errCode === 'INVALID_TOKEN' || errCode === 'SESSION_EXPIRED' || errCode === 'FORBIDDEN') return true;
    if (msg.indexOf('UNAUTHORIZED') !== -1 || msg.indexOf('انتهت صلاحية الجلسة') !== -1) return true;
    return false;
  }

  function getUser() {
    return currentUser;
  }

  function isAuthenticated() {
    var hasToken = Boolean(root.RGApi && typeof root.RGApi.getToken === 'function' && root.RGApi.getToken());
    return Boolean(currentUser && hasToken);
  }

  function setUser(user) {
    currentUser = user;
  }

  function updateCurrentUser(patch) {
    if (!currentUser || !patch || typeof patch !== 'object') return currentUser;
    currentUser = Object.assign({}, currentUser, patch);
    return currentUser;
  }

  function primeBootstrapCaches(bs, range) {
    if (!bs || !root.RGApi || !root.RGApi.primeCache) return;
    var r = range || '30d';
    if (bs.user) {
      root.RGApi.primeCache('getMe', {}, {
        user: bs.user,
        layoutPrefs: bs.layoutPrefs || null,
        roleUiDefaults: bs.roleUiDefaults || undefined,
        uiSimplification: bs.uiSimplification || undefined
      });
    }
    if (bs.dashboard) root.RGApi.primeCache('getDashboard', { range: r }, bs.dashboard);
    if (bs.employees) root.RGApi.primeCache('getEmployees', {}, bs.employees);
    if (bs.notifications) root.RGApi.primeCache('getNotifications', {}, bs.notifications);
    if (bs.problems) root.RGApi.primeCache('getProblems', {}, bs.problems);
    if (bs.roleUiDefaults && root.RGApp && root.RGApp.setRoleUiDefaults) {
      root.RGApp.setRoleUiDefaults(bs.roleUiDefaults);
    }
    if (bs.uiSimplification && root.RGApp && root.RGApp.applyUiSimplification) {
      root.RGApp.applyUiSimplification(bs.uiSimplification);
    }
  }

  function consumeBootstrap() {
    var out = pendingBootstrap;
    pendingBootstrap = null;
    return out;
  }

  function consumeRestoredLayoutPrefs() {
    var out = restoredLayoutPrefs;
    restoredLayoutPrefs = null;
    return out;
  }

  function consumeRestoredUiConfig() {
    var out = restoredUiConfig;
    restoredUiConfig = null;
    return out;
  }

  function getLastRestoreError() {
    return lastRestoreTransientError;
  }

  async function restoreSession() {
    var token = root.RGApi && root.RGApi.getToken ? root.RGApi.getToken() : '';
    if (!token) {
      lastRestoreTransientError = '';
      return null;
    }
    if (restoreSessionPromise) {
      return restoreSessionPromise;
    }
    restoreSessionPromise = (async function () {
      lastRestoreTransientError = '';
      try {
        var res = await root.RGApi.callApi('getMe', {});
        if (res && res.success && res.data && res.data.user) {
          currentUser = res.data.user;
          restoredLayoutPrefs = res.data.layoutPrefs || null;
          restoredUiConfig = (res.data.roleUiDefaults || res.data.uiSimplification)
            ? {
                roleUiDefaults: res.data.roleUiDefaults || null,
                uiSimplification: res.data.uiSimplification || null
              }
            : null;
          return currentUser;
        }
        if (isExplicitUnauthorizedResult(res)) {
          root.RGApi.setToken('');
          currentUser = null;
          restoredLayoutPrefs = null;
          restoredUiConfig = null;
          return null;
        }
        lastRestoreTransientError = (res && res.message) || 'تعذر التحقق من الجلسة مؤقتاً.';
        return null;
      } catch (e) {
        if (isExplicitUnauthorizedResult(e)) {
          root.RGApi.setToken('');
          currentUser = null;
          restoredLayoutPrefs = null;
          restoredUiConfig = null;
          return null;
        }
        lastRestoreTransientError = (e && e.message) || 'تعذر الاتصال بالخادم لاستعادة الجلسة.';
        return null;
      } finally {
        restoreSessionPromise = null;
      }
    })();
    return restoreSessionPromise;
  }

  async function login(username, password, opts) {
    if (loginInFlightPromise) {
      return loginInFlightPromise;
    }
    var cleanUser = (root.RGCrmCore && root.RGCrmCore.normalizeLoginUsername)
      ? root.RGCrmCore.normalizeLoginUsername(username)
      : String(username || '').trim().toLowerCase();
    var cleanPass = String(password || '');
    var range = (opts && opts.range) || '30d';
    if (!cleanUser || !cleanPass) {
      return {
        success: false,
        message: 'يرجى إدخال اسم المستخدم وكلمة المرور.',
        data: null,
        error: 'VALIDATION'
      };
    }
    loginInFlightPromise = (async function () {
      try {
        var res = await root.RGApi.callApi('login', {
          username: cleanUser,
          password: cleanPass,
          includeBootstrap: true,
          range: range
        });
        if (res && res.success && res.data && res.data.token && res.data.user) {
          root.RGApi.setToken(res.data.token);
          currentUser = res.data.user;
          lastRestoreTransientError = '';
          restoredLayoutPrefs = (res.data.bootstrap && res.data.bootstrap.layoutPrefs) || null;
          if (res.data.bootstrap) {
            pendingBootstrap = { range: range, data: res.data.bootstrap };
            primeBootstrapCaches(res.data.bootstrap, range);
          } else {
            pendingBootstrap = null;
          }
        }
        return res || { success: false, message: 'تعذر إتمام تسجيل الدخول.' };
      } catch (err) {
        return {
          success: false,
          message: 'حدث خطأ أثناء تسجيل الدخول: ' + (err && err.message ? err.message : err),
          data: null,
          error: 'LOGIN_EXCEPTION'
        };
      } finally {
        loginInFlightPromise = null;
      }
    })();
    return loginInFlightPromise;
  }

  async function logout() {
    pendingBootstrap = null;
    restoredLayoutPrefs = null;
    restoredUiConfig = null;
    lastRestoreTransientError = '';
    try {
      if (root.RGApi.getToken()) {
        await root.RGApi.callApi('logout', {});
      }
    } catch (e) {}
    root.RGApi.setToken('');
    currentUser = null;
  }

  root.RGAuth = {
    getUser: getUser,
    isAuthenticated: isAuthenticated,
    setUser: setUser,
    updateCurrentUser: updateCurrentUser,
    restoreSession: restoreSession,
    getLastRestoreError: getLastRestoreError,
    isExplicitUnauthorizedResult: isExplicitUnauthorizedResult,
    login: login,
    logout: logout,
    consumeBootstrap: consumeBootstrap,
    consumeRestoredLayoutPrefs: consumeRestoredLayoutPrefs,
    consumeRestoredUiConfig: consumeRestoredUiConfig,
    primeBootstrapCaches: primeBootstrapCaches
  };
})(window);
